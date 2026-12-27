// The market mood line (build 50, 2026-12-24): one plain word for how fearful
// the market is, and how often a big move followed days like it. Shown on the
// Market mood page (?tab=fear-greed) from `mood` in fear-greed.json.
//
// Mood = the plain average of five market gauges, each measured against its own
// last three years (36 months), higher = more fearful:
//   ts   VIX over VIX3M (Yahoo, already read every build)
//   pc   Cboe equity put/call, 5-day average (lib/crowd/put-call.mjs)
//   fg   CNN's Fear & Greed, turned around
//   hy   how far HYG fell behind IEF over 63 sessions (shared history cache)
//   baa  Baa corporate yield over the 10-year (FRED BAA10Y, same cache)
//
// What it can and can't say (research: market-mood-research-2026-12-23): on
// 3,809 days since 2010 a fearful mood meant bigger moves BOTH ways. It never
// told which way, and VIX alone gives nearly the same odds. So this is display
// only: no pick, grade, engine, brief or market read may use it
// (scripts/market-mood-smoke.mjs checks). No AI, no download of its own.
// Off: Owner Settings -> Data & desks -> "Market mood line" (MARKET_MOOD=0).
//
// CNN and Cboe serve about one year, so the three years start from MOOD_SEED,
// monthly totals of the same gauges for Dec 2023 to Oct 2026. Sessions from
// MOOD_RULES.start on are kept in fear-greed-history.json (`mood`) and replace
// the seed month by month.

import { addSessions, sessionsBetween } from "./us-equity-calendar.mjs";

export const MOOD_RULES = Object.freeze({
  version: 1, start: "2026-11-02",
  months: 36, minDays: 252, clip: 4,   // the past each gauge is measured against
  pcDays: 5, hyDays: 63,
  carry: 3, baaCarry: 6,               // sessions an older value may stand in
  redo: 10,                            // newest rows worked out again each build
  fresh: 5,                            // sessions a reading stays on the page
  keep: 900,
});
export const MOOD_GAUGES = Object.freeze(["ts", "pc", "fg", "hy", "baa"]);

// Five equal groups of the days Sep 17, 2010 to Nov 12, 2026: the mood each
// ends at, and in how many of 100 the S&P 500 closed 5% or more below / above
// that day's close at some point in the next 21 sessions.
export const MOOD_LEVELS = Object.freeze([
  { name: "Calm", upTo: -0.67, fall: 6, rise: 3, says: "Big moves have been rare after days like this." },
  { name: "Fairly calm", upTo: -0.39, fall: 9, rise: 6, says: "Big moves have been less common than usual after days like this." },
  { name: "Normal", upTo: -0.06, fall: 13, rise: 10, says: "Big moves have been about as common as usual after days like this, or a little less." },
  { name: "Uneasy", upTo: 0.43, fall: 18, rise: 17, says: "Big moves have been a little more common than usual after days like this, both up and down." },
  { name: "Fearful", upTo: null, fall: 26, rise: 37, says: "Bigger moves both ways: large drops and large jumps have both been far more common after days like this." },
].map(Object.freeze));
// `sure`: where the Fearful odds land in 90 of 100 redraws of whole quarters
// (days in a row share most of the same month).
export const MOOD_ODDS = Object.freeze({ days: 3809, from: "2010-09-17", to: "2026-11-12", within: 21, move: 5, fall: 15, rise: 15, sure: Object.freeze({ fall: [18, 34], rise: [31, 45] }) });

