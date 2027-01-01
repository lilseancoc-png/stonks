// Soccer adapter (2026-12-01): ESPN's free public site API (no key).
// Seven competitions (SOCCER_LEAGUES in lib/sports/schema.mjs) make one
// Sports league; every game and row carries its `league`. A season runs
// July to June by date (lib/sports/time.mjs), so an MLS calendar year is
// split across two Sports seasons.
//
// Games: one scoreboard request per competition per calendar year
// (`dates=YYYY&limit=1000`; ESPN refuses date ranges). Player lines: one
// match summary per finished match (about 430 KB each). A season is about
// 2,600 matches, so the summaries are read incrementally: rows already
// stored are kept, at most MAX_SUMMARIES_PER_RUN new matches are read a
// run, and a season with matches still unread is stored as not complete
// so the next run carries on. The first runs fill the two stored seasons;
// after that a run reads only that day's new finals.
//
// Minutes come from the line-up and the substitution and red-card minutes
// (stoppage time counts as the 90th or 45th minute). ESPN's match files
// have no passes, tackles or clearances.
import { SOCCER_LEAGUES, SOCCER_LEAGUE_IDS, validateGame, validatePlayer, validatePlayerGame } from './schema.mjs';
import { seasonFor } from './time.mjs';

export const SOCCER_ADAPTER_VERSION = 1;
export const MAX_SUMMARIES_PER_RUN = 1200;
const CONCURRENCY = 6;
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
export const ESPN_SOCCER_URLS = Object.freeze({
  scoreboard: (league, year) => `${BASE}${league}/scoreboard?dates=${year}&limit=1000`,
  summary: (league, eventId) => `${BASE}${league}/summary?event=${eventId}`,
});
const LEAGUE_SET = new Set(SOCCER_LEAGUE_IDS);

function statusOf(type) {
  const name = String(type?.name || '');
  if (/POSTPONED|DELAYED/.test(name)) return 'postponed';
  if (/CANCELED|CANCELLED|ABANDONED|FORFEIT/.test(name)) return 'canceled';
  if (type?.completed === true && type?.state === 'post') return 'final';
  if (type?.state === 'in') return 'in_progress';
  return 'scheduled';
}

