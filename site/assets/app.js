import { predict, whyText, band, LINES, noVig, BEST_MIN, saucePicks } from "./model.js?v=__BUILD__";

const S = {
  fx: null, tm: null, preds: {}, comp: "all", side: "all", best: "all", only70: false, q: "",
  showAllBets: false, open: null, record: null, calib: null, backtest: null, tabs: {},
};

// ------------------------------------------------------------------ helpers
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(3)) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const pct = (p, d = 0) => (p == null || isNaN(p) ? "–" : `${(p * 100).toFixed(d)}%`);
const odds = (o) => (o ? o.toFixed(2) : "–");
const ord = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const sideName = (s) => (s === "over" ? "Over" : "Under");
const now = () => Date.now() / 1000;
const DAY = 86400;

async function load(name) {
  const r = await fetch(`data/${name}.json`, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${name}.json: ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------------ local time
const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const fDay = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const fShortY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "2-digit" });
const fShortN = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const fShort = { format: (d) => (Date.now() - d.getTime() < 300 * 864e5 && d.getFullYear() === new Date().getFullYear() ? fShortN : fShortY).format(d) };
const fWk = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const fMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const tzShort = (() => { try { return new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || ""; } catch { return ""; } })();
const dt = (t) => new Date(t * 1000);
const dayKey = (t) => { const d = dt(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
function dayLabel(t) {
  const d = dt(t), today = new Date();
  const tom = new Date(); tom.setDate(today.getDate() + 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  const base = fDay.format(d);
  return same(d, today) ? `Today, ${base}` : same(d, tom) ? `Tomorrow, ${base}` : base;
}
function countdown(t) {
  const s = t - now();
  if (s <= 0) return "now";
  const d = Math.floor(s / DAY), hh = Math.floor((s % DAY) / 3600), mm = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${hh}h ${mm}m` : hh > 0 ? `${hh}h ${mm}m` : `${mm}m`;
}

// ------------------------------------------------------------------ teams
const team = (id) => {
  const t = S.tm.teams[id];
  if (t) return t;
  const i = S.tm.index[id];
  return i ? { id, name: i[0], short: i[1], abbr: i[2], logo: i[3] } : { id, name: "Unknown", short: "Unknown" };
};
const tName = (id) => team(id).short || team(id).name;
const comp = (id) => S.fx.comps.find((c) => c.id === id) || { id, name: id, short: id };
function crest(id, cls = "crest") {
  const t = team(id);
  if (t.logo) {
    const img = h("img", { class: cls, src: t.logo, alt: "", loading: "lazy", referrerpolicy: "no-referrer", width: 22, height: 22 });
    img.addEventListener("error", () => img.replaceWith(h("span", { class: `${cls} ph` }, (t.abbr || t.name || "?").slice(0, 3))));
    return img;
  }
  return h("span", { class: `${cls} ph`, "aria-hidden": "true" }, (t.abbr || t.name || "?").slice(0, 3));
}
function posText(p, matchComp) {
  if (!p || !p.pos) return null;
  const grp = p.group ? ` ${p.group}` : "";
  const other = p.comp && p.comp !== matchComp ? ` in ${comp(p.comp).short || p.comp}` : "";
  return `${ord(p.pos)}${grp}${other}`;
}
function formDots(f) {
  if (!f) return null;
  return h("span", { class: "form", title: `Last ${f.length}: ${f.split("").join(" ")} (newest first)`, "aria-label": `Form, newest first: ${f}` }, ...f.split("").map((c) => h("i", { class: c })));
}

// ------------------------------------------------------------------ predictions
function pred(m) {
  if (!m.inp) return null;
  return (S.preds[m.id] ||= predict(m.inp));
}
function sauce(m) {
  const p = pred(m);
  if (!p) return [];
  const over = {};
  for (const L of LINES) over[L] = p.lines[L].over;
  return saucePicks(over, m.inp.mkt);
}
function visible(m) {
  if (m.postponed) return false;
  const t = now();
  if (m.state === "post" || m.done) return false;
  if (t > m.t + 2.6 * 3600) return false; // finished since the last refresh
  return m.t <= t + 7 * DAY;
}

// ------------------------------------------------------------------ ladder
function ladder(p, compact = true) {
  const wrap = h("div", { class: "ladder", role: "img", "aria-label": LINES.map((L) => `Over ${L} ${pct(p.lines[L].over)}`).join(", ") });
  for (const L of LINES) {
    const u = p.lines[L].under;
    wrap.append(h("div", { class: "rungw", title: `Over ${L}: ${pct(p.lines[L].over)} · Under ${L}: ${pct(u)}` },
      h("div", { class: `rung${L === 2.5 ? " main" : ""}` }, h("i", { style: { height: `${(u * 100).toFixed(1)}%` } })),
      compact ? h("span", { class: "lbl" }, String(L)) : null));
  }
  return wrap;
}

// ------------------------------------------------------------------ best bets
function allBets() {
  const out = [];
  for (const m of S.fx.matches) {
    if (!visible(m) || m.state !== "pre") continue;
    const p = pred(m);
    if (!p) continue;
    for (const b of p.picks.best) out.push({ m, b });
  }
  return out.sort((x, y) => (S.sort === "edge" ? (y.b.edge ?? -9) - (x.b.edge ?? -9) || y.b.p - x.b.p : y.b.p - x.b.p));
}
// Steals: every selection with a real bookmaker price, ranked by expected profit at that price.
function allSteals() {
  const out = [];
  for (const m of S.fx.matches) {
    if (!visible(m) || m.state !== "pre" || !m.inp || !m.inp.mkt) continue;
    const p = pred(m), mk = m.inp.mkt, nv = noVig(mk.over, mk.under);
    if (!p || !nv || !p.lines[mk.line]) continue;
    for (const side of ["over", "under"]) {
      const prob = p.lines[mk.line][side];
      const o = side === "over" ? mk.over : mk.under;
      const imp = side === "over" ? nv.pOver : 1 - nv.pOver;
      if (prob < 0.5 || o < (S.minOdds || 1.5)) continue;
      out.push({ m, b: { line: mk.line, side, p: prob, odds: o, implied: imp, edge: prob - imp, ev: prob * o - 1, fair: 1 / prob, book: mk.book } });
    }
  }
  return out.sort((x, y) => y.b.ev - x.b.ev);
}
function priceText(b) {
  if (b.odds) return h("span", {}, `@ ${odds(b.odds)} `, h("span", { class: b.edge >= 0 ? "edge-pos" : "edge-neg", title: "Our probability minus the bookmaker's (margin removed)" }, `${b.edge >= 0 ? "+" : "−"}${Math.abs(b.edge * 100).toFixed(0)} pts`));
  return h("span", { class: "muted", title: "No bookmaker odds for this line; this is the price that would break even" }, `fair ${odds(b.fair)}`);
}
function renderBets() {
  const stealMode = S.sort === "steal";
  const all = stealMode ? allSteals() : allBets();
  const list = all.filter((x) => S.best === "all" || x.b.side === (S.best === "unders" ? "under" : "over")).filter((x) => S.comp === "all" || x.m.comp === S.comp);
  const box = h("aside", { class: "bets", "aria-labelledby": "bb-h" });
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Show" });
  for (const [k, lbl] of [["all", "All"], ["unders", "Unders only"], ["overs", "Overs only"]]) {
    seg.append(h("button", { type: "button", "aria-pressed": String(S.best === k), onclick: () => { S.best = k; S.showAllBets = false; render(); } }, lbl));
  }
  const nUnd = all.filter((x) => x.b.side === "under").length;
  const sort = h("div", { class: "seg", role: "group", "aria-label": "Sort by" });
  for (const [k, lbl] of [["p", "Probability"], ["edge", "Edge vs bookmaker"], ["steal", "Steals"]]) sort.append(h("button", { type: "button", "aria-pressed": String((S.sort || "p") === k), onclick: () => { S.sort = k; render(); } }, lbl));
  box.append(
    h("h2", { id: "bb-h" }, "Best bets this week"),
    h("p", { class: "sub" }, stealMode
      ? `Every pick with a bookmaker price, at least 50% likely, ranked by value: how much you'd expect to win or lose per 1 staked at that price.`
      : `Every over/under call at ${Math.round(BEST_MIN * 100)}% or higher (${all.length} picks, ${nUnd} unders${S.comp !== "all" ? `; filtered to ${comp(S.comp).name}` : ""}). Edge = our probability minus the bookmaker's.`),
    seg, h("div", { class: "sort" }, "Sort by", sort),
  );
  if (stealMode) {
    const mo = h("div", { class: "seg", role: "group", "aria-label": "Minimum odds" });
    for (const v of [1.3, 1.5, 1.8]) mo.append(h("button", { type: "button", "aria-pressed": String((S.minOdds || 1.5) === v), onclick: () => { S.minOdds = v; S.showAllBets = false; render(); } }, v.toFixed(2)));
    const steals = all.filter((x) => x.b.ev > 0).length;
    box.append(h("div", { class: "sort" }, "Lowest odds", mo),
      h("p", { class: "steal-note" }, steals
        ? `${steals} steal${steals > 1 ? "s" : ""} right now: our chance beats the bookmaker's price even after their margin, so these should make money over time if we're right.`
        : "No steals right now. A steal is a pick where our chance beats the bookmaker's price even after their margin. These are the closest, best value first; a negative value means the price is still slightly too short."));
  }
  const ul = h("ul", { class: "bet-list" });
  const shown = S.showAllBets ? list : list.slice(0, matchMedia("(min-width: 1080px)").matches ? 25 : 8);
  for (const { m, b } of shown) {
    const li = h("li", { class: `bet ${b.side}`, tabindex: "0", role: "button", "aria-label": `${sideName(b.side)} ${b.line}, ${pct(b.p)}, ${tName(m.home.id)} v ${tName(m.away.id)}`, onclick: () => openMatch(m.id), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openMatch(m.id); } } },
      h("span", { class: "p" }, pct(b.p)),
      h("span", { class: "sel" }, `${sideName(b.side)} ${b.line} `, stealMode ? (b.ev > 0 ? h("span", { class: "tag steal" }, "Steal") : null) : h("span", { class: `tag ${b.side}` }, band(b.p))),
      h("span", { class: "when" }, fWk.format(dt(m.t))),
      h("span", { class: "who" }, `${tName(m.home.id)} v ${tName(m.away.id)}`, h("span", { class: "muted" }, `  ${comp(m.comp).short}`)),
      h("span", { class: "price" }, stealMode ? h("span", { title: `${b.book}: ${odds(b.odds)}, which implies ${pct(b.implied)} after removing the margin` }, `@ ${odds(b.odds)} `, h("span", { class: b.ev >= 0 ? "edge-pos" : "edge-neg", title: "Expected profit or loss per 1 staked at this price" }, `value ${b.ev >= 0 ? "+" : "−"}${Math.abs(b.ev * 100).toFixed(1)}%`)) : priceText(b)));
    ul.append(li);
  }
  if (!list.length && stealMode) ul.append(h("li", { class: "empty" }, "No priced picks at these odds in this selection. Try a lower minimum or All competitions."));
  else if (!list.length) ul.append(h("li", { class: "empty" }, S.best === "unders" ? "No unders at 70% or higher in this selection yet. Try All competitions or check back after the next update." : "Nothing at 70% or higher in this selection yet."));
  box.append(ul);
  if (list.length > shown.length) box.append(h("div", { class: "bet-more" }, h("button", { class: "btn", type: "button", onclick: () => { S.showAllBets = true; render(); } }, `Show all ${list.length}`)));
  return box;
}

