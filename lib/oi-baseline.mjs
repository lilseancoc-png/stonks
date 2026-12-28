// Which earlier OI snapshot the near-term OI tracker compares with (ΔOI).
//
// Open interest settles once a day, after a trading session. A scan taken on
// a weekend or a weekday market holiday sees the same settled OI as the next
// trading morning, because nothing traded in between. When such a snapshot
// was the baseline, the next trading morning's ΔOI read ~0 everywhere: on
// Sep 8, 2026 (after Labor Day) the pre-market scan compared with the Sep 7
// holiday scans and flagged nothing. The baseline is therefore the newest
// snapshot from an earlier date that was a trading day; only when none is
// kept does it fall back to the newest snapshot from any earlier date (the
// old rule), so a long outage still has a baseline.
import { sessionForDate, sessionsBetween } from "./us-equity-calendar.mjs";

// True for a weekday NYSE session, false for a weekend or listed holiday,
// null when the calendar does not cover the year (treated as a trading day).
function wasTradingDay(dateKey) {
  const s = sessionForDate(dateKey);
  return s ? s.open : null;
}

// history: { snapshots: [{ etDate, ... }] } oldest first. Returns the chosen
// snapshot or null on a cold start.
export function previousDaySnapshot(history, todayKey) {
  const snaps = (history?.snapshots || []).slice().reverse();
  let fallback = null;
  for (const snap of snaps) {
    if (!snap?.etDate || snap.etDate === todayKey) continue;
    if (!fallback) fallback = snap;
    if (wasTradingDay(snap.etDate) !== false) return snap;
  }
  return fallback;
}

// Did open interest move on since the baseline scan? (2026-12-28)
//
// Now and then the provider skips a morning's update and keeps serving the
// day before's numbers. On Dec 24, 2026 both scans returned exactly the
// Dec 23 open interest, and the tracker called it a fresh comparison: every
// strike read "no change". The contracts held in both scans tell the two
// apart, because on a normal morning most of them have a new number. The
// same rule already guards the next-morning join of flagged option trades
// (dailyOiSnapshots in lib/flow-direction.mjs).
export const OI_UNCHANGED_MAX_SHARE = 0.9;
export const OI_SHARED_MIN = 50;

const contractKey = (c) => `${c.symbol}|${c.side}|${c.strike}|${c.expSec}`;

// { shared, unchanged, updated }. `updated` is null when too few contracts
// are in both lists to tell.
export function oiMoved(before, after) {
  const prev = new Map();
  for (const c of Array.isArray(before) ? before : []) {
    if (c?.symbol != null && Number.isFinite(c.oi)) prev.set(contractKey(c), c.oi);
  }
  let shared = 0, unchanged = 0;
  for (const c of Array.isArray(after) ? after : []) {
    if (c?.symbol == null || !Number.isFinite(c.oi)) continue;
    const was = prev.get(contractKey(c));
    if (was === undefined) continue;
    shared++;
    if (was === c.oi) unchanged++;
  }
  const updated = shared < OI_SHARED_MIN ? null : unchanged / shared < OI_UNCHANGED_MAX_SHARE;
  return { shared, unchanged, updated };
}

// The day a snapshot's numbers first appeared: its own stored `oiFrom`, else
// found by walking back through the earlier days still kept.
export function oiFirstSeen(history, snap) {
  if (!snap?.etDate) return null;
  if (typeof snap.oiFrom === "string") return snap.oiFrom;
  let from = snap.etDate;
  for (const s of (history?.snapshots || []).slice().reverse()) {
    if (!s?.etDate || s.etDate >= from) continue;
    if (oiMoved(s.contracts, snap.contracts).updated !== false) break;
    from = typeof s.oiFrom === "string" ? s.oiFrom : s.etDate;
  }
  return from;
}

// What one scan's change-in-OI numbers are worth. `since` is the day the
// numbers now served first appeared, `baselineDate` the day the numbers they
// are compared with first appeared, and `sessions` how many trading days the
// change covers (2 on the morning after a skipped update).
export function oiSettledRead({ history, baseline, contracts, todayKey }) {
  if (!baseline) return { updated: null, shared: 0, unchanged: 0, since: todayKey, baselineDate: null, sessions: null };
  const moved = oiMoved(baseline.contracts, contracts);
  const baselineDate = oiFirstSeen(history, baseline);
  if (moved.updated === false) return { ...moved, since: baselineDate, baselineDate, sessions: 0 };
  return { ...moved, since: todayKey, baselineDate, sessions: Math.max(1, sessionsBetween(baselineDate, todayKey)) };
}
