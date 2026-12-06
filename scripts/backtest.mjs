// Walk-forward back-test of the goals model on past league seasons from football-data.co.uk.
// Gives the live model a head start: Dixon–Coles rho, market blend weight and per-line calibration.
// Re-runs at most once a week (the result is cached on the data branch).
//
// node scripts/backtest.mjs work/fd_hist.json site/data datastore
import fs from "fs";
import path from "path";
import * as M from "../site/assets/model.js";

const [src = "work/fd_hist.json", outDir = "site/data", prevDir = "datastore"] = process.argv.slice(2);
const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const prev = read(path.join(prevDir, "backtest.json"), null);
const rows = read(src, []);
const DAY = 86400;
const force = process.env.GL_BACKTEST === "force";

if (!rows.length) {
  if (prev) fs.writeFileSync(path.join(outDir, "backtest.json"), JSON.stringify(prev));
  console.log("backtest: no past-season rows; kept the previous result");
  process.exit(0);
}
if (!force && prev && prev.rows === rows.length && Date.now() - Date.parse(prev.at) < 7 * DAY * 1000) {
  fs.writeFileSync(path.join(outDir, "backtest.json"), JSON.stringify(prev));
  console.log(`backtest: reusing result from ${prev.at}`);
  process.exit(0);
}

