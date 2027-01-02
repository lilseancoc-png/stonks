// lib/mcp/sports-books-tools.mjs — the cross-book Owner Sports tools
// (2026-12-09, Owner asks: compare lines and payouts across books and
// markets, a consensus "where each book expects a player or game to land",
// our model against it, graded after the games; Owner rule the same day:
// every new Sports data set must be readable through the MCP).
//   sports_compare_books    every book's line for a player or game, the consensus landing spot, our model, the "check why" flag
//   sports_compare_payouts  one entry's payout at every venue, as a share of a fair price
//   sports_book_accuracy    each book, the consensus, PrizePicks and our model graded against results; recalibration checks
//   sports_book_study       the weekly pricing study: hold, distance from consensus, outliers, who moves first
//   sports_futures          Kalshi and Polymarket US season markets: champion, awards, playoffs, win totals (2026-12-10)
//   sports_best_bets        the day's best player lines, Goblins / Demons, book props, moneylines, spreads, totals and why (2026-12-10); outlier-book bets (2026-12-11)
//   sports_all_picks        every sport's recommended player lines and moneylines, each with the place to bet first (2026-12-31)
//   sports_distribution     probability ranges: a player stat's past spread, our model's curve and the market's, a game's bands, the graded record (2026-12-11)
// Same rules as the other Sports tools: Owner only, zero AI calls, read
// through the Sports-records-only store; no new PropLine request (the grids
// come from the line history the hourly scan writes). Nothing is written.
import { recordLoader, leagueView, nextGameAvailability } from "../sports/http.mjs";
import { LINE_HISTORY_START } from "../sports/line-history.mjs";
import { bookGridView } from "../sports/book-grid-view.mjs";
import { bookName } from "../sports/book-grid.mjs";
import { loadBookAccuracy, loadBookStudy, accuracyView, bookStudyOn } from "../sports/book-accuracy.mjs";
import { compareEntryPayouts, payoutCompareOn, MAX_VENUES } from "../sports/payout-compare.mjs";
import { OPERATORS } from "../sports/schema.mjs";
import { laddersFor, ladderView, venuePropsOn } from "../sports/venue-props.mjs";
import { futuresView, venueFuturesOn, FUTURES_MARKETS, FUTURES_VENUES } from "../sports/venue-futures.mjs";
import { BEST_BETS, bestBetsView, bestBetsOn, bestBetsText } from "../sports/best-bets.mjs";
import { aiNotesOn, loadNotes, noteFor, studyItem, AI_NOTE_LABEL } from "../sports/ai-notes.mjs";
import { loadPropSources } from "../sports/prop-sources.mjs";
import { CHART_LIMIT } from "../sports/read.mjs";
import { distributionsOn } from "../sports/distribution.mjs";
import { playerDistributionView, gameDistributionView } from "../sports/distribution-view.mjs";
import { loadDistributionRecord, recordView, DIST_RECORD } from "../sports/distribution-record.mjs";
import { sportsKit, sportsGate, guarded, viewOrFail, OWNER, ID, SPORT, STATS } from "./sports-tools.mjs";
import { fromSavedSlate, FRESH } from "./sports-more-tools.mjs";
import { bestBetsFromSlate } from "../sports/mcp-slate.mjs";
import { allPicksView } from "../sports/all-picks.mjs";

// Why a listed price is not a best pick (judge in all-picks.mjs), in words.
const NOT_BEST = Object.freeze({
  few: "fewer than three other places price this exact bet",
  old: "the price is old or far from the others, or the newest read did not have it",
  edge: "it pays less than 2% over what it needs",
  low: "the other places do not all agree it beats what it needs",
  chance: "the chance is under 40%",
  hurt: "the player is on the injury report",
  report: "no injury report was read for this sport, so the player could not be checked",
});

const PAYOUTS = { type: "object", maxProperties: 7, propertyNames: { pattern: "^[0-6]$" }, additionalProperties: { type: "number", minimum: 0, maximum: 100000 } };

async function namesFor(ctx, sport) {
  const players = (await recordLoader(ctx.sportsStore)("players", { sport }).catch(() => null))?.players || [];
  return new Map(players.map((p) => [p.player_id, { name: p.name || null, team: p.team || null }]));
}

