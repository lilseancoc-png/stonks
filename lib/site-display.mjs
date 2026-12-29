// Two display switches (2026-12-28), read when the page files are rendered.
// They change how pages look, never a number, a pick, a grade or a trade.
const on = (value) => !/^(0|off|false|no)$/i.test(String(value ?? '').trim());

// PAGES_WIDE: pages use the whole screen instead of a 1,120 px column.
export function pagesWide(env = process.env) { return on(env.PAGES_WIDE); }
// PICKS_SCORE_BARS: the Owner's Top Picks page draws each score as bars.
export function picksScoreBars(env = process.env) { return on(env.PICKS_SCORE_BARS); }