const t0 = Date.now();
const seasonOf = (t) => { const d = new Date(t * 1000); return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
const byDiv = {};
for (const r of rows) (byDiv[r.div] ||= []).push(r);
const obs = [];
const perLeague = {};
const seasons = new Set();
for (const [div, rs] of Object.entries(byDiv)) {
  rs.sort((a, b) => a.t - b.t);
  const ms = rs.map((r) => ({ t: r.t, c: div, h: r.home, a: r.away, hg: r.hg, ag: r.ag, x: r.hxg != null && r.axg != null ? [r.hxg, r.axg] : null, close: r.close || r.pre, s: seasonOf(r.t) }));
  const teamLeague = {};
  for (const m of ms) teamLeague[m.h] = teamLeague[m.a] = div;
  const teamsBySeason = {};
  for (const m of ms) (teamsBySeason[m.s] ||= new Set()).add(m.h);
  const first = ms[0].t;
  let W = first + 300 * DAY;
  const end = ms[ms.length - 1].t + 1;
  while (W < end) {
    const wk = ms.filter((m) => m.t >= W && m.t < W + 7 * DAY);
    if (wk.length) {
      const s = seasonOf(W);
      const prior = {};
      if (teamsBySeason[s - 1]) for (const tm of teamsBySeason[s] || []) if (!teamsBySeason[s - 1].has(tm)) prior[tm] = [-0.12, -0.1];
      const fit = M.fitRatings(ms.filter((m) => m.t < W && m.t > W - 730 * DAY), { asOf: W, teamLeague, prior, domestic: new Set([div]), iters: 30 });
      for (const m of wk) {
        const L = M.lambdas(fit, m);
        const nH = fit.nEff[m.h] || 0, nA = fit.nEff[m.a] || 0;
        const sigma = Math.sqrt(0.05 ** 2 + 0.25 / (nH + nA + 4));
        const o = { div, lh: L.lh, la: L.la, sigma, hg: m.hg, ag: m.ag, s: null, pM: null, odds: null };
        if (m.close) {
          const nv = M.noVig(m.close.over, m.close.under);
          if (nv) { o.pM = nv.pOver; o.odds = [m.close.over, m.close.under]; }
        }
        obs.push(o);
        perLeague[div] = (perLeague[div] || 0) + 1;
        seasons.add(seasonOf(m.t));
      }
    }
    W += 7 * DAY;
  }
}
console.log(`backtest: ${obs.length} predictions in ${Date.now() - t0} ms`);
const rho = M.fitRho(obs);
for (const o of obs) if (o.pM != null) { const sc = M.marketScale(o.lh, o.la, rho, o.sigma, 2.5, o.pM); if (sc && sc > 0.55 && sc < 1.8) o.s = sc; }
const ll = (p, y) => -Math.log(Math.max(1e-9, y ? p : 1 - p));
const withM = obs.filter((o) => o.s);
const raw = (o, w) => M.predict({ lh: o.lh, la: o.la, sigma: o.sigma, rho, mkt: o.s ? {} : null, s: o.s, wMkt: w }).raw;
let bestW = 0.6, bestL = Infinity;
const curve = [];
for (let w = 0; w <= 1.0001; w += 0.05) {
  let L = 0;
  for (const o of withM) L += ll(raw(o, w)[2.5], o.hg + o.ag > 2.5);
  curve.push([+w.toFixed(2), +(L / Math.max(1, withM.length)).toFixed(4)]);
  if (L < bestL) { bestL = L; bestW = +w.toFixed(2); }
}
const wMkt = Math.min(0.85, Math.max(0.3, bestW));
// per-line calibration on the blended probabilities
const P = obs.map((o) => raw(o, wMkt));
function platt(xs, ys) {
  let a = 0, b = 1;
  const k = 50;
  for (let it = 0; it < 50; it++) {
    let ga = -k * a, gb = -k * (b - 1), haa = k, hbb = k, hab = 0;
    for (let i = 0; i < xs.length; i++) {
      const z = M.logit(xs[i]); const p = 1 / (1 + Math.exp(-(a + b * z)));
      ga += ys[i] - p; gb += (ys[i] - p) * z; const w = p * (1 - p); haa += w; hbb += w * z * z; hab += w * z;
    }
    const det = haa * hbb - hab * hab; if (det <= 0) break;
    a += (hbb * ga - hab * gb) / det; b += (haa * gb - hab * ga) / det;
  }
  return [+a.toFixed(3), +Math.min(1.4, Math.max(0.7, b)).toFixed(3)];
}
const pl = {};
for (const L of M.LINES) pl[String(L)] = platt(P.map((p) => p[L]), obs.map((o) => (o.hg + o.ag > L ? 1 : 0)));
// metrics on the O/U 2.5 line
const cal = (p, L) => { const c = pl[String(L)]; return 1 / (1 + Math.exp(-(c[0] + c[1] * M.logit(p)))); };
let llModel = 0, llMkt = 0, llBlend = 0, n = 0;
const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, sp: 0, hit: 0 }));
let bets = { n: 0, hit: 0, units: 0 }, bets70 = { n: 0, hit: 0, units: 0 };
obs.forEach((o, i) => {
  const y = o.hg + o.ag > 2.5;
  const pf = cal(P[i][2.5], 2.5);
  const b = bins[Math.min(9, Math.floor(pf * 10))]; b.n++; b.sp += pf; if (y) b.hit++;
  if (o.s) {
    n++; llModel += ll(raw(o, 0)[2.5], y); llMkt += ll(o.pM, y); llBlend += ll(pf, y);
    const side = pf >= 0.5 ? 0 : 1; const p = Math.max(pf, 1 - pf); const hit = side === 0 ? y : !y;
    const u = hit ? o.odds[side] - 1 : -1;
    bets.n++; if (hit) bets.hit++; bets.units += u;
    if (p >= 0.7) { bets70.n++; if (hit) bets70.hit++; bets70.units += u; }
  }
});
const out = {
  at: new Date().toISOString(), rows: rows.length, n: obs.length, withOdds: n,
  seasons: [...seasons].sort().map((y) => `${y}/${String(y + 1).slice(2)}`).join(", "),
  leagues: perLeague,
  params: { wMkt, rho, platt: pl },
  metrics: {
    logLoss25: { model: +(llModel / n).toFixed(4), market: +(llMkt / n).toFixed(4), blend: +(llBlend / n).toFixed(4) },
    main25: { ...bets, units: +bets.units.toFixed(1) }, conf70: { ...bets70, units: +bets70.units.toFixed(1) },
    wCurve: curve,
  },
  bins: bins.filter((b) => b.n).map((b) => ({ lo: b.lo, n: b.n, avgP: +(b.sp / b.n).toFixed(3), rate: +(b.hit / b.n).toFixed(3) })),
};
fs.writeFileSync(path.join(outDir, "backtest.json"), JSON.stringify(out));
console.log(`backtest done in ${Date.now() - t0} ms: rho ${rho}, market weight ${wMkt}, log-loss model ${out.metrics.logLoss25.model} market ${out.metrics.logLoss25.market} blend ${out.metrics.logLoss25.blend}`);