// ------------------------------------------------------------------ latest results
function settle(sel, h90, a90) {
  if (h90 == null || a90 == null) return null;
  const tot = h90 + a90;
  return sel.side === "over" ? tot > sel.line : tot < sel.line;
}
function renderResults() {
  const t = now();
  const done = S.fx.matches.filter((m) => m.done && !m.postponed && t - m.t < 40 * 3600).sort((a, b) => b.t - a.t);
  if (!done.length) return null;
  const box = h("section", { class: "bets results", "aria-labelledby": "res-h" },
    h("h2", { id: "res-h" }, "Latest results"),
    h("p", { class: "sub" }, "Final scores from the last day or so. Picks settle on the 90-minute score; the track record adds them on the next update."));
  const ul = h("ul", { class: "bet-list" });
  const shown = S.showAllRes ? done : done.slice(0, 6);
  for (const m of shown) {
    const p = pred(m);
    const known = m.h90 != null && m.a90 != null;
    const score = `${m.hs}–${m.as}`;
    const s90 = known ? `${m.h90}–${m.a90}` : null;
    const picks = [];
    if (p && !m.tracked) picks.push(h("span", { class: "muted" }, "Started before our first prediction, so it isn't in the track record."));
    else if (p) {
      for (const sel of [p.picks.main, ...p.picks.best.filter((b) => !(b.line === 2.5 && b.side === p.picks.main.side))]) {
        const hit = settle(sel, m.h90, m.a90);
        picks.push(h("span", { class: `rp ${hit == null ? "" : hit ? "won" : "lost"}` }, `${sideName(sel.side)} ${sel.line} ${pct(sel.p)} `, hit == null ? h("span", { class: "muted" }, "void") : yn(hit)));
      }
    }
    ul.append(h("li", { class: "rrow", tabindex: "0", role: "button", onclick: () => openMatch(m.id), onkeydown: (e) => { if (e.key === "Enter") openMatch(m.id); } },
      h("span", { class: "rt" }, fWk.format(dt(m.t)), h("small", {}, comp(m.comp).short)),
      h("span", { class: "rteams" },
        h("span", { class: "team" }, crest(m.home.id), h("span", { class: "nm" }, tName(m.home.id)), h("b", { class: "sc num" }, String(m.hs))),
        h("span", { class: "team" }, crest(m.away.id), h("span", { class: "nm" }, tName(m.away.id)), h("b", { class: "sc num" }, String(m.as)))),
      h("span", { class: "rmeta" },
        m.et ? h("span", { class: "muted" }, s90 ? `${m.pens ? "Penalties" : "Extra time"}; ${s90} after 90 minutes` : "Extra time; 90-minute score unknown, so picks are void") : null,
        p && m.tracked ? h("span", { class: "muted" }, `We expected ${p.scores[0].h}–${p.scores[0].a} (xG ${p.lh.toFixed(1)}–${p.la.toFixed(1)})`) : null,
        ...picks)));
  }
  box.append(ul);
  if (done.length > shown.length) box.append(h("div", { class: "bet-more" }, h("button", { class: "btn", type: "button", onclick: () => { S.showAllRes = true; render(); } }, `Show all ${done.length}`)));
  return box;
}

