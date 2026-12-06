"""Build GoalLine's data files.

python -m scraper.build --out site/data --prev datastore
"""
from __future__ import annotations

import argparse
import json
import os
import time
from bisect import bisect_right
from datetime import datetime, timedelta, timezone

from . import espn, fdata, names
from .comps import BY_ID, COMPS, LEAGUES
from .net import DAY, HOUR, Fetcher

TIME_BUDGET = 60 * float(os.environ.get("GL_TIME_BUDGET_MIN", 22))
KEEP_DAYS = 31 * 30          # results kept in the database (~30 months)
WINDOW_BACK = 36 * HOUR      # recently finished matches stay in fixtures.json for grading
WINDOW_AHEAD = 8 * DAY
T0 = time.time()


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def over_budget(frac=1.0) -> bool:
    return time.time() - T0 > TIME_BUDGET * frac


def months(since: str, until: datetime) -> list[str]:
    y, m = int(since[:4]), int(since[4:])
    out = []
    while (y, m) <= (until.year, until.month):
        out.append(f"{y}{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return default


class Builder:
    def __init__(self, f: Fetcher, prev_dir: str | None):
        self.f = f
        self.now = datetime.now(timezone.utc)
        self.nowts = int(self.now.timestamp())
        self.matches: dict[str, dict] = {}
        self.teams: dict[str, dict] = {}
        self.standings: dict[str, dict] = {}
        self.errors: list[str] = []
        self.use_limit = True
        self.month_status: dict[str, str] = {}
        prev = prev_dir or ""
        self.prev_results = read_json(os.path.join(prev, "results.json"), {})
        self.odds_archive = read_json(os.path.join(prev, "odds_archive.json"), {})
        self.prev_fixtures = read_json(os.path.join(prev, "fixtures.json"), {})

    # ------------------------------------------------------------ ESPN
    def month_ttl(self, ym: str) -> float:
        cur = f"{self.now.year}{self.now.month:02d}"
        nxt_dt = (self.now.replace(day=1) + timedelta(days=32))
        nxt = f"{nxt_dt.year}{nxt_dt.month:02d}"
        prv_dt = (self.now.replace(day=1) - timedelta(days=1))
        prv = f"{prv_dt.year}{prv_dt.month:02d}"
        if ym == cur:
            return 50 * 60
        if ym == nxt:
            return 3 * HOUR
        if ym == prv:
            return 12 * HOUR if self.now.day <= 3 else 3 * DAY
        if ym > nxt:
            return 12 * HOUR
        return 60 * DAY  # finished months don't change

    def self_test(self):
        ym = f"{self.now.year}{self.now.month:02d}"
        txt = self.f.get(espn.month_url("eng.1", ym, True), ttl=self.month_ttl(ym))
        if txt is None or '"events"' not in txt:
            log("scoreboard rejected the limit parameter; collecting without it")
            self.use_limit = False

    def collect_espn(self, phase: str):
        last_month = self.now + timedelta(days=9)
        # Collect the current window first so a slow run still produces fresh fixtures.
        cur = [f"{self.now.year}{self.now.month:02d}", f"{last_month.year}{last_month.month:02d}"]
        jobs = []
        for c in COMPS:
            ms = months(c.since, last_month)
            for ym in reversed(ms):
                prio = 0 if ym in cur else 1
                jobs.append((prio, c.id, ym))
        jobs = [j for j in jobs if (j[0] == 0) == (phase == "current")]
        got = 0
        for prio, cid, ym in jobs:
            if prio and over_budget(0.75):
                self.errors.append("time budget reached while backfilling history")
                break
            url = espn.month_url(cid, ym, self.use_limit)
            txt = self.f.get(url, ttl=self.month_ttl(ym))
            key = f"{cid}:{ym}"
            if txt is None:
                self.month_status[key] = "missing"
                continue
            ms, ts = espn.parse_scoreboard(txt, cid)
            self.month_status[key] = f"{len(ms)}"
            for m in ms:
                old = self.matches.get(m["id"])
                if old and old["comp"] != cid:
                    continue  # the same event listed under two slugs; keep the first
                self.matches[m["id"]] = m
            for tid, t in ts.items():
                self.teams.setdefault(tid, t)
            got += 1
        log(f"ESPN {phase}: {got} month pages, {len(self.matches)} matches, {len(self.teams)} teams")

    def collect_standings(self):
        for c in COMPS:
            if not c.show:
                continue
            txt = self.f.get(espn.standings_url(c.id), ttl=3 * HOUR)
            if txt:
                st = espn.parse_standings(txt)
                if st:
                    self.standings[c.id] = st
        log(f"standings for {len(self.standings)} competitions")

    # ------------------------------------------------------------ football-data
    def collect_fd(self):
        div_to_comp = {c.fd: c.id for c in COMPS if c.fd}
        divs = set(div_to_comp)
        rows = []
        txt = self.f.get(fdata.FIXTURES, ttl=2 * HOUR, validate=fdata.looks_like_csv)
        upcoming = fdata.parse(txt, divs)
        codes = fdata.season_codes(self.now, 3)
        for i, code in enumerate(codes):
            for div in sorted(divs):
                t = self.f.get(fdata.season_url(code, div), ttl=(10 * HOUR if i == 0 else 30 * DAY), validate=fdata.looks_like_csv)
                rows += fdata.parse(t, divs)
        log(f"football-data: {len(upcoming)} upcoming rows, {len(rows)} result rows")
        # past seasons for the model back-test (scripts/backtest.mjs)
        os.makedirs("work", exist_ok=True)
        with open("work/fd_hist.json", "w", encoding="utf-8") as fh:
            json.dump([r for r in rows if r["hg"] is not None], fh, separators=(",", ":"))
        # index ESPN matches by comp for matching
        by_comp: dict[str, list[dict]] = {}
        for m in self.matches.values():
            by_comp.setdefault(m["comp"], []).append(m)
        for lst in by_comp.values():
            lst.sort(key=lambda m: m["t"])
        cache: dict[tuple, float] = {}

        def sim(a, tid):
            k = (a, tid)
            if k not in cache:
                t = self.teams.get(tid) or {}
                cache[k] = max(names.score(a, t.get("name") or ""), names.score(a, t.get("short") or ""))
            return cache[k]

        def find(row):
            comp = div_to_comp.get(row["div"])
            lst = by_comp.get(comp) or []
            tlist = [m["t"] for m in lst]
            lo = bisect_right(tlist, row["t"] - 40 * HOUR)
            hi = bisect_right(tlist, row["t"] + 40 * HOUR)
            best, bs = None, 0.0
            for m in lst[lo:hi]:
                s1, s2 = sim(row["home"], m["h"]), sim(row["away"], m["a"])
                if min(s1, s2) < 0.45:
                    continue
                if s1 + s2 > bs:
                    best, bs = m, s1 + s2
            return best

        matched = 0
        for r in rows:
            m = find(r)
            if not m:
                continue
            matched += 1
            if r["hxg"] is not None and r["axg"] is not None:
                m["xg"] = [r["hxg"], r["axg"]]
            close = r["close"] or r["pre"]
            if close:
                m["fdClose"] = {"line": 2.5, **close}
        up = 0
        for r in upcoming:
            m = find(r)
            if m and r["pre"] and m["state"] == "pre":
                m["fdOdds"] = {"line": 2.5, **r["pre"], "src": "football-data"}
                if r["b365"]:
                    m["fdOdds"]["b365"] = r["b365"]
                up += 1
        log(f"football-data matched: {matched}/{len(rows)} results, {up}/{len(upcoming)} upcoming")

    # ------------------------------------------------------------ assemble
    def merge_previous(self):
        """Keep finished matches from the last run if a month page couldn't be fetched this time."""
        prev = self.prev_results.get("matches") or []
        added = 0
        for p in prev:
            if p["i"] in self.matches:
                continue
            self.matches[p["i"]] = {
                "id": p["i"], "comp": p["c"], "t": p["t"], "season": p.get("s", ""), "state": "post",
                "status": p.get("st", "FULL_TIME"), "done": True, "h": p["h"], "a": p["a"],
                "hs": p.get("hg"), "as": p.get("ag"), "h90": p.get("h90"), "a90": p.get("a90"),
                "et": bool(p.get("et")), "pens": bool(p.get("pen")), "neutral": bool(p.get("n")),
                "xg": p.get("x"), "fdClose": p.get("k"),
            }
            added += 1
        for tid, t in (self.prev_results.get("teams") or {}).items():
            if tid not in self.teams:
                self.teams[tid] = {"id": tid, "name": t[0], "short": t[1], "abbr": t[2], "logo": t[3], "color": t[4] if len(t) > 4 else None}
        if added:
            log(f"kept {added} finished matches from the previous run")

    def update_odds_archive(self):
        for m in self.matches.values():
            if m["state"] != "pre" or m["t"] <= self.nowts:
                continue
            o = m.get("fdOdds") or m.get("odds")
            if o:
                self.odds_archive[m["id"]] = {"line": o["line"], "over": o["over"], "under": o["under"],
                                              "book": o.get("book"), "at": self.nowts}
        cutoff = self.nowts - KEEP_DAYS * DAY
        self.odds_archive = {k: v for k, v in self.odds_archive.items()
                             if (self.matches.get(k) or {}).get("t", self.nowts) > cutoff}

    def tables(self):
        """Replay each league season to know every team's position before each match."""
        seasons: dict[tuple, list[dict]] = {}
        for m in self.matches.values():
            if m["comp"] in LEAGUES and m["done"] and m.get("hs") is not None and espn.is_table_season(m.get("season")):
                seasons.setdefault((m["comp"], m["season"]), []).append(m)
        self.pos_before: dict[str, tuple] = {}
        self.snapshots: dict[str, list] = {}  # team -> [(t, comp, pos, n)]
        for (comp, season), lst in seasons.items():
            lst.sort(key=lambda m: m["t"])
            tab: dict[str, list] = {}

            def rank():
                order = sorted(tab.items(), key=lambda kv: (-kv[1][0], -kv[1][1], -kv[1][2]))
                return {tid: i + 1 for i, (tid, _) in enumerate(order)}

            r = {}
            for m in lst:
                self.pos_before[m["id"]] = (r.get(m["h"]), r.get(m["a"]))
                for tid, gf, ga in ((m["h"], m["hs"], m["as"]), (m["a"], m["as"], m["hs"])):
                    row = tab.setdefault(tid, [0, 0, 0, 0])
                    row[0] += 3 if gf > ga else 1 if gf == ga else 0
                    row[1] += gf - ga
                    row[2] += gf
                    row[3] += 1
                r = rank()
                for tid in (m["h"], m["a"]):
                    self.snapshots.setdefault(tid, []).append((m["t"], comp, r[tid], len(tab)))
        for v in self.snapshots.values():
            v.sort()

    def league_pos_at(self, tid: str, t: int):
        snaps = self.snapshots.get(tid) or []
        i = bisect_right([s[0] for s in snaps], t - 1) - 1
        if i < 0:
            return None
        st, comp, pos, n = snaps[i]
        if t - st > 120 * DAY:
            return None
        return {"pos": pos, "of": n, "comp": comp}

    def team_games(self):
        games: dict[str, list[dict]] = {}
        for m in self.matches.values():
            if m["done"] and m.get("hs") is not None:
                games.setdefault(m["h"], []).append(m)
                games.setdefault(m["a"], []).append(m)
        for v in games.values():
            v.sort(key=lambda m: m["t"], reverse=True)
        return games

    def closing(self, m):
        o = self.odds_archive.get(m["id"])
        if o:
            return {"line": o["line"], "over": o["over"], "under": o["under"], "book": o.get("book")}
        if m.get("fdClose"):
            c = m["fdClose"]
            return {"line": 2.5, "over": c["over"], "under": c["under"], "book": c.get("book")}
        return None

    def game_row(self, m, tid):
        home = m["h"] == tid
        opp = m["a"] if home else m["h"]
        gf, ga = (m["hs"], m["as"]) if home else (m["as"], m["hs"])
        g90 = (m["h90"], m["a90"]) if m.get("h90") is not None else (None, None)
        tot90 = None if g90[0] is None else g90[0] + g90[1]
        pb = self.pos_before.get(m["id"])
        opp_pos = None
        if pb:
            p = pb[1] if home else pb[0]
            if p:
                opp_pos = {"pos": p, "comp": m["comp"]}
        if not opp_pos:
            lp = self.league_pos_at(opp, m["t"])
            if lp:
                opp_pos = {"pos": lp["pos"], "comp": lp["comp"]}
        res = "W" if gf > ga else "L" if gf < ga else "D"
        row = {
            "id": m["id"], "t": m["t"], "c": m["comp"], "ha": "H" if home else "A",
            "opp": opp, "gf": gf, "ga": ga, "r": res,
            "tot": tot90, "o25": None if tot90 is None else tot90 > 2.5,
            "btts": None if g90[0] is None else (g90[0] > 0 and g90[1] > 0),
            "et": m.get("et") or None, "pens": m.get("pens") or None,
            "oppPos": opp_pos, "line": self.closing(m), "n": m.get("neutral") or None,
        }
        if m.get("xg"):
            row["xg"] = m["xg"] if home else [m["xg"][1], m["xg"][0]]
        return {k: v for k, v in row.items() if v is not None}

    def domestic_league(self, games):
        cnt = {}
        for m in games[:40]:
            if m["comp"] in LEAGUES:
                cnt[m["comp"]] = cnt.get(m["comp"], 0) + 1
        return max(cnt, key=cnt.get) if cnt else None

    def write(self, out: str):
        os.makedirs(out, exist_ok=True)
        cutoff = self.nowts - KEEP_DAYS * DAY
        self.tables()
        games = self.team_games()

        # ---- fixtures window
        fixtures = []
        for m in self.matches.values():
            c = BY_ID.get(m["comp"])
            if not c or not c.show:
                continue
            if not (self.nowts - WINDOW_BACK <= m["t"] <= self.nowts + WINDOW_AHEAD):
                continue
            fixtures.append(m)
        fixtures.sort(key=lambda m: (m["t"], m["comp"]))
        in_fix = set()
        fx_out = []
        # If this run couldn't load a competition's current fixtures, keep last run's rows for it.
        cur = f"{self.now.year}{self.now.month:02d}"
        stale = {c.id for c in COMPS if c.show and self.month_status.get(f"{c.id}:{cur}") == "missing"}
        for row in self.prev_fixtures.get("matches") or []:
            if row.get("comp") in stale and row["t"] >= self.nowts - WINDOW_BACK:
                fx_out.append({**row, "stale": True})
                in_fix.update((row["home"]["id"], row["away"]["id"]))
        for m in fixtures:
            if m["comp"] in stale:
                continue
            st = self.standings.get(m["comp"], {})
            sides = {}
            for side, tid in (("home", m["h"]), ("away", m["a"])):
                in_fix.add(tid)
                g = games.get(tid, [])
                dom = self.domestic_league(g)
                pos = st.get(tid)
                if not pos and dom and dom != m["comp"]:
                    p2 = self.standings.get(dom, {}).get(tid)
                    if p2:
                        pos = {**p2, "comp": dom}
                form = [self.game_row(x, tid)["r"] for x in g if x["t"] < m["t"]][:5]
                sides[side] = {"id": tid, "pos": pos, "form": "".join(form), "league": dom}
            odds = m.get("fdOdds") or m.get("odds")
            if m.get("fdOdds") and m.get("odds") and m["odds"]["line"] != 2.5:
                odds = {**m["fdOdds"], "alt": m["odds"]}
            row = {
                "id": m["id"], "comp": m["comp"], "t": m["t"], "state": m["state"], "status": m["status"],
                "detail": m.get("detail"), "clock": m.get("clock"), "hs": m.get("hs"), "as": m.get("as"),
                "h90": m.get("h90"), "a90": m.get("a90"), "et": m.get("et"), "pens": m.get("pens"),
                "done": m["done"], "postponed": m.get("postponed"), "neutral": m.get("neutral"),
                "venue": m.get("venue"), "note": m.get("note"), "season": m.get("season"),
                "home": sides["home"], "away": sides["away"], "odds": odds,
                "espnOdds": m.get("odds") if m.get("fdOdds") else None,
            }
            fx_out.append({k: v for k, v in row.items() if v is not None and v is not False})

        fx_out.sort(key=lambda r: (r["t"], r["comp"]))

        # ---- teams (last 10 + h2h) for every team in the window
        teams_out = {}
        for tid in in_fix:
            g = games.get(tid, [])
            t = self.teams.get(tid, {})
            teams_out[tid] = {
                "id": tid, "name": t.get("name"), "short": t.get("short"), "abbr": t.get("abbr"),
                "logo": t.get("logo"), "color": t.get("color"), "league": self.domestic_league(g),
                "last10": [self.game_row(x, tid) for x in g[:10]],
            }
        h2h = {}
        for m in fixtures:
            key = f"{m['h']}-{m['a']}"
            gs = [x for x in games.get(m["h"], []) if {x["h"], x["a"]} == {m["h"], m["a"]} and x["t"] < m["t"]][:6]
            h2h[key] = [self.game_row(x, m["h"]) for x in gs]
        # opponent names/logos referenced in tables
        refs = set(in_fix)
        for tv in teams_out.values():
            refs.update(r["opp"] for r in tv["last10"])
        team_index = {tid: [self.teams.get(tid, {}).get(k) for k in ("name", "short", "abbr", "logo")] for tid in refs}

        comps = [{"id": c.id, "name": c.name, "short": c.short, "region": c.region, "kind": c.kind}
                 for c in COMPS if c.show]
        gen = self.now.strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(os.path.join(out, "fixtures.json"), "w", encoding="utf-8") as f:
            json.dump({"generated": gen, "comps": comps, "matches": fx_out,
                       "standings": {k: v for k, v in self.standings.items()}}, f, separators=(",", ":"))
        with open(os.path.join(out, "teams.json"), "w", encoding="utf-8") as f:
            json.dump({"generated": gen, "teams": teams_out, "index": team_index, "h2h": h2h}, f, separators=(",", ":"))

        # ---- results database for the model
        res = []
        for m in sorted(self.matches.values(), key=lambda m: m["t"]):
            if not m["done"] or m["t"] < cutoff or m.get("hs") is None:
                continue
            r = {"i": m["id"], "c": m["comp"], "t": m["t"], "h": m["h"], "a": m["a"], "hg": m["hs"], "ag": m["as"],
                 "h90": m.get("h90"), "a90": m.get("a90"), "s": m.get("season")}
            if m.get("neutral"):
                r["n"] = 1
            if m.get("et"):
                r["et"] = 1
            if m.get("pens"):
                r["pen"] = 1
            if m.get("xg"):
                r["x"] = m["xg"]
            if m.get("fdClose"):
                r["k"] = m["fdClose"]
            res.append(r)
        used = {r["h"] for r in res} | {r["a"] for r in res} | in_fix
        tix = {tid: [self.teams[tid].get(k) for k in ("name", "short", "abbr", "logo", "color")]
               for tid in used if tid in self.teams}
        with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as f:
            cmeta = {c.id: {"name": c.name, "short": c.short, "kind": c.kind, "pool": c.pool, "show": c.show} for c in COMPS}
            json.dump({"generated": gen, "comps": cmeta, "teams": tix, "matches": res}, f, separators=(",", ":"))
        with open(os.path.join(out, "odds_archive.json"), "w", encoding="utf-8") as f:
            json.dump(self.odds_archive, f, separators=(",", ":"))
        meta = {
            "generated": gen, "fetch": self.f.stats, "deadHosts": sorted(self.f.dead_hosts),
            "slowest": self.f.slow, "errors": self.errors[:50], "fixtures": len(fx_out), "results": len(res),
            "missingMonths": sorted(k for k, v in self.month_status.items() if v == "missing")[:80],
            "seconds": round(time.time() - T0),
        }
        with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
            meta["rejected"] = self.f.rejected
            json.dump(meta, f, indent=1)
        log(f"wrote {len(fx_out)} fixtures, {len(teams_out)} teams, {len(res)} results; fetch stats {self.f.stats}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--prev", default="datastore")
    ap.add_argument("--offline", action="store_true")
    a = ap.parse_args()
    f = Fetcher(offline=a.offline)
    b = Builder(f, a.prev)
    b.self_test()
    b.collect_espn("current")
    b.collect_standings()
    b.collect_espn("history")
    b.merge_previous()
    try:
        b.collect_fd()
    except Exception as e:  # odds are optional; never lose a run over them
        b.errors.append(f"football-data: {e!r}")
        log("football-data step failed:", repr(e))
    b.update_odds_archive()
    b.write(a.out)


if __name__ == "__main__":
    main()
