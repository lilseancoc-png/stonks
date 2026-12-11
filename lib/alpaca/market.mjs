// Alpaca whole-market screeners and corporate actions (2026-12-10).
//
// Screeners (free plan, fresh to the minute): the 50 most active stocks by
// share volume and the 50 biggest gainers and losers. The movers list is
// mostly small and penny stocks (0 of 100 were covered names on the probe),
// so the views keep a $5-and-up cut beside the raw list. One snapshot is
// kept per bake and one row per ET day for 60 days, which shows the names
// outside our coverage that keep showing up (a universe research lead).
//
// Corporate actions: splits, reverse splits, dividends (cash and stock),
// spin-offs, mergers and name changes on the covered stocks, read once per
// ET day for the last 30 days and the next 90. Field names verified against
// the API (probe run 48653450263).
//
// Pure helpers; the reads go through lib/alpaca/client.mjs.
import { NEWS_SYMBOL_ALIASES, querySymbols, addDays } from "./news.mjs";

export const MOVERS_TOP = 50;
export const MOVERS_KEEP_DAYS = 60;
export const MOVERS_MIN_PRICE = 5;
export const CORP_BACK_DAYS = 30;
export const CORP_AHEAD_DAYS = 90;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100 + 0);
const symOk = (s) => typeof s === "string" && /^[A-Z][A-Z0-9.]{0,9}$/.test(s);

// --- screeners ---------------------------------------------------------------
export function normalizeMovers(actives, movers, { covered = [], at = null } = {}) {
  const cov = new Set(covered);
  const act = (Array.isArray(actives?.most_actives) ? actives.most_actives : [])
    .filter((r) => symOk(r?.symbol)).slice(0, MOVERS_TOP)
    .map((r) => ({ s: r.symbol, v: num(r.volume), n: num(r.trade_count), ...(cov.has(r.symbol) ? { cov: true } : {}) }));
  const mv = (list) => (Array.isArray(list) ? list : []).filter((r) => symOk(r?.symbol)).slice(0, MOVERS_TOP)
    .map((r) => ({ s: r.symbol, p: r2(num(r.price)), pct: r2(num(r.percent_change)), ch: r2(num(r.change)), ...(cov.has(r.symbol) ? { cov: true } : {}) }));
  return {
    at: at || new Date().toISOString(),
    lastUpdated: actives?.last_updated || movers?.last_updated || null,
    marketType: movers?.market_type || null,
    actives: act,
    gainers: mv(movers?.gainers),
    losers: mv(movers?.losers),
  };
}

// One row per ET day (the day's last snapshot wins), 60 days kept.
export function foldMoversHistory(history, snap, date) {
  const keep = addDays(date, -MOVERS_KEEP_DAYS);
  const rows = (Array.isArray(history) ? history : []).filter((r) => r?.d && r.d > keep && r.d !== date);
  if (snap) {
    rows.push({
      d: date,
      a: snap.actives.slice(0, 25).map((r) => r.s),
      g: snap.gainers.filter((r) => r.p >= MOVERS_MIN_PRICE).slice(0, 10).map((r) => [r.s, r.pct]),
      l: snap.losers.filter((r) => r.p >= MOVERS_MIN_PRICE).slice(0, 10).map((r) => [r.s, r.pct]),
    });
  }
  return rows.sort((a, b) => a.d.localeCompare(b.d));
}

// Names outside our coverage that keep showing up in the most-active list.
export function repeatActives(history, covered = [], { days = 20, min = 5, max = 15 } = {}) {
  const cov = new Set(covered);
  const recent = (history || []).slice(-days);
  const count = {};
  for (const r of recent) for (const s of r.a || []) if (!cov.has(s)) count[s] = (count[s] || 0) + 1;
  return Object.entries(count).filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max).map(([s, n]) => ({ s, days: n, of: recent.length }));
}

// The Owner view: covered names in today's lists and the $5+ movers.
export function moversView(state, covered = []) {
  const m = state?.movers;
  if (!m?.snap) return null;
  const s = m.snap;
  return {
    at: s.at, lastUpdated: s.lastUpdated,
    coveredActive: s.actives.filter((r) => r.cov).map((r) => r.s),
    gainers5: s.gainers.filter((r) => r.p >= MOVERS_MIN_PRICE).slice(0, 10),
    losers5: s.losers.filter((r) => r.p >= MOVERS_MIN_PRICE).slice(0, 10),
    repeatActives: repeatActives(m.history, covered),
  };
}

