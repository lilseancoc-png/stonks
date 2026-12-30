// Who is on which team today, who is off it, and which team games a player
// missed (2026-12-29, the player tracking check). Pure apart from the two
// roster readers, which get the job's `fetchText`. No model, no AI.
//
// - NBA and MLB: the data job stores each player's team from today's roster
//   (`roster_team`, null for a player on no team, with `roster_date`, the day
//   it was read). Before, a player's team was the team of his last game, so a
//   trade, a waiver or a winter move did not show until he played again.
// - NFL: players.csv already carries the team and the roster status. A
//   regular who is off the active roster counts as out for his teammates even
//   when ESPN's report (25 names a team) leaves him out.
// - NBA: box scores leave out most injured players, so a team's finished game
//   with no line for a player is worked out as missed from the schedule.
//
// A roster that cannot be read changes nothing: the last good one is kept
// until he plays again, else his last game's team counts, as before.
// Owner Settings site switch SPORTS_ROSTERS (0 = as it was before).
export const rostersOn = (env = process.env) => String(env?.SPORTS_ROSTERS ?? '').trim() !== '0';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---- The team now ------------------------------------------------------------
// The team on today's roster: a team code, null (on no team), or undefined
// when no roster newer than his last game says. `last`: his last game's date.
// The same day counts as older: he may have been traded that afternoon.
export function rosterTeam(p, last = null, env = process.env) {
  if (!p || !DAY_RE.test(p.roster_date || '') || !rostersOn(env)) return undefined;
  if (last && !(p.roster_date > last)) return undefined;
  return p.roster_team || null;
}
// A player's team now, for lines, forecasts and picks (`rows`: his games,
// newest first). NFL: players.csv's latest team, refreshed every ingest (it
// moves on a trade or signing before any game is played); a player cut or
// released has none. NBA and MLB: today's roster when it was read after his
// last game, else the team of that game. A player on no roster keeps his last
// team here, so a name the roster source leaves out never drops a player.
export function currentTeam(p, rows, sport) {
  if (sport === 'nfl') return /^(CUT|RLS)$/i.test(p.status || '') ? null : p.team || rows?.[0]?.team || null;
  return rosterTeam(p, rows?.[0]?.date) || rows?.[0]?.team || p.team || null;
}

// ---- NFL: off the active roster ------------------------------------------------
// The word shown and counted (props.mjs OUT). A practice-squad player (DEV)
// can be elevated, so he is not counted as out.
const NFL_OFF = { RES: 'Injured Reserve', PUP: 'PUP', RSN: 'Reserve', RSR: 'Reserve', SUS: 'Suspended', EXE: 'Reserve', CUT: 'Out', RLS: 'Out', RET: 'Out', UFA: 'Out', RFA: 'Out', NWT: 'Out', TRD: 'Out' };
// A listing for `person`, whose last game was with `team`, when the roster
// file says he cannot play for it: off the active roster, or on another team.
export function nflRosterAbsence(person, team, env = process.env) {
  if (!person || !team || !rostersOn(env)) return null;
  const moved = Boolean(person.team) && person.team !== team;
  const status = moved ? 'Out' : NFL_OFF[String(person.status || '').toUpperCase()];
  if (!status) return null;
  return { name: person.name, espn_id: String(person.provider_ids?.espn || ''), team, status, from_roster: true,
    detail: moved ? 'Now with ' + String(person.team).toUpperCase() + ' on the roster file.' : 'Off the active roster (roster file).' };
}

