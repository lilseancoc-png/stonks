// The full picture for the AI grader (2026-12-01, Owner request): four prompt
// blocks that bring the site's own research desks to the Top Picks final
// grader, each behind its own switch in lib/top-picks-config.mjs (on by
// default, 0 = left out):
//
//   news       labeled news events still in force on the name, each with the
//              priced-in check (lib/news-events.mjs pricedCheck)
//   valuation  the Valuation lab value, the analysts' target, the growth the
//              price implies and the umbrella (from the prior build's file)
//   market     the Regime Lab market type, the Bottom tracker verdict and
//              the Quant labs market-fall odds (one block for every name)
//   engines    the strategy engines' open trades, last 30 days of closes and
//              the Fundamentals standing rank on the name
//
// Context only: nothing here adds points, opens a gate or vetoes a trade.
// The grader reads the lines and decides. Every line says how far its source
// has been tested, so a desk with no proven edge is not read as a vote.
// Pure (no network, no AI, no clock unless given); the build passes the data.

import { NEWS_EVENT_LABELS, pricedCheck, pricedMoveText } from "./news-events.mjs";

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const pct = (v, d = 1) => (fin(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : null);
const usd = (v) => (fin(v) ? `$${v >= 100 ? v.toFixed(0) : v.toFixed(2)}` : null);
const day = (iso) => (iso ? String(iso).slice(0, 10) : null);
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const DAY_MS = 86400000;

// ---- news events ------------------------------------------------------------

// How long a labeled event stays in the block: one that plays out over days
// for a week, one that changes the business over quarters for 90 days (the
// same windows as the news review list).
export const GRADER_NEWS_DAYS = Object.freeze({ days: 7, quarters: 90 });
export const GRADER_NEWS_MAX = 4;
const NEWS_SKIP = new Set(["other", "macro"]);
const IMPACT_RANK = { high: 2, medium: 1, low: 0 };

function eventKey(e) {
  return `${e?.type || ""}|${String(e?.title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 100)}`;
}

// The events worth the grader's time: on the name, not low confidence, high
// or medium impact (or flagged for a read), inside the window for their
// horizon. Newest first within each impact level.
export function graderNewsEvents(list = [], { nowMs = Date.now() } = {}) {
  const seen = new Set();
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (!e?.type || NEWS_SKIP.has(e.type) || e.offTopic || e.confidence === "low") continue;
    if (!(e.impact === "high" || e.impact === "medium" || e.review)) continue;
    const t = Date.parse(e.at || e.seenAt || "");
    const keep = GRADER_NEWS_DAYS[e.horizon] ?? GRADER_NEWS_DAYS.days;
    if (!Number.isFinite(t) || t < nowMs - keep * DAY_MS || t > nowMs + DAY_MS) continue;
    const k = eventKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ e, t });
  }
  out.sort((a, b) => (IMPACT_RANK[b.e.impact] || 0) - (IMPACT_RANK[a.e.impact] || 0) || Math.abs(num(b.e.surprise) || 0) - Math.abs(num(a.e.surprise) || 0) || b.t - a.t);
  return out.slice(0, GRADER_NEWS_MAX).map((x) => x.e);
}

const PRICED_TEXT = {
  yes: "priced in",
  partly: "partly priced in",
  no: "not priced in yet",
  against: "the stock moved the other way",
  unclear: "priced-in unclear",
};

