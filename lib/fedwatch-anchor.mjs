// The policy rate the FedWatch math starts from (2026-12-11 data check).
//
// fetchFedwatchSnapshot prices each meeting against the rate before it, and
// the first meeting's pre-rate is the FOMC target-range midpoint of the
// latest effective fed funds rate (EFFR). The EFFR for day D reflects only
// decisions made before D and the New York Fed publishes it the next
// morning, so for a day or two after a decision the newest EFFR is the
// pre-decision rate. On 2026-12-10 (EFFR 3.89% for Dec 9, the day of a 25 bp
// hike) the January meeting read "100% hike, 80% of it 50 bp": the futures
// already held the December hike and the anchor did not. This adds every
// decided move from a meeting on or after the EFFR's date and before today,
// read from the FOMC vote history the calendar already fetches
// (fetchFomcVoteHistory). Pure; no fetch. The browser's live recompute reads
// the result from calendar.json's fomc.anchor.

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Basis points one recorded decision moved the target range: "Hold" = 0,
// "25 bp hike" = +25, "50 bp cut" = -50. A raise or lower with no size reads
// as the standard 25 bp step. Null when the record names no decision.
export function decidedMoveBps(record) {
  const decision = String(record?.decision || "").toLowerCase();
  if (decision === "maintain") return 0;
  if (decision !== "raise" && decision !== "lower") return null;
  const m = /(\d+(?:\.\d+)?)\s*bp/i.exec(String(record?.decisionLabel || ""));
  const size = m ? Math.round(Number(m[1])) : 25;
  if (!Number.isFinite(size) || size <= 0 || size > 200) return null;
  return decision === "raise" ? size : -size;
}

// midpoint: the target-range midpoint of the EFFR (fedTargetRangeMidpoint).
// effrAsOf: the EFFR's own date. voteHistory: { meetings: [{ date, decision,
// decisionLabel }] }. today: the build's date (YYYY-MM-DD). A meeting on
// `today` is still upcoming for the FedWatch table, so it is not counted.
export function fedwatchAnchor({ midpoint, effrAsOf = null, voteHistory = null, today = null } = {}) {
  if (!Number.isFinite(midpoint)) return { rate: midpoint, midpoint, pendingBps: 0, pending: [] };
  const asOf = String(effrAsOf || "").slice(0, 10);
  const day = String(today || "").slice(0, 10);
  const pending = [];
  let pendingBps = 0;
  if (DATE.test(asOf) && DATE.test(day)) {
    for (const r of Array.isArray(voteHistory?.meetings) ? voteHistory.meetings : []) {
      const d = String(r?.date || "").slice(0, 10);
      if (!DATE.test(d) || d < asOf || d >= day) continue;
      const bps = decidedMoveBps(r);
      if (bps == null) continue;
      if (bps !== 0) pending.push({ date: d, bps });
      pendingBps += bps;
    }
  }
  pending.sort((a, b) => a.date.localeCompare(b.date));
  const rate = Math.round((midpoint + pendingBps / 100) * 1000) / 1000;
  return { rate, midpoint, pendingBps, pending };
}
