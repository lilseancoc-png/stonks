// MLB Statcast expected stats (2026-12-03, owner ask: "use every data point").
// Baseball Savant's public expected-statistics leaderboard, read as CSV once
// per finished season for batters and pitchers (two requests a season,
// kept in `mlb/statcast.json`; a season is read again only while it may still
// change, until November 15 after it). No key, no AI, no scraping of pages:
// the leaderboard's own `csv=true` download.
//
// What it gives: each player's prior-season expected numbers beside the real
// ones (xBA, xSLG, xwOBA; pitchers xERA and the xwOBA they allowed). The gap
// (expected minus real) says how much luck sat in last season's line. The
// model check scores three research inputs from it, walk-forward safe (a row
// in season S reads season S - 1 only):
//   xstats_bat    the hitter's own [xwOBA - wOBA, xSLG - SLG], shrunk by PA
//   xstats_opp    the opposing starter's xwOBA - wOBA allowed, shrunk by PA
//   xstats_pitch  the pitcher's own [xERA - ERA (per 9 / 10), xwOBA - wOBA]
// They are research only (reported in the check with `would_apply`), never
// served, until a holdout run passes them; the player route and the MCP show
// the numbers as context.
export const STATCAST_VERSION = 'mlb-statcast-1';
export const SAVANT_URLS = Object.freeze({
  batter: (year) => `https://baseballsavant.mlb.com/leaderboard/expected_statistics?type=batter&year=${year}&position=&team=&filterType=bip&min=25&csv=true`,
  pitcher: (year) => `https://baseballsavant.mlb.com/leaderboard/expected_statistics?type=pitcher&year=${year}&position=&team=&filterType=bip&min=25&csv=true`,
});
export const STATCAST_FACTORS = Object.freeze(['xstats_bat', 'xstats_opp', 'xstats_pitch']);
const SHRINK_PA = 200;
const MAX_ROWS = 2000;
const round = (x, d = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const num = (v) => { const s = String(v ?? '').trim(); if (s === '' || s === 'null') return null; const n = Number(s); return Number.isFinite(n) ? n : null; };

// One CSV line → fields (quoted fields may hold commas and doubled quotes).
function splitCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

// The leaderboard CSV → { id → numbers } by header name, so a reordered or
// widened file still reads. Columns it needs: player_id plus pa and the
// pairs below; a file without player_id or any pair is refused (null).
const PAIRS = Object.freeze({ ba: ['ba', 'est_ba'], slg: ['slg', 'est_slg'], woba: ['woba', 'est_woba'], era: ['era', 'xera'] });
export function parseSavantCsv(text, kind) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const head = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  const col = (name) => head.indexOf(name);
  const idCol = col('player_id');
  if (idCol < 0) return null;
  const wanted = kind === 'pitcher' ? ['woba', 'era'] : ['ba', 'slg', 'woba'];
  if (!wanted.some((k) => col(PAIRS[k][0]) >= 0 && col(PAIRS[k][1]) >= 0)) return null;
  const paCol = col('pa') >= 0 ? col('pa') : col('bip');
  const out = {};
  let n = 0;
  for (const line of lines.slice(1)) {
    if (++n > MAX_ROWS) break;
    const f = splitCsvLine(line);
    const id = String(f[idCol] || '').trim();
    if (!/^\d{3,8}$/.test(id)) continue;
    const pa = paCol >= 0 ? num(f[paCol]) : null;
    if (!(pa > 0)) continue;
    const rec = { pa: Math.round(pa) };
    for (const k of wanted) {
      const [real, est] = PAIRS[k];
      const a = col(real) >= 0 ? num(f[col(real)]) : null, b = col(est) >= 0 ? num(f[col(est)]) : null;
      // Sanity: rates in 0..2 (SLG can pass 1), ERA in 0..40.
      const okv = (v) => v != null && v >= 0 && v <= (k === 'era' ? 40 : 2.5);
      if (okv(a) && okv(b)) { rec[k] = round(a, 3); rec['x' + k] = round(b, 3); }
    }
    if (Object.keys(rec).length > 1) out[id] = rec;
  }
  return Object.keys(out).length ? out : null;
}

// A season's numbers may still change until November 15 after it.
const settled = (season, fetchedUtc) => Boolean(fetchedUtc) && Date.parse(fetchedUtc) >= Date.parse(`${season}-11-15T00:00:00Z`);