// `moveOf(ev)` -> { stock, spy } since the event (news-events moveSince);
// `volPct` the name's daily move size. `long` = older quarters-long events
// from the event log (news-events longEvents rows for this name).
export function newsGraderLines(r, side, { events = [], long = [], moveOf = null, volPct = null, nowMs = Date.now() } = {}) {
  const sym = r?.sym;
  const picked = graderNewsEvents(events, { nowMs });
  const keys = new Set(picked.map(eventKey));
  const older = (Array.isArray(long) ? long : []).filter((e) => e?.type && !keys.has(eventKey(e))).slice(0, 2);
  if (!picked.length && !older.length) return [];
  const bull = side !== "put";
  const parts = [];
  let against = null;
  for (const e of picked) {
    const s = num(e.surprise) || 0;
    let p = { state: "unclear", afterSpyPct: null, needPct: null };
    if (typeof moveOf === "function") { try { p = pricedCheck(e, moveOf(e), volPct); } catch { /* unclear */ } }
    const meta = [day(e.at), `${e.impact} impact`, s ? `surprise ${s > 0 ? "+" : ""}${s}` : "direction unclear", e.horizon === "quarters" ? "lasts quarters" : "plays out over days", e.review ? "flagged for a read" : null, e.style === "opinion" ? "opinion or question headline" : e.style === "speculative" ? "speculative headline" : null, e.secondCheck?.applied ? "lowered by the second check" : null].filter(Boolean).join(", ");
    const since = e.firstAt && day(e.firstAt) !== day(e.at) ? `since the story broke ${day(e.firstAt)}` : "since";
    const moved = pricedMoveText(p);
    const move = moved ? ` (stock ${moved} ${since}${fin(p.needPct) ? `; the rule wants ${p.needPct.toFixed(1)}% in the news' direction` : ""})` : "";
    parts.push(`${NEWS_EVENT_LABELS[e.type] || e.type} (${meta}): "${clip(e.title, 140)}"${e.detail ? ` — ${clip(e.detail, 120)}` : ""}; ${PRICED_TEXT[p.state] || p.state}${move}`);
    // A high-impact event against this trade's side that the stock has not
    // already priced (the same rule as the engines' event gate).
    if (!against && e.impact === "high" && s && (bull ? s < 0 : s > 0) && (p.state === "no" || p.state === "partly")) against = e;
  }
  for (const e of older) {
    const s = num(e.surprise) || 0;
    parts.push(`earlier, lasting: ${NEWS_EVENT_LABELS[e.type] || e.type} (${day(e.at)}, surprise ${s > 0 ? "+" : ""}${s}): "${clip(e.title, 120)}"; ${PRICED_TEXT[e.priced] || e.priced || "priced-in unclear"}`);
  }
  const L = [`NEWS EVENTS ON ${sym} (labeled by the site's news read: type, surprise -2..+2, horizon, one line per story; "priced in" compares the stock's own move since the story broke, after the market and its group, with one of its usual own daily moves per surprise point; no event type is proven yet to move stocks from here, so weigh these as facts, not a vote): ${parts.join(" | ")}.`];
  if (against) L.push(`A ${bull ? "call" : "put"} here runs against ${num(against.surprise) < 0 ? "bad" : "good"} news the stock has not fully priced yet ("${clip(against.title, 90)}"): say how your thesis survives it, or stand down.`);
  return L;
}

// ---- valuation --------------------------------------------------------------

const UMBRELLA_WORRY = {
  rates: "rates higher for longer",
  financing: "credit tightens",
  policy: "policy or export rules tighten",
  legal: "a legal or governance hit",
  demand: "demand breaks",
  geo: "a Taiwan shock",
  trends: "money and price trends turn against it",
};

