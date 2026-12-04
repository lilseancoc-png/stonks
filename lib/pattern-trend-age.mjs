// Pattern lab odds (2026-12-04, owner approved R4 of the ML / pattern-mining
// roadmap): two plain counting studies, no model, no AI.
//
//   Trend age   How long a stock's trend above (or below) its 50-day average
//               tends to last, and the chance a trend of a given age lasts 20
//               more sessions. The odds table is counted once on the S&P 500
//               bench panel (611 names, 2006-2026) by
//               scripts/pattern-trend-age-research.mjs and committed as
//               research/pattern-lab/trend-age.json; every build only looks up
//               each covered stock's current trend in it. Same rule as the
//               roadmap probe p9: a trend flips only after 5 sessions in a row
//               on the other side of the 50-day average, and it is dated from
//               the first of those 5 sessions.
//   Big days    SPY and QQQ: the chance the next session closes up after a big
//               down day, a big up day and the three states between, from the
//               shared long-history cache every build. A day's size is its
//               return over the standard deviation of the 20 sessions before
//               it (probe p2): big down below -1.5, down -1.5 to -0.5, flat,
//               up 0.5 to 1.5, big up above 1.5.
//
// Both studies show each half of the history apart with its count, so a
// pattern that holds in one half only is visible. Context only: nothing here
// changes a grade, a pick, a gate or an engine.
//
// Pure: no network, no file access.

export const TREND_AGE_VERSION = 1;
export const TREND_MA = 50;
export const TREND_CONFIRM = 5;
export const TREND_AHEAD = 20;
export const TREND_AGES = Object.freeze([5, 10, 20, 40, 60, 100, 150]);
export const BIG_DAY_VERSION = 1;
export const BIG_DAY_SYMBOLS = Object.freeze(["SPY", "QQQ"]);
export const BIG_DAY_WINDOW = 20;
export const BIG_DAY_STATES = Object.freeze([
  { key: "bigDown", label: "Big down day", lo: -Infinity, hi: -1.5 },
  { key: "down", label: "Down day", lo: -1.5, hi: -0.5 },
  { key: "flat", label: "Flat day", lo: -0.5, hi: 0.5 },
  { key: "up", label: "Up day", lo: 0.5, hi: 1.5 },
  { key: "bigUp", label: "Big up day", lo: 1.5, hi: Infinity },
]);

export function patternOddsEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.PATTERN_LAB_ODDS ?? "1").trim()); }

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const r3 = (x) => (fin(x) ? Math.round(x * 1000) / 1000 : null);

function cleanCloses(bars) {
  const byDate = new Map();
  for (const b of bars || []) {
    const t = String(b?.t ?? b?.date ?? "").slice(0, 10);
    const c = Number(b?.c ?? b?.close);
    if (/^\d{4}-\d{2}-\d{2}$/.test(t) && Number.isFinite(c) && c > 0) byDate.set(t, c);
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, c]) => ({ t, c }));
}

// Trend runs on one name's daily closes (oldest first). Every session from the
// 50th on has a side (+1 above the average, -1 below, 0 on it); the side flips
// once 5 sessions in a row sit on the other side, dated from the first of
// them. A finished run's length counts its sessions from its start through the
// next run's start (the probe's `len(x.loc[a:b])`). Returns finished runs and
// the open run at the last close; `leftCensored` marks a run that was already
// going when the history starts.
export function trendRuns(bars, { ma = TREND_MA, confirm = TREND_CONFIRM } = {}) {
  const rows = cleanCloses(bars);
  const runs = [];
  if (rows.length < ma) return { runs, open: null, sessions: rows.length };
  let sum = 0;
  const side = [];
  for (let i = 0; i < rows.length; i++) {
    sum += rows[i].c;
    if (i >= ma) sum -= rows[i - ma].c;
    if (i >= ma - 1) {
      const avg = sum / ma;
      side.push({ i, t: rows[i].t, s: Math.sign(rows[i].c - avg) });
    }
  }
  let cur = side[0].s, start = 0, cnt = 0, cand = null, first = true;
  for (let k = 1; k < side.length; k++) {
    const v = side[k].s;
    if (v !== cur) {
      if (cand == null) cand = k;
      cnt++;
      if (cnt >= confirm) {
        runs.push({ start: side[start].t, end: side[cand].t, dir: cur, len: cand - start + 1, leftCensored: first });
        first = false;
        cur = v; start = cand; cnt = 0; cand = null;
      }
    } else { cnt = 0; cand = null; }
  }
  const last = side.length - 1;
  const open = { start: side[start].t, dir: cur, age: last - start + 1, leftCensored: first, pending: cnt, lastDate: side[last].t };
  return { runs, open, sessions: rows.length };
}

// The odds table from finished runs: for each age, the runs that reached it
// and the share of those that lasted `ahead` more sessions.
export function trendAgeCounts(runs, { ages = TREND_AGES, ahead = TREND_AHEAD } = {}) {
  const out = {};
  for (const dir of [1, -1]) {
    const own = runs.filter((r) => r.dir === dir);
    const lens = own.map((r) => r.len).sort((a, b) => a - b);
    const median = lens.length ? (lens[Math.floor((lens.length - 1) / 2)] + lens[Math.ceil((lens.length - 1) / 2)]) / 2 : null;
    out[dir > 0 ? "up" : "down"] = {
      runs: own.length,
      medianLen: median,
      ages: ages.map((age) => {
        const alive = own.filter((r) => r.len >= age);
        const lasted = alive.filter((r) => r.len >= age + ahead).length;
        return { age, n: alive.length, lasted, pct: alive.length ? r1((lasted / alive.length) * 100) : null };
      }),
    };
  }
  return out;
}

