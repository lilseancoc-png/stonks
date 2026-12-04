// Closed-trade archives for the desk logs that used to drop their oldest
// trades (2026-12-04): the Leveraged ETFs log kept the newest 200 closed
// trades and Sector Rotation the newest 250, and anything older was deleted
// for good. Now the trades past the cap move into the log's own `archive`
// list (newest first, capped far higher), and the record shows an all-time
// line beside the recent one. Pure.

// Split the full closed list into the kept recent part and the archive.
// `closed` is oldest first (the log order). Archive rows are de-duplicated by
// `keyOf`; a trade already in the archive is never counted twice.
export function foldClosed(closed, priorArchive, { keep, archiveMax = 5000, keyOf }) {
  const list = Array.isArray(closed) ? closed : [];
  const kept = list.slice(-keep);
  const removed = list.slice(0, Math.max(0, list.length - kept.length));
  const seen = new Set();
  const archive = [];
  // Newest first: the trades leaving the log now are newer than the archive.
  for (const t of [...removed].reverse().concat(Array.isArray(priorArchive) ? priorArchive : [])) {
    if (!t) continue;
    const k = keyOf(t);
    if (seen.has(k)) continue;
    seen.add(k);
    archive.push(t);
  }
  // A trade still in the kept list is not also in the archive.
  const keptKeys = new Set(kept.map(keyOf));
  const deduped = archive.filter((t) => !keptKeys.has(keyOf(t))).slice(0, archiveMax);
  return { closed: kept, archive: deduped };
}

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

// All-time numbers over the kept and archived trades. `valueOf` returns the
// scored number (a % return, an R multiple) or null for a trade not scored.
export function allTimeSummary(kept, archive, { valueOf, dateOf }) {
  const all = [...(Array.isArray(archive) ? archive : []), ...(Array.isArray(kept) ? kept : [])];
  const scored = all.map(valueOf).filter((v) => Number.isFinite(v));
  const wins = scored.filter((v) => v > 0).length;
  const losses = scored.filter((v) => v < 0).length;
  const dates = all.map(dateOf).filter(Boolean).sort();
  return {
    closedCount: all.length,
    scoredCount: scored.length,
    wins,
    losses,
    winRatePct: scored.length ? r1((wins / scored.length) * 100) : null,
    avg: scored.length ? r2(scored.reduce((a, v) => a + v, 0) / scored.length) : null,
    first: dates[0] || null,
    last: dates[dates.length - 1] || null,
    archived: Array.isArray(archive) ? archive.length : 0,
  };
}