// `calc` = { value, street, used, impliedG1, inputG1 } from the Valuation lab
// factory at default inputs (the build computes it); `row` the prior
// valuation-lab.json row (umbrella), `asOf` that file's build time, `spot`
// today's price.
export function valuationGraderLines(r, side, { row = null, calc = null, asOf = null, spot = null } = {}) {
  const sym = r?.sym;
  const px = num(spot) ?? num(r?.data?.spot);
  if (!(px > 0) || (!row && !calc)) return [];
  const gap = (v) => (fin(v) && v > 0 ? pct((v / px - 1) * 100) : null);
  const bits = [];
  if (calc && fin(calc.value) && calc.value > 0) bits.push(`blended value ${usd(calc.value)} (${gap(calc.value)} vs ${usd(px)}${Array.isArray(calc.used) && calc.used.length ? `; methods ${calc.used.join(", ")}` : ""})`);
  if (calc && fin(calc.street) && calc.street > 0) bits.push(`analysts' average target ${usd(calc.street)} (${gap(calc.street)})`);
  if (calc && fin(calc.impliedG1) && fin(calc.inputG1)) bits.push(`today's price implies ${calc.impliedG1.toFixed(1)}% first-year revenue growth against ${calc.inputG1.toFixed(1)}% in the inputs`);
  const o = calc?.outside;
  if (o && fin(o.need5) && fin(o.shareNeed)) bits.push(`the price needs sales growth of ${o.beyond ? "over " : "about "}${o.need5.toFixed(0)}% a year for five years, which ${o.shareNeed <= 5 ? "under 5%" : o.shareNeed >= 95 ? "over 95%" : `about ${Math.round(o.shareNeed)}%`} of S&P 500 companies growing this fast went on to do`);
  const u = row?.umbrella && !row.umbrella.error ? row.umbrella : null;
  const b = u?.base || null;
  if (b && fin(b.today)) {
    const range = [fin(b.stress) ? `stress ${usd(b.stress)}` : null, fin(b.lifted) ? `all-clear ${usd(b.lifted)}` : null].filter(Boolean).join(", ");
    bits.push(`umbrella value ${usd(b.today)} (${gap(b.today)}${range ? `; ${range}` : ""})${fin(b.chanceAbove) ? `, model chance it is worth more than the price ${Math.round(b.chanceAbove)}%` : ""}`);
    const worries = Object.entries(u.odds || {})
      .filter(([k, o]) => u.exposure?.[k]?.applies !== false && fin(num(o?.worse)) && num(o.worse) >= 15)
      .sort((a, c) => num(c[1].worse) - num(a[1].worse))
      .slice(0, 2)
      .map(([k, o]) => `${UMBRELLA_WORRY[k] || k} ${Math.round(num(o.worse))}%`);
    if (worries.length) bits.push(`biggest worries by rule-set odds: ${worries.join(", ")}`);
  }
  if (!bits.length) return [];
  const rich = calc && fin(calc.value) && calc.value > 0 ? (calc.value / px - 1) * 100 : null;
  const bull = side !== "put";
  const tilt = rich == null ? "" : bull && rich <= -25 ? " The stock trades well above the blended value: a call is paying up, so the thesis needs a near-term catalyst, not the long-run story." : !bull && rich >= 25 ? " The stock trades well below the blended value: a put is shorting something the models call cheap, so the thesis needs a near-term reason it keeps falling." : "";
  return [`VALUATION ON ${sym} (the site's Valuation lab${asOf ? ` from the ${day(asOf)} build` : ""}, eight methods at default inputs, then the umbrella's macro, policy, legal and trend worries at rule-set odds; display-only research that has not been tested as a 1-2 week signal): ${bits.join("; ")}. A valuation gap closes over quarters if at all: use it to judge how much room the trade has, not as its direction.${tilt}`];
}

// ---- market type and market risk (one block for every name) -----------------

const BOTTOM_TEXT = {
  "no-drawdown": "no drawdown (the S&P 500 is near its high)",
  pullback: "an ordinary pullback",
  stress: "a decline with no bottom signs yet",
  slowing: "a decline that is slowing",
  potential: "a potential bottom",
  emerging: "an emerging recovery",
  confirmed: "a confirmed recovery",
};
const PLAYBOOK_TEXT = {
  "up-calm": "ride the trend with calls",
  "up-stressed": "same direction model, smaller size and wider stops",
  "down-calm": "puts only after a bounce toward the 20-day average",
  "down-stressed": "puts only after a bounce toward the 20-day average, never into the hole",
  "chop-calm": "fade the edges: calls near support, puts near resistance",
  "chop-stressed": "mostly cash: stand aside",
};

