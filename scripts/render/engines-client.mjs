// The Owner "Strategy engines" page (page id `engines`). Since 2026-11-16
// (audit fix 9) the engines have a page of their own, so Top picks and the
// Top Picks track record show Top Picks only (Open picks lists every open
// Webull paper trade again since 2026-11-19, engOpenPicksHtml); the engines sat
// in a switcher on the Top Picks page for their first day. One view per
// rules-only paper engine plus "All engines". It renders the Owner-only
// engines.json written by every Top Picks decision run
// (lib/engines/index.mjs): each engine's own candidates, open and closed
// trades, scorecard, setups, learning log, shadow trades and history test,
// and the engine trades in the shared Webull paper account
// (/api/auth/webull-mirror?scope=engines). Old ?tab=picks&engine= links land
// here (selectTab in app-js.mjs).
//
// Pasted into the app.js IIFE after renderSelfLoopJs(), so it reuses the
// slp* / evb* formatters, rglEt, escapeHtml, $, dataUrl, quantFetchJson,
// VIEWS, lineSvgHtml and tlTradeId from that scope. ES5 only.
import { ENGINES, ENGINE_IDS, FLAGSHIP } from '../../lib/engines/config.mjs';
import { SITE_GAPS } from '../../lib/site-gaps.mjs';

export const ENGINE_TABS = Object.freeze([
  { id: FLAGSHIP.id, name: FLAGSHIP.name, tag: FLAGSHIP.tag },
  { id: 'all', name: 'All engines', tag: '' },
  ...ENGINE_IDS.map((id) => ({ id, name: ENGINES[id].name, tag: ENGINES[id].tag })),
  // The Allocator (2026-11-17) has no trades of its own: its tab shows which
  // signal-engine setups it lets trade in today's market and at what size.
  { id: 'allocator', name: 'Allocator', tag: '' },
  // The scorecard pack (2026-11-21): every engine scored on its own, the
  // loser brake's table, and the variant shadows.
  { id: 'scorecard', name: 'Scorecard', tag: '' },
  { id: 'experiments', name: 'Experiments', tag: '' },
  // Views of their own (2026-11-29): the dated rule packs and the change log
  // (moved off All engines), and the Owner controls (once below every view).
  { id: 'changes', name: 'Changes', tag: '' },
  { id: 'controls', name: 'Controls', tag: '' },
]);

// The engine bar's groups (2026-11-29): All engines, then the signal engines,
// the core engines and the tools.
function engTabGroup(id) {
  if (id === 'all') return '';
  if (ENGINES[id]) return ENGINES[id].core ? 'Core' : 'Signal';
  return 'Tools';
}

// The page's own tabs: "All engines" first, then one per engine. Top Picks
// stays in ENGINE_TABS for its name on shared-contract labels only.
export const ENGINE_PAGE_TABS = Object.freeze(ENGINE_TABS.filter((t) => t.id !== FLAGSHIP.id));

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The page: its tab bar and the pane the browser fills.
export function enginesSection() {
  let lastGroup = '';
  const tabs = ENGINE_PAGE_TABS.map((t, i) => {
    const g = engTabGroup(t.id), label = g && g !== lastGroup ? `<span class="eng-tab-group" aria-hidden="true">${esc(g)}</span>` : '';
    lastGroup = g || lastGroup;
    return label + `<button type="button" class="ui-tab eng-tab${i === 0 ? ' is-on' : ''}" role="tab" aria-selected="${i === 0 ? 'true' : 'false'}" data-eng="${esc(t.id)}">${esc(t.name)}<span class="ui-tab-count eng-count" data-eng-count="${esc(t.id)}" hidden></span></button>`;
  }).join('');
  return `<div class="eng-switch" id="eng-switch">
    <div class="ui-tabs eng-tabs" id="eng-bar" role="tablist" aria-label="Strategy engines">${tabs}</div>
  </div>
  <section class="card eng-pane" id="eng-pane" aria-live="polite"><p class="eng-empty eng-wait">Open this page to load the strategy engines.</p></section>`;
}

