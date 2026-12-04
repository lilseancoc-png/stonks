// Soccer team model against the closing odds (2026-12-03, owner ask: "use
// every data point"). football-data.co.uk publishes, free and keyless, one
// CSV per league per season with every finished match's score and the
// closing 1X2 prices (Pinnacle's, else the market average, else Bet365's).
// The data job reads each of the five big European leagues at most once per
// US Eastern day (five requests), removes the books' margin with Shin's
// method, matches each match to the forecast the win-by record froze before
// kickoff, and keeps the market's chances beside it in
// `soccer/market-check.json`. The check grades both on the 90-minute result
// (three-way Brier score and log loss, paired per match): the model has an
// edge on the 1X2 market only if it scores better than the closing price,
// and the closing price is the hardest benchmark there is. It also compares
// football-data's final score with ours (a data check: a mismatch means one
// side has the score wrong). Context only: nothing here changes a forecast,
// a price or a pick. MLS and the Champions League are not in these files.
import { shinProbabilities } from './nba-market.mjs';
import { soccerTeamByName } from './espn-soccer.mjs';

export const MARKET_CHECK_VERSION = 'soccer-market-check-1';
export const FD_LEAGUES = Object.freeze({ E0: 'eng.1', SP1: 'esp.1', D1: 'ger.1', I1: 'ita.1', F1: 'fra.1' });
// Kill switch: SPORTS_MARKET_CHECK=0 (repo env or the Owner Settings site
// switch, read by scripts/sports-ingest.mjs before the run).
export const marketCheckOn = (env = process.env) => String(env?.SPORTS_MARKET_CHECK ?? '').trim() !== '0';
export const MARKET_CHECK_MIN = 30;   // graded matches before a verdict
const T_BAR = 2;                      // paired t needed to call a side better
const MAX_ROWS = 600;                 // a league season is 306 to 380 matches
const pad2 = (n) => String(((n % 100) + 100) % 100).padStart(2, '0');
// Sports soccer season S runs July S to June S + 1: football-data's "2526".
export const fdSeasonCode = (season) => pad2(Number(season)) + pad2(Number(season) + 1);
export const fdUrl = (season, div) => `https://www.football-data.co.uk/mmz4281/${fdSeasonCode(season)}/${div}.csv`;
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const etDay = (ms) => ET_DAY.format(new Date(ms));
const dayGap = (a, b) => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;

