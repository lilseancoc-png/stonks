// Where Sports records live. Everything sits under `_stonks/sports/v1/` in the
// private R2 store: outside the published data generations, so the public
// /data reader cannot serve it, sync-data never pushes or deletes it, and the
// MCP's key filter refuses it. Only lib/sports/ reads or writes these keys.
import { SPORTS } from './schema.mjs';
import { cachedParse, freshCached, forgetCached } from './read-cache.mjs';

export const SPORTS_PREFIX = '_stonks/sports/v1/';
const MAX_READ_BYTES = 24 * 1024 * 1024;

const KINDS = Object.freeze({
  status: ({ sport }) => `status/${sport}.json`,           // last ingestion run per sport (written by the data jobs)
  players: ({ sport }) => `${sport}/players.json`,          // canonical players + provider id crosswalk
  games: ({ sport, season }) => `${sport}/games/${season}.json`,
  'player-games': ({ sport, season }) => `${sport}/player-games/${season}.json`,
  model: ({ sport }) => `${sport}/model.json`,               // stat forecasts' fitted numbers + their holdout check
  'team-model': ({ sport }) => `${sport}/team-model.json`,   // team vs team game model (lib/sports/team-model.mjs) + its holdout check
  'prop-record': ({ sport, season }) => `${sport}/prop-record/${season}.json`, // frozen issued props; never owned by stock workflows
  'win-by-record': ({ sport, season }) => `${sport}/win-by-record/${season}.json`, // team model forecasts frozen before each game, graded after (lib/sports/win-by.mjs)
  'kalshi-games': ({ sport }) => `${sport}/kalshi-games.json`, // newest read of Kalshi's open game-winner and win-by markets (lib/sports/win-by.mjs)
  'venue-futures': ({ sport }) => `${sport}/venue-futures.json`, // newest read of Kalshi / Polymarket US futures (champion, awards, win totals) with 60 days of daily chances (lib/sports/venue-futures.mjs, 2026-12-10)
  weather: ({ sport }) => `${sport}/weather.json`, // game-window weather for outdoor games from several forecasts (Open-Meteo models, the National Weather Service) and the Kalshi / Polymarket city weather markets, its history, the observed weather and the graded record (lib/sports/weather-track.mjs, 2026-12-11)
  sleeper: ({ sport }) => `${sport}/sleeper.json`, // Sleeper's injury / practice / depth listing, fantasy adds and drops, dated changes and news-before-books flags (lib/sports/sleeper.mjs, 2026-12-10)
  'venue-signals': ({ sport }) => `${sport}/venue-signals.json`, // dated volume / price points of each venue's game lines, money-moved flags and their graded record (lib/sports/venue-signals.mjs, 2026-12-10)
  'venue-props': ({ sport }) => `${sport}/venue-props.json`, // newest read of Kalshi / Polymarket International player-prop ladders (lib/sports/venue-props.mjs, 2026-12-10)
  'venue-games': ({ sport }) => `${sport}/venue-games.json`, // newest read of Kalshi / Polymarket US / Polymarket International game lines, after fees (lib/sports/venue-games.mjs, 2026-12-10)
  lines: ({ sport, date }) => `${sport}/lines/${date}.json`, // every pregame PrizePicks main line the props scan matched, by game date (ET)
  'line-history': ({ sport, date }) => `${sport}/line-history/${date}.json.gz`, // every step of every line the scans saw, gzipped (lib/sports/line-history.mjs, 2026-12-03)
  'closing-prices': ({ sport, date }) => `${sport}/closing-prices/${date}.json.gz`, // each book's exact last price before every game of the day, gzipped (lib/sports/closing-prices.mjs, 2026-12-28)
  injuries: ({ sport }) => `${sport}/injuries.json`,        // the official league injury report, newest week (NFL; written by the data job)
  officials: ({ sport }) => `${sport}/officials.json`,      // NBA referees per game + the referee test (lib/sports/nba-officials.mjs)
  statcast: () => 'mlb/statcast.json',                       // Baseball Savant expected stats per finished season (lib/sports/mlb-statcast.mjs, 2026-12-03)
  'market-check': () => 'soccer/market-check.json',          // soccer team model vs closing no-vig odds (lib/sports/soccer-market-check.mjs, 2026-12-03)
  'stale-lines': ({ sport }) => `${sport}/stale-lines.json`, // graded stale-line flags + the stale-line rule (lib/sports/stale-line.mjs, 2026-12-03)
  'book-accuracy': ({ sport }) => `${sport}/book-accuracy.json`, // each book's frozen pre-game landing spot + our model, graded against results (lib/sports/book-accuracy.mjs, 2026-12-09)
  'book-study': ({ sport }) => `${sport}/book-study.json`,       // weekly pricing study: hold, consensus share, outliers by book (lib/sports/book-accuracy.mjs, 2026-12-09)
  'props-board': ({ sport }) => `${sport}/props-board.json`,     // the props scan's whole board (picks, passes, sources) saved after it records the picks; the page serves it until the Owner presses Refresh (lib/sports/saved-board.mjs, 2026-12-22)
  'mcp-slate': ({ sport }) => `${sport}/mcp-slate.json`,       // the props scan's saved copy of the heavy Owner MCP answers (board, safe overs, game day, best bets); the tools serve it while it fits the call (lib/sports/mcp-slate.mjs, 2026-12-22)
  'all-picks': ({ sport }) => `${sport}/all-picks.json`,       // every recommended player line and moneyline with the place to bet each one, saved by the props scan for the All picks page (lib/sports/all-picks.mjs, 2026-12-31)
  'all-picks-record': ({ sport }) => `${sport}/all-picks-record.json`, // the All picks page's best picks, each graded from its first listing; written by the props scan only (lib/sports/all-picks-record.mjs, 2027-01-01)
  'best-bets': ({ sport }) => `${sport}/best-bets.json`,         // the day's best-bets summary frozen by the props scan: first copy after 10 AM ET + last copy before each game (lib/sports/best-bets.mjs, 2026-12-10)
  'best-bets-record': ({ sport }) => `${sport}/best-bets-record.json`, // those frozen picks graded by the data job, by list, tier and evidence (lib/sports/best-bets.mjs, 2026-12-10)
  'best-bets-board': ({ sport }) => `${sport}/best-bets-board.json`, // every ranked PrizePicks line and moneyline side with its grade and rank, last copy before each game, a few days (lib/sports/best-bets.mjs grade board, 2026-12-13)
  distributions: ({ sport }) => `${sport}/distributions.json`,   // each player stat's model and market curves frozen by the props scan before its game (lib/sports/distribution-record.mjs, 2026-12-11)
  'distribution-record': ({ sport }) => `${sport}/distribution-record.json`, // those curves graded by the data job: Brier / log loss at every posted line, whole-curve score, range coverage (lib/sports/distribution-record.mjs)
  'ai-notes': ({ sport }) => `${sport}/ai-notes.json`,           // Claude Haiku reason paragraphs for best bets, issued picks, game-day cards, the book study and Sleeper flags, keyed by item + a hash of its facts (lib/sports/ai-notes.mjs, 2026-12-10)
  'ai-notes-usage': () => 'markets/ai-notes-usage.json',          // the Sports AI ledger: dollars, calls, kept / rejected per ET day, read against its own daily cap (lib/sports/ai-notes.mjs)
  'nba-tracking': () => 'nba/player-tracking.json',
  'nba-research-index': ({ season }) => `nba/research/${season}/index.json`,
  'nba-research-game': ({ season, gameId }) => `nba/research/${season}/games/${gameId}.json`,
  'nba-research-input': ({ digest }) => `nba/research/inputs/${digest}.json`,
  'nba-pair-payouts': ({ owner }) => `nba/payouts/${owner}.json`, // private, account-specific exact-pair quotes
  observations: () => 'markets/observations.json',          // captured lines, append-only
  journal: () => 'journal/entries.json',                    // paper entries, append-only revisions
  'journal-archive': () => 'journal/archive.json',          // older journal events moved out when entries.json fills (2026-12-04); readers put them first
  'observations-archive': () => 'markets/observations-archive.json', // older captured lines moved out when observations.json fills (2026-12-04)
  'feed-health': () => 'markets/feed-health.json',          // each props scan's feed states and PropLine's request count, per sport (lib/sports/feed-health.mjs, 2026-12-13)
  'payout-log': () => 'markets/payout-log.json',            // platform payout tables + entry shapes, no players (lib/sports/payout-log.mjs, 2026-12-02)
});

