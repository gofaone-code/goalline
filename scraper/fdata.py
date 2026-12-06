"""football-data.co.uk free CSVs: upcoming over/under 2.5 odds, closing lines, results and xG."""
from __future__ import annotations

import csv
import io
from datetime import datetime, timezone

BASE = "https://www.football-data.co.uk"
FIXTURES = f"{BASE}/fixtures.csv"


def season_url(code: str, div: str) -> str:
    return f"{BASE}/mmz4281/{code}/{div}.csv"


def season_codes(today: datetime, back: int = 3) -> list[str]:
    """e.g. Dec 2026 -> ['2627', '2526', '2425'] (season starts in July)."""
    y = today.year if today.month >= 7 else today.year - 1
    out = []
    for i in range(back):
        a = y - i
        out.append(f"{a % 100:02d}{(a + 1) % 100:02d}")
    return out


def looks_like_csv(text: str | None) -> bool:
    head = (text or "")[:400]
    return "HomeTeam" in head or ("Home" in head and "Away" in head and "," in head)


def _f(v):
    try:
        x = float(v)
        return x if x > 1.0 else None
    except (TypeError, ValueError):
        return None


def _date(d: str, t: str | None) -> int | None:
    d = (d or "").strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%y"):
        try:
            dt = datetime.strptime(d, fmt)
            break
        except ValueError:
            dt = None
    if not dt:
        return None
    # UK local time; good enough for matching to within a day
    if t and ":" in t:
        hh, mm = t.split(":")[:2]
        dt = dt.replace(hour=int(hh), minute=int(mm))
    else:
        dt = dt.replace(hour=15)
    return int(dt.replace(tzinfo=timezone.utc).timestamp())


def parse(text: str | None, divs: set[str] | None = None) -> list[dict]:
    if not text:
        return []
    for bom in ("\ufeff", "\u00ef\u00bb\u00bf"):  # byte-order mark, as UTF-8 or mis-decoded as Latin-1
        if text.startswith(bom):
            text = text[len(bom):]
    rows = []
    for r in csv.DictReader(io.StringIO(text)):
        div = (r.get("Div") or "").strip()
        if divs and div not in divs:
            continue
        home, away = (r.get("HomeTeam") or "").strip(), (r.get("AwayTeam") or "").strip()
        t = _date(r.get("Date"), r.get("Time"))
        if not home or not away or not t:
            continue

        def pair(*prefixes):
            for p in prefixes:
                o, u = _f(r.get(f"{p}>2.5")), _f(r.get(f"{p}<2.5"))
                if o and u:
                    return {"over": o, "under": u, "book": p}
            return None

        def num(k):
            try:
                return float(r[k]) if r.get(k) not in (None, "") else None
            except ValueError:
                return None

        rows.append({
            "div": div, "t": t, "home": home, "away": away,
            "hg": None if num("FTHG") is None else int(num("FTHG")),
            "ag": None if num("FTAG") is None else int(num("FTAG")),
            "hxg": num("HxG"), "axg": num("AxG"),
            "pre": pair("Avg", "B365", "Max"),
            "close": pair("AvgC", "B365C", "PC", "MaxC"),
            "b365": pair("B365"),
        })
    return rows
