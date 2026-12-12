// Fit team ratings, predict every match in the window, save picks before kickoff,
// lock them at kickoff, grade them after full time (90 minutes + stoppage time),
// summarise the track record and re-tune calibration once there is enough evidence.
//
// node scripts/predict.mjs site/data datastore
import fs from "fs";
import path from "path";
import * as M from "../site/assets/model.js";

const dir = process.argv[2] || "site/data";
const prevDir = process.argv[3] || "datastore";
const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const write = (f, obj) => fs.writeFileSync(path.join(dir, f), JSON.stringify(obj));

const fx = read(path.join(dir, "fixtures.json"), { matches: [] });
const res = read(path.join(dir, "results.json"), { matches: [], teams: {}, comps: {} });
const tf = read(path.join(dir, "teams.json"), { teams: {} });
const prevFx = read(path.join(prevDir, "fixtures.json"), { matches: [] });
const history = read(path.join(prevDir, "history.json"), { picks: {} });
history.picks ||= {};
const backtest = read(path.join(dir, "backtest.json"), null) || read(path.join(prevDir, "backtest.json"), null);
let calib = read(path.join(prevDir, "calibration.json"), null);

const now = Date.now() / 1000;
const DAY = 86400;
const CM = res.comps || {};
const domestic = new Set(Object.keys(CM).filter((c) => CM[c].kind === "league"));
const teamName = (id) => (tf.teams[id] && (tf.teams[id].short || tf.teams[id].name)) || (res.teams[id] && (res.teams[id][1] || res.teams[id][0])) || "Team " + id;

// ------------------------------------------------------------------ calibration state
const MIN_N = 150;
function seedCalibration() {
  const bt = backtest && backtest.params;
  return {
    version: `${M.MODEL_VERSION}.0`, revision: 0, updated: new Date().toISOString(),
    params: {
      wMkt: bt ? bt.wMkt : M.DEFAULTS.wMkt,
      rho: null,
      platt: bt ? bt.platt : {},
    },
    source: bt ? `back-test on ${backtest.n} past matches` : "defaults",
    live: {},
    changelog: [{ v: `${M.MODEL_VERSION}.0`, at: new Date().toISOString().slice(0, 10), note: bt ? `Starting values from a back-test on ${backtest.n} past league matches (${backtest.seasons}).` : "Starting values (no back-test yet): 60% market blend, no calibration." }],
  };
}
if (!calib) calib = seedCalibration();
// adopt a fresh back-test while we have no live evidence of our own
if (backtest && backtest.params && !Object.keys(calib.live || {}).some((k) => (calib.live[k] || 0) >= MIN_N)) {
  const bt = backtest.params;
  const changed = Math.abs((calib.params.wMkt ?? 0) - bt.wMkt) >= 0.05 ||
    Object.keys(bt.platt || {}).some((k) => { const a = calib.params.platt?.[k]; const b = bt.platt[k]; return !a || Math.abs(a[0] - b[0]) > 0.03 || Math.abs(a[1] - b[1]) > 0.03; });
  if (changed) {
    calib.revision = (calib.revision || 0) + 1;
    calib.version = `${M.MODEL_VERSION}.${calib.revision}`;
    calib.params.wMkt = bt.wMkt;
    calib.params.platt = bt.platt;
    calib.source = `back-test on ${backtest.n} past matches`;
    calib.changelog.push({ v: calib.version, at: new Date().toISOString().slice(0, 10), note: `Re-tuned from the back-test (${backtest.n} matches): market weight ${Math.round(bt.wMkt * 100)}%, calibration for lines ${Object.keys(bt.platt).join(", ")}.` });
  }
}