// Read the seasons asked for that are not settled in the stored record.
// Returns { record, counts }; a failed read keeps the stored season.
export async function refreshStatcast(fetchText, { stored = null, seasons = [], now = Date.now() } = {}) {
  const record = { version: STATCAST_VERSION, provider: 'Baseball Savant expected statistics', seasons: { ...(stored?.version === STATCAST_VERSION ? stored.seasons || {} : {}) } };
  const counts = { requested: 0, read: 0, failed: 0, kept: 0 };
  for (const season of seasons) {
    const prior = record.seasons[season];
    if (prior && settled(season, prior.fetched_utc)) { counts.kept++; continue; }
    const got = {};
    for (const kind of ['batter', 'pitcher']) {
      counts.requested++;
      try {
        const text = await fetchText(SAVANT_URLS[kind](season));
        const parsed = text == null ? null : parseSavantCsv(text, kind);
        if (parsed) { got[kind + 's'] = parsed; counts.read++; } else counts.failed++;
      } catch { counts.failed++; }
    }
    if (got.batters || got.pitchers) {
      record.seasons[season] = { fetched_utc: new Date(now).toISOString(), batters: got.batters || prior?.batters || {}, pitchers: got.pitchers || prior?.pitchers || {} };
    }
  }
  // Keep three seasons at most.
  const keep = Object.keys(record.seasons).map(Number).sort((a, b) => b - a).slice(0, 3);
  record.seasons = Object.fromEntries(keep.map((s) => [s, record.seasons[s]]));
  counts.batters = Object.values(record.seasons).reduce((n, s) => n + Object.keys(s.batters || {}).length, 0);
  counts.pitchers = Object.values(record.seasons).reduce((n, s) => n + Object.keys(s.pitchers || {}).length, 0);
  return { record, counts };
}

const shrink = (pa) => pa / (pa + SHRINK_PA);
// One player's prior-season gaps as model inputs (×10 so a 0.030 wOBA gap
// reads 0.3), shrunk by plate appearances; null without a line.
export function batGap(rec) {
  if (!rec || !(rec.pa > 0) || rec.woba == null || rec.slg == null) return null;
  const w = shrink(rec.pa);
  return [round((rec.xwoba - rec.woba) * 10 * w, 3), round((rec.xslg - rec.slg) * 10 * w, 3)];
}
export function pitchGap(rec) {
  if (!rec || !(rec.pa > 0) || rec.woba == null) return null;
  const w = shrink(rec.pa);
  const era = rec.era != null && rec.xera != null ? round(((rec.xera - rec.era) / 10) * w, 3) : 0;
  return [era, round((rec.xwoba - rec.woba) * 10 * w, 3)];
}
export function oppGap(rec) {
  if (!rec || !(rec.pa > 0) || rec.woba == null) return null;
  return [round((rec.xwoba - rec.woba) * 10 * shrink(rec.pa), 3)];
}

// Research inputs for the model check: row → { name: z } (season S reads
// S - 1); models.mjs FACTOR_STATS keeps each on the stats it speaks to.
export function statcastResearch(record, rows) {
  const seasons = record?.seasons || {};
  if (!Object.keys(seasons).length) return null;
  const startedBy = new Map();
  for (const r of rows || []) if (r && r.starter === true && (r.stats?.batters_faced ?? 0) > 0) startedBy.set(r.game_id + '|' + r.team, r.player_id);
  return {
    names: [...STATCAST_FACTORS],
    inputs: (row) => {
      const prev = seasons[Number(row.season) - 1];
      if (!prev) return null;
      const out = {};
      const pitcher = (row.stats?.batters_faced ?? 0) > 0;
      if (!pitcher) {
        const b = batGap(prev.batters?.[row.player_id]);
        if (b) out.xstats_bat = b;
        const opp = startedBy.get(row.game_id + '|' + row.opponent);
        const o = opp && opp !== row.player_id ? oppGap(prev.pitchers?.[opp]) : null;
        if (o) out.xstats_opp = o;
      } else {
        const p = pitchGap(prev.pitchers?.[row.player_id]);
        if (p) out.xstats_pitch = p;
      }
      return Object.keys(out).length ? out : null;
    },
  };
}

// One player's newest finished season, for the player route and the MCP.
export function statcastSummary(record, playerId) {
  const seasons = Object.keys(record?.seasons || {}).map(Number).sort((a, b) => b - a);
  for (const s of seasons) {
    const sea = record.seasons[s];
    const b = sea.batters?.[playerId], p = sea.pitchers?.[playerId];
    if (!b && !p) continue;
    const pair = (rec, k) => (rec && rec[k] != null ? { actual: rec[k], expected: rec['x' + k], gap: round(rec['x' + k] - rec[k], 3) } : undefined);
    return {
      season: s, source: 'Baseball Savant expected statistics', fetched_utc: sea.fetched_utc,
      ...(b ? { batting: { pa: b.pa, ba: pair(b, 'ba'), slg: pair(b, 'slg'), woba: pair(b, 'woba') } } : {}),
      ...(p ? { pitching: { batters_faced: p.pa, woba_allowed: pair(p, 'woba'), era: pair(p, 'era') } } : {}),
      note: 'Expected minus actual from last season: positive for a hitter (negative ERA gap for a pitcher) means his results ran behind his contact quality. Shown as context; the model only tests it so far.',
    };
  }
  return null;
}
