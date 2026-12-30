"""Price tracker: does the best bookmaker price beat the fair price shortly before kick-off?

python -m scraper.tracker --data site/data --prev datastore

A paper test, separate from the goals model. For every covered match kicking off soon it reads
Over/Under 2.5 prices from The Odds API, works out a fair price from Betfair Exchange (or Pinnacle
when the exchange is missing or thin), and saves a paper pick when the best bookmaker price is at
least `min_value` better than fair. Picks are written once and never changed. The last reading before
kick-off is kept as the closing price, and picks are graded on the 90-minute score.

Needs the ODDS_API_KEY environment variable (a GitHub Actions secret). Without it the tracker writes a
"no key" status and stops, so the rest of the site keeps working.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import urlencode

from . import names

BASE = os.environ.get("ODDS_API_BASE", "https://api.the-odds-api.com")
CONFIG = os.path.join(os.path.dirname(__file__), "tracker_config.json")
LINE = 2.5
DAY = 86400
VOID_AFTER = 4 * DAY
KEEP_READINGS = 150 * DAY   # matches without a pick are dropped after this long
MIN_CLV = 200               # picks with a closing price needed before we call a result


# ------------------------------------------------------------------ small helpers
def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def read_json(path: str, default):
    """A missing file gives the default; a damaged one raises, so a saved record is never wiped."""
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def rule_id(cfg: dict) -> str:
    """Changing any of these starts a new record; older picks are kept but not mixed in."""
    return f"ou{LINE}-v{cfg['min_value']}-x{cfg['max_value']}-w{cfg['window_minutes']}"


# ------------------------------------------------------------------ The Odds API
class ApiError(Exception):
    pass


class Api:
    def __init__(self, key: str):
        self.key = key
        self.remaining: float | None = None
        self.calls = 0

    def get(self, path: str, params: dict | None = None):
        url = f"{BASE}{path}" + (f"?{urlencode(params)}" if params else "")
        # The key travels in a header so it can't end up in a logged address.
        req = urllib.request.Request(url, headers={"x-api-key": self.key, "User-Agent": "price-tracker/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                self._quota(r.headers)
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            self._quota(e.headers)
            try:
                code = json.loads(e.read().decode("utf-8")).get("error_code") or ""
            except Exception:
                code = ""
            raise ApiError(f"HTTP {e.code} {code}".strip()) from None
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
            raise ApiError(type(e).__name__) from None

    def _quota(self, headers):
        try:
            self.remaining = float(headers.get("x-requests-remaining"))
        except (TypeError, ValueError):
            pass


# ------------------------------------------------------------------ prices
def book_prices(event: dict, now: float, max_age_s: float) -> dict[str, tuple[float, float]]:
    """{bookmaker key: (over, under)} on the 2.5 line, skipping prices the feed hasn't seen recently."""
    out = {}
    for b in event.get("bookmakers") or []:
        for m in b.get("markets") or []:
            if m.get("key") != "totals":
                continue
            seen = m.get("last_update") or b.get("last_update")
            try:
                if not seen or now - parse_iso(seen) > max_age_s:
                    continue
            except ValueError:
                continue
            side = {}
            for o in m.get("outcomes") or []:
                try:
                    if float(o.get("point")) == LINE and float(o.get("price")) > 1:
                        side[str(o.get("name")).lower()] = float(o["price"])
                except (TypeError, ValueError):
                    continue
            if "over" in side and "under" in side:
                out[b.get("key")] = (side["over"], side["under"])
    return out


def margin(p: tuple[float, float]) -> float:
    return 1 / p[0] + 1 / p[1] - 1


def no_vig(p: tuple[float, float]) -> float:
    return (1 / p[0]) / (1 / p[0] + 1 / p[1])