// ------------------------------------------------------------------ data for the fit
const matches = (res.matches || []).slice().sort((a, b) => a.t - b.t);
const byTeam = {};
for (const m of matches) {
  (byTeam[m.h] ||= []).push(m);
  (byTeam[m.a] ||= []).push(m);
}
// each team's domestic league (or a pool for clubs whose league we don't collect)
const teamLeague = {};
for (const [tid, ms] of Object.entries(byTeam)) {
  const cnt = {};
  const pools = {};
  for (const m of ms) {
    if (now - m.t > 450 * DAY) continue;
    const c = CM[m.c] || {};
    if (c.kind === "league") cnt[m.c] = (cnt[m.c] || 0) + 1;
    else if (c.pool) pools[c.pool] = (pools[c.pool] || 0) + 1;
  }
  const best = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  if (best && cnt[best] >= 3) teamLeague[tid] = best;
  else {
    const pool = Object.keys(pools).sort((a, b) => pools[b] - pools[a])[0];
    if (pool && pools[pool] >= 2) teamLeague[tid] = `pool-${pool}`;
  }
}
// promoted / new teams start a little below the league average
const prior = {};
for (const L of domestic) {
  const seasons = {};
  for (const m of matches) {
    if (m.c !== L || /playoff|final|seed|place|cup|relegation|promotion|play-in|liguilla/i.test(m.s || "")) continue;
    (seasons[m.s] ||= { t: m.t, teams: new Set(), n: 0 });
    seasons[m.s].teams.add(m.h); seasons[m.s].teams.add(m.a); seasons[m.s].n++;
  }
  const order = Object.entries(seasons).sort((a, b) => a[1].t - b[1].t);
  if (order.length < 2) continue;
  const [cur, prv] = [order[order.length - 1][1], order[order.length - 2][1]];
  if (prv.n < 100 || cur.teams.size > prv.teams.size + 6) continue;
  for (const tid of cur.teams) if (!prv.teams.has(tid)) prior[tid] = [-0.12, -0.1];
}
const fitMatches = matches
  .filter((m) => m.h90 != null && m.a90 != null && teamLeague[m.h] && teamLeague[m.a] && byTeam[m.h].length >= 3 && byTeam[m.a].length >= 3)
  .map((m) => ({ t: m.t, c: m.c, h: m.h, a: m.a, hg: m.h90, ag: m.a90, n: m.n, x: m.x }));
const t0 = Date.now();
const fit = M.fitRatings(fitMatches, { asOf: now, teamLeague, prior, domestic });
const sample = fitMatches.filter((m) => now - m.t < 400 * DAY).map((m) => { const l = M.lambdas(fit, m); return { lh: l.lh, la: l.la, hg: m.hg, ag: m.ag }; });
const rho = M.fitRho(sample);
calib.params.rho = rho;
console.log(`fitted ${fit.n} matches, ${Object.keys(teamLeague).length} rated teams in ${Date.now() - t0} ms; rho ${rho}`);

// ------------------------------------------------------------------ stats for the explanation
function teamStats(tid, before, venue) {
  const ms = (byTeam[tid] || []).filter((m) => m.t < before && m.h90 != null).slice(-40).reverse();
  const v = ms.filter((m) => (venue === "h" ? m.h === tid : m.a === tid) && !m.n).slice(0, 10);
  let gf = 0, ga = 0;
  for (const m of v) {
    gf += venue === "h" ? m.h90 : m.a90;
    ga += venue === "h" ? m.a90 : m.h90;
  }
  const l10 = ms.slice(0, 10);
  return {
    n: v.length, gf: v.length ? gf / v.length : 0, ga: v.length ? ga / v.length : 0,
    o25: l10.filter((m) => m.h90 + m.a90 > 2.5).length, btts: l10.filter((m) => m.h90 > 0 && m.a90 > 0).length, o25n: l10.length,
  };
}
const lgCache = {};
function leagueStats(c) {
  if (lgCache[c]) return lgCache[c];
  const ms = matches.filter((m) => m.c === c && now - m.t < 365 * DAY && m.h90 != null);
  const n = ms.length;
  const tot = ms.reduce((s, m) => s + m.h90 + m.a90, 0);
  return (lgCache[c] = n >= 20 ? {
    name: CM[c]?.name, n, avg: tot / n, o25: ms.filter((m) => m.h90 + m.a90 > 2.5).length / n,
    homeGf: ms.reduce((s, m) => s + m.h90, 0) / n, btts: ms.filter((m) => m.h90 > 0 && m.a90 > 0).length / n,
  } : { name: CM[c]?.name });
}
// all scheduled and played kick-offs per team, for rest days and congestion
const kickoffs = {};
for (const m of matches) (kickoffs[m.h] ||= []).push(m.t), (kickoffs[m.a] ||= []).push(m.t);
for (const m of fx.matches) if (!m.postponed) (kickoffs[m.home.id] ||= []).push(m.t), (kickoffs[m.away.id] ||= []).push(m.t);
for (const k in kickoffs) kickoffs[k] = [...new Set(kickoffs[k])].sort((a, b) => a - b);
function rest(tid, t) {
  const ks = kickoffs[tid] || [];
  let last = null, n14 = 0;
  for (const k of ks) {
    if (k >= t - 3600) break;
    last = k;
    if (t - k <= 14 * DAY) n14++;
  }
  return { days: last ? Math.floor((t - last) / DAY) : null, n14 };
}
const restMult = (r) => {
  if (r.days == null) return { att: 1, conc: 1 };
  let att = r.days <= 2 ? 0.95 : r.days === 3 ? 0.975 : 1;
  let conc = r.days <= 2 ? 1.03 : r.days === 3 ? 1.015 : 1;
  if (r.n14 >= 4) att *= 0.985;
  return { att, conc };
};