// Team codes: ESPN's abbreviation in lower case; a second club with the
// same abbreviation (another league) gets a digit. `registry` maps ESPN team
// ids to { code, name, league } and is stored in the players record, so a
// code never changes once given.
export function teamCodeFor(registry, espnId, abbr, name, league) {
  const id = String(espnId || '');
  if (!/^\d+$/.test(id)) return null;
  if (registry[id]) {
    if (name && registry[id].name !== name) registry[id].name = String(name).slice(0, 60);
    return registry[id].code;
  }
  const taken = new Set(Object.values(registry).map((t) => t.code));
  let base = String(abbr || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 't' + id;
  if (!/^[a-z0-9]/.test(base)) base = 't' + base;
  let code = base, n = 2;
  while (taken.has(code)) code = base + n++;
  registry[id] = { code, name: String(name || abbr || code).slice(0, 60), league };
  return code;
}

// The MLS All-Star game sits in ESPN's league scoreboard, sometimes marked
// `all-star-game` and sometimes `regular-season`, so its two sides' names
// decide too. It is no league game (2026-12-29): it counted in averages and
// made two clubs up.
const ALL_STAR = /\ball[- ]?stars?\b/i;
const isAllStar = (e, sides) => /all-star/i.test(e.season?.slug || '') || sides.some((s) => ALL_STAR.test(s?.team?.displayName || ''));

// Scoreboard JSON (one competition, one calendar year) → games in `seasons`,
// and the ids of the All-Star games left out.
export function normalizeSoccerGames(json, league, registry, seasons) {
  const games = [], rejected = [], leftOut = [];
  for (const e of Array.isArray(json?.events) ? json.events : []) {
    const comp = e.competitions?.[0];
    const home = comp?.competitors?.find((c) => c.homeAway === 'home'), away = comp?.competitors?.find((c) => c.homeAway === 'away');
    if (!home || !away) continue;
    if (isAllStar(e, [home, away])) { leftOut.push(String(e.id || '')); continue; }
    const startMs = Date.parse(e.date);
    if (!Number.isFinite(startMs)) continue;
    // The match date in US Eastern time, like the other leagues' game days.
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(startMs));
    const season = seasonFor('soccer', local);
    if (seasons && !seasons.includes(season)) continue;
    const status = statusOf(e.status?.type);
    const final = status === 'final';
    const name = String(e.status?.type?.name || '');
    const g = {
      sport: 'soccer', game_id: String(e.id || ''), season, week: null, league,
      // League matches are REG; Champions League matches are CUP.
      season_type: league === 'uefa.champions' ? 'CUP' : 'REG',
      start_utc: new Date(startMs).toISOString(), time_tbd: false, local_date: local,
      home_team: teamCodeFor(registry, home.team?.id || home.id, home.team?.abbreviation, home.team?.displayName, league),
      away_team: teamCodeFor(registry, away.team?.id || away.id, away.team?.abbreviation, away.team?.displayName, league),
      status,
      home_score: final ? Number.parseInt(home.score, 10) : null,
      away_score: final ? Number.parseInt(away.score, 10) : null,
      neutral: comp.neutralSite === true,
      venue: comp.venue?.fullName ? String(comp.venue.fullName).slice(0, 80) : null,
      // The venue's city and country (2026-12-11), so the weather tracker
      // (lib/sports/weather-track.mjs) can place the ground; an indoor flag
      // when ESPN sends one.
      ...(comp.venue?.address?.city ? { venue_city: String(comp.venue.address.city).slice(0, 60) } : {}),
      ...(comp.venue?.address?.country ? { venue_country: String(comp.venue.address.country).slice(0, 60) } : {}),
      ...(typeof comp.venue?.indoor === 'boolean' ? { venue_indoor: comp.venue.indoor } : {}),
      // Extra time or a shoot-out: the stored score is after extra time,
      // so 90-minute bets on it are not settled from it (lib/sports/bets.mjs).
      ...(final && /AET|PEN/.test(name) ? { extra_time: true, ...(/PEN/.test(name) ? { penalties: true } : {}) } : {}),
      provider_ids: { espn: String(e.id || '') },
    };
    const v = validateGame(g);
    if (v.ok) games.push(g);
    else rejected.push({ id: e.id, errors: v.errors });
  }
  return { games, rejected, leftOut };
}