// ------------------------------------------------------------------ matches list
function filtersEl(ms) {
  const counts = {};
  for (const m of ms) counts[m.comp] = (counts[m.comp] || 0) + 1;
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Competition" });
  chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(S.comp === "all"), onclick: () => { S.comp = "all"; render(); } }, "All", h("small", {}, String(ms.length))));
  for (const c of S.fx.comps) {
    if (!counts[c.id]) continue;
    chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(S.comp === c.id), title: c.name, onclick: () => { S.comp = c.id; render(); } }, c.short, h("small", {}, String(counts[c.id]))));
  }
  const side = h("div", { class: "seg", role: "group", "aria-label": "Main pick" });
  for (const [k, lbl] of [["all", "All picks"], ["under", "Unders"], ["over", "Overs"]]) side.append(h("button", { type: "button", "aria-pressed": String(S.side === k), onclick: () => { S.side = k; render(); } }, lbl));
  const search = h("input", { class: "search", type: "search", placeholder: "Find a team", value: S.q, "aria-label": "Find a team" });
  search.addEventListener("input", () => { S.q = search.value; renderList(); });
  const c70 = h("input", { type: "checkbox", checked: S.only70 || null });
  c70.addEventListener("change", () => { S.only70 = c70.checked; render(); });
  return h("div", { class: "filters" }, chips, h("div", { class: "frow" }, search, side, h("label", { class: "check" }, c70, "Has a 70%+ pick")),
    h("div", { class: "tz" }, `Kick-off times are in your time zone (${tzName}${tzShort ? `, ${tzShort}` : ""}).`));
}
function matchFilter(m) {
  if (S.comp !== "all" && m.comp !== S.comp) return false;
  const p = pred(m);
  if (S.side !== "all" && (!p || p.picks.main.side !== S.side)) return false;
  if (S.only70 && (!p || !p.picks.best.length)) return false;
  if (S.q) {
    const q = S.q.toLowerCase();
    if (![m.home.id, m.away.id].some((id) => (team(id).name || "").toLowerCase().includes(q) || (team(id).short || "").toLowerCase().includes(q))) return false;
  }
  return true;
}
function matchRow(m) {
  const p = pred(m);
  const open = S.open === m.id;
  const live = m.state === "in";
  const timeCell = live
    ? h("div", { class: "time" }, h("span", { class: "tag live" }, "Live"), h("small", {}, m.clock || m.detail || ""))
    : h("div", { class: "time" }, fTime.format(dt(m.t)), h("small", {}, comp(m.comp).short));
  const tline = (side) => {
    const s = m[side];
    return h("div", { class: "team" }, crest(s.id), h("span", { class: "nm" }, tName(s.id)),
      posText(s.pos, m.comp) ? h("span", { class: "pos" }, posText(s.pos, m.comp)) : null, formDots(s.form),
      live ? h("span", { class: "sc num" }, String(side === "home" ? m.hs ?? 0 : m.as ?? 0)) : null);
  };
  const meta = h("div", { class: "meta" });
  if (p) {
    const mp = p.picks.main;
    meta.append(
      h("span", { class: "pick" }, `${sideName(mp.side)} 2.5 `, h("span", { class: "pp" }, pct(mp.p))),
      h("span", {}, "xG ", h("b", { class: "num" }, `${p.lh.toFixed(2)}–${p.la.toFixed(2)}`)),
    );
    const mk = m.inp.mkt;
    if (mk) {
      const nv = noVig(mk.over, mk.under);
      meta.append(h("span", { title: `${mk.book}: Over ${mk.line} ${odds(mk.over)}, Under ${mk.line} ${odds(mk.under)}` }, `O/U ${mk.line} `, h("b", { class: "num" }, `${odds(mk.over)} / ${odds(mk.under)}`), h("span", { class: "muted" }, ` (${pct(nv?.pOver)} over)`)));
    } else meta.append(h("span", { class: "muted" }, "No odds yet"));
    for (const b of p.picks.best) meta.append(h("span", { class: "tag best", title: "70%+ best bet" }, `${sideName(b.side)} ${b.line} · ${pct(b.p)}`));
  } else meta.append(h("span", { class: "muted" }, "Not enough data for a prediction"));
  const row = h("button", { class: "row", type: "button", "aria-expanded": String(open), "aria-controls": `p-${m.id}`, onclick: () => toggle(m.id) },
    timeCell, h("div", { class: "teams" }, tline("home"), tline("away")), p ? ladder(p) : h("div", { class: "ladder" }), meta);
  const wrap = h("div", { class: "match", id: `m-${m.id}` }, row);
  if (open) wrap.append(panel(m, p));
  return wrap;
}
function renderList() {
  const box = $("#list");
  if (!box) return;
  box.replaceChildren();
  const ms = S.fx.matches.filter(visible).filter(matchFilter).sort((a, b) => a.t - b.t);
  if (!ms.length) { box.append(h("p", { class: "empty" }, "No matches fit these filters. Clear the search or pick another competition.")); return; }
  let curDay = null, dayEl = null, curComp = null, compEl = null;
  for (const m of ms) {
    const dk = dayKey(m.t);
    if (dk !== curDay) {
      curDay = dk; curComp = null;
      dayEl = h("section", { class: "day" }, h("h2", {}, dayLabel(m.t)));
      box.append(dayEl);
    }
    if (m.comp !== curComp) {
      curComp = m.comp;
      const c = comp(m.comp);
      compEl = h("div", { class: "comp" }, h("h3", {}, c.name, h("span", { class: "region" }, c.region)));
      dayEl.append(compEl);
    }
    compEl.append(matchRow(m));
  }
}
function toggle(id) {
  S.open = S.open === id ? null : id;
  history.replaceState(null, "", S.open ? `#m/${S.open}` : "#matches");
  renderList();
  if (S.open) $(`#m-${S.open}`)?.scrollIntoView({ block: "nearest" });
}
function openMatch(id) {
  S.open = id;
  S.comp = "all"; S.side = "all"; S.only70 = false; S.q = "";
  history.replaceState(null, "", `#m/${id}`);
  render();
  requestAnimationFrame(() => $(`#m-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
}

// ------------------------------------------------------------------ breakdown panel
function panel(m, p) {
  const el = h("div", { class: "panel", id: `p-${m.id}` });
  if (!p) { el.append(h("p", { class: "muted" }, "We don't have enough recent matches for one of these teams to make a pick.")); return el; }
  const names = { h: tName(m.home.id), a: tName(m.away.id) };
  const mp = p.picks.main;
  const facts = h("div", { class: "facts" },
    h("span", {}, "Expected goals ", h("b", {}, `${p.expTot.toFixed(2)}`)),
    h("span", {}, "Both teams score ", h("b", {}, pct(p.btts))),
    h("span", {}, `${names.h} win `, h("b", {}, pct(p.home)), "  draw ", h("b", {}, pct(p.draw)), `  ${names.a} win `, h("b", {}, pct(p.away))),
    mp.odds ? h("span", {}, `${m.inp.mkt.book} `, h("b", {}, odds(mp.odds)), " implies ", h("b", {}, pct(mp.implied)), " · edge ", h("b", { class: mp.edge >= 0 ? "edge-pos" : "edge-neg" }, `${mp.edge >= 0 ? "+" : "−"}${Math.abs(mp.edge * 100).toFixed(1)} pts`)) : h("span", {}, "Fair odds ", h("b", {}, odds(mp.fair))),
  );
  el.append(h("div", { class: "verdict" },
    h("div", { class: "big" }, pct(mp.p), h("small", {}, `${sideName(mp.side)} 2.5`)),
    h("div", {}, facts, p.picks.best.length ? h("div", { class: "facts", style: { marginTop: "6px" } }, "Best bets: ", ...p.picks.best.map((b) => h("span", { class: `tag ${b.side}` }, `${sideName(b.side)} ${b.line} ${pct(b.p)}${b.odds ? ` @ ${odds(b.odds)}` : ` (fair ${odds(b.fair)})`}`))) : null)));
  const sp = sauce(m);
  if (sp.length) el.append(h("div", { class: "sauce-box" }, h("b", {}, "Secret Sauce picks"),
    ...sp.map((x) => h("span", { class: "tag sauce" }, `${sideName(x.side)} ${x.line} ${pct(x.p)}`, h("span", { class: "sp" }, x.odds ? `@ ${odds(x.odds)}` : `fair ${odds(x.fair)}`))),
    h("span", { class: "muted" }, "Tracked on the Secret Sauce page.")));
  if (m.locked || m.state !== "pre") el.append(h("p", { class: "muted" }, m.late ? "This match had started before our first prediction, so it isn't in the track record." : "Locked at kick-off: this is the pick we saved before the match."));
  if (mp.odds && mp.ev < 0 && mp.p >= 0.6) el.append(h("p", { class: "muted" }, `Likely isn't the same as good value: at ${odds(mp.odds)} this pick loses money in the long run unless it wins more than ${pct(1 / mp.odds)} of the time.`));

  const cols = h("div", { class: "cols" });
  cols.append(h("div", {}, h("h4", {}, "Why this pick"), h("ul", { class: "why" }, whyText(m.inp, p, names).map((s) => h("li", {}, s)))));
  cols.append(h("div", {}, h("h4", {}, "What moved the needle"), needle(m.inp.factors)));
  el.append(cols);

  // ladder table + scorelines
  const lt = h("table", { class: "ladder-tbl" }, h("thead", {}, h("tr", {}, h("th", {}, "Line"), h("th", {}, "Over"), h("th", {}, "Under"), h("th", { class: "r" }, "Fair odds (O / U)"), h("th", { class: "r" }, "Bookmaker"))));
  const tb = h("tbody");
  for (const L of LINES) {
    const v = p.lines[L];
    const mk = m.inp.mkt && m.inp.mkt.line === L ? m.inp.mkt : null;
    tb.append(h("tr", {},
      h("td", {}, h("b", {}, String(L))),
      h("td", {}, h("span", { class: "bar2", style: { width: `${v.over * 60}px`, background: "var(--over)" } }), pct(v.over)),
      h("td", {}, h("span", { class: "bar2", style: { width: `${v.under * 60}px`, background: "var(--under)" } }), pct(v.under)),
      h("td", { class: "r" }, `${odds(1 / v.over)} / ${odds(1 / v.under)}`),
      h("td", { class: "r" }, mk ? `${odds(mk.over)} / ${odds(mk.under)}` : "–")));
  }
  tb.append(h("tr", {}, h("td", {}, h("b", {}, "BTTS")), h("td", {}, `Yes ${pct(p.btts)}`), h("td", {}, `No ${pct(1 - p.btts)}`), h("td", { class: "r" }, `${odds(1 / p.btts)} / ${odds(1 / (1 - p.btts))}`), h("td", { class: "r" }, "–")));
  lt.append(tb);
  el.append(h("div", { class: "cols" },
    h("div", {}, h("h4", {}, "Over/under and both teams to score"), h("div", { class: "tbl-wrap" }, lt)),
    h("div", {}, h("h4", {}, "Most likely scorelines"), scoreGrid(p, names))));

  // last 10 + h2h
  const key = `${m.home.id}-${m.away.id}`;
  const tab = S.tabs[m.id] || "home";
  const tabs = h("div", { class: "tabs seg", role: "tablist" });
  const body = h("div", { class: "tbl-wrap" });
  const set = (k) => { S.tabs[m.id] = k; draw(); };
  const draw = () => {
    tabs.replaceChildren(
      h("button", { type: "button", role: "tab", "aria-selected": String(S.tabs[m.id] === "home" || !S.tabs[m.id]), "aria-pressed": String((S.tabs[m.id] || "home") === "home"), onclick: () => set("home") }, `${names.h} last 10`),
      h("button", { type: "button", role: "tab", "aria-pressed": String(S.tabs[m.id] === "away"), onclick: () => set("away") }, `${names.a} last 10`),
      h("button", { type: "button", role: "tab", "aria-pressed": String(S.tabs[m.id] === "h2h"), onclick: () => set("h2h") }, "Head-to-head"));
    const k = S.tabs[m.id] || "home";
    body.replaceChildren(k === "h2h" ? h2hTable(S.tm.h2h[key] || [], m.home.id) : lastTable(k === "home" ? m.home.id : m.away.id));
  };
  S.tabs[m.id] = tab;
  draw();
  el.append(h("h4", {}, "Recent matches"), tabs, body);
  return el;
}
function needle(f) {
  const box = h("div", { class: "needle" });
  if (!f) return box;
  box.append(h("div", { class: "base" }, `Starting point: ${f.base.label.charAt(0).toLowerCase() + f.base.label.slice(1)} has ${f.base.e.toFixed(2)} expected goals and a ${pct(f.base.p)} chance of Over 2.5.`));
  const max = Math.max(0.06, ...f.steps.map((s) => Math.abs(s.dP)));
  for (const s of f.steps) {
    const w = (Math.abs(s.dP) / max) * 50;
    box.append(h("div", { class: "nrow", title: `${s.dGoals >= 0 ? "+" : "−"}${Math.abs(s.dGoals).toFixed(2)} expected goals` },
      h("span", {}, s.label),
      h("span", { class: "bar" }, h("i", { class: s.dP >= 0 ? "up" : "down", style: { width: `${w}%` } })),
      h("span", { class: "v" }, `${s.dP >= 0 ? "+" : "−"}${Math.abs(s.dP * 100).toFixed(1)}`)));
  }
  box.append(h("div", { class: "nkey" }, h("span", {}, "◀ fewer goals"), h("span", {}, "more goals ▶")));
  box.append(h("div", { class: "base" }, "Numbers are points of Over 2.5 probability."));
  return box;
}
function scoreGrid(p, names) {
  const max = Math.max(...p.grid.flat());
  const t = h("table", { class: "sgrid", "aria-label": `Scoreline probabilities, ${names.h} goals down, ${names.a} goals across` });
  t.append(h("tr", {}, h("th", { title: `${names.h} goals down, ${names.a} goals across` }, ""), ...p.grid[0].map((_, j) => h("th", { scope: "col" }, String(j)))));
  p.grid.forEach((row, i) => {
    t.append(h("tr", {}, h("th", { scope: "row" }, String(i)), ...row.map((v, j) => {
      const a = v / max;
      const tot = i + j;
      const col = tot > 2.5 ? "217,121,31" : "37,89,166";
      return h("td", { class: a > 0.55 ? "hot" : "", style: { background: `rgba(${col},${(0.08 + a * 0.85).toFixed(2)})` }, title: `${names.h} ${i}–${j} ${names.a}: ${pct(v, 1)}` }, (v * 100).toFixed(v >= 0.095 ? 0 : 1));
    })));
  });
  const top = h("ol", { class: "toplist" }, ...p.scores.slice(0, 6).map((s) => h("li", {}, h("b", {}, `${s.h}–${s.a}`), pct(s.p, 1))));
  return h("div", { class: "grid-wrap" }, h("div", {}, t, h("div", { class: "muted", style: { fontSize: "12px", marginTop: "4px" } }, `${names.h} goals down, ${names.a} across. Blue = under 2.5, amber = over.`)), top);
}
function yt(homeName, awayName, gh, ga, t) {
  const q = `${homeName} vs ${awayName} ${gh}-${ga} highlights ${fMonth.format(dt(t))}`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}
function lineCell(r) {
  if (!r.line) return "–";
  return h("span", { title: r.line.book ? `${r.line.book} (last line we saw)` : "" }, `${r.line.line} · ${odds(r.line.over)}/${odds(r.line.under)}`);
}
function gameRow(r, meName, oppId, oppLabelPos = true) {
  const opp = team(oppId);
  const oppNm = opp.short || opp.name;
  const [hn, an, hg, ag] = r.ha === "H" ? [meName, oppNm, r.gf, r.ga] : [oppNm, meName, r.ga, r.gf];
  const cname = (S.fx.comps.find((c) => c.id === r.c) || {}).name || r.c;
  return h("li", { class: "g" },
    h("span", { class: "g-date" }, fShort.format(dt(r.t))),
    h("span", { class: "g-comp", title: cname }, compShort(r.c)),
    h("span", { class: "g-opp" }, crest(oppId), h("span", { class: "g-oppn" }, oppNm), oppLabelPos && r.oppPos ? h("span", { class: "muted", title: "Opponent's league position before this match" }, ` ${ord(r.oppPos.pos)}`) : null),
    h("span", { class: "g-sc" }, h("span", { class: `res ${r.r}` }, r.r), ` ${r.gf}–${r.ga}`, r.et ? h("span", { class: "muted" }, r.pens ? " p" : " aet") : null),
    h("span", { class: "g-meta" },
      h("span", { class: "g-ha", title: r.n ? "Neutral venue" : r.ha === "H" ? "Home" : "Away" }, r.n ? "N" : r.ha),
      h("span", { class: "g-tot", title: "Goals in 90 minutes" }, h("span", { class: "g-k" }, "Goals "), r.tot ?? "–"),
      h("span", { class: "g-o25" }, h("span", { class: "g-k" }, "O2.5 "), yn(r.o25)),
      h("span", { class: "g-btts" }, h("span", { class: "g-k" }, "BTTS "), yn(r.btts)),
      h("span", { class: "g-line" }, r.line ? h("span", { title: r.line.book ? `${r.line.book} (last line we saw)` : "Closing line" }, h("span", { class: "g-k" }, "Line "), `${r.line.line} `, h("span", { class: "muted" }, `${odds(r.line.over)}/${odds(r.line.under)}`)) : h("span", { class: "muted g-noline" }, "–"))),
    h("a", { class: "watch g-watch", href: yt(hn, an, hg, ag, r.t), target: "_blank", rel: "noopener", "aria-label": `Watch highlights of ${hn} v ${an} on YouTube` }, "Watch"));
}
const gameHead = () => h("li", { class: "g g-head", "aria-hidden": "true" }, h("span", { class: "g-date" }, "Date"), h("span", { class: "g-comp" }, "Comp"), h("span", { class: "g-opp" }, "Opponent"), h("span", { class: "g-sc" }, "Score"),
  h("span", { class: "g-meta" }, h("span", { class: "g-ha" }, "H/A"), h("span", { class: "g-tot" }, "Goals"), h("span", { class: "g-o25" }, "O2.5"), h("span", { class: "g-btts" }, "BTTS"), h("span", { class: "g-line" }, "Line (O/U odds)")), h("span", { class: "g-watch" }, ""));
function lastTable(tid) {
  const rows = (S.tm.teams[tid] || {}).last10 || [];
  if (!rows.length) return h("p", { class: "muted" }, "No recent matches in the competitions we follow.");
  const me = tName(tid);
  return h("div", {}, h("ul", { class: "games" }, gameHead(), ...rows.map((r) => gameRow(r, me, r.opp))),
    h("p", { class: "muted", style: { fontSize: "12px" } }, "Goals, O2.5 and BTTS count 90 minutes plus stoppage time only. The number after an opponent is their league position before that match. Lines are closing odds where we have them."));
}
const ALLC = { "eng.fa": "FA Cup", "eng.league_cup": "EFL Cup", "esp.copa_del_rey": "Copa", "ger.dfb_pokal": "Pokal", "ita.coppa_italia": "Coppa", "fra.coupe_de_france": "CdF", "ned.cup": "KNVB", "por.taca.portugal": "Taça", "uefa.champions_qual": "UCL Q", "uefa.europa_qual": "UEL Q", "uefa.europa.conf_qual": "UECL Q", "usa.open": "USOC", "concacaf.leagues.cup": "Leagues Cup", "caf.nations_qual": "AFCON Q", "fifa.worldq.caf": "WCQ" };
const compShort = (c) => (S.fx.comps.find((x) => x.id === c) || {}).short || ALLC[c] || c;
const yn = (v) => (v == null ? "–" : v ? h("span", { class: "yes", "aria-label": "yes" }, "✓") : h("span", { class: "no", "aria-label": "no" }, "✗"));
function h2hTable(rows, homeId) {
  if (!rows.length) return h("p", { class: "muted" }, "These teams haven't met in the competitions and seasons we cover.");
  const me = tName(homeId);
  return h("div", {}, h("p", { class: "muted", style: { fontSize: "12.5px", margin: "4px 0" } }, `Scores from ${me}'s side.`), h("ul", { class: "games" }, gameHead(), ...rows.map((r) => gameRow(r, me, r.opp, false))));
}

// ------------------------------------------------------------------ matches view
let ticker = null;
function renderMatches() {
  const v = $("#matches");
  v.replaceChildren();
  const ms = S.fx.matches.filter(visible);
  const next = ms.filter((m) => m.state === "pre" && m.t > now()).sort((a, b) => a.t - b.t)[0];
  v.append(h("div", { class: "page-head" }, h("h1", {}, "Over/under goals, next 7 days"), h("p", {}, `${ms.length} matches across ${new Set(ms.map((m) => m.comp)).size} competitions`)));
  if (next) {
    const cd = h("b", {}, countdown(next.t));
    v.append(h("div", { class: "next" }, "Next kick-off in ", cd, h("span", {}, `${tName(next.home.id)} v ${tName(next.away.id)}, ${comp(next.comp).name}, ${fTime.format(dt(next.t))}`)));
    clearInterval(ticker);
    ticker = setInterval(() => { cd.textContent = countdown(next.t); }, 20000);
  }
  const home = h("div", { class: "home" });
  home.append(h("div", { class: "rail" }, renderBets(), renderResults()));
  const list = h("div", { class: "list" }, filtersEl(ms), h("div", { id: "list" }));
  home.append(list);
  v.append(home);
  renderList();
}

// ------------------------------------------------------------------ track record
async function renderRecord() {
  const v = $("#record");
  if (!S.record) {
    v.replaceChildren(h("p", { class: "loading" }, "Loading the track record…"));
    try { [S.record, S.calib, S.backtest] = await Promise.all([load("record"), load("calibration").catch(() => null), load("backtest").catch(() => null)]); }
    catch (e) { v.replaceChildren(h("p", { class: "empty" }, `The track record couldn't load (${e.message}). Refresh to try again.`)); return; }
  }
  const R = S.record;
  v.replaceChildren();
  v.append(h("div", { class: "page-head" }, h("h1", {}, "Track record"), h("p", {}, "Every pick is saved before kick-off, locked when the match starts and graded on the 90-minute score (extra time and penalties don't count).")));
  const rate = (b) => (b && b.n ? pct(b.hit / b.n) : "–");
  const u = (b) => (b && b.oddsN ? `${b.units >= 0 ? "+" : "−"}${Math.abs(b.units).toFixed(1)} units on ${b.oddsN} with odds` : "no odds recorded yet");
  v.append(h("div", { class: "board" },
    stat("Main pick (O/U 2.5)", rate(R.main), `${R.main.hit} of ${R.main.n} · ${u(R.main)}`),
    stat("Best bets (70%+)", rate(R.best), `${R.best.hit} of ${R.best.n} · ${u(R.best)}`),
    stat("Unders best bets", rate(R.bestUnders), `${R.bestUnders.hit} of ${R.bestUnders.n} · ${u(R.bestUnders)}`),
    stat("Waiting for results", String(R.pending), `${R.graded} graded so far · model v${R.version}`)));
  if (!R.graded) v.append(h("div", { class: "card" }, h("h2", {}, "No graded picks yet"), h("p", {}, `${R.pending} picks are saved and waiting for full time. Results are added automatically after each match; this page fills in as they come.`)));

  const lineT = table(["Line", "Picks", "Hit rate"], LINES.map((L) => { const b = R.lines[L] || { n: 0, hit: 0 }; return [`Over/Under ${L}`, b.n, rateCell(b)]; }));
  const bands = ["80%+", "70–80%", "60–70%", "50–60%"].map((k) => { const b = R.byBand[k] || { n: 0, hit: 0, sp: 0 }; return [k, b.n, b.n ? pct(b.sp / b.n) : "–", rateCell(b)]; });
  v.append(h("div", { class: "two" },
    h("div", { class: "card" }, h("h2", {}, "By line"), h("p", { class: "muted" }, "The side we favoured on each line, for every graded match."), lineT),
    h("div", { class: "card" }, h("h2", {}, "By confidence"), h("p", { class: "muted" }, "Lines 1.5, 2.5 and 3.5. A well-calibrated model hits about as often as it says."), table(["Confidence", "Picks", "Average said", "Actual"], bands))));
  const compsRows = Object.entries(R.byComp).sort((a, b) => b[1].n - a[1].n).map(([c, b]) => { const bb = R.bestByComp[c] || { n: 0, hit: 0, units: 0, oddsN: 0 }; return [compName(c), b.n, rateCell(b), bb.n, rateCell(bb), bb.oddsN ? `${bb.units >= 0 ? "+" : "−"}${Math.abs(bb.units).toFixed(1)}` : "–"]; });
  v.append(h("div", { class: "two" },
    h("div", { class: "card" }, h("h2", {}, "By competition"), compsRows.length ? table(["Competition", "Main picks", "Hit rate", "Best bets", "Hit rate", "Units"], compsRows) : h("p", { class: "muted" }, "Fills in after the first results."),
      h("p", { class: "muted" }, "Units: profit or loss at the odds we recorded, staking 1 unit per pick, only where a bookmaker price existed for that line.")),
    h("div", { class: "card calib" }, h("h2", {}, "Calibration"), calibChart(R.calib, S.backtest?.bins))));
  if (R.recent.length) {
    const rows = R.recent.slice(0, 60).map((r) => [fShort.format(dt(r.t)), compShort(r.c),
      h("span", {}, `${r.hn} ${r.sc[0]}–${r.sc[1]} ${r.an}`, r.ft ? h("span", { class: "muted" }, ` (${r.ft[0]}–${r.ft[1]} after extra time)`) : null),
      r.top ? h("span", { class: "muted" }, `${r.top[0]}–${r.top[1]}`, r.xg ? ` (xG ${r.xg[0].toFixed(1)}–${r.xg[1].toFixed(1)})` : "") : "–",
      h("span", {}, `${sideName(r.main.sd)} 2.5 ${pct(r.main.p)} `, yn(r.main.hit)),
      r.best.length ? h("span", {}, ...r.best.map((b) => h("span", { style: { marginRight: "8px" } }, `${sideName(b.sd)} ${b.l} ${pct(b.p)} `, yn(b.hit)))) : "–"]);
    v.append(h("div", { class: "card" }, h("h2", {}, "Latest graded picks"), table(["Date", "Comp", "Score (90 min)", "We expected", "Main pick", "Best bets"], rows)));
  }
}
const compName = (c) => (S.fx.comps.find((x) => x.id === c) || {}).name || c;
function rateCell(b) {
  if (!b || !b.n) return "–";
  const r = b.hit / b.n;
  return h("span", {}, pct(r), h("span", { class: "rate-bar", "aria-hidden": "true" }, h("i", { style: { width: `${r * 100}%` } })));
}
function stat(k, val, s) { return h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" }, val), h("div", { class: "s" }, s)); }
function table(head, rows) {
  return h("div", { class: "tbl-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ...head.map((x, i) => h("th", { class: i ? "r" : "" }, x)))),
    h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c, i) => h("td", { class: i ? "r" : "" }, c)))))));
}
function calibChart(live, bt) {
  const W = 420, H = 300, P = { l: 44, r: 12, t: 12, b: 38 };
  const x = (v) => P.l + v * (W - P.l - P.r), y = (v) => H - P.b - v * (H - P.t - P.b);
  const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Predicted probability against how often it happened" });
  for (let i = 0; i <= 10; i += 2) {
    s.append(svgEl("line", { x1: x(i / 10), x2: x(i / 10), y1: y(0), y2: y(1), stroke: "#E6EAE7" }));
    s.append(svgEl("line", { x1: x(0), x2: x(1), y1: y(i / 10), y2: y(i / 10), stroke: "#E6EAE7" }));
    const tx = svgEl("text", { x: x(i / 10), y: H - P.b + 16, "text-anchor": "middle", "font-size": 11, fill: "#5B6970" }); tx.textContent = `${i * 10}%`; s.append(tx);
    const ty = svgEl("text", { x: P.l - 6, y: y(i / 10) + 4, "text-anchor": "end", "font-size": 11, fill: "#5B6970" }); ty.textContent = `${i * 10}%`; s.append(ty);
  }
  s.append(svgEl("line", { x1: x(0), y1: y(0), x2: x(1), y2: y(1), stroke: "#10202A", "stroke-dasharray": "5 4", "stroke-width": 1.5 }));
  const lx = svgEl("text", { x: (P.l + W - P.r) / 2, y: H - 4, "text-anchor": "middle", "font-size": 12, fill: "#33444C" }); lx.textContent = "We said"; s.append(lx);
  const ly = svgEl("text", { x: 12, y: (P.t + H - P.b) / 2, "text-anchor": "middle", "font-size": 12, fill: "#33444C", transform: `rotate(-90 12 ${(P.t + H - P.b) / 2})` }); ly.textContent = "It happened"; s.append(ly);
  const tip = h("div", { class: "tip", "aria-live": "polite" }, "Hover or tap a dot.");
  const dots = (pts, color, label, hollow) => {
    if (!pts) return;
    const path = pts.map((b, i) => `${i ? "L" : "M"}${x(b.avgP).toFixed(1)},${y(b.rate).toFixed(1)}`).join("");
    s.append(svgEl("path", { d: path, fill: "none", stroke: color, "stroke-width": 2, opacity: hollow ? 0.5 : 1 }));
    for (const b of pts) {
      const c = svgEl("circle", { cx: x(b.avgP), cy: y(b.rate), r: Math.max(4, Math.min(9, 3 + Math.sqrt(b.n) / 3)), fill: hollow ? "#fff" : color, stroke: hollow ? color : "#fff", "stroke-width": 2, tabindex: 0 });
      const msg = `${label}: said ${pct(b.avgP)}, happened ${pct(b.rate)} (${b.n} predictions)`;
      const t = svgEl("title"); t.textContent = msg; c.append(t);
      c.addEventListener("mouseenter", () => (tip.textContent = msg)); c.addEventListener("focus", () => (tip.textContent = msg)); c.addEventListener("click", () => (tip.textContent = msg));
      s.append(c);
    }
  };
  dots(bt, "#8D999E", "Back-test (O/U 2.5, past seasons)", true);
  dots(live, "#2559A6", "Live picks (every line)", false);
  const legend = h("div", { class: "facts", style: { marginTop: "6px" } },
    live && live.length ? h("span", {}, h("span", { class: "tag under" }, "●"), " Live picks, every line") : h("span", { class: "muted" }, "Live picks appear after the first results."),
    bt ? h("span", {}, h("span", { class: "tag", style: { border: "1px solid #8D999E" } }, "○"), " Back-test on past seasons (O/U 2.5)") : null);
  return h("div", {}, h("p", { class: "muted" }, "Dots on the dashed line mean our percentages are honest: things we call 70% happen about 70% of the time."), s, legend, tip);
}

