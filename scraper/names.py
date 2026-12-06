"""Team-name matching between ESPN and football-data.co.uk."""
from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

STOP = {"fc", "cf", "afc", "sc", "ac", "as", "ssc", "sv", "vfl", "vfb", "tsg", "fsv", "bv", "rc", "cd", "ud", "sd",
        "rcd", "ca", "club", "de", "del", "la", "le", "1", "04", "05", "1899", "1846", "1907", "1909", "1910", "1913",
        "calcio", "us", "stade", "olympique", "ogc", "losc", "fk", "nk", "and", "albion"}

# football-data short names that don't share a token with ESPN's names
ALIAS = {
    "man united": "manchester united", "man city": "manchester city", "nott'm forest": "nottingham forest",
    "spurs": "tottenham", "wolves": "wolverhampton", "sheffield weds": "sheffield wednesday",
    "ath madrid": "atletico madrid", "ath bilbao": "athletic club", "sociedad": "real sociedad",
    "espanol": "espanyol", "betis": "real betis", "vallecano": "rayo vallecano", "celta": "celta vigo",
    "alaves": "alaves", "m'gladbach": "monchengladbach", "ein frankfurt": "eintracht frankfurt",
    "fc koln": "koln", "leverkusen": "bayer leverkusen", "dortmund": "borussia dortmund",
    "bayern munich": "bayern munich", "rb leipzig": "rb leipzig", "hertha": "hertha berlin",
    "st pauli": "st. pauli", "inter": "internazionale", "milan": "ac milan", "roma": "as roma",
    "verona": "hellas verona", "paris sg": "paris saint-germain", "st etienne": "saint-etienne",
    "psv eindhoven": "psv", "for sittard": "fortuna sittard", "nijmegen": "nec", "go ahead eagles": "go ahead eagles",
    "sp lisbon": "sporting cp", "sp braga": "braga", "guimaraes": "vitoria guimaraes", "pacos ferreira": "pacos de ferreira",
}


def norm(name: str) -> str:
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " and ").replace(".", " ").replace("-", " ").replace("'", "")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokens(name: str) -> set[str]:
    n = norm(ALIAS.get((name or "").lower().strip(), name))
    toks = {t for t in n.split() if t not in STOP}
    return toks or set(n.split())


def score(a: str, b: str) -> float:
    """0..1 similarity between two team names (share of the shorter name's words found in the other)."""
    ta, tb = tokens(a), tokens(b)
    if not ta or not tb:
        return 0.0
    inter = len(ta & tb)
    pre = sum(1 for x in ta - tb for y in tb - ta if (x.startswith(y) or y.startswith(x)) and min(len(x), len(y)) >= 4)
    cov = min(1.0, (inter + 0.8 * pre) / min(len(ta), len(tb))) - 0.04 * (len(ta | tb) - max(len(ta), len(tb)))
    seq = SequenceMatcher(None, " ".join(sorted(ta)), " ".join(sorted(tb))).ratio()
    return max(0.0, cov, 0.8 * seq if seq > 0.75 else 0.0)
