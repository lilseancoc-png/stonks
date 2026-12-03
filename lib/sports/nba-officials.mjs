// NBA referees (2026-12-03): who officiated each stored game, read from the
// NBA.com box-score files the data job already reads for its cross-check
// (`game.officials`), plus a bounded backfill of the current and the previous
// season. Kept in `nba/officials.json`; no new site, no AI.
//
// The referee test asks whether a crew's lean (its officials' free throws and
// points per game in their earlier games, against the league and the two
// teams' own numbers) says anything about the next game's total. It is a
// walk-forward test on game totals; until it passes on both halves of the
// logged games nothing reads a crew into a forecast, and there is no daily
// read of the next day's assignments (official.nba.com).

import { NBA_COM_URLS, nbaComText, nbaComTricode, parseNbaComSchedule } from './hoopr.mjs';

export const OFFICIALS_VERSION = 'nba-officials-1';
export const OFFICIALS = Object.freeze({
  perRun: 60,          // box files read for the backfill each run
  concurrency: 4,
  minPrior: 10,        // an official counts toward a crew lean after 10 logged games
  minCrew: 2,          // officials with a lean in the crew
  minGames: 400,       // scored games before the test can pass
  passT: 2,            // overall t value
  halfT: 1,            // each half, same sign
  maxTry: 1230,        // regular season games in a season (game numbers 1 to 1,230)
});