// football-data's short club names that the shared name matcher (and its
// aliases) cannot reach, mapped to the full name ESPN uses.
const FD_NAMES = {
  "nott'm forest": 'nottingham forest', 'nottm forest': 'nottingham forest', 'sheffield united': 'sheffield united',
  'ath madrid': 'atletico madrid', 'ath bilbao': 'athletic club', 'sociedad': 'real sociedad', 'betis': 'real betis',
  'celta': 'celta vigo', 'vallecano': 'rayo vallecano', 'espanol': 'espanyol', 'la coruna': 'deportivo la coruna',
  "m'gladbach": 'borussia monchengladbach', 'ein frankfurt': 'eintracht frankfurt', 'hertha': 'hertha berlin',
  'st pauli': 'st. pauli', 'paris sg': 'paris saint germain', 'st etienne': 'saint etienne', 'verona': 'hellas verona',
  // Audit 2026-12-04: both were the live check's only unmatched names. ESPN
  // codes first (koe, ren), then the names ESPN may use.
  'fc koln': ['koe', 'cologne', 'koln'], 'rennes': ['ren', 'stade rennais'],
};
export function fdTeamCode(registry, name, league) {
  const raw = String(name || '').trim();
  const mapped = FD_NAMES[raw.toLowerCase()];
  for (const cand of [...(Array.isArray(mapped) ? mapped : mapped ? [mapped] : []), raw]) {
    const code = soccerTeamByName(registry, cand, league);
    if (code) return code;
  }
  return null;
}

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
const num = (v) => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
// dd/mm/yyyy or dd/mm/yy → yyyy-mm-dd (UK date, the match day in England).
function fdDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const mo = Number(m[2]), d = Number(m[1]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
// Closing prices only: the check is against the market's final word.
const CLOSING = [['pinnacle', 'PSCH', 'PSCD', 'PSCA'], ['average', 'AvgCH', 'AvgCD', 'AvgCA'], ['bet365', 'B365CH', 'B365CD', 'B365CA']];

// One league CSV → [{ date, home, away, hg, ag, odds }] or null when the
// file is not a football-data results file. A row with no closing prices
// keeps `odds: null` (its score still checks ours).
export function parseFootballDataCsv(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const head = splitCsvLine(lines[0]).map((h) => h.trim());
  const col = (n) => head.indexOf(n);
  const need = ['Date', 'HomeTeam', 'AwayTeam', 'FTHG', 'FTAG'];
  if (need.some((n) => col(n) < 0)) return null;
  const sets = CLOSING.map(([source, h, d, a]) => [source, col(h), col(d), col(a)]).filter(([, h, d, a]) => h >= 0 && d >= 0 && a >= 0);
  const out = [];
  for (const line of lines.slice(1, MAX_ROWS + 1)) {
    const f = splitCsvLine(line);
    const date = fdDate(f[col('Date')]), home = String(f[col('HomeTeam')] || '').trim(), away = String(f[col('AwayTeam')] || '').trim();
    const hg = num(f[col('FTHG')]), ag = num(f[col('FTAG')]);
    if (!date || !home || !away || !Number.isInteger(hg) || !Number.isInteger(ag) || hg < 0 || ag < 0 || hg > 20 || ag > 20) continue;
    let odds = null;
    for (const [source, h, d, a] of sets) {
      const p = [num(f[h]), num(f[d]), num(f[a])];
      if (p.every((x) => x != null && x > 1.001 && x < 1000)) {
        const implied = p.map((x) => 1 / x);
        const over = implied.reduce((s, x) => s + x, 0);
        if (over < 0.98 || over > 1.25) continue;      // not a believable 1X2 book
        const [ph, pd, pa] = shinProbabilities(implied);
        odds = { source, home: r4(ph), draw: r4(pd), away: r4(pa), overround: r4(over - 1) };
        break;
      }
    }
    out.push({ date, home, away, hg, ag, odds });
  }
  return out.length ? out : null;
}

// Read the leagues not yet read today, match finished rows to the frozen
// win-by entries, and keep the market beside each. `entries`: the win-by
// record's entries; `games`: the season's stored games (for the league);
// `teams`: the club registry. Returns { record, counts }.
export async function refreshMarketCheck(fetchText, { stored = null, season, entries = {}, games = [], teams = {}, now = Date.now() } = {}) {
  const same = stored && stored.version === MARKET_CHECK_VERSION && stored.season === season;
  const record = {
    version: MARKET_CHECK_VERSION, season, provider: 'football-data.co.uk closing 1X2 prices',
    reads: { ...(same ? stored.reads || {} : {}) }, games: { ...(same ? stored.games || {} : {}) }, unmatched: { ...(same ? stored.unmatched || {} : {}) },
  };
  const today = etDay(now);
  const counts = { requested: 0, read: 0, failed: 0, rows: 0, matched_new: 0, unmatched_rows: 0, no_closing: 0 };
  const leagueOf = new Map((games || []).map((g) => [g.game_id, g.league]));
  const leagueByCode = new Map(Object.values(teams || {}).filter((t) => t?.code).map((t) => [t.code, t.league]));
  // Frozen entries by league and teams, for date-tolerant matching.
  const byTeams = new Map();
  for (const e of Object.values(entries || {})) {
    const lg = leagueOf.get(e.game_id) || leagueByCode.get(e.home) || null;
    if (!lg) continue;
    const k = `${lg}|${e.home}|${e.away}`;
    if (!byTeams.has(k)) byTeams.set(k, []);
    byTeams.get(k).push(e);
  }
  for (const [div, league] of Object.entries(FD_LEAGUES)) {
    if (record.reads[div]?.date === today && record.reads[div]?.ok) continue;
    counts.requested++;
    let rows = null;
    try {
      const text = await fetchText(fdUrl(season, div));
      rows = text == null ? null : parseFootballDataCsv(text);
    } catch { rows = null; }
    if (!rows) { counts.failed++; record.reads[div] = { date: today, ok: false }; continue; }
    counts.read++;
    counts.rows += rows.length;
    const missing = new Set();
    let matched = 0, closing = 0;
    for (const row of rows) {
      if (row.odds) closing++; else counts.no_closing++;
      const h = fdTeamCode(teams, row.home, league), a = fdTeamCode(teams, row.away, league);
      if (!h) missing.add(row.home);
      if (!a) missing.add(row.away);
      if (!h || !a) { counts.unmatched_rows++; continue; }
      const cands = (byTeams.get(`${league}|${h}|${a}`) || []).filter((e) => dayGap(e.date, row.date) <= 1);
      if (cands.length !== 1) continue;            // not frozen (or ambiguous): nothing to grade
      const e = cands[0];
      matched++;
      const prev = record.games[e.game_id];
      if (!prev) counts.matched_new++;
      record.games[e.game_id] = { league, date: row.date, score: [row.hg, row.ag], market: row.odds ? { home: row.odds.home, draw: row.odds.draw, away: row.odds.away } : null, source: row.odds?.source || null, overround: row.odds?.overround ?? null };
    }
    record.reads[div] = { date: today, ok: true, rows: rows.length, closing, matched };
    record.unmatched[div] = [...missing].sort().slice(0, 20);
  }
  record.updated_utc = new Date(now).toISOString();
  return { record, counts };
}

// Grade the model and the closing price on the same matches (90 minutes).
// `entries`: the win-by record's entries (with `final` once graded).
export function marketCheckSummary(record, entries = {}) {
  if (!record || !record.games) return null;
  const rows = [];
  let scoreChecked = 0, scoreMismatch = 0;
  const mismatches = [];
  for (const [id, m] of Object.entries(record.games)) {
    const e = entries?.[id];
    if (!e || !e.final) continue;
    if (Array.isArray(m.score)) {
      scoreChecked++;
      if (m.score[0] !== e.final.home_score || m.score[1] !== e.final.away_score) {
        scoreMismatch++;
        if (mismatches.length < 10) mismatches.push({ game_id: id, ours: [e.final.home_score, e.final.away_score], football_data: m.score });
        continue;   // one side has the score wrong: not graded until it agrees
      }
    }
    if (!m.market || !e.win) continue;
    const pm = [e.win.home, e.win.tie || 0, e.win.away].map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
    const sm = pm.reduce((s, x) => s + x, 0);
    if (!(sm > 0)) continue;
    const model = pm.map((x) => x / sm), market = [m.market.home, m.market.draw, m.market.away];
    if (!market.every((x) => Number.isFinite(x) && x > 0)) continue;
    const o = e.final.margin > 0 ? 0 : e.final.margin === 0 ? 1 : 2;
    const brier = (p) => p.reduce((s, x, i) => s + (x - (i === o ? 1 : 0)) ** 2, 0);
    const ll = (p) => -Math.log(Math.max(p[o], 1e-6));
    rows.push({ league: m.league, bm: brier(model), bk: brier(market), lm: ll(model), lk: ll(market), pick: model.indexOf(Math.max(...model)) === o ? 1 : 0, kpick: market.indexOf(Math.max(...market)) === o ? 1 : 0, gap: Math.max(...model.map((x, i) => Math.abs(x - market[i]))) });
  }
  const grade = (xs) => {
    const n = xs.length;
    if (!n) return { n: 0 };
    const d = xs.map((r) => r.bm - r.bk);
    const md = mean(d);
    const sd = n > 1 ? Math.sqrt(d.reduce((s, x) => s + (x - md) ** 2, 0) / (n - 1)) : null;
    const se = sd != null ? sd / Math.sqrt(n) : null;
    const t = se > 0 ? md / se : null;
    const state = n < MARKET_CHECK_MIN ? 'collecting' : t != null && t > T_BAR ? 'market_better' : t != null && t < -T_BAR ? 'model_better' : 'no_clear_difference';
    return {
      n, state,
      model: { brier: r4(mean(xs.map((r) => r.bm))), log_loss: r4(mean(xs.map((r) => r.lm))), favourite_hit: r4(mean(xs.map((r) => r.pick))) },
      market: { brier: r4(mean(xs.map((r) => r.bk))), log_loss: r4(mean(xs.map((r) => r.lk))), favourite_hit: r4(mean(xs.map((r) => r.kpick))) },
      brier_gap: r4(md), se: r4(se), t: t == null ? null : Math.round(t * 100) / 100,
      mean_max_gap: r4(mean(xs.map((r) => r.gap))),
    };
  };
  const byLeague = {};
  for (const lg of [...new Set(rows.map((r) => r.league))].sort()) byLeague[lg] = grade(rows.filter((r) => r.league === lg));
  const all = grade(rows);
  const reads = Object.entries(record.reads || {}).map(([div, r]) => ({ league: FD_LEAGUES[div] || div, ...r }));
  return {
    season: record.season, source: record.provider, updated_utc: record.updated_utc || null,
    matched: Object.keys(record.games).length, graded: all.n, state: all.n ? all.state : 'collecting', all, by_league: byLeague,
    score_check: { checked: scoreChecked, mismatched: scoreMismatch, examples: mismatches },
    reads, unmatched_names: record.unmatched || {},
    note: 'Three-way Brier score on the 90-minute result, the model frozen before kickoff against the closing no-vig price on the same matches (lower is better; brier_gap = model minus market). The closing price is the hardest benchmark there is: the model shows an edge on the 1X2 market only when it scores clearly better. Context only; nothing here changes a forecast.',
  };
}