const minuteOf = (display) => {
  // ESPN writes stoppage time as 90'+3'; "90+3'" is read the same way.
  const m = /^(\d{1,3})(?:'|\+)/.exec(String(display || '').trim());
  return m ? Number(m[1]) : null;
};
export function positionOf(name) {
  const n = String(name || '').toLowerCase();
  if (!n || n === 'substitute') return null;
  if (n.includes('goalkeeper')) return 'G';
  if (n.includes('defender') || n.includes('back') || n.includes('sweeper')) return 'D';
  if (n.includes('midfield')) return 'M';
  if (n.includes('forward') || n.includes('striker') || n.includes('wing')) return 'F';
  return null;
}
const statOf = (p, name) => {
  const s = (p.stats || []).find((x) => x.name === name);
  const v = Number(s?.value);
  return s && Number.isFinite(v) ? Math.round(v) : null;
};

// Minutes for one roster entry: in at 0 (starter) or at his substitution
// minute, out at his next substitution or red card, else the full match.
export function minutesOf(p, length) {
  const plays = Array.isArray(p.plays) ? p.plays : [];
  const subs = plays.filter((x) => x.substitution).map((x) => minuteOf(x.clock?.displayValue)).filter((x) => x != null).sort((a, b) => a - b);
  const reds = plays.filter((x) => x.redCard).map((x) => minuteOf(x.clock?.displayValue)).filter((x) => x != null).sort((a, b) => a - b);
  let start = 0, subsLeft = subs;
  if (!p.starter) { if (!p.subbedIn || !subs.length) return 0; start = subs[0]; subsLeft = subs.slice(1); }
  let end = length;
  if (p.subbedOut && subsLeft.length) end = Math.min(end, subsLeft[0]);
  if (reds.length) end = Math.min(end, reds[0]);
  return Math.max(1, Math.min(length, end) - start);
}

// Match summary JSON → rows for one finished game.
export function normalizeSoccerSummary(json, game) {
  const rows = [], people = [];
  const length = game.extra_time ? 120 : 90;
  const rosters = Array.isArray(json?.rosters) ? json.rosters : [];
  if (rosters.length !== 2) return { rows, people };
  for (const ro of rosters) {
    const home = ro.homeAway === 'home';
    const team = home ? game.home_team : game.away_team, opponent = home ? game.away_team : game.home_team;
    for (const p of Array.isArray(ro.roster) ? ro.roster : []) {
      const id = String(p.athlete?.id || '');
      if (!/^\d+$/.test(id)) continue;
      const appeared = statOf(p, 'appearances') === 1 || p.starter === true || p.subbedIn === true;
      const minutes = appeared ? minutesOf(p, length) : 0;
      const played = appeared && minutes > 0;
      const pos = positionOf(p.position?.name);
      // ESPN lists a substitute as "Substitute"; the player he replaced
      // gives his likely position until he starts a match (fillPositions).
      const subFor = !pos && played ? subPosition(p, ro.roster) : null;
      const v = (k) => (played ? statOf(p, k) ?? 0 : null);
      const row = {
        sport: 'soccer', player_id: id, game_id: game.game_id, season: game.season, week: null, season_type: game.season_type, league: game.league,
        date: game.local_date, team, opponent, home, played, starter: p.starter === true, minutes: played ? minutes : 0, position: pos,
        stats: {
          shots: v('totalShots'), shots_on_target: v('shotsOnTarget'), goals: v('totalGoals'), assists: v('goalAssists'),
          fouls: v('foulsCommitted'), fouls_drawn: v('foulsSuffered'), yellow_cards: v('yellowCards'), red_cards: v('redCards'), offsides: v('offsides'),
          saves: played && (pos || subFor) === 'G' ? statOf(p, 'saves') ?? 0 : null,
          goals_conceded: played && (pos || subFor) === 'G' ? statOf(p, 'goalsConceded') ?? 0 : null,
        },
      };
      if (subFor) row.sub_for = subFor;
      if (!played) row.dnp_reason = 'unused substitute';
      rows.push(row);
      const name = String(p.athlete?.displayName || p.athlete?.fullName || '').trim();
      if (name) people.push({ id, name: name.slice(0, 80), position: pos, team, date: game.local_date, season: game.season, league: game.league });
    }
  }
  return { rows, people };
}

function subPosition(p, roster) {
  const out = String(p.subbedInFor?.athlete?.id || '');
  if (!out) return null;
  const was = (roster || []).find((x) => String(x.athlete?.id || '') === out);
  return was ? positionOf(was.position?.name) : null;
}

// A substitute's row takes the position he last started in this season,
// else the position of the player he replaced (`sub_for`). Re-run over the
// whole season each time, so a later start corrects earlier guesses.
export function fillPositions(rows) {
  const known = new Map();
  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) if (r.starter === true && r.position) known.set(r.player_id, r.position);
  for (const r of rows) if (r.starter !== true) r.position = known.get(r.player_id) || r.sub_for || r.position || null;
  return rows;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// Goals per team in the rows against the final score (own goals are not in
// any player's goals, so only a team scoring more than its final is off).
export function goalsCheck(games, rows) {
  const sums = new Map(), seen = new Set();
  for (const r of rows) { seen.add(r.game_id); if (r.played && typeof r.stats?.goals === 'number') sums.set(r.game_id + '|' + r.team, (sums.get(r.game_id + '|' + r.team) || 0) + r.stats.goals); }
  const finals = games.filter((g) => g.status === 'final' && seen.has(g.game_id));
  const off = [];
  for (const g of finals) {
    const home = sums.get(g.game_id + '|' + g.home_team) || 0, away = sums.get(g.game_id + '|' + g.away_team) || 0;
    if (home > g.home_score || away > g.away_score) off.push({ game_id: g.game_id, date: g.local_date, box: [away, home], final: [g.away_score, g.home_score] });
  }
  return { games_checked: finals.length, mismatched: off.length, examples: off.slice(-5) };
}

export const SOCCER_SOURCE = Object.freeze({
  sport: 'soccer', source: 'ESPN', version: SOCCER_ADAPTER_VERSION,
  modelHistory: 0,
  // The current season's matches are read first, and match summaries are
  // not held in memory once parsed.
  newestFirst: true,
  rowBudget: MAX_SUMMARIES_PER_RUN,
  cacheUrl: (url) => !url.includes('/summary?'),
  // One older season of games (scoreboards only, seven requests) for the
  // team game model.
  teamHistory: 1,
  async games(fetchText, seasons, notes, ctx = {}) {
    const registry = ctx.teams || (ctx.teams = {});
    // Clubs made up from an All-Star game on an earlier run go too, and the
    // ingest reads a finished season again when it still holds such a game.
    for (const [id, t] of Object.entries(registry)) if (ALL_STAR.test(t?.name || '')) delete registry[id];
    const leftOut = ctx.leftOut || (ctx.leftOut = new Set());
    const years = [...new Set(seasons.flatMap((s) => [s, s + 1]))].sort();
    const bySeason = new Map(seasons.map((s) => [s, []]));
    for (const { id: league } of SOCCER_LEAGUES) {
      for (const year of years) {
        const raw = await fetchText(ESPN_SOCCER_URLS.scoreboard(league, year));
        if (raw == null) continue;
        const { games, rejected, leftOut: skipped } = normalizeSoccerGames(JSON.parse(raw), league, registry, seasons);
        for (const id of skipped) leftOut.add(id);
        if (rejected.length) notes.push(`${league} ${year}: ${rejected.length} matches failed validation and were skipped`);
        for (const g of games) bySeason.get(g.season)?.push(g);
      }
    }
    for (const [s, list] of bySeason) {
      const seen = new Set();
      const unique = list.filter((g) => (seen.has(g.game_id) ? false : seen.add(g.game_id)));
      unique.sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.game_id.localeCompare(b.game_id));
      bySeason.set(s, unique);
    }
    return bySeason;
  },
  // `stored`: this season's stored rows (same adapter version). Rows of
  // matches already read are kept; new finals are read up to the cap.
  async rows(fetchText, season, seasonGames, { stored = [], budget = null } = {}) {
    const finals = seasonGames.filter((g) => g.status === 'final' && LEAGUE_SET.has(g.league));
    const finalIds = new Set(finals.map((g) => g.game_id));
    const keep = stored.filter((r) => finalIds.has(r.game_id));
    const have = new Set(keep.map((r) => r.game_id));
    const todo = finals.filter((g) => !have.has(g.game_id)).sort((a, b) => b.start_utc.localeCompare(a.start_utc)); // newest first
    // One budget across the run's seasons (`rowBudget`, held by the ingest).
    const batch = todo.slice(0, Math.max(0, budget ? budget.left : MAX_SUMMARIES_PER_RUN));
    if (budget) budget.left -= batch.length;
    const fresh = [], people = [], rejected = [];
    let failed = 0, empty = 0;
    await pool(batch, CONCURRENCY, async (g) => {
      let json = null;
      try { const raw = await fetchText(ESPN_SOCCER_URLS.summary(g.league, g.game_id)); json = raw ? JSON.parse(raw) : null; } catch { json = null; }
      if (!json) { failed++; return; }
      const out = normalizeSoccerSummary(json, g);
      if (!out.rows.length) { empty++; return; }
      fresh.push(...out.rows); people.push(...out.people);
    });
    const rows = fillPositions([...keep, ...fresh]).filter((r) => {
      const v = validatePlayerGame(r);
      if (!v.ok) rejected.push({ id: r.player_id + '@' + r.game_id, errors: v.errors });
      return v.ok;
    });
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id) || a.player_id.localeCompare(b.player_id));
    const unread = todo.length - batch.length + failed + empty;
    const goals = goalsCheck(finals, rows);
    const notes = unread > 0 ? [`${season}: ${unread} finished matches not read yet (read over the next runs)`] : [];
    return { rows, people: peopleRecords(people), rejected, notes, partial: unread > 0,
      integrity: { matches_read: batch.length - failed - empty, matches_left: unread, summaries_failed: failed, goals_checked: goals.games_checked, goals_over_final: goals.mismatched } };
  },
  async players(fetchText, rowsBySeason, current, { people, stored }) {
    const ids = new Set([...rowsBySeason.values()].flat().map((r) => r.player_id));
    const lastRow = new Map();
    for (const r of [...rowsBySeason.values()].flat()) { const p = lastRow.get(r.player_id); if (!p || p.date <= r.date) lastRow.set(r.player_id, r); }
    const players = [];
    for (const id of ids) {
      const base = people.get(id) || stored.get(id);
      if (!base) continue;
      const last = lastRow.get(id);
      players.push({ ...base, ...(last ? { team: last.team, league: last.league, position: last.position || base.position, last_season: last.season } : {}) });
    }
    players.sort((a, b) => a.name.localeCompare(b.name) || a.player_id.localeCompare(b.player_id));
    return { players };
  },
});