// ------------------------------------------------------------------ secret sauce
async function renderSauce() {
  const v = $("#sauce");
  if (!S.sauce) {
    v.replaceChildren(h("p", { class: "loading" }, "Loading the Secret Sauce…"));
    try { S.sauce = await load("sauce"); }
    catch (e) { v.replaceChildren(h("p", { class: "empty" }, `The Secret Sauce record couldn't load (${e.message}). It appears after the next data update.`)); return; }
  }
  const X = S.sauce;
  const rate = (b) => (b && b.n ? pct(b.hit / b.n) : "–");
  const be = (b) => (b && b.hit ? (b.n / b.hit).toFixed(2) : "–");
  const upcoming = S.fx.matches.filter(visible).filter((m) => m.state === "pre" && sauce(m).length).length;
  v.replaceChildren();
  v.append(h("div", { class: "page-head" }, h("h1", {}, "The Secret Sauce"),
    h("p", {}, "Every 70%+ pick on Over/Under 0.5, 1.5 and 4.5, kept separate from the main track record.")));
  v.append(h("div", { class: "board sauce-board" },
    stat("Sauce picks", rate(X.all), `${X.all.hit} of ${X.all.n} won`),
    stat("Since the rule started", rate(X.live), X.live.n ? `${X.live.hit} of ${X.live.n} since 12 Dec` : "First results after the next matches"),
    stat("Whole match landed", rate(X.combo), `All of a match's sauce picks won in ${X.combo.hit} of ${X.combo.n} matches`),
    stat("Odds needed to break even", be(X.all), "Average odds you'd need just to not lose money"),
    stat("For comparison", rate(X.compare.best), `Best bets (70%+), ${X.compare.best.n} picks. Main pick: ${rate(X.compare.main)}`)));
  v.append(h("div", { class: "card sauce-note" },
    h("p", {}, h("b", {}, "Read this first. "), "These lines win often because they're the safe end of the market, and bookmakers price them that way. Over 0.5 at 95% needs odds of at least 1.05 just to break even, and bookmakers usually price it close to that. The \"Odds needed to break even\" numbers below are the ones to compare with real prices."),
    h("p", {}, `Picks before 12 December were worked out from probabilities saved before kick-off, but the rule was chosen after seeing those results, so treat them as a hint. The "since the rule started" numbers are the real test. ${upcoming} upcoming matches have sauce picks right now; open any match to see them.`)));
  const lineRows = Object.entries(X.byLine).sort((a, b) => b[1].n - a[1].n).map(([k, b]) => [k, b.n, rateCell(b), b.n ? pct(b.sp / b.n) : "–", be(b), b.oddsN ? `${b.units >= 0 ? "+" : "−"}${Math.abs(b.units).toFixed(1)}` : "–"]);
  const bandRows = ["90%+", "80–90%", "70–80%"].map((k) => { const b = X.byBand[k] || { n: 0, hit: 0, sp: 0 }; return [k, b.n, b.n ? pct(b.sp / b.n) : "–", rateCell(b), be(b)]; });
  v.append(h("div", { class: "two" },
    h("div", { class: "card" }, h("h2", {}, "By line"), table(["Pick", "Picks", "Hit rate", "We said", "Break-even odds", "Units"], lineRows),
      h("p", { class: "muted" }, "Units only count picks where a bookmaker priced that exact line; most of these lines don't have prices in our feeds yet.")),
    h("div", { class: "card" }, h("h2", {}, "By confidence"), table(["Confidence", "Picks", "We said", "Actual", "Break-even odds"], bandRows))));
  const compRows = Object.entries(X.byComp).sort((a, b) => b[1].n - a[1].n).map(([c, b]) => [compName(c), b.n, rateCell(b), be(b)]);
  if (compRows.length) v.append(h("div", { class: "card" }, h("h2", {}, "By competition"), table(["Competition", "Picks", "Hit rate", "Break-even odds"], compRows)));
  if (X.recent.length) {
    const rows = X.recent.slice(0, 60).map((r) => [fShort.format(dt(r.t)), compShort(r.c), `${r.hn} ${r.sc[0]}–${r.sc[1]} ${r.an}`,
      h("span", {}, ...r.picks.map((x) => h("span", { style: { marginRight: "10px" } }, `${x.sd === "over" ? "O" : "U"}${x.l} ${pct(x.p)} `, yn(x.hit)))),
      yn(r.all)]);
    v.append(h("div", { class: "card" }, h("h2", {}, "Latest sauce results"), table(["Date", "Comp", "Score (90 min)", "Sauce picks", "All won"], rows)));
  }
}