def fair_price(prices: dict, cfg: dict) -> tuple[float | None, str | None, str | None]:
    """(fair chance of Over 2.5, source, problem). The exchange comes first because that is what we tested."""
    ex = prices.get(cfg["exchange"])
    pin = prices.get(cfg["backup"])
    ex_ok = ex is not None and -0.02 <= margin(ex) <= cfg["max_exchange_margin"]
    pin_ok = pin is not None and 0 <= margin(pin) <= 0.08
    if ex_ok and pin_ok and abs(no_vig(ex) - no_vig(pin)) > cfg["max_disagreement"]:
        return None, None, "The exchange and Pinnacle disagree"
    if ex_ok:
        return no_vig(ex), "exchange", None
    if pin_ok:
        return no_vig(pin), "pinnacle", None
    return None, None, "No reliable fair price"


def reading(prices: dict, cfg: dict, now: float) -> dict:
    """One snapshot of a match: fair chance plus the best price on each side and who offers it."""
    fair, src, problem = fair_price(prices, cfg)
    r = {"at": int(now), "fair": None if fair is None else round(fair, 4), "src": src, "books": 0}
    if problem:
        r["problem"] = problem
    bet = {k: prices[k] for k in cfg["bookmakers"] if k in prices}
    r["books"] = len(bet)
    for i, side in enumerate(("over", "under")):
        if bet:
            k = max(bet, key=lambda b: bet[b][i])
            r[side] = [round(bet[k][i], 3), k]
    return r


def candidate(r: dict, cfg: dict) -> dict | None:
    """The better side of a reading if it clears the rule. Values above max_value are treated as bad data."""
    if r.get("fair") is None:
        return None
    best = None
    for side, p in (("over", r["fair"]), ("under", 1 - r["fair"])):
        if side not in r:
            continue
        o, book = r[side]
        v = p * o - 1
        if best is None or v > best["value"]:
            best = {"side": side, "odds": o, "book": book, "p": round(p, 4), "value": round(v, 4)}
    if best is None or best["value"] < cfg["min_value"]:
        return None
    if best["value"] > cfg["max_value"]:
        r["suspect"] = True
        return None
    return best


# ------------------------------------------------------------------ matching
def find_match(event: dict, matches: list[dict], label) -> dict | None:
    """Our fixture for an API event: same competition, kick-off within 3 hours, both names alike."""
    try:
        t = parse_iso(event["commence_time"])
    except (KeyError, ValueError):
        return None
    best, bs = None, 0.0
    for m in matches:
        if abs(m["t"] - t) > 3 * 3600:
            continue
        sh = max(names.score(event.get("home_team") or "", n) for n in label(m["home"]["id"]))
        sa = max(names.score(event.get("away_team") or "", n) for n in label(m["away"]["id"]))
        if min(sh, sa) >= 0.45 and sh + sa > bs:
            best, bs = m, sh + sa
    return best