function peopleRecords(list) {
  const newest = new Map();
  for (const p of list) { const prior = newest.get(p.id); if (!prior || prior.date <= p.date) newest.set(p.id, p); }
  return [...newest.values()].map((p) => ({ sport: 'soccer', player_id: p.id, name: p.name, position: p.position, team: p.team, league: p.league, status: null, last_season: p.season, provider_ids: { espn: p.id } }))
    .filter((p) => validatePlayer(p).ok);
}

// A sportsbook's club name ("Brighton and Hove Albion", "Wolves") → our team
// code, through the stored club registry (`teams` in the players record).
// Exact folded name first, then the name without generic club words; a name
// that fits two clubs (or none) matches nothing. `league` narrows the search
// when given.
const CLUB_WORDS = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ssc', 'ud', 'cd', 'rc', 'sd', 'fk', 'sk', 'bv', 'club', 'de', 'del', 'the', 'and', 'hove', 'albion', 'wanderers', 'hotspur', 'calcio', 'football', '1', '1899', '1909', '04', '05', '09']);
const foldClub = (s) => String(s ?? '').replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const coreClub = (s) => foldClub(s).split(' ').filter((w) => w && !CLUB_WORDS.has(w)).join(' ');
// Short names books use that no word rule reaches.
const CLUB_ALIASES = { 'man united': 'manchester united', 'man utd': 'manchester united', 'man city': 'manchester city', 'spurs': 'tottenham hotspur',
  'wolves': 'wolverhampton wanderers', 'nottm forest': 'nottingham forest', 'inter': 'internazionale', 'inter milan': 'internazionale',
  'psg': 'paris saint germain', 'paris sg': 'paris saint germain', 'bayern': 'bayern munich', 'atletico': 'atletico madrid', 'leverkusen': 'bayer leverkusen',
  // Home-language names the venues use for Champions League clubs (2026-12-11).
  'bayern munchen': 'bayern munich', 'slavia praha': 'slavia prague', 'sparta praha': 'sparta prague', 'bodoe glimt': 'bodo glimt',
  'union saint gilloise': 'union st gilloise',
  // Kalshi's short names (2026-12-31).
  'bilbao': 'athletic club', 'koln': 'fc cologne', 'm gladbach': 'borussia monchengladbach' };
export function soccerTeamByName(registry, name, league = null) {
  const clubs = Object.values(registry || {}).filter((t) => t && t.code && (!league || !t.league || t.league === league));
  // The alias is looked up on the whole name, then on the name without club
  // words ("FC Bayern München" -> "bayern munchen").
  const folded = foldClub(name), alias = CLUB_ALIASES[folded] || CLUB_ALIASES[coreClub(name)];
  const want = alias || folded, core = coreClub(want);
  if (!want) return null;
  const pick = (list) => (list.length === 1 ? list[0].code : null);
  const exact = clubs.filter((t) => foldClub(t.name) === want || t.code === want);
  if (exact.length) return pick(exact);
  if (!core) return null;
  const same = clubs.filter((t) => coreClub(t.name) === core);
  if (same.length) return pick(same);
  // One name inside the other ("Wolves" / "Wolverhampton" do not; "Inter" /
  // "Internazionale" do), whole words only.
  const within = clubs.filter((t) => { const c = coreClub(t.name); return c && (` ${c} `.includes(` ${core} `) || ` ${core} `.includes(` ${c} `)); });
  return pick(within);
}