// ------------------------------------------------------------------ price tracker (paper test)
const BOOKS = { betway: "Betway (UK)", onexbet: "1xBet", marathonbet: "Marathon Bet", williamhill: "William Hill", sport888: "888sport", betvictor: "BetVictor", unibet_uk: "Unibet (UK)", paddypower: "Paddy Power" };
const bookName = (k) => BOOKS[k] || k;
const signed = (x, d = 1) => (x == null ? "–" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const signedU = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;
async function renderPrices() {
  const v = $("#prices");
  if (!S.tracker) {
    v.replaceChildren(h("p", { class: "loading" }, "Loading the price tracker…"));
    try { S.tracker = await load("tracker"); }
    catch (e) { v.replaceChildren(h("p", { class: "empty" }, `The price tracker couldn't load (${e.message}). It appears after the next data update.`)); return; }
  }
  const T = S.tracker, X = T.summary, st = T.status, C = T.config;
  const range = (b) => (b.ci == null ? "" : `± ${(b.ci * 100).toFixed(1)} `);
  v.replaceChildren();
  v.append(h("div", { class: "page-head" }, h("h1", {}, "Price tracker"),
    h("p", {}, "A paper test: does the best bookmaker price beat the fair price just before kick-off?")));
  if (st.state !== "ok") v.append(h("div", { class: "card", role: "status" }, h("h2", {}, st.state === "no key" ? "Not collecting yet" : "Last check had a problem"), h("p", {}, st.message || "Unknown problem.")));
  const verdict = {
    collecting: ["Too early", `${X.clv.n} of ${X.needed} picks with a closing price so far`],
    promising: ["Promising", "Picks beat the fair closing price by more than luck explains"],
    "no edge": ["No edge", "Picks did worse than the fair closing price"],
    unclear: ["Unclear", "Could still be luck either way"],
  }[X.verdict] || ["–", ""];
  v.append(h("div", { class: "board" },
    stat("Verdict", verdict[0], verdict[1]),
    stat("Against the fair closing price", X.clv.n ? signed(X.clv.mean) : "–", X.clv.n ? `${range(X.clv)}over ${X.clv.n} picks. Above 0 is good` : "Needs a second reading before kick-off"),
    stat("Paper profit", X.graded ? `${signedU(X.units)} units` : "–", X.graded ? `${signed(X.roi.mean)} ${range(X.roi)}per pick, ${X.won} of ${X.graded} won` : "No graded picks yet"),
    stat("Paper picks", X.picks, `${X.pending} waiting for a result, from ${X.matches} matches checked`)));
  v.append(h("div", { class: "card" }, h("h2", {}, "The rule"),
    h("p", {}, `In the last ${C.window_minutes} minutes before kick-off we work out the fair Over/Under 2.5 price from Betfair Exchange (or Pinnacle if the exchange is thin). If the best bookmaker price is at least ${(C.min_value * 100).toFixed(0)}% better than fair, it's saved as a 1-unit paper pick and never changed. Gaps above ${(C.max_value * 100).toFixed(0)}% are ignored as likely bad data.`),
    h("p", {}, "In past data this looked good, but mostly in one season, so it isn't proven. No real money should follow it unless this page shows an edge."),
    h("p", { class: "muted" }, `Bookmakers checked: ${C.bookmakers.map(bookName).join(", ")}. Last check ${new Date(st.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}${st.remaining != null ? `, ${st.remaining} free price checks left this month` : ""}.`)));
  const soon = Object.entries(T.matches).filter(([, m]) => m.t > now()).sort((a, b) => a[1].t - b[1].t);
  v.append(h("div", { class: "card" }, h("h2", {}, "Starting soon"),
    soon.length ? table(["Match", "Kick-off", "Fair over", "Take over at", "Fair under", "Take under at", "Best over", "Best under"], soon.map(([, m]) => {
      const r = m.last, f = r.fair, need = (p) => (f == null ? "–" : (Math.ceil(((1 + C.min_value) / p) * 100) / 100).toFixed(2));
      const best = (x) => (x ? `${x[0].toFixed(2)} ${bookName(x[1])}` : "–");
      return [`${m.hn} v ${m.an}`, fTime.format(dt(m.t)), f == null ? "–" : (1 / f).toFixed(2), need(f), f == null ? "–" : (1 / (1 - f)).toFixed(2), need(1 - f), best(r.over), best(r.under)];
    })) : h("p", { class: "muted" }, `Matches appear here about an hour before kick-off.`),
    h("p", { class: "muted" }, "Your bookmaker isn't listed? Compare its Over/Under 2.5 odds with the \"Take\" columns. Lower than that isn't good value. Prices move, so look at the time of the last check above.")));
  const picks = Object.values(T.picks).filter((p) => p.rule === X.rule).sort((a, b) => b.t - a.t);
  if (picks.length) v.append(h("div", { class: "card" }, h("h2", {}, "Paper picks"),
    table(["Match", "Date", "Pick", "Odds", "Bookmaker", "Value when picked", "Value at close", "Score", "Units"], picks.slice(0, 80).map((p) => [
      `${p.hn} v ${p.an}`, fShort.format(dt(p.t)), `${sideName(p.side)} 2.5`, odds(p.odds), bookName(p.book), signed(p.value), signed(p.cv),
      p.sc ? `${p.sc[0]}–${p.sc[1]}` : p.st === "void" ? "Void" : "–", p.st === "won" || p.st === "lost" ? signedU(p.units) : "–"]))));
  const books = Object.entries(X.byBook).sort((a, b) => b[1].n - a[1].n);
  if (books.length) v.append(h("div", { class: "card" }, h("h2", {}, "By bookmaker"),
    table(["Bookmaker", "Picks", "Won", "Units", "Value at close"], books.map(([k, b]) => [bookName(k), b.n, b.won, signedU(b.units), b.cvn ? signed(b.cvs / b.cvn) : "–"]))));
}

// ------------------------------------------------------------------ how it works
async function renderHow() {
  const v = $("#how");
  if (!S.calib) { try { [S.calib, S.backtest] = await Promise.all([load("calibration"), load("backtest").catch(() => null)]); } catch { /* optional */ } }
  const C = S.calib, B = S.backtest;
  const ver = C ? C.version : "1.0";
  const p = (...k) => h("p", {}, ...k);
  v.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "How it works"), h("p", {}, "Model ", h("span", { class: "ver" }, `v${ver}`))));
  const pr = h("div", { class: "prose" },
    p("GoalLine estimates how many goals each match will have and turns that into a probability for every over/under line from 0.5 to 4.5. It never looks at names or reputations, only at results."),
    h("h2", {}, "1. How good is each team at scoring and stopping goals?"),
    p("Every team gets an attack rating and a defence rating, worked out from roughly the last two seasons of results in every competition we follow, including domestic cups and European, CONCACAF and CAF matches. Those cross-border games are what let us compare, say, a PSL side with an Egyptian one, or the Eredivisie with the Premier League."),
    h("ul", {},
      h("li", {}, "Recent matches count more: a match from six months ago counts half as much as one from last week."),
      h("li", {}, "Home and away form get their own, smaller adjustment on top of the overall rating."),
      h("li", {}, "Small samples are pulled toward the league average, so three lucky games can't make a team look elite. Newly promoted sides start a little below average."),
      h("li", {}, "Where football-data.co.uk publishes expected goals (xG), we blend it with the real score, because xG is a steadier signal of how a team really played.")),
    h("h2", {}, "2. From ratings to expected goals"),
    p("Expected goals for each side = the overall scoring rate, adjusted for the competition (cup and continental games score differently from league games), home advantage (fitted separately for every competition, and switched off at neutral venues), the attack of one side against the defence of the other, and rest: teams with two or three days since their last match, or four games in a fortnight, are nudged down a little."),
    h("h2", {}, "3. From expected goals to probabilities"),
    p("A Poisson scoreline model with the Dixon–Coles correction (which fixes the well-known shortage of 0–0 and 1–1 results in a plain Poisson model) gives a probability for every scoreline. Adding those up gives over/under for every line, both teams to score, and the result. When a team has little recent data, or it's early in a season, we widen the range of likely scoring rates so the probabilities stay modest."),
    h("h2", {}, "4. The betting market"),
    p(`When there are over/under odds (DraftKings via ESPN, or the market average from football-data.co.uk for the big European leagues), we remove the bookmaker's margin, work out how many goals the market expects, and blend it in. The market currently gets ${C ? Math.round(C.params.wMkt * 100) : 60}% of the weight. Markets are sharp, so this keeps us honest; where we still disagree, that's the edge we show.`),
    h("h2", {}, "5. Picks, best bets and value"),
    h("ul", {},
      h("li", {}, "The main pick is the over/under 2.5 call, whichever side is more likely."),
      h("li", {}, "Best bets are every selection at 70% or more. For each match we list only the boldest line that still clears 70% on each side (for example Under 2.5 rather than Under 3.5 when both qualify). Over 0.5 and Under 4.5 are left out because they're almost always above 70% and priced too short to matter."),
      h("li", {}, "Edge is our probability minus the bookmaker's (after removing their margin). A 75% pick at odds of 1.25 needs to win 80% of the time to make money, so a likely pick isn't automatically a good bet. Fair odds are the price at which a pick would break even.")),
    h("h2", {}, "6. Keeping score and learning"),
    p("Every prediction is saved with all its inputs before kick-off and locked when the match starts. After full time it's graded on the 90-minute score; extra time and penalties don't count, and matches that went to extra time without a clear 90-minute score are voided. Profit and loss uses the odds we recorded, 1 unit per pick."),
    p(`Once a line has at least 150 graded picks, each run re-fits that line's calibration (so "70%" keeps meaning 70%) and the market weight, starting from a back-test on past seasons and never moving far on a small sample. Every change bumps the version number and is logged below.`),
  );
  if (B) {
    const m = B.metrics;
    pr.append(h("h2", {}, "Back-test"),
      p(`Walk-forward test on ${B.n.toLocaleString()} league matches (${B.seasons}) from the seven European leagues football-data.co.uk covers: for each week we refit using only earlier results, then predicted that week. Lower log-loss is better (0.693 is a coin flip).`),
      table(["Over/under 2.5", "Log-loss"], [["Model alone", m.logLoss25.model.toFixed(4)], ["Market alone (closing odds)", m.logLoss25.market.toFixed(4)], ["Blend + calibration (what we publish)", m.logLoss25.blend.toFixed(4)]]),
      p(`On the 2.5 line, backing our side at closing odds every time would have hit ${pct(m.main25.hit / Math.max(1, m.main25.n))} for ${m.main25.units >= 0 ? "+" : "−"}${Math.abs(m.main25.units)} units over ${m.main25.n} bets; picks at 70%+ hit ${pct(m.conf70.hit / Math.max(1, m.conf70.n))} (${m.conf70.n} bets, ${m.conf70.units >= 0 ? "+" : "−"}${Math.abs(m.conf70.units)} units). Closing odds are the hardest to beat, so treat this as a fair test of honesty, not a promise of profit.`));
  }
  if (C) {
    pr.append(h("h2", {}, "Version history"), h("ul", {}, ...C.changelog.slice().reverse().map((c) => h("li", {}, h("b", {}, `v${c.v}`), ` (${c.at}) ${c.note}`))));
    if (C.fit) pr.append(p(h("span", { class: "muted" }, `Latest fit: ${C.fit.matches.toLocaleString()} matches, ${C.fit.teams} rated teams, Dixon–Coles ρ ${C.fit.rho}. Updated ${new Date(C.updated).toLocaleString()}.`)));
  }
  pr.append(h("h2", {}, "Coverage"),
    p("Premier League, La Liga, Bundesliga, Serie A, Ligue 1, Eredivisie, Primeira Liga, Champions League, Europa League, Conference League, MLS, Liga MX, CONCACAF Champions Cup, the Betway Premiership, CAF Champions League, CAF Confederation Cup and AFCON when it's on. The Nedbank Cup isn't included: none of our free data sources carry it."),
    p("Data refreshes about every 3 hours, and hourly on busy match days. GitHub sometimes runs these jobs late, so a pick can be a little older than its kick-off."),
    h("h2", {}, "Play it safe"),
    p("This is a statistics project, not financial advice. 18+ only. If gambling is costing you more than you planned, the National Responsible Gambling Programme helps for free: 0800 006 008, or SMS/WhatsApp “help” to 076 675 0710."));
  v.append(pr);
}