// ---- NBA: missed games ---------------------------------------------------------
// Team games in the box scores, as "game|team": a finished game whose box
// score is not in yet says nothing about who missed it. Kept per rows array.
const boxedCache = new WeakMap();
export function boxedGames(rows) {
  let set = boxedCache.get(rows);
  if (!set) { set = new Set(); for (const r of rows) set.add(r.game_id + '|' + r.team); boxedCache.set(rows, set); }
  return set;
}
// The same, and each player's lines, straight from packed season records.
export function boxLines(recs, playerId = null) {
  const boxed = new Set(), byPlayer = new Map();
  for (const rec of recs) {
    if (!Array.isArray(rec?.rows)) continue;
    const packed = Array.isArray(rec.columns), at = (c) => rec.columns.indexOf(c);
    const [P, G, D, T] = packed ? ['player_id', 'game_id', 'date', 'team'].map(at) : ['player_id', 'game_id', 'date', 'team'];
    for (const r of rec.rows) {
      boxed.add(r[G] + '|' + r[T]);
      if (playerId && r[P] !== playerId) continue;
      if (!byPlayer.has(r[P])) byPlayer.set(r[P], []);
      byPlayer.get(r[P]).push({ game_id: r[G], date: r[D], team: r[T] });
    }
  }
  return { boxed, byPlayer };
}
// Finished games by team, oldest first.
export function finalsByTeam(games, before = null) {
  const out = new Map();
  for (const g of games || []) {
    if (g?.status !== 'final' || !g.local_date || (before && !(g.local_date < before))) continue;
    for (const t of [g.home_team, g.away_team]) { if (!out.has(t)) out.set(t, []); out.get(t).push(g); }
  }
  for (const list of out.values()) list.sort((a, b) => a.local_date.localeCompare(b.local_date) || a.game_id.localeCompare(b.game_id));
  return out;
}
// The team games a player has no line in: between two of his games for the
// same team, and after his last one while today's roster still has him there
// (`now`, from rosterTeam). Not counted, because we cannot tell whose player
// he was: before his first game, and between two different teams.
// `lines`: every line he has ({ game_id, date, team }), any order.
export function missedGames(lines, { finals, boxed, now }) {
  const mine = (lines || []).slice().sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id));
  const have = new Set(mine.map((r) => r.game_id)), out = [];
  for (let i = 0; i < mine.length; i++) {
    const { team, date } = mine[i], next = mine[i + 1];
    if (next ? next.team !== team : now !== team) continue;
    for (const g of finals.get(team) || []) {
      if (g.local_date > date && (!next || g.local_date < next.date) && !have.has(g.game_id) && boxed.has(g.game_id + '|' + team)) out.push({ team, game: g });
    }
  }
  return out;
}
// A missed game as a log row, like the did-not-play rows the box scores do
// carry; `missed` marks it as worked out from the schedule.
export function missedRow(playerId, { team, game }) {
  const home = game.home_team === team;
  return { sport: 'nba', player_id: playerId, game_id: game.game_id, season: game.season, season_type: game.season_type, week: null, date: game.local_date,
    team, opponent: home ? game.away_team : game.home_team, home, played: false, missed: true, minutes: null, stats: {} };
}
// Which of `team`'s games a teammate missed before a game: the box scores'
// did-not-play lines and the games worked out above, as a set of ids.
// `rows`: every stored row (for the box scores read), `finals`: finalsByTeam.
export function absentFrom(person, lines, team, { finals, rows, env = process.env }) {
  const out = new Set((lines || []).filter((r) => r.team === team && r.played === false).map((r) => r.game_id));
  if (!rostersOn(env) || !lines?.length) return out;
  const last = lines.reduce((a, r) => (r.date > a ? r.date : a), '');
  for (const m of missedGames(lines, { finals, boxed: boxedGames(rows), now: rosterTeam(person, last, env) })) if (m.team === team) out.add(m.game.game_id);
  return out;
}

