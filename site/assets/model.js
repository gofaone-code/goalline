/*
 * GoalLine goals model
 * ---------------------------------------------------------------
 * A transparent over/under model built the OctagonIQ way: plain numbers in,
 * plain-language reasons out. The same file runs in the browser (to draw every
 * breakdown) and in the build (scripts/predict.mjs, scripts/backtest.mjs).
 *
 *  1. Team strength. Every team gets an attack and a defence rating, fitted to
 *     recent results across all the competitions we follow (a weighted Poisson
 *     regression). Recent matches count more (half-life ~6 months), home and
 *     away form get their own smaller adjustment, and every rating is pulled
 *     toward the league average until there are enough matches to trust it.
 *     Where football-data.co.uk has expected goals (xG), we blend xG into the
 *     goal counts because it is a steadier signal than goals alone.
 *  2. Expected goals for the match = global scoring rate × competition level
 *     × home advantage (per competition) × attack vs defence × rest/congestion.
 *  3. Scorelines. A Dixon–Coles adjusted Poisson grid turns the two expected
 *     goal figures into a probability for every score, from which every
 *     over/under line and both-teams-to-score follow. Thin data widens the
 *     spread a little (we average over a range of plausible scoring rates).
 *  4. Market. When over/under odds exist we strip the bookmaker margin, work
 *     out what scoring level the market implies, and blend it in (60% market
 *     to start, re-tuned from results).
 *  5. Calibration. Once enough picks are graded, each line's probabilities are
 *     re-mapped so that "70%" really means about 70%.
 */

export const MODEL_VERSION = "1";
export const LINES = [0.5, 1.5, 2.5, 3.5, 4.5];
export const BEST_MIN = 0.7;
// Lines eligible for "best bets": Over 0.5 and Under 4.5 are near-certain and priced too short to matter.
export const BEST_OVERS = [1.5, 2.5, 3.5, 4.5];
export const BEST_UNDERS = [1.5, 2.5, 3.5];
// "Secret Sauce" experiment: every 70%+ selection on these lines, tracked on its own page.
export const SAUCE_LINES = [0.5, 1.5, 4.5];
export const SAUCE_MIN = 0.7;

export const DEFAULTS = {
  halfLife: 180, // days
  xgWeight: 0.4, // share of xG in each match's "goals" when xG is known
  ridgeTeam: 7, // prior strength in (weighted) matches for team attack/defence
  ridgeVenue: 16, // prior strength for team-specific home/away deviations
  ridgeLeague: 20,
  ridgeComp: 40,
  rho: -0.07,
  wMkt: 0.6,
  maxGoals: 10,
  iters: 40,
};

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
export const logit = (p) => {
  const q = clamp(p, 1e-6, 1 - 1e-6);
  return Math.log(q / (1 - q));
};
const r2 = (x) => Math.round(x * 100) / 100;

// ------------------------------------------------------------------ ratings
/**
 * Fit attack/defence ratings.
 * matches: [{t, c, h, a, hg, ag, n?, x?:[hxg, axg]}]  (t in unix seconds, goals at 90 minutes)
 * opts: {asOf, teamLeague:{team:leagueOrPool}, prior:{team:[att,def]}, domestic:Set(comp ids)}
 */
