"""ESPN public JSON feeds (the same ones espn.com loads): fixtures, results, standings, odds."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer"
STANDINGS = "https://site.api.espn.com/apis/v2/sports/soccer"

ET_STATUSES = ("AET", "PEN", "EXTRA", "SHOOTOUT")


def month_url(comp: str, yyyymm: str, limit: bool = True) -> str:
    return f"{BASE}/{comp}/scoreboard?dates={yyyymm}" + ("&limit=500" if limit else "")


def standings_url(comp: str) -> str:
    return f"{STANDINGS}/{comp}/standings"


def ts(iso: str | None) -> int | None:
    if not iso:
        return None
    try:
        return int(datetime.strptime(iso.replace("Z", ""), "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        try:
            return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())
        except ValueError:
            return None


def american_to_decimal(v) -> float | None:
    try:
        x = float(str(v).replace("+", ""))
    except (TypeError, ValueError):
        return None
    if abs(x) < 100:
        return None
    return round(1 + (x / 100 if x > 0 else 100 / -x), 3)


def _logo(team: dict) -> str | None:
    if team.get("logo"):
        return team["logo"]
    for l in team.get("logos") or []:
        if "default" in (l.get("rel") or []) or l.get("href"):
            return l.get("href")
    return None


def _minute(display: str | None) -> int | None:
    m = re.match(r"\s*(\d+)", display or "")
    return int(m.group(1)) if m else None


def score90(comp: dict, status_name: str, hs: int | None, as_: int | None, home_id: str):
    """Score after 90 minutes plus stoppage time. Extra time and shootouts don't count."""
    if hs is None or as_ is None:
        return None, None
    if not any(k in status_name for k in ET_STATUSES):
        return hs, as_
    details = comp.get("details") or []
    goals = [d for d in details if d.get("scoringPlay") and not d.get("shootout")]
    if not goals:
        return (0, 0) if hs + as_ == 0 else (None, None)
    if len(goals) != hs + as_:
        return None, None  # the goal list is incomplete, so we can't split regulation from extra time
    h = a = 0
    for g in goals:
        minute = _minute((g.get("clock") or {}).get("displayValue"))
        if minute is None:
            return None, None
        if minute > 90:
            continue
        if str((g.get("team") or {}).get("id")) == home_id:
            h += 1
        else:
            a += 1
    return h, a


def parse_odds(comp: dict) -> dict | None:
    for o in comp.get("odds") or []:
        if not o:
            continue
        line = o.get("overUnder")
        tot = o.get("total") or {}
        over = (tot.get("over") or {})
        under = (tot.get("under") or {})
        close_o = (over.get("close") or {}).get("odds") or o.get("overOdds")
        close_u = (under.get("close") or {}).get("odds") or o.get("underOdds")
        lo = (over.get("close") or {}).get("line") or ""
        try:
            if line is None and lo:
                line = float(lo.lstrip("ou"))
        except ValueError:
            line = None
        do, du = american_to_decimal(close_o), american_to_decimal(close_u)
        if line is None or not do or not du:
            continue
        op_o = american_to_decimal((over.get("open") or {}).get("odds"))
        op_u = american_to_decimal((under.get("open") or {}).get("odds"))
        op_line = (over.get("open") or {}).get("line") or ""
        try:
            op_line = float(op_line.lstrip("ou")) if op_line else None
        except ValueError:
            op_line = None
        return {
            "line": float(line), "over": do, "under": du,
            "book": (o.get("provider") or {}).get("name") or "Bookmaker", "src": "espn",
            "open": {"line": op_line, "over": op_o, "under": op_u} if op_o and op_u else None,
        }
    return None


