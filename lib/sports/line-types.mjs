// PrizePicks line types (2026-12-02, Owner ask): a player's line on the app
// is a normal (standard) line, a Goblin (a lower line that pays less, More
// only) or a Demon (a higher line that pays more, More only); the promo
// lines (discount, guarantee) are lib/sports/promo.mjs. One label and icon
// per type, so the MCP, the payout log and the Sports pages say the same.
// The page keeps its own copy (LINE_TYPE_TEXT in sports-client.mjs).
export const LINE_TYPES = Object.freeze({
  standard: Object.freeze({ label: 'Normal', icon: '' }),
  goblin: Object.freeze({ label: 'Goblin', icon: '👺' }),
  demon: Object.freeze({ label: 'Demon', icon: '😈' }),
  discount: Object.freeze({ label: 'Discount', icon: '' }),
  guarantee: Object.freeze({ label: 'Guarantee', icon: '' }),
});

export const lineTypeOf = (offer) => (offer && LINE_TYPES[offer] ? offer : 'standard');
export const lineIcon = (offer) => LINE_TYPES[lineTypeOf(offer)].icon;

// A gap this far from the stored standard line reads as a different line
// type, not a line that moved: 1.5, or a tenth of the line on big lines
// (yards move a few at a time; a 240.5 passing line by 5 is still normal).
export const LINE_TYPE_GAP = 1.5;
export const LINE_TYPE_GAP_SHARE = 0.1;

// Does the typed line agree with its line type, against the standard line
// the props scans stored for this player, stat and game (the line archive)?
// matches / looks_goblin / looks_demon / goblin_not_lower / demon_not_higher
// / no_stored_line. Promo lines are checked by promo.mjs, not here.
export function lineTypeCheck({ offer, threshold, standard }) {
  const type = lineTypeOf(offer);
  if (type === 'discount' || type === 'guarantee') return null;
  if (!(typeof standard === 'number' && Number.isFinite(standard)) || !(typeof threshold === 'number' && Number.isFinite(threshold))) return 'no_stored_line';
  const gap = threshold - standard;
  if (type === 'goblin') return gap < 0 ? 'matches' : 'goblin_not_lower';
  if (type === 'demon') return gap > 0 ? 'matches' : 'demon_not_higher';
  const tol = Math.max(LINE_TYPE_GAP, Math.abs(standard) * LINE_TYPE_GAP_SHARE);
  if (gap <= -tol) return 'looks_goblin';
  if (gap >= tol) return 'looks_demon';
  return 'matches';
}

// The standard line stored for one player, stat and game in a day's line
// archive file (lib/sports/line-archive.mjs: [first_line, first_seen_utc,
// line, line_since_utc]); null when the archive has none.
export function archivedPlayerLine(file, gameId, playerId, stat) {
  const v = file?.lines?.[String(gameId) + '|' + String(playerId) + '|' + String(stat)];
  return Array.isArray(v) && typeof v[2] === 'number' && Number.isFinite(v[2]) ? { line: v[2], first_line: typeof v[0] === 'number' ? v[0] : null, since_utc: typeof v[3] === 'string' ? v[3] : null } : null;
}