// [days, sum, sum of squares] per month, from 2023-12.
export const MOOD_SEED_FROM = "2023-12";
export const MOOD_SEED = Object.freeze({
  ts: [[20,16.44374,13.52199],[21,18.36974,16.07386],[20,17.9646,16.14861],[20,17.60324,15.50322],[22,20.62594,19.35397],[22,19.43613,17.18597],[19,16.38925,14.14095],[22,20.10648,18.42256],[22,20.30817,18.87817],[20,17.78316,15.85507],[23,22.28281,21.60385],[20,18.10036,16.43728],[21,18.18818,15.8863],[20,17.97303,16.16948],[19,17.17144,15.56729],[21,20.81787,20.68831],[21,22.383,24.03564],[21,19.19729,17.5739],[20,17.49952,15.33019],[22,18.66413,15.83979],[21,17.55165,14.7016],[21,17.7371,14.98826],[23,20.41133,18.16109],[19,17.33044,15.86664],[22,17.96308,14.68628],[20,16.88741,14.27669],[19,17.19178,15.57593],[22,21.7752,21.58508],[21,18.93569,17.11568],[20,16.87189,14.23653],[21,18.55444,16.44938],[22,19.2017,16.7901],[21,17.22795,14.14546],[21,18.00093,15.44966],[22,19.60423,17.50275]],
  pc: [[20,12.268,7.577104],[21,14.994,10.942],[20,12.384,7.692264],[20,12.788,8.19256],[22,14.934,10.18315],[22,13.722,8.613764],[19,12.008,7.610304],[22,13.226,8.019692],[22,14.418,9.543276],[20,12.476,7.920568],[23,12.736,7.065568],[20,11.254,6.36982],[21,11.34,6.128744],[20,11.146,6.238052],[19,10.682,6.027836],[21,12.962,8.025068],[21,13.366,8.559508],[21,11.486,6.313564],[20,11.492,6.637464],[22,12.178,6.766036],[21,12.83,7.867572],[21,11.888,6.77496],[23,12.19,6.472756],[19,11.606,7.116852],[22,12.938,7.64838],[20,11.446,6.60822],[19,12.142,7.792004],[22,14.666,9.839212],[21,11.346,6.196148],[20,10.052,5.061],[21,11.686,6.614036],[22,14.574,9.663708],[21,12.22,7.117328],[21,11.878,6.75186],[22,12.898,7.577364]],
  fg: [[20,-1351,91459],[21,-1507,109281],[20,-1454,106044],[20,-1281,82817],[22,-1141,62905],[22,-1259,73045],[19,-967,49547],[22,-1060,56144],[22,-642,24790],[20,-958,50004],[23,-1562,107484],[20,-1403,101703],[21,-1065,58861],[20,-908,43802],[19,-562,20256],[21,-151,1685],[21,-177,2599],[21,-1356,89902],[20,-1215,75623],[22,-1499,102853],[21,-991,48225],[21,-1034,51450],[23,-1129,59323],[19,-652,24938],[22,-1133,59401],[20,-870,38686],[19,-342,7386],[22,-355,6239],[21,-1248,81356],[20,-1562,122220],[21,-1012,53968],[22,-1104,56270],[21,-1223,72283],[21,-929,42087],[22,-734,29582]],
  hy: [[20,-0.08657388,0.0008460371],[21,-0.133384,0.001522759],[20,-0.1967424,0.003242422],[20,-0.363239,0.007724516],[22,-0.5515696,0.01400291],[22,-0.3761484,0.008516315],[19,-0.03672548,0.001744684],[22,0.1524218,0.002237096],[22,0.6159995,0.01915308],[20,0.3072124,0.006361827],[23,-0.2302232,0.006664341],[20,-0.9191786,0.04329101],[21,-0.9170282,0.04048204],[20,-0.6832671,0.02419159],[19,-0.1305807,0.002211176],[21,0.2324699,0.003967045],[21,1.003072,0.05060952],[21,0.3248563,0.008137576],[20,-0.1708814,0.002019891],[22,-0.7921152,0.03173635],[21,-0.05237698,0.001298996],[21,0.1180821,0.001447953],[23,0.4081339,0.008925076],[19,0.2704397,0.004143261],[22,0.06245743,0.0007938151],[20,-0.2635996,0.004815395],[19,-0.111964,0.001258308],[22,0.1282502,0.0009930782],[21,0.03381946,0.0001972778],[20,-0.2804681,0.006042183],[21,-0.4224056,0.009150522],[22,-0.2683084,0.003474877],[21,-0.1976933,0.002123077],[21,-0.3871662,0.007907117],[22,-0.1156979,0.002554529]],
  baa: [[20,32.44,52.6414],[21,34,55.0604],[20,31.17,48.6027],[20,30.9,47.762],[22,32.19,47.1155],[22,32.3,47.4268],[19,28.77,43.5827],[22,34.94,55.53],[22,38.14,66.1758],[20,33.89,57.4553],[23,35.39,54.5063],[20,28.39,40.3133],[21,29.6,41.7276],[20,28.94,41.8802],[19,27.96,41.1656],[21,34.66,57.2454],[21,40,76.3102],[21,39.11,72.8839],[20,35.29,62.2907],[22,37.55,64.0991],[21,36.36,62.968],[21,35.97,61.6637],[23,38.53,64.5641],[19,33.47,58.9819],[22,38.6,67.7328],[20,33.3,55.4984],[19,32.05,54.1035],[22,39.37,70.4809],[21,35.94,61.5168],[20,32.38,52.4602],[21,32.14,49.1948],[22,34.89,55.3487],[21,34.27,55.9501],[21,31.11,46.1713],[22,32.14,46.9638]]
});

export const marketMoodOn = (env = process.env) => env.MARKET_MOOD !== "0";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v, d) => (v == null ? null : Number(v.toFixed(d)));
const monthNo = (iso) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

// Clean [day, value] pairs, oldest first, one a day (the later one wins).
export function pairs(rows, { positive = true } = {}) {
  const m = new Map();
  for (const [t, raw] of rows || []) {
    const day = String(t ?? "").slice(0, 10), v = num(raw);
    if (DATE_RE.test(day) && v != null && (!positive || v > 0)) m.set(day, v);
  }
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
// Position of the newest pair on or before `day`, -1 when there is none or it
// is more than `carry` sessions older.
function at(list, day, carry) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= day) lo = mid + 1; else hi = mid; }
  return lo && sessionsBetween(list[lo - 1][0], day) <= carry ? lo - 1 : -1;
}