// `regime` = Regime Lab today (todayFromSeries), `risk` = the market-risk
// stamp (lib/market-risk-stamp.mjs: bt, f10_3, f10_6, f10_12, f20_12, low6,
// hi12, oa, dec).
export function marketGraderLines(side, { regime = null, risk = null } = {}) {
  const parts = [];
  if (regime?.cell) {
    const label = regime.cellLabel || regime.cell;
    const extra = [regime.era ? `${regime.era} volatility era` : null, regime.transition ? "the label is still settling" : null, fin(num(regime.daysSinceSwitch)) ? `${regime.daysSinceSwitch} sessions in this type` : null].filter(Boolean).join(", ");
    parts.push(`market type ${label}${extra ? ` (${extra})` : ""}; the Regime Lab's paper playbook for it: ${regime.transition ? "half size, no new trend trades" : PLAYBOOK_TEXT[regime.cell] || "same rules"} (a research book, not proven)`);
  }
  if (risk?.bt && BOTTOM_TEXT[risk.bt]) parts.push(`Bottom tracker reads ${BOTTOM_TEXT[risk.bt]}`);
  const odds = [];
  const p = (v) => `${Math.round(v * 100)}%`;
  if (fin(risk?.f10_3)) odds.push(`a 10% S&P 500 fall within 3 months ${p(risk.f10_3)}`);
  if (fin(risk?.f10_6)) odds.push(`within 6 months ${p(risk.f10_6)}`);
  if (fin(risk?.f20_12)) odds.push(`a 20% fall within 12 months ${p(risk.f20_12)}`);
  if (risk?.dec === 1 && fin(risk?.low6)) odds.push(`inside this decline, the low holding 6 months ${p(risk.low6)}`);
  if (odds.length) parts.push(`Quant labs odds${risk.oa ? ` (${risk.oa})` : ""}: ${odds.join(", ")}`);
  if (!parts.length) return [];
  return [`MARKET TYPE AND MARKET RISK (whole market, confirmed closes): ${parts.join("; ")}. These describe the backdrop over weeks to months, not this name; weigh them against a ${side === "put" ? "put" : "call"}'s 1-2 week hold.`];
}

// ---- strategy engines ---------------------------------------------------------

export const GRADER_ENGINE_CLOSED_DAYS = 30;

// `open` / `closed`: engine record trades; `rank`: the Fundamentals engine's
// standing rank (state.engines.fundamentals.rank); `nameOf(id)` the engine's
// display name; `isShares(t)` true for a share trade.
export function enginesGraderLines(r, side, { open = [], closed = [], rank = null, nameOf = (id) => id, isShares = () => false, nowMs = Date.now() } = {}) {
  const sym = r?.sym;
  const bull = side !== "put";
  const mine = (Array.isArray(open) ? open : []).filter((t) => t?.symbol === sym && !t.shadow);
  const cut = nowMs - GRADER_ENGINE_CLOSED_DAYS * DAY_MS;
  const done = (Array.isArray(closed) ? closed : []).filter((t) => t?.symbol === sym && !t.shadow && t.outcome && t.outcome !== "void" && Date.parse(t.exitDate || "") >= cut);
  const rr = rank?.rows?.[sym];
  if (!mine.length && !done.length && !(rr && fin(num(rr.rank)))) return [];
  const parts = [];
  let same = 0, opp = 0;
  const desc = mine.slice(0, 4).map((t) => {
    const long = t.side !== "put";
    if (long === bull) same++; else opp++;
    const what = isShares(t) ? "long shares" : `${t.side === "put" ? "put" : "call"}`;
    const pnl = num(t.optionPnlPct);
    return `${nameOf(t.engine)} ${t.setup || "trade"} ${what} since ${day(t.entryDate) || "?"}${fin(pnl) ? ` (${pct(pnl)})` : ""}`;
  });
  for (const t of mine.slice(4)) { if ((t.side !== "put") === bull) same++; else opp++; }
  if (mine.length) parts.push(`open: ${desc.join("; ")}${mine.length > 4 ? ` and ${mine.length - 4} more` : ""} (${same} on this trade's side, ${opp} opposite)`);
  if (done.length) {
    const w = done.filter((t) => t.outcome === "win").length, l = done.filter((t) => t.outcome === "loss").length;
    parts.push(`closed on this name in the last ${GRADER_ENGINE_CLOSED_DAYS} days: ${w} win${w === 1 ? "" : "s"}, ${l} loss${l === 1 ? "" : "es"}${done.length - w - l ? `, ${done.length - w - l} flat` : ""}`);
  }
  if (rr && fin(num(rr.rank)) && fin(num(rank.n))) parts.push(`Fundamentals engine standing rank ${rr.rank} of ${rank.n} (earnings power, quality, price${rr.zone ? `; ${rr.zone === "mid" ? "middle" : rr.zone} third` : ""})`);
  return [`STRATEGY ENGINES ON ${sym} (the site's rules-only paper engines; none has shown a reliable profit after costs yet, so read this as a cross-check, not a vote): ${parts.join("; ")}.`];
}

// ---- one block --------------------------------------------------------------

export function graderContextBlock(lines) {
  const L = (Array.isArray(lines) ? lines : []).filter((x) => typeof x === "string" && x);
  return L.length ? `\n${L.join("\n")}` : "";
}
