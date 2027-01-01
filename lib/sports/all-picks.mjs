// All picks (2026-12-31, Owner ask: "add a page/new section that just puts all
// our recommended player/moneylines. All in one place", "simple and easy to
// look at, also tells us which sportsbook to use. Something quick and fast").
//
// One small record per sport, `<sport>/all-picks.json`, written by the hourly
// props scan from what it has just stored: no new PropLine request, no AI call,
// and nothing here changes a pick, a rank or a record. The page and the MCP
// read the four records in one request and build nothing, so opening the page
// costs four small store reads.
//
//   players     the picks the props board issued (the sport page's "Player
//               lines") and the Best bets player list and better-than-fair
//               sportsbook props, one line per player and game
//   moneylines  Best bets' moneyline for each game, on the side it picked
//
// Every line carries `offers`: each place that takes that exact bet, its
// price, and `edge`, the return per $1 at the fair chance (the median of the
// OTHER books' no-vig chances, so no book grades its own price). `use` is the
// best of them. PrizePicks counts as an offer that must win 57.7% a pick (a
// 2-pick power play pays 3x), so a book is named when its price is better
// than that, and PrizePicks when it is not. An exchange's fee is counted. A
// price unchanged for 2+ hours while other books moved is `stale`, and one that
// beats the other books by 8+ points of chance is `far` (more likely a wrong
// price than a gift): neither is ever named first or called a good price. A book on another number is a different bet and is left out.
//
// One number everywhere (2026-12-31, audit after the first evening): `chance`
// is the chance the place named first was judged on (`fair` of that offer) and
// `need` what its price must win after the fee, so the percent, the price and
// the tag can never disagree. The lowest book's chance (`low`) only decides
// "clears". Each line also carries `why`, short plain reasons for and against
// it, from what is stored: no AI call.
//
// No list has a proven edge yet; the page says so. Switch SPORTS_ALL_PICKS.
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { SPORTS, SPORTS_STATS } from './schema.mjs';
import { localDate, addDays } from './time.mjs';
import { loadLineHistory } from './line-history.mjs';
import { unpackRows } from './rows.mjs';
import { storedSeasons } from './read.mjs';
import { playerWhy, moneylineWhy, recentGames } from './all-picks-why.mjs';
import { median, spreadFor, bookName, impliedOf, afterFeeAmerican, PROPLINE_FEE_BOOKS } from './book-grid.mjs';
import { VENUES } from './venue-games.mjs';
import { teamFullName } from './props.mjs';
import { BEST_BETS, bestBetsOn, bestBetsView, bookRows, wholeLineOver, mlRows, venueFresh, venueName, storedDayGames, decOf, amOfCost, PRICE_XB, DFS_ROWS } from './best-bets.mjs';

