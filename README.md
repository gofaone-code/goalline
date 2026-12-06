# GoalLine

**Live site: https://gofaone-code.github.io/goalline/**

Over/under goals predictions for the next 7 days of football, in your own time zone, with a reason for every pick and a public track record. Built the same way as [OctagonIQ](https://github.com/gofaone-code/octagon-iq): free GitHub Pages hosting and a scheduled GitHub Actions workflow that collects data, predicts, grades and redeploys.

## What it shows

- **Best bets this week:** every over/under selection at 70% or higher, sorted by probability (or by edge), with an *Unders only* filter. Each shows the bookmaker's odds and our edge where a price exists, or the fair odds where it doesn't.
- **Upcoming matches** for the next 7 days, grouped by day and competition, with league tabs, a team search, a pick filter and a countdown to the next kick-off. Times are shown in the visitor's own time zone. Finished matches drop off the list automatically and move into the track record once graded.
- **Each match:** crests, league positions, form (last 5), the probability ladder for Over/Under 0.5–4.5, expected goals for each side, the main pick (O/U 2.5) and the bookmaker line with its implied probability.
- **Breakdown panel:** *Why this pick* in plain sentences, *What moved the needle* (each factor's push on Over 2.5), the full over/under and both-teams-to-score table, a grid of the most likely scorelines, each team's last 10 matches (date, competition, home/away, opponent and their league position at the time, score, 90-minute goals, O2.5, BTTS, closing line and a YouTube highlights search) and head-to-head.
- **Track record:** hit rates overall, by line, by competition and by confidence band; best bets and unders tracked separately; profit/loss at the recorded odds (1-unit stakes); a calibration chart.
- **How it works:** the method in plain language, the back-test, and the model version with its change log.

## How the model works

`site/assets/model.js` runs both in the browser and in the build:

1. **Team strength:** attack and defence ratings from a weighted Poisson regression over ~2 seasons of results in every competition collected (leagues, domestic cups, UEFA/CONCACAF/CAF club competitions). Half-life of 180 days, separate smaller home/away adjustments, shrinkage toward the league average (newly promoted sides start a little below it), and xG blended into the goal counts where football-data.co.uk publishes it.
2. **Expected goals:** global scoring rate × competition level × home advantage (fitted per competition; none at neutral venues) × attack vs defence × rest/congestion.
3. **Scorelines:** Dixon–Coles adjusted Poisson grid (ρ fitted each run), widened when data is thin, giving every over/under line, BTTS and 1X2.
4. **Market:** over/under odds (DraftKings via ESPN, or football-data.co.uk's market average for the European leagues) are de-margined, turned into an implied scoring level and blended in (starting weight from the back-test, about 60%).
5. **Calibration and learning:** `scripts/backtest.mjs` walks forward through past seasons from football-data.co.uk to set starting values. Once any line has 150+ graded picks, `scripts/predict.mjs` re-fits that line's calibration and the market weight on every run (with a pull toward the back-test so small samples can't swing it), bumps the version and logs the change.

Picks settle on 90 minutes plus stoppage time; extra time and penalties don't count. A match that went to extra time without a clear 90-minute score is voided.

## Data sources

| What | Where |
| --- | --- |
| Fixtures, live scores, results (with goal minutes for 90-minute scores), standings, crests, DraftKings over/under lines | ESPN's public site JSON (`site.api.espn.com`), the feeds espn.com itself loads |
| Upcoming over/under 2.5 market averages, closing lines, past seasons for the back-test, xG | [football-data.co.uk](https://www.football-data.co.uk) free CSVs |

No API keys are needed. Requests are cached on disk (the cache is saved even when a run fails), each site has its own rate limit and a cap on live requests per run, and a site is skipped for the rest of a run after repeated failures. The Nedbank Cup isn't covered because neither source carries it.

## Repo layout

```
scraper/            Python collectors: espn.py, fdata.py, names.py (team matching), comps.py, build.py (orchestrator), net.py (polite fetcher)
scripts/predict.mjs Fits ratings, predicts, saves picks before kick-off, locks at kick-off, grades, re-tunes calibration
scripts/backtest.mjs Walk-forward back-test on past seasons (re-runs at most weekly)
site/               The static website (index.html, assets/app.js, assets/model.js, assets/app.css)
.github/workflows/update.yml  Every 3 hours (hourly on busy match days): collect → back-test → predict → data branch → Pages
```

Data files live on the `data` branch (overwritten each run) and are bundled into the Pages deploy.

## Running it

- **Refresh now:** Actions → *Update data & deploy* → *Run workflow*.
- **Redeploy the design only:** run the workflow with *Collect fresh data* unticked. Pushing changes to `site/` does the same automatically.
- **Local build:** `pip install -r requirements.txt && python -m scraper.build --out site/data --prev datastore && node scripts/backtest.mjs work/fd_hist.json site/data datastore && node scripts/predict.mjs site/data datastore`, then serve `site/` with any static server.

Knobs (environment variables): `GL_TIME_BUDGET_MIN` (collection time budget, default 22), `GL_ESPN_CAP` (live ESPN requests per run, default 700), `GL_BACKTEST=force` (re-run the back-test now).

## Responsible gambling

18+. Not financial advice. Please gamble responsibly. South Africa's National Responsible Gambling Programme offers free 24-hour counselling on **0800 006 008** (SMS/WhatsApp "help" to 076 675 0710).