export function fitRatings(matches, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const asOf = o.asOf ?? Date.now() / 1000;
  const TL = o.teamLeague || {};
  const prior = o.prior || {};
  const domestic = o.domestic || new Set();
  const idx = new Map();
  const ridge = [];
  const pri = [];
  const kind = [];
  const P = (key, r, p = 0) => {
    let i = idx.get(key);
    if (i === undefined) {
      i = ridge.length;
      idx.set(key, i);
      ridge.push(r);
      pri.push(p);
      kind.push(key.split(":")[0]);
    }
    return i;
  };
  const MU = P("mu", 0, 0.25);
  const HFA = P("hfa", 0, 0.25);
  const SL = 10;
  const rows = [];
  const ys = [];
  const ws = [];
  const nEff = {};
  for (const m of matches) {
    if (m.t >= asOf || m.hg == null || m.ag == null) continue;
    const age = (asOf - m.t) / 86400;
    const w = Math.pow(0.5, age / o.halfLife);
    if (w < 0.02) continue;
    const Lh = TL[m.h], La = TL[m.a];
    if (!Lh || !La) continue;
    const neutral = !!m.n;
    const dom = domestic.has(m.c);
    const ph = prior[m.h] || [0, 0], pa = prior[m.a] || [0, 0];
    const comp = {
      ha: neutral ? -1 : P(`ha:${m.c}`, o.ridgeComp),
      cg: dom ? -1 : P(`cg:${m.c}`, o.ridgeComp),
    };
    const xh = m.x && m.x[0] != null ? m.x : null;
    const yH = xh ? (1 - o.xgWeight) * m.hg + o.xgWeight * xh[0] : m.hg;
    const yA = xh ? (1 - o.xgWeight) * m.ag + o.xgWeight * xh[1] : m.ag;
    // home goals
    rows.push([MU, neutral ? -1 : HFA, comp.ha, comp.cg, P(`la:${Lh}`, o.ridgeLeague), P(`ld:${La}`, o.ridgeLeague),
      P(`a:${m.h}`, o.ridgeTeam, ph[0]), P(`d:${m.a}`, o.ridgeTeam, pa[1]),
      neutral ? -1 : P(`vh:${m.h}`, o.ridgeVenue), neutral ? -1 : P(`wa:${m.a}`, o.ridgeVenue)]);
    ys.push(yH);
    ws.push(w);
    // away goals
    rows.push([MU, -1, -1, comp.cg, P(`la:${La}`, o.ridgeLeague), P(`ld:${Lh}`, o.ridgeLeague),
      P(`a:${m.a}`, o.ridgeTeam, pa[0]), P(`d:${m.h}`, o.ridgeTeam, ph[1]),
      neutral ? -1 : P(`va:${m.a}`, o.ridgeVenue), neutral ? -1 : P(`wh:${m.h}`, o.ridgeVenue)]);
    ys.push(yA);
    ws.push(w);
    nEff[m.h] = (nEff[m.h] || 0) + w;
    nEff[m.a] = (nEff[m.a] || 0) + w;
  }
  const n = rows.length;
  const K = ridge.length;
  const theta = new Float64Array(K);
  theta[MU] = 0.25;
  for (let k = 0; k < K; k++) if (kind[k] === "a" || kind[k] === "d") theta[k] = pri[k];
  // sign per slot: slots 5, 7 and 9 are defence (subtract)
  const SIGN = [1, 1, 1, 1, 1, -1, 1, -1, 1, -1];
  const eta = new Float64Array(n);
  const lam = new Float64Array(n);
  const recompute = () => {
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      let e = 0;
      for (let s = 0; s < SL; s++) if (r[s] >= 0) e += SIGN[s] * theta[r[s]];
      eta[i] = e;
      lam[i] = Math.exp(e);
    }
  };
  const g = new Float64Array(K);
  const hss = new Float64Array(K);
  recompute();
  for (let it = 0; it < o.iters; it++) {
    for (let s = 0; s < SL; s++) {
      g.fill(0);
      hss.fill(0);
      let touched = false;
      for (let i = 0; i < n; i++) {
        const k = rows[i][s];
        if (k < 0) continue;
        touched = true;
        g[k] += ws[i] * SIGN[s] * (ys[i] - lam[i]);
        hss[k] += ws[i] * lam[i];
      }
      if (!touched) continue;
      const seen = new Set();
      for (let i = 0; i < n; i++) {
        const k = rows[i][s];
        if (k < 0 || seen.has(k)) continue;
        seen.add(k);
        const step = (g[k] - ridge[k] * (theta[k] - pri[k])) / (hss[k] + ridge[k] + 1e-9);
        theta[k] += clamp(step, -0.5, 0.5);
      }
      recompute();
    }
  }
  const get = (key, d = 0) => (idx.has(key) ? theta[idx.get(key)] : d);
  return { theta, idx, get, mu: theta[MU], hfa: theta[HFA], teamLeague: TL, prior, nEff, n: n / 2, asOf, domestic };
}