export function sportsKey(kind, { sport, season, gameId, digest, date, owner } = {}) {
  const build = KINDS[kind];
  if (!build) throw new Error('unknown sports record kind ' + kind);
  if (['status', 'players', 'games', 'player-games', 'model', 'team-model', 'prop-record', 'win-by-record', 'kalshi-games', 'venue-games', 'venue-props', 'venue-futures', 'venue-signals', 'sleeper', 'weather', 'lines', 'line-history', 'closing-prices', 'injuries', 'officials', 'stale-lines', 'book-accuracy', 'book-study', 'best-bets', 'best-bets-record', 'props-board', 'mcp-slate', 'all-picks', 'all-picks-record', 'best-bets-board', 'distributions', 'distribution-record', 'ai-notes'].includes(kind) && !SPORTS.includes(sport)) throw new Error('sport must be ' + SPORTS.join(', '));
  if ((kind === 'lines' || kind === 'line-history' || kind === 'closing-prices') && !(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date + 'T00:00:00Z')))) throw new Error('date must be YYYY-MM-DD');
  if (['games', 'player-games', 'prop-record', 'win-by-record'].includes(kind) && !(Number.isInteger(season) && season >= 1946 && season <= 2100)) throw new Error('season must be a year');
  if (kind === 'nba-tracking' && sport !== 'nba') throw new Error('NBA tracking requires sport nba');
  if (kind.startsWith('nba-research')) {
    if (sport !== 'nba') throw new Error('NBA research requires sport nba');
    if (kind !== 'nba-research-input' && !(Number.isInteger(season) && season >= 1946 && season <= 2100)) throw new Error('season must be a year');
    if (kind === 'nba-research-game' && (typeof gameId !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,95}$/.test(gameId))) throw new Error('invalid research game id');
    if (kind === 'nba-research-input' && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) throw new Error('invalid research input digest');
  }
  if (kind === 'nba-pair-payouts' && (sport !== 'nba' || typeof owner !== 'string' || !/^[a-f0-9]{12}$/.test(owner))) throw new Error('Invalid NBA payout owner');
  return SPORTS_PREFIX + build({ sport, season, gameId, digest, date, owner });
}