const idOk = (v) => /^\d{1,10}$/.test(String(v ?? ''));
// game.officials → [{ id, name }], two to four; null when the file has none.
export function parseNbaComOfficials(json) {
  const list = json?.game?.officials;
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const o of list) {
    const name = String(o?.name || [o?.firstName, o?.familyName].filter(Boolean).join(' ')).trim().slice(0, 60);
    if (idOk(o?.personId) && name && !out.some((x) => x.id === String(o.personId))) out.push({ id: String(o.personId), name });
  }
  return out.length >= 2 ? out.slice(0, 4) : null;
}
// The box file's own game: date (Eastern, from gameEt or gameCode) and teams.
export function nbaComGameOf(json) {
  const g = json?.game;
  if (!g?.homeTeam?.teamTricode || !g?.awayTeam?.teamTricode) return null;
  const code = /^(\d{4})(\d{2})(\d{2})\//.exec(String(g.gameCode || ''));
  const date = code ? `${code[1]}-${code[2]}-${code[3]}` : String(g.gameEt || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { date, home: g.homeTeam.teamTricode, away: g.awayTeam.teamTricode, status: Number(g.gameStatus) };
}
// NBA.com regular season game ids: 002 + the season's start year (two digits)
// + a five-digit game number.
export const nbaComGameId = (season, n) => '002' + String(season % 100).padStart(2, '0') + String(n).padStart(5, '0');

const emptyRecord = () => ({ version: OFFICIALS_VERSION, games: {}, tried: {} });
export function validOfficialsRecord(rec) {
  return rec && rec.version === OFFICIALS_VERSION && rec.games && typeof rec.games === 'object' && rec.tried && typeof rec.tried === 'object' ? rec : null;
}

// Read officials for finals not yet logged: the current season's from the
// NBA.com schedule (game ids known), then the previous season's by game
// number. `games`: our games (current and previous season). Returns the new
// record and counts.
export async function refreshNbaOfficials(fetchText, { games, stored, season, now = Date.now(), perRun = OFFICIALS.perRun }) {
  const rec = validOfficialsRecord(stored) ? structuredClone(stored) : emptyRecord();
  const counts = { read: 0, logged: 0, no_officials: 0, unmatched: 0, failed: 0 };
  const ours = new Map();
  for (const g of games || []) {
    if (g?.status !== 'final' || !g.local_date || !g.game_id) continue;
    ours.set(g.local_date + '|' + nbaComTricode(g.away_team) + '|' + nbaComTricode(g.home_team), g);
  }
  const want = []; // { nbaId, season }
  const raw = await nbaComText(fetchText, NBA_COM_URLS.schedule);
  let schedule = null;
  try { schedule = raw ? parseNbaComSchedule(JSON.parse(raw)) : null; } catch { schedule = null; }
  const logged = new Set(Object.keys(rec.games));
  if (schedule) {
    // Newest first, so the latest games land before the backfill reaches
    // the start of the season.
    for (const s of [...schedule].sort((a, b) => b.date.localeCompare(a.date))) {
      const g = ours.get(s.date + '|' + s.away + '|' + s.home);
      if (g && !logged.has(g.game_id)) want.push({ nbaId: s.game_id, season });
    }
  }
  const prev = season - 1;
  // 'unavailable': NBA.com kept no box files for that season (a whole run's
  // tries came back empty), so it is not tried again.
  const prevOpen = rec.tried[prev] !== 'unavailable';
  let next = Number(rec.tried[prev]) || 0;
  while (prevOpen && want.length < perRun && next < OFFICIALS.maxTry) want.push({ nbaId: nbaComGameId(prev, ++next), season: prev, n: next });
  const todo = want.slice(0, perRun);
  let prevFound = 0;
  for (let i = 0; i < todo.length; i += OFFICIALS.concurrency) {
    await Promise.all(todo.slice(i, i + OFFICIALS.concurrency).map(async (w) => {
      const text = await nbaComText(fetchText, NBA_COM_URLS.box(w.nbaId));
      if (text == null) { counts.failed++; return; }
      counts.read++;
      if (w.n) prevFound++;
      let json = null;
      try { json = JSON.parse(text); } catch { counts.failed++; return; }
      const game = nbaComGameOf(json), officials = parseNbaComOfficials(json);
      if (!game) { counts.failed++; return; }
      if (!officials) { counts.no_officials++; return; }
      const g = ours.get(game.date + '|' + game.away + '|' + game.home);
      if (!g) { counts.unmatched++; return; }
      rec.games[g.game_id] = { date: g.local_date, season: g.season ?? w.season, officials };
      counts.logged++;
    }));
  }
  // A previous-season game number is tried once; the newest one tried is kept.
  const prevTries = todo.filter((w) => w.n);
  if (prevTries.length >= 10 && !prevFound && !(Number(rec.tried[prev]) > 0)) rec.tried[prev] = 'unavailable';
  else if (prevTries.length) rec.tried[prev] = prevTries.reduce((m, w) => Math.max(m, w.n), Number(rec.tried[prev]) || 0);
  // Keep two seasons.
  for (const [id, g] of Object.entries(rec.games)) if (!(g.season >= prev)) delete rec.games[id];
  for (const s of Object.keys(rec.tried)) if (Number(s) < prev) delete rec.tried[s];
  rec.updated_utc = new Date(now).toISOString();
  rec.backfill = { season: prev, tried_through: rec.tried[prev] || 0, done: rec.tried[prev] === 'unavailable' || Number(rec.tried[prev]) >= OFFICIALS.maxTry };
  return { record: rec, counts: { ...counts, games_logged: Object.keys(rec.games).length, schedule: schedule ? 'ok' : 'unavailable' } };
}

// Game totals the test reads: free throws attempted (summed from the player
// rows) and points (the final score).
function gameTotals(games, rows) {
  const fta = new Map();
  for (const r of rows || []) {
    if (!r?.played) continue;
    const v = r.stats?.free_throws_attempted;
    if (!Number.isFinite(v)) continue;
    const t = fta.get(r.game_id) || { n: 0, sum: 0 };
    t.n++; t.sum += v; fta.set(r.game_id, t);
  }
  const out = [];
  for (const g of games || []) {
    if (g?.status !== 'final' || !g.local_date || !Number.isFinite(g.home_score) || !Number.isFinite(g.away_score)) continue;
    const f = fta.get(g.game_id);
    out.push({ id: g.game_id, date: g.local_date, home: g.home_team, away: g.away_team, points: g.home_score + g.away_score, fta: f && f.n >= 10 ? f.sum : null });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
const tOf = (pairs) => {
  const n = pairs.length;
  if (n < 30) return { n, r: null, t: null };
  const mx = pairs.reduce((a, p) => a + p[0], 0) / n, my = pairs.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  if (!(sxx > 0 && syy > 0)) return { n, r: 0, t: 0 };
  const r = sxy / Math.sqrt(sxx * syy);
  const t = r * Math.sqrt((n - 2) / Math.max(1e-9, 1 - r * r));
  return { n, r: Math.round(r * 1000) / 1000, t: Math.round(t * 100) / 100, slope: Math.round((sxy / sxx) * 1000) / 1000 };
};

// Walk-forward: each game's crew lean from the officials' earlier games only,
// against the game's total less what the league and the two teams' earlier
// games expect.
export function refereeTest({ games, rows, record }) {
  const log = validOfficialsRecord(record)?.games || {};
  const totals = gameTotals(games, rows);
  const out = { version: OFFICIALS_VERSION, rule: `crew lean from ${OFFICIALS.minPrior}+ earlier games per official, ${OFFICIALS.minCrew}+ of the crew; passes with ${OFFICIALS.minGames}+ games, t ${OFFICIALS.passT}+ overall and ${OFFICIALS.halfT}+ in each half, same sign`,
    games_logged: Object.keys(log).length, games_with_totals: totals.length };
  const res = {};
  for (const key of ['fta', 'points']) {
    const league = { n: 0, sum: 0 }, team = new Map(), ref = new Map(), pairs = [];
    let day = null, pending = [];
    const flush = () => {
      for (const p of pending) {
        league.n++; league.sum += p.v;
        for (const t of [p.home, p.away]) { const s = team.get(t) || { n: 0, sum: 0 }; s.n++; s.sum += p.v; team.set(t, s); }
        for (const o of p.officials) { const s = ref.get(o) || { n: 0, sum: 0 }; s.n++; s.sum += p.v - p.expect; ref.set(o, s); }
      }
      pending = [];
    };
    for (const g of totals) {
      const v = g[key];
      if (!Number.isFinite(v)) continue;
      if (g.date !== day) { flush(); day = g.date; } // same-day games never see each other
      if (league.n < 50) { pending.push({ ...g, v, expect: league.n ? league.sum / league.n : v, officials: (log[g.id]?.officials || []).map((o) => o.id) }); continue; }
      const avg = league.sum / league.n;
      const teamDev = (t) => { const s = team.get(t); return s && s.n >= 5 ? s.sum / s.n - avg : 0; };
      const expect = avg + teamDev(g.home) + teamDev(g.away);
      const officials = (log[g.id]?.officials || []).map((o) => o.id);
      const leans = officials.map((o) => ref.get(o)).filter((s) => s && s.n >= OFFICIALS.minPrior).map((s) => s.sum / s.n);
      if (leans.length >= OFFICIALS.minCrew) pairs.push([leans.reduce((a, b) => a + b, 0) / leans.length, v - expect, g.date]);
      pending.push({ ...g, v, expect, officials });
    }
    flush();
    const half = Math.floor(pairs.length / 2);
    const all = tOf(pairs), first = tOf(pairs.slice(0, half)), second = tOf(pairs.slice(half));
    const pass = all.n >= OFFICIALS.minGames && Math.abs(all.t ?? 0) >= OFFICIALS.passT &&
      [first, second].every((h) => Math.sign(h.t ?? 0) === Math.sign(all.t ?? 0) && Math.abs(h.t ?? 0) >= OFFICIALS.halfT);
    res[key] = { ...all, halves: [first, second], pass, ...(pairs.length ? { from: pairs[0][2], to: pairs[pairs.length - 1][2] } : {}) };
  }
  const scored = Math.max(res.fta.n, res.points.n);
  return { ...out, scored, state: scored >= OFFICIALS.minGames ? 'tested' : 'too_few_games', fta: res.fta, points: res.points,
    pass: res.fta.pass || res.points.pass,
    note: res.fta.pass || res.points.pass ? 'a crew lean held on both halves; next step is a daily read of tomorrow\'s assignments' : 'no daily assignment read until a crew lean holds on both halves' };
}