/** Expected goals for a fixture, with every multiplicative part kept for the explanation. */
export function lambdas(fit, m) {
  const TL = fit.teamLeague;
  const Lh = TL[m.h] || m.poolH || "unknown";
  const La = TL[m.a] || m.poolA || "unknown";
  const ph = fit.prior[m.h] || [0, 0], pa = fit.prior[m.a] || [0, 0];
  const neutral = !!m.n;
  const g = fit.get;
  const dom = fit.domestic.has(m.c);
  const parts = {
    mu: fit.mu,
    hfa: neutral ? 0 : fit.hfa + g(`ha:${m.c}`),
    hfaBase: neutral ? 0 : fit.hfa,
    cg: dom ? 0 : g(`cg:${m.c}`),
    laH: g(`la:${Lh}`), ldH: g(`ld:${Lh}`), laA: g(`la:${La}`), ldA: g(`ld:${La}`),
    aH: g(`a:${m.h}`, ph[0]), dH: g(`d:${m.h}`, ph[1]), aA: g(`a:${m.a}`, pa[0]), dA: g(`d:${m.a}`, pa[1]),
    vH: neutral ? 0 : g(`vh:${m.h}`), wH: neutral ? 0 : g(`wh:${m.h}`),
    vA: neutral ? 0 : g(`va:${m.a}`), wA: neutral ? 0 : g(`wa:${m.a}`),
    nH: fit.nEff[m.h] || 0, nA: fit.nEff[m.a] || 0, Lh, La,
  };
  const lh = Math.exp(parts.mu + parts.hfa + parts.cg + parts.laH - parts.ldA + parts.aH + parts.vH - parts.dA - parts.wA);
  const la = Math.exp(parts.mu + parts.cg + parts.laA - parts.ldH + parts.aA + parts.vA - parts.dH - parts.wH);
  return { lh, la, parts };
}

/** Pick the Dixon–Coles rho that best explains exact scores. */
export function fitRho(samples) {
  // samples: [{lh, la, hg, ag, w}]
  let best = DEFAULTS.rho, bestLL = -Infinity;
  for (let r = -0.2; r <= 0.051; r += 0.01) {
    let ll = 0;
    for (const s of samples) {
      const t = tau(s.hg, s.ag, s.lh, s.la, r);
      if (t <= 0) { ll = -Infinity; break; }
      if (t !== 1) ll += (s.w ?? 1) * Math.log(t);
    }
    if (ll > bestLL) { bestLL = ll; best = r; }
  }
  return clamp(Math.round(best * 100) / 100, -0.15, 0);
}

// ------------------------------------------------------------------ scorelines
function pois(l, max) {
  const out = new Float64Array(max + 1);
  out[0] = Math.exp(-l);
  for (let k = 1; k <= max; k++) out[k] = (out[k - 1] * l) / k;
  return out;
}
function tau(i, j, lh, la, rho) {
  if (i === 0 && j === 0) return 1 - lh * la * rho;
  if (i === 0 && j === 1) return 1 + lh * rho;
  if (i === 1 && j === 0) return 1 + la * rho;
  if (i === 1 && j === 1) return 1 - rho;
  return 1;
}
const GH = [[0, 0.533333], [1.355626, 0.222076], [-1.355626, 0.222076], [2.85697, 0.011257], [-2.85697, 0.011257]];

/** Score grid (rows = home goals, cols = away goals), averaged over scoring-rate uncertainty sigma. */
export function scoreMatrix(lh, la, rho = DEFAULTS.rho, sigma = 0, max = DEFAULTS.maxGoals) {
  const M = Array.from({ length: max + 1 }, () => new Float64Array(max + 1));
  const nodes = sigma > 0.001 ? GH : [[0, 1]];
  for (const [z, wt] of nodes) {
    const s = Math.exp(sigma * z - (sigma * sigma) / 2);
    const h = lh * s, a = la * s;
    const r = clamp(rho, -0.9 / Math.max(h, a, 1), 0.9 / Math.max(h * a, 1));
    const ph = pois(h, max), pa = pois(a, max);
    for (let i = 0; i <= max; i++) for (let j = 0; j <= max; j++) M[i][j] += wt * ph[i] * pa[j] * (i < 2 && j < 2 ? tau(i, j, h, a, r) : 1);
  }
  let tot = 0;
  for (const row of M) for (const v of row) tot += v;
  for (const row of M) for (let j = 0; j < row.length; j++) row[j] /= tot;
  return M;
}