# ------------------------------------------------------------------ steps
def collect(st: dict, fx: dict, teams: dict, cfg: dict, api: Api, now: float) -> dict:
    """Read prices for matches about to start. Spends one credit per competition with a kick-off soon."""
    soon: dict[str, list[dict]] = {}
    horizon = now + cfg["window_minutes"] * 60
    for m in fx.get("matches") or []:
        if m.get("comp") in cfg["sports"] and not m.get("postponed") and now < m["t"] <= horizon:
            soon.setdefault(m["comp"], []).append(m)
    info = {"due": sum(map(len, soon.values())), "read": 0, "picks": 0, "unmatched": [], "errors": []}
    api.get("/v4/sports")   # free call: checks the key, even with no match due, and tells us what's left
    if not soon:
        return info
    index = teams.get("index") or {}

    def label(tid):
        t = index.get(tid) or []
        return [x for x in t[:2] if x] or [""]

    books = [cfg["exchange"], cfg["backup"], *cfg["bookmakers"]]
    for comp in sorted(soon, key=lambda c: -len(soon[c])):
        if api.remaining is not None and api.remaining <= cfg["keep_credits"]:
            info["errors"].append("Monthly credits are used up")
            break
        try:
            events = api.get(f"/v4/sports/{cfg['sports'][comp]}/odds", {
                "bookmakers": ",".join(books), "markets": "totals", "oddsFormat": "decimal", "dateFormat": "iso",
                "commenceTimeFrom": iso(now), "commenceTimeTo": iso(horizon + 300)})
            api.calls += 1
        except ApiError as e:
            info["errors"].append(f"{comp}: {e}")
            continue
        if not isinstance(events, list):
            info["errors"].append(f"{comp}: unexpected answer")
            continue
        for ev in events:
            m = find_match(ev, soon[comp], label)
            if not m:
                info["unmatched"].append(f"{comp}: {ev.get('home_team')} v {ev.get('away_team')}")
                continue
            if parse_iso(ev["commence_time"]) <= now or m["t"] <= now:
                continue    # never record a price after kick-off
            prices = book_prices(ev, now, cfg["max_price_age_minutes"] * 60)
            if not prices:
                continue
            r = reading(prices, cfg, now)
            c = candidate(r, cfg)
            info["read"] += 1
            rec = st["matches"].setdefault(m["id"], {"first": r})
            rec.update({"c": comp, "t": m["t"], "hn": label(m["home"]["id"])[-1], "an": label(m["away"]["id"])[-1], "last": r})
            if c and m["id"] not in st["picks"]:
                st["picks"][m["id"]] = {
                    **c, "c": comp, "t": m["t"], "hn": rec["hn"], "an": rec["an"], "src": r["src"], "at": int(now),
                    "mins": round((m["t"] - now) / 60), "rule": rule_id(cfg), "st": "pending"}
                info["picks"] += 1
    return info


def close_value(pk: dict, rec: dict | None) -> tuple[float | None, int | None]:
    """How good the pick's price was against the fair price at the last reading before kick-off."""
    last = (rec or {}).get("last") or {}
    if last.get("fair") is None or last["at"] <= pk["at"] or last["at"] >= pk["t"]:
        return None, None
    p = last["fair"] if pk["side"] == "over" else 1 - last["fair"]
    return round(p * pk["odds"] - 1, 4), round((pk["t"] - last["at"]) / 60)


def grade(st: dict, results: dict, now: float) -> int:
    by_id = {r["i"]: r for r in results.get("matches") or []}
    n = 0
    for mid, pk in st["picks"].items():
        if pk["st"] != "pending":
            continue
        r = by_id.get(mid)
        if r is not None and r.get("h90") is not None and r.get("a90") is not None:
            tot = r["h90"] + r["a90"]
            won = tot > LINE if pk["side"] == "over" else tot < LINE
            pk.update({"st": "won" if won else "lost", "sc": [r["h90"], r["a90"]],
                       "units": round(pk["odds"] - 1, 3) if won else -1.0})
        elif r is not None or now - pk["t"] > VOID_AFTER:
            pk.update({"st": "void", "units": 0.0})
        else:
            continue
        pk["cv"], pk["cmin"] = close_value(pk, st["matches"].get(mid))
        n += 1
    return n


def interval(xs: list[float]) -> dict:
    n = len(xs)
    if not n:
        return {"n": 0, "mean": None, "ci": None}
    mean = sum(xs) / n
    ci = 1.96 * math.sqrt(sum((x - mean) ** 2 for x in xs) / (n - 1) / n) if n > 1 else None
    return {"n": n, "mean": round(mean, 5), "ci": None if ci is None else round(ci, 5)}


