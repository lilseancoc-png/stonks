// MLB and soccer fixtures (2026-12-01), shaped like the MLB Stats API and
// ESPN soccer responses: two MLB seasons (a two-way player, a quality start,
// a World Series game, spring training and a postponement) and soccer
// matches in the Premier League and the Champions League (substitutes, a
// red card, a substitute keeper, a match decided after extra time). Used by
// sports-mlb-soccer-smoke.mjs and sports-browser.mjs. Every name but the real
// stars' is made up; the numbers are not real results.
import { MLB_URLS } from '../../lib/sports/mlb-statsapi.mjs';
import { ESPN_SOCCER_URLS } from '../../lib/sports/espn-soccer.mjs';

const final = { abstractGameState: 'Final', codedGameState: 'F', detailedState: 'Final' };
const mlbGame = (pk, type, date, home, away, hs, as, status = final) => ({ gamePk: pk, gameType: type, gameDate: date + 'T23:05:00Z', officialDate: date, status,
  teams: { home: { team: { id: home }, score: hs }, away: { team: { id: away }, score: as } }, venue: { name: 'Park ' + pk } });
export const SCHED = {
  2025: { dates: [{ games: [mlbGame(700001, 'R', '2025-09-20', 147, 111, 3, 2)] }] },
  2026: { dates: [
    { games: [mlbGame(777000, 'S', '2026-03-01', 119, 141, 9, 9)] }, // spring training: left out
    { games: [mlbGame(777001, 'R', '2026-09-01', 141, 119, 4, 5)] },
    { games: [mlbGame(777002, 'W', '2026-10-30', 119, 141, 2, 1), mlbGame(777003, 'R', '2026-09-02', 141, 119, null, null, { abstractGameState: 'Preview', codedGameState: 'D', detailedState: 'Postponed' })] },
  ] },
};
const split = (pk, team, opp, home, stat) => ({ game: { gamePk: pk }, team: { id: team }, opponent: { id: opp }, isHome: home, stat });
export const PEOPLE = {
  2025: { people: [
    { id: 592450, fullName: 'Aaron Judge', primaryPosition: { abbreviation: 'RF' }, batSide: { code: 'R' }, pitchHand: { code: 'R' }, stats: [{ group: { displayName: 'hitting' }, splits: [split(700001, 147, 111, true, { plateAppearances: 4, atBats: 4, hits: 2, homeRuns: 1, runs: 3, rbi: 2, totalBases: 5, strikeOuts: 1 })] }] },
    { id: 646240, fullName: 'Rafael Devers', primaryPosition: { abbreviation: '3B' }, stats: [{ group: { displayName: 'hitting' }, splits: [split(700001, 111, 147, false, { plateAppearances: 4, atBats: 3, hits: 1, runs: 2, baseOnBalls: 1, totalBases: 1 })] }] },
  ] },
  2026: { people: [
    { id: 660271, fullName: 'Shohei Ohtani', primaryPosition: { abbreviation: 'TWP' }, batSide: { code: 'L' }, pitchHand: { code: 'R' }, stats: [
      { group: { displayName: 'hitting' }, splits: [
        split(777001, 119, 141, false, { plateAppearances: 5, atBats: 4, hits: 2, doubles: 1, homeRuns: 1, runs: 5, rbi: 3, baseOnBalls: 1, strikeOuts: 1, totalBases: 7 }),
        split(777002, 119, 141, true, { plateAppearances: 4, atBats: 4, hits: 1, runs: 2, rbi: 1, totalBases: 1 }),
        split(777777, 119, 141, true, { plateAppearances: 4, runs: 1 }), // a game the schedule does not have: skipped
      ] },
      { group: { displayName: 'pitching' }, splits: [split(777001, 119, 141, false, { battersFaced: 24, outs: 18, earnedRuns: 2, hits: 5, baseOnBalls: 1, strikeOuts: 8, homeRuns: 1, numberOfPitches: 95, gamesStarted: 1, wins: 1 })] },
    ] },
    { id: 554430, fullName: 'Toronto Starter', primaryPosition: { abbreviation: 'P' }, batSide: { code: 'S' }, pitchHand: { code: 'L' }, stats: [{ group: { displayName: 'pitching' }, splits: [
      split(777001, 141, 119, true, { battersFaced: 22, outs: 15, earnedRuns: 5, hits: 7, strikeOuts: 4, numberOfPitches: 88, gamesStarted: 1, wins: 0 }),
      split(777002, 141, 119, false, { battersFaced: 4, outs: 3, earnedRuns: 0, strikeOuts: 2, numberOfPitches: 14, gamesStarted: 0 }),
    ] }] },
    { id: 665489, fullName: 'Vladimir Guerrero Jr.', primaryPosition: { abbreviation: '1B' }, stats: [{ group: { displayName: 'hitting' }, splits: [
      split(777001, 141, 119, true, { plateAppearances: 4, atBats: 4, hits: 3, runs: 4, rbi: 4, homeRuns: 2, totalBases: 9 }),
      split(777002, 141, 119, false, { plateAppearances: 4, atBats: 3, hits: 1, runs: 1, totalBases: 1, hitByPitch: 1 }),
    ] }] },
  ] },
};
export const mlbFiles = new Map();
for (const s of [2025, 2026]) {
  mlbFiles.set(MLB_URLS.schedule(s), JSON.stringify(SCHED[s]));
  mlbFiles.set(MLB_URLS.players(s), JSON.stringify({ people: PEOPLE[s].people.map((p) => ({ id: p.id, fullName: p.fullName })) }));
  mlbFiles.set(MLB_URLS.logs(s, PEOPLE[s].people.map((p) => p.id)), JSON.stringify(PEOPLE[s]));
}

