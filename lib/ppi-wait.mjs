// Top Picks: no automatic wait before producer prices (2026-12-30, owner
// decision, build 39 of the December 22 build list).
//
// The entry-timing gate holds new picks for the two sessions before a Fed
// decision and before CPI, producer prices (PPI) and jobs reports. Research on
// one-day options (May 2022 to December 2026) found that a producer price
// report adds only 2 to 7% to what they cost, against 20 to 36% for CPI, Fed
// and jobs days: the market does not treat it as a big day, so waiting for it
// only holds trades back. In 2026 the gate covered 87 of 244 sessions at 11:00
// ET; without producer prices it covers 71.
//
// The rule: a producer price report no longer counts as a macro event for the
// entry gate, so it brings no wait, no event-play tag, no event cap and no
// post-event review. CPI, jobs and Fed waits stay, and the gate now sees the
// CPI report right behind a producer price report instead of stopping at the
// nearer one. The AI grader's macro calendar still lists it. The three other
// readers of the same event are left exactly as they were (nearestMacroEvent
// gives them the report again): credit spreads stay out of a producer price
// window, an inverted IV curve in one is still not charged to the grade, and
// the market tape's Fed read is unchanged. No grade moves with this rule.
//
// What the old rule would have done is kept: `eventRisk.ppi` is the report it
// would have named, and ppiOldRead says, for one name and side, whether it
// would have waited or traded through. New trades carry it (`ppiRule`), the run
// archive keeps it per name, and the Track Record's event table splits on it.
// PICKS_PPI_WAIT=1 (Owner Settings, Top Picks, Events) brings the wait back.
// Pure; no AI, no fetch.

import { macroEventPlay } from "./event-play.mjs";

export const PPI_RULE_VERSION = "2026-12-no-ppi-wait";

export function ppiWaitOn(env = process.env) {
  return /^(1|on|true|yes)$/i.test(String(env?.PICKS_PPI_WAIT ?? "").trim());
}
export function isPpiReport(subtype) {
  return /^(?:core-)?ppi(?:-|$)/.test(String(subtype || ""));
}

// The nearest scheduled event with producer prices counted, as before this
// rule: what the structure choice, the IV cost and the tape's Fed axis read.
export function nearestMacroEvent(eventRisk) {
  return eventRisk?.ppi ? { ...eventRisk.ppi, active: true } : eventRisk || null;
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// What the old rule would have done with this name: "wait", or "through" (the
// tape backed the side, so it traded as a capped event play). Null when the
// old rule would have done the same as the new one: no producer price report
// inside the hard window, or a CPI, jobs or Fed event in it as well.
export function ppiOldRead({ eventRisk, side, regime, fightsTape = false, eventAware = true, hardSessions = 2 } = {}) {
  const ppi = eventRisk?.ppi;
  const out = num(ppi?.sessionsOut);
  if (out == null || out < 0 || out > hardSessions) return null;
  const now = eventRisk.active ? num(eventRisk.sessionsOut) ?? num(eventRisk.daysOut) : null;
  if (now != null && now >= 0 && now <= hardSessions) return null;
  const play = eventAware ? macroEventPlay({ side, regime, eventRisk: { ...ppi, active: true }, sessionsOut: out }) : null;
  return { version: PPI_RULE_VERSION, date: ppi.date || null, sessionsOut: out, old: play?.ok && !fightsTape ? "through" : "wait" };
}