export function totals(M) {
  const T = new Float64Array(M.length * 2);
  for (let i = 0; i < M.length; i++) for (let j = 0; j < M.length; j++) T[i + j] += M[i][j];
  return T;
}

export function pOverLine(T, line) {
  let over = 0, push = 0;
  for (let k = 0; k < T.length; k++) {
    if (k > line) over += T[k];
    else if (k === line) push += T[k];
  }
  return push > 0 ? over / (1 - push) : over; // whole lines: stake back on a push
}

// ------------------------------------------------------------------ market
export function noVig(over, under) {
  if (!over || !under || over <= 1 || under <= 1) return null;
  const io = 1 / over, iu = 1 / under;
  return { pOver: io / (io + iu), margin: io + iu - 1 };
}

/** Scale on both expected-goal figures that makes our grid agree with the market's line. */
export function marketScale(lh, la, rho, sigma, line, pOver) {
  if (line == null || pOver == null || Math.abs((line * 4) % 2) === 1) return null; // skip quarter lines
  let lo = -1.2, hi = 1.2;
  for (let it = 0; it < 32; it++) {
    const mid = (lo + hi) / 2;
    const s = Math.exp(mid);
    const p = pOverLine(totals(scoreMatrix(lh * s, la * s, rho, sigma, 10)), line);
    if (p < pOver) lo = mid;
    else hi = mid;
  }
  return Math.exp((lo + hi) / 2);
}

// ------------------------------------------------------------------ prediction
/**
 * inp: {lh, la, sigma, rho, mkt?:{line, over, under, book}, s?: market scale, wMkt, cal?: {"2.5":[a,b], ...}}
 * Returns probabilities for every line, BTTS, results, top scores and picks.
 */
export function predict(inp) {
  const rho = inp.rho ?? DEFAULTS.rho;
  const sigma = inp.sigma ?? 0;
  const wMkt = inp.wMkt ?? DEFAULTS.wMkt;
  let s = 1;
  if (inp.mkt && inp.s) s = Math.pow(inp.s, wMkt);
  const lh = inp.lh * s, la = inp.la * s;
  const M = scoreMatrix(lh, la, rho, sigma);
  const T = totals(M);
  const lines = {};
  const raw = {};
  for (const L of LINES) {
    const p = pOverLine(T, L);
    raw[L] = p;
    const c = inp.cal && inp.cal[String(L)];
    const pc = c ? sigmoid(c[0] + c[1] * logit(p)) : p;
    lines[L] = { over: pc, under: 1 - pc };
  }
  let btts = 0, hw = 0, dr = 0, aw = 0;
  const scores = [];
  for (let i = 0; i < M.length; i++) for (let j = 0; j < M.length; j++) {
    const v = M[i][j];
    if (i > 0 && j > 0) btts += v;
    if (i > j) hw += v; else if (i === j) dr += v; else aw += v;
    if (i <= 6 && j <= 6) scores.push({ h: i, a: j, p: v });
  }
  scores.sort((x, y) => y.p - x.p);
  const grid = M.slice(0, 6).map((r) => Array.from(r.slice(0, 6)));
  let expTot = 0;
  for (let k = 0; k < T.length; k++) expTot += k * T[k];
  const out = { lh, la, expTot, lines, raw, btts, home: hw, draw: dr, away: aw, scores: scores.slice(0, 9), grid, sigma, rho, s, wMkt };
  out.picks = picks(out, inp.mkt);
  return out;
}

export function band(p) {
  return p >= 0.8 ? "Strong" : p >= 0.7 ? "High" : p >= 0.6 ? "Solid" : p >= 0.55 ? "Lean" : "Coin flip";
}