export function renderEnginesJs() {
  return `
  // ---- Strategy engines (their own Owner page) ------------------------------
  var ENG_TABS = ${JSON.stringify(ENGINE_TABS)};
  var ENG_SITE_GAPS = ${JSON.stringify(SITE_GAPS)};
  var ENG_SUBS = [['now', 'Now'], ['record', 'Track record'], ['learn', 'Setups and learning'], ['history', 'History test'], ['webull', 'Webull paper']];
  var ENG_HIST = [['live', 'As the engine runs', 'Shadow-start setups held back and the learning rules switched on: the closest read of how the engine runs today.', 'shadow-start setups held back, learning on'], ['held', 'Learning off', 'Shadow-start setups held back, learning rules off.', 'shadow-start setups held back, no learning'], ['raw', 'Every setup', 'Every setup trading from day one and no learning: the unpicked read.', 'every setup from day one, no learning']];
  var ENG_ENV = [['rates', 'Fed policy'], ['inflation', 'Inflation'], ['conditions', 'Financial conditions'], ['curve', 'Yield curve'], ['vix', 'VIX level'], ['recession', 'Economy']];
  // Rows of each macro split read in this order (easiest to hardest), not by trade count.
  var ENG_ENV_ORDER = { rates: ['cutting', 'on hold', 'hiking'], inflation: ['low', 'above target', 'high (4%+)'], conditions: ['loose', 'normal', 'tight'], curve: ['inverted', 'flat', 'steep'], vix: ['under 15', '15-20', '20-30', '30+'], recession: ['expansion', 'recession'] };
  var ENG_CELL = { 'up-calm': 'Trending up, calm', 'up-stressed': 'Trending up, stressed', 'down-calm': 'Trending down, calm', 'down-stressed': 'Trending down, stressed', 'chop-calm': 'Choppy, calm', 'chop-stressed': 'Choppy, stressed' };
  var ENG_STATE = { trading: ['Trading', 'evb-s-pass'], shadow: ['On shadow', 'evb-s-collect'], muted: ['Muted', 'evb-s-fail'], retired: ['Retired', 'evb-s-collect'], logged: ['Logged, not traded', 'evb-s-collect'], off: ['Switched off', 'evb-s-fail'] };
  var ENG_MIRROR_STATE = { entering: 'Buying', open: 'Open', exiting: 'Selling', closed: 'Closed', missed: 'Missed', skipped: 'Not bought', settled: 'Settled' };
  // What Webull actually filled for a trade (fillOutcome in lib/webull-mirror.mjs, 2026-11-19).
  var ENG_FILL = { filled: ['Filled', 'evb-s-pass'], partial: ['Partly filled', 'evb-s-collect'], missed: ['Missed', 'evb-s-fail'], pending: ['Buying', 'evb-s-unclear'], shared: ['Held by another', 'evb-s-unclear'], 'not-bought': ['Not bought', 'evb-s-unclear'] };
  var ENG_EVENT = { fomc: 'Fed decision day', cpi: 'CPI day', jobs: 'Jobs report day' };
  var ENG_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var engState = { data: null, loading: false, fetchedAt: 0, error: null, sel: 'all', sub: 'now', hist: 'live', mirror: null, mirrorLoading: false, mirrorError: null, mirrorAt: 0, bound: false };

  function engValid(id){ if (id === 'flagship') return false; for (var i = 0; i < ENG_TABS.length; i++) if (ENG_TABS[i].id === id) return true; return false; }
  function engName(id){ for (var i = 0; i < ENG_TABS.length; i++) if (ENG_TABS[i].id === id) return ENG_TABS[i].name; return String(id || ''); }
  function engUsd(v){ if (v == null || !isFinite(v)) return '—'; var a = Math.abs(Math.round(v)); return (v < 0 ? '−' : v > 0 ? '+' : '') + '$' + a.toLocaleString('en-US'); }
  function engRate(v){ return v == null || !isFinite(v) ? '—' : Math.round(v * 100) + '%'; }
  function engRange(r){ return r && isFinite(r.lo) && isFinite(r.hi) ? Math.round(r.lo * 100) + ' to ' + Math.round(r.hi * 100) + '%' : ''; }
  function engPnl(v, d){ return v == null || !isFinite(v) ? '—' : '<span class="' + slpSign(v) + '">' + (v > 0 ? '+' : '') + Number(v).toFixed(d == null ? 1 : d) + '%</span>'; }
  function engMoney(v){ var n = Number(v); return v == null || !isFinite(n) ? '—' : '$' + n.toFixed(2); }
  function engStrike(v){ var n = Number(v); if (v == null || !isFinite(n)) return '$?'; if (Math.round(n) === n) return '$' + n; var s = n.toFixed(2); while (s.charAt(s.length - 1) === '0') s = s.slice(0, -1); return '$' + s; }
  function engExp(sec){ var n = Number(sec); if (!(n > 0)) return '?'; var d = new Date(n * 1000); return ENG_MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear(); }
  function engIsShares(t){ return !!(t && t.contract && t.contract.structure === 'shares'); }
  function engContract(t){ var c = (t && t.contract) || {}; if (c.structure === 'shares') return (c.shares || '?') + ' shares at ' + engMoney(c.mid) + engSizeHtml(t); return (c.qty > 1 ? '<span title="Contracts bought">' + c.qty + ' ×</span> ' : '') + engStrike(c.strike) + ' ' + escapeHtml(String(c.optionType || (t && t.side) || '')) + ' · ' + engExp(c.expiry) + engSizeHtml(t); }
  // How a trade was sized and filled (2026-11-19): the size taken, the flat
  // risk size beside it, each part of the conviction multiplier, and the ask
  // and bid the record booked. Opens on a tap (phones have no hover).
  function engSizeHtml(t){
    var s = t && t.size, f = t && t.fill, c = (t && t.contract) || {};
    if (!s && !(f && f.basis === 'ask-bid')) return '';
    var sh = engIsShares(t), n = sh ? c.shares : (c.qty || 1), flat = sh ? c.flatShares : c.flatQty;
    var head = (sh ? (n || '?') + ' shares' : n + (n === 1 ? ' contract' : ' contracts')) + (flat != null && flat !== n ? ', flat ' + flat : '') + (s && s.mult != null && s.mult !== 1 ? ', ' + slpNum(s.mult, 2) + 'x' : '') + (s && s.capped ? ', at the cap' : '');
    var parts = ((s && s.parts) || []).map(function(p){ return '<li><b>' + slpNum(p.x, 2) + 'x</b> ' + escapeHtml(p.why || p.key || '') + '</li>'; }).join('');
    var fill = f && f.basis === 'ask-bid' ? '<div>Booked at the ask ' + engMoney(f.entry) + ' (mid ' + engMoney(c.mid) + ')' + (f.exit != null ? ', out at the ' + (f.exitBasis === 'est' ? 'estimated bid ' : 'bid ') + engMoney(f.exit) : t.lastBid != null ? ', bid now ' + engMoney(t.lastBid) + (f.exitBasis === 'est' ? ' (estimated: no two-sided quote)' : '') : '') + '. Stops and targets fire on the mid.</div>' : '';
    return '<details class="eng-size"><summary>' + escapeHtml(s ? 'Size: ' + head : 'Fill: ask in, bid out') + '</summary>' + (s && s.why ? '<div>' + escapeHtml(engCap(s.why)) + '.</div>' : '') + (parts ? '<ul>' + parts + '</ul>' : '') + fill + '</details>';
  }
  function engDay(iso){ return evbDate(String(iso || '').slice(0, 10)); }
  // Chart axis day: "Aug 10" (with the year when the points span more than one).
  function engAxisDay(iso, withYear){ var m = /^(\\d{4})-(\\d{2})-(\\d{2})/.exec(String(iso || '')); if (!m) return String(iso || ''); return ENG_MONTHS[+m[2] - 1] + ' ' + (+m[3]) + (withYear ? " '" + m[1].slice(2) : ''); }
  function engAxisEvery(n){ var narrow = typeof window !== 'undefined' && window.innerWidth && window.innerWidth < 560; return Math.max(1, Math.ceil(n / (narrow ? 3 : 6))); }
  // Days the site was down (lib/site-gaps.mjs, 2026-12-24): a dated label
  // beside the numbers they touch. It changes no number.
  function engGapAt(iso){
    var t = Date.parse(iso || '');
    return isFinite(t) ? ENG_SITE_GAPS.filter(function(g){ return t >= Date.parse(g.startIso) && t < Date.parse(g.endIso); })[0] || null : null;
  }
  // rows: only the gaps in which one of these trades was opened or closed; no
  // rows = every gap. picks: the Top Picks wording, for the Track Record's Real
  // fills view (app-js.mjs), where a pick opened in a gap may have no row at all.
  function engGapNote(rows, picks){
    return ENG_SITE_GAPS.filter(function(g){
      return !rows || rows.some(function(t){ return engGapAt(t.entryDate || t.engineEntryIso) === g || engGapAt(t.exitDate || t.engineExitIso) === g; });
    }).map(function(g){
      return '<p class="evb-note eng-gap"><b>Gap, ' + escapeHtml(g.label) + ':</b> the site was down from ' + escapeHtml(g.from) + ' to ' + escapeHtml(g.until) + ', so no order reached Webull. ' + (picks
        ? 'Top Picks kept its own record. A pick opened then was never bought at Webull and may have no row here. It still counts on the Track Record.'
        : 'The engines kept trading on their own record. Trades they opened then were never bought at Webull and still count on the engine record. Trades they closed then were sold at Webull only after the site came back, so the Webull result can differ.') + '</p>';
    }).join('');
  }
  function engCell(k){ return ENG_CELL[k] || String(k || '—'); }
  function engCap(s){ s = String(s == null ? '' : s); return s ? s.charAt(0).toUpperCase() + s.slice(1) : '—'; }
  function engSide(s){ return s === 'put' ? '<span class="eng-side eng-put">Put</span>' : '<span class="eng-side eng-call">Call</span>'; }
  // A trade's badge: Shares for a share trade (2026-11-17), else Call / Put.
  function engSideT(t){ return (engIsShares(t) ? '<span class="eng-side eng-shr" title="Bought as stock, not an option">Shares</span>' : engSide(t && t.side)) + (t && t.test ? ' <span class="eng-side eng-test" title="A labeled test: kept apart from the setups the engine trades">Test</span>' : '') + (t && t.trial ? ENG_TRIAL_BADGE : '') + (t && t.twinOf ? '<div class="crd-dim">shares twin of ' + escapeHtml(t.twinOf) + '</div>' : '') + engSplitNote(t); }
  function engSplitNote(t){
    if (!t) return '';
    var out = (t.splits || []).map(function(a){ var k = Number(a && a.factor); var r = k >= 1 ? (Math.round(k * 100) / 100) + '-for-1' : '1-for-' + (Math.round(100 / k) / 100); return '<div class="crd-dim" title="Entry, stop, target and strike divided by the ratio; count multiplied. The dollars and the % result did not move.">Followed a ' + escapeHtml(r) + ' split ' + escapeHtml(engDay(a && a.date)) + '</div>'; }).join('');
    if (t.splitReview) out += '<div class="crd-dim">' + escapeHtml(t.splitReview) + '</div>';
    if (t.splitUnconfirmed) out += '<div class="crd-dim" title="A gap of about a split ratio that no split list or history confirmed; it was marked as a real move.">Big gap on ' + escapeHtml(engDay(t.splitUnconfirmed.date)) + ' marked as a real move: check for a split</div>';
    return out;
  }
  // Paper trials (2026-11-19): unproven setups, scored apart from the engine.
  var ENG_TRIAL_BADGE = ' <span class="eng-side eng-trial" title="An unproven setup on paper, scored apart from the engine">Paper trial</span>';
  // Exit plan of one open trade: premium exits for an option, stock levels for shares.
  function engExitPlan(t){ var x = t.exits || {}; if (engIsShares(t) && t.stopLevel == null && t.targetLevel == null && !x.maxSessions && !t.exitBy) return 'Held until a monthly check swaps it'; return (engIsShares(t) ? 'Stock levels' + (x.maxSessions ? '<div class="crd-dim">' + x.maxSessions + ' sessions at most</div>' : '') : (x.tp == null ? 'no take-profit' : '+' + x.tp + '%') + ' / ' + (x.stop == null ? 'no stop' : x.stop + '%')) + (t.exitBy ? '<div class="crd-dim">out by ' + escapeHtml(engDay(t.exitBy)) + '</div>' : '') + (t.stopLevel != null ? '<div class="crd-dim">stock stop ' + engMoney(t.stopLevel) + '</div>' : '') + (t.targetLevel != null ? '<div class="crd-dim">stock target ' + engMoney(t.targetLevel) + '</div>' : ''); }
  function engPill(text, cls){ return '<span class="evb-pill ' + (cls || 'evb-s-unclear') + '">' + escapeHtml(text) + '</span>'; }
  function engSetup(e, key){ var list = (e && e.setups) || []; for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i].label; return String(key || ''); }
  function engFind(d, id){ var list = (d && d.engines) || []; for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function engExitLabel(d, k){ var L = (d && d.closeLabels) || {}; return engCap(L[k] || k); }
  function engDetails(title, body, open){ return '<details class="rgl-details eng-details"' + (open ? ' open' : '') + '><summary>' + escapeHtml(title) + '</summary>' + body + '</details>'; }
  // Option size (2026-11-17): about $2,000 of premium a trade (book.optionUsd),
  // one contract before that or with the size fix switched off.
  function engOptUsd(){ var d = engState.data; return d && d.book && d.book.optionUsd ? Number(d.book.optionUsd) : null; }
  function engUsdWord(v){ return '$' + Number(v).toLocaleString('en-US'); }
  function engRisk(){ var d = engState.data, z = d && d.sizing; return z && z.mode === 'risk' && z.budget ? z : null; }
  function engSizeTip(){ var z = engRisk(), u = engOptUsd(); if (z) return 'Dollars made or lost at each trade’s size: since 19 November 2026 each trade risks about ' + engUsdWord(z.budget) + (z.conviction ? ' times its conviction multiplier' : '') + ' (1 to ' + z.maxQty + ' contracts); about $2,000 of premium a trade from 17 November, one contract before'; return u ? 'Dollars made or lost at each trade’s size: about ' + engUsdWord(u) + ' of premium per option trade (one contract each for trades opened before 17 November 2026)' : 'Dollars made or lost buying one contract per option trade'; }
// How to read the record (2026-11-20 review, items 2 and 3): share trades and
// core holdings are the live evidence, since their results do not depend on
// how options are priced; option trades keep running to gather data, but the
// 2007-2026 test on real implied volatility (Cboe indexes) turned the option
// book from a modeled gain into a loss, so they are not read as an edge.
function engEvidenceNote(t){
  t = t || {};
  var ts = t.shares || {}, tc = t.core || {}, tr = t.trials || {};
  var closed = (ts.n || 0) + (tc.n || 0) + (tr.n || 0), open = (ts.open || 0) + (tc.open || 0) + (tr.open || 0);
  return '<p class="evb-note eng-evidence-note"><b>How to read this record.</b> The live evidence is the share trades, paper trials and core holdings: ' + closed + ' closed and ' + open + ' open so far. Their results don\u2019t depend on how options are priced. Option trades keep running to gather live data, but they don\u2019t count as proof of an edge: re-priced on real implied volatility (Cboe, 2007 to 2026), the engines\u2019 option book lost money. Judge an engine on its share results and its real Webull fills.</p>';
}
  // e (optional): an engine on part of the budget (budgetX) or on puts only
  // (onlySide) reads its own; risk-sized puts keep the put cap (2026-11-20)
  // and the put premium cap (2026-11-23).
  function engSizeWords(e){ var z = engRisk(), u = engOptUsd(); if (z) { var bx = e && e.budgetX > 0 ? e.budgetX : 1, pc = z.putMaxQty && z.putMaxQty < z.maxQty ? z.putMaxQty : null, puts = e && e.onlySide === 'put';
    var pp = z.putMaxPremiumUsd && z.maxPremiumUsd && z.putMaxPremiumUsd < z.maxPremiumUsd ? z.putMaxPremiumUsd : null, prem = puts && pp ? pp : z.maxPremiumUsd;
    return 'sized to risk about ' + engUsdWord(z.budget * bx) + ' a trade' + (bx !== 1 ? ' (' + slpNum(bx * 100, 0) + '% of the ' + engUsdWord(z.budget) + ' budget)' : '') + ', 1 to ' + (puts && pc ? pc : z.maxQty) + ' contracts' + (prem ? ' and at most ' + engUsdWord(prem) + ' of premium, whichever comes first' : '') + ((pc || pp) && !puts ? ' (puts 1 to ' + (pc || z.maxQty) + (pp ? ' and ' + engUsdWord(pp) : '') + ')' : '') + (z.conviction ? ', times a conviction multiplier of ' + slpNum(z.convMin, 1) + 'x to ' + slpNum(z.convMax, 0) + 'x' : ''); } return u ? 'about ' + engUsdWord(u) + ' of premium each (the number of contracts nearest that, at least one)' : 'one contract each'; }
  // Dollars on share trades: kind 'core' = a core engine's holdings (their own lots).
  function engShareTip(kind){ if (kind === 'core') return 'Dollars made or lost on each holding at its lot size'; var z = engRisk(); return z ? 'Dollars made or lost at each share trade’s size: since 19 November 2026 each risks about ' + engUsdWord(z.budget) + ' (entry minus stop per share)' + (z.conviction ? ' times its conviction multiplier' : '') + ', at most ' + engUsdWord(z.sharesMaxUsd || 250000) + ' of stock ($25,000 before 23 November 2026); a $5,000 lot before 19 November' : 'Dollars made or lost on a $5,000 lot per trade'; }
  function engExitsText(x){ x = x || {}; return (x.tp == null ? 'no take-profit' : '+' + x.tp + '% take-profit') + ', ' + (x.stop == null ? 'no premium stop' : x.stop + '% stop') + (x.maxSessions != null ? ', ' + x.maxSessions + ' sessions at most' : ''); }

  // Same-contract label for one engine trade row.
  function engSharedHtml(t){
    var out = '';
    if (t && t.shared && t.shared.heldBy) out += '<div class="eng-shared" title="One paper position per contract: this trade is recorded here on paper marks and is not bought a second time.">Held by ' + escapeHtml(engName(t.shared.heldBy)) + (t.shared.heldById ? ' (' + escapeHtml(t.shared.heldById) + ')' : '') + ': recorded here, not bought twice</div>';
    var w = (t && t.sharedWith) || [];
    if (w.length) out += '<div class="eng-shared eng-shared-holder" title="This engine holds the one paper position for this contract.">Also on: ' + w.map(function(x){ return escapeHtml(engName(x.engine)) + (x.tradeId ? ' (' + escapeHtml(x.tradeId) + ')' : ''); }).join(', ') + '</div>';
    return out;
  }
  // Top Picks trades that share a contract with an engine trade (Open picks).
  function engFlagshipSharedHtml(open){
    var d = engState.data, map = d && d.flagshipShared;
    if (!map || !open || !open.length || typeof tlTradeId !== 'function') return '';
    var live = {};
    (d.engines || []).forEach(function(e){ (e.open || []).forEach(function(t){ live[t.tradeId] = 1; }); });
    var rows = [];
    open.forEach(function(o){
      var id = tlTradeId(o), list = (map[id] || []).filter(function(r){ return live[r.tradeId]; });
      if (!list.length) return;
      var holds = list.some(function(r){ return r.engineRole === 'holder'; });
      rows.push('<li><b>' + escapeHtml(id) + '</b>: ' + (holds
        ? 'the same contract is held in the paper account by ' + list.filter(function(r){ return r.engineRole === 'holder'; }).map(function(r){ return escapeHtml(engName(r.engine)) + ' (' + escapeHtml(r.tradeId) + ')'; }).join(', ') + ', so Top Picks records it here and does not buy it twice.'
        : 'also on ' + list.map(function(r){ return escapeHtml(engName(r.engine)) + ' (' + escapeHtml(r.tradeId) + ')'; }).join(', ') + '. Top Picks holds the one paper position.') + '</li>');
    });
    return rows.length ? '<div class="eng-shared-note"><b>Same contract on more than one engine</b><ul>' + rows.join('') + '</ul></div>' : '';
  }

  // Open picks (owner, 2026-11-19): the page lists every open trade the
  // Webull paper account carries, Top Picks and every engine, trial and test
  // trade, each labeled with who made it and what Webull filled. The Top
  // Picks track record still counts Top Picks only.
  function engOpenTrades(){
    var d = engState.data; if (!d || !Array.isArray(d.engines)) return [];
    var out = [];
    d.engines.forEach(function(e){ (e.open || []).forEach(function(t){ if (t && t.tradeId) out.push(t); }); });
    return out;
  }
  // The whole paper account (scope=all), read from the Owner API like the
  // engines page's own read; never a data file and never the MCP.
  var opWb = { data: null, by: null, loading: false, at: 0, error: null };
  var OP_WB_LIVE = { entering: 1, open: 1, exiting: 1 };
  function opRerender(){ var op = $('page-pane-open-picks'); if (op && !op.hidden && typeof renderOpenPicks === 'function') renderOpenPicks(); }
  function opLoadWebull(force){
    if (!HAS_OWNER_ACCESS || opWb.loading) return;
    if (!force && opWb.at && Date.now() - opWb.at < (opWb.error ? 60 * 1000 : 5 * 60 * 1000)) return;
    opWb.loading = true; opWb.error = null;
    fetch('/api/auth/webull-mirror?scope=all', { cache: 'no-store', credentials: 'same-origin' }).then(function(r){
      if (!r.ok){ var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }).then(function(j){
      var by = {};
      ((j && j.trades) || []).forEach(function(t){ if (t && t.tradeId) by[t.tradeId] = t; });
      opWb.data = j && typeof j === 'object' ? j : null; opWb.by = by; opWb.at = Date.now(); opWb.loading = false;
      opRerender();
    }).catch(function(err){
      opWb.loading = false; opWb.at = Date.now();
      opWb.error = err && err.status === 404 ? 'off' : String((err && err.message) || err || 'failed');
      opRerender();
    });
  }
  // Trades still working at Webull whose record has already closed (an exit
  // still selling) or that no loaded record lists.
  function opWebullOnly(flagOpen, engOpen){
    if (!opWb.by) return [];
    var seen = {};
    (flagOpen || []).forEach(function(o){ seen[tlTradeId(o)] = 1; });
    (engOpen || []).forEach(function(t){ seen[t.tradeId] = 1; });
    return ((opWb.data && opWb.data.trades) || []).filter(function(w){ return w && w.tradeId && OP_WB_LIVE[w.state] && !seen[w.tradeId]; });
  }
  // One open-trade count (2026-11-29): every open trade on the records (Top
  // Picks, every engine with its paper trials, and anything still working at
  // Webull after its record closed), split by what the paper account holds of
  // it with the same buckets Book risk sizes by (BOOK_RISK.sizeOf). Labels
  // only: nothing here changes a trade, a record or the mirror.
  // More columns on the engine trades table, this visit (the saved view may
  // be unavailable when the browser blocks site storage).
  var opMoreCols = null;
  var OP_SPLIT_ORDER = ['held', 'pending', 'shared', 'not-sent', 'missed', 'not-bought', 'closed'];
  var OP_SPLIT_WORD = { held: 'held in the Webull paper account', pending: 'with an order still working at Webull', shared: 'held at Webull under another trade on the same contract', 'not-sent': 'on the record only, not in the Webull paper account', missed: 'missed at Webull (the entry never filled)', 'not-bought': 'not bought at Webull', closed: 'already closed at Webull' };
  function opWbBasis(id, t){
    if (!opWb.by || typeof BOOK_RISK === 'undefined') return null;
    var w = opWb.by[id] || null;
    // An engine option trade that follows another holder of the same
    // contract, with no ledger row of its own: Book risk counts it as held
    // under that trade (BOOK_RISK.positionOf), so this line does too.
    if (!w && t && t.shared && t.shared.role === 'follower' && !(t.contract && t.contract.structure === 'shares')) return 'shared';
    return BOOK_RISK.sizeOf(w, 1, true).basis;
  }
  function opCountSplit(flagOpen, engOpen, still){
    var s = { total: 0, by: {}, trials: 0, still: (still || []).length, known: !!opWb.by, preShares: 0, eng: (engOpen || []).length, tp: (flagOpen || []).length };
    var cut = Date.parse(opWb.data && opWb.data.sharesGoLiveIso);
    function add(id, t){
      s.total++;
      var b = opWbBasis(id, t);
      if (!b) return;
      s.by[b] = (s.by[b] || 0) + 1;
      if (b === 'not-sent' && t && t.contract && t.contract.structure === 'shares' && isFinite(cut) && (Date.parse(t.entryDate) || 0) < cut) s.preShares++;
    }
    (flagOpen || []).forEach(function(o){ add(tlTradeId(o), null); });
    (engOpen || []).forEach(function(t){ add(t.tradeId, t); if (t.trial) s.trials++; });
    s.total += s.still;
    return s;
  }
  function opCountSplitHtml(s){
    if (!s || !s.total) return '';
    var parts = s.known ? OP_SPLIT_ORDER.filter(function(k){ return s.by[k]; }).map(function(k){
      var w = s.by[k] + ' ' + OP_SPLIT_WORD[k];
      if (k === 'not-sent' && s.preShares) w += ' (' + (s.preShares === s.by[k] ? (s.preShares === 1 ? 'a share holding' : 'share holdings') : s.preShares + ' of them ' + (s.preShares === 1 ? 'a share holding' : 'share holdings')) + ' bought before share orders reached Webull on ' + escapeHtml(engDay(opWb.data.sharesGoLiveIso)) + ')';
      return w;
    }) : [];
    if (s.still) parts.push(s.still + ' still working at Webull after the record closed');
    var lead = '<b>' + s.total + ' open trade' + (s.total === 1 ? '' : 's') + '</b>';
    var tail = s.trials ? ' ' + s.trials + ' of them ' + (s.trials === 1 ? 'is a paper trial' : 'are paper trials') + '.' : '';
    var wait = opWb.error === 'off' ? ' (the Webull mirror is off, so there is no split by what it holds).' : opWb.error ? ' (the Webull paper account could not be read).' : ' (reading the Webull paper account…).';
    var also = 'Book risk counts these same trades' + (s.tp && s.eng ? '; the Strategy engines page lists the ' + s.eng + ' engine trade' + (s.eng === 1 ? '' : 's') + ' among them' : '') + '.';
    return '<p class="op-count-split" data-op-count>' + lead + (parts.length ? ': ' + parts.join(', ') + '.' : s.known ? '.' : wait) + tail +
      ' <span class="crd-dim">' + also + '</span></p>';
  }
  var OP_WB_TIP = 'What the Webull paper account did with this trade: filled, partly filled, missed, held by another trade on the same contract, or not bought (with the reason on the Webull tab), and its paper result. Not sent = the trade predates the mirror, a switch kept it off, or the mirror has not run since it opened.';
  function opWebullHtml(id){
    if (!opWb.by){
      if (opWb.error === 'off') return '<span class="crd-dim">Mirror off</span>';
      return '<span class="crd-dim">' + (opWb.error ? 'Could not read' : 'loading…') + '</span>';
    }
    var w = opWb.by[id];
    if (!w) return '<span class="crd-dim">Not sent</span>';
    var st = w.saleWaits ? 'Waiting to sell' : ENG_MIRROR_STATE[w.state] || engCap(w.state);
    return engFillHtml(w) + '<div class="crd-dim">' + escapeHtml(st) + (w.paperPnlPct != null && isFinite(w.paperPnlPct) ? ' · ' + (w.paperPnlPct > 0 ? '+' : '') + Number(w.paperPnlPct).toFixed(1) + '%' : '') + '</div>';
  }
  var OP_WB_RANK = { filled: 0, partial: 1, pending: 2, shared: 3, missed: 4, 'not-bought': 5 };
  function opWebullSort(id){
    if (!opWb.by) return null;
    var w = opWb.by[id];
    return w ? (OP_WB_RANK[w.fillOutcome] != null ? OP_WB_RANK[w.fillOutcome] : 6) : 7;
  }
  function opSourceHtml(t){
    var e = t && t.engine;
    // Trial and test badges ride the Ticker cell (engSideT).
    return '<a href="?tab=engines&amp;engine=' + encodeURIComponent(e || 'all') + '">' + escapeHtml(t.madeBy || engName(e)) + '</a>';
  }
  function opDays(iso){ var t = Date.parse(iso); return isFinite(t) ? Math.max(0, (Date.now() - t) / 86400000) : null; }
  function opEntry(t){ var c = (t && t.contract) || {}; var f = t && t.fill; var v = f && f.entry != null ? Number(f.entry) : Number(c.mid); return isFinite(v) && v > 0 ? v : null; }
  function opBidMark(t){ return !!(t && t.fill && (t.fill.exitBasis === 'bid' || t.fill.basis === 'ask-bid') && t.lastBid != null && isFinite(Number(t.lastBid)) && Number(t.lastBid) >= 0); }
  function opMark(t){ if (opBidMark(t)) return Number(t.lastBid); var v = Number(t && t.lastMid); return t && t.lastMid != null && isFinite(v) && v >= 0 ? v : null; }
  function opPositionHtml(t){
    var c = (t && t.contract) || {};
    if (c.structure === 'shares') return (c.shares || '?') + ' shares';
    return (c.qty > 1 ? c.qty + ' × ' : '') + engStrike(c.strike) + ' ' + escapeHtml(String(c.optionType || t.side || '')) + ' · ' + engExp(c.expiry);
  }
  // The engine group under the Top Picks one. Every row links to its engine.
  // Six columns by default (2026-11-29): Ticker, Made by, Position, P&L,
  // Webull and Days held; More columns shows the rest in place (they stay in
  // the page, so a CSV export keeps them). Trade ID, setup and the chance's
  // why also sit in each row's detail. Entries Webull missed or did not buy
  // list apart under the table, with no P&L: the paper account holds nothing.
  var OP_NOT_HELD = { missed: 1, 'not-bought': 1 };
  function opEngDetailHtml(t, notHeld){
    var bits = '<div class="op-eng-detail"><span><b>Trade ID</b> <span class="eng-id">' + escapeHtml(t.tradeId || '') + '</span></span>' +
      (t.setup ? '<span><b>Setup</b> ' + escapeHtml(t.setup) + '</span>' : '') +
      (t.entryDate && typeof accOpenedEt === 'function' ? '<span><b>Opened</b> ' + escapeHtml(accOpenedEt(t.entryDate)) + ' ET</span>' : '') +
      (notHeld && t.optionPnlPct != null ? '<span><b>Engine record</b> ' + engPnl(t.optionPnlPct) + ' on the record’s own marks; the paper account holds nothing</span>' : '') +
      '</div>';
    return bits + (t.pop ? popWhyHtml(t.pop) : '');
  }
  function engOpenPicksHtml(engOpen, extra){
    var d = engState.data;
    var all = (engOpen || []).slice().sort(function(a, b){ return (Date.parse(b.entryDate) || 0) - (Date.parse(a.entryDate) || 0); });
    var rows = all.filter(function(t){ return !OP_NOT_HELD[opWbBasis(t.tradeId)]; });
    var notHeld = all.filter(function(t){ return OP_NOT_HELD[opWbBasis(t.tradeId)]; });
    var more = opMoreCols != null ? opMoreCols : !!VIEWS.get('open-picks.more-cols', false);
    var cols = [
      { label: 'Ticker', cell: function(t){ return VIEWS.expandHtml('Trade ID, setup and chance') + '<a href="?s=' + encodeURIComponent(t.symbol || '') + '">' + escapeHtml(t.symbol || '') + '</a> ' + engSideT(t); }, sort: function(t){ return t.symbol || null; } },
      { label: 'Made by', title: 'The strategy engine that opened this trade', cell: opSourceHtml, sort: function(t){ return engName(t.engine); } },
      { label: 'Position', cell: opPositionHtml, nosort: true },
      { label: 'P&L', num: true, title: 'The engine record’s open result: % of the premium for an option, % of the share price for shares', cell: function(t){ return t.optionPnlPct == null ? '' : engPnl(t.optionPnlPct); }, sort: function(t){ var v = Number(t.optionPnlPct); return t.optionPnlPct != null && isFinite(v) ? v : null; } },
      { label: 'Chance', num: true, cls: 'vt-more', title: POP_TIP, cell: function(t){ return popCellHtml(t, false); }, sort: popSortOf },
      { label: 'Webull', title: OP_WB_TIP, cell: function(t){ return opWebullHtml(t.tradeId); }, sort: function(t){ return opWebullSort(t.tradeId); } },
      { label: 'Exp. gain', num: true, cls: 'vt-more', title: EG_TIP, cell: egCellHtml, sort: egSortOf },
      { label: 'Entry', num: true, cls: 'vt-more', title: 'Entry price per share (an option at the ask when the record books ask and bid)', cell: function(t){ var v = opEntry(t); return v == null ? '' : engMoney(v); }, sort: opEntry },
      { label: 'Mark', num: true, cls: 'vt-more', title: 'Price the engine record would sell at now: the bid for options booked ask in, bid out, else the mid. P&L uses the same price.', cell: function(t){ var v = opMark(t); return v == null ? '' : engMoney(v) + (opBidMark(t) ? ' <span class="crd-dim">bid</span>' : ''); }, sort: opMark },
      { label: 'Opened (ET)', cls: 'vt-more', cell: function(t){ return t.entryDate && typeof accOpenedEt === 'function' ? escapeHtml(accOpenedEt(t.entryDate)) : ''; }, sort: function(t){ var x = Date.parse(t.entryDate); return isFinite(x) ? x : null; } },
      { label: 'Days held', num: true, cell: function(t){ var x = opDays(t.entryDate); return x == null ? '' : x.toFixed(x < 10 ? 1 : 0); }, sort: function(t){ return opDays(t.entryDate); } },
      { label: 'Setup', cls: 'vt-more', cell: function(t){ return escapeHtml(t.setup || ''); }, sort: function(t){ return t.setup || null; } },
      { label: 'Trade ID', cls: 'vt-more', cell: function(t){ return '<span class="crd-dim eng-id">' + escapeHtml(t.tradeId || '') + '</span>'; }, sort: function(t){ return t.tradeId || null; } }
    ];
    // The missed group: the same columns, its P&L cell says why there is none.
    var nhCols = cols.map(function(c){
      if (c.label !== 'P&L') return c;
      return { label: 'P&L', num: true, title: 'The Webull entry never filled, so the paper account holds nothing and there is no P&L. The engine record’s own mark is in the row’s detail.', cell: function(){ return '<span class="crd-dim">none, not held</span>'; }, sort: function(){ return null; } };
    });
    var moreBtn = '<div class="op-eng-tools"><button type="button" class="eng-link" data-op-more>' + (more ? 'Fewer columns' : 'More columns') + '</button></div>';
    var head = '<div class="accuracy-group-head">Strategy engine trades <span class="accuracy-group-n">' + all.length + '</span></div>';
    var note = '<p class="eng-open-link">Paper trades from the strategy engines, including the paper trials and tests, in the same Webull paper account as Top Picks. They count on each engine’s own record, never on the Top Picks track record. <button type="button" class="eng-link" data-wf-go="engines">Open the Strategy engines page</button></p>';
    var body;
    if (!d) body = '<p class="hint">' + (engState.error ? 'The engine trades could not be read (' + escapeHtml(String(engState.error)) + ').' : 'Loading the engine trades…') + '</p>';
    else {
      body = '<div class="op-eng-cols' + (more ? ' is-more' : '') + '">' + moreBtn + VIEWS.tableHtml(cols, rows, { key: 'open-picks-engines', empty: notHeld.length ? 'Every open engine trade is in the missed group below.' : 'No engine trades are open right now.', detail: function(t){ return opEngDetailHtml(t, false); } });
      if (notHeld.length){
        var allMissed = notHeld.every(function(t){ return opWbBasis(t.tradeId) === 'missed'; });
        body += '<div class="accuracy-group-head op-missed-head">' + (allMissed ? 'Missed at Webull' : 'Missed or not bought at Webull') + ' <span class="accuracy-group-n">' + notHeld.length + '</span></div>' +
          '<p class="eng-open-link">The engine record still lists ' + (notHeld.length === 1 ? 'this trade' : 'these trades') + ' as open, but the Webull entry never filled, so the paper account holds nothing and there is no paper P&amp;L. Each row’s detail shows the record’s own mark.</p>' +
          VIEWS.tableHtml(nhCols, notHeld, { key: 'open-picks-engines-missed', empty: '', detail: function(t){ return opEngDetailHtml(t, true); } });
      }
      body += '</div>';
    }
    var tail = '';
    if (extra && extra.length){
      var xcols = [
        { label: 'Trade', cell: function(w){ return '<b>' + escapeHtml(w.symbol || '') + '</b> ' + (w.instrument === 'stock' ? '<span class="eng-side eng-shr">Shares</span>' : engSide(w.side)) + '<div class="crd-dim eng-id">' + escapeHtml(w.tradeId || '') + '</div>'; }, sort: function(w){ return w.symbol || null; } },
        { label: 'Made by', cell: function(w){ return escapeHtml(w.madeBy || (w.engine ? engName(w.engine) : 'Top Picks')); }, sort: function(w){ return w.madeBy || null; } },
        { label: 'Position', cell: function(w){ return escapeHtml(String(w.legs || '').replace(/^BUY /, '')); }, nosort: true },
        { label: 'Webull', title: OP_WB_TIP, cell: function(w){ return opWebullHtml(w.tradeId); }, sort: function(w){ return opWebullSort(w.tradeId); } }
      ];
      tail = '<div class="accuracy-group-head">Still working at Webull <span class="accuracy-group-n">' + extra.length + '</span></div>' +
        '<p class="eng-open-link">The record has closed these, or no open list carries them, but the paper account still holds or is still selling them.</p>' +
        VIEWS.tableHtml(xcols, extra, { key: 'open-picks-webull-only', empty: '' });
    }
    return '<div class="accuracy-group op-engines" id="open-picks-engines">' + head + note + body + tail + '</div>';
  }

  // shares: a split of share trades (% of the share price; true, or 'core' for
  // a core engine's holdings, picks the Dollars wording).
  function engSplitTable(rows, first, nameFn, shares){
    if (!rows || !rows.length) return '<p class="hint">No closed trades in this split yet.</p>';
    return slpTable([[first], ['Trades', 1], ['Win rate', 1], shares ? ['Average', 1, 'Average result per trade, % of the share price after costs'] : ['Average', 1, 'Average result per trade, % of the entry premium'], ['Median', 1], shares ? ['Dollars', 1, engShareTip(shares)] : ['Dollars', 1, engSizeTip()], ['Profit factor', 1, 'Gains divided by losses; above 1 means the wins outweigh the losses']], rows.map(function(r){
      return '<tr><td>' + escapeHtml(nameFn ? nameFn(r) : String(r.label || r.key)) + (r.from && r.to ? '<div class="crd-dim">' + escapeHtml(engDay(r.from)) + ' to ' + escapeHtml(engDay(r.to)) + '</div>' : '') + '</td><td class="num">' + (r.n || 0) + '</td><td class="num">' + engRate(r.winRate) + '</td><td class="num">' + engPnl(r.avg) + '</td><td class="num">' + engPnl(r.median) + '</td><td class="num ' + slpSign(r.usd) + '">' + engUsd(r.usd) + '</td><td class="num">' + slpNum(r.profitFactor, 2) + '</td></tr>';
    }).join(''));
  }
  function engEnvTables(byEnv, shares){
    if (!byEnv) return '';
    return ENG_ENV.map(function(k){
      var rows = byEnv[k[0]];
      if (!rows || !rows.length) return '';
      var order = ENG_ENV_ORDER[k[0]] || [];
      rows = rows.slice().sort(function(a, b){ var ia = order.indexOf(a.key), ib = order.indexOf(b.key); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
      return '<h4 class="slp-h4">' + k[1] + '</h4>' + engSplitTable(rows, k[1], function(r){ return engCap(r.key); }, shares);
    }).join('');
  }
  function engCurveHtml(curve, aria){
    if (!curve || curve.length < 3) return '';
    var yrs = String(curve[0][0]).slice(0, 4) !== String(curve[curve.length - 1][0]).slice(0, 4);
    return lineSvgHtml({ labels: curve.map(function(p){ return engAxisDay(p[0], yrs); }), series: [{ name: 'Running total in dollars', values: curve.map(function(p){ return p[1]; }), cls: 'ln-s0' }], h: 220, zero: true, xEvery: engAxisEvery(curve.length), yFmt: function(v){ return (v < 0 ? '−$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US'); }, ariaLabel: aria });
  }
  // "All engines": every engine's running total on one chart (closed trades at
  // their sizes, by exit day; each line carried flat between closes).
  var ENG_LINE_CLS = ['ln-s0', 'ln-s1', 'ln-s3', 'ln-s4', 'ln-s5', 'ln-s2'];
  function engAllCurveHtml(d){
    var list = (d.engines || []).filter(function(e){ return e.stats && e.stats.curve && e.stats.curve.length; });
    if (!list.length) return '<p class="hint">No engine has closed a trade yet. Each engine gets a line here (dollars made or lost on its closed trades) once its first trade closes.</p>';
    var days = {};
    list.forEach(function(e){ e.stats.curve.forEach(function(p){ days[String(p[0]).slice(0, 10)] = 1; }); });
    var keys = Object.keys(days).sort();
    if (keys.length < 2) keys = [keys[0], keys[0]];
    var series = (d.engines || []).map(function(e, i){
      var byDay = {};
      ((e.stats && e.stats.curve) || []).forEach(function(p){ byDay[String(p[0]).slice(0, 10)] = p[1]; });
      var run = 0;
      return { name: e.name, cls: ENG_LINE_CLS[i % ENG_LINE_CLS.length], values: keys.map(function(k){ if (byDay[k] != null) run = byDay[k]; return run; }) };
    });
    var shown = series.filter(function(sr, i){ var e = d.engines[i]; return e.stats && e.stats.curve && e.stats.curve.length; });
    var yrs = keys[0].slice(0, 4) !== keys[keys.length - 1].slice(0, 4);
    return lineSvgHtml({ labels: keys.map(function(k){ return engAxisDay(k, yrs); }), series: shown, h: 240, zero: true, xEvery: engAxisEvery(keys.length),
      yFmt: function(v){ return (v < 0 ? '−$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US'); }, ariaLabel: 'Running total of each strategy engine in dollars' }) + lineLegendHtml(shown);
  }
  // The management pack (2026-12-01): each open trade's ledger (what would
  // end it and the plan for it), the latest review, a part sold and the lead
  // step. Shown in the row's detail beside the chance read.
  function engHasMgmt(t){ return !!(t && (t.ledger || t.review || t.scale || t.lead)); }
  function engLedgerHtml(t){
    if (!engHasMgmt(t)) return '';
    var L = t.ledger || {}, rv = t.review, bits = [];
    function li(x){ return '<li>' + escapeHtml(x.text || '') + '</li>'; }
    if ((L.inv || []).length) bits.push('<p class="crd-dim"><b>What would end it</b></p><ul class="eng-notes">' + L.inv.map(li).join('') + '</ul>');
    if ((L.plan || []).length) bits.push('<p class="crd-dim"><b>The plan</b></p><ul class="eng-notes">' + L.plan.map(li).join('') + '</ul>');
    if (rv) bits.push('<p class="crd-dim"><b>Latest review</b> (' + escapeHtml(rglEt(rv.at)) + ', review ' + (rv.n || 1) + '): ' + escapeHtml(rv.verdict === 'hold' ? 'hold' : String(rv.verdict || 'hold')) + ((rv.near || []).length ? '. Closest: ' + rv.near.map(escapeHtml).join('; ') : '') + '.</p>');
    if (t.scale) bits.push('<p class="crd-dim"><b>' + (t.scale.why !== 'resize' ? 'Part sold' : (t.scale.parts || []).some(function(p){ return p.drop; }) ? 'Part sold at the weekly checks' : 'Sold back to the month&rsquo;s size') + '</b> ' + escapeHtml(rglEt(t.scale.at)) + ': ' + t.scale.qty + ' of ' + t.scale.of + (t.scale.kind === 'shares' ? ' shares' : ' contracts') + ' at ' + engMoney(t.scale.px) + ' (' + slpPts(t.scale.pnlPct, 1) + '%); the rest ' + slpPts(t.restPnlPct, 1) + '% now, the whole trade ' + slpPts(t.optionPnlPct, 1) + '%.</p>');
    if (t.lead) bits.push('<p class="crd-dim"><b>Lead engine:</b> sized ' + slpNum(t.lead.mult, 2) + 'x (the Allocator rates this setup ' + slpNum(t.lead.w, 2) + 'x).</p>');
    return '<div class="eng-ledger">' + bits.join('') + '</div>';
  }
  function engRowDetail(t){ return (t.pop ? popWhyHtml(t.pop) : '') + engLedgerHtml(t); }
  function engRowExpand(t){ return !t.pop && engHasMgmt(t) ? VIEWS.expandHtml('The plan and the latest review') : ''; }
  // The open count as Open picks counts it (2026-11-29): every listed row,
  // paper trials included and named.
  function engOpenCountWords(d){
    var n = 0, tr = 0;
    (d.engines || []).forEach(function(e){ (e.open || []).forEach(function(t){ n++; if (t.trial) tr++; }); });
    return n + (tr ? ', ' + tr + ' of them paper trial' + (tr === 1 ? '' : 's') : '');
  }
  // Every engine's open trades in one table (each engine tab still has its own).
  function engAllOpenHtml(d){
    var rows = [];
    (d.engines || []).forEach(function(e){ (e.open || []).forEach(function(t){ rows.push({ e: e, t: t }); }); });
    var cols = [
      { label: 'Engine', cell: function(r){ return '<button type="button" class="eng-link" data-eng-go="' + escapeHtml(r.e.id) + '">' + escapeHtml(r.e.name) + '</button>'; }, sort: function(r){ return r.e.name; } },
      { label: 'Trade', cell: function(r){ return engRowExpand(r.t) + '<b>' + escapeHtml(r.t.symbol) + '</b> ' + engSideT(r.t) + '<div class="crd-dim eng-id">' + escapeHtml(r.t.tradeId || '') + '</div>' + engSharedHtml(r.t); }, sort: function(r){ return r.t.symbol; } },
      { label: 'Setup', cell: function(r){ return escapeHtml(engSetup(r.e, r.t.setup)) + '<div class="crd-dim">score ' + slpNum(r.t.score, 0) + '</div>'; }, sort: function(r){ return r.t.setup; } },
      { label: 'Contract', cell: function(r){ return engContract(r.t) + '<div class="crd-dim">opened ' + escapeHtml(rglEt(r.t.entryDate)) + '</div>'; }, sort: function(r){ return Date.parse(r.t.entryDate) || 0; } },
      { label: 'Result', num: true, cell: function(r){ return engPnl(r.t.optionPnlPct) + '<div class="crd-dim">' + engMoney(r.t.contract && r.t.contract.mid) + ' → ' + engMoney(r.t.lastMid) + '</div>'; }, sort: function(r){ return r.t.optionPnlPct; } },
      { label: 'Sessions', num: true, cell: function(r){ return String(r.t.sessions || 0) + (r.t.exits && r.t.exits.maxSessions ? '<span class="crd-dim"> of ' + r.t.exits.maxSessions + '</span>' : ''); }, sort: function(r){ return r.t.sessions || 0; } },
      { label: 'Chance', num: true, title: POP_TIP, cell: function(r){ return popCellHtml(r.t, true); }, sort: function(r){ return popSortOf(r.t); } },
      { label: 'Exp. gain', num: true, title: EG_TIP, cell: function(r){ return egCellHtml(r.t); }, sort: function(r){ return egSortOf(r.t); } },
    ];
    return VIEWS.tableHtml(cols, rows, { key: 'eng-open-all', empty: 'No engine has an open trade. New ones open at the 11:00 and 15:30 ET runs when a setup clears its bar.', detail: function(r){ return engRowDetail(r.t); } });
  }
  function engStatKpis(s, extra){
    s = s || {};
    var list = [
      ['Closed trades', String(s.n || 0), (s.wins || 0) + ' wins, ' + (s.losses || 0) + ' losses' + (s.flat ? ', ' + s.flat + ' flat' : '')],
      ['Win rate', engRate(s.winRate) + (engRange(s.winRange) ? '<small class="eng-kpi-sub">' + engRange(s.winRange) + '</small>' : ''), 'The range is where the true win rate plausibly sits given how few trades there are (Wilson 95%)'],
      ['Average trade', engPnl(s.avg), 'Average result per trade, % of the entry premium'],
      ['Median trade', engPnl(s.median)],
      ['Avg win / loss', (s.avgWin == null ? '—' : '+' + slpNum(s.avgWin, 0) + '%') + ' / ' + (s.avgLoss == null ? '—' : slpNum(s.avgLoss, 0) + '%'), 'Average winning trade and average losing trade, % of the entry premium'],
      ['Profit factor', slpNum(s.profitFactor, 2), 'Gains divided by losses; above 1 means the wins outweigh the losses'],
      ['Dollars', '<span class="' + slpSign(s.usd) + '">' + engUsd(s.usd) + '</span>', engSizeTip()],
    ];
    return slpKpis(list.concat(extra || []));
  }
  // Share trades, scored apart from options (2026-11-17): % of the share price.
  function engShareKpis(s, extra, kind){
    s = s || {};
    return slpKpis([
      ['Closed share trades', String(s.n || 0), (s.wins || 0) + ' wins, ' + (s.losses || 0) + ' losses' + (s.flat ? ', ' + s.flat + ' flat' : '')],
      ['Win rate', engRate(s.winRate) + (engRange(s.winRange) ? '<small class="eng-kpi-sub">' + engRange(s.winRange) + '</small>' : '')],
      ['Average trade', engPnl(s.avg, 2), 'Average result per share trade, % of the share price, after 0.1% costs'],
      ['Avg win / loss', (s.avgWin == null ? '—' : '+' + slpNum(s.avgWin, 1) + '%') + ' / ' + (s.avgLoss == null ? '—' : slpNum(s.avgLoss, 1) + '%')],
      ['Profit factor', slpNum(s.profitFactor, 2)],
      ['Dollars', '<span class="' + slpSign(s.usd) + '">' + engUsd(s.usd) + '</span>', kind === 'core' ? 'Dollars made or lost on closed holdings at their lot sizes' : engShareTip()],
    ].concat(extra || []));
  }
  function engSharesSetups(e){ return (e.setups || []).filter(function(s){ return (s.calls === 'shares' || s.instrument === 'both') && !s.retired; }).map(function(s){ return s.label; }); }
  function engSharesTwinOnly(e){ var l = (e.setups || []).filter(function(s){ return (s.calls === 'shares' || s.instrument === 'both') && !s.retired; }); return l.length > 0 && l.every(function(s){ return s.instrument === 'both'; }); }
  function engInstBadge(s){ return s.retired ? '' : s.instrument === 'both' ? ' <span class="eng-side eng-shr" title="An option trade plus a shares twin, scored apart">Option + shares</span>' : s.calls === 'shares' ? ' <span class="eng-side eng-shr">Shares</span>' : ''; }

  // ---- One engine -----------------------------------------------------------
  function engRulesHtml(e, d){
    var c = e.contract || {}, x = e.exits || {}, sb = (d && d.book && d.book.shares) || null, shr = engSharesSetups(e);
    var who = e.universe === 'etfs' ? 'Index, bond, gold and Asia funds only' : e.universe === 'stocks' ? 'Single stocks only (no funds)' : 'Every covered name';
    return '<ul class="eng-rules">' +
      '<li><b>Universe.</b> ' + who + '.</li>' +
      '<li><b>What it buys.</b> ' + (e.onlySide === 'put' ? 'One single put' : 'One single call or put') + ', about ' + slpNum(c.delta, 2) + ' delta, ' + c.dteMin + ' to ' + c.dteMax + ' days to expiry (ideal ' + c.dteIdeal + '). Never a spread.' + (e.setups || []).filter(function(s){ return s.contract && !s.retired; }).map(function(s){ return ' ' + escapeHtml(s.label) + ' buys its own: about ' + slpNum(s.contract.delta, 2) + ' delta, ' + s.contract.dteMin + ' to ' + s.contract.dteMax + ' days (ideal ' + s.contract.dteIdeal + ').'; }).join('') + '</li>' +
      (shr.length && sb ? '<li><b>Shares.</b> ' + escapeHtml(shr.length > 1 ? shr.slice(0, -1).join(', ') + ' and ' + shr[shr.length - 1] : shr[0]) + (shr.length > 1 ? ' buy' : ' buys') + (engSharesTwinOnly(e) ? ' a call plus a shares twin on the up side (since 2 December 2026, scored apart): $' : ' stock instead of a call on the up side: $') + Number(sb.usd).toLocaleString('en-US') + ' of shares, out at ' + (e.sharesStopAtr != null && e.sharesOwnStop === false ? e.sharesStopAtr + ' ATR under the entry' : 'the setup’s own stock stop or ' + (e.sharesStopAtr != null ? e.sharesStopAtr : sb.stopAtr) + ' ATR under the entry') + (e.noShareTarget ? ', with no price target (a paper test since ' + (e.id === 'fundamentals' ? '28' : '27') + ' Nov 2026)' : ', its own target or ' + sb.targetAtr + ' ATR over it') + ', or after ' + engShareSessions(e, sb) + ' sessions. These setups moved the stock too little for an option to pay in the long history test. A put is always an option: the engines never short stock. Share trades are scored apart from options and, since 19 November 2026, are also bought as stock in the Webull paper account (Owner Settings can switch share orders off).</li>' : '') +
      '<li><b>Exits.</b> ' + engExitsText(x) + (x.trailArm != null ? ', and a trailing stop once the trade is up ' + x.trailArm + '%' : '') + '.' + (e.optTimeExits ? ' Option trades are held for their sessions with no premium target, no premium stop and no stock levels: a paper test since 27 Nov 2026 (Owner Settings, Strategy engines). With no stop, each is sized on its whole premium.' : '') + ' Some setups carry their own exits (see Setups and learning). Every trade closes two sessions before its contract expires.</li>' +
      '<li><b>Size.</b> Up to ' + e.slots + ' open trades' + (e.sideSlots ? ' (' + e.sideSlots.call + ' ' + engRankUp(e, true) + ' and ' + e.sideSlots.put + ' puts at most)' : '') + ' and ' + e.perRun + ' new per run, ' + engSizeWords(e) + '.' + (engRisk() ? ' An option expiring within ' + engRisk().wholeDte + ' days risks its whole premium; a longer one its premium times the stop times ' + engRisk().stopPad + '.' + (e.onlySide === 'put' ? ' A contract dearer than ' + engRisk().skipX + ' times the budget is not bought.' : ' Shares risk entry minus stop per share, at most ' + engUsdWord(engRisk().sharesMaxUsd) + ' of stock. A contract dearer than ' + engRisk().skipX + ' times the budget is not bought (a call signal buys shares instead).') + ' Each trade’s Size line shows how it was sized.' : '') + (d && d.fillBasis ? ' New option trades book the ask going in and the bid coming out; stops and targets fire on the mid.' : '') + '</li>' +
      (e.standing && e.rank
        ? '<li><b>Entry.</b> By rank, not by a score bar: a new ' + engRankUp(e) + ' comes only from the ' + e.rank.enter + ' best-ranked stocks and a new put only from the ' + e.rank.enter + ' worst' + (engRankPutDown(e) ? ' that are in a downtrend (a close under the 50-day average, the 50-day under the 200-day and lower than 10 sessions ago)' : '') + ', best first. Nothing opens inside six sessions of the stock’s report, on a ' + engRankUp(e) + ' far under its 200-day or a put far above it, or when today’s price already ran.</li>' +
          '<li><b>Swaps.</b> A holding is closed when the stock leaves the top third (' + engRankUp(e, true) + ') or the bottom third (puts) of the rank. A stock is ranked again when the month changes and after each of its reports; in between its place is fixed. A stock closed by its stop, take-profit or time limit is not bought again until it is ranked again.</li>'
        : '<li><b>Entry bar.</b> ' + (e.bar ? e.bar.now + ' of 100 on its own score (starts at ' + e.bar.base + '; its learning rules may move it between ' + e.bar.min + ' and ' + e.bar.max + ')' : '—') + '.</li>') +
      '</ul>';
  }
  function engStatusPills(e, d){
    var out = [];
    if (d && d.mode === 'off') out.push(engPill('Engines off', 'evb-s-fail'));
    else if (d && d.mode === 'pause') out.push(engPill('Paused by the owner: no new trades', 'evb-s-collect'));
    if (e.switchedOff) out.push(engPill('Switched off: no new trades', 'evb-s-fail'));
    if (e.paused) out.push(engPill('Paused itself' + (e.paused.until ? ' until ' + engDay(e.paused.until) : ''), 'evb-s-collect'));
    (e.standDown || []).forEach(function(c){ out.push(engPill('Standing down in ' + engCell(c.cell), 'evb-s-collect')); });
    if (!out.length) out.push(engPill('Trading', 'evb-s-pass'));
    return out.join(' ');
  }
  // The live data pack's facts at entry (2026-11-20), kept on the record for
  // review: the Flow trials' reads, the run-in's options band, and the news
  // tag on Reversion's bounce entries (logged only, never a vote).
  function engFactsHtml(t){
    var f = (t && t.facts) || {}, bits = [];
    if (f.wfl5 != null) bits.push('large orders net ' + slpPts(f.wfl5, 1) + '% over 5 sessions, ' + slpPts(f.wfl, 1) + '% latest');
    if (f.callPrem != null) bits.push('$' + Math.round(f.callPrem / 1000).toLocaleString('en-US') + 'k flagged calls, ' + Math.round((f.callShare || 0) * 100) + '% of premium');
    if (f.ivBand && t.contract && t.contract.structure === 'shares') bits.push('options ' + String(f.ivBand).replace('-', ' ') + ': shares');
    if (f.news) bits.push(f.news.spike ? 'news spike (' + slpNum(f.news.nvr, 1) + 'x volume' + (f.news.frn ? ', ' + f.news.frn + ' Register doc' + (f.news.frn === 1 ? '' : 's') : '') + ')' : f.news.frn ? f.news.frn + ' Register doc' + (f.news.frn === 1 ? '' : 's') + ', no news spike' : 'no news spike');
    // The strategy review pack (2026-12-02): the vehicle choice, the other
    // side held, the dip ladder step, the flow score (log only) and Macro's
    // high-yield read, each stamped at entry.
    if (t && t.vehicle) bits.push(t.vehicle);
    if (t && t.netted) bits.push('half size: the other side is held by ' + engName(t.netted.by));
    if (t && t.stepOf) bits.push('dip ladder buy ' + (t.step || '?') + ' of 3, adds to ' + t.stepOf);
    if (t && t.topUpOf) bits.push((t.slices ? 'top-up of one quarter to its size, adds to ' : 'monthly top-up to the full size, adds to ') + t.topUpOf);
    // The weekly parts (2027-01-11): whose shares these are.
    if (t && t.slices) bits.push('shares by quarter: ' + t.slices.map(function(x){ return Number(x || 0).toLocaleString('en-US'); }).join(' / '));
    if (t && t.flowVote) bits.push('flow score ' + t.flowVote.score + ' on ' + t.flowVote.n + ' reads (logged only)');
    if (t && t.hy) bits.push('high-yield spreads ' + slpNum(t.hy.oas, 2) + '% (' + slpPts(t.hy.chg20, 2) + ' in 20 sessions)');
    return bits.length ? '<div class="crd-dim">' + escapeHtml(bits.join(' · ')) + '</div>' : '';
  }
  function engOpenTable(e, d){
    var cols = [
      { label: 'Trade', cell: function(t){ return engRowExpand(t) + '<b>' + escapeHtml(t.symbol) + '</b> ' + engSideT(t) + '<div class="crd-dim eng-id">' + escapeHtml(t.tradeId || '') + '</div>' + engSharedHtml(t); }, sort: function(t){ return t.symbol; } },
      { label: 'Setup', cell: function(t){ return escapeHtml(engSetup(e, t.setup)) + '<div class="crd-dim">' + (e.core ? 'monthly target' : 'score ' + slpNum(t.score, 0)) + (t.trial ? ' · paper trial' : '') + (t.alloc && t.alloc.status !== 'new' ? ' · Allocator ' + (t.alloc.w === 0 ? 'would hold back' : slpNum(t.alloc.w, 2) + 'x') : '') + '</div>' + engFactsHtml(t); }, sort: function(t){ return t.setup; } },
      { label: 'Contract', cell: function(t){ return engContract(t) + '<div class="crd-dim">opened ' + escapeHtml(rglEt(t.entryDate)) + '</div>'; }, sort: function(t){ return Date.parse(t.entryDate) || 0; } },
      { label: 'In / now', num: true, cell: function(t){ return engMoney(t.contract && t.contract.mid) + ' → ' + engMoney(t.lastMid) + (t.fill && t.fill.basis === 'ask-bid' ? '<div class="crd-dim">booked: ask ' + engMoney(t.fill.entry) + (t.lastBid != null ? ' → bid ' + engMoney(t.lastBid) : '') + '</div>' : ''); }, sort: function(t){ return t.lastMid; } },
      { label: 'Result', num: true, cell: function(t){ return engPnl(t.optionPnlPct) + (t.markPnlPct != null && t.fill ? '<div class="crd-dim">at the mid ' + slpPts(t.markPnlPct, 1) + '%</div>' : '') + '<div class="crd-dim">best ' + slpPts(t.hiPct, 0) + '%, worst ' + slpPts(t.loPct, 0) + '%</div>'; }, sort: function(t){ return t.optionPnlPct; } },
      { label: 'At Webull', title: ENG_AT_WEBULL_TIP, cell: engAtWebullHtml, sort: engAtWebullSort },
      { label: 'Sessions', num: true, cell: function(t){ return String(t.sessions || 0) + (t.exits && t.exits.maxSessions ? '<span class="crd-dim"> of ' + t.exits.maxSessions + '</span>' : ''); }, sort: function(t){ return t.sessions || 0; } },
      { label: 'Chance', num: true, title: POP_TIP, cell: function(t){ return popCellHtml(t, true); }, sort: popSortOf },
      { label: 'Exp. gain', num: true, title: EG_TIP, cell: egCellHtml, sort: egSortOf },
      { label: 'Exit plan', cell: function(t){ return engExitPlan(t); }, nosort: true },
    ];
    return VIEWS.tableHtml(cols, e.open || [], { key: 'eng-open-' + e.id, empty: 'No open trades. New ones open at the 11:00 and 15:30 ET runs when a setup clears the bar.', detail: function(t){ return engRowDetail(t); } });
  }
  function engCandTable(e){
    var rows = e.candidates || [];
    if (!rows.length) return '<p class="hint">No setup scored near the bar at the latest run.</p>';
    var anySkipped = rows.some(function(c){ return c.skipped === 'price'; });
    return slpTable([['Stock'], ['Setup'], ['Score', 1], ['Why it scored', 'l'], ['What happened', 'l']], rows.map(function(c){
      var skipped = c.skipped === 'price';
      var res = (c.taken ? '<b class="sig-pos">Opened</b> ' + escapeHtml(c.tradeId || '') + (c.note ? '<div class="crd-dim">' + escapeHtml(c.note) + '</div>' : '') : escapeHtml(engCap(c.why || 'not taken'))) + (c.alloc && c.alloc.status !== 'new' ? '<div class="crd-dim">Allocator: ' + (c.alloc.status === 'closed' ? 'held back' : slpNum(c.alloc.w, 2) + 'x size') + '</div>' : '');
      return '<tr' + (skipped ? ' class="eng-row-skipped"' : '') + '><td><b>' + escapeHtml(c.symbol) + '</b> ' + (c.side !== 'put' && engSharesSetups(e).indexOf(engSetup(e, c.setup)) >= 0 ? engSideT({ contract: { structure: 'shares' } }) : engSide(c.side)) + '</td><td>' + escapeHtml(engSetup(e, c.setup)) + '</td><td class="num">' + (skipped ? '—' : slpNum(c.score, 0)) + '</td><td class="l">' + (skipped ? '<span class="crd-dim">Setup matched; not scored</span>' : escapeHtml((c.reasons || []).join('; '))) + '</td><td class="l">' + res + '</td></tr>';
    }).join('')) + (anySkipped ? '<p class="evb-note">Rows with no score matched a setup, but today’s price move ruled them out before scoring: the engine does not chase a move that already ran its way, and does not buy into one going against it. They are not traded and not tracked as shadow trades.</p>' : '');
  }
  // The Fundamentals rank's up side: shares since 2026-11-28 (the
  // quantamental pack), calls before or with ENGINES_FUN_SHARES off.
  function engRankUp(e, plural){
    var top = (e.setups || []).filter(function(s){ return s.key === 'rank-top'; })[0];
    var shr = top && top.instrument === 'shares';
    if (top && top.instrument === 'both') return plural ? 'calls (each with a shares twin)' : 'call with a shares twin';
    return shr ? (plural ? 'share trades' : 'share trade') : (plural ? 'calls' : 'call');
  }
  function engRankPutDown(e){
    return (e.setups || []).some(function(s){ return s.key === 'rank-bottom' && s.needDowntrend; });
  }
  // The share trades' session limit: the share setups' own when they all set
  // the same one (Fundamentals, 60), else the book's.
  function engShareSessions(e, sb){
    var own = (e.setups || []).filter(function(s){ return !s.retired && s.instrument === 'shares'; }).map(function(s){ return s.exits && s.exits.maxSessions; });
    return own.length && own.every(function(v){ return v != null && v === own[0]; }) ? own[0] : sb.maxSessions;
  }
  function engPct(v){ return Math.round((Number(v) || 0) * 100); }
  // Fundamentals: both ends of the standing rank.
  function engRankHtml(e){
    var rk = e.rank;
    if (!rk) return '';
    if (!rk.live) return '<p class="hint">Only ' + (rk.n || 0) + ' stocks could be ranked at the latest run (it takes ' + rk.minNames + '). No rank trades open or close until there are enough.</p>';
    var third = rk.keep, n = rk.n;
    var num0 = function(v){ return v == null ? '—' : slpNum(v, 0); };
    var row = function(r){
      var facts = r.facts || {}, bits = [];
      if (facts.epsYoy != null) bits.push('EPS ' + (facts.epsYoy >= 0 ? '+' : '') + slpNum(facts.epsYoy, 0) + '% on the year');
      if (facts.beats4 != null) bits.push(facts.beats4 + ' beats, ' + (facts.misses4 || 0) + ' misses in 4');
      if (facts.fwdPE != null && facts.groupPE != null) bits.push('P/E ' + slpNum(facts.fwdPE, 1) + ' vs ' + slpNum(facts.groupPE, 1) + ' for its group');
      var where = r.enter === 'call' ? engPill('Can open a ' + engRankUp(e), 'evb-s-pass') : r.enter === 'put' ? engPill(engRankPutDown(e) ? 'Can open a put in a downtrend' : 'Can open a put', 'evb-s-fail') : r.zone === 'top' ? '<span class="crd-dim">Top third: kept if held</span>' : r.zone === 'bottom' ? '<span class="crd-dim">Bottom third: kept if held</span>' : '<span class="crd-dim">Middle</span>';
      return '<tr' + (r.held ? ' class="eng-rank-held"' : '') + '><td class="num">' + r.rank + '</td><td><b>' + escapeHtml(r.symbol) + '</b>' + (r.held ? ' ' + (r.held === 'shares' ? '<span class="eng-side eng-shr">Shares</span>' : engSide(r.held)) + '<div class="crd-dim">held</div>' : '') + '</td><td class="num">' + slpNum(r.score, 1) + '</td><td class="num">' + num0(r.earn) + '</td><td class="num">' + num0(r.quality) + '</td><td class="num">' + num0(r.price) + '</td><td class="l">' + where + '</td><td class="l"><span class="crd-dim">' + escapeHtml(bits.join(' · ')) + '</span></td><td>' + escapeHtml(engDay(r.asOf)) + '</td></tr>';
    };
    var head = [['Rank', 1], ['Stock'], ['Overall', 1], ['Earnings power', 1], ['Quality', 1], ['Price', 1], ['Where it stands', 'l'], ['Behind the rank', 'l'], ['Ranked on']];
    var elsewhere = (rk.heldElsewhere || []).length ? '<h4 class="eng-rank-h">Held, outside the two ends</h4>' + slpTable(head, rk.heldElsewhere.map(row).join('')) : '';
    var w = e.rankWeights || { earn: 0.4, quality: 0.3, price: 0.3 };
    return '<p class="evb-note">' + n + ' covered stocks are ranked on earnings power (' + engPct(w.earn) + '%), quality (' + engPct(w.quality) + '%) and price (' + engPct(w.price) + '%). Every number is the stock’s place among the others, 0 to 100, so one outlier cannot dominate. New ' + engRankUp(e, true) + ' come from the best ' + rk.enter + ' and new puts from the worst ' + rk.enter + (engRankPutDown(e) ? ' (only while the stock is in a downtrend)' : '') + '; a holding is kept while it stays in its third (' + third + ' stocks at each end). A stock’s place is fixed until the month changes or it reports again.</p>' +
      '<h4 class="eng-rank-h">Best ' + rk.top.length + '</h4>' + slpTable(head, rk.top.map(row).join('')) +
      '<h4 class="eng-rank-h">Worst ' + rk.bottom.length + '</h4>' + slpTable(head, rk.bottom.map(row).join('')) + elsewhere;
  }
  function engNowHtml(e, d){
    var s = e.stats || {};
    // The same count as the All engines table (engSlotCell): what holds a
    // slot, then what rides outside the slots.
    var use = e.slotUse, beside = use ? engBesideSlots(use) : [], openUsd = use ? use.openUsd : s.openUsd;
    var kpis = slpKpis([
      ['Slots used', use ? use.used + ' of ' + e.slots + (beside.length ? '<small class="eng-kpi-sub">' + beside.join(' · ') + '</small>' : '') : (e.open || []).length + ' of ' + e.slots, 'Open trades that hold one of the engine’s slots. A share twin rides on its option trade, and a paper trial keeps its own slots, so both are listed beside the count'],
      ['Open result', '<span class="' + slpSign(openUsd) + '">' + engUsd(openUsd) + '</span>', 'Unrealized, every open trade of this engine (options, shares and paper trials), at each trade’s size, on the latest marks'],
      ['Closed trades', String(e.closedTotal || s.n || 0)],
      ['Win rate', engRate(s.winRate) + (engRange(s.winRange) ? '<small class="eng-kpi-sub">' + engRange(s.winRange) + '</small>' : '')],
      ['Average trade', engPnl(s.avg)],
      e.standing && e.rank ? ['Stocks ranked', String(e.rank.n || 0), 'Covered stocks in the standing rank at the latest run'] : ['Entry bar', e.bar ? String(e.bar.now) : '—', 'Its own 0 to 100 score a setup must reach'],
      ['Rules version', escapeHtml(e.rulesVersion || '—'), 'Goes up by one every time the engine’s rules change; stamped on each new trade'],
    ].concat(e.sharesStats ? [['Share trades', (e.sharesStats.open || 0) + ' open, ' + (e.sharesStats.n || 0) + ' closed' + (e.sharesStats.open ? '<small class="eng-kpi-sub ' + slpSign(e.sharesStats.openUsd) + '">' + engUsd(e.sharesStats.openUsd) + ' open</small>' : ''), 'Setups that buy stock instead of a call; scored apart from the options'], ['Shares average', engPnl(e.sharesStats.avg, 2), '% of the share price, after costs']] : []));
    return '<p class="evb-lead">' + escapeHtml(e.idea || '') + '</p>' +
      '<div class="eng-reads"><span class="eng-reads-lbl">Reads</span>' + (e.reads || []).map(function(r){ return '<span class="eng-chip">' + escapeHtml(r) + '</span>'; }).join('') + '</div>' +
      kpis +
      slpSection('eng-open', 'Open trades', engOpenTable(e, d)) +
      (e.standing && e.rank ? slpSection('eng-rank', 'The standing rank', engRankHtml(e)) : '') +
      slpSection('eng-cands', 'Latest run: what it looked at', (e.standing
        ? '<p class="evb-note">Every stock that could open a trade at the ' + escapeHtml(rglEt(d.runIso)) + ' run, best first, and why each was or was not opened. A stock with no free slot is simply looked at again next run. One held back by a learning rule is tracked as a shadow trade so its cost shows. The score here is the stock’s distance from the end of the rank (100 = the very top for a call, the very bottom for a put).</p>'
        : '<p class="evb-note">Every setup that scored near the bar at the ' + escapeHtml(rglEt(d.runIso)) + ' run, and why each was or was not opened. A setup held back by a learning rule or a size limit is tracked as a shadow trade so its cost shows.</p>') + engCandTable(e)) +
      slpSection('eng-rules', 'The rules', engRulesHtml(e, d));
  }
  function engClosedTable(e, d){
    var cols = [
      { label: 'Closed', cell: function(t){ return escapeHtml(engDay(t.exitDate)); }, sort: function(t){ return Date.parse(t.exitDate) || 0; } },
      { label: 'Trade', cell: function(t){ return '<b>' + escapeHtml(t.symbol) + '</b> ' + engSideT(t) + '<div class="crd-dim eng-id">' + escapeHtml(t.tradeId || '') + '</div>' + engSharedHtml(t); }, sort: function(t){ return t.symbol; } },
      { label: 'Setup', cell: function(t){ return escapeHtml(engSetup(e, t.setup)) + '<div class="crd-dim">score ' + slpNum(t.score, 0) + ' · rules ' + escapeHtml(t.rulesVersion || '—') + '</div>'; }, sort: function(t){ return t.setup; } },
      { label: 'Contract', cell: function(t){ return engContract(t) + '<div class="crd-dim">' + (t.fill && t.fill.basis === 'ask-bid' && t.fill.exit != null ? 'ask ' + engMoney(t.fill.entry) + ' → bid ' + engMoney(t.fill.exit) : engMoney(t.contract && t.contract.mid) + ' → ' + engMoney(t.exitMid)) + '</div>'; }, sort: function(t){ return t.contract && t.contract.expiry; } },
      { label: 'Result', num: true, cell: function(t){ return (t.outcome === 'void' ? '<span class="crd-dim">not counted</span>' : engPnl(t.optionPnlPct)) + '<div class="crd-dim">' + (t.sessions || 0) + (t.sessions === 1 ? ' session' : ' sessions') + '</div>'; }, sort: function(t){ return t.optionPnlPct; } },
      { label: 'At Webull', title: ENG_AT_WEBULL_TIP, cell: engAtWebullHtml, sort: engAtWebullSort },
      { label: 'Why it closed', cell: function(t){ return escapeHtml(engCap(t.statusLabel || t.status)); }, sort: function(t){ return t.status; } },
      { label: 'Market type', cell: function(t){ return escapeHtml(t.regime && t.regime.cell ? engCell(t.regime.cell) : '—'); }, sort: function(t){ return t.regime && t.regime.cell; } },
    ];
    return VIEWS.tableHtml(cols, e.closed || [], { key: 'eng-closed-' + e.id, tall: true, empty: 'No closed trades yet.' });
  }
  // Live against the history test, setup by setup (2026-11-17).
  var ENG_VS_READ = { 'no-history': ['Not in the history test', 'evb-s-collect'], 'too-early': ['Too early', 'evb-s-collect'], ahead: ['Ahead of the test', 'evb-s-pass'], 'in-line': ['In line with the test', 'evb-s-pass'], behind: ['Behind the test', 'evb-s-fail'] };
  function engVsHistHtml(e, d){
    var v = e.vsHistory; if (!v) return '';
    var rows = v.rows || [], lim = d.liveVsHistory || { minLive: 10, band: 5 };
    var inTest = !!(e.history && e.history.live);
    var lead = '<p class="evb-note">Each setup’s live paper record beside the same setup in the 2007 to 2026 history test, as the engine runs. Live counts the closed trades ' + (v.since ? 'since rules version ' + escapeHtml(v.since.v || '') + ' (' + escapeHtml(engDay(v.since.date)) + '), so trades made under older rules do not blur it' : 'since the engine started') + '. A setup is read once it has ' + lim.minLive + ' closed live trades: in line when its average is within ' + lim.band + ' points of the test, ahead or behind past that.' + (inTest ? '' : ' This engine is not in the long history test, so only its live side shows.') + '</p>';
    var offLbl = (e.fixesOff || []).map(function(id){ var f = (d.fixes || []).filter(function(x){ return x.id === id; })[0]; return f ? f.label : id; });
    if (offLbl.length) lead += '<p class="evb-note"><b>Switched off in Owner Settings:</b> ' + escapeHtml(offLbl.join('; ')) + '. The history test always runs with every fix on, so the setups these touch are compared against rules this engine is not using now.</p>';
    if (!rows.length) return lead + '<p class="hint">No setup has a trade yet.</p>';
    var caveat = false;
    var body = rows.map(function(r){
      var st = ENG_VS_READ[r.read] || ENG_VS_READ['too-early'], sh = r.instrument === 'shares', dp = sh ? 2 : 1;
      if (r.modelGain) caveat = true;
      var diff = r.diff == null ? '—' : '<span class="' + slpSign(r.diff) + '">' + (r.diff > 0 ? '+' : '') + Number(r.diff).toFixed(1) + ' pts</span>';
      return '<tr><td><b>' + escapeHtml(r.label) + '</b>' + (sh ? ' <span class="eng-side eng-shr">Shares</span>' : '') + (r.trial ? ENG_TRIAL_BADGE : '') + (r.modelGain ? '<div class="crd-dim">Test gain mostly from the price model *</div>' : '') + '</td>' +
        '<td class="num">' + (r.live.n || 0) + (r.live.open ? '<div class="crd-dim">' + r.live.open + ' open</div>' : '') + '</td><td class="num">' + engPnl(r.live.avg, dp) + '</td><td class="num">' + engRate(r.live.winRate) + '</td>' +
        '<td class="num">' + (r.history ? (r.history.n || 0) : '—') + '</td><td class="num">' + (r.history ? engPnl(r.history.avg, dp) : '—') + '</td><td class="num">' + (r.history ? engRate(r.history.winRate) : '—') + '</td>' +
        '<td class="num">' + diff + '</td><td>' + engPill(st[0] + (r.read === 'too-early' ? ' (' + (r.live.n || 0) + ' of ' + lim.minLive + ')' : ''), st[1]) + '</td></tr>';
    }).join('');
    var table = slpTable([['Setup'], ['Live trades', 1, 'Closed live trades under the current rules (and how many are open)'], ['Live average', 1, '% of the entry premium, or of the share price for share trades'], ['Live win rate', 1], ['Test trades', 1], ['Test average', 1], ['Test win rate', 1], ['Live minus test', 1, 'Live average less the test average, in percentage points'], ['Read']], body);
    var note = caveat ? '<p class="evb-note">* The test’s gain on these Macro setups came mostly from how it prices options, not from the funds moving the trade’s way. It reads volatility from past moves, which lags a shock, so options bought into a sudden move look cheaper there than they were. With volatility held flat, Macro as a whole went from +2.2% to −2.4% a trade in the replay, and the funds moved only 0.1% the trades’ way on average. Read their test number as unproven until the live record agrees.</p>' : '';
    return lead + table + note;
  }
  // The earnings straddle trial (2026-11-27): each straddle as one row, both
  // legs together, on the Earnings engine's record tab.
  function engStraddleHtml(x){
    var rows = (x.rows || []).map(function(r){
      var when = r.reportDate ? escapeHtml(r.reportDate) + (r.session === 'PM' ? ' after the close' : r.session === 'AM' ? ' before the open' : '') : '—';
      return '<tr><td class="l"><b>' + escapeHtml(r.symbol) + '</b><div class="crd-dim">' + (r.qty > 1 ? r.qty + ' × ' : '') + engStrike(r.strike) + ' call and put · ' + engExp(r.expiry) + '</div></td>' +
        '<td class="l">' + when + '</td>' +
        '<td class="num">' + (r.expectedPct == null ? '—' : Number(r.expectedPct).toFixed(1) + '%') + '</td><td class="num">' + (r.impliedPct == null ? '—' : Number(r.impliedPct).toFixed(1) + '%') + '</td>' +
        '<td class="num">' + (r.costUsd == null ? '—' : engUsdWord(Math.round(r.costUsd))) + '</td>' +
        '<td class="num">' + (r.open ? '<span class="crd-dim">open, sells ' + escapeHtml(r.sellOn || '') + '</span>' : engUsd(r.usd) + '<div class="crd-dim">' + engPnl(r.pct) + (r.moveAtExitPct != null ? ' · stock ' + (r.moveAtExitPct > 0 ? '+' : '') + Number(r.moveAtExitPct).toFixed(1) + '%' : '') + '</div>') + '</td></tr>';
    }).join('');
    var lead = '<p class="evb-note">Unproven, on paper to prove itself' + (x.on === false ? ' (switched off in Owner Settings: opens nothing new, open ones are still sold on schedule)' : '') + '. At the 15:30 ET run before a report whose time is known, when a stock’s last 8 report-day moves average at least ' + x.cheapX + ' times the move its at-the-money straddle prices, it buys the call and the put at that strike, about the risk budget for the pair, and sells both at the 11:00 ET run on the reaction day. No stop or target; at most ' + x.perDay + ' a day and ' + x.slots + ' open. Each leg is also a row in the closed trades below and a Webull order (ERN, IDs end in -ST); one leg always loses, so judge the pair here. In the 26 November event study the cheap side made +44% a straddle over 99 prints since 2011 (four stocks with real pre-report implied moves) and the rich side lost 26%.</p>';
    var kpis = '<p class="evb-note"><b>' + (x.closed || 0) + '</b> closed (' + (x.wins || 0) + ' made money) · <b>' + (x.open || 0) + '</b> open · ' + engUsd(x.usd) + ' in all' + (x.pct != null ? ' (' + engPnl(x.pct) + ' of premium)' : '') + '</p>';
    if (!rows) return lead + kpis + '<p class="hint">No straddle yet. Most reports price options rich, so expect a few a season.</p>';
    return lead + kpis + slpTable([['Straddle', 'l'], ['Report', 'l'], ['Past moves', 1, 'Average of the last 8 report-day moves (close to close)'], ['Priced', 1, 'The straddle’s price over the stock price when bought'], ['Paid', 1, 'Both legs at the ask'], ['Result', 1, 'Both legs sold at the bid']], rows);
  }
  function engRecordHtml(e, d){
    var s = e.stats || {};
    var arch = s.archived && s.archived.n ? '<p class="evb-note">' + s.archived.n + ' older trades are folded into totals (' + s.archived.wins + ' wins, ' + s.archived.losses + ' losses, ' + engUsd(s.archived.sumUsd) + ' at their sizes) and are not in the tables below.</p>' : '';
    var more = (e.closedTotal || 0) > (e.closed || []).length ? '<p class="evb-note">Showing the newest ' + (e.closed || []).length + ' of ' + e.closedTotal + ' closed trades. The Export menu has the full record.</p>' : '';
    return '<p class="evb-lead">This record belongs to ' + escapeHtml(e.name) + ' only. It is kept apart from the Top Picks Track Record and from every other engine. Results are modeled from option marks at each run, like the Top Picks record; the Webull paper tab shows what the paper account actually filled.</p>' +
      engGapNote((e.open || []).concat(e.closed || [])) +
      engStatKpis(s, [['Largest drop', s.maxDrawdownUsd ? '−$' + Number(s.maxDrawdownUsd).toLocaleString('en-US') : '—', 'Largest fall from a peak of the running total']]) +
      engCurveHtml(s.curve, e.name + ' running total in dollars') +
      (e.sharesStats ? slpSection('eng-shares', 'Share trades', '<p class="evb-note">Setups that buy stock instead of a call, scored on their own: results are % of the share price after 0.1% costs, so they are never mixed into the option win rate and average above. The closed-trades table below lists both kinds (the Shares badge marks these).' + (e.sharesStats.archived && e.sharesStats.archived.n ? ' ' + e.sharesStats.archived.n + ' older share trades are folded into totals.' : '') + '</p>' +
        engShareKpis(e.sharesStats, [['Open now', (e.sharesStats.open || 0) + ' (' + engUsd(e.sharesStats.openUsd) + ')', 'Unrealized on the latest prices'], ['Largest drop', e.sharesStats.maxDrawdownUsd ? '−$' + Number(e.sharesStats.maxDrawdownUsd).toLocaleString('en-US') : '—']]) +
        engCurveHtml(e.sharesStats.curve, e.name + ' share trades, running total in dollars') +
        ((e.sharesStats.bySetup || []).length ? engDetails('Share trades by setup', engSplitTable(e.sharesStats.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, true)) : '')) : '') +
      (e.trialStats ? slpSection('eng-trials', 'Paper trials', '<p class="evb-note">Unproven setups on paper, added to see how they do live. They buy stock (the earnings straddle buys a call and a put), use their own slots, teach the engine nothing and are scored here on their own, never mixed into the engine’s numbers above. In the history test their edge over random entries held for the same number of sessions was small, so read this record as the real test.</p>' +
        engShareKpis(e.trialStats, [['Open now', (e.trialStats.open || 0) + ' (' + engUsd(e.trialStats.openUsd) + ')', 'Unrealized on the latest prices'], ['Largest drop', e.trialStats.maxDrawdownUsd ? '−$' + Number(e.trialStats.maxDrawdownUsd).toLocaleString('en-US') : '—']]) +
        engCurveHtml(e.trialStats.curve, e.name + ' paper trials, running total in dollars') +
        ((e.trialStats.bySetup || []).length ? engDetails('Paper trials by setup', engSplitTable(e.trialStats.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, true)) : '')) : '') +
      (e.id === 'earnings' && d.straddles && !d.straddles.error ? slpSection('eng-straddles', 'Earnings straddles (paper trial)', engStraddleHtml(d.straddles)) : '') +
      (e.vsHistory ? slpSection('eng-vs-hist', 'Live against the history test', engVsHistHtml(e, d)) : '') +
      (e.sizing ? slpSection('eng-sizing', 'Conviction size against flat size', engSizingHtml(e.sizing, d)) : '') +
      slpSection('eng-closed', 'Closed trades', arch + more + engClosedTable(e, d)) +
      slpSection('eng-splits', 'Scorecard', '<p class="evb-note">The same record cut different ways. A split with a handful of trades says very little.</p>' +
        engDetails('By setup', engSplitTable(s.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }), true) +
        engDetails('By market type', engSplitTable(s.byCell, 'Market type', function(r){ return engCell(r.key); })) +
        engDetails('By macro environment', engEnvTables(s.byEnv) || '<p class="hint">No closed trades yet.</p>') +
        engDetails('By score', engSplitTable(s.byScore, 'Score band')) +
        engDetails('By side', engSplitTable(s.bySide, 'Side', function(r){ return engCap(r.key); })) +
        engDetails('By exit', engSplitTable(s.byExit, 'Why it closed', function(r){ return engExitLabel(d, r.key); })) +
        engDetails('By rules version', engSplitTable(s.byVersion, 'Rules version')) +
        engDetails('By year', engSplitTable(s.byYear, 'Year')));
  }
  // Conviction sizing against flat risk sizing (2026-11-19): the same closed
  // trades, in dollars, at the size taken and at the flat size.
  function engSizingHtml(z, d){
    z = z || {};
    var o = z.options || {}, sh = z.shares || {};
    var lead = '<p class="evb-note">Since 19 November 2026 each trade records two sizes: the flat risk size (about the risk budget at the stop) and the size taken after the conviction multiplier. Both lines below are the same closed trades, so the gap is what conviction sizing added or cost. ' + (z.open ? z.open + ' open trades carry both sizes. ' : '') + 'Results in % do not change with size.</p>';
    if (!(o.n || sh.n)) return lead + '<p class="hint">No closed trade with both sizes yet.</p>';
    var row = function(label, x){ return x && x.n ? '<tr><td>' + label + '</td><td class="num">' + x.n + '</td><td class="num ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</td><td class="num ' + slpSign(x.flatUsd) + '">' + engUsd(x.flatUsd) + '</td><td class="num ' + slpSign(x.usd - x.flatUsd) + '">' + engUsd(x.usd - x.flatUsd) + '</td><td class="num">' + (x.bigger || 0) + ' / ' + (x.smaller || 0) + '</td></tr>' : ''; };
    return lead + slpTable([['Trades'], ['Closed', 1], ['At the size taken', 1], ['At the flat size', 1], ['Difference', 1], ['Sized up / down', 1, 'Trades the multiplier sized above and below the flat size']], row('Options', o) + row('Shares', sh)) + engSizeBucketsHtml(z.buckets);
  }
  // Does the engine size well on its own? (2026-11-20.) The same closed
  // risk-sized trades split by the conviction multiplier and, for options, by
  // the contracts bought: if the sized-up trades do better than the sized-down
  // ones over many trades, the engine's sizing is adding something.
  var ENG_SIZE_READ = {
    helps: 'Sized-up trades are doing better than sized-down ones so far',
    hurts: 'Sized-up trades are doing worse than sized-down ones so far',
    even: 'Sized-up and sized-down trades are doing about the same so far'
  };
  function engSizeBucketsHtml(b){
    if (!b) return '';
    var z = engRisk(), cap = (z && z.maxQty) || 200;
    var bandRow = function(x){ return '<tr><td>' + escapeHtml(x.label) + '</td><td class="num">' + (x.n || 0) + '</td><td class="num">' + (x.n ? slpNum(x.winRate, 0) + '%' : '—') + '</td><td class="num">' + engPnl(x.avg) + '</td><td class="num ' + slpSign(x.usd) + '">' + (x.n ? engUsd(x.usd) : '—') + '</td><td class="num">' + (x.avgMult != null && x.n ? slpNum(x.avgMult, 2) + 'x' : '—') + '</td></tr>'; };
    var head = [['Group'], ['Closed', 1], ['Won', 1], ['Average', 1, 'Average result in % of the entry premium (shares: of the share price); size does not change it'], ['Dollars', 1], ['Average multiplier', 1]];
    var readLine = function(r, what){
      if (!r) return '';
      if (r.state === 'too-few') return '<p class="hint">' + what + ': too few closed trades to tell yet. A read needs ' + r.need + ' closed trades both sized up and sized down (' + r.up + ' and ' + r.down + ' so far).</p>';
      return '<p class="evb-note"><b>' + what + ':</b> ' + escapeHtml(ENG_SIZE_READ[r.state] || '') + ' (' + (r.gap > 0 ? '+' : '') + slpNum(r.gap, 1) + ' points a trade, ' + r.up + ' sized up against ' + r.down + ' sized down).</p>';
    };
    var o = b.options || {}, sh = b.shares || {};
    var multTable = function(x){ return (x.bands || []).some(function(y){ return y.n; }) ? slpTable(head, (x.bands || []).map(bandRow).join('')) : ''; };
    var qtyRows = (b.byQty || []).map(function(x){ return bandRow({ label: x.label + ' contracts', n: x.n, winRate: x.winRate, avg: x.avg, usd: x.usd, avgMult: x.avgMult }); }).join('');
    var c = b.capped || {};
    var capNote = c.recorded ? ' Of ' + c.recorded + ' closed option trades that record it, the ' + cap + '-contract cap set the size of ' + (c.options ? c.options : 'none') + '.' : '';
    return '<h4 class="eng-rank-h">Does bigger size do better?</h4>' +
      '<p class="evb-note">Since 23 November 2026 an engine option trade can buy 1 to ' + cap + ' contracts, at most ' + engUsdWord((z && z.maxPremiumUsd) || 200000) + ' of premium (1 to 25 from 20 November, 1 to 10 before), so the risk budget and the conviction multiplier, not the cap, set most sizes. If the engine sizes well, its sized-up trades should do better than its sized-down ones over many trades. The contract count also moves with the option’s price, so the multiplier groups are the fairer test.' + capNote + ' Labeled tests are left out.</p>' +
      readLine(o.read, 'Options') + multTable(o) +
      (qtyRows && (b.byQty || []).some(function(x){ return x.n; }) ? engDetails('Options by contracts bought', slpTable(head, qtyRows)) : '') +
      ((sh.bands || []).some(function(y){ return y.n; }) ? engDetails('Share trades by multiplier', readLine(sh.read, 'Shares') + multTable(sh)) : '');
  }
  // Measure-only learning (strategy review pack, 2026-12-02): what the
  // learning rules would have done, run on a copy and never applied.
  function engLearnWouldHtml(e){
    var L = e.learning || {}, w = L.would;
    if (!L.measureOnly || !w) return '';
    var bits = [];
    bits.push('entry bar ' + (w.bar != null ? w.bar : '—') + (e.bar ? ' (it trades at ' + e.bar.now + ')' : ''));
    if (w.paused) bits.push('paused' + (w.paused.until ? ' until ' + engDay(w.paused.until) : ''));
    if ((w.muted || []).length) bits.push('setups muted: ' + w.muted.join(', '));
    if ((w.cells || []).length) bits.push('standing down in ' + w.cells.map(engCell).join(', '));
    var log = (w.log || []).length ? slpTable([['Date'], ['What it would change', 'l']], w.log.map(function(c){ return '<tr><td>' + escapeHtml(engDay(c.date)) + '</td><td class="l">' + escapeHtml(c.text || '') + '</td></tr>'; }).join('')) : '<p class="hint">Nothing it would have changed yet' + (w.since ? ' since ' + escapeHtml(engDay(w.since)) : '') + '.</p>';
    return '<div class="eng-would">' + '<p class="evb-note">' + engPill('Measure only', 'evb-s-collect') + ' Since 2 December 2026 learning only records what it would do: the engine trades at its base bar with every setup on. On the 2007-2026 history test learning cost about $78,000 over 20 years; the loser brake and the Allocator still hold back losing setups. Owner Settings → Engine learning is measure-only puts it back. What it would do now: ' + escapeHtml(bits.join('; ')) + '.</p>' + log + '</div>';
  }
  // A rule card (lib/engines/rule-cards.mjs): what the change was expected to
  // do, written before its results were in, and when it is decided.
  function engRuleCard(c){
    if (!c) return '';
    if (c.missing) return '<div class="crd-dim">No expected effect was written down for this rule.</div>';
    var num = function(v){ return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Number(v)); };
    return '<div class="crd-dim">Expected: ' + num(c.expected) + ' ' + escapeHtml(c.unit || '') + ' (' + escapeHtml(c.measure || '') + '). Smallest that matters: ' + num(c.smallest) + '. ' +
      (c.decided ? 'Decided ' + escapeHtml(engDay(c.decided.date)) + ': ' + escapeHtml(c.decided.verdict) + '. ' + escapeHtml(c.decided.read || '') : 'Decided by ' + escapeHtml(engDay(c.decide)) + '.') + ' Basis: ' + escapeHtml(c.basis || '') + (c.due ? ' ' + engPill('Decision due', 'evb-s-unclear') : '') + '</div>';
  }
  function engLearnHtml(e, d){
    var setups = slpTable([['Setup'], ['How it triggers', 'l'], ['State'], ['Real trades', 1], ['Real average', 1], ['Shadow trades', 1], ['Shadow average', 1]], (e.setups || []).map(function(s){
      var st = ENG_STATE[s.state] || ENG_STATE.trading;
      var x = (s.exitsAll ? '<div class="crd-dim">Own exits: ' + escapeHtml(engExitsText(s.exitsAll)) + '</div>' : '') + (s.contract ? '<div class="crd-dim">Own contract: about ' + slpNum(s.contract.delta, 2) + ' delta, ' + s.contract.dteMin + ' to ' + s.contract.dteMax + ' days (ideal ' + s.contract.dteIdeal + ')</div>' : '');
      // Share results (% of the price) sit under the option ones, never mixed.
      var sub = function(b){ return b && b.n ? '<div class="crd-dim">shares: ' + b.n + '</div>' : ''; }, subAvg = function(b){ return b && b.n ? '<div class="crd-dim">shares: ' + engPnl(b.avg, 2) + '</div>' : ''; };
      var notes = (s.test ? '<div class="crd-dim">A labeled test, own record line</div>' : '') + ((s.retiredSides || []).indexOf('put') >= 0 && !s.retired ? '<div class="crd-dim">Its put side is retired</div>' : '') + (s.crashStand ? '<div class="crd-dim">Stands aside after a 7%+ one-day drop in the prior five sessions</div>' : '');
      return '<tr><td><b>' + escapeHtml(s.label) + '</b>' + engInstBadge(s) + (s.test ? ' <span class="eng-side eng-test">Test</span>' : '') + (s.trial && !s.retired ? ENG_TRIAL_BADGE : '') + (s.startsOnShadow ? '<div class="crd-dim">Started on shadow</div>' : '') + notes + '</td><td class="l">' + escapeHtml(s.how || '') + x + '</td><td>' + engPill(st[0], st[1]) + (s.since ? '<div class="crd-dim">since ' + escapeHtml(engDay(s.since)) + '</div>' : '') + '</td><td class="num">' + ((s.real && s.real.n) || 0) + sub(s.realShares) + '</td><td class="num">' + engPnl(s.real && s.real.avg) + subAvg(s.realShares) + '</td><td class="num">' + ((s.shadow && s.shadow.n) || 0) + sub(s.shadowShares) + '</td><td class="num">' + engPnl(s.shadow && s.shadow.avg) + subAvg(s.shadowShares) + '</td></tr>';
    }).join(''));
    var log = (e.learning && e.learning.log) || [];
    var logHtml = log.length ? slpTable([['Date'], ['Rules version'], ['What changed', 'l']], log.map(function(c){ return '<tr><td>' + escapeHtml(engDay(c.date)) + '</td><td>' + escapeHtml(c.v || '') + '</td><td class="l">' + escapeHtml(c.text || '') + '</td></tr>'; }).join('')) : '<p class="hint">No changes since the engine started.</p>';
    var sh = e.shadow || {}, ss = sh.stats || {};
    var shOpen = (sh.open || []).length ? slpTable([['Stock'], ['Setup'], ['Contract', 'l'], ['Tracked since'], ['Result so far', 1], ['Why it is a shadow', 'l']], sh.open.map(function(t){ return '<tr><td><b>' + escapeHtml(t.symbol) + '</b> ' + engSideT(t) + '</td><td>' + escapeHtml(engSetup(e, t.setup)) + '</td><td class="l">' + engContract(t) + '</td><td>' + escapeHtml(engDay(t.entryDate)) + '</td><td class="num">' + engPnl(t.optionPnlPct) + '</td><td class="l">' + escapeHtml(engCap(t.why || '')) + '</td></tr>'; }).join('')) : '<p class="hint">No open shadow trades.</p>';
    var shClosed = (sh.closed || []).length ? slpTable([['Closed'], ['Stock'], ['Setup'], ['Result', 1], ['Why it closed', 'l'], ['Why it was a shadow', 'l']], sh.closed.map(function(t){ return '<tr><td>' + escapeHtml(engDay(t.exitDate)) + '</td><td><b>' + escapeHtml(t.symbol) + '</b> ' + engSideT(t) + '</td><td>' + escapeHtml(engSetup(e, t.setup)) + '</td><td class="num">' + engPnl(t.optionPnlPct) + '</td><td class="l">' + escapeHtml(engExitLabel(d, t.status)) + '</td><td class="l">' + escapeHtml(engCap(t.shadowWhy || '')) + '</td></tr>'; }).join('')) : '';
    return '<p class="evb-lead">' + escapeHtml(e.name) + ' checks its own results and tightens itself, inside fixed limits and with no AI. It can pause after a losing streak, mute a setup whose whole record is clearly losing, stand down in a market type that keeps losing, and move its entry bar between ' + (e.bar ? e.bar.min + ' and ' + e.bar.max : 'its limits') + '. Each of those needs a result unlikely to be luck. A muted setup keeps running as shadow trades and comes back when 40 or more of them clearly win. Learning can only restrict the engine: it never adds size, slots, setups or data, and never touches Top Picks.</p>' +
      (e.standing ? '<p class="evb-note">This engine enters by rank, so its entry bar never decides a trade. The pause, the setup mute and the market-type stand-down still apply.</p>' : '') +
      engLearnWouldHtml(e) +
      (e.rules && (e.rules.steps || []).length ? '<p class="evb-note"><b>Rules changed by hand</b> (each one is also a line in the change log, so the record splits there):</p><ul class="eng-notes eng-rules-steps">' + e.rules.steps.map(function(r){ return '<li><b>Rules ' + r.n + '</b>, ' + escapeHtml(engDay(r.date)) + ': ' + escapeHtml(r.note || '') + engRuleCard(r.card) + '</li>'; }).join('') + '</ul>' : '') +
      slpKpis([
        ['Entry bar now', e.bar ? String(e.bar.now) : '—', e.bar ? 'Started at ' + e.bar.base + '; limits ' + e.bar.min + ' to ' + e.bar.max : ''],
        ['Rules version', escapeHtml(e.rulesVersion || '—')],
        ['Changes made', String(e.learning && e.learning.changes != null ? e.learning.changes : log.length), 'Every time the engine changed its own rules; the log below keeps the newest 20'],
        ['Shadow trades', (sh.open || []).length + ' open, ' + (ss.n || 0) + ' closed'],
        ['Shadow average', engPnl(ss.avg), 'Average result of the setups it saw and did not take'],
      ]) +
      '<p class="eng-status-line">' + engStatusPills(e, d) + '</p>' +
      slpSection('eng-setups', 'Setups', '<p class="evb-note">A setup that starts on shadow lost money in both halves of the first history test. It is tracked from day one and starts trading only when 40 or more shadow trades average +5% or better.</p>' + setups) +
      slpSection('eng-log', 'Change log', logHtml) +
      slpSection('eng-shadow', 'Shadow trades', '<p class="evb-note">Setups the engine saw and did not buy: a muted or shadow-start setup, a score under the bar, a market type it is standing down in, or no free slot. They are priced like real trades and never reach the paper account. They are how a muted setup earns its way back, and they show what each limit costs.</p>' + shOpen + (shClosed ? engDetails('Closed shadow trades (' + (sh.closed || []).length + ' newest)', shClosed) : ''));
  }
  function engHistKpis(h){
    var c = h.control;
    return engStatKpis(h, [
      ['Trades a year', slpNum(h.perYear, 0)],
      ['Largest drop', h.maxDrawdownUsd ? '−$' + Number(h.maxDrawdownUsd).toLocaleString('en-US') : '—'],
      ['Random entries', c ? engPnl(c.avg) : '—', c ? 'Average of ' + c.books + ' books that bought the same kind of contract on random days in the same names, with the same exits and costs' : 'Needs 20 or more trades'],
      ['Beat random', c ? c.beat + '%<small class="eng-kpi-sub">of ' + c.books + ' books</small>' : '—', 'Share of the random books this engine did better than'],
    ]);
  }
  function engHistoryHtml(e, d){
    var H = e.history, R = d.research;
    var notes = R && R.notes && R.notes.length ? '<ul class="eng-notes">' + R.notes.map(function(n){ return '<li>' + escapeHtml(n) + '</li>'; }).join('') + '</ul>' : '';
    var replay = e.replay && (e.replay.raw || e.replay.held) ? (function(){
      var rows = [['Every setup', e.replay.raw], ['Shadow-start setups held back', e.replay.held]].filter(function(r){ return r[1]; });
      return slpSection('eng-replay', 'Recent replay', '<p class="evb-note">The same rule code replayed over the bars the build holds' + (d.replay && d.replay.from ? ' (' + escapeHtml(engDay(d.replay.from)) + ' to ' + escapeHtml(engDay(d.replay.to)) + ')' : '') + ', with real report dates, modeled option prices and costs. Refreshed once a day. It is a short window, so read it as a check that the rules still behave, not as a forecast.</p>' +
        slpTable([['Version'], ['Trades', 1], ['Win rate', 1], ['Average', 1], ['Median', 1], ['Dollars', 1, engSizeTip()], ['Random entries', 1], ['Beat random', 1]], rows.map(function(r){ var x = r[1], c = x.control; return '<tr><td>' + r[0] + '</td><td class="num">' + (x.n || 0) + '</td><td class="num">' + engRate(x.winRate) + '</td><td class="num">' + engPnl(x.avg) + '</td><td class="num">' + engPnl(x.median) + '</td><td class="num ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</td><td class="num">' + (c ? engPnl(c.avg) : '—') + '</td><td class="num">' + (c ? c.beat + '%' : '—') + '</td></tr>'; }).join('')) +
        (e.replay.held && e.replay.held.bySetup && e.replay.held.bySetup.length ? engDetails('By setup (shadow-start setups held back)', engSplitTable(e.replay.held.bySetup, 'Setup', function(r){ return engSetup(e, r.key); })) : ''));
    })() : (d.replay && (d.replay.error || d.replay.skipped) ? '<p class="evb-note">The recent replay did not run at the last build' + (d.replay.skipped ? ' (' + escapeHtml(d.replay.skipped) + ')' : '') + '.</p>' : '');
    var has = H && (H.live || H.held || H.raw);
    if (!has){
      var why = e.forwardWhy ? e.forwardWhy : e.test === 'forward' ? 'This engine reads option flow, short interest and borrow, which have no stored history. It cannot be replayed on old data, so it is judged forward only: its paper record and its shadow trades are the test.' : e.test === 'replay' ? 'This engine needs each company’s report dates and EPS, which live in the private store, so it is not in the long history test. Every build replays it over the bars it holds instead.' : 'No long history test is on file for this engine yet.';
      return '<p class="evb-lead">' + why + '</p>' + replay + (notes ? slpSection('eng-hist-notes', 'What the test cannot see', notes) : '');
    }
    var sel = H[engState.hist] ? engState.hist : (H.live ? 'live' : H.held ? 'held' : 'raw');
    var h = H[sel];
    // Shares only in this version (no option trades): the share trades are the test.
    var shrOnly = !(h.n > 0) && !!(h.shares && h.shares.n), hm = shrOnly ? h.shares : h;
    var pick = '<div class="eng-seg" role="group" aria-label="History test version">' + ENG_HIST.filter(function(o){ return H[o[0]]; }).map(function(o){ return '<button type="button" class="eng-seg-btn' + (o[0] === sel ? ' is-on' : '') + '" data-eng-hist="' + o[0] + '" title="' + escapeHtml(o[2]) + '">' + escapeHtml(o[1]) + '</button>'; }).join('') + '</div>';
    var what = ENG_HIST.filter(function(o){ return o[0] === sel; })[0];
    var cmp = slpTable([['Version'], ['Trades', 1], ['Win rate', 1], ['Average', 1], ['Dollars', 1, engSizeTip()], ['Largest drop', 1, 'Largest fall from a peak of the running total in dollars'], ['Random entries', 1, 'Average trade of books that bought the same kind of contract on random days'], ['Beat random', 1, 'Share of the random books this version did better than']], ENG_HIST.filter(function(o){ return H[o[0]]; }).map(function(o){ var x = H[o[0]], so = !(x.n > 0) && x.shares && x.shares.n; if (so) x = x.shares; var c = x.control; return '<tr><td>' + escapeHtml(o[1]) + '<div class="crd-dim">' + escapeHtml(o[3]) + (so ? ' · share trades' : '') + '</div></td><td class="num">' + (x.n || 0) + '</td><td class="num">' + engRate(x.winRate) + '</td><td class="num">' + engPnl(x.avg) + '</td><td class="num ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</td><td class="num">' + (x.maxDrawdownUsd ? '−$' + Number(x.maxDrawdownUsd).toLocaleString('en-US') : '—') + '</td><td class="num">' + (c ? engPnl(c.avg) : '—') + '</td><td class="num">' + (c ? c.beat + '%' : '—') + '</td></tr>'; }).join('')) +
      (H.live && H.held ? (function(){ var so = !(H.held.n > 0) && !(H.live.n > 0) && H.held.shares && H.live.shares, a = so ? H.held.shares : H.held, b = so ? H.live.shares : H.live; return '<p class="evb-note">What learning changed in this history' + (so ? ' (share trades)' : '') + ': trades ' + (a.n || 0) + ' to ' + (b.n || 0) + ', average trade ' + slpPts(a.avg, 1) + '% to ' + slpPts(b.avg, 1) + '%, largest drop $' + Number(a.maxDrawdownUsd || 0).toLocaleString('en-US') + ' to $' + Number(b.maxDrawdownUsd || 0).toLocaleString('en-US') + '. The learning rules can only hold the engine back, so read them as risk control, not as an edge.</p>'; })() : '');
    return '<p class="evb-lead">The engine’s rules replayed day by day over ' + (R && R.data ? escapeHtml(engDay(R.data.from)) + ' to ' + escapeHtml(engDay(R.data.to)) + ' (' + R.data.names + ' names)' : 'the long history') + ', with modeled option prices and 3.5% of premium taken as costs on every round trip. It answers how the idea behaved in different markets. It is not a forecast, and nothing here shows a reliable profit after costs.</p>' +
      slpSection('eng-hist-cmp', 'Three versions of the same test', cmp) +
      pick + '<p class="evb-note">' + escapeHtml(what ? what[2] : '') + (h.changes ? ' The learning rules made ' + h.changes + ' changes over the test and ended on version ' + escapeHtml(h.rulesVersion || '') + ' with the bar at ' + h.bar + '.' : '') + '</p>' +
      (shrOnly ? '<p class="evb-note">This engine bought only shares in this version of the test, so the tables below are its share trades: % of the share price after 0.1% costs a round trip, against random share lots with the same stock exits.</p>' +
        engShareKpis(h.shares, [['Random entries', h.shares.control ? engPnl(h.shares.control.avg, 2) : '—', h.shares.control ? 'Average of ' + h.shares.control.books + ' books of random share lots' : 'Needs 20 or more trades'], ['Beat random', h.shares.control ? h.shares.control.beat + '%' : '—']])
        : engHistKpis(h)) +
      engCurveHtml(hm.curve, e.name + ' history test running total in dollars') +
      (!shrOnly && h.shares && h.shares.n ? slpSection('eng-hist-shares', 'Share trades in this test', '<p class="evb-note">The setups that buy stock instead of a call, replayed at the open and close prices with 0.1% costs a round trip and scored on their own (% of the share price). Their random books buy share lots on random days with the same stock exits, held no longer than the real trade drawn beside it.</p>' +
        engShareKpis(h.shares, [['Random entries', h.shares.control ? engPnl(h.shares.control.avg, 2) : '—', h.shares.control ? 'Average of ' + h.shares.control.books + ' books of random share lots' : 'Needs 20 or more trades'], ['Beat random', h.shares.control ? h.shares.control.beat + '%' : '—']]) +
        engDetails('Share trades by setup', engSplitTable(h.shares.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, true), true) +
        engDetails('Share trades by time period', engSplitTable(h.shares.byWindow, 'Period', null, true)) +
        engDetails('Share trades by market type', engSplitTable(h.shares.byCell, 'Market type', function(r){ return engCell(r.key); }, true))) : '') +
      (h.trials && h.trials.n ? slpSection('eng-hist-trials', 'Paper trials in this test', '<p class="evb-note">Unproven setups that run on paper beside the engine, scored on their own. Their random books buy the same lot on random days and hold it no longer than the real trade drawn beside it, with the same exits, so a setup that sells after a few sessions is compared with a few sessions of random holding. The edge over those books is small; the live record is the real test.</p>' +
        engShareKpis(h.trials, [['Random entries', h.trials.control ? engPnl(h.trials.control.avg, 2) : '—', h.trials.control ? 'Average of ' + h.trials.control.books + ' books of random share lots, matched hold' : 'Needs 20 or more trades'], ['Beat random', h.trials.control ? h.trials.control.beat + '%' : '—']]) +
        engDetails('Paper trials by setup', engSplitTable(h.trials.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, true), true) +
        engDetails('Paper trials by time period', engSplitTable(h.trials.byWindow, 'Period', null, true))) : '') +
      slpSection('eng-hist-windows', 'By time period', engSplitTable(hm.byWindow, 'Period', null, shrOnly)) +
      slpSection('eng-hist-cells', 'By market type', '<p class="evb-note">The Regime Lab label on the day each trade opened: the trend of the market and whether volatility was calm or stressed.</p>' + engSplitTable(hm.byCell, 'Market type', function(r){ return engCell(r.key); }, shrOnly)) +
      slpSection('eng-hist-env', 'By macro environment', '<p class="evb-note">What the economy looked like when each trade opened, using only numbers that were public that day.</p>' + (engEnvTables(hm.byEnv, shrOnly) || '<p class="hint">No macro labels in this run.</p>')) +
      slpSection('eng-hist-more', 'More cuts',
        engDetails('By setup', engSplitTable(hm.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, shrOnly), true) +
        (shrOnly ? '' : engDetails('By score', engSplitTable(h.byScore, 'Score band')) +
        engDetails('By side', engSplitTable(h.bySide, 'Side', function(r){ return engCap(r.key); }))) +
        engDetails('By exit', engSplitTable(hm.byExit, 'Why it closed', function(r){ return engExitLabel(d, r.key); }, shrOnly)) +
        engDetails('By year', engSplitTable(hm.byYear, 'Year', null, shrOnly)) +
        (h.log && h.log.length ? engDetails('Changes the learning rules made (newest)', slpTable([['Date'], ['Rules version'], ['What changed', 'l']], h.log.map(function(c){ return '<tr><td>' + escapeHtml(engDay(c.date)) + '</td><td>' + escapeHtml(c.v || '') + '</td><td class="l">' + escapeHtml(c.text || '') + '</td></tr>'; }).join(''))) : '')) +
      replay +
      (notes ? slpSection('eng-hist-notes', 'What the test cannot see', notes) : '');
  }

  // ---- Core engines (Trend follower, Momentum basket; 2026-11-17) ------------
  function engMonth(m){ var x = /^(\\d{4})-(\\d{2})/.exec(String(m || '')); return x ? ENG_MONTHS[+x[2] - 1] + ' ' + x[1] : '—'; }
  function engCoreRulesHtml(e){
    var trend = e.id === 'trend';
    if (e.id === 'rotation') return '<ul class="eng-rules">' +
      '<li><b>What it holds.</b> Up to three of ten funds (' + escapeHtml((e.funds || []).join(', ')) + '): the three with the biggest average rise over the last 3, 6 and 12 months, each only while it closed the month above its 10-month average and rose more than T-bills over 12 months. A place that fails either check stays in T-bills (cash). About $' + Number(e.lotUsd || 0).toLocaleString('en-US') + ' each.</li>' +
      '<li><b>When it changes.</b> ' + (e.weekly && e.weekly.on ? 'Each quarter once a month, at the first 11:00 or 15:30 ET run after its own check day closes, read from the closes on that day and on the same day of earlier months. In between its target is fixed.' : 'Once a month, at the first 11:00 or 15:30 ET run after a month closes, read from month-end closes. In between the target is fixed.') + '</li>' +
      engCoreWeeklyLi(e) + engCoreResizeLi(e) +
      '<li><b>Exits.</b> Only when a monthly check drops a holding. No stop, no take-profit, no time limit.</li>' +
      '<li><b>How.</b> Stock only, long only, never an option. Each holding is bought as stock in the Webull paper account at the record’s share count (Owner Settings can switch share orders off).</li>' +
      '<li><b>Why it runs.</b> A live paper test added on 20 November 2026: in the 2007-2026 review a multi-asset trend book did worse than the Trend follower, but it is the one engine that can own gold, silver, oil, small caps or Asia when US large caps are not leading, so it is run live to see. No learning, and the Allocator does not size it. Turn it off in Owner Settings (Data &amp; desks → Strategy engines) or with ENGINES_OFF=rotation.</li>' +
      '</ul>';
    return '<ul class="eng-rules">' +
      '<li><b>What it holds.</b> ' + (trend ? 'One fund' + (e.weekly && e.weekly.on ? ' in each quarter of its money' : '') + ': SPY or QQQ, whichever rose more over the last 12 months while that rise beat T-bills; otherwise TLT if it beat T-bills; otherwise T-bills (cash). About $' + Number(e.lotUsd || 0).toLocaleString('en-US') + (e.weekly && e.weekly.on ? ' in all.' : ' of it.') : 'The ten covered stocks with the biggest rise from 12 months ago to 1 month ago (the latest month is left out because it tends to reverse), about $' + Number(e.lotUsd || 0).toLocaleString('en-US') + ' each. While SPY closed the month under its 10-month average, the whole basket’s money goes to TLT if it beat T-bills, else T-bills.') + '</li>' +
      '<li><b>When it changes.</b> ' + (e.weekly && e.weekly.on ? 'Each quarter once a month, at the first 11:00 or 15:30 ET run after its own check day closes, read from the closes on that day and on the same day of earlier months. In between its target is fixed.' : 'Once a month, at the first 11:00 or 15:30 ET run after a month closes, read from month-end closes (nothing from the new month). In between the target is fixed, so a day’s move cannot reshuffle it.') + '</li>' +
      engCoreWeeklyLi(e) + engCoreResizeLi(e) +
      '<li><b>Exits.</b> Only when a monthly check drops a holding (closed as “swapped at the monthly check”). No stop, no take-profit, no time limit: the monthly check is the risk control.</li>' +
      '<li><b>How.</b> Stock only, long only, never an option and never short. Since 19 November 2026 each holding is also bought as stock in the Webull paper account at the record’s share count (Owner Settings can switch share orders off). Days in T-bills earn nothing in this record; the history test does count the T-bill rate.</li>' +
      '<li><b>Learning.</b> None: a fixed monthly rule, the one that beat holding the S&P 500 in the 1972-2026 research. The Allocator does not size it.</li>' +
      '</ul>';
  }
  // Flow data check (2026-11-20): how many of the latest scan's flagged
  // option prints had a readable bought or sold side. The Flow engine's own
  // setups need five readable prints on one name; its paper trials read
  // Webull order flow and the plain call volume instead.
  function engFlowHealthHtml(hl){
    var f = hl && hl.flow;
    if (!f) return '';
    if (!f.scan) return '<p class="evb-note" id="eng-flow-health">Flow data check: no fresh option-flow scan reached this run, so the Flow engine read nothing from option prints.</p>';
    var pct = f.prints ? Math.round(f.readable / f.prints * 100) : 0;
    return '<p class="evb-note" id="eng-flow-health">Flow data check: the scan of ' + escapeHtml(rglEt(f.scan)) + ' flagged ' + f.prints + ' option print' + (f.prints === 1 ? '' : 's') + '; ' + f.readable + ' (' + pct + '%) had a readable bought or sold side, ' + f.stale + ' traded more than 15 minutes before the scan (side unreadable) and ' + f.noTape + ' had no side for another reason. ' + f.signedNames + ' name' + (f.signedNames === 1 ? '' : 's') + ' had signed flow today. Webull large-order flow was read for ' + (hl.webullFlowNames || 0) + ' names' + (hl.webullFlowDate ? ', latest session ' + escapeHtml(hl.webullFlowDate) : '') + ' (the big-order paper trial; Webull splits traded value by order size and by which side started the trade, its own estimate, not exchange data).' + engBorrowNote(hl) + '</p>';
  }
  // Borrow fees feed the short-squeeze setup's hard-to-borrow bonus; the
  // borrow feed is off by default (2026-11-13), so say so instead of
  // leaving the bonus silently unused (labeling pass, 2026-11-24).
  function engBorrowNote(hl){
    if (!hl || hl.borrowNames == null) return '';
    return hl.borrowNames > 0
      ? ' Borrow fees were read for ' + hl.borrowNames + ' names.'
      : ' Borrow fees: none read (the borrow feed is off), so the short-squeeze setup never gets its hard-to-borrow bonus.';
  }
  // Automatic data checks (lib/data-checks.mjs, 2026-11-24): feeds that
  // failed their check and were taken away from the run, and names whose
  // price bars were not believable (no new entries this run).
  function engGuardHtml(hl){
    var g = hl && hl.dataGuard;
    if (!g) return '';
    var sk = g.skipped || [], nm = g.names || [];
    if (!sk.length && !nm.length) return '<p class="evb-note" id="eng-data-guard">Automatic data checks: nothing was skipped at this run (details on the Update Checker).</p>';
    var parts = sk.filter(function(r){ return r.id !== 'bars'; }).map(function(r){ return '<b>' + escapeHtml(r.label) + '</b> (' + escapeHtml(r.what) + ': ' + escapeHtml(String(r.why || '').replace(/\\.$/, '')) + ')'; });
    if (nm.length) parts.push('<b>price bars</b> not believable, so no new entries this run: ' + nm.map(function(r){ return escapeHtml(r.symbol) + ' (' + escapeHtml(r.why) + ')'; }).join('; '));
    return '<p class="evb-note" id="eng-data-guard">Automatic data checks skipped at this run: ' + parts.join('; ') + '. The rules that read a skipped feed treat it as no reading.</p>';
  }
  // News data check (2026-11-24): the news gate on every signal engine and
  // Downside's souring-news points read news volume (GDELT, then Alpaca, then
  // our own headline count since 2026-12-13); a stock with no
  // fresh read is never blocked or scored, so show how many had one.
  function engNewsHealthHtml(hl){
    var n = hl && hl.news;
    if (!n || !n.of) return '';
    var low = n.read * 2 < n.of;
    return '<p class="evb-note" id="eng-news-health">News data check: news volume (GDELT, with Alpaca and our own count as backups) was read for ' + n.read + ' of ' + n.of + ' stocks today or yesterday' + (n.read ? ', ' + n.spikes + ' with a news spike (twice their usual volume or more, with a tone read)' : '') + '. ' + (low ? 'Under half, so the news gate and the Downside news points saw few stocks this run; a stock with no read is never blocked or scored.' : 'A stock with no read is never blocked or scored.') + '</p>';
  }
  function engCoreReads(e, h){
    var r = h.reads || {};
    var cash = r.cash != null ? slpNum(r.cash, 2) + '%' : '—';
    // Funds whose history or month-end close had not come when this was read.
    var gaps = (r.missing || []).concat(r.late || []);
    var gapChip = gaps.length ? '<span class="eng-chip"><b>No month-end close yet:</b> ' + gaps.map(escapeHtml).join(', ') + '</span>' : '';
    if (e.id === 'rotation') return '<span class="eng-chip"><b>Funds ranked:</b> ' + (r.ranked || 0) + '</span><span class="eng-chip"><b>T-bills:</b> ' + cash + '</span>' + gapChip;
    if (e.id === 'trend') return '<span class="eng-chip"><b>SPY 12 months:</b> ' + engPnl(r.SPY) + '</span><span class="eng-chip"><b>QQQ:</b> ' + engPnl(r.QQQ) + '</span><span class="eng-chip"><b>TLT:</b> ' + engPnl(r.TLT) + '</span><span class="eng-chip"><b>T-bills:</b> ' + cash + '</span>' + gapChip;
    return '<span class="eng-chip"><b>SPY month-end:</b> ' + engMoney(r.spy) + ' vs 10-month average ' + engMoney(r.spyAvg10) + (r.spyAbove ? ' (above)' : ' (under)') + '</span><span class="eng-chip"><b>TLT 12 months:</b> ' + engPnl(r.TLT) + '</span><span class="eng-chip"><b>T-bills:</b> ' + cash + '</span><span class="eng-chip"><b>Stocks ranked:</b> ' + (r.ranked || 0) + '</span>' + gapChip;
  }
  // The core rebalance (2026-12-22): what this month's check did to the size
  // of each holding it kept.
  function engCoreSizedHtml(h){
    var s = h.sized || {}, usd = function(x){ return '$' + Math.round(Number(x) || 0).toLocaleString('en-US'); };
    var held = (h.hold || []).filter(function(k){ return s[k] && s[k].act !== 'new'; }), kept = held.filter(function(k){ return s[k].act === 'keep'; });
    // Several left alone read as one short line; a single one shows its dollars.
    var rows = held.filter(function(k){ return kept.length < 2 || s[k].act !== 'keep'; }).map(function(k){
      var x = s[k], n = Math.abs(x.shares || 0), was = usd(x.heldUsd) + ' held, ' + usd(x.lotUsd) + ' a holding';
      return '<b>' + escapeHtml(k) + '</b> ' + (x.act === 'keep' ? 'kept (' + was + ')' : !x.done ? (x.act === 'add' ? 'to be topped up' : 'to be trimmed') + ' (' + was + ')' : !n ? 'back in range (' + was + ')' : (x.act === 'add' ? 'topped up by ' : 'trimmed by ') + n.toLocaleString('en-US') + (n === 1 ? ' share' : ' shares') + ' (' + was + ' before)');
    });
    if (kept.length > 1) rows.push((rows.length ? 'the other ' : '') + kept.length + ' were close enough to ' + usd(s[kept[0]].lotUsd) + ' to leave alone (' + escapeHtml(kept.join(', ')) + ')');
    return rows.length ? '<p class="evb-note"><b>Size of the holdings it kept:</b> ' + rows.join(', ') + '.</p>' : '';
  }
  // The rule in one line, on each core engine's rules tab.
  function engCoreResizeLi(e){
    var r = e.resize; if (!r) return '';
    return '<li><b>Holdings it keeps.</b> Once a month, from the January 2027 check' + (e.weekly ? ' (by quarter from ' + engDay(e.weekly.from) + ')' : '') + ', a holding that stays in the target and is more than ' + Math.round(r.add * 100) + '% under that month’s size is topped up to it' + (r.trim != null ? '; one more than ' + Math.round(r.trim * 100) + '% over it is cut back to it' : '. It is never cut back: in the 2008-2026 test trimming this engine’s winner cost it return') + '.</li>';
  }
  // The weekly parts (2027-01-11, ENGINES_CORE_WEEKLY): the rule in one line,
  // and what each quarter holds, sized and checks next.
  function engCoreWeeklyLi(e){
    var w = e.weekly; if (!w) return '';
    return '<li><b>In four quarters.</b> ' + (w.on ? 'Since ' : 'From ') + engDay(w.from) + ' the engine’s money is in four equal quarters. Each has its own monthly check on the same rules, at the month-end close and ' + (w.days || []).slice(1).join(', ').replace(/, ([^,]*)$/, ' and $1') + ' sessions after it, and trades at the next session’s first run. So about a quarter moves in a week, and the result no longer hangs on one day of the month. A name two quarters hold is held twice; a quarter that drops it sells only its own shares.</li>';
  }
  function engCorePartsHtml(h){
    var usd = function(x){ return '$' + Math.round(Number(x) || 0).toLocaleString('en-US'); };
    var rows = (h.parts || []).map(function(p, k){
      var s = p.sized || {}, did = (p.hold || []).filter(function(x){ return s[x] && (s[x].act === 'add' || s[x].act === 'trim') && s[x].shares; }).map(function(x){ return escapeHtml(x) + ' ' + (s[x].act === 'add' ? 'topped up' : 'cut back') + ' to ' + usd(s[x].lotUsd); });
      return '<tr><td><b>' + (k + 1) + '</b><div class="crd-dim">' + (p.day ? p.day + ' sessions after month-end' : 'month-end') + '</div></td><td>' + (p.asOf ? escapeHtml(engDay(p.asOf)) : '—') + ((p.wait || []).length ? '<div class="crd-dim">the new one waits for prices of ' + escapeHtml(p.wait.join(', ')) + '</div>' : '') + '</td><td class="l">' + ((p.hold || []).length ? p.hold.map(escapeHtml).join(', ') : p.asOf ? 'T-bills' : '—') + '</td><td class="l">' + (did.length ? did.join(', ') : '—') + '</td><td>' + (p.next ? escapeHtml(engDay(p.next.trade)) + '<div class="crd-dim">on the ' + escapeHtml(engDay(p.next.check)) + ' close</div>' : '—') + '</td></tr>';
    }).join('');
    return slpTable([['Quarter'], ['Last check'], ['Holds', 'l'], ['Size changes', 'l'], ['Trades next']], rows);
  }
  function engCoreNowHtml(e, d){
    var h = e.holdings || {}, b = h.bench, sh = e.sharesStats || {};
    var target = (h.hold || []).length ? h.hold.map(function(s){ var held = (h.held || []).indexOf(s) >= 0; return '<span class="eng-chip"><b>' + escapeHtml(s) + '</b>' + ((h.setups || {})[s] === 'top-10' ? '' : ' ' + escapeHtml(engSetup(e, (h.setups || {})[s]))) + (held ? '' : ' <span class="crd-dim">(not bought yet)</span>') + '</span>'; }).join('') : '<span class="eng-chip"><b>T-bills (cash)</b></span>';
    var nHeld = (h.held || []).length, nLots = (e.open || []).length, bs = b && (b.steps || []).length > 1 ? b.steps : null;
    var next = (h.parts || []).map(function(p){ return p.next; }).filter(Boolean).sort(function(x, y){ return x.trade < y.trade ? -1 : 1; })[0];
    var kpis = slpKpis([
      ['Holding', nHeld ? nHeld + (nHeld === 1 ? ' position' : ' positions') : 'Cash', nLots > nHeld ? nLots + ' share lots: a ' + (h.parts ? 'quarter’s buy' : 'monthly top-up') + ' is its own lot' : 'Names held now'],
      ['Open result', '<span class="' + slpSign(sh.openUsd) + '">' + engUsd(sh.openUsd) + '</span>', 'Unrealized on the latest prices'],
      ['Since it started', b && b.pct != null ? engPnl(b.pct) + '<small class="eng-kpi-sub ' + slpSign(b.usd) + '">' + engUsd(b.usd) + '</small>' : '—', b ? (bs ? 'Closed and open holdings since ' + engDay(b.since) + ', each stretch on the money it ran: ' + bs.map(function(x){ return '$' + Number(x.capital || 0).toLocaleString('en-US') + ' from ' + engDay(x.date); }).join(', ') : 'Closed and open holdings on $' + Number(b.capital || 0).toLocaleString('en-US') + (b.capitalFrom === 'peak' ? ', the most it held at once,' : '') + ' since ' + engDay(b.since)) : 'Starts with its first monthly target'],
      ['S&P 500 (SPY) since then', b && b.spyPct != null ? engPnl(b.spyPct) + '<small class="eng-kpi-sub ' + slpSign(b.spyUsd) + '">' + engUsd(b.spyUsd) + '</small>' : '—', b ? (bs ? 'The same money in SPY over the same stretches' : 'The same money in SPY from ' + engDay(b.since)) + ' (price only, SPY ' + engMoney(b.spyThen) + ' on ' + engDay(b.since) + ')' : ''],
      h.parts ? ['Next quarter', next ? engDay(next.trade) : '—', next ? 'Read from the ' + engDay(next.check) + ' close; a quarter of the engine is checked each week' : ''] :
      ['Monthly check', engMonth(h.month), h.asOf ? 'Read from the ' + engDay(h.asOf) + ' close; the next check is the first run after this month closes' : ''],
      ['Closed holdings', String(sh.n || 0), (sh.n ? engPnl(sh.avg, 1) + ' average, % of the share price' : 'None yet')],
    ]);
    var rot = e.id === 'rotation';
    var ranked = rot && (h.ranked || []).length ? slpTable([['Rank', 1], ['Fund'], ['Score', 1, 'Average of the 3, 6 and 12-month rise'], ['3 months', 1], ['6 months', 1], ['12 months', 1], ['Above 10-month average'], ['Now', 'l']], h.ranked.map(function(r){ var inT = (h.hold || []).indexOf(r.symbol) >= 0, held = (h.held || []).indexOf(r.symbol) >= 0; return '<tr' + (held ? ' class="eng-rank-held"' : '') + '><td class="num">' + r.rank + '</td><td><b>' + escapeHtml(r.symbol) + '</b></td><td class="num">' + engPnl(r.mom) + '</td><td class="num">' + engPnl(r.r3) + '</td><td class="num">' + engPnl(r.r6) + '</td><td class="num">' + engPnl(r.r12) + '</td><td>' + (r.above ? 'Yes' : 'No') + '</td><td class="l">' + (held ? engPill('Held', 'evb-s-pass') : inT ? engPill('In the three', 'evb-s-ready') : r.rank <= (e.top || 3) ? '<span class="crd-dim">Top three, failed a check: T-bills</span>' : '<span class="crd-dim">Not in the three</span>') + '</td></tr>'; }).join(''))
      : (h.ranked || []).length ? slpTable([['Rank', 1], ['Stock'], ['12-1 momentum', 1, 'Rise from 12 months ago to 1 month ago'], ['Now', 'l']], h.ranked.map(function(r){ var inT = (h.hold || []).indexOf(r.symbol) >= 0, held = (h.held || []).indexOf(r.symbol) >= 0; return '<tr' + (held ? ' class="eng-rank-held"' : '') + '><td class="num">' + r.rank + '</td><td><b>' + escapeHtml(r.symbol) + '</b></td><td class="num">' + engPnl(r.mom) + '</td><td class="l">' + (held ? engPill('Held', 'evb-s-pass') : inT ? engPill('In the ten', 'evb-s-ready') : '<span class="crd-dim">Not in the ten</span>') + '</td></tr>'; }).join('')) : '';
    var log = (h.log || []).length ? slpTable([[h.parts ? 'Check' : 'Month'], ['Holds', 'l'], ['In', 'l'], ['Out', 'l'], ['Why', 'l']], h.log.map(function(c){ return '<tr><td>' + (c.part != null ? escapeHtml(engDay(c.asOf)) + '<div class="crd-dim">quarter ' + (c.part + 1) + '</div>' : escapeHtml(engMonth(c.month))) + (c.since ? '<div class="crd-dim">from ' + escapeHtml(engDay(c.since)) + '</div>' : '') + '</td><td class="l">' + ((c.hold || []).length ? c.hold.map(escapeHtml).join(', ') : 'T-bills') + '</td><td class="l">' + ((c.in || []).length ? c.in.map(escapeHtml).join(', ') : '—') + '</td><td class="l">' + ((c.out || []).length ? c.out.map(escapeHtml).join(', ') : '—') + '</td><td class="l"><span class="crd-dim">' + escapeHtml(c.why || '') + '</span></td></tr>'; }).join('')) : '<p class="hint">No monthly check yet.</p>';
    return '<p class="evb-lead">' + escapeHtml(e.idea || '') + '</p>' +
      kpis +
      (h.parts ? slpSection('eng-core-parts', 'The four quarters', engCorePartsHtml(h)) : '') +
      slpSection('eng-core-target', (h.parts ? 'Everything the quarters hold' : 'This month’s target') + (h.month && !h.parts ? ' (' + escapeHtml(engMonth(h.month)) + ')' : ''), h.month ? '<div class="eng-reads">' + target + '</div><p class="evb-note">' + (h.parts ? 'Latest check (' + escapeHtml(engDay(h.asOf)) + '): ' : '') + escapeHtml(h.why || '') + '</p>' + engCoreSizedHtml(h) + '<div class="eng-reads"><span class="eng-reads-lbl">Reads</span>' + engCoreReads(e, h) + '</div>' : '<p class="hint">No target yet: the engine needs 13 month-end closes and the fed funds rate.</p>') +
      slpSection('eng-open', 'Holdings', engOpenTable(e, d)) +
      (ranked ? slpSection('eng-core-ranked', rot ? 'Every fund at the last check' : 'Strongest covered stocks at the last check', ranked) : '') +
      slpSection('eng-core-log', h.parts ? 'Checks, one quarter at a time' : 'Monthly checks', log) +
      slpSection('eng-rules', 'The rules', engCoreRulesHtml(e));
  }
  function engCoreRecordHtml(e, d){
    var s = e.sharesStats || {};
    return '<p class="evb-lead">This record belongs to ' + escapeHtml(e.name) + ' only. Each row is one holding from the month it was bought to the month a check swapped it out, in % of the share price after 0.1% costs a round trip.</p>' +
      engGapNote((e.open || []).concat(e.closed || [])) +
      engShareKpis(s, [['Open now', (s.open || 0) + ' (' + engUsd(s.openUsd) + ')', 'Unrealized on the latest prices'], ['Largest drop', s.maxDrawdownUsd ? '−$' + Number(s.maxDrawdownUsd).toLocaleString('en-US') : '—']], 'core') +
      engCurveHtml(s.curve, e.name + ' running total in dollars') +
      slpSection('eng-closed', 'Closed holdings', engClosedTable(e, d)) +
      ((s.bySetup || []).length ? slpSection('eng-splits', 'Scorecard', engDetails('By setup', engSplitTable(s.bySetup, 'Setup', function(r){ return engSetup(e, r.key); }, true), true) + engDetails('By market type', engSplitTable(s.byCell, 'Market type', function(r){ return engCell(r.key); }, true))) : '');
  }
  function engCoreHistHtml(e, d){
    var H = e.history || {}, h = H.live || H.held || H.raw, c = h && h.core, R = d.research;
    var notes = R && R.notes && R.notes.length ? '<ul class="eng-notes">' + R.notes.map(function(n){ return '<li>' + escapeHtml(n) + '</li>'; }).join('') + '</ul>' : '';
    if (!c) return '<p class="evb-lead">No history test on file for this engine yet.' + (e.liveTest ? ' It was added on 20 November 2026 as a live test: an earlier 2007-2026 review of a multi-asset trend book did worse than the Trend follower, so the live record is the test. The next run of the history test includes it.' : '') + '</p>' + (notes ? slpSection('eng-hist-notes', 'What the test cannot see', notes) : '');
    var byYear = slpTable([['Year'], [e.name, 1], ['SPY', 1], ['Difference', 1]], (c.byYear || []).map(function(y){ return '<tr><td>' + escapeHtml(y.year) + '</td><td class="num">' + engPnl(y.ret) + '</td><td class="num">' + engPnl(y.spy) + '</td><td class="num">' + engPnl(y.ret != null && y.spy != null ? Math.round((y.ret - y.spy) * 10) / 10 : null) + '</td></tr>'; }).join(''));
    return '<p class="evb-lead">The same rule code replayed day by day from ' + escapeHtml(engDay(c.from)) + ' to ' + escapeHtml(engDay(R && R.data ? R.data.to : '')) + ' (' + slpNum(c.years, 1) + ' years), as $1 that follows the holdings at every open and close, idle money earning the fed funds rate, against $1 in SPY bought the same day and held.' + (e.id === 'momentum' ? ' This one picks from today’s covered names, which are largely the names that went on to win, so it reads much better than a list of the time would: on a 1,000-name list of the time the same rule made about 21% a year.' : '') + '</p>' +
      slpKpis([
        ['A year', engPnl(c.cagr), 'Compound yearly return'],
        ['SPY a year', engPnl(c.spyCagr), 'Buy and hold over the same days'],
        ['Whole period', engPnl(c.total, 0), 'SPY ' + (c.spyTotal != null ? (c.spyTotal > 0 ? '+' : '') + slpNum(c.spyTotal, 0) + '%' : '—')],
        ['Worst drop', engPnl(c.maxDrawdown), 'SPY ' + slpNum(c.spyMaxDrawdown, 1) + '%: the largest fall from a peak'],
        ['Invested', c.invested + '%', 'Share of days in a holding rather than T-bills'],
        ['Swaps', String(c.swaps || 0), 'Holdings closed by a monthly check'],
      ]) +
      slpSection('eng-core-years', 'Year by year', byYear) +
      (h.shares && h.shares.n ? slpSection('eng-core-trades', 'Each holding', engShareKpis(h.shares, null, 'core') + engDetails('By market type', engSplitTable(h.shares.byCell, 'Market type', function(r){ return engCell(r.key); }, 'core'))) : '') +
      (notes ? slpSection('eng-hist-notes', 'What the test cannot see', notes) : '');
  }
  function engCoreLearnHtml(e){
    return '<p class="evb-lead">' + escapeHtml(e.name) + ' does not learn. It runs one fixed monthly rule, and it is not paused, muted or stood down by the learning rules the signal engines use. Its monthly checks, with what came in and went out, are on the Now tab.</p>' +
      slpSection('eng-setups', 'Setups', slpTable([['Setup'], ['When it is used', 'l']], (e.setups || []).map(function(s){ return '<tr><td><b>' + escapeHtml(s.label) + '</b> <span class="eng-side eng-shr">Shares</span></td><td class="l">' + escapeHtml(s.how || '') + '</td></tr>'; }).join('')));
  }

  // ---- The Allocator ---------------------------------------------------------
  function engAllocSide(r){ return r.instrument === 'shares' ? '<span class="eng-side eng-shr">Shares</span>' : r.side ? engSide(r.side) : '<span class="crd-dim">—</span>'; }
  function engAllocState(r){ return r.status === 'closed' ? engPill('Held back', 'evb-s-fail') : r.status === 'new' ? engPill('Too new to judge', 'evb-s-collect') : engPill('Open', 'evb-s-pass'); }
  function engAllocHtml(d){
    var a = d.allocator;
    if (!a) return '<p class="evb-lead">The Allocator is off (ENGINES_ALLOCATOR=0, or Owner Settings → Data & desks → Engine Allocator). Every signal-engine setup trades at normal size.</p>';
    if (a.error) return '<p class="evb-lead">The Allocator could not be read at the last run (' + escapeHtml(a.error) + '). Setups traded at normal size.</p>';
    var rows = a.rows || [], rule = a.rule || {}, bk = a.book || {};
    var nOpen = rows.filter(function(r){ return r.status === 'open'; }).length, nClosed = rows.filter(function(r){ return r.status === 'closed'; }).length, nNew = rows.filter(function(r){ return r.status === 'new'; }).length;
    var advise = a.mode === 'advise';
    var mode = advise ? engPill('Advising: holds nothing back', 'evb-s-collect') : engPill('On: holds back setups expected to lose', 'evb-s-pass');
    var table = slpTable([['Engine'], ['Setup'], ['Side'], ['Today'], ['Size', 1, 'The size it would give a new trade, 0.1x to 2x of the normal lot'], ['Expected', 1, 'Its blended expected result a trade in today’s market type'], ['In this market', 1, 'Results in today’s market type: count and average'], ['Everywhere', 1, 'Every result: count and average'], ['From', 'l', 'Live engine trades (real and shadow) and the history test’s record it started from']], rows.map(function(r){
      var pct = function(v){ return v == null ? '—' : engPnl(v); };
      return '<tr><td><button type="button" class="eng-link" data-eng-go="' + escapeHtml(r.engine) + '">' + escapeHtml(engName(r.engine)) + '</button></td><td>' + escapeHtml(r.label || r.setup) + '</td><td>' + engAllocSide(r) + '</td><td>' + engAllocState(r) + '</td><td class="num">' + (r.status === 'closed' ? '0' : slpNum(r.w, 2) + 'x') + '</td><td class="num">' + pct(r.ev) + '</td><td class="num">' + (r.cn || 0) + '<div class="crd-dim">' + pct(r.cAvg) + '</div></td><td class="num">' + (r.n || 0) + '<div class="crd-dim">' + pct(r.avg) + '</div></td><td class="l"><span class="crd-dim">' + (r.liveN || 0) + ' live, ' + (r.priorN || 0) + ' history</span></td></tr>';
    }).join(''));
    var hist = '', H = a.history;
    if (H && H.total){
      var heldCell = function(o){ return o.heldN == null ? '<td class="num">—</td>' : '<td class="num"><span class="' + slpSign(o.heldUsd) + '">' + engUsd(o.heldUsd) + '</span><div class="crd-dim">' + o.heldN + ' trades</div></td>'; };
      var line = function(x, label, note){ return x && x.total ? '<tr><td>' + label + '<div class="crd-dim">' + note + '</div></td><td class="num">' + (x.total.off.n || 0) + '</td><td class="num ' + slpSign(x.total.off.usd) + '">' + engUsd(x.total.off.usd) + '</td>' + heldCell(x.total.off) + '<td class="num">' + (x.total.on.n || 0) + '</td><td class="num ' + slpSign(x.total.on.usd) + '">' + engUsd(x.total.on.usd) + '</td><td class="num ' + slpSign(x.total.on.sizedUsd) + '">' + engUsd(x.total.on.sizedUsd) + '</td></tr>' : ''; };
      // The note is read from the numbers: what holding back did to the
      // total, what the trades it would have held back made on the path
      // without it, and what its sizes did.
      var runs = [[H.oos, 'With a starting record'], [H, 'Starting from nothing']].filter(function(r){ return r[0] && r[0].total; });
      var diffs = runs.map(function(r){ return (r[0].total.on.usd || 0) - (r[0].total.off.usd || 0); });
      var sized = runs.map(function(r){ return (r[0].total.on.sizedUsd || 0) - (r[0].total.on.usd || 0); });
      var all = function(xs, f){ return xs.length > 0 && xs.every(f); };
      var verdict = all(diffs, function(d){ return d < 0; }) ? 'Holding back lowered the dollar total in ' + (runs.length > 1 ? 'both runs' : 'the run') + '.'
        : all(diffs, function(d){ return d > 0; }) ? 'Holding back raised the dollar total in ' + (runs.length > 1 ? 'both runs' : 'the run') + '.'
        : 'Holding back raised the dollar total in one run and lowered it in the other.';
      var parts = runs.map(function(r, i){
        var o = r[0].total.off;
        return r[1] + ': ' + engUsd(o.usd) + ' without it, ' + engUsd(r[0].total.on.usd) + ' with it' + (o.heldN != null ? '; on the path without it, the ' + o.heldN + ' trades it would have held back made ' + engUsd(o.heldUsd) : '') + '.';
      });
      var helds = runs.map(function(r){ return r[0].total.off.heldUsd; }).filter(function(v){ return v != null; });
      var knock = all(helds, function(v){ return v > 0; }) ? ' The trades it would have held back made money in ' + (helds.length > 1 ? 'both runs' : 'the run') + ', so its read of which setups lose in a market type did not hold up on the next trades.'
        : all(helds, function(v){ return v < 0; }) && all(diffs, function(d){ return d < 0; }) ? ' The trades it would have held back lost money, yet the total fell: what changed after (other trades taking their slots, the learning rules seeing a different record) cost more than the read saved.' : '';
      // Engine by engine: right where the trades it would have held back lost
      // money in every run, wrong where they made money in every run.
      var byEng = {};
      runs.forEach(function(r){ (r[0].rows || []).forEach(function(x){ if (x.off && x.off.heldUsd != null) (byEng[x.name || x.id] = byEng[x.name || x.id] || []).push(x.off.heldUsd); }); });
      var rightOn = [], wrongOn = [];
      Object.keys(byEng).forEach(function(k){ var v = byEng[k]; if (v.length === runs.length && all(v, function(u){ return u < 0; })) rightOn.push(k); else if (v.length === runs.length && all(v, function(u){ return u > 0; })) wrongOn.push(k); });
      if (rightOn.length) knock += ' It read ' + rightOn.map(function(k){ return escapeHtml(k); }).join(' and ') + ' right: the trades it would have held back there lost money in every run.';
      if (wrongOn.length) knock += ' It read ' + wrongOn.map(function(k){ return escapeHtml(k); }).join(' and ') + ' wrong: the trades it would have held back there made money in every run.';
      var sizeLine = all(sized, function(d){ return d < 0; }) ? ' Its sizes lowered the dollar total in every run, so no lot is resized: the sizes are a scored line only.'
        : all(sized, function(d){ return d > 0; }) ? ' Its sizes raised the dollar total in every run; they are still a scored line only, and no lot is resized.'
        : ' Its sizes helped in one run and hurt in the other, so no lot is resized: the sizes are a scored line only.';
      hist = slpTable([['Test'], ['Trades without it', 1], ['Dollars without it', 1, engSizeTip() + '. Share trades: ' + engShareTip().replace(/^Dollars made or lost at each share trade’s size: /, '').replace(/^Dollars made or lost on /, '')], ['It would have held back', 1, 'On the same trades: the ones it would have held back, and what they made'], ['Trades with it', 1], ['Dollars with it', 1, 'The same, after it held back losing setups'], ['At its sizes', 1, 'The trades it let through, each at the size it gave']],
        line(H.oos, 'With a starting record, as it runs live', escapeHtml(engDay(H.oos && H.oos.priorFrom)) + ' to ' + escapeHtml(engDay(H.oos && H.oos.priorTo)) + ' as its record, tested ' + escapeHtml(engDay(H.oos && H.oos.from)) + ' to ' + escapeHtml(engDay(H.oos && H.oos.to))) +
        line(H, 'Starting from nothing', escapeHtml(engDay(H.from)) + ' to ' + escapeHtml(engDay(H.to)) + ', judging each setup only on trades already finished')) +
        '<p class="evb-note">Signal engines with learning on, Technicals, Reversion and Macro (the engines the long history covers). ' + (a.priorFrom && a.priorFrom.pricing === 'real' ? 'This test prices options on modeled volatility; the starting record in the table above was rebuilt on real implied volatility, where dip-buying calls do far worse. ' : '') + verdict + ' ' + escapeHtml(parts.join(' ')) + knock + sizeLine + ' That is why it starts out advising (since November 17, 2026): every trade opens, and the “Trades it would have held back” figure above keeps live score of whether holding back would have helped.</p>';
    }
    var heldLive = bk.advisedOut || 0;
    return '<p class="evb-lead">' + mode + ' The Allocator picks no trades. Before each signal-engine trade it looks up how that setup (engine, setup, side, and option or shares) has done in today’s market type, one of the Regime Lab’s six, and blends that with how it has done everywhere. Expected at or under zero: when on, it holds the trade back and tracks it as a shadow trade, so the setup keeps a record and can earn its way back; when advising, the trade opens and is marked as one it would hold back. Above zero: it records a size, expected ' + slpNum(rule.sizeDiv, 0) + '% a trade being normal size. A setup needs ' + (rule.minN || 30) + ' results before it is judged. Share results count ' + (rule.sharesScale || 5) + 'x, as in the learning rules. The Trend follower and Momentum basket are not allocated. Owner Settings → Data & desks → Engine Allocator switches it between advising, on and off.</p>' +
      slpKpis([
        ['Market today', escapeHtml(a.cell ? engCell(a.cell) : 'Not labeled'), a.cell ? 'The Regime Lab label at the run' : 'With no label every judged setup trades at normal size'],
        ['Setups open', String(nOpen), 'Judged and allowed today'],
        [advise ? 'Would hold back' : 'Held back', String(nClosed), 'Expected to lose in today’s market type'],
        ['Too new', String(nNew), 'Fewer than ' + (rule.minN || 30) + ' results: normal size'],
        advise ? ['Trades it would have held back', '<span class="' + slpSign(bk.heldUsd) + '">' + engUsd(bk.heldUsd || 0) + '</span>', heldLive + ' closed real trades it marked; below zero, holding back would have helped']
          : ['Shadow trades it holds', String(a.held || 0), 'Open shadow trades it held back'],
        ['Its trades: normal / its sizes', '<span class="' + slpSign(bk.plainUsd) + '">' + engUsd(bk.plainUsd) + '</span><small class="eng-kpi-sub ' + slpSign(bk.sizedUsd) + '">' + engUsd(bk.sizedUsd) + ' at its sizes</small>', (bk.n || 0) + ' closed real trades it stamped'],
      ]) +
      slpSection('eng-alloc-table', 'Every setup today', table + '<p class="evb-note">Expected = (results here ÷ (results here + ' + (rule.shrink || 30) + ')) × the average here + (' + (rule.shrink || 30) + ' ÷ (results here + ' + (rule.shrink || 30) + ')) × the average everywhere, so a market type with few results leans on the setup’s whole record. Results are % of premium for options and % of the share price × ' + (rule.sharesScale || 5) + ' for shares.' + (a.priorFrom ? ' The history record covers ' + escapeHtml(engDay(a.priorFrom.from)) + ' to ' + escapeHtml(engDay(a.priorFrom.to)) + ' (' + (a.priorFrom.n || 0) + ' trades, every setup' + (a.priorFrom.pricing === 'real' ? ', options priced on real implied volatility: the Cboe index where a name has one, else one read from the VIX' : ', options priced on modeled volatility') + ').' : '') + (a.oldRows ? ' ' + a.oldRows + (a.oldRows === 1 ? ' older row is' : ' older rows are') + ' left off: a side or instrument the setup no longer trades (its record is kept).' : '') + '</p>') +
      (hist ? slpSection('eng-alloc-hist', 'History test', hist) : '');
  }

  // ---- Webull paper (shared account, engine trades) --------------------------
  function engLoadMirror(force){
    if (engState.mirrorLoading) return;
    if (!force && engState.mirror && Date.now() - engState.mirrorAt < 5 * 60 * 1000) return;
    if (!force && engState.mirrorError && Date.now() - engState.mirrorAt < 60 * 1000) return;
    if (!HAS_OWNER_ACCESS) return;
    engState.mirrorLoading = true; engState.mirrorError = null;
    // The paper account is read from the Owner API, never from a data file (and never by the MCP).
    fetch('/api/auth/webull-mirror?scope=engines', { cache: 'no-store', credentials: 'same-origin' }).then(function(r){
      if (!r.ok){ var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }).then(function(j){
      engState.mirror = j && typeof j === 'object' ? j : null; engState.mirrorAt = Date.now(); engState.mirrorLoading = false; renderEngines();
    }).catch(function(err){
      engState.mirrorLoading = false; engState.mirrorAt = Date.now();
      engState.mirrorError = err && err.status === 404 ? 'not available here' : String((err && err.message) || err || 'failed');
      renderEngines();
    });
  }
  function engOrderPrefix(t){ var a = (t && t.attempts) || []; for (var i = 0; i < a.length; i++) if (a[i] && a[i].orderPrefix) return a[i].orderPrefix; return ''; }
  function engUnit(t, n){ return t && t.instrument === 'stock' ? (n === 1 ? 'share' : 'shares') : (n === 1 ? 'contract' : 'contracts'); }
  function engFillHtml(t){
    var f = ENG_FILL[t.fillOutcome] || null, req = Number(t.requestedQty) || 0, got = Number(t.filledQty) || 0;
    var size = req ? (got === req || !got ? String(req) + ' ' + engUnit(t, req) + (got ? '' : ' asked') : got + ' of ' + req + ' ' + engUnit(t, req)) : '';
    return (f ? engPill(f[0], f[1]) : '—') + (size ? '<div class="crd-dim">' + escapeHtml(size) + '</div>' : '') + engStockRangeHtml(t);
  }
  // The Owner's stock order range at Webull (Owner Settings, 2026-11-19): why
  // a stock order's share count differs from the engine record's.
  function engRangeUsd(v){ return '$' + Math.round(Number(v) || 0).toLocaleString('en-US'); }
  function engStockRangeHtml(t){
    var r = t && t.stockRange;
    if (!r || t.instrument !== 'stock') return '';
    var rec = t.recordQty != null ? ' (record ' + t.recordQty + ')' : '';
    var txt = t.qtyBasis === 'shares-min' ? 'Raised to the ' + engRangeUsd(r.minUsd) + ' minimum' + rec
      : t.qtyBasis === 'shares-max' ? 'Cut to the ' + engRangeUsd(r.maxUsd) + ' maximum' + rec
      : t.qtyBasis === 'shares-over-max' ? 'One share costs more than the ' + engRangeUsd(r.maxUsd) + ' maximum' : '';
    return txt ? '<div class="crd-dim" title="Owner Settings, Account limits: the smallest and largest engine stock order at Webull. The engine record keeps its own share count.">' + escapeHtml(txt) + '</div>' : '';
  }
  function engMirrorById(){
    var m = engState.mirror; if (!m) return null;
    if (engState.mirrorIdx && engState.mirrorIdx.m === m) return engState.mirrorIdx.by;
    var by = {}; (m.trades || []).forEach(function(t){ if (t && t.tradeId) by[t.tradeId] = t; });
    engState.mirrorIdx = { m: m, by: by }; return by;
  }
  // The engine record's "At Webull" cell: the fill and the paper result beside the engine's own.
  function engAtWebullHtml(t){
    if (!HAS_OWNER_ACCESS) return '—';
    var by = engMirrorById();
    if (!by) return '<span class="crd-dim">' + (engState.mirrorLoading ? 'loading…' : '—') + '</span>';
    var w = by[t.tradeId];
    if (!w) return '<span class="crd-dim">Not sent</span>';
    var res = w.paperPnlPct != null ? '<div class="crd-dim">Webull ' + engPnl(w.paperPnlPct) + '</div>' : '';
    return engFillHtml(w) + (w.fillOutcome === 'missed' && engGapAt(t.entryDate) ? '<div class="crd-dim">the site was down</div>' : '') + res;
  }
  function engAtWebullSort(t){ var by = engMirrorById(), w = by && by[t.tradeId]; return w ? (w.paperPnlPct != null ? w.paperPnlPct : -1e9) : -2e9; }
  var ENG_AT_WEBULL_TIP = 'What the shared Webull paper account filled for this trade (filled, partly filled or missed) and its paper result. Not sent = the trade predates the mirror, was kept off it by a switch, or the mirror has not run since.';
  function engMirrorRows(m, id){ return ((m && m.trades) || []).filter(function(t){ return id === 'all' ? !!t.engine : t.engine === id; }); }
  function engMirrorTable(rows, withEngine){
    var cols = [
      { label: 'Trade', cell: function(t){ var px = engOrderPrefix(t); return '<b>' + escapeHtml(t.symbol || '') + '</b> ' + (t.instrument === 'stock' ? '<span class="eng-side eng-shr">Shares</span>' : engSide(t.side)) + '<div class="crd-dim eng-id">' + escapeHtml(t.tradeId || '') + '</div>' + (t.setup ? '<div class="crd-dim">' + escapeHtml(engWbSetupName(t)) + '</div>' : '') + (px ? '<div class="crd-dim" title="The first letters of this trade’s order IDs at Webull. Orders sent before November 16, 2026 start with plain ms.">Webull order IDs start ' + escapeHtml(px) + '</div>' : ''); }, sort: function(t){ return t.tradeId; } },
      { label: 'State', cell: function(t){ return escapeHtml(t.saleWaits ? 'Waiting to sell' : ENG_MIRROR_STATE[t.state] || engCap(t.state)) + (t.saleWaits ? ' ' + engPill('Your open order', 'evb-s-unclear') : '') + (t.needsReview ? ' ' + engPill('Needs review', 'evb-s-fail') : ''); }, sort: function(t){ return t.state; } },
      { label: 'Webull fill', cell: function(t){ return engFillHtml(t); }, sort: function(t){ return t.fillOutcome; } },
      { label: 'Position', cell: function(t){ return escapeHtml(String(t.legs || '').replace(/^BUY /, '')); }, nosort: true },
      { label: 'Entry', num: true, cell: function(t){ return (t.fillPrice == null ? '—' : engMoney(t.fillPrice)) + (t.engineEntryPrice != null ? '<div class="crd-dim">engine ' + engMoney(t.engineEntryPrice) + (t.fillPrice != null && t.entryDiffPct != null ? ' (' + slpPts(t.entryDiffPct, 1) + '%)' : '') + '</div>' : ''); }, sort: function(t){ return t.fillPrice; } },
      { label: 'Exit', num: true, cell: function(t){ return (t.closeFillPrice == null ? '—' : engMoney(t.closeFillPrice)) + (t.engineExitPrice != null ? '<div class="crd-dim">engine ' + engMoney(t.engineExitPrice) + (t.closeFillPrice != null && t.exitDiffPct != null ? ' (' + slpPts(t.exitDiffPct, 1) + '%)' : '') + '</div>' : ''); }, sort: function(t){ return t.closeFillPrice; } },
      { label: 'Paper result', num: true, cell: function(t){ return (t.saleBlocked && t.state === 'closed' ? '<span class="crd-dim" title="This sale was held up at Webull, so its price says how long it waited, not how the engine did. It is in no average.">not counted</span>' : engPnl(t.paperPnlPct)) + (t.enginePnlPct != null ? '<div class="crd-dim">engine ' + slpPts(t.enginePnlPct, 1) + '%</div>' : ''); }, sort: function(t){ return t.paperPnlPct; } },
      { label: 'Notes', cell: function(t){ var sc = t.sharedContract; return (sc ? '<div class="eng-shared">Held by ' + escapeHtml(engName(sc.heldBy || 'flagship')) + (sc.heldById ? ' (' + escapeHtml(sc.heldById) + ')' : '') + '</div>' : '') + ((t.sharedWith || []).length ? '<div class="eng-shared eng-shared-holder">Also on: ' + t.sharedWith.map(function(x){ return escapeHtml(engName(x.source || 'flagship')) + (x.tradeId ? ' (' + escapeHtml(x.tradeId) + ')' : ''); }).join(', ') + '</div>' : '') + (t.note ? '<div class="crd-dim">' + escapeHtml(t.note) + '</div>' : ''); }, nosort: true },
    ];
    if (withEngine) cols.splice(1, 0, { label: 'Made by', cell: function(t){ return escapeHtml(t.madeBy || engName(t.engine)); }, sort: function(t){ return t.engine; } });
    return VIEWS.tableHtml(cols, rows, { key: 'eng-mirror' + (withEngine ? '-all' : ''), empty: 'No engine trades in the paper account yet. The mirror runs right after each 11:00 and 15:30 ET build.' });
  }
  // Webull results by engine (2026-11-22, owner: "so we can understand which
  // engine needs further refinement"). One row per engine, then one per setup
  // and instrument (options, shares, paper trials and tests apart), from the
  // mirror's own trade log: what was sent, what filled, and what the paper
  // account made on closed trades beside the engine's own result on the same
  // trades. % results are from fill prices before fees; dollars are fills
  // times size (contracts x 100) less known fees.
  function engWbSpecOf(t){ var d = engState.data, e = d ? engFind(d, t.engine) : null, list = (e && e.setups) || []; for (var i = 0; i < list.length; i++) if (list[i].key === t.setup) return list[i]; return null; }
  function engWbSetupName(t){ var e = engState.data ? engFind(engState.data, t.engine) : null; return engSetup(e, t.setup); }
  function engWbUsd(t){
    var q = Number(t.closedQty) || 0, a = Number(t.fillPrice), b = Number(t.closeFillPrice);
    if (t.paperPnlPct == null || !(q > 0) || !isFinite(a) || !isFinite(b)) return null;
    return (t.structure === 'credit_vertical' ? a - b : b - a) * q * (t.instrument === 'stock' ? 1 : 100) - (Number(t.fees) || 0);
  }
  function engWbStats(rows){
    var n = function(k){ return rows.filter(function(t){ return t.fillOutcome === k; }).length; };
    var done = rows.filter(function(t){ return t.paperPnlPct != null && isFinite(t.paperPnlPct); });
    var both = done.filter(function(t){ return t.enginePnlPct != null && isFinite(t.enginePnlPct); });
    var avg = function(list, k){ return list.length ? list.reduce(function(s, t){ return s + Number(t[k]); }, 0) / list.length : null; };
    var gaps = rows.filter(function(t){ return t.fillPrice != null && t.entryDiffPct != null && isFinite(t.entryDiffPct); });
    var usd = 0, usdN = 0; done.forEach(function(t){ var u = engWbUsd(t); if (u != null) { usd += u; usdN++; } });
    return { sent: rows.filter(function(t){ return t.fillOutcome !== 'shared' && t.fillOutcome !== 'not-bought'; }).length, filled: n('filled') + n('partial'), missed: n('missed'),
      open: rows.filter(function(t){ return t.fillPrice != null && t.paperPnlPct == null && !(t.saleBlocked && t.state === 'closed'); }).length, closed: done.length,
      win: done.length ? done.filter(function(t){ return Number(t.paperPnlPct) > 0; }).length / done.length : null,
      paper: avg(both, 'paperPnlPct'), engine: avg(both, 'enginePnlPct'), paperAll: avg(done, 'paperPnlPct'), usd: usdN ? usd : null, gap: avg(gaps, 'entryDiffPct') };
  }
  function engWbKind(t){ return t.instrument === 'stock' ? 'shares' : 'options'; }
  function engWbRow(label, sub, st, cls, mixed){
    var pct = function(v){ return mixed ? '<span class="crd-dim" title="Options and shares are not averaged together: see the rows under it">mixed</span>' : engPnl(v); };
    return '<tr class="' + cls + '"><td class="eng-cmp-name">' + label + (sub ? '<div class="crd-dim">' + sub + '</div>' : '') + '</td>' +
      '<td class="num">' + st.sent + '</td><td class="num">' + st.filled + '</td><td class="num">' + st.missed + '</td><td class="num">' + st.open + '</td><td class="num">' + st.closed + '</td>' +
      '<td class="num">' + engRate(st.win) + '</td><td class="num">' + pct(st.paper != null ? st.paper : st.paperAll) + '</td><td class="num">' + pct(st.engine) + '</td>' +
      '<td class="num">' + (st.paper != null && st.engine != null && !mixed ? slpPts(st.paper - st.engine, 1) + ' pts' : '—') + '</td>' +
      '<td class="num ' + slpSign(st.usd) + '">' + engUsd(st.usd) + '</td><td class="num">' + (st.gap == null || mixed ? '—' : slpPts(st.gap, 1) + '%') + '</td></tr>';
  }
  function engWbByEngineHtml(rows, only){
    var ids = [], by = {};
    rows.forEach(function(t){ if (!t.engine) return; if (!by[t.engine]) { by[t.engine] = []; ids.push(t.engine); } by[t.engine].push(t); });
    if (!ids.length) return '';
    var tabOrder = ENG_TABS.map(function(x){ return x.id; });
    var order = tabOrder.filter(function(id){ return by[id]; }).concat(ids.filter(function(id){ return tabOrder.indexOf(id) < 0; }));
    var body = order.map(function(id){
      var list = by[id], groups = {}, keys = [];
      list.forEach(function(t){ var k = (t.setup || '') + '|' + engWbKind(t); if (!groups[k]) { groups[k] = []; keys.push(k); } groups[k].push(t); });
      var kinds = {}; list.forEach(function(t){ kinds[engWbKind(t)] = 1; });
      var mixed = Object.keys(kinds).length > 1;
      var head = only ? '' : engWbRow('<button type="button" class="eng-link" data-eng-go="' + escapeHtml(id) + '"><b>' + escapeHtml(engName(id)) + '</b></button>', keys.length + ' setup' + (keys.length === 1 ? '' : 's'), engWbStats(list), 'eng-wb-engine', mixed);
      var subs = keys.map(function(k){
        var g = groups[k], t0 = g[0], sp = engWbSpecOf(t0), kind = k.split('|')[1];
        var badge = (kind === 'shares' ? ' <span class="eng-side eng-shr">Shares</span>' : ' <span class="eng-side">Options</span>') + (sp && sp.trial ? ENG_TRIAL_BADGE : '') + (sp && sp.test ? ' <span class="eng-side eng-test">Test</span>' : '');
        return engWbRow((only ? '' : '<span class="eng-wb-indent"></span>') + escapeHtml(t0.setup ? engWbSetupName(t0) : 'Other') + badge, null, engWbStats(g), 'eng-wb-setup', false);
      }).join('');
      return head + subs;
    }).join('');
    return slpTable([[only ? 'Setup' : 'Engine and setup', 'l'], ['Sent', 1, 'Trades the mirror sent to Webull. Not counted: a contract another holder already had, and trades skipped before any order (for example a contract Webull does not support)'], ['Filled', 1, 'Entries that filled, in full or in part'], ['Missed', 1, 'Entries that did not fill inside the allowed price range'], ['Open', 1, 'Filled and not closed yet'], ['Closed', 1], ['Won', 1, 'Closed paper trades that made money'], ['Paper result', 1, 'Average result per closed trade from the Webull paper fill prices, before fees'], ['Engine result', 1, 'The engine record’s own result on the same closed trades, from its own prices'], ['Gap', 1, 'Paper result minus the engine’s on the same trades: below zero means fills cost more than the engine assumed'], ['Paper dollars', 1, 'Closed trades: paper fills times size, less known fees'], ['Entry gap', 1, 'Average paper fill against the engine’s entry price; above zero means the paper account paid more']], body) +
      '<p class="evb-note">Real Webull paper fills only: an engine that looks good here is doing it with real fills and spreads. Options and shares are kept on their own rows (a 10% option move and a 1% share move are not the same thing), and so are paper trials and tests. Small counts move a lot, so read the closed column first.</p>';
  }
  // The mirror's open count against every open engine trade (2026-11-29): the
  // health check skips share holdings opened before share orders reached
  // Webull (they stay on the engines' own record), so say how many and why.
  function engMirrorCountHtml(m, h){
    var all = 0;
    ((engState.data && engState.data.engines) || []).forEach(function(e){ all += (e.open || []).length; });
    // engines.json is read at most every five minutes and the mirror live, so
    // the mirror can briefly know of a trade the cached engines file does not.
    all = Math.max(all, h.open);
    var off = Math.max(0, all - h.open);
    var cut = m && m.sharesGoLiveIso ? ' on ' + escapeHtml(engDay(m.sharesGoLiveIso)) : '';
    return '<p class="evb-note">Open engine trades: ' + (all || h.open) + '. ' + (off ? 'The mirror tracks ' + h.open + ': ' : 'Of them: ') +
      'in the paper account ' + h.mirrored + ', shared with another holder ' + h.shared + ', entry not filled ' + h.unfilled + (h.held ? ' (' + h.held + ' held back by your controls)' : '') + ', waiting on an order ' + h.pending + ', no mirror record yet ' + h.untracked + '.' +
      (off ? ' The other ' + off + ' ' + (off === 1 ? 'is a share holding' : 'are share holdings') + ' opened before share orders reached Webull' + cut + ' (or while share orders were off); ' + (off === 1 ? 'it stays' : 'they stay') + ' on the engines’ own record, never sent to Webull.' : '') + '</p>';
  }
  function engMirrorHtml(id){
    var m = engState.mirror;
    var lead = '<p class="evb-lead">Every engine trades in the same Webull paper account as Top Picks. Option trades are sent at the engine record’s size (1 to ' + ((engState.data && engState.data.sizing && engState.data.sizing.maxQty) || 200) + ' contracts; 1 to 25 before 23 November 2026, 1 to 10 before 20 November) and share trades, including the Trend follower, Momentum basket and Multi-asset rotation holdings, are bought as stock (long only, never short). Trades sent before 19 November 2026 were one contract each, so compare the % results here, not the dollars.</p>' +
      engDetails('How orders are sized, filled and labeled', '<p class="evb-note">An engine option trade asks for the record’s contract count, which the engine’s own caps (Owner Settings: 200 contracts or $200,000 of premium, a put 100 or $100,000, unless set) already hold; the account never sends more than 200. An engine stock order buys the record’s share count when it costs between the smallest and largest stock order set in Owner Settings (Account limits tab; $10,000 and $250,000 unless changed, $2,000 and $25,000 before 23 November 2026), and is not bought when it would take open stock in the account past the open engine stock cap ($1,000,000 unless changed); a smaller lot is raised to the fewest whole shares that reach the smallest, a bigger one is cut to the most that fit under the largest, and a stock whose single share costs more than the largest is not bought. The engine record keeps its own share count either way. A partly filled entry keeps what filled and sells only that; an entry that never fills inside the price allowance (2%, then 4%, then 5% in the last minutes of the day) is logged as missed. Every order is labeled with the engine that made it: the trade ID starts with the engine’s tag (TEC:, REV:, MAC: and so on), the order ID sent to Webull starts with ms plus the same tag (mstec…, msrev…), and every row of both downloads has made_by and setup columns. Top Picks orders have no tag (ms followed by letters and digits). When two engines want the exact same option contract it is bought once: the first holder owns the paper position and the other records the trade on paper marks, labeled with who holds it. Stock is not shared that way: each engine buys its own shares.</p>');
    if (!m){
      if (engState.mirrorLoading || (!engState.mirrorError && HAS_OWNER_ACCESS)) return lead + '<p class="hint">Loading the paper account…</p>';
      return lead + '<p class="hint">The paper account could not be read (' + escapeHtml(engState.mirrorError || 'not signed in') + '). It is only available on the live site with the Owner session. <button type="button" class="eng-link" data-eng-mirror-retry>Try again</button></p>';
    }
    var rows = engMirrorRows(m, id), h = (m.health && m.health.engines) || null;
    var byOut = function(k){ return rows.filter(function(t){ return t.fillOutcome === k; }).length; };
    var z = m.sizing || null;
    var rangeTxt = z && z.shares && Number(z.stockMaxUsd) > 0 ? '; each stock order ' + (Number(z.stockMinUsd) > 0 ? engRangeUsd(z.stockMinUsd) + ' to ' : 'up to ') + engRangeUsd(z.stockMaxUsd) + ' of stock (Account limits tab)' : '';
    var sizeLine = z ? '<p class="evb-note">Owner Settings: share orders ' + (z.shares ? 'on' : '<b>off</b> (share trades stay on the engine record only)') + rangeTxt + '; quantities above one ' + (z.quantities ? 'on' : '<b>off</b> (every option trade is sent as one contract)') + '.</p>' : '';
    var filled = rows.filter(function(t){ return t.fillPrice != null; }), done = rows.filter(function(t){ return t.paperPnlPct != null; });
    var gaps = filled.map(function(t){ return Number(t.entryDiffPct); }).filter(function(v){ return isFinite(v); });
    var avgGap = gaps.length ? gaps.reduce(function(a, b){ return a + b; }, 0) / gaps.length : null;
    var avgPaper = done.length ? done.reduce(function(a, t){ return a + Number(t.paperPnlPct); }, 0) / done.length : null;
    var state = !m.enabled ? engPill('Mirror off', 'evb-s-fail') : m.enginesMirror === false ? engPill('Engine trades not being added (ENGINES_MIRROR is off)', 'evb-s-collect') : engPill('Mirror on', 'evb-s-pass');
    var issues = ((m.health && m.health.issues) || []).filter(function(i){ return id === 'all' || /ENGINE|MIRROR|RECONCIL|ORDER|LOCK/.test(i.code || ''); });
    // A sale that waits for the Owner's own order, or that Webull refuses
    // (2026-12-24): the reason up here too, not only in the table's last column.
    var stuck = rows.filter(function(t){ return (t.saleWaits || t.saleRefused) && t.note; });
    return lead + '<p class="eng-status-line">' + state + ' <span class="crd-dim">Last mirror run ' + escapeHtml(rglEt(m.lastRunIso)) + '.</span></p>' +
      (stuck.length ? '<ul class="eng-notes eng-stuck">' + stuck.map(function(t){ return '<li><b>' + escapeHtml(t.symbol || '') + '</b> <span class="crd-dim">' + escapeHtml(t.madeBy || engName(t.engine)) + '</span>: ' + escapeHtml(t.note) + '</li>'; }).join('') + '</ul>' : '') + sizeLine + engGapNote(rows) +
      slpKpis([
        ['Orders tracked', String(rows.length)],
        ['Filled', String(byOut('filled')), 'Every contract or share asked for was bought'],
        ['Partly filled', String(byOut('partial')), 'Some of the size filled; the rest did not inside the allowed price range. Only what filled is held and sold'],
        ['Missed', String(byOut('missed')), 'The entry order did not fill inside the allowed price range'],
        ['Not bought (shared)', String(rows.filter(function(t){ return t.state === 'skipped'; }).length), 'The same contract was already held by another engine'],
        ['Avg entry gap', avgGap == null ? '—' : slpPts(avgGap, 1) + '%', 'Paper fill against the engine’s entry price; above zero means the paper account paid more'],
        ['Avg paper result', engPnl(avgPaper), 'Closed paper trades only'],
      ]) +
      (id === 'all' && h ? engMirrorCountHtml(m, h) : '') +
      (issues.length ? '<ul class="eng-notes">' + issues.map(function(i){ return '<li>' + escapeHtml(i.message || i.code) + '</li>'; }).join('') + '</ul>' : '') +
      (rows.length ? '<h4 class="eng-wb-head">' + (id === 'all' ? 'Webull results by engine' : 'Webull results by setup') + '</h4>' + engWbByEngineHtml(rows, id !== 'all') : '') +
      '<p class="evb-note">Entry and Exit show the paper fill, with the engine’s own price and the gap between them underneath.</p>' +
      engMirrorTable(rows, id === 'all') +
      '<p class="evb-note">Downloads (every engine): <a href="/api/auth/webull-mirror?format=csv&amp;scope=engines">fills CSV</a> · <a href="/api/auth/webull-mirror?format=orders&amp;scope=engines">every order attempt CSV</a>. The Top Picks fills stay on the Track Record’s Real fills tab.</p>';
  }

  // ---- All engines ----------------------------------------------------------
  // The money-leak fixes of 17 November 2026 and whether each is on (Owner
  // Settings → Data & desks → Strategy engines).
  // The live data pack (20 November 2026): what was added to gather more
  // live market data, each part with its Owner Settings switch.
  function engLivePackHtml(d){
    var fx = (d.fixes || []).filter(function(f){ return f.step === 5; });
    var tr = (d.trialSwitches || []).filter(function(t){ return t.date === '2026-11-20'; });
    var rot = (d.engines || []).filter(function(e){ return e.id === 'rotation'; })[0];
    if (!fx.length && !tr.length && !rot) return '';
    var li = function(on, label, who){ return '<li>' + engPill(on ? 'On' : 'Off', on ? 'evb-s-pass' : 'evb-s-fail') + ' ' + escapeHtml(label) + ' <span class="crd-dim">(' + escapeHtml(who) + ')</span></li>'; };
    var rows = fx.map(function(f){ return li(f.on, f.label, (f.engines || []).map(engName).join(', ')); }).join('') +
      tr.map(function(t){ return li(t.on, t.label, engName(t.engine)); }).join('') +
      (rot ? li(!rot.switchedOff, 'Multi-asset rotation: the three strongest of ten funds each month, a live test', 'core engine') : '');
    return slpSection('eng-all-live', 'Live data pack (20 November 2026)', '<p class="evb-note">Added to gather more live market data from quality trades. The history test could not settle these, so they run live in the Webull paper account and the live record decides. The Flow engine had opened nothing, because most flagged option prints cannot be read as bought or sold, so two paper trials read Webull large-order flow and call volume with the stock rising instead. The earnings run-in buys shares when the options are rich, Reversion and Macro size without their setup score (their higher scores did worse in the test), Reversion’s bounce entries log whether news explains the drop, and the Multi-asset rotation can own gold, silver, oil, small caps or Asia when US large caps are not leading. Each has its own switch in Owner Settings (Data & desks → Strategy engines); each change is logged as new rules, never a reset.</p><ul class="eng-notes eng-fixes">' + rows + '</ul>');
  }
  // The downtrend pack (20 November 2026): more Fundamentals puts, the put
  // cap, the news gate, market-risk sizing and the Downside puts engine,
  // each with its Owner Settings switch.
  function engDownPackHtml(d){
    var fx = (d.fixes || []).filter(function(f){ return f.step === 6; });
    var dwn = (d.engines || []).filter(function(e){ return e.id === 'downside'; })[0];
    if (!fx.length && !dwn) return '';
    var li = function(on, label, who){ return '<li>' + engPill(on ? 'On' : 'Off', on ? 'evb-s-pass' : 'evb-s-fail') + ' ' + escapeHtml(label) + ' <span class="crd-dim">(' + escapeHtml(who) + ')</span></li>'; };
    var z = d.sizing, cap = z && z.putMaxQty ? z.putMaxQty : null;
    var rows = fx.map(function(f){ return li(f.on, f.label, (f.engines || []).length > 2 ? 'every signal engine' : (f.engines || []).map(engName).join(', ')); }).join('') +
      (cap ? li(true, 'A risk-sized put buys 1 to ' + cap + ' contract' + (cap === 1 ? '' : 's') + ' (calls keep ' + (z.maxQty || 200) + ')', 'every signal engine') : '') +
      (dwn ? li(!dwn.switchedOff, 'Downside puts: puts only, only on a risk-off market tape, on stocks that just lost their 200-day; half the risk budget, a live test', 'new signal engine') : '');
    return slpSection('eng-all-down', 'Downtrend pack (20 November 2026)', '<p class="evb-note">Added for a falling market. Fundamentals can hold five puts instead of two. Every signal engine reads the news before a new trade: a news spike with a souring tone holds back a new long on that stock, and a brightening one holds back a new put (the held-back trade is tracked as a shadow trade, so the gate gets its own record). New longs are sized down with the market tape Top Picks uses, by its own multiplier (0.4x in severe risk-off); puts keep their size. Downside puts only buys puts, and only while that tape reads risk-off. In the 2007-2026 history test puts on stocks losing their 200-day lost money under every market gate that could be tested, and the tape, the bubble tracker and the news have no stored history, so these run live and the paper record decides. Each has its own switch in Owner Settings (Data &amp; desks → Strategy engines); each change is logged as new rules, never a reset.</p><ul class="eng-notes eng-fixes">' + rows + '</ul>');
  }
  // The VIX and rates pack (21 November 2026): two pauses on new tech longs,
  // the VIX-rollover paper trial, and Momentum's sector switch and
  // volatility target, each with its Owner Settings switch.
  function engHedgePackHtml(d){
    var fx = (d.fixes || []).filter(function(f){ return f.step === 8; });
    var tr = (d.trialSwitches || []).filter(function(t){ return t.id === 'vixRollover'; });
    if (!fx.length && !tr.length) return '';
    var li = function(on, label, who){ return '<li>' + engPill(on ? 'On' : 'Off', on ? 'evb-s-pass' : 'evb-s-fail') + ' ' + escapeHtml(label) + ' <span class="crd-dim">(' + escapeHtml(who) + ')</span></li>'; };
    var who = function(f){ var e = f.engines || []; return e.length > 2 ? 'every signal engine but Reversion' : e.map(engName).join(', '); };
    var rows = fx.map(function(f){ return li(f.on, f.label, who(f)); }).join('') + tr.map(function(t){ return li(t.on, t.label, engName(t.engine) + ', paper trial'); }).join('');
    return slpSection('eng-all-hedge', 'VIX and rates pack (21 November 2026)', '<p class="evb-note">From the test of rotating out of tech against hedging: buying puts or inverse funds lost money at every VIX level and option length tried, so nothing here hedges. While the VIX is jumping but still under 25, or while rate hikes are priced and QQQ is under its 200-day average, the signal engines open no new call or share trade on tech stocks or index funds (the held-back trades are tracked as shadow trades). Puts, paper trials and other stocks are not paused, and neither is Reversion, whose dip buys are what a VIX jump sets up. When a VIX spike rolls over, Macro buys QQQ shares for 20 sessions as a paper trial. When QQQ breaks below its 10-month average while SPY does not, the Momentum basket holds the three strongest non-tech sector funds instead of tech stocks, and its new monthly lots are cut when the basket swings more than 35% a year. In the engines’ 2007-2026 history test the pack made about $36,000 more on the signal engines, ahead in both halves, almost all from the rollover trial (the pauses alone were about even and trimmed drawdowns a little), and Momentum’s worst drop went from -40.8% to -29.5% for 0.6 points a year less. Each has its own switch in Owner Settings (Data & desks → Strategy engines); each change is logged as new rules, never a reset.</p><ul class="eng-notes eng-fixes">' + rows + '</ul>');
  }
  // The strategy review pack (2 December 2026): the extreme-fear put brake,
  // call relief into the engines, netting the book, the theme cap, the dip
  // ladder, the vehicle by IV, measure-only learning, three paper trials and
  // the wide-list Momentum shadow, each with its Owner Settings switch.
  function engReviewPackHtml(d){
    var fx = (d.fixes || []).filter(function(f){ return f.step === 17; });
    var tr = (d.trialSwitches || []).filter(function(t){ return t.date === '2026-12-02'; });
    if (!fx.length && !tr.length) return '';
    var li = function(on, label, who){ return '<li>' + engPill(on ? 'On' : 'Off', on ? 'evb-s-pass' : 'evb-s-fail') + ' ' + escapeHtml(label) + ' <span class="crd-dim">(' + escapeHtml(who) + ')</span></li>'; };
    var who = function(f){ var e = f.engines || []; return e.length > 2 ? 'every signal engine' + (e.indexOf('downside') >= 0 ? ' and Downside puts' : '') : e.map(engName).join(', '); };
    var wm = d.wideMomentum;
    var rows = fx.map(function(f){ return li(f.on, f.label, who(f)); }).join('') + tr.map(function(t){ return li(t.on, t.label, engName(t.engine) + ', paper trial'); }).join('') +
      (wm && !wm.error ? li(!!wm.on, 'Wide-list Momentum shadow basket: the Momentum rule on about 520 S&P 500 and Nasdaq-100 names beside the covered list', 'paper only, never traded') : '') +
      '<li>' + engPill('Done', 'evb-s-pass') + ' Shadow variants: each shows a projected read date. Replayed on the 2007-2026 bench on real implied volatility; the washout-bounce shares and the earnings run-in shares variants are merged into their engines (since 2 December each of those calls is bought with a shares twin on the same signal), and the yields-falling 60-day calls variant ended (about 4 signals a year, too few to reach 30 paired closes) <span class="crd-dim">(Reversion, Earnings &amp; events, Macro)</span></li>';
    return slpSection('eng-all-review', 'Strategy review pack (2 December 2026)', '<p class="evb-note">From the strategy review of every book. Puts were the biggest leak on the Webull paper account, most of them bought after the 20 November low with fear and greed at 9 to 19, so no engine opens a new put while it reads under 20 (the skipped put is a shadow trade; the earnings straddle trial is not held back). While the Top Picks call relief is on, the engines buy longs at full size and Downside opens no put. A trade against a side another engine or Top Picks holds opens at half size, and no new long goes into a sector group that already holds 10% of the account in open engine longs (a quarter of the open engine longs when no account value is read; on the account since 4 December 2026). Reversion buys a held washout again in half-size share steps, 1 ATR deeper each time. With an option plus a shares twin, rich or very rich options buy the shares only (on the 2007-2026 bench on real implied volatility the very rich option trades lost about $342,000, in both halves). Learning records what it would do and applies none of it. Three paper trials start a live record, and a shadow basket shows how much of Momentum’s record comes from the hand-picked covered list. Each has its own switch in Owner Settings (Data &amp; desks → Strategy engines); off puts that part back for new trades. Open trades keep their exits. Nothing here changes a Top Pick.</p><ul class="eng-fixes">' + rows + '</ul>');
  }
  // Its live reads on All engines: what each rule sees at the latest run.
  function engReviewNowHtml(d){
    var rv = d.review;
    if (!rv) return '';
    if (rv.error) return slpSection('eng-all-review-now', 'Strategy review pack: what it reads now', '<p class="hint">Could not be read (' + escapeHtml(rv.error) + ').</p>');
    var pb = rv.putBrake || {}, rl = rv.relief || {}, th = rv.theme || {}, dl = rv.dipLadder || {}, hy = rv.hy;
    var off = function(o){ return o && o.on === false ? ' ' + engPill('Switched off', 'evb-s-fail') : ''; };
    var lis = [];
    lis.push('<li><b>Put brake:</b> ' + (pb.read ? 'CNN fear and greed ' + pb.read.score + ' (' + escapeHtml(engDay(pb.read.asOf)) + '). ' + (pb.active ? '<span class="sig-neg">No new engine put while it is under ' + pb.below + '.</span>' : 'Not under ' + pb.below + ': puts may open.') : 'No usable reading (' + escapeHtml(pb.why || 'none') + '), so the brake does not hold anything back.') + off(pb) + '</li>');
    lis.push('<li><b>Call relief:</b> ' + (rl.active ? 'On: engine longs at full size, no new Downside put.' : 'Not active' + (rl.reason ? ' (' + escapeHtml(rl.reason) + ')' : '') + '.') + off(rl) + '</li>');
    var onNav = th.basis === 'account';
    var groups = (th.groups || []).map(function(g){ var at = g.atCap != null ? g.atCap : (th.openLongs >= th.minOpen && g.pct != null && g.pct >= th.capPct); return '<tr><td class="l">' + escapeHtml(g.group) + '</td><td class="num">' + engUsd(g.usd).replace('+', '') + '</td><td class="num">' + (g.pct != null ? g.pct + '%' : '—') + '</td>' + (onNav ? '<td class="num">' + (g.pctNav != null ? g.pctNav + '%' : '—') + '</td>' : '') + '<td>' + (at ? engPill('At the cap: no new long', 'evb-s-collect') : engPill('Room', 'evb-s-pass')) + '</td></tr>'; }).join('');
    lis.push('<li><b>Theme cap:</b> ' + (th.openLongs || 0) + ' open engine long' + (th.openLongs === 1 ? '' : 's') + ' worth ' + engUsd(th.usd).replace('+', '') + (onNav ? '; a group holding ' + th.navCapPct + '% of the account (' + engUsd(th.navCapUsd).replace('+', '') + ') or more takes no new long.' : th.openLongs < th.minOpen ? '; the cap reads once ' + th.minOpen + ' are open.' : '; a group at ' + th.capPct + '% or more of the engine longs takes no new long (no account value read, so the cap is not on the account).') + off(th) + '</li>');
    lis.push('<li><b>Net the book:</b> a trade against a held side opens at ' + slpNum((rv.oppositeHalf && rv.oppositeHalf.mult) || 0.5, 1) + 'x.' + off(rv.oppositeHalf) + '</li>');
    lis.push('<li><b>Dip ladder:</b> ' + (dl.open || 0) + ' step' + (dl.open === 1 ? '' : 's') + ' open (Reversion washout and capitulation names, ' + (dl.stepAtr || 1) + ' ATR deeper each time, ' + (dl.maxSteps || 3) + ' buys a name at most, ' + Math.round((dl.addBudgetX || 0.5) * 100) + '% of the budget each).' + off(dl) + '</li>');
    var tb = rv.twinBudget;
    if (tb) lis.push('<li><b>One budget per signal:</b> ' + (tb.on ? 'an option and its shares twin split one risk budget (' + Math.round((tb.optionShare || 0.5) * 100) + '% to the option, the rest to the shares).' : 'each leg takes a whole budget.') + off(tb) + '</li>');
    lis.push('<li><b>Vehicle by IV</b> and <b>measure-only learning:</b> ' + (rv.ivVehicle && rv.ivVehicle.on ? 'on' : 'vehicle off') + ', ' + (rv.learnMeasure && rv.learnMeasure.on ? 'on' : 'learning acts') + '.</li>');
    lis.push('<li><b>High-yield spreads</b> (Macro’s HYG trial): ' + (hy ? slpNum(hy.oas, 2) + '% (' + escapeHtml(engDay(hy.date)) + '), 63-session peak ' + slpNum(hy.peak63, 2) + '%, the year’s 80th percentile ' + slpNum(hy.p80, 2) + '%, ' + slpPts(hy.chg20, 2) + ' in 20 sessions. ' + (hy.ease ? '<b>Easing from a wide peak: the trial may buy HYG.</b>' : 'Not an easing from a wide peak.') : 'no reading at the last run') + '</li>');
    var themeTable = groups ? slpTable(onNav ? [['Sector group', 'l'], ['Open longs', 1], ['Share of longs', 1], ['Of the account', 1], ['New longs']] : [['Sector group', 'l'], ['Open longs', 1], ['Share', 1], ['New longs']], groups) : '';
    return slpSection('eng-all-review-now', 'Strategy review pack: what it reads now', '<ul class="eng-notes">' + lis.join('') + '</ul>' + themeTable + engWideMomHtml(d.wideMomentum));
  }
  // The wide-list Momentum shadow basket beside the covered-list one.
  function engWideMomHtml(w){
    if (!w || w.error) return w && w.error ? '<p class="hint">Wide-list Momentum could not be read (' + escapeHtml(w.error) + ').</p>' : '';
    if (!w.on && !w.started) return '';
    if (!w.started) return '<h4 class="eng-sub-h">Wide-list Momentum (shadow)</h4><p class="hint">Starts at the first run with the wide tier’s stored closes.</p>';
    var row = function(label, b){ return b ? '<tr><td class="l">' + label + '</td><td class="num">' + engPnl(b.retPct, 1) + '</td><td>' + escapeHtml(b.month || '—') + '</td><td class="l">' + (b.hold && b.hold.length ? escapeHtml(b.hold.join(', ')) : '<span class="crd-dim">' + escapeHtml(b.why || 'in cash') + '</span>') + '</td></tr>' : ''; };
    var rows = row('Wide list' + (w.names ? ' (' + w.names + ' names)' : ''), w.wide) + row('Covered list', w.covered) + (w.spy ? '<tr><td class="l">SPY</td><td class="num">' + engPnl(w.spy.retPct, 1) + '</td><td></td><td></td></tr>' : '');
    return '<h4 class="eng-sub-h">Wide-list Momentum (shadow)' + (w.on ? '' : ' ' + engPill('Switched off', 'evb-s-fail')) + '</h4><p class="evb-note">' + escapeHtml(w.note || '') + ' Since ' + escapeHtml(engDay(w.since)) + '. The covered list was picked with hindsight: on the bench a hindsight-free list made about 9.9% a year against about 24%.</p>' +
      slpTable([['Basket', 'l'], ['Since start', 1], ['Month'], ['Holds', 'l']], rows);
  }
  function engFixesHtml(d){
    var all = d.fixes || [];
    if (!all.length) return '';
    var li = function(f){ return '<li>' + engPill(f.on ? 'On' : 'Off', f.on ? 'evb-s-pass' : 'evb-s-fail') + ' ' + escapeHtml(f.label) + ' <span class="crd-dim">(' + (f.engines || []).map(function(id){ return escapeHtml(engName(id)); }).join(', ') + ')</span></li>'; };
    var list = all.filter(function(f){ return !(f.step >= 4); }), honest = all.filter(function(f){ return f.step === 4; });
    var rows = list.map(li).join('');
    var z = d.sizing, fg = d.fear;
    var honestHtml = honest.length ? slpSection('eng-all-honest', 'Honest paper trades (19 November 2026)', '<p class="evb-note">These make the paper record count what a real account would pay and hold. They were not picked from the history test. Option trades book the ask going in and the bid coming out, so the spread is a cost in the record (stops and targets still fire on the mid). Each trade is sized to risk about ' + (z && z.budget ? engUsdWord(z.budget) : 'the risk budget') + ', 1 to ' + ((z && z.maxQty) || 200) + ' contracts (1 to 25 until 23 November, 1 to 10 until 20 November), and a conviction multiplier of ' + slpNum((z && z.convMin) || 0.5, 1) + 'x to ' + slpNum((z && z.convMax) || 2, 0) + 'x moves it with how far the score clears the bar, the Allocator’s read, whether the options are cheap or rich, the spread, and what is already open in the name and its sector group; every trade keeps its flat size beside it. Technicals trades shares only. Reversion’s washout bounce stands aside after a 7% one-day drop. The extreme-fear bounce is a labeled test: one call and a shares twin when fear and greed is under ' + ((fg && fg.below) || 25) + ', each with its own fills. Each has its own switch in Owner Settings (Data & desks → Strategy engines), and the record splits at a new rules version, never reset.' + (fg ? ' Fear and greed at the last run: ' + slpNum(fg.score, 0) + ' (' + escapeHtml(fg.source || 'CNN') + (fg.stale ? ', stale' : '') + ')' + (fg.score < fg.below && !fg.stale ? ', under ' + fg.below + ': the test can open.' : '.') : ' No fear and greed reading reached the last run, so the test opened nothing.') + '</p><ul class="eng-notes eng-fixes">' + honest.map(li).join('') + '</ul>' + (z && z.compare ? engSizingHtml(z.compare, d) : '')) : '';
    return engReviewPackHtml(d) + engHedgePackHtml(d) + engDownPackHtml(d) + engLivePackHtml(d) + honestHtml + slpSection('eng-all-fixes', 'Rule fixes from the history replay', '<p class="evb-note">On 17 November 2026 every 2007 to 2026 history-test trade was replayed with other entries, exits and contracts. The ' + (['no', 'one', 'two', 'three', 'four', 'five', 'six'][list.length] || list.length) + ' changes below helped in both halves of the history and still helped when the whole history was run again with each one switched off in turn. A fifth, no take-profit on Macro’s yields-falling TLT calls, looked better trade by trade but made less in that full run (each call held longer and blocked the next TLT signal), so it was not made. Each change has its own switch in Owner Settings (Data & desks → Strategy engines); off puts that part back for new trades. They were picked from the same history they are scored on, so the live record decides: each engine’s Track record tab shows its setups live against the test.</p><ul class="eng-notes eng-fixes">' + rows + '</ul>');
  }
  // The Changes view (2026-11-29): the dated rule packs, then the change log
  // with the same change on several engines on one row and the Rules version
  // column only when a change carries one. Built only when the view is open.
  function engChangesHtml(d){
    var list = d.changes || [], groups = [], byKey = {};
    list.forEach(function(c){
      var day = engDay(c.date || c.iso), key = day + '|' + (c.v || '') + '|' + (c.text || '');
      var g = byKey[key];
      if (!g){ g = byKey[key] = { day: day, v: c.v || '', text: c.text || '', engines: [] }; groups.push(g); }
      var nm = engName(c.engine); if (g.engines.indexOf(nm) < 0) g.engines.push(nm);
    });
    var withV = groups.some(function(g){ return g.v; });
    var head = [['Date'], ['Engines', 'l']].concat(withV ? [['Rules version']] : []).concat([['What changed', 'l']]);
    var log = groups.length ? '<p class="evb-note">' + list.length + ' change' + (list.length === 1 ? '' : 's') + ' in ' + groups.length + ' row' + (groups.length === 1 ? '' : 's') + ': the same change on several engines shares a row.</p>' +
      slpTable(head, groups.map(function(g){ return '<tr><td>' + escapeHtml(g.day) + '</td><td class="l">' + escapeHtml(g.engines.join(', ')) + '</td>' + (withV ? '<td>' + escapeHtml(g.v) + '</td>' : '') + '<td class="l">' + escapeHtml(g.text) + '</td></tr>'; }).join(''))
      : '<p class="hint">No engine has changed a rule yet.</p>';
    return slpSection('eng-all-changes', 'Rule changes the engines made', log) + engFixesHtml(d);
  }
  // The management pack (2026-12-01): the lead engines and what the lead
  // step added, the scale-out sales and the management runs.
  function engManageHtml(m){
    if (!m) return '<p class="hint">The management pack has not run yet.</p>';
    var lead = m.lead || {}, sc = m.scale || {}, rule = sc.rule || {}, mg = m.manage || {};
    var leadRows = (m.leads || []).map(function(l){
      var st = l.off ? engPill('Stepped back ' + engDay(l.off.date), 'evb-s-fail') : l.on ? engPill('Lead', 'evb-s-pass') : engPill('Not lead', 'evb-s-collect');
      return '<tr><td class="l"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(l.engine) + '">' + escapeHtml(l.name) + '</button></td><td>' + st + '</td><td class="num">' + (l.open || 0) + '</td><td class="num">' + (l.closed || 0) + '</td><td class="num">' + engPnl(l.avgPct, 1) + '</td><td class="num ' + slpSign(l.usd) + '">' + engUsd(l.usd) + '</td><td class="num ' + slpSign(l.addedUsd) + '">' + engUsd(l.addedUsd) + '</td></tr>';
    }).join('');
    var leadTable = leadRows ? slpTable([['Engine', 'l'], ['Status'], ['Open lead trades', 1], ['Closed', 1], ['Average', 1, 'Average result of its closed lead trades, in % of the entry'], ['Dollars', 1], ['Added by the lead step', 1, 'Dollars made by the lead trades less what the same trades made at their size before the lead step: what the bigger size added or cost']], leadRows) : '';
    var leadNote = '<p class="evb-note">Macro is picked for the market ahead and Reversion for today’s. A lead engine’s share setups are sized ' + slpNum(lead.mult || 1.5, 1) + 'x when the Allocator rates the setup above 1x, with ' + (lead.slots || 2) + ' more slots and ' + (lead.perRun || 1) + ' more new trade a run; the size never goes past ' + slpNum(lead.combinedMax || 2, 0) + 'x with every other step, and the loser brake still cuts it. Options are not tilted. An engine steps back on its own once ' + (lead.offN || 20) + ' or more of its lead trades have closed and together they average a loss with t under ' + slpNum(lead.offT != null ? lead.offT : -1, 0) + '; picking the leads again starts a fresh record. Owner Settings → Data &amp; desks → Strategy engines → Lead engines picks them or turns the tilt off.</p>';
    var trims = (sc.recent || []).length ? slpTable([['Sold', 'l'], ['Trade', 'l'], ['Part', 1], ['Result at the sale', 1]], sc.recent.map(function(x){
      return '<tr><td class="l">' + escapeHtml(rglEt(x.iso)) + '</td><td class="l"><b>' + escapeHtml(x.symbol || '') + '</b> ' + escapeHtml(engName(x.engine)) + ' <span class="crd-dim">' + escapeHtml(x.tradeId || '') + '</span></td><td class="num">' + x.qty + ' of ' + x.of + (x.kind === 'shares' ? ' shares' : ' contracts') + '</td><td class="num">' + engPnl(x.pnlPct, 1) + '</td></tr>';
    }).join('')) : '<p class="hint">No part sold yet.</p>';
    var scaleNote = '<p class="evb-note">An option trade on a setup that holds to its session limit, with ' + (rule.minQty || 2) + ' or more contracts, sells ' + Math.round((rule.optFrac || 0.5) * 100) + '% the first time it is up ' + (rule.optAtPct || 50) + '% at the mid; a share trade of ' + (rule.minShares || 3) + ' or more shares sells a third at ' + (rule.sharesAtr || 2) + ' ATR over the entry. The rest keeps its own exits, and the record blends the two parts into one result. Webull sells the same part. ' + (sc.on ? 'On (Owner Settings → Engines scale out of winners turns it off for new sales). ' : 'Off: in the 2007-2026 history test it cut Reversion from about $195,000 to $158,000 and Macro from about +$11,000 to -$3,000, because the winners it cut short were worth more than the extra wins. Owner Settings → Engines scale out of winners turns it on. ') + (sc.open || 0) + ' open trade' + (sc.open === 1 ? ' has' : 's have') + ' sold part, ' + (sc.waiting || 0) + ' more ' + (sc.waiting === 1 ? 'has' : 'have') + ' a plan to; ' + (sc.closed || 0) + ' closed trade' + (sc.closed === 1 ? '' : 's') + ' sold part, and selling part added ' + engUsd(sc.addedUsd) + ' against holding all of it to the same exit.</p>';
    var runs = '<p class="evb-note">Management passes: ' + (mg.on ? 'on' : 'switched off (Owner Settings → Engines manage open trades at 10:00 and 13:30 ET)') + '. At the 10:00 and 13:30 ET builds the signal engines mark and review every open trade and close or trim what has hit an exit; nothing new opens and nothing is learned there. The Webull paper account copies those exits right after. ' + (mg.last ? 'Last pass ' + escapeHtml(rglEt(mg.last.iso)) + ': ' + (mg.last.closed || 0) + ' closed, ' + (mg.last.trimmed || 0) + ' trimmed (' + (mg.runs || 0) + ' in the run log).' : 'None has run yet.') + ' ' + (m.reviewed || 0) + ' open trade' + (m.reviewed === 1 ? ' carries' : 's carry') + ' a review; open a row of the open-trades table for its plan and latest review.</p>';
    return leadNote + leadTable + '<h4 class="eng-sub-h">Scale-out sales</h4>' + scaleNote + trims + '<h4 class="eng-sub-h">Management passes</h4>' + runs;
  }
  // ---- Per-engine sizing (2026-12-02, lib/engines/nav-sizing.mjs) ----------
  // Each engine's share of the account a trade, its record factor, the core
  // sleeves and the caps, in dollars at the account value the run used.
  function engNavHtml(n, d){
    if (!n) return '<p class="hint">Per-engine sizing has not run yet.</p>';
    function d0(v){ return v == null || !isFinite(v) ? '—' : engUsdWord(Math.round(v)); }
    if (!n.on) return '<p class="evb-note">Off: engine trades use the fixed dollar budget (Owner Settings → Data &amp; desks → Strategy engines → Size engine trades from the account’s value).</p>';
    if (!n.nav) return '<p class="evb-note">On, but no account value yet' + (n.why ? ' (' + escapeHtml(n.why) + ')' : '') + ', so this run used the fixed dollar budget. The Webull mirror saves the paper account’s value at its next run; Owner Settings → Account value when Webull’s is not read stands in meanwhile.</p>';
    var rows = (n.engines || []).map(function(e){
      var rec = e.n >= 30 ? e.n + ' closed, t ' + slpNum(e.t, 1) + ', aims at ' + slpNum(e.target, 2) + 'x' : e.n + ' of 30 closed trades';
      return '<tr><td class="l"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(e.id) + '">' + escapeHtml(e.name) + '</button></td><td class="num">' + slpNum(e.pct, 2) + '%</td><td class="num">' + slpNum(e.factor, 2) + 'x</td><td class="num"><b>' + d0(e.budgetUsd) + '</b></td><td class="l crd-dim">' + escapeHtml(rec) + '</td></tr>';
    }).join('');
    var core = (n.core || []).map(function(c){
      return '<tr><td class="l"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + '</button></td><td class="num">' + slpNum(c.pct, 1) + '%</td><td class="num"><b>' + d0(c.lotUsd) + '</b></td><td class="num">' + (c.volTargetPct != null ? c.volTargetPct + '%' : '—') + '</td></tr>';
    }).join('');
    var C = n.caps || {}, P = n.pcts || {};
    var caps = [['One share position', C.sharePosUsd, P.sharePos], ['One option’s premium', C.optionPremUsd, P.optionPrem], ['One stock across the engines', C.nameUsd, P.name], ['Open risk, every signal trade', C.openRiskUsd, P.openRisk], ['Option premium held', C.premiumUsd, P.premium], ['Engine stock, core included', C.stockUsd, P.stock], ['Cash kept at Webull', C.cashFloorUsd, P.cashFloor]].map(function(r){
      return '<tr><td class="l">' + escapeHtml(r[0]) + '</td><td class="num">' + slpNum(r[2], 1) + '%</td><td class="num">' + d0(r[1]) + '</td></tr>';
    }).join('');
    var src = n.source === 'webull' ? 'the Webull paper account’s value read ' + escapeHtml(rglEt(n.asOf)) : 'the Owner Settings account value (Webull’s was not read in the last 5 days)';
    return '<p class="evb-note">Each engine risks its own share of the account a trade, set by how it trades, and still sizes from its own stop, premium at risk or report move and its own conviction. Account value <b>' + d0(n.nav) + '</b>, from ' + src + (n.scale !== 1 ? ', scale ' + slpNum(n.scale, 2) + 'x' : '') + '. Top Picks at Webull risk ' + d0(n.topPicksUsd) + ' a trade. The record factor starts at 1x and moves 0.1x a week toward its aim once an engine has 30 closed trades sized this way (0.5x to 1.5x). Trades opened before 2 December 2026 keep their size' + ((d.engines || []).some(function(x){ return x.resize; }) ? ', except core holdings, which are brought to size at the monthly checks from January 2027' : '') + '; paper trials keep their fixed lots.' + (n.why ? ' ' + escapeHtml(n.why) + '.' : '') + '</p>' +
      slpTable([['Engine', 'l'], ['Risk a trade', 1, 'Share of the account one trade may lose at its stop (the whole premium for a Downside put), before conviction'], ['Record factor', 1], ['In dollars', 1], ['Record', 'l']], rows) +
      '<h4 class="eng-sub-h">Core holdings</h4>' + slpTable([['Engine', 'l'], ['Each holding', 1], ['In dollars', 1], ['Volatility target', 1, 'At each monthly read a holding is cut to this yearly volatility over its own; the rest stays in T-bills']], core) +
      '<h4 class="eng-sub-h">Caps</h4>' + slpTable([['Cap', 'l'], ['Of the account', 1], ['In dollars', 1]], caps) +
      '<p class="evb-note">An option also buys at most ' + (C.oiPct || 10) + '% of its open interest. A share trade with a report inside its hold counts at least 1.25x the stock’s typical report move as its risk a share.</p>';
  }
  // The Open cell of a signal engine (2026-12-11): trades holding a slot of
  // the slots it may use, then what rides outside the slots (shares twins,
  // paper trials, a setup's own pool) and the open result of every open
  // trade. Before, the count took in twins and trials ("11 of 10") and the
  // dollars only the option trades.
  function engBesideSlots(u){
    var extra = [];
    if (u.twins) extra.push('+' + u.twins + (u.twins === 1 ? ' twin' : ' twins'));
    if (u.trials) extra.push('+' + u.trials + (u.trials === 1 ? ' trial' : ' trials'));
    if (u.pooled) extra.push('+' + u.pooled + ' in its own pool');
    return extra;
  }
  function engSlotCell(c){
    var u = c.slotUse;
    if (!u) return c.open + ' of ' + c.slots + (c.open ? '<div class="crd-dim ' + slpSign(c.openUsd) + '">' + engUsd(c.openUsd) + '</div>' : '');
    var extra = engBesideSlots(u);
    var any = u.used + u.twins + u.trials + u.pooled;
    return u.used + ' of ' + c.slots + (extra.length ? '<div class="crd-dim">' + extra.join(' · ') + '</div>' : '') + (any ? '<div class="crd-dim ' + slpSign(u.openUsd) + '">' + engUsd(u.openUsd) + '</div>' : '');
  }
  function engAllHtml(d){
    var f = d.flagshipStats;
    var rows = (d.compare || []).map(function(c){
      var st = d.mode === 'off' ? engPill('Off', 'evb-s-fail') : c.switchedOff ? engPill('Switched off', 'evb-s-fail') : (d.mode === 'pause' || c.paused) ? engPill('Paused', 'evb-s-collect') : engPill('Trading', 'evb-s-pass');
      if (c.core){
        // A core engine: its holdings in % of the share price, and the S&P line.
        var x = c.shares || {}, b = c.bench;
        return '<tr><td class="eng-cmp-name"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(c.id) + '"><b>' + escapeHtml(c.name) + '</b></button><div class="crd-dim">' + escapeHtml(c.tag) + ' · core, ' + (c.slotUse && c.slotUse.ofParts ? 'a quarter a week' : 'monthly') + ' · shares' + (b && b.pct != null ? ' · ' + slpPts(b.pct, 1) + '% vs SPY ' + slpPts(b.spyPct, 1) + '% since it started' : '') + '</div></td><td>' + st + '</td><td class="num">' + (c.slotUse && c.slotUse.ofParts ? c.open + (c.open === 1 ? ' name' : ' names') + '<div class="crd-dim">up to ' + c.slots + ' a quarter</div>' : c.open + ' of ' + c.slots) + (c.open ? '<div class="crd-dim ' + slpSign(x.openUsd) + '">' + engUsd(x.openUsd) + '</div>' : '') + '</td><td class="num">' + (x.n || 0) + '</td><td class="num">' + engRate(x.winRate) + '</td><td class="num">' + engPnl(x.avg, 1) + '</td><td class="num ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</td><td class="num">—</td><td class="num">—</td></tr>';
      }
      return '<tr><td class="eng-cmp-name"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(c.id) + '"><b>' + escapeHtml(c.name) + '</b></button><div class="crd-dim">' + escapeHtml(c.tag) + ' · rules ' + escapeHtml(c.rulesVersion || '') + ' · bar ' + c.bar + '</div></td><td>' + st + '</td><td class="num">' + engSlotCell(c) + '</td><td class="num">' + (c.n || 0) + '</td><td class="num">' + engRate(c.winRate) + (engRange(c.winRange) ? '<div class="crd-dim">' + engRange(c.winRange) + '</div>' : '') + '</td><td class="num">' + engPnl(c.avg) + '</td><td class="num ' + slpSign(c.usd) + '">' + engUsd(c.usd) + '</td><td class="num">' + slpNum(c.profitFactor, 2) + '</td><td class="num">' + (c.shadowN || 0) + (c.shadowAvg != null ? '<div class="crd-dim">' + slpPts(c.shadowAvg, 1) + '%</div>' : '') + '</td></tr>';
    }).join('');
    var flag = '<tr class="eng-flag-row"><td class="eng-cmp-name"><button type="button" class="eng-link" data-wf-go="picks"><b>Top Picks</b></button><div class="crd-dim">Flagship · its own pages and Track Record</div></td><td>' + engPill('Flagship', 'evb-s-ready') + '</td><td class="num">' + (f ? f.open : '—') + '</td><td class="num">' + (f ? f.n : '—') + '</td><td class="num">' + (f ? engRate(f.winRate) : '—') + '</td><td class="num">' + (f ? engPnl(f.avg) : '—') + '</td><td class="num crd-dim" colspan="3">Full record on the <button type="button" class="eng-link" data-wf-go="track">Top Picks track record</button> page</td></tr>';
    var t = d.total || {};
    // Item 3 of the 2026-11-20 review: on real implied volatility (Cboe,
    // 2007-2026) the engines' option book lost money, so option results are
    // labeled data gathering and listed after the share lines (item 2),
    // which do not hinge on option prices.
    var total = '<tr class="eng-total-row eng-data-gathering"><td class="eng-cmp-name"><b>Signal engines, options</b><div class="crd-dim">Data gathering, not evidence of an edge</div></td><td></td><td class="num">' + (t.open || 0) + '</td><td class="num">' + (t.n || 0) + '</td><td class="num">' + engRate(t.winRate) + '</td><td class="num">' + engPnl(t.avg) + '</td><td class="num ' + slpSign(t.usd) + '">' + engUsd(t.usd) + '</td><td class="num">' + slpNum(t.profitFactor, 2) + '</td><td></td></tr>';
    var ts = t.shares || null;
    var sharesRow = ts && ((ts.n || 0) + (ts.open || 0)) ? '<tr class="eng-total-row"><td class="eng-cmp-name"><b>Signal engines, share trades</b><div class="crd-dim">% of the share price, not counted above</div></td><td></td><td class="num">' + (ts.open || 0) + '</td><td class="num">' + (ts.n || 0) + '</td><td class="num">' + engRate(ts.winRate) + '</td><td class="num">' + engPnl(ts.avg, 2) + '</td><td class="num ' + slpSign(ts.usd) + '">' + engUsd(ts.usd) + '</td><td class="num">' + slpNum(ts.profitFactor, 2) + '</td><td></td></tr>' : '';
    var tc = t.core || null;
    var coreRow = tc && ((tc.n || 0) + (tc.open || 0)) ? '<tr class="eng-total-row"><td class="eng-cmp-name"><b>Core engines, holdings</b><div class="crd-dim">% of the share price, not counted above</div></td><td></td><td class="num">' + (tc.open || 0) + '</td><td class="num">' + (tc.n || 0) + '</td><td class="num">' + engRate(tc.winRate) + '</td><td class="num">' + engPnl(tc.avg, 1) + '</td><td class="num ' + slpSign(tc.usd) + '">' + engUsd(tc.usd) + '</td><td class="num">' + slpNum(tc.profitFactor, 2) + '</td><td></td></tr>' : '';
    // Paper trials (2026-11-29): their own total row, so the rows add up to
    // the open trades listed below (trials never count in the lines above).
    var tt = t.trials || null;
    var trialsRow = tt && ((tt.n || 0) + (tt.open || 0)) ? '<tr class="eng-total-row"><td class="eng-cmp-name"><b>Paper trials</b><div class="crd-dim">Scored on their own, not counted above</div></td><td></td><td class="num">' + (tt.open || 0) + '</td><td class="num">' + (tt.n || 0) + '</td><td class="num">' + engRate(tt.winRate) + '</td><td class="num">' + engPnl(tt.avg, 1) + '</td><td class="num ' + slpSign(tt.usd) + '">' + engUsd(tt.usd) + '</td><td class="num">' + slpNum(tt.profitFactor, 2) + '</td><td></td></tr>' : '';
    var cmp = slpTable([['Engine'], ['Status'], ['Open', 1, 'Trades holding a slot, of the slots it may use (shares twins and paper trials ride outside the slots and are listed under it), and the unrealized result of all its open trades on the latest marks'], ['Closed', 1], ['Win rate', 1], ['Average trade', 1], ['Dollars', 1, engSizeTip()], ['Profit factor', 1], ['Shadow trades', 1, 'Closed shadow trades and their average result']], flag + rows + sharesRow + coreRow + trialsRow + total);

    var mk = d.market || {}, env = mk.env || {}, mac = mk.macro || {};
    var envChips = ENG_ENV.map(function(k){ return env[k[0]] ? '<span class="eng-chip"><b>' + k[1] + ':</b> ' + escapeHtml(String(env[k[0]])) + '</span>' : ''; }).join('');
    var backdrop = '<div class="eng-reads"><span class="eng-chip"><b>Market type:</b> ' + escapeHtml(mk.regime && mk.regime.cell ? engCell(mk.regime.cell) : 'not labeled') + '</span>' + (mk.macroState ? '<span class="eng-chip"><b>Market tape:</b> ' + escapeHtml(engCap(mk.macroState)) + '</span>' : '') + envChips + (mk.macroEvent ? '<span class="eng-chip"><b>Last session:</b> ' + escapeHtml(String(mk.macroEvent).split('+').map(function(k){ return ENG_EVENT[k] || k; }).join(' and ')) + '</span>' : '') + '</div>' +
      '<p class="evb-note">10-year yield ' + slpNum(mac.y10, 2) + '% (' + slpPts(mac.y10Chg, 0) + ' bp in a month) · financial conditions ' + slpNum(mac.nfci, 2) + ' (' + slpPts(mac.nfciChg, 2) + ' in four weeks) · dollar ' + slpPts(mac.usdChgPct, 1) + '% in a month · VIX ' + slpNum(mac.vix, 1) + ' (' + slpNum(mac.vixRatio, 2) + 'x the 3-month) · CPI ' + slpNum(mac.cpiYoy, 1) + '% on the year. Each number is the latest one that was public at the run.</p>';

    var lr = d.lastRun, last;
    if (!lr) last = '<p class="hint">This file was carried forward by a build that did not run the engines. New trades open only at the 11:00 and 15:30 ET runs; the 10:00 and 13:30 ET builds manage open trades.</p>';
    else last = '<ul class="eng-notes">' +
      '<li><b>Opened ' + (lr.opened || []).length + ':</b> ' + ((lr.opened || []).length ? lr.opened.map(escapeHtml).join(', ') : 'nothing cleared a bar') + '</li>' +
      '<li><b>Closed ' + (lr.closed || []).length + ':</b> ' + ((lr.closed || []).length ? lr.closed.map(function(c){ return escapeHtml(c.tradeId) + ' (' + escapeHtml(engExitLabel(d, c.status)) + ', ' + slpPts(c.optionPnlPct, 1) + '%)'; }).join(', ') : 'none') + '</li>' +
      ((lr.trimmed || []).length ? '<li><b>Part sold ' + lr.trimmed.length + ':</b> ' + lr.trimmed.map(escapeHtml).join(', ') + '</li>' : '') +
      '<li><b>Shadow trades:</b> ' + (lr.shadowOpened || 0) + ' started, ' + (lr.shadowClosed || 0) + ' finished</li>' +
      '<li><b>Rule changes:</b> ' + ((lr.changes || []).length ? lr.changes.map(function(c){ return escapeHtml(engName(c.engine)) + ': ' + escapeHtml(c.text || ''); }).join(' ') : 'none') + '</li>' +
      ((lr.errors || []).length ? '<li class="sig-neg"><b>Errors:</b> ' + lr.errors.map(escapeHtml).join('; ') + '</li>' : '') + '</ul>';

    var shared = (d.shared || []).length ? slpTable([['Contract', 'l'], ['Holds the paper position', 'l'], ['Recorded without buying', 'l']], d.shared.map(function(s){
      return '<tr><td class="l"><b>' + escapeHtml(s.symbol) + '</b> ' + engStrike(s.contract.strike) + ' ' + escapeHtml(String(s.contract.optionType || '')) + ' · ' + engExp(s.contract.expiry) + '</td><td class="l">' + (s.heldBy ? escapeHtml(s.heldBy.name) + ' <span class="crd-dim">' + escapeHtml(s.heldBy.tradeId || '') + '</span>' : '—') + '</td><td class="l">' + (s.alsoOn || []).map(function(x){ return escapeHtml(x.name) + ' <span class="crd-dim">' + escapeHtml(x.tradeId || '') + '</span>'; }).join(', ') + '</td></tr>';
    }).join('')) : '<p class="hint">No contract is on more than one engine right now.</p>';


    var runs = (d.runs || []).length ? slpTable([['Run'], ['Opened', 1], ['Closed', 1], ['Shadow started', 1], ['Shadow finished', 1], ['Rule changes', 1], ['Names read', 1], ['Went first', 'l', 'The engines take turns opening new trades, one each per pass, and the engine that goes first moves on by one every run'], ['Errors', 'l']], d.runs.map(function(r){ return '<tr><td>' + escapeHtml(rglEt(r.iso)) + (r.mode && r.mode !== 'on' ? ' <span class="crd-dim">(' + escapeHtml(r.mode) + ')</span>' : '') + (r.manage ? ' <span class="crd-dim">(management' + (r.trimmed ? ', ' + r.trimmed + ' trimmed' : '') + ')</span>' : '') + '</td><td class="num">' + (r.opened || 0) + '</td><td class="num">' + (r.closed || 0) + '</td><td class="num">' + (r.shadowOpened || 0) + '</td><td class="num">' + (r.shadowClosed || 0) + '</td><td class="num">' + (r.changes || 0) + '</td><td class="num">' + (r.views == null ? '—' : r.views) + '</td><td class="l">' + (r.first ? escapeHtml(engName(r.first)) : '—') + '</td><td class="l">' + ((r.errors || []).length ? '<span class="sig-neg">' + r.errors.map(escapeHtml).join('; ') + '</span>' : '') + '</td></tr>'; }).join('')) : '<p class="hint">No run logged yet.</p>';

    var hl = d.health, health = '';
    if (hl){
      var miss = [];
      if ((hl.noChain || []).length) miss.push('no option chain this build: ' + hl.noChain.map(escapeHtml).join(', '));
      if ((hl.thinBars || []).length) miss.push('too little price history: ' + hl.thinBars.map(escapeHtml).join(', '));
      if ((hl.staleBars || []).length) miss.push('price history out of date: ' + hl.staleBars.map(escapeHtml).join(', '));
      if ((hl.badInput || []).length) miss.push('input could not be read (left out this run only): ' + hl.badInput.map(function(r){ return escapeHtml(r.symbol); }).join(', '));
      health = '<p class="evb-note">Data check at the last run: ' + hl.views + ' of ' + hl.universe + ' names had everything the engines read.' + (miss.length ? ' Left out: ' + miss.join('; ') + '.' : '') + ((hl.earnBackup || []).length ? ' Report date from Webull (the main source had none; used only to hold back new entries near the report, never to open one): ' + hl.earnBackup.map(escapeHtml).join(', ') + '.' : '') + ((hl.earnTasty || []).length ? ' Report date and time from tastytrade (neither the main source nor Webull had one; same use): ' + hl.earnTasty.map(escapeHtml).join(', ') + '.' : '') + ((hl.earnDisputed || []).length ? ' Another source has the next report on an earlier day than ours, so the engines keep away from the earlier day and open no trade for it: ' + hl.earnDisputed.map(escapeHtml).join(', ') + '.' : '') + ((hl.tastyIv || []).length ? ' Options cheap or rich read from the tastytrade past-year IV percentile (our own IV history is still short): ' + hl.tastyIv.map(escapeHtml).join(', ') + '.' : '') + '</p>' + engFlowHealthHtml(hl) + engNewsHealthHtml(hl) + engGuardHtml(hl);
    }

    var R = d.research, hist = '';
    if (R){
      var hrows = (d.engines || []).map(function(e){
        var H = e.history || {};
        function cellOf(x){ return x ? '<td class="num">' + (x.n || 0) + '</td><td class="num">' + engPnl(x.avg) + '</td><td class="num">' + (x.control ? engPnl(x.control.avg) + '<div class="crd-dim">beat ' + x.control.beat + '%</div>' : '—') + '</td>' : '<td class="num crd-dim" colspan="3">not in the long test</td>'; }
        var core = e.core && H.live && H.live.core;
        if (core) return '<tr><td><button type="button" class="eng-link" data-eng-go="' + escapeHtml(e.id) + '" data-eng-sub="history">' + escapeHtml(e.name) + '</button></td><td class="num" colspan="6">' + engPnl(core.cagr) + ' a year against SPY’s ' + engPnl(core.spyCagr) + ' (worst drop ' + slpNum(core.maxDrawdown, 0) + '% vs ' + slpNum(core.spyMaxDrawdown, 0) + '%), held as a portfolio</td></tr>';
        return '<tr><td><button type="button" class="eng-link" data-eng-go="' + escapeHtml(e.id) + '" data-eng-sub="history">' + escapeHtml(e.name) + '</button></td>' + cellOf(H.raw) + cellOf(H.live) + '</tr>';
      }).join('');
      hist = '<p class="evb-note">' + (R.data ? escapeHtml(engDay(R.data.from)) + ' to ' + escapeHtml(engDay(R.data.to)) + ', ' : '') + 'modeled option prices, 3.5% costs per round trip. "Random entries" is the average of books that bought the same kind of contract on random days. No engine shows a reliable profit after costs in this test; what it shows is whether an idea did better than random and in which markets. Open an engine for the cuts by period, market type and macro environment.</p>' +
        '<div class="acc-tscroll"><table class="acc-qtable evb-table slp-table" data-nosort><thead><tr><th rowspan="2">Engine</th><th colspan="3" class="num">Every setup, no learning</th><th colspan="3" class="num">As the engine runs</th></tr><tr><th class="num">Trades</th><th class="num">Average</th><th class="num">Random entries</th><th class="num">Trades</th><th class="num">Average</th><th class="num">Random entries</th></tr></thead><tbody>' + hrows + '</tbody></table></div>';
    }

    var mode = d.mode === 'off' ? engPill('Engines off', 'evb-s-fail') : d.mode === 'pause' ? engPill('Paused: open trades are still managed, nothing new opens', 'evb-s-collect') : engPill('Running', 'evb-s-pass');
    return '<p class="evb-lead">' + mode + ' Ten rules-only engines trade on paper beside Top Picks. Seven signal engines (since 20 November 2026 including Downside puts, a live test that buys puts only on a risk-off market tape) each have their own idea, data, score and track record and share one Webull paper account; three core engines (Trend follower, Momentum basket, and since 20 November 2026 the Multi-asset rotation, a live test) hold stock month to month, bought as stock in the same paper account. The Allocator decides which signal setups may trade in today’s market. None of them uses AI, and none can change a Top Pick, a grade or the Top Picks Track Record. Paper tracking started ' + escapeHtml(engDay(d.startedIso || d.startDate)) + '.</p>' +
      slpSection('eng-all-cmp', 'Side by side', engEvidenceNote(t) + cmp + '<p class="evb-note">Engine results are % of the entry premium, marked at each 11:00 and 15:30 ET run; the dollars count each trade at its size (' + engSizeWords() + (engRisk() ? ' since 19 November 2026; about $2,000 of premium from 17 November' : ' since 17 November 2026') + '). Setups that buy shares instead of a call (since 17 November 2026) are scored on their own line, in % of the share price. With few trades the win-rate range is wide: judge an engine on dozens of closed trades, not a week.</p>') +
      slpSection('eng-all-open', 'Open trades, every engine (' + engOpenCountWords(d) + ')', engAllOpenHtml(d)) +
      slpSection('eng-all-curve', 'Running total, every engine', engAllCurveHtml(d) + '<p class="evb-note">Closed trades only, each at its size, by the day each trade closed. Top Picks keeps its own curve on the Top Picks track record.</p>') +
      slpSection('eng-all-nav', 'Trade size from the account', engNavHtml(d.navSizing, d)) +
      slpSection('eng-all-manage', 'Lead engines and position management', engManageHtml(d.management)) +
      engReviewNowHtml(d) +
      '<p class="evb-note eng-moved">The dated rule packs and every rule change the engines made are on <button type="button" class="eng-link" data-eng-go="changes">Changes</button>; Stop new trades, the Risk dial and Avoid are on <button type="button" class="eng-link" data-eng-go="controls">Controls</button>.</p>' +
      slpSection('eng-all-market', 'What the market looks like to them', backdrop + engHistoryNowHtml(d.historyNow, d.historyTags)) +
      slpSection('eng-all-last', 'Latest run (' + escapeHtml(rglEt(d.runIso)) + ')', last + health) +
      slpSection('eng-all-shared', 'Same contract on more than one engine', '<p class="evb-note">When two engines (or an engine and Top Picks) pick the exact same ticker, strike and expiration, the paper account buys it once. Whoever held it first owns the position; the other records the trade on its own track record, labeled with who holds it.</p>' + shared) +
      (d.opposites && d.opposites.enabled ? slpSection('eng-all-opposite', 'Opposite sides of one stock', engOppositeHtml(d.opposites)) : '') +
      (d.gates ? slpSection('eng-all-gates', 'What the news, event, credit, unlock and storyline gates skipped', engGatesHtml(d.gates)) : '') +
      (d.wallCheck ? slpSection('eng-all-wall', 'Do call walls pull the price?', engWallHtml(d.wallCheck)) : '') +
      engRiskTagsHtml(d.marketRiskTags) +
      (hist ? slpSection('eng-all-hist', 'History test, 2007 to 2026', hist) : '') +
      slpSection('eng-all-webull', 'Webull paper account', engMirrorHtml('all')) +
      slpSection('eng-all-runs', 'Run log', runs);
  }

  // ---- Opposite sides (2026-11-26, measure only) -----------------------------
  // Pairs where a new engine trade took the other side of a stock another open
  // trade held (an engine's or Top Picks'), tagged at entry, and which side won
  // once both closed (lib/engines/opposite.mjs). The tags never change a trade.
  function engOppSide(x){
    var res = x.state === 'closed' ? engPnl(x.pct) + (x.usd != null ? '<div class="crd-dim ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</div>' : '') : x.state === 'open' ? '<span class="crd-dim">open</span>' + (x.pct != null ? ' ' + engPnl(x.pct) : '') : x.state === 'not-counted' ? '<span class="crd-dim">not counted</span>' : '<span class="crd-dim">not on hand</span>';
    return '<td class="l"><b>' + escapeHtml(x.name || '') + '</b> <span class="crd-dim">' + escapeHtml(String(x.side || '')) + ' · ' + escapeHtml(x.tradeId || '') + '</span></td><td class="num">' + res + '</td>';
  }
  function engOppositeHtml(b){
    var lead = '<p class="evb-note">When a new engine trade takes the other side of a stock that another open trade already holds (another engine’s, or a Top Pick’s), both are tagged when it opens. The Book risk panel on Open picks shows today’s opposite bets; this keeps their history. A pair is settled once both sides have closed; the winner is the side that made more dollars when both are engine trades (an option and a share trade move by very different percentages), else the side with the higher % return. Measure only: a tag never changes what an engine opens, closes or sizes, and nothing is written to the Top Picks record.</p>';
    if (!b.pairs) return lead + '<p class="hint">No opposite pair tagged yet. Tags start with trades opened from 26 November 2026.</p>';
    var kp = slpKpis([
      ['Pairs tagged', String(b.pairs), 'Every pair since tagging started'],
      ['Still open', String(b.open || 0), 'Pairs with at least one side still open'],
      ['Settled', String(b.settled || 0)],
      ['Newer side won', b.settled ? b.newerWon + ' of ' + b.settled : '—', 'The trade that opened against an existing one'],
      ['Both sides together', b.settled ? engPnl(b.netSumPct) : '—', 'Sum of both sides’ % results over settled pairs' + (b.netUsd != null ? '; dollars where both are engine trades: ' + engUsd(b.netUsd) : '')]
    ]);
    var split = function(label, x){ return x && x.pairs ? '<tr><td>' + label + '</td><td class="num">' + x.pairs + '</td><td class="num">' + x.settled + '</td><td class="num">' + x.newerWon + '</td><td class="num">' + x.olderWon + '</td></tr>' : ''; };
    var splits = slpTable([['Against'], ['Pairs', 1], ['Settled', 1], ['Newer won', 1], ['Older won', 1]], split('Another engine', b.engineVsEngine) + split('Top Picks', b.engineVsTopPicks));
    var eng = (b.byEngine || []).length ? slpTable([['Engine'], ['Settled pairs', 1], ['Its side won', 1], ['Its side, % summed', 1]], b.byEngine.map(function(r){ return '<tr><td>' + escapeHtml(r.name || r.engine) + '</td><td class="num">' + r.settled + '</td><td class="num">' + r.won + '</td><td class="num">' + engPnl(r.sumPct) + '</td></tr>'; }).join('')) : '';
    var rows = slpTable([['Opened'], ['Stock'], ['Newer trade', 'l'], ['Result', 1], ['Opposes', 'l'], ['Result', 1], ['Won']], (b.rows || []).map(function(p){
      var w = p.winner === 'newer' ? 'Newer' : p.winner === 'older' ? 'Older' : p.winner === 'tie' ? 'Tie' : '<span class="crd-dim">not yet</span>';
      return '<tr><td>' + escapeHtml(engDay(p.date)) + '</td><td><b>' + escapeHtml(p.symbol) + '</b></td>' + engOppSide(p.newer) + engOppSide(p.older) + '<td>' + w + '</td></tr>';
    }).join(''));
    return lead + kp + splits + (eng ? engDetails('By engine', eng) : '') + engDetails('Pairs, newest first', rows, true);
  }
  // Gate shadows (2026-12-03, measure only): every trade the news, event and
  // credit gates held back runs as a shadow trade (Fundamentals too, with
  // ENGINES_GATE_SHADOW on), and this scores them by gate
  // (lib/engines/gate-shadow.mjs gateScoreboard).
  function engGatesHtml(g){
    var lead = '<p class="evb-note">The news gate (a news spike with a souring or brightening tone), the event gate (a high-impact news event the price has not taken in yet), the credit gate (bonds in distress), the unlock gate (a big share unlock within two sessions, since 22 December 2026) and the storyline gate (a major company story getting worse, since 22 December 2026) hold back new engine trades. Each trade a gate held back runs as a shadow trade with the same exits, so the gate can be judged: if the skipped trades lose on average, the gate helped; if they make money, it cost the engine those trades. Since 3 December 2026 Fundamentals is tracked too: its gated names run as a shadow trade once, and if the gate clears and the engine buys the name for real, the shadow closes then as gate-cleared, so its result is what waiting did. Options and shares are scored apart (their % results are on different scales). A first read needs ' + g.readMin + ' closed skipped trades of one kind. Measure only: this changes no trade.' + (g.enabled ? '' : ' Fundamentals tracking is switched off in Owner Settings.') + '</p>';
    if (!g.held) return lead + '<p class="hint">No trade held back by a gate is tracked yet.</p>';
    var readWord = function(x){ if (!x || !x.closed) return '<span class="crd-dim">none closed</span>'; var r = x.read === 'helped' ? 'Helped: the skipped trades lost' : x.read === 'cost' ? 'Cost: the skipped trades made money' : x.read === 'flat' ? 'About even' : 'Too few to judge'; return escapeHtml(r); };
    var cell = function(x){ return x && x.closed ? '<td class="num">' + x.closed + '</td><td class="num">' + x.wins + '</td><td class="num">' + engPnl(x.avgPct) + '</td><td>' + readWord(x) + '</td>' : '<td class="num">0</td><td class="num">—</td><td class="num">—</td><td>' + readWord(x) + '</td>'; };
    var rows = (g.kinds || []).filter(function(k){ return k.held; }).map(function(k){
      var eng = (k.byEngine || []).map(function(e){ return escapeHtml(e.name) + ' ' + e.n; }).join(', ');
      return '<tr><td rowspan="2"><b>' + escapeHtml(k.label) + '</b><div class="crd-dim">' + k.held + ' held back, ' + k.open + ' still open' + (k.cleared ? ', ' + k.cleared + ' cleared later' : '') + '</div><div class="crd-dim">' + eng + '</div></td><td>Options</td>' + cell(k.options) + '</tr><tr><td>Shares</td>' + cell(k.shares) + '</tr>';
    }).join('');
    var table = slpTable([['Gate'], ['Kind'], ['Closed', 1], ['Won', 1], ['Average', 1], ['Read']], rows);
    var openRows = (g.open || []).map(function(t){ return '<tr><td>' + escapeHtml(engDay(t.entryDate)) + '</td><td><b>' + escapeHtml(t.symbol) + '</b> ' + engSideT({ side: t.side, contract: t.shares ? { structure: 'shares' } : null }) + '</td><td>' + escapeHtml((g.kinds.filter(function(k){ return k.kind === t.kind; })[0] || {}).label || t.kind) + '</td><td>' + escapeHtml(engFindName(t.engine)) + '</td><td class="num">' + engPnl(t.optionPnlPct) + '</td></tr>'; }).join('');
    var closedRows = (g.closed || []).map(function(t){ return '<tr><td>' + escapeHtml(engDay(t.exitDate)) + '</td><td><b>' + escapeHtml(t.symbol) + '</b> ' + engSideT({ side: t.side, contract: t.shares ? { structure: 'shares' } : null }) + '</td><td>' + escapeHtml(t.name || t.engine) + '</td><td class="num">' + engPnl(t.optionPnlPct) + '</td><td class="l">' + escapeHtml(engExitLabel(engState.data, t.status)) + '</td><td class="l">' + escapeHtml(engCap(t.why || '')) + '</td></tr>'; }).join('');
    return lead + table +
      (openRows ? engDetails('Still open', slpTable([['Held back'], ['Stock'], ['Gate'], ['Engine'], ['Now', 1]], openRows)) : '') +
      (closedRows ? engDetails('Closed, newest first', slpTable([['Closed'], ['Stock'], ['Engine'], ['Result', 1], ['Why it closed', 'l'], ['Why it was held back', 'l']], closedRows)) : '');
  }
  // The gamma-wall check (2026-12-22, read only; lib/engines/gamma-wall-check.mjs).
  function engWallHtml(w){
    var lead = '<p class="evb-note">Flow\\'s gamma set-up buys a stock within ' + w.maxPct + '% under its call wall (the strike with the most open calls), on the idea that dealers\\' hedging pulls the price there. This counts how often the wall is reached within ' + w.sessions + ' sessions, against how often other covered stocks reached a level the same distance away on the same days. Those shares ' + (w.target === 'wall' ? 'sell at the wall (switched back in Owner Settings).' : 'sell at the usual 3 ATR, not at the wall, since 22 December 2026.') + ' This count changes no trade.</p>';
    var words = { collecting: 'Collecting', 'more-often': 'Reached more often: the wall may pull', 'no-more-often': 'No more often than chance' };
    var row = function(label, x, sub){
      x = x || {};
      return '<tr><td><b>' + label + '</b><div class="crd-dim">' + sub + (x.waiting ? '; ' + x.waiting + ' still inside the ' + w.sessions + ' sessions' : '') + '</div></td><td class="num">' + (x.n || 0) + (x.names ? '<div class="crd-dim">' + x.names + ' stocks</div>' : '') + '</td><td class="num">' + (x.atrAway == null ? '—' : slpNum(x.atrAway, 1) + ' ATR') + '</td><td class="num">' + (x.reachedPct == null ? '—' : slpNum(x.reachedPct, 1) + '%') + '</td><td class="num">' + (x.basePct == null ? '—' : slpNum(x.basePct, 1) + '%') + '</td><td>' + (words[x.read] || words.collecting) + (x.read === 'collecting' || !x.read ? '<div class="crd-dim">an answer needs ' + (x.need || 0) + ' cases</div>' : x.t == null ? '' : '<div class="crd-dim">t ' + slpNum(x.t, 1) + '</div>') + '</td></tr>';
    };
    return lead + slpTable([['Cases'], ['Count', 1], ['Wall away', 1], ['Reached the wall', 1], ['Other stocks, same distance', 1], ['Read']],
      row('The gamma set-up\\'s own trades', w.setup, 'Real and shadow trades') + row('Every stock near its wall', w.wide, 'Logged days since ' + escapeHtml(engDay(w.from))));
  }
  function engFindName(id){ var e = engFind(engState.data, id); return e ? e.name : String(id || ''); }
  // Market-risk tags (2026-11-26, log only): how many engine trades carry the
  // Bottom tracker verdict and the market-fall odds from their entry.
  // History standing (2026-12-10, lib/history-standing.mjs): where each
  // market reading sits in its own past, the same numbers every new engine
  // trade records as its hist tag. Log only.
  function engHistoryNowHtml(h, tags){
    if (!h || !h.rows || !h.rows.length) return '';
    function pc(w){ return w ? '<span class="' + (w.p >= 90 || w.p <= 10 ? 'sig-neg' : '') + '">' + w.p + '</span>' : '<span class="crd-dim">—</span>'; }
    var rows = h.rows.map(function(r){
      var w = r.windows || {};
      return '<tr><td>' + escapeHtml(r.label) + '</td><td class="num">' + slpNum(r.value, 2) + escapeHtml(r.unit === '%' ? '%' : '') + '<div class="crd-dim">' + escapeHtml(r.date) + '</div></td>' +
        '<td class="num">' + pc(w.y1) + '</td><td class="num">' + pc(w.y10) + '</td><td class="num">' + pc(w.all) + (w.all ? '<div class="crd-dim">since ' + escapeHtml(String(r.since).slice(0, 4)) + '</div>' : '') + '</td>' +
        '<td class="num">' + (w.all ? slpNum(w.all.median, 2) : (w.y10 ? slpNum(w.y10.median, 2) : '—')) + '</td></tr>';
    }).join('');
    var t = tags && !tags.error && tags.tagged ? ' ' + tags.tagged + ' engine trades carry this tag from their entry; ' + tags.closed + ' have closed. ' + (tags.ready ? 'Enough closes for a first read.' : 'A first read waits for ' + tags.readAt + ' closes.') : '';
    return '<h4 class="eng-sub-h">Where today sits in history</h4>' +
      '<div class="acc-tscroll"><table class="acc-qtable evb-table slp-table" data-nosort><thead><tr><th>Reading</th><th class="num">Latest</th><th class="num">1 year</th><th class="num">10 years</th><th class="num">All we hold</th><th class="num">Median (longest)</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="evb-note">Percentile of the latest reading inside each stretch of its own history (50 is the middle; 90 or more, or 10 or less, is marked). A stretch the series does not cover is left blank. Same math as the history charts\u2019 range stats.' + t + ' Log only: no engine rule reads it.</p>';
  }

  function engRiskTagsHtml(m){
    if (!m || m.error || !m.tagged) return '';
    var verdicts = Object.keys(m.byVerdict || {}).map(function(k){ return escapeHtml(k === 'none' ? 'no verdict' : k) + ' ' + m.byVerdict[k]; }).join(', ');
    return '<p class="evb-note">Market-risk tags: ' + m.tagged + ' engine trades carry the Bottom tracker verdict and the market-fall odds from their entry (' + verdicts + '); ' + m.closed + ' have closed. ' + (m.ready ? 'Enough closes for a first read.' : 'A first read waits for ' + m.readAt + ' closes.') + ' Log only.</p>';
  }

  // ---- Scorecard pack (2026-11-21, docs/engines.md "Scorecard pack") --------
  // The per-engine scorecard from the live record, the loser brake's table and
  // the variant shadows (Experiments). All three are measurement only on this
  // page; the brake is the one part that sizes a trade, and only down.
  function engTagOf(id){ for (var i = 0; i < ENG_TABS.length; i++) if (ENG_TABS[i].id === id) return ENG_TABS[i].tag || ENG_TABS[i].name; return String(id || ''); }
  function engTape(s){ var m = { 'risk-on': 'Risk-on', neutral: 'Neutral', mixed: 'Mixed', 'risk-off': 'Risk-off', 'severe-risk-off': 'Severe risk-off', severe: 'Severe risk-off', unknown: 'Not stamped' }; return m[s] || engCap(s); }
  function engScBlock(b){ return b && b.n ? b.n + ' · ' + engPnl(b.avg) + ' · ' + engRate(b.winRate) + ' won · <span class="' + slpSign(b.usd) + '">' + engUsd(b.usd) + '</span>' : '<span class="crd-dim">none</span>'; }
  function engScorecardHtml(d){
    var sc = d.scorecard;
    if (!sc || sc.error) return '<p class="hint">The scorecard could not be built' + (sc && sc.error ? ' (' + escapeHtml(sc.error) + ')' : '') + '.</p>';
    var rule = sc.rule || {};
    var rows = (sc.rows || []).map(function(r){
      var sh = r.sharpe != null ? slpNum(r.sharpe, 2) : '<span class="crd-dim" title="A weekly Sharpe ratio needs ' + (rule.sharpeWeeks || 20) + ' weeks of record">in ' + (r.sharpeIn || 0) + ' wk</span>';
      var w = r.without, wo = w ? '<span class="' + slpSign(w.usd) + '">' + engUsd(w.usd) + '</span><div class="crd-dim">worst ' + engUsd(w.worstUsd) + (w.sharpe != null ? ' · Sharpe ' + slpNum(w.sharpe, 2) : '') + '</div>' : '<span class="crd-dim">no closes</span>';
      return '<tr><td class="eng-cmp-name"><button type="button" class="eng-link" data-eng-go="' + escapeHtml(r.id) + '" data-eng-sub="record"><b>' + escapeHtml(r.name) + '</b></button><div class="crd-dim">' + escapeHtml(r.tag || '') + (r.core ? ' · core' : '') + '</div></td>' +
        '<td class="num">' + (r.n || 0) + '</td><td class="num">' + engPnl(r.avg) + '</td><td class="num">' + engRate(r.winRate) + '</td>' +
        '<td class="num ' + slpSign(r.usd) + '">' + engUsd(r.usd) + '</td><td class="num">' + engUsd(r.usdPerTrade) + '</td><td class="num">' + (r.n ? engUsd(r.worstUsd) : '—') + '</td><td class="num">' + sh + '</td><td class="num">' + wo + '</td></tr>';
    }).join('');
    var b = sc.book || {};
    var bookRow = '<tr class="eng-total-row"><td class="eng-cmp-name"><b>The book</b><div class="crd-dim">every engine together</div></td><td class="num">' + (b.n || 0) + '</td><td class="num">' + engPnl(b.avg) + '</td><td class="num">' + engRate(b.winRate) + '</td><td class="num ' + slpSign(b.usd) + '">' + engUsd(b.usd) + '</td><td class="num">' + engUsd(b.usdPerTrade) + '</td><td class="num">' + (b.n ? engUsd(b.worstUsd) : '—') + '</td><td class="num">' + (b.sharpe != null ? slpNum(b.sharpe, 2) : '<span class="crd-dim">in ' + (b.sharpeIn || 0) + ' wk</span>') + '</td><td class="num crd-dim">—</td></tr>';
    var main = slpTable([['Engine'], ['Closed', 1], ['Return a trade', 1, '% of the entry premium or share price, every closed trade counted the same'], ['Win rate', 1], ['Dollars', 1, 'Realized dollars, each trade at its size'], ['A trade', 1, 'Realized dollars per closed trade'], ['Worst drop', 1, 'Largest fall of the running closed dollars'], ['Weekly Sharpe', 1, 'Weekly closed dollars: mean over spread, times the square root of 52. Shown after ' + (rule.sharpeWeeks || 20) + ' weeks'], ['Book without it', 1, 'The whole book with this engine left out: dollars, worst drop and Sharpe']], rows + bookRow);

    var parts = (sc.rows || []).filter(function(r){ return r.n; }).map(function(r){
      var p = r.parts || {};
      return '<tr><td>' + escapeHtml(r.name) + '</td><td class="l">' + engScBlock(p.options) + '</td><td class="l">' + engScBlock(p.shares) + '</td><td class="l">' + engScBlock(p.trials) + '</td></tr>';
    }).join('');
    var partsHtml = parts ? slpTable([['Engine'], ['Options', 'l'], ['Shares', 'l'], ['Paper trials', 'l']], parts) : '<p class="hint">No engine has a closed trade yet.</p>';

    var states = [];
    (sc.rows || []).forEach(function(r){ (r.byTape || []).forEach(function(x){ if (states.indexOf(x.state) < 0) states.push(x.state); }); });
    var order = ['risk-on', 'neutral', 'mixed', 'risk-off', 'severe-risk-off', 'unknown'];
    states.sort(function(a, c){ var i = order.indexOf(a), j = order.indexOf(c); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
    var tapeRows = (sc.rows || []).filter(function(r){ return r.n; }).map(function(r){
      return '<tr><td>' + escapeHtml(r.name) + '</td>' + states.map(function(s){ var x = null; (r.byTape || []).forEach(function(y){ if (y.state === s) x = y; }); return '<td class="num">' + (x && x.n ? x.n + ' · ' + engPnl(x.avg) + '<div class="crd-dim ' + slpSign(x.usd) + '">' + engUsd(x.usd) + '</div>' : '—') + '</td>'; }).join('') + '</tr>';
    }).join('');
    var tapeHtml = tapeRows ? slpTable([['Engine']].concat(states.map(function(s){ return [engTape(s), 1]; })), tapeRows) + '<p class="evb-note">The Top Picks market tape stamped on each trade when it opened. Trades, return a trade and dollars.</p>' : '<p class="hint">No engine has a closed trade yet.</p>';

    var cr = sc.correlation || {}, corr;
    if (!cr.ready) corr = '<p class="hint">Weekly correlation between engines shows once the book has ' + (cr.needWeeks || 12) + ' weeks of record (' + (cr.weeks || 0) + ' so far), for engines with ' + (rule.corrMinActive || 4) + ' or more weeks with a close.</p>';
    else if ((cr.ids || []).length < 2) corr = '<p class="hint">Fewer than two engines have ' + (rule.corrMinActive || 4) + ' weeks with a close yet.</p>';
    else corr = slpTable([['']].concat(cr.ids.map(function(id){ return [engTagOf(id), 1]; })), cr.ids.map(function(a, i){ return '<tr><td>' + escapeHtml(engTagOf(a)) + '</td>' + cr.matrix[i].map(function(v, j){ return '<td class="num' + (i !== j && v != null && v >= 0.5 ? ' sig-neg' : '') + '">' + (i === j ? '—' : v == null ? '—' : slpNum(v, 2)) + '</td>'; }).join('') + '</tr>'; }).join('')) + '<p class="evb-note">Weekly closed dollars over ' + cr.weeks + ' weeks. Two engines at 0.5 or more move together, so they count as less than two separate bets.</p>';

    var ref = sc.reference, hb = ref && ref.book;
    var hrows = (sc.rows || []).map(function(r){ return (r.history || []).map(function(s){
      return '<tr><td>' + escapeHtml(s.label || s.key) + '</td><td class="num">' + (s.n || 0) + '</td><td class="num">' + slpNum(s.perYr, 0) + '</td><td class="num">' + engPnl(s.avg, 2) + '</td><td class="num">' + engRate(s.winRate) + '</td><td class="num">' + slpNum(s.t, 1) + '</td><td class="num">' + slpNum(s.sharpe, 2) + '</td><td class="num">' + engUsd(s.worstUsd) + '</td><td class="num">' + (s.halves ? engPnl(s.halves[0], 2) + ' / ' + engPnl(s.halves[1], 2) : '—') + '</td></tr>';
    }).join(''); }).join('');
    var histHtml = ref ? '<p class="evb-note">The same sleeves in the ' + escapeHtml(String(ref.from || '').slice(0, 4)) + ' to ' + escapeHtml(String(ref.to || '').slice(0, 4)) + ' history test on real option prices (Cboe implied volatility where an index exists). ' + (hb ? 'The whole book: Sharpe ' + slpNum(hb.sharpe, 2) + (hb.halves ? ' (' + slpNum(hb.halves[0], 2) + ' and ' + slpNum(hb.halves[1], 2) + ' by half)' : '') + ', about ' + slpNum(hb.effectiveBets, 1) + ' separate bets across ' + (hb.sleeves || 0) + ' sleeves. ' : '') + 'Aggregates only.</p>' + (hrows ? slpTable([['Sleeve'], ['Trades', 1], ['A year', 1], ['Return a trade', 1], ['Win rate', 1], ['t value', 1], ['Sharpe', 1], ['Worst drop', 1], ['First / second half', 1, 'Return a trade in each half of the test']], hrows) : '') : '<p class="hint">The history reference file is not in this build.</p>';

    return '<p class="evb-lead">How each engine is doing on its own, from its closed trades. The numbers are the live record only: closed trades, realized dollars on the day each trade closed. Measurement only; nothing here sizes or opens a trade.</p>' +
      engGapNote() +
      slpSection('eng-sc-main', 'Each engine' + (sc.from ? ' (since ' + escapeHtml(engDay(sc.from)) + ')' : ''), main) +
      slpSection('eng-sc-parts', 'Options, shares and paper trials apart', partsHtml + '<p class="evb-note">Trades, return a trade, win rate and dollars. They are different units, so they are kept apart.</p>') +
      slpSection('eng-sc-tape', 'By the market tape at entry', tapeHtml) +
      slpSection('eng-sc-corr', 'Do the engines move together?', corr) +
      slpSection('eng-sc-brake', 'Loser brake', engBrakeHtml(d)) +
      slpSection('eng-sc-hist', 'History reference', histHtml);
  }
  function engBrakeHtml(d){
    var bk = d.brake;
    if (!bk || bk.error) return '<p class="hint">The brake table could not be built' + (bk && bk.error ? ' (' + escapeHtml(bk.error) + ')' : '') + '.</p>';
    var R = bk.rule || {};
    var rows = (bk.rows || []).map(function(r){
      return '<tr><td>' + escapeHtml(engName(r.engine)) + '</td><td class="l">' + escapeHtml(r.setup) + ' · ' + escapeHtml(r.side) + ' · ' + escapeHtml(r.instrument) + '</td><td class="num">' + r.n + '<div class="crd-dim">' + r.priorN + ' in the test, ' + r.liveN + ' live</div></td><td class="num">' + engPnl(r.avg, 1) + '</td><td class="num">' + slpNum(r.t, 2) + '</td><td>' + (r.on ? engPill(bk.enabled ? 'Braked ' + r.mult + 'x' : 'Would brake (off)', bk.enabled ? 'evb-s-collect' : 'evb-s-unclear') : engPill('Normal size', 'evb-s-pass')) + '</td></tr>';
    }).join('');
    return '<p class="evb-note">' + (bk.enabled ? engPill('On', 'evb-s-pass') : engPill('Off', 'evb-s-fail')) + ' A setup that keeps losing trades at ' + (R.mult || 0.5) + 'x instead of being retired, so it keeps gathering live data: ' + (R.minN || 30) + ' or more closes and a t value under ' + (R.t != null ? R.t : -1) + ' (its average over its standard error), counting the ' + (bk.priorFrom ? escapeHtml(String(bk.priorFrom.from || '').slice(0, 4)) + ' to ' + escapeHtml(String(bk.priorFrom.to || '').slice(0, 4)) + ' ' : '') + 'history test on real option prices and every live and shadow close since. With the market tape step a trade is never under ' + (R.floor || 0.25) + 'x, and it always keeps at least one contract or one share. A setup back above the line returns to normal size at the next run. Switch: Owner Settings (Data &amp; desks → Strategy engines).</p>' +
      (rows ? slpTable([['Engine'], ['Setup', 'l'], ['Closes', 1], ['Average', 1], ['t value', 1], ['Size']], rows) : '<p class="hint">No setup has ' + 10 + ' or more closes yet.</p>');
  }
  // The projected read date (strategy review pack, 2026-12-02): at the pace
  // of paired closes so far, the day the variant reaches its paired closes.
  function engProjectedHtml(r){
    var p = r.projected;
    if (!p || r.kind === 'sizing') return '';
    if (p.done) return '';
    if (!p.date) return '<li><b>Enough paired closes:</b> ' + escapeHtml(p.note || 'no pace yet') + '</li>';
    return '<li><b>Enough paired closes:</b> about ' + escapeHtml(engDay(p.date)) + ' at ' + slpNum(p.perWeek, 1) + ' paired closes a week' + (p.onTime === false ? ' <span class="sig-neg">(after its end date: it ends before it can be read)</span>' : p.onTime ? ' (before its end date)' : '') + '</li>';
  }
  var ENG_VAR_STATE = { collecting: ['Collecting', 'evb-s-collect'], watch: ['Watch', 'evb-s-ready'], 'too-few': ['Too few to tell', 'evb-s-unclear'], ahead: ['Ahead', 'evb-s-pass'], behind: ['Behind', 'evb-s-fail'], 'no-difference': ['No clear difference', 'evb-s-unclear'], ended: ['Ended', 'evb-s-unclear'], off: ['Off', 'evb-s-fail'], starting: ['Starting', 'evb-s-unclear'] };
  function engExperimentsHtml(d){
    var vv = d.variants;
    if (!vv || vv.error) return '<p class="hint">The experiments could not be built' + (vv && vv.error ? ' (' + escapeHtml(vv.error) + ')' : '') + '.</p>';
    var R = vv.rule || {};
    var cards = (vv.rows || []).map(function(r){
      var st = ENG_VAR_STATE[r.status] || ['—', 'evb-s-unclear'];
      var p = r.pairs || {}, par = r.parent || {}, vr = r.variant || {};
      var read = r.kind === 'sizing'
        ? '<li><b>Live trades in scope:</b> ' + (par.n || 0) + ' closed · ' + engUsd(par.usd) + ' at today’s size, ' + engUsd(vr.usd) + ' at ' + r.sizeX + 'x</li>' + (r.book ? '<li><b>The whole book:</b> worst drop ' + engUsd(r.book.worstUsd) + ', ' + engUsd(r.book.worstUsdVariant) + ' with the change' + (r.book.sharpe != null ? ' · Sharpe ' + slpNum(r.book.sharpe, 2) + ', ' + slpNum(r.book.sharpeVariant, 2) + ' with the change' : ' · Sharpe after 20 weeks (' + (r.book.weeks || 0) + ' so far)') + '</li>' : '')
        : (r.pairs ? '<li><b>Paired closes:</b> ' + (p.n || 0) + ' of ' + (r.need || R.minPaired || 30) + ' (' + (p.both || 0) + ' both traded, ' + (p.parentOnly || 0) + ' only the live engine, ' + (p.variantOnly || 0) + ' only the variant' + (p.waiting ? ', ' + p.waiting + ' still open' : '') + ')' + (r.match === 'same' ? ' · read on signals both took' : '') + (r.side ? ' · ' + escapeHtml(r.side) + 's only' : '') + '</li>' +
          '<li><b>Variant minus live:</b> ' + (p.n ? '<span class="' + slpSign(p.totalUsd) + '">' + engUsd(p.totalUsd) + '</span> in all, ' + engUsd(p.meanUsd) + ' a pair, t ' + slpNum(p.t, 2) : 'nothing paired yet') + '</li>' +
          '<li><b>Live engine in scope:</b> ' + (par.n || 0) + ' closed, ' + (par.open || 0) + ' open · ' + engPnl(par.avg) + ' · ' + engUsd(par.usd) + ' &nbsp; <b>Variant:</b> ' + (vr.n || 0) + ' closed, ' + (vr.open || 0) + ' open · ' + engPnl(vr.avg) + ' · ' + engUsd(vr.usd) + '</li>' : '');
      var trades = (r.trades || []).length ? '<details class="eng-var-trades"><summary>Its newest trades (' + r.trades.length + ')</summary>' + slpTable([['Stock'], ['Setup', 'l'], ['Opened'], ['Closed'], ['Result', 1], ['Dollars', 1]], r.trades.map(function(t){ return '<tr><td><b>' + escapeHtml(t.symbol) + '</b> ' + escapeHtml(t.side) + ' ' + escapeHtml(t.instrument) + '</td><td class="l">' + escapeHtml(t.setup || '') + '</td><td>' + escapeHtml(engDay(t.entryDate)) + '</td><td>' + (t.exitDate ? escapeHtml(engDay(t.exitDate)) : 'open') + '</td><td class="num">' + engPnl(t.optionPnlPct) + '</td><td class="num ' + slpSign(t.usd) + '">' + engUsd(t.usd) + '</td></tr>'; }).join('')) + '</details>' : '';
      return '<article class="eng-var"><header class="eng-var-head"><b>' + escapeHtml(r.id) + '</b> <span class="crd-dim">' + escapeHtml(r.engineName || engName(r.engine)) + ' · ' + (r.kind === 'sizing' ? 'size' : 'rules') + '</span> ' + engPill(st[0], st[1]) + '</header>' +
        '<ul class="eng-notes"><li><b>Change:</b> ' + escapeHtml(r.change || '') + '</li><li><b>What it tests:</b> ' + escapeHtml(r.hypothesis || '') + '</li><li><b>Worth adopting if:</b> ' + escapeHtml(r.promoteIf || '') + '</li>' + read +
        engProjectedHtml(r) +
        '<li class="crd-dim">' + escapeHtml(r.label || '') + ' · started ' + escapeHtml(engDay(r.started)) + (r.ends ? ', ends ' + escapeHtml(engDay(r.ends)) : '') + '</li></ul>' + trades + '</article>';
    }).join('');
    var runs = (vv.runs || []).length ? slpTable([['Run'], ['Variants', 1], ['Opened', 1], ['Closed', 1], ['Errors', 'l']], vv.runs.map(function(x){ return '<tr><td>' + escapeHtml(rglEt(x.iso)) + '</td><td class="num">' + (x.ran || 0) + '</td><td class="num">' + (x.opened || 0) + '</td><td class="num">' + (x.closed || 0) + '</td><td class="l">' + ((x.errors || []).length ? '<span class="sig-neg">' + x.errors.map(escapeHtml).join('; ') + '</span>' : '') + '</td></tr>'; }).join('')) : '<p class="hint">No variant run logged yet.</p>';
    return '<p class="evb-lead">' + (vv.enabled ? engPill('Running', 'evb-s-pass') : engPill('Off', 'evb-s-fail')) + ' Each variant is a copy of one engine with one thing changed, run on paper beside it at every Top Picks run on the same data. A variant is never sent to Webull, never learns, and never touches the live record, the Allocator or Top Picks. It is compared with the live engine signal by signal: a trade only one of them took counts as $0 for the other, except for a variant that changes how a trade is made (options or shares, the contract, the stop), which is read only on signals both took.</p>' +
      '<p class="evb-note">At most ' + (R.perEngine || 3) + ' variants per engine and about ' + (R.total || 20) + ' in all. Each runs ' + (R.months || 6) + ' months, or up to 12 when its signals are rare, and is judged once, when that time is up: a verdict needs ' + (R.minPaired || 30) + ' paired closes and a t value of ' + (R.t || 3) + ' or more. Before that, a t of ' + (R.watchT || 2.5) + ' either way is only worth watching. Adopting one is the Owner’s call and is a new rules version, never a reset. Switch: Owner Settings (Data &amp; desks → Strategy engines).</p>' +
      '<div class="eng-vars">' + (cards || '<p class="hint">No variant is registered.</p>') + '</div>' +
      slpSection('eng-var-runs', 'Variant runs', runs);
  }

  // ---- Shell ----------------------------------------------------------------
  function engOneHtml(d, e){
    var sub = engState.sub;
    var tabs = '<div class="ui-tabs eng-subtabs" role="tablist" aria-label="' + escapeHtml(e.name) + ' views">' + ENG_SUBS.map(function(s){ return '<button type="button" class="ui-tab' + (s[0] === sub ? ' is-on' : '') + '" role="tab" aria-selected="' + (s[0] === sub ? 'true' : 'false') + '" data-eng-sub="' + s[0] + '">' + s[1] + (s[0] === 'now' && (e.open || []).length ? '<span class="ui-tab-count">' + e.open.length + '</span>' : '') + '</button>'; }).join('') + '</div>';
    var body = e.core
      ? (sub === 'record' ? engCoreRecordHtml(e, d) : sub === 'learn' ? engCoreLearnHtml(e) : sub === 'history' ? engCoreHistHtml(e, d) : sub === 'webull' ? engMirrorHtml(e.id) : engCoreNowHtml(e, d))
      : (sub === 'record' ? engRecordHtml(e, d) : sub === 'learn' ? engLearnHtml(e, d) : sub === 'history' ? engHistoryHtml(e, d) : sub === 'webull' ? engMirrorHtml(e.id) : engNowHtml(e, d));
    return '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">' + (e.core ? 'Core engine · ' : 'Paper engine · ') + escapeHtml(e.tag) + '</span><h2 class="card-title">' + escapeHtml(e.name) + '</h2></div><span class="eng-head-pills">' + engStatusPills(e, d) + '</span></header>' + tabs + '<div class="ui-tab-panel eng-body">' + body + '</div>';
  }
  function engSyncBar(){
    var bar = $('eng-bar'); if (!bar) return;
    var btns = bar.querySelectorAll('[data-eng]');
    for (var i = 0; i < btns.length; i++){
      var on = btns[i].getAttribute('data-eng') === engState.sel;
      btns[i].classList.toggle('is-on', on); btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    var d = engState.data, total = 0;
    var counts = bar.querySelectorAll('[data-eng-count]');
    for (var j = 0; j < counts.length; j++){
      var id = counts[j].getAttribute('data-eng-count'), n = null;
      if (d && id === 'all'){ n = 0; (d.engines || []).forEach(function(x){ n += (x.open || []).length; }); }
      else if (d && id !== 'flagship'){ var e = engFind(d, id); n = e ? (e.open || []).length : null; }
      counts[j].hidden = !(n > 0);
      counts[j].textContent = n > 0 ? String(n) : '';
      counts[j].title = n > 0 ? n + ' open' : '';
      total += n || 0;
    }
    engBarEdge(bar);
  }
  // The edge fade (2026-11-29): shown only while more tabs sit off screen.
  function engBarEdge(bar){
    if (!bar) return;
    var more = bar.scrollWidth > bar.clientWidth + 1;
    bar.classList.toggle('is-clipped-r', more && bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 2);
    bar.classList.toggle('is-clipped-l', more && bar.scrollLeft > 2);
  }
  function renderEngines(){
    engSyncBar();
    var pane = $('eng-pane');
    if (!pane) return;
    // Controls (2026-11-29): the Owner controls panel shows on its own view
    // (CSS keys off this attribute) and needs no engine file to draw.
    var pg = $('page-pane-engines'); if (pg) pg.setAttribute('data-eng-view', engState.sel);
    if (engState.sel === 'controls'){
      pane.innerHTML = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Owner</span><h2 class="card-title">Controls</h2><p class="picks-intro">Stop new trades, the Risk dial, Avoid and Watch, the account limits and the change log. They apply to Top Picks, every engine and the Webull paper account.</p></div></header>';
      return;
    }
    var d = engState.data;
    if (!d){
      var msg = engState.loading ? 'Loading the engines…' : engState.error === 'not written yet'
        ? 'The engines have not run yet. They act at every 11:00 and 15:30 ET Top Picks run on a trading day; the first one after this went live writes their first candidates, trades and record.'
        : 'The engines could not be loaded' + (engState.error ? ' (' + escapeHtml(engState.error) + ')' : '') + '.';
      pane.innerHTML = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">' + escapeHtml(engName(engState.sel)) + '</h2></div></header><p class="hint eng-empty">' + msg + (engState.loading ? '' : ' <button type="button" class="eng-link" data-eng-reload>Check again</button>') + '</p>';
      return;
    }
    var html;
    if (engState.sel === 'allocator') html = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">Allocator</h2><p class="picks-intro">Which signal-engine setups may trade in today’s market, and at what size.</p></div></header><div class="eng-body">' + engAllocHtml(d) + '</div>';
    else if (engState.sel === 'scorecard') html = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">Scorecard</h2><p class="picks-intro">Each engine measured on its own, and the loser brake.</p></div></header>' + engScorecardHtml(d);
    else if (engState.sel === 'experiments') html = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">Experiments</h2><p class="picks-intro">Copies of an engine with one thing changed, run on paper beside it.</p></div></header>' + engExperimentsHtml(d);
    else if (engState.sel === 'changes') html = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">Changes</h2><p class="picks-intro">Every rule change the engines made, and the rule packs by date.</p></div></header><div class="eng-body">' + engChangesHtml(d) + '</div>';
    else if (engState.sel === 'all') html = '<header class="card-header eng-head"><div class="picks-heading"><span class="picks-kicker">Paper engines</span><h2 class="card-title">All engines</h2><p class="picks-intro">Seven signal engines and three core engines on paper beside Top Picks, each on its own record. Top Picks has its own pages.</p></div></header><div class="eng-body">' + engAllHtml(d) + '</div>';
    else { var e = engFind(d, engState.sel); html = e ? engOneHtml(d, e) : '<p class="hint eng-empty">This engine is not in the latest file.</p>'; }
    pane.innerHTML = html + '<p class="evb-note eng-foot">Paper only. Written by the ' + escapeHtml(rglEt(d.runIso)) + ' run' + (d.builtAtIso && d.builtAtIso !== d.runIso ? ', carried by the ' + escapeHtml(rglEt(d.builtAtIso)) + ' build' : '') + '. Engines version ' + escapeHtml(String(d.version || '')) + '. Research, not advice: an option can lose its whole premium.</p>';
    if (engState.sel === 'all' || engState.sub === 'webull' || engState.sub === 'record') engLoadMirror(false);
    if (VIEWS && VIEWS.rescan) VIEWS.rescan();
  }
  function loadEngines(force){
    if (!HAS_OWNER_ACCESS) return;
    // Still loading: draw the page for the view just picked (its header and
    // the Controls panel need no engine data), then wait for the file.
    if (engState.loading){ renderEngines(); return; }
    if (!force && (engState.data || engState.error) && Date.now() - engState.fetchedAt < 5 * 60 * 1000){ renderEngines(); return; }
    engState.loading = true; engState.error = null;
    renderEngines();
    quantFetchJson(dataUrl('engines.json')).then(function(row){
      engState.data = row && typeof row === 'object' && Array.isArray(row.engines) ? row : null;
      engState.error = engState.data ? null : 'not written yet';
      engState.fetchedAt = Date.now(); engState.loading = false;
      renderEngines();
      if (typeof ocRenderPanel === 'function' && OC.checkSym) ocRenderPanel();
      var op = $('page-pane-open-picks'); if (op && !op.hidden && typeof renderOpenPicks === 'function') renderOpenPicks();
    }).catch(function(err){
      engState.loading = false; engState.fetchedAt = Date.now();
      engState.error = err && err.status === 404 ? 'not written yet' : String((err && err.message) || err || 'failed');
      renderEngines();
      var op = $('page-pane-open-picks'); if (op && !op.hidden && typeof renderOpenPicks === 'function') renderOpenPicks();
    });
  }
  function engUrl(){
    try {
      var url = new URL(window.location.href);
      if (url.searchParams.get('tab') !== 'engines') return;
      if (engState.sel === 'all') url.searchParams.delete('engine'); else url.searchParams.set('engine', engState.sel);
      if (engState.sel === 'all' || engState.sub === 'now') url.searchParams.delete('ev'); else url.searchParams.set('ev', engState.sub);
      var next = url.pathname + (url.search || '') + (url.hash || '');
      if (next !== window.location.pathname + window.location.search + window.location.hash) history.replaceState(null, '', next);
    } catch (_) {}
  }
  function engSelect(id, sub){
    if (!engValid(id)) id = 'all';
    engState.sel = id;
    if (sub && ENG_SUBS.some(function(s){ return s[0] === sub; })) engState.sub = sub;
    engUrl();
    loadEngines(false);
    var sw = $('eng-switch'); if (sw && sw.getBoundingClientRect().top < 0 && sw.scrollIntoView) sw.scrollIntoView({ block: 'start' });
  }
  function engBind(){
    if (engState.bound) return;
    var bar = $('eng-bar'), pane = $('eng-pane');
    if (!bar || !pane) return;
    engState.bound = true;
    bar.addEventListener('click', function(ev){
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-eng]') : null;
      if (b) engSelect(b.getAttribute('data-eng'));
    });
    bar.addEventListener('scroll', function(){ engBarEdge(bar); }, { passive: true });
    window.addEventListener('resize', function(){ engBarEdge(bar); });
    bar.addEventListener('keydown', function(ev){
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      var btns = Array.prototype.slice.call(bar.querySelectorAll('[data-eng]')), i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      var n = btns[(i + (ev.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
      n.focus(); engSelect(n.getAttribute('data-eng')); ev.preventDefault();
    });
    pane.addEventListener('click', function(ev){
      var t = ev.target && ev.target.closest ? ev.target : null; if (!t) return;
      var go = t.closest('[data-eng-go]');
      if (go){ engSelect(go.getAttribute('data-eng-go'), go.getAttribute('data-eng-sub') || 'now'); return; }
      var sub = t.closest('[data-eng-sub]');
      if (sub){ engState.sub = sub.getAttribute('data-eng-sub'); engUrl(); renderEngines(); return; }
      var hist = t.closest('[data-eng-hist]');
      if (hist){ engState.hist = hist.getAttribute('data-eng-hist'); renderEngines(); return; }
      if (t.closest('[data-eng-reload]')){ loadEngines(true); return; }
      if (t.closest('[data-eng-mirror-retry]')){ engLoadMirror(true); renderEngines(); return; }
    });
  }
  // Called every time the Strategy engines page opens (and on Back / Forward).
  function engOnTab(){
    engBind();
    var want = 'all', sub = null;
    try { var q = new URLSearchParams(window.location.search); want = q.get('engine') || 'all'; sub = q.get('ev'); } catch (_) {}
    if (!engValid(want)) want = 'all';
    engState.sel = want;
    if (sub && ENG_SUBS.some(function(s){ return s[0] === sub; })) engState.sub = sub;
    engUrl();
    if (HAS_OWNER_ACCESS) loadEngines(false); else renderEngines();
  }
`;
}