// ---- Reading the rosters (the data job) ------------------------------------------
const ROSTER_MIN = 10, READERS = 6, READ_MS = 90000, GIVE_UP = 3;
export const espnNbaRosterUrl = (code) => `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${code}/roster`;
// ESPN's roster file for one team → its players' ESPN ids, or null when it is
// not this team's or is too short to be a roster.
export function parseEspnRoster(json, code) {
  if (String(json?.team?.abbreviation || '').toLowerCase() !== code) return null;
  const list = (Array.isArray(json.athletes) ? json.athletes : []).flatMap((a) => (Array.isArray(a?.items) ? a.items : [a]));
  const ids = list.map((a) => String(a?.id || '')).filter((id) => /^\d+$/.test(id));
  return ids.length >= ROSTER_MIN ? ids : null;
}
// Runs `read` over `items`, a few at a time; stops after three misses or 90
// seconds, so a source that is down never holds the job up.
async function readAll(items, read, limitMs = READ_MS) {
  let at = 0, failed = 0, stop = false, timer;
  const worker = async () => {
    while (!stop && at < items.length) {
      const item = items[at++];
      let ok = false;
      try { ok = await read(item, () => stop); } catch { ok = false; }
      if (!ok && ++failed >= GIVE_UP) stop = true;
    }
  };
  const timeout = new Promise((r) => { timer = setTimeout(() => { stop = true; r(); }, limitMs); });
  await Promise.race([Promise.all(Array.from({ length: Math.min(READERS, items.length) }, worker)), timeout]);
  clearTimeout(timer);
}
// Every NBA roster → { by: Map(ESPN id → team), read, complete }. A player
// named on two rosters (a trade ESPN is half-way through) is left out of `by`
// and listed in `unclear`.
export async function readNbaRosters(fetchText, teams, limitMs) {
  const by = new Map(), unclear = new Set();
  let read = 0;
  await readAll(teams, async (code, stopped) => {
    const text = await fetchText(espnNbaRosterUrl(code));
    const ids = text ? parseEspnRoster(JSON.parse(text), code) : null;
    if (!ids || stopped()) return false;
    read++;
    for (const id of ids) { if (by.has(id)) unclear.add(id); by.set(id, code); }
    return true;
  }, limitMs);
  for (const id of unclear) by.delete(id);
  return { by, unclear, read, complete: read === teams.length };
}
// MLB's own current club for each player → Map(id → team or null). A player
// with a farm or winter club counts for the big-league club that holds his
// rights; null: MLB names none. A player MLB sends no club for is left out.
export async function readMlbTeams(fetchText, ids, { url, teamOf, batch = 100, limitMs }) {
  const by = new Map(), groups = [];
  for (let i = 0; i < ids.length; i += batch) groups.push(ids.slice(i, i + batch));
  let read = 0;
  await readAll(groups, async (group, stopped) => {
    const text = await fetchText(url(group));
    const people = text ? JSON.parse(text).people : null;
    if (!Array.isArray(people) || !people.length || stopped()) return false;
    read++;
    for (const p of people) if (p?.currentTeam?.id) by.set(String(p.id), teamOf(p.currentTeam.id) || teamOf(p.currentTeam.parentOrgId) || null);
    return true;
  }, limitMs);
  return { by, read, complete: read === groups.length };
}
// Puts today's team on each player record: `roster_team`, `roster_date`, and
// `team` too, the one lists and labels show (his last one when he is on none).
// `teamOf(player)`: a team, null (on no team), or undefined (not read). A
// player not read keeps what the last good run stored, unless he has played
// since.
export function withRosterTeams(players, teamOf, { stored, rowsBySeason, date }) {
  const last = new Map();
  for (const rows of rowsBySeason.values()) for (const r of rows) if (!(last.get(r.player_id)?.date > r.date)) last.set(r.player_id, r);
  const counts = { listed: 0, moved: 0, no_team: 0, kept: 0 };
  const out = players.map(({ roster_team, roster_date, ...p }) => {
    const was = last.get(p.player_id);
    let team = teamOf(p), read = date;
    if (team === undefined) {
      const old = stored.get(p.player_id);
      if (!DAY_RE.test(old?.roster_date || '') || (was && !(old.roster_date > was.date))) return p;
      team = old.roster_team ?? null; read = old.roster_date; counts.kept++;
    } else if (team === null) counts.no_team++;
    else { counts.listed++; if (was && was.team !== team) counts.moved++; }
    return { ...p, ...(team ? { team } : {}), roster_team: team, roster_date: read };
  });
  return { players: out, counts };
}