def summarise(st: dict, cfg: dict) -> dict:
    rid = rule_id(cfg)
    mine = [p for p in st["picks"].values() if p["rule"] == rid]
    done = [p for p in mine if p["st"] in ("won", "lost")]
    clv = interval([p["cv"] for p in done if p.get("cv") is not None])
    roi = interval([p["units"] for p in done])

    def split(key):
        out = {}
        for p in done:
            b = out.setdefault(p[key], {"n": 0, "won": 0, "units": 0.0, "cvn": 0, "cvs": 0.0})
            b["n"] += 1
            b["won"] += p["st"] == "won"
            b["units"] = round(b["units"] + p["units"], 3)
            if p.get("cv") is not None:
                b["cvn"] += 1
                b["cvs"] = round(b["cvs"] + p["cv"], 5)
        return out

    if clv["n"] < MIN_CLV:
        verdict = "collecting"
    elif clv["mean"] - clv["ci"] > 0:
        verdict = "promising"
    elif clv["mean"] + clv["ci"] < 0:
        verdict = "no edge"
    else:
        verdict = "unclear"
    return {"rule": rid, "picks": len(mine), "pending": sum(p["st"] == "pending" for p in mine),
            "void": sum(p["st"] == "void" for p in mine), "graded": len(done), "won": sum(p["st"] == "won" for p in done),
            "units": round(sum(p["units"] for p in done), 3), "roi": roi, "clv": clv, "needed": MIN_CLV,
            "verdict": verdict, "matches": len(st["matches"]), "byBook": split("book"), "bySource": split("src"),
            "byComp": split("c"), "olderRules": len(st["picks"]) - len(mine)}


def prune(st: dict, now: float):
    st["matches"] = {k: v for k, v in st["matches"].items() if k in st["picks"] or now - v["t"] < KEEP_READINGS}


def run(data: str, prev: str, now: float | None = None, key: str | None = None) -> dict:
    now = now or time.time()
    cfg = read_json(CONFIG, None)
    st = read_json(os.path.join(prev, "tracker.json"), {}) or {}
    st.setdefault("matches", {})
    st.setdefault("picks", {})
    key = (os.environ.get("ODDS_API_KEY") if key is None else key) or ""
    status = {"at": iso(now), "state": "ok", "remaining": (st.get("status") or {}).get("remaining")}
    if not key.strip():
        status.update({"state": "no key", "message": "Add the ODDS_API_KEY secret to start collecting prices."})
    else:
        api = Api(key.strip())
        try:
            info = collect(st, read_json(os.path.join(data, "fixtures.json"), {}),
                           read_json(os.path.join(data, "teams.json"), {}), cfg, api, now)
            status.update(info)
            if info["errors"]:
                status.update({"state": "problem", "message": "; ".join(info["errors"][:3])})
        except ApiError as e:
            status.update({"state": "problem", "message": f"The odds service refused the request ({e})."})
        if api.remaining is not None:
            status["remaining"] = int(api.remaining)
    status["graded"] = grade(st, read_json(os.path.join(data, "results.json"), {}), now)
    prune(st, now)
    st.update({"v": 1, "status": status, "summary": summarise(st, cfg), "config": {
        k: cfg[k] for k in ("min_value", "max_value", "window_minutes", "exchange", "backup", "bookmakers")}})
    st["config"]["comps"] = list(cfg["sports"])
    os.makedirs(data, exist_ok=True)
    tmp = os.path.join(data, "tracker.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, separators=(",", ":"))
    os.replace(tmp, os.path.join(data, "tracker.json"))
    return st


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="site/data")
    ap.add_argument("--prev", default="datastore")
    a = ap.parse_args()
    st = run(a.data, a.prev)
    s, m = st["status"], st["summary"]
    print(f"tracker: {s['state']}; {s.get('due', 0)} matches due, {s.get('read', 0)} read, {s.get('picks', 0)} new picks, "
          f"{s['graded']} graded; credits left {s.get('remaining')}; total {m['picks']} picks")
    for x in (s.get("errors") or []) + [f"no match for {u}" for u in s.get("unmatched") or []]:
        print("  !", x)
    return 0


if __name__ == "__main__":
    sys.exit(main())
