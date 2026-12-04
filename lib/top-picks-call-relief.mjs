// Top Picks: the call relief (2026-12-02, owner decision).
//
// The market tape (computeMacroRegime) can read risk-off for weeks on rates
// and oil alone while stocks themselves have stopped falling. From Nov 10 to
// Dec 1 2026 it read risk-off or severe at every run; on Dec 1 the index axis
// voted risk-on, but long yields, the 2-year, crude and the standing "hikes
// priced" Fed vote kept the tape risk-off. Each risk-off run makes a call
// "against" the market: it needs a score of 8 instead of 7 and its score is
// multiplied by about 0.7, so no call could open.
//
// Owner, 2026-12-02: stop raising the call bar when only rates and oil keep
// the tape risk-off. "It should be risk off for a time but not forever or else
// we would never get trades."
//
// The rule: a call on a stock (gold, bond and volatility funds have no market
// side and are left alone) is judged on a neutral tape when
//   - the tape reads risk-off or severe risk-off,
//   - the stock-market votes agree it is not a stock sell-off: the indexes
//     vote is present and at or above zero, and none of VIX, credit or
//     breadth votes risk-off (`STOCK_AXES`), and
//   - the tape has read risk-off for at least `sessions` weekday sessions in
//     a row, today included (default 5, PICKS_CALL_RELIEF_SESSIONS). The first
//     days of a rates scare still raise the bar: on Nov 10-13 2026 a rates
//     shock with flat stocks came just before the Nov 16-20 drop.
// A day with too little data ("insufficient-data") neither counts nor breaks
// the run; a weekend build row is not a session.
//
// Under the relief the call takes the neutral bar (no market lane) and the
// neutral market multiplier (the session confirmation still applies). The
// rates check (the macro-conflict veto) still stops rate-sensitive calls, and
// puts keep the risk-off rules. Pure; no AI, no fetch.
// PICKS_CALL_RELIEF=0 (Owner Settings, Top Picks) turns it off.

export const CALL_RELIEF_VERSION = "2026-12-02-call-relief";
export const CALL_RELIEF_SESSIONS = 5;
export const STOCK_AXES = Object.freeze(["indexes", "vix", "credit", "breadth"]);
const RISK_OFF = new Set(["risk-off", "severe-risk-off", "severe"]);
const SKIP = new Set(["insufficient-data"]);

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function callReliefEnabled(env = process.env) {
  return !/^(0|off|false|no)$/i.test(String(env?.PICKS_CALL_RELIEF ?? "").trim());
}
export function callReliefSessions(env = process.env) {
  const n = Number(String(env?.PICKS_CALL_RELIEF_SESSIONS ?? "").trim());
  return String(env?.PICKS_CALL_RELIEF_SESSIONS ?? "").trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 30 ? n : CALL_RELIEF_SESSIONS;
}

function etDay(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return null;
  try { return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }); }
  catch { return new Date(ms).toISOString().slice(0, 10); }
}
const isWeekday = (date) => { const d = new Date(`${date}T12:00:00Z`).getUTCDay(); return d >= 1 && d <= 5; };

// The tape writes a 0 score with one of these labels when it has no index
// read (no SPY/QQQ bars, or the axis switched off). That 0 is not "stocks are
// calm", so it counts as missing here (audit 2026-12-04).
const NO_READ_LABEL = /^(no index data|index axis off)$/i;

// The tape's axis scores as { key: score }, from the live macroRegime.axes.
export function axisScoresOf(macroRegime) {
  const out = {};
  for (const [k, a] of Object.entries(macroRegime?.axes || {})) {
    if (!a || a.available === false || num(a.score) == null) continue;
    if (NO_READ_LABEL.test(String(a.label || "").trim())) continue;
    out[k] = a.score;
  }
  return out;
}

// The stock-market votes that say "stocks are selling off" (score under 0).
// Null when the indexes vote is missing (no read on stocks, no relief).
export function stockAxesAgainst(scores) {
  if (num(scores?.indexes) == null) return null;
  return STOCK_AXES.filter((k) => num(scores?.[k]) != null && scores[k] < 0);
}

// How many weekday sessions in a row the tape has read risk-off, today
// (riskOffToday) included. `days` is regime-history.json's days[] (date,
// state); rows on or after today are ignored (today comes from the live read).
export function riskOffRun(days, today, riskOffToday = true) {
  if (!riskOffToday) return 0;
  let run = 1;
  const prior = (Array.isArray(days) ? days : []).filter((d) => d && typeof d.date === "string" && (!today || d.date < today))
    .sort((a, b) => a.date.localeCompare(b.date));
  for (let i = prior.length - 1; i >= 0; i--) {
    const d = prior[i];
    if (!isWeekday(d.date) || SKIP.has(d.state)) continue;
    if (!RISK_OFF.has(d.state)) break;
    run++;
  }
  return run;
}

// The read for one run. Null when the tape is not risk-off (nothing to relieve).
export function callRelief(macroRegime, historyDays, asOfIso, { enabled = callReliefEnabled(), sessions = callReliefSessions() } = {}) {
  const state = macroRegime?.state || null;
  if (!enabled || !RISK_OFF.has(state)) return null;
  const today = etDay(asOfIso);
  const scores = axisScoresOf(macroRegime);
  const against = stockAxesAgainst(scores);
  const run = riskOffRun(historyDays, today, true);
  const stocksCalm = Array.isArray(against) && against.length === 0;
  const active = stocksCalm && run >= sessions;
  const why = !Array.isArray(against) ? "no index read"
    : against.length ? `stocks confirm it (${against.join(", ")})`
    : run < sessions ? `risk-off for ${run} of the ${sessions} sessions the relief waits`
    : null;
  return {
    version: CALL_RELIEF_VERSION, active, state, run, sessions, stocksCalm,
    against: against || [], indexes: num(scores.indexes),
    reason: active
      ? `Market risk-off for ${run} sessions on rates, oil and other non-stock votes while stocks are not selling off (indexes ${scores.indexes >= 0 ? "+" : ""}${scores.indexes}; VIX, credit and breadth not risk-off): calls are judged on a neutral tape`
      : `Calls stay against the risk-off market: ${why}`,
  };
}

// The assessment a call row is scored with: the neutral anchor in place of the
// risk-off one, the session confirmation kept.
export function reliefAssessment(assessment, neutralBase = 1) {
  if (!assessment) return assessment;
  return { ...assessment, state: "neutral", base: neutralBase };
}

// Does the relief apply to this scored row on this side? Only stock calls
// (exposure 1) under an active relief.
export function reliefApplies(relief, side, exposure) {
  return !!relief?.active && side === "call" && exposure === 1;
}