// ------------------------------------------------------------------ predictions
const prevInp = {};
for (const m of prevFx.matches || []) if (m.inp) prevInp[m.id] = m.inp;
const wMkt = calib.params.wMkt ?? M.DEFAULTS.wMkt;
let made = 0;
for (const m of fx.matches) {
  const locked = m.t <= now;
  if (locked && prevInp[m.id]) { m.inp = prevInp[m.id]; m.locked = true; continue; }
  if (locked && history.picks[m.id]?.inp) { m.inp = history.picks[m.id].inp; m.locked = true; continue; }
  if (m.postponed) continue;
  const h = m.home.id, a = m.away.id;
  const fm = { h, a, c: m.comp, n: m.neutral ? 1 : 0, poolH: m.home.league || `pool-${CM[m.comp]?.pool}`, poolA: m.away.league || `pool-${CM[m.comp]?.pool}` };
  const L = M.lambdas(fit, fm);
  const rH = rest(h, m.t), rA = rest(a, m.t);
  const mh = restMult(rH), ma = restMult(rA);
  const restH = mh.att * ma.conc, restA = ma.att * mh.conc;
  const lh = L.lh * restH, la = L.la * restA;
  const nH = L.parts.nH, nA = L.parts.nA;
  const sigma = Math.sqrt(0.05 ** 2 + 0.25 / (nH + nA + 4));
  const early = Math.min(nH, nA) < 8;
  let mkt = null, s = null;
  if (m.odds && m.odds.over && m.odds.under) {
    const nv = M.noVig(m.odds.over, m.odds.under);
    const sc = nv && M.marketScale(lh, la, rho, sigma, m.odds.line, nv.pOver);
    if (sc && sc > 0.55 && sc < 1.8) {
      mkt = { line: m.odds.line, over: m.odds.over, under: m.odds.under, book: m.odds.book === "Avg" ? "Market average" : m.odds.book, pOver: nv.pOver };
      s = sc;
    }
  }
  const lg = leagueStats(m.comp);
  const inp = {
    v: calib.version, lh, la, sigma: +sigma.toFixed(4), rho, mkt, s, wMkt, cal: calib.params.platt || {},
    ctx: { restDaysH: rH.days, restDaysA: rA.days, n14H: rH.n14, n14A: rA.n14, early, restH: +restH.toFixed(4), restA: +restA.toFixed(4), nH: +nH.toFixed(1), nA: +nA.toFixed(1) },
    stats: { h: teamStats(h, m.t, "h"), a: teamStats(a, m.t, "a"), lg },
  };
  const pred = M.predict(inp);
  const names = { h: teamName(h), a: teamName(a) };
  inp.factors = M.factorSteps(L.parts, { rho, sigma, restH, restA, compLabel: `An average ${CM[m.comp]?.name || "match"} game` }, names, pred);
  // model-only view (no market, no calibration) for the record and for re-tuning the blend
  inp.pm25 = +M.predict({ ...inp, mkt: null, s: null, cal: {} }).lines[2.5].over.toFixed(4);
  m.inp = inp;
  made++;

  // ---- save the pick (until kickoff; never after the match has started)
  if (m.t <= now) { m.locked = true; m.late = true; continue; }
  const prevPick = history.picks[m.id];
  if (prevPick && prevPick.locked) continue;
  const sel = (x) => x && { l: x.line, sd: x.side, p: +x.p.toFixed(4), o: x.odds ?? null, e: x.edge != null ? +x.edge.toFixed(4) : null };
  history.picks[m.id] = {
    c: m.comp, t: m.t, h, a, hn: names.h, an: names.a,
    p: M.LINES.map((L2) => +pred.lines[L2].over.toFixed(4)),
    r: M.LINES.map((L2) => +pred.raw[L2].toFixed(4)),
    btts: +pred.btts.toFixed(4), lh: +lh.toFixed(4), la: +la.toFixed(4), sg: inp.sigma, rho, s: s && +s.toFixed(4), w: wMkt,
    mk: mkt && { l: mkt.line, o: mkt.over, u: mkt.under, b: mkt.book }, pm25: inp.pm25,
    top: [pred.scores[0].h, pred.scores[0].a], xg: [+pred.lh.toFixed(2), +pred.la.toFixed(2)],
    main: sel(pred.picks.main), best: pred.picks.best.map(sel),
    v: calib.version, at: new Date().toISOString(), st: "pending", inp,
  };
}
console.log(`predictions made: ${made}`);

