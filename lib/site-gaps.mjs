// Days the whole site was down, so nothing could reach Webull (its keys are
// held only by the site; docs/site-down.md). The Strategy engines page prints
// each one as a dated gap beside the numbers it touches. Labels only: nothing
// that picks, sizes, trades, scores or counts a trade reads this file.
//
// Owner, 2026-12-24, on the trades the engines opened in the first pause and
// Webull never bought: "Keep counting them". No reset.
export const SITE_GAPS = Object.freeze([
  Object.freeze({
    id: "2026-12-vercel-pause",
    // The last good Webull run was 4:30 PM ET on Dec 17; the site answered
    // again about 9:20 PM ET on Dec 23.
    startIso: "2026-12-17T21:40:00.000Z",
    endIso: "2026-12-24T02:20:00.000Z",
    label: "December 17 to 23, 2026",
    from: "4:40 PM ET on December 17",
    until: "the night of December 23",
  }),
]);

// The gap an instant falls in, or null.
export function siteGapAt(iso, gaps = SITE_GAPS) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return null;
  return gaps.find((g) => t >= Date.parse(g.startIso) && t < Date.parse(g.endIso)) || null;
}