/** Main pick (the over/under 2.5 call) plus every 70%+ "best bet" (the most ambitious line on each side). */
export function picks(pred, mkt) {
  const price = (line, side) => {
    if (!mkt || mkt.line !== line) return null;
    const odds = side === "over" ? mkt.over : mkt.under;
    const nv = noVig(mkt.over, mkt.under);
    if (!nv) return null;
    return { odds, implied: side === "over" ? nv.pOver : 1 - nv.pOver, book: mkt.book };
  };
  const sel = (line, side) => {
    const p = pred.lines[line][side];
    const pr = price(line, side);
    const o = { line, side, p, fair: 1 / p };
    if (pr) Object.assign(o, pr, { edge: p - pr.implied, ev: p * pr.odds - 1 });
    return o;
  };
  const l25 = pred.lines[2.5];
  const main = sel(2.5, l25.over >= l25.under ? "over" : "under");
  const best = [];
  const ov = [...BEST_OVERS].reverse().find((L) => pred.lines[L].over >= BEST_MIN);
  if (ov !== undefined) best.push(sel(ov, "over"));
  const un = BEST_UNDERS.find((L) => pred.lines[L].under >= BEST_MIN);
  if (un !== undefined) best.push(sel(un, "under"));
  return { main, best };
}

/** Sauce picks: every side of Over/Under 0.5, 1.5 and 4.5 at 70% or more (from over-probabilities by line). */
export function saucePicks(overByLine, mkt) {
  const out = [];
  for (const L of SAUCE_LINES) {
    const pO = overByLine[L];
    if (pO == null) continue;
    for (const [side, p] of [["over", pO], ["under", 1 - pO]]) {
      if (p < SAUCE_MIN) continue;
      const o = { line: L, side, p, fair: 1 / p };
      if (mkt && mkt.line === L) {
        const odds = side === "over" ? mkt.over : mkt.under;
        const nv = noVig(mkt.over, mkt.under);
        if (odds && nv) Object.assign(o, { odds, implied: side === "over" ? nv.pOver : 1 - nv.pOver, edge: p - (side === "over" ? nv.pOver : 1 - nv.pOver) });
      }
      out.push(o);
    }
  }
  return out;
}

// ------------------------------------------------------------------ explanation
const fmtG = (x) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(2);

/** Sequentially switch on each part of the model and record how Over 2.5 and expected goals move. */
export function factorSteps(parts, ctx, names, final) {
  const rho = ctx.rho, sigma0 = 0;
  const steps = [];
  const state = (lh, la, sig = sigma0) => {
    const T = totals(scoreMatrix(lh, la, rho, sig, 10));
    return { p: pOverLine(T, 2.5), e: lh + la };
  };
  // Start from an average match in this competition between two average sides.
  const lvlH = parts.cg + parts.laH - parts.ldA, lvlA = parts.cg + parts.laA - parts.ldH;
  let lh = Math.exp(parts.mu + parts.hfaBase + lvlH), la = Math.exp(parts.mu + lvlA);
  let prev = state(lh, la);
  const base = { e: prev.e, p: prev.p, label: ctx.compLabel };
  const push = (key, label, nlh, nla, dir, sig) => {
    const cur = state(nlh, nla, sig);
    steps.push({ key, label, dGoals: cur.e - prev.e, dP: cur.p - prev.p, dir });
    lh = nlh; la = nla; prev = cur;
  };
  push("hfa", parts.hfa === 0 ? "Neutral venue" : "Home advantage here", lh * Math.exp(parts.hfa - parts.hfaBase), la);
  push("attH", `${names.h} attack${parts.vH ? " at home" : ""}`, lh * Math.exp(parts.aH + parts.vH), la);
  push("defA", `${names.a} defence${parts.wA ? " away" : ""}`, lh * Math.exp(-parts.dA - parts.wA), la);
  push("attA", `${names.a} attack${parts.vA ? " away" : ""}`, lh, la * Math.exp(parts.aA + parts.vA));
  push("defH", `${names.h} defence${parts.wH ? " at home" : ""}`, lh, la * Math.exp(-parts.dH - parts.wH));
  if (ctx.restH !== 1 || ctx.restA !== 1) push("rest", "Rest and congestion", lh * ctx.restH, la * ctx.restA);
  if (ctx.sigma > 0.001) push("unc", "Uncertainty (thin data)", lh, la, ctx.sigma);
  const sig = ctx.sigma;
  if (final.s && final.s !== 1) push("mkt", `Bookmaker line (${Math.round(final.wMkt * 100)}% weight)`, lh * final.s, la * final.s, undefined, sig);
  const calP = final.lines[2.5].over;
  const before = pOverLine(totals(scoreMatrix(lh, la, rho, sig, 10)), 2.5);
  if (Math.abs(calP - before) > 0.002) steps.push({ key: "cal", label: "Calibration", dGoals: 0, dP: calP - before });
  return { base, steps: steps.filter((s) => Math.abs(s.dP) >= 0.005 || Math.abs(s.dGoals) >= 0.03) };
}