// ------------------------------------------------------------------ lock & grade
const resById = {};
for (const r of res.matches || []) resById[r.i] = r;
const fxById = {};
for (const m of fx.matches) fxById[m.id] = m;
let graded = 0;
for (const [id, pk] of Object.entries(history.picks)) {
  if (!pk.locked && now >= pk.t) pk.locked = true;
  if (pk.st !== "pending") continue;
  const r = resById[id];
  const f = fxById[id];
  const done = r ? { h90: r.h90, a90: r.a90, et: r.et, hs: r.hg, as: r.ag } : (f && f.done ? { h90: f.h90, a90: f.a90, et: f.et, hs: f.hs, as: f.as } : null);
  if (done) {
    if (done.h90 == null || done.a90 == null) { pk.st = "void"; pk.why = "Extra time was played and the 90-minute score isn't known"; continue; }
    if (!pk.top && pk.inp) { const pp = M.predict(pk.inp); pk.top = [pp.scores[0].h, pp.scores[0].a]; pk.xg = [+pp.lh.toFixed(2), +pp.la.toFixed(2)]; }
    pk.sc = [done.h90, done.a90];
    if (done.hs != null && (done.hs !== done.h90 || done.as !== done.a90)) pk.ft = [done.hs, done.as];
    pk.st = "graded";
    pk.gradedAt = new Date().toISOString();
    delete pk.inp; // keep the record small once settled
    graded++;
  } else if (now - pk.t > 4 * DAY) {
    pk.st = "void";
    pk.why = (f && f.postponed) ? "Postponed or cancelled" : "No result found";
    delete pk.inp;
  }
}
for (const pk of Object.values(history.picks)) if (pk.st !== "pending") delete pk.inp;
console.log(`newly graded: ${graded}`);

// ------------------------------------------------------------------ track record
const hitSel = (s, tot) => (s.sd === "over" ? tot > s.l : tot < s.l);
const units = (s, hit) => (s.o ? (hit ? s.o - 1 : -1) : null);
const blank = () => ({ n: 0, hit: 0, oddsN: 0, units: 0 });
const add = (b, hit, u) => { b.n++; if (hit) b.hit++; if (u != null) { b.oddsN++; b.units += u; } };
const R = {
  updated: new Date().toISOString(), version: calib.version,
  lines: {}, main: blank(), best: blank(), bestUnders: blank(), bestOvers: blank(), unders: blank(),
  byComp: {}, bestByComp: {}, byBand: {}, calib: [], recent: [], pending: 0, voided: 0, firstPick: null,
};
const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, sp: 0, hit: 0 }));
const graded_ = Object.entries(history.picks).filter(([, p]) => p.st === "graded").sort((a, b) => b[1].t - a[1].t);
for (const [id, pk] of graded_) {
  const tot = pk.sc[0] + pk.sc[1];
  R.firstPick = Math.min(R.firstPick ?? pk.t, pk.t);
  M.LINES.forEach((L, i) => {
    const pO = pk.p[i];
    const side = pO >= 0.5 ? "over" : "under";
    const hit = side === "over" ? tot > L : tot < L;
    const b = (R.lines[L] ||= blank());
    add(b, hit, null);
    const bi = Math.min(9, Math.floor(pO * 10));
    bins[bi].n++; bins[bi].sp += pO; if (tot > L) bins[bi].hit++;
    if (L >= 1.5 && L <= 3.5) {
      const c = Math.max(pO, 1 - pO);
      const band = c >= 0.8 ? "80%+" : c >= 0.7 ? "70–80%" : c >= 0.6 ? "60–70%" : "50–60%";
      const bb = (R.byBand[band] ||= { ...blank(), sp: 0 });
      add(bb, hit, null);
      bb.sp += c;
    }
  });
  const mh = hitSel(pk.main, tot);
  add(R.main, mh, units(pk.main, mh));
  if (pk.main.sd === "under") add(R.unders, mh, units(pk.main, mh));
  add((R.byComp[pk.c] ||= blank()), mh, units(pk.main, mh));
  const bestOut = [];
  for (const s of pk.best || []) {
    const h = hitSel(s, tot);
    add(R.best, h, units(s, h));
    add(s.sd === "under" ? R.bestUnders : R.bestOvers, h, units(s, h));
    add((R.bestByComp[pk.c] ||= blank()), h, units(s, h));
    bestOut.push({ ...s, hit: h });
  }
  if (R.recent.length < 120) R.recent.push({ id, t: pk.t, c: pk.c, h: pk.h, a: pk.a, hn: pk.hn, an: pk.an, sc: pk.sc, ft: pk.ft, top: pk.top, xg: pk.xg, main: { ...pk.main, hit: mh }, best: bestOut, p25: pk.p[2] });
}
R.calib = bins.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, avgP: b.sp / b.n, rate: b.hit / b.n }));
for (const p of Object.values(history.picks)) { if (p.st === "pending") R.pending++; if (p.st === "void") R.voided++; }
R.graded = graded_.length;