// --- corporate actions --------------------------------------------------------
const CA_TYPES = {
  forward_splits: "forward_split", reverse_splits: "reverse_split", unit_splits: "unit_split",
  cash_dividends: "cash_dividend", stock_dividends: "stock_dividend", spin_offs: "spin_off",
  cash_mergers: "cash_merger", stock_mergers: "stock_merger", stock_and_cash_mergers: "stock_and_cash_merger",
  name_changes: "name_change", redemptions: "redemption", worthless_removals: "worthless_removal", rights_distributions: "rights_distribution",
};
const alias = (s) => NEWS_SYMBOL_ALIASES[s] || s;
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);

// One API action -> rows (a merger names two companies; a row per covered one).
export function normalizeCorpAction(kind, raw, covered = null) {
  const type = CA_TYPES[kind];
  if (!type || !raw || typeof raw !== "object") return [];
  const cov = covered ? new Set(covered) : null;
  const date = dateOf(raw.ex_date) || dateOf(raw.effective_date) || dateOf(raw.process_date);
  if (!date) return [];
  const base = {
    id: String(raw.id || "").slice(0, 60) || null, type, date,
    ex: dateOf(raw.ex_date), record: dateOf(raw.record_date), pay: dateOf(raw.payable_date), effective: dateOf(raw.effective_date),
  };
  const rows = [];
  const push = (sym, extra) => {
    const s = alias(String(sym || "").toUpperCase());
    if (!symOk(s) || (cov && !cov.has(s))) return;
    rows.push({ ...base, symbol: s, ...extra });
  };
  if (type === "forward_split" || type === "reverse_split" || type === "unit_split") {
    push(raw.symbol, { oldRate: num(raw.old_rate), newRate: num(raw.new_rate), ...(raw.new_symbol && raw.new_symbol !== raw.symbol ? { newSymbol: raw.new_symbol } : {}) });
  } else if (type === "cash_dividend") {
    push(raw.symbol, { rate: num(raw.rate), ...(raw.special === true ? { special: true } : {}), ...(raw.foreign === true ? { foreign: true } : {}) });
  } else if (type === "stock_dividend") {
    push(raw.symbol, { rate: num(raw.rate), additionalRate: num(raw.additional_rate) });
  } else if (type === "spin_off") {
    push(raw.source_symbol, { newSymbol: raw.new_symbol || null, sourceRate: num(raw.source_rate), newRate: num(raw.new_rate) });
  } else if (type === "cash_merger") {
    push(raw.acquiree_symbol, { role: "target", acquirer: raw.acquirer_symbol || null, cashRate: num(raw.rate) });
    if (raw.acquirer_symbol) push(raw.acquirer_symbol, { role: "acquirer", target: raw.acquiree_symbol || null, cashRate: num(raw.rate) });
  } else if (type === "stock_merger" || type === "stock_and_cash_merger") {
    const terms = { acquirerRate: num(raw.acquirer_rate), acquireeRate: num(raw.acquiree_rate), ...(raw.cash_rate != null ? { cashRate: num(raw.cash_rate) } : {}) };
    push(raw.acquiree_symbol, { role: "target", acquirer: raw.acquirer_symbol || null, ...terms });
    push(raw.acquirer_symbol, { role: "acquirer", target: raw.acquiree_symbol || null, ...terms });
  } else if (type === "name_change") {
    push(raw.old_symbol, { newSymbol: raw.new_symbol || null });
  } else {
    push(raw.symbol, {});
  }
  return rows;
}