export const ALL_PICKS_VERSION = 'all-picks-1';
export const allPicksOn = (env = process.env) => String(env?.SPORTS_ALL_PICKS ?? '').trim() !== '0';
export const ALL_PICKS = Object.freeze({
  breakeven: BEST_BETS.breakeven,
  goodEdge: BEST_BETS.fairEdge,   // "Good price" from +1% at the fair chance, as Best bets
  staleMin: BEST_BETS.staleBookMin,
  farPoints: 0.08,                // this far better than the other books: check it, do not lead with it
  minBooks: BEST_BETS.minBooks,
  // How far ahead each sport is read: the NFL week, a day or two elsewhere.
  daysAhead: Object.freeze({ nba: 1, nfl: 6, mlb: 1, soccer: 2 }),
  maxDates: 4,
  oldMin: 90,                     // the page says "check the price" past this
  keepHours: 36,                  // a record older than this is not shown
});
// Exchanges charge on top of the price they show. Novig: 0.03 x P x (1 - P) a
// contract before the game (since Dec 1, 2026; read again Dec 31). ProphetX:
// 0.025 x P x (1 - P) a contract for a bet taken at the shown price, its own
// schedule for straight contracts v1.1 of Dec 9, 2026 (it was 2% of winnings).
// Polymarket US comes from book-grid's own rate. Counted in `edge` only; the
// price shown is the one in the app.
export const EXCHANGE_FEES = Object.freeze({ novig: Object.freeze({ contract: 0.03 }), prophetx: Object.freeze({ contract: 0.025 }) });
// Books that take no bets in the US (read Jan 1, 2027: Unibet closed its US
// sportsbook, Pinnacle has none). Their prices still count in everyone's
// chance; neither is ever named as the place to bet.
export const NOT_IN_US = new Set(['pinnacle', 'unibet']);
const EXCHANGES = new Set([...Object.keys(EXCHANGE_FEES), ...Object.keys(PROPLINE_FEE_BOOKS), 'kalshi', 'polymarket_us']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const U = (t) => String(t || '').toUpperCase();
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
// `m`, not `t`: when a book last really moved (line-steps.mjs movedAt). A step
// can be a 1-point drift, which never makes another book's price old.
const minutesBehind = (m, others) => { const newest = others.map((x) => x.m).filter(Boolean).sort().pop(); return newest ? (Date.parse(newest) - Date.parse(m)) / 60000 : 0; };
const shortOf = (sport, stat) => SPORTS_STATS[sport]?.find((s) => s.id === stat)?.short || stat;
const labelOf = (sport, stat) => SPORTS_STATS[sport]?.find((s) => s.id === stat)?.label || stat;

// What $1 returns at a book's shown price once its fee is paid.
export function decimalAfterFee(book, price) {
  const fee = EXCHANGE_FEES[book], dec = decOf(price);
  if (!dec) return null;
  if (fee?.contract) { const p = impliedOf(price), cost = p + fee.contract * p * (1 - p); return cost > 0 && cost < 1 ? 1 / cost : null; }
  return decOf(afterFeeAmerican(book, price));
}

// A price to check before using: old, or too far from the other books.
const doubtful = (o) => !!(o?.stale || o?.far);
// Best first: a price to trust before a doubtful one, then the return at fair, then
// a regular sportsbook before an exchange or PrizePicks on a tie.
const kindRank = (o) => (o.kind === 'sportsbook' ? 0 : 1);
export const byOffer = (a, b) => (doubtful(a) ? 1 : 0) - (doubtful(b) ? 1 : 0) || (b.edge ?? -9) - (a.edge ?? -9) || kindRank(a) - kindRank(b) || a.name.localeCompare(b.name);

// `fair`: the other places' chance; `need`: what this price has to win.
const offerOf = (book, price, fair, dec, extra = {}) => ({ book, name: extra.name || bookName(book), kind: EXCHANGES.has(book) ? 'exchange' : 'sportsbook', price, fair: r4(fair), need: dec ? r4(1 / dec) : null, edge: isNum(fair) && dec ? r4(fair * dec - 1) : null, ...(isNum(fair) && dec && fair - 1 / dec >= ALL_PICKS.farPoints ? { far: true } : {}), ...extra });

// Everywhere one player bet can be placed, from the line history's newest rows.
export function playerOffers({ s, sport, stat, side, line, model = null }) {
  const rows = bookRows(s, { extras: true }).filter((r) => isNum(r.p) && (r.extra ? PRICE_XB.has(r.book) : !DFS_ROWS.has(r.book)));
  const main = rows.filter((r) => !r.extra), lines = (main.length ? main : rows).map((r) => r.line);
  // Kalshi's rows are ladder rungs moved to one line, not a price to take: they
  // are a reason (all-picks-why.mjs), never part of a fair chance.
  const priced = rows.filter((r) => r.book !== 'kalshi');
  const sd = rows.length ? spreadFor(model, sport, stat, median(lines)).sd : null;
  const chanceAt = (r, at) => { const o = r.line === at ? r.p : sd > 0 ? wholeLineOver(r, at, sd).over : null; return isNum(o) ? (side === 'over' ? o : 1 - o) : null; };
  const all = main.map((r) => chanceAt(r, line)).filter(isNum);
  const offers = [];
  for (const r of priced) {
    if (r.line !== line || NOT_IN_US.has(r.book)) continue;
    const price = side === 'over' ? r.over : r.under, dec = decimalAfterFee(r.book, price);
    if (!dec) continue;
    const rest = priced.filter((x) => x !== r), same = rest.filter((x) => x.line === r.line);
    const fair = median((same.length >= ALL_PICKS.minBooks - 1 ? same : rest).map((x) => chanceAt(x, r.line)).filter(isNum));
    offers.push(offerOf(r.book, price, fair, dec, minutesBehind(r.m, rest) > ALL_PICKS.staleMin ? { stale: true } : {}));
  }
  const pp = lastOf(s?.pp)?.[1], fairAll = median(all);
  if (pp === line) offers.push({ book: 'prizepicks', name: 'PrizePicks', kind: 'pickem', price: null, fair: r4(fairAll), need: ALL_PICKS.breakeven, edge: isNum(fairAll) ? r4(fairAll / ALL_PICKS.breakeven - 1) : null });
  offers.sort(byOffer);
  return { offers, books: all.length, chance: offers[0]?.fair ?? r4(fairAll), low: all.length >= ALL_PICKS.minBooks ? r4(Math.min(...all)) : null, fair: r4(fairAll) };
}

// Everywhere one moneyline can be placed: the books' own rows, then Kalshi
// and Polymarket US at what a $1 payout costs after the fee.
export function moneylineOffers({ gb, team, game, threeWay = false, venueRow = null, venueRec = null, now = Date.now() }) {
  const rows = mlRows(gb, threeWay), i = team === 'draw' ? 2 : team === game.home_team ? 0 : 1;
  const offers = [];
  for (const r of rows) {
    const rest = rows.filter((x) => x !== r), dec = decimalAfterFee(r.book, r.prices[i]);
    if (!dec || NOT_IN_US.has(r.book)) continue;
    offers.push(offerOf(r.book, r.prices[i], median(rest.map((x) => x.nv[i])), dec, minutesBehind(r.m, rest) > ALL_PICKS.staleMin ? { stale: true } : {}));
  }
  const fairAll = median(rows.map((r) => r.nv[i]));
  if (venueRow && venueFresh(venueRec, now)) for (const [key, v] of Object.entries(venueRow.venues || {})) {
    const b = VENUES[key]?.tradable ? (v.bets || []).find((x) => x.market === 'moneyline' && x.team === team) : null;
    if (!b || !(b.cost > 0 && b.cost < 1)) continue;
    offers.push(offerOf(key, amOfCost(isNum(b.ask) && b.ask > 0 && b.ask < 1 ? b.ask : b.cost), fairAll, 1 / b.cost, { name: venueName(key), ...(isNum(b.ask) ? { cents: Math.round(b.ask * 1000) / 10 } : {}) }));
  }
  return { offers: offers.sort(byOffer), books: rows.length, fair: r4(fairAll) };
}

const goodAt = (o) => !!o && !doubtful(o) && isNum(o.edge) && o.edge >= ALL_PICKS.goodEdge;
// clears: PrizePicks takes this exact bet and 3+ books, even the lowest of
// them, put it at 57.7% or better. good_price: the
// best price beats the other books' fair chance by 1%+. top: the rest of the
// day's picks. app_only: no sportsbook prices it.
export function playerTier(p) {
  if (!p.books) return 'app_only';
  if (p.books >= ALL_PICKS.minBooks && p.low >= ALL_PICKS.breakeven && p.offers.some((o) => o.book === 'prizepicks')) return 'clears';
  return p.books >= ALL_PICKS.minBooks && goodAt(p.offers[0]) ? 'good_price' : 'top';
}
const TIER_RANK = Object.freeze({ clears: 0, good_price: 1, top: 2, app_only: 3 });
const ML_RANK = Object.freeze({ good_price: 0, model_lean: 1, best_price: 2 });
// Within a tier the line that pays most for its chance comes first.
export const byPlayerPick = (a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || (b.offers[0]?.edge ?? -9) - (a.offers[0]?.edge ?? -9) || (b.chance ?? 0) - (a.chance ?? 0) || a.start_utc.localeCompare(b.start_utc) || a.player.localeCompare(b.player);
export const byMoneyline = (a, b) => ML_RANK[a.tier] - ML_RANK[b.tier] || (b.offers[0]?.edge ?? -9) - (a.offers[0]?.edge ?? -9) || a.start_utc.localeCompare(b.start_utc);

// The props board's own picks, as the sport page's "Player lines" shows them.
function issuedPicks(view, now) {
  const out = [];
  for (const g of view?.games || []) {
    if (!(Date.parse(g.start_utc) > now)) continue;
    for (const p of [...(g.picks || []), ...(g.opportunity?.picks || [])]) out.push({ from: 'board', game_id: String(p.game_id || g.game_id), player_id: p.player_id, player: p.player_name, team: p.team, stat: p.stat, side: p.side, line: p.threshold ?? p.line, probability: isNum(p.market?.probability) ? p.market.probability : null, ...(p.availability?.status ? { injury: { status: p.availability.status } } : {}) });
  }
  return out;
}

// One ET game day of one sport. `best` is that day's bestBetsView.
export function dayPicks({ sport, date, games = [], file = null, model = null, best = null, issued = [], venueRec = null, threeWay = false, nameOf = (code) => teamFullName(sport, code), now = Date.now() }) {
  const ahead = new Map(games.filter((g) => g && !['final', 'canceled', 'postponed'].includes(g.status) && Date.parse(g.start_utc) > now).map((g) => [String(g.game_id), g]));
  const base = (g) => ({ sport, ...(g.league ? { league: g.league } : {}), date, game_id: String(g.game_id), start_utc: g.start_utc, matchup: U(g.away_team) + ' @ ' + U(g.home_team) });
  const wanted = [...issued,
    ...(best?.lists?.player || []).map((p) => ({ from: 'best_bets', ...p, player: p.player_name })),
    ...(best?.lists?.book_prop || []).filter((p) => p.tier === 'better_than_fair' && !p.stale_risk).map((p) => ({ from: 'best_price', ...p, player: p.player_name }))];
  // The same player from two lists is one line: the better tier, then the
  // higher chance; `from` keeps every list that named that exact bet.
  const byPlayer = new Map(), hurt = new Map();
  for (const p of wanted) if (p.injury?.status) hurt.set(p.player_id, p.injury.status);
  for (const w of wanted) {
    const g = ahead.get(String(w.game_id));
    if (!g || !w.player_id || !isNum(w.line) || (w.side !== 'over' && w.side !== 'under')) continue;
    const at = playerOffers({ s: file?.series?.[`${w.game_id}|${w.player_id}|${w.stat}`], sport, stat: w.stat, side: w.side, line: w.line, model });
    // Issued by the board with no stored book row: the app that posts it.
    if (!at.offers.length) { if (w.from !== 'board') continue; at.offers.push({ book: 'prizepicks', name: 'PrizePicks', kind: 'pickem', price: null, fair: null, need: ALL_PICKS.breakeven, edge: null }); }
    if (at.chance == null && isNum(w.probability)) at.chance = r4(w.probability);
    const row = { ...base(g), player_id: w.player_id, player: w.player || w.player_id, team: w.team || null, stat: w.stat, stat_label: labelOf(sport, w.stat), stat_short: shortOf(sport, w.stat), side: w.side, line: w.line,
      chance: at.chance, ...(at.low == null ? {} : { low: at.low }), books: at.books, from: [w.from], ...(hurt.has(w.player_id) ? { injury: hurt.get(w.player_id) } : {}), offers: at.offers };
    row.tier = playerTier(row);
    // Listed only for a price that does not hold up here (a fee, or too far
    // from the other books): nothing left to recommend.
    if (w.from === 'best_price' && row.tier === 'top') continue;
    const key = row.game_id + '|' + row.player_id, prior = byPlayer.get(key);
    const same = prior && prior.stat === row.stat && prior.side === row.side && prior.line === row.line;
    if (same) { if (!prior.from.includes(w.from)) prior.from.push(w.from); continue; }
    if (!prior || byPlayerPick(row, prior) < 0) byPlayer.set(key, row);
  }
  const moneylines = [];
  for (const m of best?.lists?.moneyline || []) {
    const g = ahead.get(String(m.game_id));
    if (!g) continue;
    const at = moneylineOffers({ gb: file?.game_books?.[String(m.game_id)], team: m.team, game: g, threeWay, venueRow: venueRec?.games?.[String(m.game_id)] || null, venueRec, now });
    if (!at.offers.length) continue;
    const name = m.team === 'draw' ? null : nameOf(m.team);
    moneylines.push({ ...base(g), team: m.team, ...(name ? { team_name: name } : {}), opponent: m.team === 'draw' ? null : m.team === g.home_team ? g.away_team : g.home_team, chance: at.offers[0].fair ?? at.fair, books: at.books,
      tier: goodAt(at.offers[0]) ? 'good_price' : m.tier === 'model_lean' ? 'model_lean' : 'best_price', offers: at.offers });
  }
  return { players: [...byPlayer.values()].sort(byPlayerPick), moneylines: moneylines.sort(byMoneyline) };
}

// Adds `why` to one day's rows: reasons only, no number or order changes.
// `logs`: player id to that player's stored games.
export function explainDay({ sport, day, file = null, model = null, best = null, all = [], logs = new Map(), nameOf = (code) => teamFullName(sport, code), now = Date.now() }) {
  const games = new Map((all || []).map((g) => [String(g?.game_id), g])), weather = new Map();
  for (const l of Object.values(best?.lists || {})) for (const b of l || []) if (b.weather?.text) weather.set(String(b.game_id), b.weather.text);
  for (const r of day.players) r.why = playerWhy({ sport, s: file?.series?.[`${r.game_id}|${r.player_id}|${r.stat}`], stat: r.stat, side: r.side, line: r.line, model, playerId: r.player_id,
    rows: recentGames(logs.get(r.player_id), { playerId: r.player_id, team: r.team, date: r.date }), need: r.offers[0]?.need ?? null, injury: r.injury || null, weather: weather.get(r.game_id) || null, now });
  for (const r of day.moneylines) {
    const m = (best?.lists?.moneyline || []).find((x) => String(x.game_id) === r.game_id && x.team === r.team), game = games.get(r.game_id);
    r.why = game ? moneylineWhy({ sport, m, game, team: r.team, name: r.team_name || U(r.team), otherName: r.opponent ? nameOf(r.opponent) || U(r.opponent) : null, fair: r.chance, all, steps: file?.games?.[r.game_id] || [], weather: weather.get(r.game_id) || null }) : [];
  }
  return day;
}

// The ET dates with a stored game still to start, nearest first.
export function pickDates(all, { sport, now = Date.now() }) {
  const today = localDate(now, 'America/New_York'), until = addDays(today, ALL_PICKS.daysAhead[sport] ?? 1), dates = new Set();
  for (const g of all || []) {
    const t = Date.parse(g?.start_utc);
    if (!g || ['final', 'canceled', 'postponed'].includes(g.status) || !(t > now)) continue;
    const d = localDate(t, 'America/New_York');
    if (d >= today && d <= until) dates.add(d);
  }
  return [...dates].sort().slice(0, ALL_PICKS.maxDates);
}

// The record one scan writes. `view` is the props board it just built (or
// null when that read failed: the Best bets lists still stand on their own).
export async function buildAllPicks({ sport, now = Date.now(), store, load, env = process.env, view = null, injuries = null, threeWay = sport === 'soccer' }) {
  const status = await load('status', { sport }).catch(() => null);
  const { all } = await storedDayGames(load, sport, localDate(now, 'America/New_York'), status);
  const [model, venueRec] = await Promise.all([load('model', { sport }).catch(() => null), load('venue-games', { sport }).catch(() => null)]);
  // Soccer's club names live in its players record ({ espnId: { code, name } }).
  const clubs = sport !== 'soccer' ? null : new Map(Object.values((await load('players', { sport }).catch(() => null))?.teams || {}).filter((t) => t?.code && t.name).map((t) => [t.code, t.name]));
  const nameOf = (code) => (clubs ? clubs.get(code) || null : teamFullName(sport, code));
  const issued = issuedPicks(view, now), players = [], moneylines = [];
  const dates = pickDates(all, { sport, now }), logs = new Map();
  let failed = 0, packed = null;   // the stored player games, read once and only when a player is listed
  for (const date of dates) {
    const [best, file] = await Promise.all([
      bestBetsOn(env) ? bestBetsView({ load, store, sport, date, now, env, injuries }).catch(() => null) : null,
      loadLineHistory(store, sport, date).catch(() => null)]);
    const games = all.filter((g) => localDate(Date.parse(g.start_utc), 'America/New_York') === date);
    const day = dayPicks({ sport, date, games, file, model, best, issued, venueRec, threeWay, nameOf, now });
    // The reasons are extra: the list is saved without them if they fail.
    try {
      if (day.players.length) packed ||= await Promise.all(storedSeasons(status, sport, now).map((season) => load('player-games', { sport, season }).catch(() => null)));
      for (const r of day.players) if (!logs.has(r.player_id)) logs.set(r.player_id, packed.flatMap((rec) => unpackRows(rec, { playerId: r.player_id })));
      explainDay({ sport, day, file, model, best, all, logs, nameOf, now });
    } catch { failed++; }
    players.push(...day.players); moneylines.push(...day.moneylines);
  }
  return { schema_version: 1, version: ALL_PICKS_VERSION, sport, saved_utc: new Date(now).toISOString(), dates, ...(failed ? { why_failed: failed } : {}), players, moneylines };
}

export async function writeAllPicks(store, sport, rec) {
  await writeSportsJson(store, sportsKey('all-picks', { sport }), rec);
  return { state: 'ok', bytes: Buffer.byteLength(JSON.stringify(rec)) };
}
// Counts only: anyone can open the job log.
export const allPicksLine = (sport, rec, saved) => `${sport}: all picks ${saved.state}; ${rec.players.length} player lines, ${rec.moneylines.length} moneylines on ${rec.dates.length} day(s), ${[...rec.players, ...rec.moneylines].filter((r) => r.why?.length).length} explained${rec.why_failed ? ` (reasons failed on ${rec.why_failed} day(s))` : ''}, ${Math.round(saved.bytes / 1024)} KB`;

// What the page and the MCP read: the saved lines of every sport that have not
// started, each with the place to use first. Four store reads, no build.
export async function allPicksView(store, { now = Date.now(), env = process.env, sport = null, date = null } = {}) {
  const base = { version: ALL_PICKS_VERSION, generated_utc: new Date(now).toISOString() };
  if (!allPicksOn(env)) return { ...base, state: 'off', message: 'The All picks page is switched off (SPORTS_ALL_PICKS).', sports: {}, players: [], moneylines: [] };
  const list = sport ? [sport] : SPORTS;
  const recs = await Promise.all(list.map((s) => readSportsJson(store, sportsKey('all-picks', { sport: s })).then((r) => r || { none: true }, () => ({ failed: true }))));
  const sports = {}, players = [], moneylines = [];
  list.forEach((s, i) => {
    const rec = recs[i], at = Date.parse(rec.saved_utc), age = now - at;
    if (rec.failed || rec.none || rec.version !== ALL_PICKS_VERSION || !Number.isFinite(at)) { sports[s] = { state: rec.failed ? 'unavailable' : 'none' }; return; }
    if (age > ALL_PICKS.keepHours * 3600000) { sports[s] = { state: 'none', saved_utc: rec.saved_utc }; return; }
    const open = (r) => Date.parse(r.start_utc) > now && (!date || r.date === date);
    const p = (rec.players || []).filter(open), m = (rec.moneylines || []).filter(open);
    players.push(...p); moneylines.push(...m);
    sports[s] = { state: 'ok', saved_utc: rec.saved_utc, age_minutes: Math.max(0, Math.round(age / 60000)), old: age > ALL_PICKS.oldMin * 60000, players: p.length, moneylines: m.length };
  });
  const states = Object.values(sports).map((x) => x.state);
  return { ...base, state: states.includes('ok') ? 'ok' : states.includes('unavailable') ? 'unavailable' : 'none', breakeven: ALL_PICKS.breakeven, good_edge: ALL_PICKS.goodEdge, sports,
    players: players.sort(byPlayerPick), moneylines: moneylines.sort(byMoneyline) };
}