// ------------------------------------------------------------------ learning from the record
function fitPlatt(xs, ys, priorAB, strength) {
  let a = priorAB[0], b = priorAB[1];
  for (let it = 0; it < 50; it++) {
    let ga = -strength * (a - priorAB[0]), gb = -strength * (b - priorAB[1]);
    let haa = strength, hbb = strength, hab = 0;
    for (let i = 0; i < xs.length; i++) {
      const z = M.logit(xs[i]);
      const p = 1 / (1 + Math.exp(-(a + b * z)));
      ga += ys[i] - p; gb += (ys[i] - p) * z;
      const w = p * (1 - p);
      haa += w; hbb += w * z * z; hab += w * z;
    }
    const det = haa * hbb - hab * hab;
    if (det <= 0) break;
    a += (hbb * ga - hab * gb) / det;
    b += (haa * gb - hab * ga) / det;
  }
  return [+a.toFixed(3), +Math.min(1.4, Math.max(0.7, b)).toFixed(3)];
}
const notes = [];
const live = {};
const newPlatt = { ...(calib.params.platt || {}) };
M.LINES.forEach((L, i) => {
  const xs = [], ys = [];
  for (const [, pk] of graded_) if (pk.r) { xs.push(pk.r[i]); ys.push(pk.sc[0] + pk.sc[1] > L ? 1 : 0); }
  live[L] = xs.length;
  if (xs.length >= MIN_N) {
    const priorAB = (backtest?.params?.platt || {})[String(L)] || [0, 1];
    const ab = fitPlatt(xs, ys, priorAB, 100);
    const old = newPlatt[String(L)] || [0, 1];
    if (Math.abs(ab[0] - old[0]) > 0.02 || Math.abs(ab[1] - old[1]) > 0.02) {
      newPlatt[String(L)] = ab;
      notes.push(`Over/Under ${L} calibration refit on ${xs.length} graded picks`);
    }
  }
});
let newW = calib.params.wMkt ?? M.DEFAULTS.wMkt;
const withMkt = graded_.filter(([, pk]) => pk.s && pk.lh);
live.market = withMkt.length;
if (withMkt.length >= MIN_N) {
  const wBt = backtest?.params?.wMkt ?? M.DEFAULTS.wMkt;
  let best = newW, bestL = Infinity;
  for (let w = 0.3; w <= 0.851; w += 0.05) {
    let ll = 20 * (w - wBt) ** 2;
    for (const [, pk] of withMkt) {
      const p = M.predict({ lh: pk.lh, la: pk.la, sigma: pk.sg, rho: pk.rho, mkt: {}, s: pk.s, wMkt: w }).raw[2.5];
      const y = pk.sc[0] + pk.sc[1] > 2.5;
      ll -= Math.log(Math.max(1e-6, y ? p : 1 - p));
    }
    if (ll < bestL) { bestL = ll; best = +w.toFixed(2); }
  }
  if (Math.abs(best - newW) >= 0.05) { notes.push(`Market weight ${Math.round(newW * 100)}% → ${Math.round(best * 100)}% (${withMkt.length} graded picks with odds)`); newW = best; }
}
calib.live = live;
if (notes.length) {
  calib.revision = (calib.revision || 0) + 1;
  calib.version = `${M.MODEL_VERSION}.${calib.revision}`;
  calib.params.platt = newPlatt;
  calib.params.wMkt = newW;
  calib.source = "graded picks + back-test";
  calib.changelog.push({ v: calib.version, at: new Date().toISOString().slice(0, 10), note: notes.join("; ") + "." });
}
calib.updated = new Date().toISOString();
calib.fit = { matches: fit.n, teams: Object.keys(teamLeague).length, rho };
R.version = calib.version;

