"""Competitions GoalLine follows.

show=True  -> upcoming matches are listed and predicted on the site.
show=False -> collected for history only (rest days, last-10 tables, team ratings).
fd        -> football-data.co.uk division code (odds, closing lines, xG).
pool      -> rating pool for clubs whose domestic league we don't collect.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Comp:
    id: str
    name: str
    short: str
    region: str
    kind: str          # league | cup | continental | international
    show: bool = True
    fd: str | None = None
    pool: str | None = None
    since: str = "202407"   # first month (YYYYMM) to collect


COMPS: list[Comp] = [
    # Europe – domestic leagues
    Comp("eng.1", "Premier League", "EPL", "Europe", "league", fd="E0"),
    Comp("esp.1", "La Liga", "LaLiga", "Europe", "league", fd="SP1"),
    Comp("ger.1", "Bundesliga", "BUN", "Europe", "league", fd="D1"),
    Comp("ita.1", "Serie A", "SA", "Europe", "league", fd="I1"),
    Comp("fra.1", "Ligue 1", "L1", "Europe", "league", fd="F1"),
    Comp("ned.1", "Eredivisie", "ERE", "Europe", "league", fd="N1"),
    Comp("por.1", "Primeira Liga", "POR", "Europe", "league", fd="P1"),
    # UEFA
    Comp("uefa.champions", "Champions League", "UCL", "UEFA", "continental", pool="uefa"),
    Comp("uefa.europa", "Europa League", "UEL", "UEFA", "continental", pool="uefa"),
    Comp("uefa.europa.conf", "Conference League", "UECL", "UEFA", "continental", pool="uefa"),
    # North America
    Comp("usa.1", "MLS", "MLS", "North America", "league"),
    Comp("mex.1", "Liga MX", "LMX", "North America", "league"),
    Comp("concacaf.champions", "CONCACAF Champions Cup", "CCC", "North America", "continental", pool="concacaf"),
    # South Africa
    Comp("rsa.1", "Betway Premiership", "PSL", "South Africa", "league"),
    # CAF
    Comp("caf.champions", "CAF Champions League", "CAF CL", "Africa", "continental", pool="caf"),
    Comp("caf.confed", "CAF Confederation Cup", "CAF CC", "Africa", "continental", pool="caf"),
    Comp("caf.nations", "Africa Cup of Nations", "AFCON", "Africa", "international", pool="caf-nt"),
    # History only: domestic cups and qualifiers (rest days, last 10, ratings)
    Comp("eng.fa", "FA Cup", "FA Cup", "Europe", "cup", show=False, since="202501"),
    Comp("eng.league_cup", "Carabao Cup", "EFL Cup", "Europe", "cup", show=False, since="202501"),
    Comp("esp.copa_del_rey", "Copa del Rey", "Copa", "Europe", "cup", show=False, since="202501"),
    Comp("ger.dfb_pokal", "DFB-Pokal", "Pokal", "Europe", "cup", show=False, since="202501"),
    Comp("ita.coppa_italia", "Coppa Italia", "Coppa", "Europe", "cup", show=False, since="202501"),
    Comp("fra.coupe_de_france", "Coupe de France", "CdF", "Europe", "cup", show=False, since="202501"),
    Comp("ned.cup", "KNVB Beker", "KNVB", "Europe", "cup", show=False, since="202501"),
    Comp("por.taca.portugal", "Taça de Portugal", "Taça", "Europe", "cup", show=False, since="202501"),
    Comp("uefa.champions_qual", "UCL qualifying", "UCL Q", "UEFA", "continental", show=False, pool="uefa", since="202506"),
    Comp("uefa.europa_qual", "UEL qualifying", "UEL Q", "UEFA", "continental", show=False, pool="uefa", since="202506"),
    Comp("uefa.europa.conf_qual", "UECL qualifying", "UECL Q", "UEFA", "continental", show=False, pool="uefa", since="202506"),
    Comp("usa.open", "U.S. Open Cup", "USOC", "North America", "cup", show=False, since="202503"),
    Comp("concacaf.leagues.cup", "Leagues Cup", "LC", "North America", "cup", show=False, since="202507"),
    Comp("caf.nations_qual", "AFCON qualifying", "AFCON Q", "Africa", "international", show=False, pool="caf-nt", since="202409"),
    Comp("fifa.worldq.caf", "World Cup qualifying (CAF)", "WCQ", "Africa", "international", show=False, pool="caf-nt", since="202409"),
]

BY_ID = {c.id: c for c in COMPS}
LEAGUES = {c.id for c in COMPS if c.kind == "league"}