export function isSportsKey(key) {
  return typeof key === 'string' && key.startsWith(SPORTS_PREFIX) && !key.includes('..');
}

// Read one JSON record; null when it does not exist yet.
export async function readSportsJson(store, key) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const bytes = await store.rawGet(key);
  if (bytes == null) return null;
  if (bytes.length > MAX_READ_BYTES) throw Object.assign(new Error('sports record exceeds its size ceiling'), { code: 'RESOURCE_LIMIT' });
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

// The same read for read-only callers (recordLoader): a warm instance reuses
// the parsed record while its stored bytes are unchanged
// (lib/sports/read-cache.mjs). The value is shared and deep-frozen; never
// edit it in place. Read-modify-write code keeps using readSportsJson.
// Within an hour of the last fetch it is served without a store read.
export async function readSportsJsonShared(store, key) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const fresh = freshCached(store, key);
  if (fresh !== undefined) return fresh; // fetched within the hour
  const bytes = await store.rawGet(key);
  if (bytes == null) return null;
  if (bytes.length > MAX_READ_BYTES) throw Object.assign(new Error('sports record exceeds its size ceiling'), { code: 'RESOURCE_LIMIT' });
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return cachedParse(store, key, buf, (b) => JSON.parse(b.toString('utf8')));
}

export async function writeSportsJson(store, key, value) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > MAX_READ_BYTES) throw Object.assign(new Error('sports record exceeds its size ceiling'), { code: 'RESOURCE_LIMIT' });
  await store.rawPut(key, body);
  forgetCached(store, key);
}