export function sportsBooksTools({ fail, envelope, boundedJson, ToolError }) {
  const { g, loadStatus, done } = sportsKit({ fail, envelope, boundedJson, ToolError });
  return [
    {
      name: "sports_compare_books",
      title: "Sports: compare books on a player or game",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: every book's line for a player stat or a game, side by side, from the hourly line history. Per book: line, odds, hold, no-vig Over chance, landing spot, gap to the consensus (the median landing spot) and an outlier flag. Books: sportsbooks, exchanges, Kalshi, Polymarket US, Underdog; PrizePicks and `pickem_apps` are shown against it, never in it. `model`: our forecast, its gap and the last-10 average (`check_why` when the model is 15%+ off the books and the last 10 sides with them). Games: each book's total, spread, moneyline and win chance. With an id, `ladders` lists Kalshi and Polymarket rungs and the curve's chance at PrizePicks' line. No id = the day's biggest gaps (sort spread / gap / prizepicks / pickem; `pickem_outliers`). Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT, player_id: ID, game_id: ID, stat: { type: "string", enum: STATS },
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Game day (ET). Default today and tomorrow." },
          sort: { type: "string", enum: ["spread", "gap", "prizepicks", "pickem"], description: "spread: books furthest apart (default); gap: our model vs the consensus; prizepicks: PrizePicks' line vs the consensus; pickem: the pick'em app line furthest from the consensus." },
          limit: { type: "integer", minimum: 1, maximum: 120, description: "Default 25." },
        },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const view = await bookGridView({ store: ctx.sportsStore, sport: args.sport, playerId: args.player_id ? String(args.player_id).toLowerCase() : null, gameId: args.game_id ? String(args.game_id).toLowerCase() : null,
          date: args.date || null, stat: args.stat || null, sort: args.sort || "spread", now: ctx.now(), env: ctx.env || process.env, limit: args.limit || 25, days: 1 });
        const names = await namesFor(ctx, args.sport);
        const named = (x) => ({ ...x, player_name: names.get(x.player_id)?.name || null, team: names.get(x.player_id)?.team || null });
        const warnings = [];
        if (view.state === "off") warnings.push("OFF: " + view.message);
        else if (!view.files) warnings.push(`NO_LINE_HISTORY: no lines are stored for ${args.sport.toUpperCase()} on ${view.dates.join(", ")} yet (since ${LINE_HISTORY_START}).`);
        for (const c of view.check_why || []) warnings.push(`CHECK_WHY: ${names.get(c.player_id)?.name || c.player_id} ${c.stat}: model ${c.model}, books ${c.consensus}, last 10 ${c.last10_avg}. ${c.reasons[0]}`);
        // Pick'em app lines far from the books (2026-12-11): a line only.
        for (const c of (view.pickem_outliers || []).slice(0, 4)) warnings.push(`PICKEM_FAR: ${names.get(c.player_id)?.name || c.player_id} ${c.stat}: books ${c.consensus}; ${c.apps.map((a) => `${bookName(a.app)} ${a.line} (${a.side_toward_books} toward the books)`).join(", ")}.`);
        // The prediction markets' full player ladders (lib/sports/venue-props.mjs,
        // 2026-12-10) for one player or game: every rung's chance and cost
        // after the fee, the curve's landing spot and the chance at PrizePicks' line.
        let ladders;
        if ((args.player_id || args.game_id) && venuePropsOn(ctx.env || process.env)) {
          const rec = await recordLoader(ctx.sportsStore)("venue-props", { sport: args.sport }).catch(() => null);
          const pid = args.player_id ? String(args.player_id).toLowerCase() : null, gid = args.game_id ? String(args.game_id).toLowerCase() : null;
          const name = pid ? names.get(pid)?.name || null : null;
          if (rec && (!pid || name)) {
            const ppOf = (g, st) => (view.players || []).find((x) => x.game_id === g && x.stat === st && (!pid || x.player_id === pid))?.prizepicks?.line ?? null;
            const list = laddersFor(rec, { gameId: gid, name, stat: args.stat || null }).slice(0, 60);
            ladders = { as_of: rec.fetched_utc || null, items: list.map((l) => ({ game_id: l.game_id, ...ladderView(l, { line: pid ? ppOf(l.game_id, l.stat) : null }) })) };
            if (rec.fetched_utc && ctx.now() - Date.parse(rec.fetched_utc) > 3 * 3600000) warnings.push("LADDERS_STALE: the prediction-market ladders were last read over 3 hours ago.");
          }
        }
        return done(ctx, "sports_compare_books", { page: `/?tab=sports-${args.sport}` }, status,
          { ...view, players: (view.players || []).map(named), check_why: (view.check_why || []).map(named), ...(view.pickem_outliers ? { pickem_outliers: view.pickem_outliers.map(named) } : {}), ...(ladders ? { ladders } : {}) }, warnings.slice(0, 12),
          ["Lines are the newest each book had at the last hourly scan (9:37 AM-11:37 PM ET) or Owner board read; check the app before acting. The spread (sd) is the model's own for that stat, else a line-scale stand-in (sd_source)."],
          { updatedAt: view.updated_utc || status?.last_success_utc || null, maxItems: args.limit || 25 });
      },
    },
    {
      name: "sports_compare_payouts",
      title: "Sports: compare an entry's payout across venues",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: one 1-6 pick entry priced at every venue on one yardstick, share of fair = top payout x the books' chance all picks hit (1.00 fair; 0.80 = the venue keeps ~20%). Each pick's chance is the book grid's no-vig consensus, linked for same-game picks where a link is measured. `venues`: payout tables you type (PrizePicks, Underdog, Betr, a sportsbook parlay, Kalshi, Polymarket; flex counted in full), plus a row per book posting every line (`same_game_repriced` for same-game picks). Per venue: share_of_fair, return_per_dollar (ranks the venues), break-even and each pick's needed chance. `combo_check`: what a Kalshi or Polymarket combo should cost from its own ladders, beside a typed combo_price. Each pick lists its `pickem_apps` lines. Read-only; nothing is saved or logged.",
      inputSchema: {
        type: "object",
        properties: {
          picks: { type: "array", minItems: 1, maxItems: 6, items: { type: "object", properties: {
            sport: SPORT, player_id: ID, game_id: ID, stat: { type: "string", enum: STATS }, side: { type: "string", enum: ["over", "under"] },
            threshold: { type: "number", minimum: 0, maximum: 1000 } }, required: ["sport", "player_id", "stat", "side", "threshold"], additionalProperties: false } },
          venues: { type: "array", maxItems: MAX_VENUES, items: { type: "object", properties: {
            label: { type: "string", maxLength: 60 }, operator: { type: "string", enum: [...OPERATORS] }, format: { type: "string", enum: ["power", "flex", "parlay"] }, payouts: PAYOUTS,
            combo_price: { type: "number", minimum: 0.001, maximum: 0.999, description: "Kalshi / Polymarket only: the combo's price in dollars per $1 payout (0.23 = 23 cents, between 0 and 1); its top payout is 1 / (price + Kalshi's fee)." } },
            required: ["operator"], additionalProperties: false }, description: "Typed payout tables, e.g. {operator: 'prizepicks', format: 'power', payouts: {'3': 6}}; a parlay's decimal price as payouts[n]; a Kalshi or Polymarket combo as combo_price." },
          include_synthetic: { type: "boolean", description: "Add each book's single prices multiplied (default true)." },
        },
        required: ["picks"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        if (!payoutCompareOn(ctx.env || process.env)) fail("DATA_UNAVAILABLE", "The payout comparison is switched off (SPORTS_PAYOUT_COMPARE).");
        const { read, warnings, picks } = await compareEntryPayouts({ store: ctx.sportsStore, load: recordLoader(ctx.sportsStore), picks: args.picks, venues: args.venues || [], includeSynthetic: args.include_synthetic !== false, now: ctx.now() });
        const names = new Map();
        for (const sport of new Set(picks.map((p) => p.sport))) for (const [k, v] of await namesFor(ctx, sport)) names.set(k, v);
        return done(ctx, "sports_compare_payouts", { page: "/?tab=sports-pick-builder" }, null, {
          ...read,
          picks: picks.map((p) => ({ ...p, player_name: names.get(p.player_id)?.name || null })),
        }, warnings, ["Chances are the books' consensus at the last stored scan, not a live read. Typed payouts are the Owner's; nothing is guessed for an app."], { noStatus: true, updatedAt: null });
      },
    },
    {
      name: "sports_book_accuracy",
      title: "Sports: books vs our model vs the result",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: each book's last pre-game line (frozen from the line history), PrizePicks' line, our model and the last-10 average graded against the final stat. `scoreboard` per source: games, average miss (mae), lean (bias, below 0 = too low), and for priced sources the Brier score of the Over call. `by_stat`: best sources per stat. `games.scoreboard`: each book's total, spread and win chance graded. `outliers`: how often a book far from the consensus was closer to the result. `suggestions`: player-stats where the model missed much worse than the books in the same direction in 3+ of his last 10 graded games (check why first). `recal.plan`: per stat, a bias fix, a model/consensus blend and a weighted consensus, each fitted on the older 70% and kept only if it beats the current numbers on the newer 30%, with 300+ rows and only when the model is off by a lot; a proposal, never applied to picks. Read-only.",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT, stat: { type: "string", enum: STATS }, player_id: ID, since: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, limit: { type: "integer", minimum: 1, maximum: 60, description: "Suggestions and newest rows. Default 20." } },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        if (!bookStudyOn(env)) return done(ctx, "sports_book_accuracy", { page: `/?tab=sports-${args.sport}` }, status, { sport: args.sport, state: "off" }, ["OFF: the book study is switched off (SPORTS_BOOK_STUDY)."]);
        const record = await loadBookAccuracy(ctx.sportsStore, args.sport);
        const view = accuracyView(record, { stat: args.stat || null, player_id: args.player_id ? String(args.player_id).toLowerCase() : null, since: args.since || null, limit: args.limit || 20, env });
        const names = await namesFor(ctx, args.sport);
        const warnings = [];
        if (view.state === "empty") warnings.push("NOT_GRADED_YET: " + view.note);
        for (const s of (view.suggestions || []).slice(0, 5)) warnings.push(`RECAL_CHECK: ${names.get(s.player_id)?.name || s.player_id} ${s.stat}: ${s.suggestion}`);
        const plans = Object.entries(view.recal?.plan || {}).filter(([, p]) => p.bias?.passes || p.blend?.passes || p.weighted_consensus?.passes);
        for (const [stat, p] of plans) warnings.push(`RECAL_PASSES: ${stat}: ${[p.bias?.passes ? "bias fix " + p.bias.add : null, p.blend?.passes ? "blend (model weight " + p.blend.model_weight + ")" : null, p.weighted_consensus?.passes ? "weighted consensus" : null].filter(Boolean).join(", ")} beat the current numbers on held-out games. The Owner decides; picks are unchanged.`);
        return done(ctx, "sports_book_accuracy", { page: `/?tab=sports-${args.sport}` }, status, {
          sport: args.sport, ...view,
          suggestions: (view.suggestions || []).map((s) => ({ ...s, player_name: names.get(s.player_id)?.name || null })),
          newest: (view.newest || []).map((r) => ({ ...r, player_name: names.get(r.player_id)?.name || null })),
        }, warnings, [], { updatedAt: view.updated_utc || status?.last_success_utc || null, maxItems: Math.max(25, args.limit || 20) });
      },
    },
    {
      name: "sports_book_study",
      title: "Sports: weekly book pricing study",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the weekly study of how each book prices player lines over the last 28 game days (from the line history; refreshed by the data job every 6+ days). Per book: lines seen, median hold (its margin), average distance of its landing spot from the books' consensus, outlier share, lines it moved and how often it moved first. `prizepicks`: how PrizePicks' line sits against the books' consensus (median and average gap, share off by 1+), and how far Goblin lines sit below and Demon lines above the normal line. Read-only.",
      inputSchema: { type: "object", properties: { sport: SPORT }, required: ["sport"], additionalProperties: false },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        if (!bookStudyOn(env)) return done(ctx, "sports_book_study", { page: `/?tab=sports-${args.sport}` }, status, { sport: args.sport, state: "off" }, ["OFF: the book study is switched off (SPORTS_BOOK_STUDY)."]);
        const study = await loadBookStudy(ctx.sportsStore, args.sport);
        // The props scan's saved Haiku summary of this study (lib/sports/ai-notes.mjs); read only.
        if (study && aiNotesOn(env)) { const n = noteFor(await loadNotes(recordLoader(ctx.sportsStore), args.sport), studyItem(args.sport, study)); if (n) study.ai_note = n; }
        return done(ctx, "sports_book_study", { page: `/?tab=sports-${args.sport}` }, status, study || { sport: args.sport, state: "empty" },
          study ? [] : ["NOT_RUN_YET: the weekly book study runs with the data job once line history exists (since " + LINE_HISTORY_START + ")."], study?.ai_note ? ["ai_note: " + AI_NOTE_LABEL] : [],
          { updatedAt: study?.generated_utc || status?.last_success_utc || null, maxItems: 40 });
      },
    },
    {
      name: "sports_futures",
      title: "Sports: Kalshi and Polymarket futures",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: Kalshi's and Polymarket US's open season markets, read by the data job twice a day from their free public APIs: champion, conference / pennant, division, top seed, best record, awards (MVP, rookie, defense, sixth man, Cy Young, coach...), playoff spots and win totals; soccer league titles, top 4, relegation, Champions League and MLS Cup. With no market: one line per market (the leader and its chance). With `market`: every outcome with each venue's chance (in a one-winner market they add up to 100% per venue, each between its bid and ask; `overround_pct` per venue), bid / ask, cost of a $1 payout after the fee and its American price, volume, open interest, the gap between the venues and the 1-day / 7-day moves (60 days of daily points). `team` (our code) or `player` (name) narrows every market. Context only: never a pick or a model input. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          market: { type: "string", pattern: "^[a-z0-9_]{2,24}$", description: "A market key from the list (champion, mvp, east, div_atlantic, win_totals, eng_title...). Omit for the list." },
          team: { type: "string", pattern: "^[a-z0-9-]{1,12}$", description: "Our team code: that team in every market." },
          player: { type: "string", minLength: 2, maxLength: 60, description: "A player or coach name (part of it is enough)." },
          limit: { type: "integer", minimum: 1, maximum: 60, description: "Outcomes per market. Default 25." },
        },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        const page = { page: `/?tab=sports-${args.sport}` };
        if (!venueFuturesOn(env)) return done(ctx, "sports_futures", page, status, { sport: args.sport, state: "off" }, ["OFF: the futures read is switched off (SPORTS_PM_FUTURES)."]);
        const rec = await recordLoader(ctx.sportsStore)("venue-futures", { sport: args.sport }).catch(() => null);
        const view = futuresView(rec, { market: args.market || null, team: args.team || null, player: args.player || null, limit: args.limit || 25, now: ctx.now() });
        const warnings = [];
        if (!rec) warnings.push("NOT_READ_YET: the data job writes the futures on its next run (twice a day).");
        else if (view.stale) warnings.push(`FUTURES_STALE: the futures were read ${view.age_hours} hours ago.`);
        if (args.market && rec && !view.markets.length) warnings.push(`NO_MARKET: no open ${args.market} market was read; known keys: ${(FUTURES_MARKETS[args.sport] || []).map((m) => m.key).join(", ")}.`);
        return done(ctx, "sports_futures", page, status, { sport: args.sport, venues_named: FUTURES_VENUES, ...view }, warnings,
          ["Chances are the venues' prices (mid of bid and ask); in a one-winner market each chance sits between its bid and ask and a venue's chances add up to 100%. Not a forecast of ours.", "Polymarket US lists no volume for these markets."],
          { updatedAt: view.fetched_utc || null, maxItems: 60 });
      },
    },
    {
      name: "sports_all_picks",
      title: "Sports: every recommended pick in one list",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the All picks page. `best: true` rows are the only ones we recommend: the named place pays 2%+ over what it needs after fees, 3+ other places price that exact bet and every one of them agrees, 40%+ chance, price in the newest read, nobody on the injury report. They come first; every other row says why not in `not_best` and is listed for its price only. Across NBA, NFL, MLB and soccer each row names the place to bet it (`use`: price, `fair` the others' median no-vig chance, `need` what the price must win, `edge` the return per $1, `others` and `low` the other places and their lowest chance), up to two more in `also`, and `why`: For / Against / Note. `record` is our graded score of every best pick since Jan 1, 2027. `tier` is the older price tag. `stale` or `far` prices must be checked first. Saved hourly; started games drop out. The bar is promising on past prices, not proven.",
      inputSchema: {
        type: "object",
        properties: {
          sport: { ...SPORT, description: "One sport. Omit for all four." },
          kind: { type: "string", enum: ["players", "moneylines"], description: "Omit for both." },
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "One game day (ET). Omit for every saved day." },
          book: { type: "string", pattern: "^[a-z0-9_]{2,24}$", description: "Only bets this place takes, at its price (fanduel, draftkings, betmgm, novig, kalshi, prizepicks...)." },
          best: { type: "boolean", description: "true: only the best picks." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Rows per list. Default 25." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const view = await allPicksView(ctx.sportsStore, { now: ctx.now(), env: ctx.env || process.env, sport: args.sport || null, date: args.date || null });
        const limit = args.limit || 25, warnings = [];
        const rows = (list) => list.map(({ offers, ...r }) => {
          const use = args.book ? offers.find((o) => o.book === args.book) : offers[0];
          const why = (r.why || []).map(([dir, text]) => ({ "+": "For: ", "-": "Against: " }[dir] || "Note: ") + text);
          if (!use || (args.best && !use.best)) return null;
          return { ...(use.best ? { best: true } : { best: false, not_best: NOT_BEST[use.miss] || NOT_BEST.few }), ...r, from: r.from?.join(", "), ...(Number.isFinite(use.fair) ? { chance: use.fair } : {}), why, use, also: offers.filter((o) => o !== use).slice(0, 2) };
        }).filter(Boolean).sort((a, b) => (b.best ? 1 : 0) - (a.best ? 1 : 0));
        const players = args.kind === "moneylines" ? [] : rows(view.players), moneylines = args.kind === "players" ? [] : rows(view.moneylines);
        if (view.state === "off") warnings.push("OFF: " + view.message);
        for (const [s, x] of Object.entries(view.sports)) {
          if (x.state === "none") warnings.push(`NO_LIST: ${s.toUpperCase()} has no saved list; the next hourly props scan writes one when lines are posted.`);
          else if (x.state === "unavailable") warnings.push(`UNAVAILABLE: the ${s.toUpperCase()} list could not be read.`);
          else if (x.old) warnings.push(`OLD_PRICES: the ${s.toUpperCase()} prices were saved ${x.age_minutes} minutes ago; check the app before betting.`);
          if (x.no_report && x.players) warnings.push(`NO_INJURY_REPORT: no ${s.toUpperCase()} injury report was read, so none of its player lines is a best pick.`);
        }
        if (view.state !== "off") warnings.push("NOT_PROVEN: no Sports list has a proven edge yet. The best-pick bar returned +12% a bet on 286 player lines from Dec 3 to 19, 2026, the games it was found on, and -4% a bet (likely -17% to +9%) on 187 lines from Dec 20 to 26, games it had never seen. Do not say best picks make money; `record` is the real test.");
        if (view.record?.missing?.length) warnings.push(`RECORD_PARTIAL: the score could not be read for ${view.record.missing.map((s) => s.toUpperCase()).join(", ")}.`);
        const times = Object.values(view.sports).map((x) => x.saved_utc).filter(Boolean).sort();
        return done(ctx, "sports_all_picks", { page: "/?tab=sports-all-picks" }, null,
          { state: view.state, breakeven: view.breakeven, sports: view.sports, total_best: [...players, ...moneylines].filter((x) => x.best).length, total_players: players.length, total_moneylines: moneylines.length, best_rule: view.best_rule || null, record: view.record || null, players: players.slice(0, limit), moneylines: moneylines.slice(0, limit) }, warnings,
          ["PrizePicks has no price of its own: it needs 57.7% a pick on a 2-pick power play. `cents` is a Kalshi or Polymarket US asking price before the fee."],
          { noStatus: true, updatedAt: times[0] || null, maxItems: limit });
      },
    },
    {
      name: "sports_distribution",
      title: "Sports: probability ranges for a player or game",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: how volatile a player stat or a game is, as ranges. player_id + stat: `past` (last 5-50 games and season: mean, median, sd, CV, p10-p90, skew, boom / bust share), `swing` (steady / usual / swingy), `ladder` (his hit rate at each line with the model's and market's Over chance; `model_league_over` where his own width moved it), `model` (forecast percentiles and 50/80/90% ranges, each with how often it held on held-out games), `market` (the books' consensus landing spot with a width; `source` names it) and `compare`. game_id: margin, total and team-score ranges and the day's `moneyline` moves. `record: true`: both curves frozen before each game and graded after (Brier, log loss, range coverage). No new request, no AI. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT, player_id: ID, game_id: ID, stat: { type: "string", enum: STATS, description: "With player_id (required), or with record to keep one stat." },
          record: { type: "boolean", description: "The graded record instead of one player or game." },
          limit: { type: "integer", minimum: 0, maximum: 50, description: "With record: also the newest graded rows (default 0)." },
          starting: { type: "boolean", description: "NBA and soccer: whether he starts the next game, when known." },
        },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        const page = { page: `/?tab=sports-${args.sport}` };
        if (!distributionsOn(env)) return done(ctx, "sports_distribution", page, status, { sport: args.sport, state: "off" }, ["OFF: probability ranges are switched off (SPORTS_DISTRIBUTIONS)."]);
        const asked = [args.player_id, args.game_id, args.record ? "record" : null].filter(Boolean).length;
        if (asked !== 1) fail("INVALID_INPUT", "Pass one of: player_id (with stat), game_id, or record: true");
        const warnings = [];
        if (args.record) {
          const view = recordView(await loadDistributionRecord(ctx.sportsStore, args.sport), { stat: args.stat || null, limit: args.limit || 0 });
          const lines = view.summary?.all?.lines?.model?.lines || 0;
          if (view.state === "empty") warnings.push("NOT_GRADED_YET: no curves have been graded yet; the hourly scan freezes them before each game and the next data job grades them.");
          else if (lines < DIST_RECORD.verdictLines) warnings.push(`NO_VERDICT_YET: ${lines} of the ${DIST_RECORD.verdictLines} graded lines a verdict needs; early numbers swing a lot.`);
          return done(ctx, "sports_distribution", page, status, { sport: args.sport, ...view }, warnings, [], { updatedAt: view.generated_utc || null, maxString: 6000 });
        }
        const load = recordLoader(ctx.sportsStore);
        if (args.game_id) {
          const gv = viewOrFail(await guarded(g, () => leagueView("game", { store: ctx.sportsStore, sport: args.sport, query: { id: args.game_id }, now: ctx.now(), load })), fail, "game");
          const view = await gameDistributionView({ store: ctx.sportsStore, sport: args.sport, view: gv, env });
          if (!view.ranges) warnings.push(`NO_FORECAST: the team model has no forecast for this game (${gv.team_bets?.status || "not fitted"}), so there are no ranges.`);
          if (!view.moneyline) warnings.push("NO_LINE_HISTORY: no stored game lines for this game yet; the hourly scan writes them.");
          return done(ctx, "sports_distribution", page, status, view, warnings, ["Team ranges use one league-wide width a game: a team's own swing did not hold up from one half-season to the next."]);
        }
        if (!args.stat) fail("INVALID_INPUT", "Pass stat with player_id");
        const q = { id: String(args.player_id).toLowerCase(), ...(typeof args.starting === "boolean" ? { starting: args.starting ? "yes" : "no" } : {}) };
        const pv0 = viewOrFail(await guarded(g, () => leagueView("player", { store: ctx.sportsStore, sport: args.sport, query: q, now: ctx.now(), limit: CHART_LIMIT, load })), fail, "player");
        // The same injury-aware forecast the player page shows.
        const live = await nextGameAvailability({ store: ctx.sportsStore, sport: args.sport, view: pv0, now: ctx.now(), env, loadSources: ctx.loadPropSources || loadPropSources, load }).catch(() => ({ availability: null, absence: null }));
        const pv = live.absence ? viewOrFail(await guarded(g, () => leagueView("player", { store: ctx.sportsStore, sport: args.sport, query: q, now: ctx.now(), limit: CHART_LIMIT, absence: live.absence, load })), fail, "player") : pv0;
        const view = await playerDistributionView({ store: ctx.sportsStore, load, sport: args.sport, view: pv, stat: args.stat, now: ctx.now(), env });
        if (view.state === "unknown_stat") fail("INVALID_INPUT", `No ${args.stat} numbers for ${args.sport}; stats: ${(view.stats || []).join(", ")}`);
        if (live.availability) view.availability = live.availability;
        const r80 = view.model?.ranges?.r80;
        if (view.model && view.model.quality && view.model.quality !== "validated") warnings.push(`NOT_VALIDATED: the model's ${args.stat} forecasts are ${String(view.model.quality).replace("_", " ")} on held-out games.`);
        if (r80?.verdict && r80.verdict !== "about_right") warnings.push(`RANGE_${r80.verdict.toUpperCase()}: the 10th-90th range held ${Math.round(r80.held * 100)}% of the time on held-out games against the ${Math.round((r80.expected ?? r80.stated) * 100)}% the curve gave it, so read this one (curve chance ${Math.round(r80.chance * 100)}%) with that gap in mind.`);
        if (!view.model) warnings.push("NO_MODEL_CURVE: no forecast for his next game (no game scheduled, or the stat is not modeled).");
        if (view.next_game?.upcoming && !view.lines_stored) warnings.push("NO_LINES_STORED: no book or PrizePicks line for his next game is stored yet; the market curve needs one.");
        if (view.market?.source === "league") warnings.push(view.market.candidate_width
          ? `MARKET_WIDTH_LEAGUE: the market curve uses the league's usual spread at that number; the ${view.market.candidate_width.source === "books_fit" ? "fit across books' lines" : view.market.candidate_width.source + " ladder"} (sd ${view.market.candidate_width.sd}) is graded against it and replaces it for ${args.stat} only after scoring better on 300+ graded rows (record: width_check).`
          : "MARKET_WIDTH_LEAGUE: no ladder or books at different lines, so the market curve's width is the league's usual spread at that number.");
        if (view.swing?.tag === "swingy") warnings.push(`SWINGY: his last ${view.swing.games} games spread ${view.swing.ratio}x the usual for his average; the curves assume the usual.`);
        return done(ctx, "sports_distribution", page, status, view, warnings,
          // maxItems: the chart bins (up to 80) and the model's curve come back whole.
          ["Past spread describes what happened; only the model's ranges were tested on held-out games.", "Display only: nothing here changes a pick or a chance a pick uses."], { maxItems: 90, maxString: 6000 });
      },
    },
    {
      name: "sports_best_bets",
      title: "Sports: today's best bets and why",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the day's ranked summary per sport, each pick with plain reasons. Lists: `player` (PrizePicks lines led by the lowest of 3+ books' no-vig chance, plus points for line moves, the model, Kalshi ladders and form; one per player, two per game), `goblin` / `demon`, `book_prop` (a book's price vs the others' fair chance), `moneyline` (best price at books, Kalshi or Polymarket US after fees vs no-vig fair), `spread` / `total` (vs the books' consensus), `outlier_book` (one book far off the others, our model with them). Each pick has a tier, `grade` (A-F), `rank` and `rank_of`; `record` grades past picks by list, tier, grade and closing line. Also `weather`, `share_text` and `ai_note` (saved). No new PropLine request or AI call. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Game day (ET). Default today." },
          list: { type: "string", enum: ["player", "goblin", "demon", "book_prop", "moneyline", "spread", "total", "outlier_book"], description: "One list only. Default every list." },
          limit: { type: "integer", minimum: 1, maximum: 30, description: "Items per list. Default 10 (Goblins 5, Demons 3)." },
          fresh: FRESH,
          refresh_id: { type:"string", maxLength:36, description:"Continue a pending refresh. Repeat the original arguments with the returned refresh_id." },
        },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        const page = { page: `/?tab=sports-${args.sport}` };
        if (!bestBetsOn(env)) return done(ctx, "sports_best_bets", page, status, { sport: args.sport, state: "off" }, ["OFF: the best-bets summary is switched off (SPORTS_BEST_BETS)."]);
        // The props scan's saved copy (lib/sports/mcp-slate.mjs): today at the
        // default list sizes while no game it ranked has started.
        const saved = await fromSavedSlate(ctx, args.sport, args.fresh, (rec, now) => bestBetsFromSlate(rec, { now, date: args.date || null, limit: args.limit || null }));
        if (!saved && ctx.background) return ctx.background();
        const load = ctx.loadPropSources || loadPropSources;
        let injuries = null;
        if (saved) injuries = { state: saved.data.injuries };
        else try { injuries = (await load({ sport: args.sport, now: ctx.now(), env, parts: ["injuries"] }))?.injuries || null; } catch { injuries = null; }
        const view = saved?.data || await bestBetsView({ load: recordLoader(ctx.sportsStore), store: ctx.sportsStore, sport: args.sport, date: args.date || null, now: ctx.now(), env, injuries,
          limits: args.limit ? { players: args.limit, goblins: args.limit, demons: args.limit, bookProps: args.limit, outliers: args.limit } : {} });
        const limit = args.limit || 10;
        const lists = Object.fromEntries(Object.entries(view.lists || {}).filter(([k]) => !args.list || k === args.list).map(([k, v]) => [k, v.slice(0, limit)]));
        const warnings = saved ? [saved.warning] : [];
        if (view.line_history !== "ok") warnings.push(`NO_LINE_HISTORY: no lines are stored for ${args.sport.toUpperCase()} on ${view.date} yet; the hourly scan writes them (9:37 AM-11:37 PM ET).`);
        if (!injuries || injuries.state !== "ok") warnings.push("NO_INJURY_REPORT: the injury report could not be read; Out players may still be listed.");
        if (view.venues && !view.venues.fresh) warnings.push("VENUE_STALE: the Kalshi / Polymarket prices are over 2 hours old and are left out of the ranking.");
        const wxBets = Object.values(lists).flat().filter((b) => b.weather);
        if (wxBets.length) warnings.push(`WEATHER: ${wxBets.length} listed bet${wxBets.length === 1 ? "" : "s"} in outdoor games with weather worth a look (${[...new Set(wxBets.map((b) => (b.matchup || b.game_id) + ": " + b.weather.text))].slice(0, 4).join("; ")}); each carries \`weather\`. Context only: no rank changes. See sports_weather.`);
        if (view.record?.edge !== "proven") warnings.push(`NO_PROVEN_EDGE: the "clears break-even" PrizePicks lines ${view.record?.edge === "ahead" ? `are ahead so far, but luck alone can do that before ${BEST_BETS.verdictMin} graded picks` : `have not won above 57.7% over ${BEST_BETS.verdictMin}+ graded picks yet`}${view.record?.outlier_book?.edge === "proven" ? "" : ", and the outlier-book bets have no verdict either"}. Treat this as research, not a reason to bet more.`);
        return done(ctx, "sports_best_bets", page, status, { ...view, lists, share_text: bestBetsText(view), ...(saved ? { served_from: saved.served } : {}) }, warnings,
          ["Prices are the newest each book had at the last hourly scan; check your app before acting.", "A chance is the books' own (margin removed), not ours; the model only adds or removes a point.", ...(view.ai_notes?.attached ? ["ai_note: " + AI_NOTE_LABEL] : [])],
          { updatedAt: view.generated_utc || null, maxItems: 30, maxString: 6000 });
      },
    },
  ];
}