/** Plain-language reasons for the pick. */
export function whyText(inp, pred, names) {
  const out = [];
  const st = inp.stats || {};
  const H = st.h || {}, A = st.a || {}, Lg = st.lg || {};
  const main = pred.picks.main;
  out.push(`We expect about ${pred.expTot.toFixed(1)} goals: ${names.h} ${pred.lh.toFixed(2)}, ${names.a} ${pred.la.toFixed(2)}.`);
  if (Lg.avg) out.push(`${Lg.name || "This competition"} averages ${Lg.avg.toFixed(2)} goals a game, with ${Math.round(Lg.o25 * 100)}% of games going over 2.5.`);
  const vs = (x, base) => (base ? Math.round(((x - base) / base) * 100) : 0);
  if (H.n >= 3) {
    const d = vs(H.gf, Lg.homeGf);
    out.push(`${names.h} have scored ${H.gf.toFixed(1)} and conceded ${H.ga.toFixed(1)} per game in their last ${H.n} home matches${Lg.homeGf ? ` (${d >= 0 ? d + "% above" : -d + "% below"} a typical home side for scoring)` : ""}.`);
  }
  if (A.n >= 3) out.push(`${names.a} have scored ${A.gf.toFixed(1)} and conceded ${A.ga.toFixed(1)} per game in their last ${A.n} away matches.`);
  if (H.o25n >= 5 && A.o25n >= 5) out.push(`Over 2.5 landed in ${H.o25}/${H.o25n} of ${names.h}'s recent games and ${A.o25}/${A.o25n} of ${names.a}'s; both teams scored in ${H.btts}/${H.o25n} and ${A.btts}/${A.o25n}.`);
  const c = inp.ctx || {};
  if (c.restDaysH != null && c.restDaysA != null && (c.restDaysH <= 3 || c.restDaysA <= 3)) out.push(`Short rest: ${names.h} ${c.restDaysH} days, ${names.a} ${c.restDaysA} days since their last match.`);
  if (c.early) out.push(`It's early in the season or one side has little recent data, so we lean on league averages and widen the range.`);
  if (inp.mkt) {
    const nv = noVig(inp.mkt.over, inp.mkt.under);
    if (nv) out.push(`${inp.mkt.book || "The bookmaker"} prices Over ${inp.mkt.line} at ${inp.mkt.over.toFixed(2)} and Under at ${inp.mkt.under.toFixed(2)}; without their ${Math.round(nv.margin * 100)}% margin that's ${Math.round(nv.pOver * 100)}% for Over ${inp.mkt.line}. We blend that in at ${Math.round((inp.wMkt ?? DEFAULTS.wMkt) * 100)}%.`);
  } else out.push(`No bookmaker line was available, so this is the model on its own.`);
  const p = main.p;
  out.push(`Verdict: ${main.side === "over" ? "Over" : "Under"} 2.5 at ${Math.round(p * 100)}% (${band(p).toLowerCase()}).${main.edge != null ? ` That's ${main.edge >= 0 ? "+" : "−"}${Math.abs(main.edge * 100).toFixed(1)} points against the bookmaker's ${Math.round(main.implied * 100)}%.` : ""}`);
  return out;
}

export const _internal = { tau, pois, fmtG, r2 };