// ------------------------------------------------------------------ Secret Sauce record (separate from the main record)
// Every 70%+ selection on Over/Under 0.5, 1.5 and 4.5, worked out from the probabilities saved before kick-off.
const SAUCE_START = Date.UTC(2026, 11, 12, 14, 0) / 1000; // rule switched on (16:00 SAST, 12 Dec 2026)
const sauceLabel = (s) => `${s.sd === "over" ? "Over" : "Under"} ${s.l}`;
const SR = {
  updated: new Date().toISOString(), started: new Date(SAUCE_START * 1000).toISOString(),
  rule: "Every Over/Under 0.5, 1.5 and 4.5 selection at 70% or more", all: blank(), live: blank(), backfill: blank(),
  byLine: {}, byBand: {}, byComp: {}, combo: { n: 0, hit: 0 }, comboLive: { n: 0, hit: 0 }, recent: [], pending: 0,
  compare: { main: R.main, best: R.best },
};
for (const [id, pk] of graded_) {
  const tot = pk.sc[0] + pk.sc[1];
  const over = {}; M.LINES.forEach((L, i) => (over[L] = pk.p[i]));
  const mk = pk.mk ? { line: pk.mk.l, over: pk.mk.o, under: pk.mk.u } : null;
  const picks = M.saucePicks(over, mk).map((x) => ({ l: x.line, sd: x.side, p: +x.p.toFixed(4), o: x.odds ?? null }));
  if (!picks.length) continue;
  const isLive = pk.t >= SAUCE_START;
  let allHit = true;
  for (const s of picks) {
    const hit = hitSel(s, tot);
    s.hit = hit;
    if (!hit) allHit = false;
    const u = units(s, hit);
    add(SR.all, hit, u);
    add(isLive ? SR.live : SR.backfill, hit, u);
    const lb = (SR.byLine[sauceLabel(s)] ||= { ...blank(), sp: 0 }); add(lb, hit, u); lb.sp += s.p;
    const band = s.p >= 0.9 ? "90%+" : s.p >= 0.8 ? "80–90%" : "70–80%";
    const bb = (SR.byBand[band] ||= { ...blank(), sp: 0 }); add(bb, hit, u); bb.sp += s.p;
    add((SR.byComp[pk.c] ||= blank()), hit, u);
  }
  SR.combo.n++; if (allHit) SR.combo.hit++;
  if (isLive) { SR.comboLive.n++; if (allHit) SR.comboLive.hit++; }
  if (SR.recent.length < 120) SR.recent.push({ id, t: pk.t, c: pk.c, hn: pk.hn, an: pk.an, sc: pk.sc, picks, all: allHit, live: isLive });
}
SR.pending = Object.values(history.picks).filter((p) => p.st === "pending").length;
write("sauce.json", SR);
console.log(`secret sauce: ${SR.all.hit}/${SR.all.n} picks (${SR.live.n} since the rule started), all-in matches ${SR.combo.hit}/${SR.combo.n}`);

// mark which fixtures have a saved pre-kick-off pick (the rest started before we first predicted them)
for (const m of fx.matches) { if (history.picks[m.id]) m.tracked = true; else delete m.tracked; }

// ------------------------------------------------------------------ write
write("fixtures.json", fx);
write("history.json", history);
write("record.json", R);
write("calibration.json", calib);
console.log(`track record: ${R.graded} graded, main ${R.main.hit}/${R.main.n}, best bets ${R.best.hit}/${R.best.n}; model ${calib.version}`);