// Why an action matters to a holder, in one line (no advice).
export function corpActionNote(a) {
  if (!a) return "";
  const r = (x) => (x == null ? "?" : Math.round(x * 10000) / 10000);
  switch (a.type) {
    case "forward_split": return `${a.newRate}-for-${a.oldRate} split, ex ${a.ex || a.date}: share counts, prices and option contracts adjust that morning`;
    case "reverse_split": return `1-for-${r(a.oldRate / (a.newRate || 1))} reverse split, ex ${a.ex || a.date}: option contracts become non-standard`;
    case "cash_dividend": return `${a.special ? "special " : ""}cash dividend $${r(a.rate)} a share, ex ${a.ex || a.date}${a.pay ? `, paid ${a.pay}` : ""}`;
    case "stock_dividend": return `stock dividend ${r(a.rate)}, ex ${a.ex || a.date}`;
    case "spin_off": return `spin-off of ${a.newSymbol || "a new company"}, ex ${a.ex || a.date}`;
    case "cash_merger": return a.role === "target" ? `cash buyout at $${r(a.cashRate)} a share by ${a.acquirer || "a buyer"}, effective ${a.effective || a.date}` : `buying ${a.target || "a company"} for cash, effective ${a.effective || a.date}`;
    case "stock_merger":
    case "stock_and_cash_merger": return a.role === "target" ? `merging into ${a.acquirer || "a buyer"}, effective ${a.effective || a.date}` : `merging with ${a.target || "a company"}, effective ${a.effective || a.date}`;
    case "name_change": return `ticker changes to ${a.newSymbol || "a new symbol"} on ${a.date}`;
    default: return `${a.type.replace(/_/g, " ")} on ${a.date}`;
  }
}

// Read the covered stocks' actions for [today - back, today + ahead].
export async function fetchCorpActions(client, { symbols, today, back = CORP_BACK_DAYS, ahead = CORP_AHEAD_DAYS, maxPages = 6 } = {}) {
  const out = { rows: [], pages: 0, error: null, done: false };
  if (!client?.ok) { out.error = "no Alpaca key"; return out; }
  const q = querySymbols(symbols);
  let token = null;
  do {
    const r = await client.data("/v1/corporate-actions", { symbols: q.join(","), start: addDays(today, -back), end: addDays(today, ahead), limit: 1000, page_token: token });
    if (r.error) { out.error = r.error; return out; }
    out.pages += 1;
    for (const [kind, list] of Object.entries(r.body?.corporate_actions || {})) {
      for (const raw of Array.isArray(list) ? list : []) out.rows.push(...normalizeCorpAction(kind, raw, symbols));
    }
    token = r.body?.next_page_token || null;
  } while (token && out.pages < maxPages);
  out.done = !token;
  const seen = new Set();
  out.rows = out.rows.filter((a) => { const k = `${a.id}|${a.symbol}|${a.type}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
  return out;
}

// Actions on `symbols` from `from` to `to` (inclusive), each with its note.
// Plain dividends are left out unless `dividends` (they are routine).
export function corpActionsFor(state, symbols, { from, to, dividends = false } = {}) {
  const want = new Set((symbols || []).map((s) => String(s).toUpperCase()));
  return (state?.corp?.items || [])
    .filter((a) => want.has(a.symbol) && (!from || a.date >= from) && (!to || a.date <= to))
    .filter((a) => dividends || a.type !== "cash_dividend" || a.special)
    .map((a) => ({ ...a, note: corpActionNote(a) }));
}

// --- Owner brief ----------------------------------------------------------------
// The Owner brief's rows: non-dividend actions on any covered stock from 3
// days back to 30 ahead, and dividends on held names going ex in the next 14
// days (a share trade then gets the dividend; an option on it does not).
// Held names first. Plus the busy names outside our coverage.
export function alpacaDesk(state, { held = [], covered = [], today } = {}) {
  const h = new Set((held || []).map((s) => String(s).toUpperCase()));
  const corp = [];
  if (today) {
    for (const a of corpActionsFor(state, covered, { from: addDays(today, -3), to: addDays(today, 30), dividends: true })) {
      const div = a.type === "cash_dividend" && !a.special;
      if (div && !(h.has(a.symbol) && (a.ex || a.date) >= today && (a.ex || a.date) <= addDays(today, 14))) continue;
      corp.push({ symbol: a.symbol, type: a.type, date: a.date, note: a.note, ...(h.has(a.symbol) ? { held: true } : {}) });
    }
  }
  corp.sort((a, b) => (b.held ? 1 : 0) - (a.held ? 1 : 0) || (a.type === "cash_dividend") - (b.type === "cash_dividend") || a.date.localeCompare(b.date));
  // Movers older than four days (a lapsed key, a long outage) say nothing.
  let view = moversView(state, covered);
  if (view && today && !(String(view.at || "").slice(0, 10) >= addDays(today, -4))) view = null;
  return {
    corp: corp.slice(0, 12),
    movers: view ? { at: view.at, coveredActive: view.coveredActive.slice(0, 12), repeatActives: view.repeatActives.slice(0, 8) } : null,
  };
}
