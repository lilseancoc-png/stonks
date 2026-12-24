// "Since you last looked" on the Owner's Home (2026-12-22): trades opened and
// closed, grade moves, news against open trades and control changes since the
// Owner's last visit on this device. The MCP answers the same question with
// whats_changed_for_me, which reads six files; Home must not, so each full
// build leaves a short list in the Owner brief it already reads (`desk.recent`)
// and the page only picks what is newer than the last look. Owner-only, no AI,
// no extra request. HOME_SINCE_LOOK=0 (Owner Settings) leaves the list out and
// the card goes away.
export const sinceLookEnabled = (env = process.env) => !/^(0|off|false|no)$/i.test(String(env.HOME_SINCE_LOOK ?? "").trim());

const list = (v) => (Array.isArray(v) ? v : []);
const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);

// picks / engines: the two trade records; grades: grades-history.json;
// news: news-positions.json. Newest first, at most `max` rows.
export function deskRecent({ picks, engines, grades, news } = {}, { nowMs = Date.now(), days = 14, max = 150, minMove = 2 } = {}) {
  const from = nowMs - days * 86400000;
  const rows = [];
  const push = (at, row) => { const t = Date.parse(at || ""); if (Number.isFinite(t) && t >= from && t <= nowMs + 300000) rows.push({ t: new Date(t).toISOString(), ...row }); };
  const held = new Set();
  for (const [rec, own] of [[picks, "Top Picks"], [engines, null]]) {
    const trade = (x) => ({ s: x.symbol, by: own || x.engine || "engine", side: x.contract?.structure === "shares" ? "shares" : x.side === "put" ? "put" : "call" });
    for (const x of list(rec?.open)) if (x?.symbol) { held.add(x.symbol); push(x.entryDate, { k: "opened", ...trade(x) }); }
    for (const x of list(rec?.closed)) if (x?.symbol) {
      push(x.entryDate, { k: "opened", ...trade(x) });
      push(x.exitDate, { k: "closed", ...trade(x), pct: r1(x.optionPnlPct) });
    }
  }
  for (const c of list(grades?.changes)) {
    if (!c?.symbol || !fin(c.deltaScore) || !(held.has(c.symbol) || Math.abs(c.deltaScore) >= minMove)) continue;
    push(c.date, { k: "grade", s: c.symbol, from: r1(c.prevTotal), to: r1(c.total), ...(held.has(c.symbol) ? { held: true } : {}) });
  }
  for (const n of list(news?.rows)) {
    const s = n?.symbol || n?.sym;
    if (s) push(n.flaggedAt, { k: "news", s, by: n.src === "top-picks" ? "Top Picks" : n.engine || "engine", step: n.level || null });
  }
  rows.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));
  return { from: new Date(from).toISOString(), rows: rows.slice(0, max) };
}

// Runs in the browser (pasted into app.js with toString: ES5, no outside names).
export function sinceLookFactory() {
  // LATE_MS: how long after it happened a row may reach the list (a long weekend).
  var GAP_MS = 30 * 60000, DAY_MS = 86400000, LATE_MS = 4 * DAY_MS;
  // saved: { base, last, seen, cur } from the last visit, or null. A visit
  // within 30 minutes of the last one is the same look, so a reload does not
  // empty the card. first: nothing saved yet, so the card covers 24 hours.
  // cur: ids of the rows on the list at the end of this look; seen: the ones
  // from the look before. The list is written by full builds, so a trade can
  // reach it hours after it happened: new means not listed last time, not
  // newer than the last visit.
  function visit(saved, now) {
    var ok = saved && isFinite(saved.base) && isFinite(saved.last) && saved.last <= now + 60000 && saved.base <= saved.last;
    if (!ok) return { base: now - DAY_MS, last: now, first: true };
    if (now - saved.last > GAP_MS) return { base: saved.last, last: now, first: false, seen: saved.cur || null };
    return { base: saved.base, last: now, first: !!saved.first, seen: saved.seen || null };
  }
  function id(r) { return [r.k, r.s, r.by || '', r.t].join('|'); }
  function ids(recent) { return ((recent && recent.rows) || []).filter(Boolean).map(id); }
  // recent: brief.desk.recent; log: the Owner controls log; seen: see visit.
  function pick(recent, log, base, seen) {
    var out = { closed: [], opened: [], grade: [], news: [], control: [], total: 0 }, bySym = {}, had = null;
    if (Array.isArray(seen)) { had = {}; seen.forEach(function (k) { had[k] = 1; }); }
    ((recent && recent.rows) || []).forEach(function (r) {
      if (!r || !out[r.k] || !(Date.parse(r.t) > (had ? base - LATE_MS : base)) || (had && had[id(r)])) return;
      // Rows are newest first. A name graded twice since then is one line that
      // shows its whole move.
      if (r.k === 'grade' && bySym[r.s]) { bySym[r.s].from = r.from; return; }
      var row = {};
      for (var key in r) row[key] = r[key];
      if (r.k === 'grade') bySym[r.s] = row;
      out[r.k].push(row);
    });
    (log || []).forEach(function (l) { if (l && !l.undone && Date.parse(l.at) > base) out.control.push(l); });
    var size = function (r) { return (r.held ? 100 : 0) + Math.abs((r.to || 0) - (r.from || 0)); };
    out.grade.sort(function (x, y) { return size(y) - size(x); });
    out.total = out.closed.length + out.opened.length + out.grade.length + out.news.length + out.control.length;
    return out;
  }
  return { visit: visit, pick: pick, ids: ids, GAP_MS: GAP_MS };
}