// The table row a current trend of `age` sessions reads: the largest table age
// it has reached (a 33-session trend reads the 20-session row).
export function ageRowFor(table, dir, age) {
  const side = table?.[dir > 0 ? "up" : "down"];
  if (!side || !fin(age)) return null;
  let row = null;
  for (const r of side.ages || []) if (age >= r.age) row = r;
  return row;
}

// Each covered stock's current trend, with the odds row from both halves of
// the committed research table. `research` is research/pattern-lab/trend-age.json.
export function currentTrendAges(barsBySym, research, { isFund = () => false } = {}) {
  const halves = research?.halves || [];
  const rows = [];
  for (const [sym, bars] of Object.entries(barsBySym || {})) {
    if (isFund(sym)) continue;
    const { open, sessions } = trendRuns(bars);
    if (!open || !open.dir) continue;
    const odds = halves.map((h) => {
      const row = ageRowFor(h.table, open.dir, open.age);
      return row ? { label: h.label, age: row.age, pct: row.pct, n: row.n } : { label: h.label, age: null, pct: null, n: 0 };
    });
    rows.push({
      symbol: sym, dir: open.dir > 0 ? "up" : "down", start: open.start, age: open.age,
      ageAtLeast: !!open.leftCensored, pending: open.pending || 0, asOf: open.lastDate, sessions, odds,
    });
  }
  rows.sort((a, b) => (a.dir === b.dir ? b.age - a.age : a.dir === "up" ? -1 : 1));
  return rows;
}

// ---- big days ---------------------------------------------------------------

function sd(xs) {
  if (xs.length < 2) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  const v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return v > 0 ? Math.sqrt(v) : null;
}
export function dayStateOf(z) {
  if (!fin(z)) return null;
  // Right-closed bins, as pandas.cut in the probe: (-inf,-1.5], (-1.5,-0.5], ...
  for (const s of BIG_DAY_STATES) if (z > s.lo && z <= s.hi) return s.key;
  return null;
}

// Every session's size (z) and state, with the next session's return.
export function dayStates(bars, { window = BIG_DAY_WINDOW } = {}) {
  const rows = cleanCloses(bars);
  const ret = [];
  for (let i = 1; i < rows.length; i++) ret.push({ t: rows[i].t, r: rows[i].c / rows[i - 1].c - 1 });
  const out = [];
  for (let i = window; i < ret.length; i++) {
    const s = sd(ret.slice(i - window, i).map((x) => x.r));
    if (!s) continue;
    const z = ret[i].r / s;
    out.push({ t: ret[i].t, r: ret[i].r, z, state: dayStateOf(z), next: i + 1 < ret.length ? ret[i + 1].r : null });
  }
  return out;
}

function stateStats(list) {
  const nx = list.map((d) => d.next).filter(fin);
  if (!nx.length) return { n: 0, upPct: null, avgPct: null };
  const up = nx.filter((x) => x > 0).length;
  return { n: nx.length, upPct: r1((up / nx.length) * 100), avgPct: r3((nx.reduce((s, x) => s + x, 0) / nx.length) * 100) };
}

// One index: the table by state for each half (split at the middle session),
// the all-days baseline per half, and today's state.
export function bigDayOdds(bars, opts = {}) {
  const days = dayStates(bars, opts);
  if (days.length < 200) return { unavailable: true, sessions: days.length };
  const mid = Math.floor(days.length / 2);
  const halves = [days.slice(0, mid), days.slice(mid)].map((part) => ({
    from: part[0].t, to: part[part.length - 1].t,
    all: stateStats(part),
    states: BIG_DAY_STATES.map((s) => ({ key: s.key, label: s.label, ...stateStats(part.filter((d) => d.state === s.key)) })),
  }));
  const last = days[days.length - 1];
  return {
    sessions: days.length, from: days[0].t, to: last.t,
    today: { date: last.t, retPct: r2(last.r * 100), z: r2(last.z), state: last.state, label: BIG_DAY_STATES.find((s) => s.key === last.state)?.label || null },
    halves,
  };
}

// The Pattern lab block. `research` = the committed trend-age table (or null),
// `indexBars` = { SPY: [...], QQQ: [...] } from the long-history cache,
// `barsBySym` = covered stocks' two-year daily bars.
export function buildPatternOdds({ research = null, indexBars = {}, barsBySym = {}, isFund = () => false, enabled = true } = {}) {
  if (!enabled) return { off: true, note: "Switched off in Owner Settings (PATTERN_LAB_ODDS=0)." };
  const bigDays = {};
  for (const sym of BIG_DAY_SYMBOLS) bigDays[sym] = bigDayOdds(indexBars?.[sym]);
  const table = research?.halves?.length ? research : null;
  return {
    version: TREND_AGE_VERSION,
    trendAge: table ? {
      rule: `A trend is the close above (up) or below (down) its ${TREND_MA}-day average. It ends only after ${TREND_CONFIRM} sessions in a row on the other side and is dated from the first of them. The chance shown is the share of past trends that reached this age and then lasted ${TREND_AHEAD} more sessions.`,
      source: table.source || null, builtAt: table.builtAt || null,
      halves: table.halves.map((h) => ({ label: h.label, from: h.from, to: h.to, table: h.table })),
      current: currentTrendAges(barsBySym, table, { isFund }),
      caveat: table.caveat || null,
    } : { unavailable: true, note: "The committed trend-age table (research/pattern-lab/trend-age.json) is missing." },
    bigDays: {
      rule: `A day's size is its return over the standard deviation of the ${BIG_DAY_WINDOW} sessions before it. Big down is below -1.5, big up above +1.5. The chance shown is the share of next sessions that closed up.`,
      symbols: bigDays,
    },
  };
}