def parse_scoreboard(text: str, comp_id: str):
    """Return (matches, teams) from one scoreboard payload."""
    try:
        d = json.loads(text)
    except (TypeError, json.JSONDecodeError):
        return [], {}
    matches, teams = [], {}
    for e in d.get("events") or []:
        comps = e.get("competitions") or []
        if not comps:
            continue
        c = comps[0]
        cs = c.get("competitors") or []
        home = next((x for x in cs if x.get("homeAway") == "home"), None)
        away = next((x for x in cs if x.get("homeAway") == "away"), None)
        if not home or not away:
            continue
        st = (c.get("status") or e.get("status") or {})
        stype = st.get("type") or {}
        name = stype.get("name") or ""
        state = stype.get("state") or "pre"
        for side in (home, away):
            t = side.get("team") or {}
            tid = str(t.get("id") or side.get("id"))
            if tid and tid not in teams:
                teams[tid] = {
                    "id": tid, "name": t.get("displayName") or t.get("name"),
                    "short": t.get("shortDisplayName") or t.get("displayName"),
                    "abbr": t.get("abbreviation"), "logo": _logo(t),
                    "color": t.get("color"), "alt": t.get("alternateColor"),
                }

        def sc(side):
            try:
                return int(float(side.get("score"))) if side.get("score") not in (None, "") and state != "pre" else None
            except (TypeError, ValueError):
                return None

        hs, as_ = sc(home), sc(away)
        hid, aid = str(home.get("id") or home["team"]["id"]), str(away.get("id") or away["team"]["id"])
        done = bool(stype.get("completed")) and state == "post"
        h90, a90 = score90(c, name, hs, as_, hid) if done else (None, None)
        notes = [n.get("headline") for n in (c.get("notes") or []) if n.get("headline")]
        season = e.get("season") or {}
        slug = season.get("slug") or ""
        if "all-star" in slug or "allstar" in slug:
            continue  # exhibition
        m = {
            "id": str(e.get("id")), "comp": comp_id, "t": ts(c.get("date") or e.get("date")),
            "season": f'{season.get("year") or ""}:{slug}',
            "state": state, "status": name.replace("STATUS_", ""), "detail": stype.get("shortDetail") or stype.get("detail"),
            "clock": st.get("displayClock") if state == "in" else None,
            "done": done, "h": hid, "a": aid, "hs": hs, "as": as_, "h90": h90, "a90": a90,
            "et": any(k in name for k in ET_STATUSES),
            "pens": "PEN" in name or "SHOOTOUT" in name,
            "neutral": bool(c.get("neutralSite")),
            "venue": ((c.get("venue") or {}).get("fullName")),
            "note": "; ".join(notes) or None,
            "hForm": home.get("form"), "aForm": away.get("form"),
            "odds": parse_odds(c) if state == "pre" else None,
            "postponed": name in ("STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_ABANDONED", "STATUS_SUSPENDED", "STATUS_FORFEIT"),
        }
        if m["t"]:
            matches.append(m)
    return matches, teams


KNOCKOUT = re.compile(r"playoff|final|seed|place|cup|relegation|promotion|play-in|liguilla|championship-round", re.I)


def is_table_season(season_key: str) -> bool:
    """True for a league's regular season (where a table makes sense), false for play-off rounds."""
    return not KNOCKOUT.search(season_key or "")


def parse_standings(text: str) -> dict:
    """team id -> {pos, group, gp, pts, gd, gf, ga}"""
    try:
        d = json.loads(text)
    except (TypeError, json.JSONDecodeError):
        return {}
    out = {}
    groups = d.get("children") or ([d] if d.get("standings") else [])
    multi = len(groups) > 1
    for g in groups:
        gname = g.get("abbreviation") or g.get("name") or ""
        gname = re.sub(r"^.*-\s*", "", gname) if multi else ""
        gname = gname.replace("Eastern Conference", "East").replace("Western Conference", "West")
        for en in ((g.get("standings") or {}).get("entries") or []):
            t = en.get("team") or {}
            tid = str(t.get("id") or "")
            stats = {s.get("name"): s.get("value") for s in en.get("stats") or []}
            if not tid:
                continue
            out[tid] = {
                "pos": int(stats.get("rank") or 0) or None, "group": gname or None,
                "gp": int(stats.get("gamesPlayed") or 0), "pts": int(stats.get("points") or 0),
                "gf": int(stats.get("pointsFor") or 0), "ga": int(stats.get("pointsAgainst") or 0),
                "w": int(stats.get("wins") or 0), "d": int(stats.get("ties") or 0), "l": int(stats.get("losses") or 0),
                "note": (en.get("note") or {}).get("description"),
            }
    # Fill missing ranks by points order within group
    if any(v["pos"] is None for v in out.values()):
        by = {}
        for tid, v in out.items():
            by.setdefault(v["group"], []).append((tid, v))
        for lst in by.values():
            lst.sort(key=lambda kv: (-kv[1]["pts"], -(kv[1]["gf"] - kv[1]["ga"]), -kv[1]["gf"]))
            for i, (tid, v) in enumerate(lst):
                if v["pos"] is None:
                    v["pos"] = i + 1
    return out