const comp = (id, abbr, name, side, score) => ({ homeAway: side, score: String(score), team: { id, abbreviation: abbr, displayName: name } });
const match = (id, date, home, away, hs, as, name = 'STATUS_FULL_TIME', state = 'post') => ({ id, date, status: { type: { name, state, completed: state === 'post' } },
  competitions: [{ competitors: [comp(...home, 'home', hs), comp(...away, 'away', as)], venue: { fullName: 'Ground ' + id } }] });
const ARS = ['359', 'ARS', 'Arsenal'], CHE = ['363', 'CHE', 'Chelsea'], RMA = ['86', 'RMA', 'Real Madrid'], BAY = ['132', 'BAY', 'Bayern Munich'];
export const BOARDS = new Map([
  [ESPN_SOCCER_URLS.scoreboard('eng.1', 2026), { events: [
    match('700100', '2026-03-01T15:00Z', ARS, CHE, 1, 0),
    match('700200', '2026-10-20T19:00Z', ARS, CHE, 2, 1),
    match('700300', '2026-11-03T20:00Z', CHE, ARS, 0, 0, 'STATUS_SCHEDULED', 'pre'),
  ] }],
  [ESPN_SOCCER_URLS.scoreboard('uefa.champions', 2026), { events: [match('700400', '2026-10-22T19:00Z', RMA, BAY, 2, 2, 'STATUS_FINAL_AET')] }],
  [ESPN_SOCCER_URLS.scoreboard('eng.1', 2024), { events: [match('690000', '2024-09-01T15:00Z', CHE, ARS, 1, 1)] }],
]);
const stat = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
export const sub = (min) => ({ substitution: true, clock: { displayValue: min + "'" } });
const pl = (id, name, pos, extra = {}) => ({ athlete: { id, displayName: name }, position: { name: pos }, ...extra });
export const SUMMARIES = new Map([
  ['700200', { rosters: [
    { homeAway: 'home', roster: [
      pl('1001', 'Home Keeper', 'Goalkeeper', { starter: true, stats: stat({ appearances: 1, saves: 3, goalsConceded: 1 }) }),
      pl('1002', 'Home Striker', 'Forward', { starter: true, subbedOut: true, plays: [sub(70)], stats: stat({ appearances: 1, totalShots: 4, shotsOnTarget: 2, totalGoals: 2 }) }),
      pl('1003', 'Home Sub', 'Substitute', { subbedIn: true, subbedInFor: { athlete: { id: '1002' } }, plays: [sub(70)], stats: stat({ appearances: 1, totalShots: 1, goalAssists: 1 }) }),
      pl('1004', 'Home Bench', 'Substitute', { stats: stat({ appearances: 0 }) }),
      pl('1005', 'Home Back', 'Center Left Defender', { starter: true, plays: [{ redCard: true, clock: { displayValue: "50'" } }], stats: stat({ appearances: 1, foulsCommitted: 3, redCards: 1 }) }),
    ] },
    { homeAway: 'away', roster: [
      pl('2001', 'Away Keeper', 'Goalkeeper', { starter: true, subbedOut: true, plays: [sub(60)], stats: stat({ appearances: 1, saves: 1, goalsConceded: 1 }) }),
      pl('2002', 'Away Keeper Two', 'Substitute', { subbedIn: true, subbedInFor: { athlete: { id: '2001' } }, plays: [sub(60)], stats: stat({ appearances: 1, saves: 2, goalsConceded: 1 }) }),
      pl('2003', 'Away Winger', 'Right Winger', { starter: true, stats: stat({ appearances: 1, totalShots: 2, totalGoals: 1, foulsSuffered: 2 }) }),
    ] },
  ] }],
  ['700100', { rosters: [
    { homeAway: 'home', roster: [pl('1003', 'Home Sub', 'Attacking Midfielder', { starter: true, stats: stat({ appearances: 1, totalGoals: 1 }) })] },
    { homeAway: 'away', roster: [pl('2003', 'Away Winger', 'Right Winger', { starter: true, stats: stat({ appearances: 1 }) })] },
  ] }],
  ['700400', { rosters: [
    { homeAway: 'home', roster: [pl('3001', 'Madrid Forward', 'Forward', { starter: true, stats: stat({ appearances: 1, totalGoals: 2, totalShots: 5 }) })] },
    { homeAway: 'away', roster: [pl('4001', 'Bayern Forward', 'Striker', { starter: true, stats: stat({ appearances: 1, totalGoals: 2 }) })] },
  ] }],
]);
export const socFiles = new Map([...[...BOARDS].map(([u, j]) => [u, JSON.stringify(j)]),
  ...[['eng.1', '700200'], ['eng.1', '700100'], ['uefa.champions', '700400']].map(([l, id]) => [ESPN_SOCCER_URLS.summary(l, id), JSON.stringify(SUMMARIES.get(id))])]);