// ------------------------------------------------------------------ routing
function route() {
  const hash = location.hash.replace(/^#/, "");
  const [view, arg] = hash.split("/");
  const name = ["record", "how", "sauce", "prices"].includes(view) ? view : "matches";
  for (const s of document.querySelectorAll(".view")) s.hidden = s.id !== name;
  for (const a of document.querySelectorAll("nav a")) a.toggleAttribute("aria-current", a.dataset.nav === name) && a.setAttribute("aria-current", "page");
  if (name === "matches") {
    if (view === "m" && arg) S.open = arg;
    renderMatches();
    if (view === "m" && arg) requestAnimationFrame(() => $(`#m-${arg}`)?.scrollIntoView({ block: "start" }));
  } else if (name === "record") renderRecord();
  else if (name === "sauce") renderSauce();
  else if (name === "prices") renderPrices();
  else renderHow();
  if (view !== "m") window.scrollTo(0, 0);
}
function render() { renderMatches(); }

async function init() {
  try {
    [S.fx, S.tm] = await Promise.all([load("fixtures"), load("teams")]);
  } catch (e) {
    $("#matches").replaceChildren(h("p", { class: "empty" }, `This week's matches couldn't load (${e.message}). Refresh the page to try again.`));
    return;
  }
  const g = new Date(S.fx.generated);
  $("#updated").textContent = `Data updated ${g.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`;
  window.addEventListener("hashchange", route);
  route();
}
init();