// The five gauges on one session, null where a source has nothing recent.
// src: { vix, vix3m, putCall, fearGreed, hyg, ief, baa } as pairs().
export function gaugesOn(day, src, R = MOOD_RULES) {
  const val = (list, carry = R.carry) => { const i = at(list, day, carry); return i < 0 ? null : list[i][1]; };
  const vix = val(src.vix), vix3m = val(src.vix3m), fg = val(src.fearGreed), baa = val(src.baa, R.baaCarry);
  const p = at(src.putCall, day, R.carry);
  const pc = p >= R.pcDays - 1 ? src.putCall.slice(p - R.pcDays + 1, p + 1).reduce((s, x) => s + x[1], 0) / R.pcDays : null;
  const h = at(src.ratio, day, R.carry);
  return {
    ts: vix && vix3m ? round(vix / vix3m, 4) : null,
    pc: round(pc, 4),
    fg: fg == null ? null : round(-fg, 2),
    hy: h >= R.hyDays ? round(Math.log(src.ratio[h - R.hyDays][1] / src.ratio[h][1]), 5) : null,
    baa: round(baa, 2),
  };
}
export function moodSources({ vix, vix3m, putCall, fearGreed, hyg, ief, baa } = {}) {
  const i = new Map(pairs(ief));
  return {
    vix: pairs(vix), vix3m: pairs(vix3m), putCall: pairs(putCall), fearGreed: pairs(fearGreed, { positive: false }), baa: pairs(baa, { positive: false }),
    ratio: pairs(hyg).filter(([d]) => i.has(d)).map(([d, v]) => [d, v / i.get(d)]),
  };
}

// Stored rows are [day, ts, pc, fg, hy, baa]. Rows a build could not fill are
// filled later while the sources still reach back; the newest `redo` are worked
// out again, so a late or corrected close lands.
export function updateMoodRows(prev, src, lastSession, R = MOOD_RULES) {
  const old = new Map((Array.isArray(prev) ? prev : []).filter((r) => Array.isArray(r) && DATE_RE.test(r[0] || "") && r[0] >= R.start && r[0] <= lastSession).map((r) => [r[0], r]));
  const days = [];
  for (let d = R.start; d && d <= lastSession; d = addSessions(d, 1)) days.push(d);
  return days.map((d, k) => {
    const had = MOOD_GAUGES.map((_, j) => num(old.get(d)?.[j + 1])), again = k >= days.length - R.redo;
    if (!again && had.every((v) => v != null)) return [d, ...had];
    const now = gaugesOn(d, src, R);
    return [d, ...MOOD_GAUGES.map((g, j) => (again ? now[g] ?? had[j] : had[j] ?? now[g]))];
  }).slice(-R.keep);
}

// One session's gauges against the 36 months before it and its own month so far.
export function moodOn(rows, day, { seed = MOOD_SEED, seedFrom = MOOD_SEED_FROM, R = MOOD_RULES } = {}) {
  const row = rows.find((r) => r[0] === day), month = monthNo(day), first = monthNo(`${seedFrom}-01`), startMonth = monthNo(R.start);
  if (!row) return null;
  const z = {};
  MOOD_GAUGES.forEach((g, j) => {
    let n = 0, s = 0, q = 0;
    (seed[g] || []).forEach(([a, b, c], i) => { const m = first + i; if (m < startMonth && m >= month - R.months && m < month) { n += a; s += b; q += c; } });
    for (const r of rows) { const m = monthNo(r[0]), v = r[j + 1]; if (v != null && r[0] <= day && m >= month - R.months) { n++; s += v; q += v * v; } }
    const x = row[j + 1], sd = n > 1 ? Math.sqrt(Math.max(0, (q - (s * s) / n) / (n - 1))) : 0;
    z[g] = x == null || n < R.minDays || !(sd > 0) ? null : Math.max(-R.clip, Math.min(R.clip, (x - s / n) / sd));
  });
  const all = MOOD_GAUGES.map((g) => z[g]);
  return { z, score: all.some((v) => v == null) ? null : all.reduce((a, b) => a + b, 0) / all.length };
}
export const levelOf = (score) => MOOD_LEVELS.findIndex((l) => l.upTo == null || score <= l.upTo);

// What the page shows: the newest session with all five gauges in, or null
// when that is too old to call today's mood.
export function moodPayload(rows, lastSession, R = MOOD_RULES) {
  for (let k = rows.length - 1; k >= 0 && sessionsBetween(rows[k][0], lastSession) <= R.fresh; k--) {
    const m = moodOn(rows, rows[k][0], { R });
    if (m?.score == null) continue;
    return {
      v: R.version, day: rows[k][0], level: levelOf(m.score), score: round(m.score, 2), says: MOOD_LEVELS[levelOf(m.score)].says,
      gauges: MOOD_GAUGES.map((g, j) => ({ id: g, value: g === "fg" ? -rows[k][j + 1] : rows[k][j + 1], z: round(m.z[g], 1) })),
      levels: MOOD_LEVELS.map(({ name, fall, rise }) => ({ name, fall, rise })), odds: { ...MOOD_ODDS },
      note: "How big the next month's moves have been after days like this, up or down. It does not say which way, and VIX alone gives nearly the same odds. Not used by any pick, grade or trade.",
    };
  }
  return null;
}
