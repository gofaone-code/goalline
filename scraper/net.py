"""Polite HTTP fetching with a gzip disk cache, per-host rate limits,
a per-host request cap and a per-host circuit breaker (adapted from OctagonIQ)."""
from __future__ import annotations

import gzip
import hashlib
import os
import threading
import time
from urllib.parse import urlencode, urlparse

import requests

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36 GoalLine/1.0 (+https://github.com/gofaone-code/goalline)"
)
CACHE_DIR = os.environ.get("GL_CACHE", ".cache/http")

# Minimum seconds between two requests to the same host.
MIN_INTERVAL = {
    "site.api.espn.com": 0.35,
    "site.web.api.espn.com": 0.5,
    "www.football-data.co.uk": 1.5,
}
DEFAULT_INTERVAL = 1.0
# Hard cap on live (non-cached) requests per host per run.
MAX_PER_RUN = {
    "site.api.espn.com": int(os.environ.get("GL_ESPN_CAP", 700)),
    "site.web.api.espn.com": 150,
    "www.football-data.co.uk": 60,
}

HOUR = 3600
DAY = 24 * HOUR


class Fetcher:
    def __init__(self, cache_dir: str = CACHE_DIR, offline: bool = False):
        self.cache_dir = cache_dir
        self.offline = offline
        self._local = threading.local()
        self._host_locks: dict[str, threading.Lock] = {}
        self._host_last: dict[str, float] = {}
        self._meta = threading.Lock()
        self.stats = {"net": 0, "cache": 0, "stale": 0, "fail": 0}
        self._consec_fail: dict[str, int] = {}
        self.dead_hosts: set[str] = set()
        self._host_count: dict[str, int] = {}
        self.slow: dict[str, float] = {}
        self.rejected: dict[str, int] = {}
        os.makedirs(cache_dir, exist_ok=True)

    # -- internals -----------------------------------------------------------
    def _session(self) -> requests.Session:
        s = getattr(self._local, "s", None)
        if s is None:
            s = requests.Session()
            s.headers.update({
                "User-Agent": UA,
                "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
            })
            self._local.s = s
        return s

    def _path(self, url: str) -> str:
        h = hashlib.sha1(url.encode()).hexdigest()
        return os.path.join(self.cache_dir, h[:2], h + ".gz")

    def _host_wait(self, host: str):
        with self._meta:
            lock = self._host_locks.setdefault(host, threading.Lock())
        lock.acquire()
        try:
            gap = MIN_INTERVAL.get(host, DEFAULT_INTERVAL)
            last = self._host_last.get(host, 0.0)
            wait = last + gap - time.time()
            if wait > 0:
                time.sleep(wait)
            self._host_last[host] = time.time()
        finally:
            lock.release()

    def _note_fail(self, host: str, status=None):
        with self._meta:
            n = self._consec_fail.get(host, 0) + 1
            self._consec_fail[host] = n
            if n >= 6 and host not in self.dead_hosts:
                self.dead_hosts.add(host)
                print(f"!! giving up on {host} for this run after {n} failures in a row (last status {status})", flush=True)

    def _bump(self, k):
        with self._meta:
            self.stats[k] += 1

    # -- public --------------------------------------------------------------
    def is_cached(self, url: str) -> bool:
        return os.path.exists(self._path(url))

    def get(self, url: str, ttl: float = DAY, params: dict | None = None, validate=None) -> str | None:
        """Fetch a URL through the cache. `validate(text) -> bool` rejects error or block pages
        (they are neither cached nor returned)."""
        if params:
            url = url + ("&" if "?" in url else "?") + urlencode(params)
        path = self._path(url)
        cached = None
        if os.path.exists(path):
            age = time.time() - os.path.getmtime(path)
            try:
                with gzip.open(path, "rt", encoding="utf-8") as f:
                    cached = f.read()
            except Exception:
                cached = None
            if cached is not None and validate and not validate(cached):
                cached = None
            if cached is not None and (age < ttl or self.offline):
                self._bump("cache")
                return cached
        if self.offline:
            return cached

        host = urlparse(url).netloc
        with self._meta:
            used = self._host_count.get(host, 0)
            if host in MAX_PER_RUN and used >= MAX_PER_RUN[host] and host not in self.dead_hosts:
                self.dead_hosts.add(host)
                print(f"!! reached the per-run limit for {host} ({used} requests); using cache for the rest", flush=True)
            self._host_count[host] = used + 1
        if host in self.dead_hosts:
            if cached is not None:
                self._bump("stale")
                return cached
            self._bump("fail")
            return None
        for attempt in range(2):
            self._host_wait(host)
            t0 = time.time()
            try:
                r = self._session().get(url, timeout=20)
            except requests.RequestException:
                self._note_fail(host)
                if host in self.dead_hosts:
                    break
                time.sleep(2 * (attempt + 1))
                continue
            dt = time.time() - t0
            with self._meta:
                self.slow[host] = max(self.slow.get(host, 0.0), round(dt, 1))
            if r.status_code == 200 and r.text:
                text = r.content.decode("utf-8-sig", errors="replace") if b"\x00" not in r.content[:200] else r.text
                if validate and not validate(text):
                    self.rejected[host] = self.rejected.get(host, 0) + 1
                    if self.rejected[host] <= 3:
                        print(f"!! unexpected response from {url[:90]}: {text[:160]!r}", flush=True)
                    self._note_fail(host, "invalid")
                    break
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with gzip.open(path, "wt", encoding="utf-8") as f:
                    f.write(text)
                self._bump("net")
                with self._meta:
                    self._consec_fail[host] = 0
                return text
            if r.status_code in (404, 410):
                break
            self._note_fail(host, r.status_code)
            if host in self.dead_hosts:
                break
            time.sleep(3 * (attempt + 1))
        if cached is not None:
            self._bump("stale")
            return cached
        self._bump("fail")
        return None
