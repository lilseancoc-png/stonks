// lib/mcp/alpaca-tools.mjs — Alpaca data on the MCP (2026-12-10).
//
// Same rules as every MCP tool: read-only, zero AI calls, no live request.
// All three are Owner-only and read the files the build writes from
// Alpaca's free market data API (lib/alpaca/):
//   get_news_archive        every story Alpaca carried on the covered stocks
//                           since 2026-04-29, by stock, date range or words,
//                           with the full text on request
//   get_market_movers       the whole US market's most active stocks and
//                           biggest movers, and the busy names outside our
//                           coverage
//   get_corporate_actions   splits, dividends, spin-offs, mergers and name
//                           changes on the covered stocks
import { newsDayKey, addDays, etDateOf, NEWS_ARCHIVE_START } from "../alpaca/news.mjs";
import { ALPACA_STATE_KEY, alpacaSummary } from "../alpaca/index.mjs";
import { moversView, corpActionsFor, corpActionNote, MOVERS_MIN_PRICE } from "../alpaca/market.mjs";

const OWNER = "owner";
const DATE_RE = "^\\d{4}-\\d{2}-\\d{2}$";
const MAX_DAYS = 31;
const FULL_TEXT_MAX = 12;
const LIMITS = [
  "From Alpaca's free market data API, read on each site build (news and movers every build, corporate actions once a day). Not live.",
  "Alpaca's news on the free plan comes from one feed (fiscal.ai at the time of writing); its archive starts 2026-04-29. The site keeps every story on the covered stocks from then on.",
  "Research data, not advice. Nothing here places an order.",
];
const wordsOf = (q) => String(q || "").toLowerCase().split(/[^a-z0-9.$%+-]+/).filter((w) => w.length >= 2).slice(0, 8);

function stateWarnings(st) {
  const w = [];
  if (!st) return ["DATA_UNAVAILABLE: no Alpaca file yet; it appears after the first build with the Alpaca key."];
  return w;
}

export function alpacaTools({ fail, envelope, boundedJson, readKey, normSymbol, coveredSymbol = null, universe = null }) {
  const readState = async (ctx) => {
    try { return (await readKey(ctx, ALPACA_STATE_KEY)).payload; } catch (err) {
      if (err?.code === "FORBIDDEN") throw err;
      return null;
    }
  };
  // Only covered stocks are archived; coveredSymbol says so plainly.
  const symOf = (raw) => {
    if (!raw) return null;
    if (coveredSymbol) return coveredSymbol(raw);
    return normSymbol ? normSymbol(raw) : String(raw).toUpperCase();
  };
  const coveredList = () => (universe ? [...universe] : []);
  const today = (ctx) => etDateOf(typeof ctx.now === "function" ? ctx.now() : Date.now());

  return [
    {
      name: "get_news_archive",
      title: "Company news archive (Alpaca)",
      audience: OWNER,
      description:
        "Every news story Alpaca carried on the site's covered stocks, saved one file per day since 2026-04-29 (about 100-250 stories a trading day, a few hundred words each): headline, time, source, link, the tickers it names and, on request, the full text. Filter by `symbol`, a date range (`from` / `to`, YYYY-MM-DD, at most 31 days; default the last 3 days) and `query` (words that must all appear in the headline or text). `id` returns one story with its full text. Newest first. `full_text` adds the text to up to 12 stories. Owner only.",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", maxLength: 10, description: "A covered ticker (AAPL). Alphabet's stories are under GOOGL." },
          from: { type: "string", pattern: DATE_RE, description: "First day (ET), on or after 2026-04-29." },
          to: { type: "string", pattern: DATE_RE, description: "Last day (ET). Default today." },
          query: { type: "string", maxLength: 120, description: "Words that must all appear in the headline or the text." },
          id: { type: "integer", minimum: 1, description: "One story id from an earlier result; give `date` too if it is not in the last 3 days." },
          date: { type: "string", pattern: DATE_RE, description: "With `id`: the day the story was published." },
          full_text: { type: "boolean", description: "Add each story's text (up to 12 stories)." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Stories (default 30)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const st = await readState(ctx);
        const warnings = stateWarnings(st);
        const sum = st ? alpacaSummary(st) : null;
        const to = args.to || today(ctx);
        let from = args.from || addDays(to, -2);
        if (args.id && args.date) from = args.date;
        const last = args.id && args.date ? args.date : to;
        if (from > last) fail("BAD_REQUEST", "`from` is after `to`.");
        if (from < NEWS_ARCHIVE_START) { from = NEWS_ARCHIVE_START; warnings.push(`ARCHIVE_START: Alpaca's archive starts ${NEWS_ARCHIVE_START}; earlier days have no stories.`); }
        const days = [];
        for (let d = from; d <= last && days.length < MAX_DAYS; d = addDays(d, 1)) days.push(d);
        if (days.length >= MAX_DAYS && addDays(from, MAX_DAYS - 1) < last) warnings.push(`RANGE_CUT: at most ${MAX_DAYS} days a call; read ${days[0]} to ${days[days.length - 1]}.`);
        const sym = symOf(args.symbol);
        const words = wordsOf(args.query);
        const missing = [], partial = [];
        let stories = [];
        // Day files are read eight at a time (a 31-day range is about 6 MB).
        const docs = new Map();
        for (let i = 0; i < days.length; i += 8) {
          const part = days.slice(i, i + 8);
          const got = await Promise.all(part.map(async (d) => {
            try { return (await readKey(ctx, newsDayKey(d))).payload; } catch (err) {
              if (err?.code === "FORBIDDEN") throw err;
              return null;
            }
          }));
          part.forEach((d, j) => docs.set(d, got[j]));
        }
        for (const d of days) {
          const doc = docs.get(d);
          if (!doc || !Array.isArray(doc.articles)) { missing.push(d); continue; }
          if (doc.complete !== true && d < today(ctx)) partial.push(d);
          for (const a of doc.articles) {
            if (args.id && a.id !== args.id) continue;
            if (sym && !(a.sym || []).includes(sym)) continue;
            if (words.length) {
              const hay = `${a.h || ""} ${a.s || ""} ${a.body || ""}`.toLowerCase();
              if (!words.every((w) => hay.includes(w))) continue;
            }
            stories.push(a);
          }
        }
        // A day with no file: before the backfill reached it, or no story.
        if (missing.length) {
          const bf = sum?.news?.backfill;
          const notYet = bf?.oldest ? missing.filter((d) => d < bf.oldest) : missing;
          if (notYet.length) warnings.push(`NOT_BACKFILLED: ${notYet.length} day(s) not read yet (${notYet.slice(0, 4).join(", ")}${notYet.length > 4 ? ", …" : ""}); the backfill fills about two weeks of days a build${bf?.oldest ? `, now back to ${bf.oldest}` : ""}.`);
          const none = missing.length - notYet.length;
          if (none) warnings.push(`NO_FILE: ${none} day(s) in range have no saved stories (often a weekend or a day the feed had nothing on the covered stocks).`);
        }
        if (partial.length) warnings.push(`PARTIAL_DAY: ${partial.slice(0, 4).join(", ")} ${partial.length === 1 ? "was" : "were"} read in pieces and may miss stories; the backfill re-reads such days whole.`);
        if (sum?.news?.stale) warnings.push("STALE: the last build could not read Alpaca's news; this is the saved archive.");
        stories.sort((a, b) => b.t.localeCompare(a.t) || b.id - a.id);
        if (args.id && !stories.length) fail("NOT_FOUND", `No story ${args.id}${args.date ? ` on ${args.date}` : " in the last 3 days"}. Give the day it was published as \`date\`.`);
        const limit = Math.min(Number(args.limit) || 30, 100);
        const total = stories.length;
        const withText = args.id ? 1 : args.full_text ? FULL_TEXT_MAX : 0;
        const rows = stories.slice(0, limit).map((a, i) => ({
          id: a.id, time: a.t, ...(a.u ? { updated: a.u } : {}), headline: a.h,
          ...(a.s ? { summary: a.s } : {}),
          ...(i < withText && a.body ? { text: a.body } : {}),
          source: a.src || null, url: a.url || null, symbols: a.sym || [], ...(a.oth?.length ? { other_tickers: a.oth } : {}),
        }));
        if (args.full_text && total > FULL_TEXT_MAX && limit > FULL_TEXT_MAX) warnings.push(`TEXT_CAPPED: full text on the newest ${FULL_TEXT_MAX} stories only; ask for one with \`id\`.`);
        const bySymbol = {};
        for (const a of stories) for (const s of a.sym || []) bySymbol[s] = (bySymbol[s] || 0) + 1;
        const results = {
          range: { from: days[0], to: days[days.length - 1] }, symbol: sym, query: args.query || null,
          stories_found: total, more: Math.max(0, total - rows.length),
          by_symbol: sym ? undefined : Object.fromEntries(Object.entries(bySymbol).sort((a, b) => b[1] - a[1]).slice(0, 20)),
          archive: sum ? { last_read: sum.news.lastOkAt, backfilled_to: sum.news.backfill?.oldest || null, backfill_done: !!sum.news.backfill?.done } : null,
          stories: rows,
        };
        const bounded = boundedJson(results, { maxItems: 100 });
        if (bounded.reduced) warnings.push("TRIMMED: long lists were shortened; narrow with symbol, from / to, query or limit.");
        return envelope(ctx, { tool: "get_news_archive", source: { key: "alpaca-news-<date>.json", page: null }, payload: { builtAtIso: sum?.news?.lastOkAt || null }, owner: true, warnings, limitations: LIMITS, results: bounded.value });
      },
    },
    {
      name: "get_market_movers",
      title: "Market movers (Alpaca)",
      audience: OWNER,
      description:
        `The whole US stock market at the last site build, from Alpaca's screeners: the 50 most active stocks by share volume (covered ones marked), the biggest gainers and losers priced $${MOVERS_MIN_PRICE} and up, and the stocks outside the site's coverage that keep showing up among the most active (days of the last 20). \`raw\` adds the full gainer and loser lists, which are mostly penny stocks. Owner only.`,
      inputSchema: {
        type: "object",
        properties: { raw: { type: "boolean", description: "Add the unfiltered gainer and loser lists." } },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const st = await readState(ctx);
        const warnings = stateWarnings(st);
        if (!st?.movers?.snap) fail("DATA_UNAVAILABLE", "No market movers saved yet. They appear after the next build with the Alpaca key.");
        if (st.movers.stale) warnings.push("STALE: the last build could not read Alpaca's screeners; this is the last saved list.");
        const covered = (st.movers.snap.actives || []).filter((r) => r.cov).map((r) => r.s);
        const view = moversView(st, coveredList());
        const snap = st.movers.snap;
        const results = {
          as_of: snap.at, alpaca_updated: snap.lastUpdated || null,
          most_active: snap.actives.map((r) => ({ symbol: r.s, volume: r.v, trades: r.n, covered: !!r.cov })),
          covered_among_most_active: covered,
          gainers: view.gainers5.map((r) => ({ symbol: r.s, price: r.p, change_pct: r.pct, covered: !!r.cov })),
          losers: view.losers5.map((r) => ({ symbol: r.s, price: r.p, change_pct: r.pct, covered: !!r.cov })),
          busy_outside_coverage: view.repeatActives.map((r) => ({ symbol: r.s, days_most_active: r.days, of_days: r.of })),
          days_kept: (st.movers.history || []).length,
          ...(args.raw ? { gainers_all: snap.gainers, losers_all: snap.losers } : {}),
        };
        if ((st.movers.history || []).length < 5) warnings.push("SHORT_HISTORY: fewer than 5 days saved; the busy-outside-coverage list fills in over the coming weeks.");
        const bounded = boundedJson(results, { maxItems: 60 });
        return envelope(ctx, { tool: "get_market_movers", source: { key: ALPACA_STATE_KEY, page: null }, payload: { builtAtIso: snap.at }, owner: true, warnings, limitations: LIMITS, results: bounded.value });
      },
    },
    {
      name: "get_corporate_actions",
      title: "Corporate actions (Alpaca)",
      audience: OWNER,
      description:
        "Splits, reverse splits, dividends (cash and stock), spin-offs, cash and stock mergers and ticker changes on the site's covered stocks, from 30 days back to 90 days ahead, each with its dates (ex, record, payable, effective), its terms and one line on what it means for a holder. Upcoming ones first, then the newest past ones. Filter by `symbol`, `type` or a date range (`from` / `to`). `dividends: false` leaves plain cash dividends out. Owner only.",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", maxLength: 10 },
          type: { type: "string", enum: ["forward_split", "reverse_split", "unit_split", "cash_dividend", "stock_dividend", "spin_off", "cash_merger", "stock_merger", "stock_and_cash_merger", "name_change", "redemption", "worthless_removal", "rights_distribution"] },
          from: { type: "string", pattern: DATE_RE },
          to: { type: "string", pattern: DATE_RE },
          dividends: { type: "boolean", description: "Include plain cash dividends (default true)." },
          limit: { type: "integer", minimum: 1, maximum: 200, description: "Rows (default 60)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const st = await readState(ctx);
        const warnings = stateWarnings(st);
        if (!st?.corp?.date) fail("DATA_UNAVAILABLE", "No corporate actions saved yet. They appear after the next build with the Alpaca key.");
        if (st.corp.stale) warnings.push("STALE: the last daily read failed; this is the last saved list.");
        const sym = symOf(args.symbol);
        const all = (st.corp.items || []).map((a) => a.symbol);
        let list = corpActionsFor(st, sym ? [sym] : [...new Set(all)], { from: args.from, to: args.to, dividends: args.dividends !== false });
        if (args.type) list = list.filter((a) => a.type === args.type);
        const limit = Math.min(Number(args.limit) || 60, 200);
        const t = today(ctx);
        // What is coming first, nearest date first, then the newest past ones,
        // so a short list never drops the actions still ahead (fixed
        // 2026-12-26: the list ran oldest first).
        list = [...list.filter((a) => a.date >= t), ...list.filter((a) => !(a.date >= t)).reverse()];
        const rows = list.slice(0, limit).map((a) => ({
          symbol: a.symbol, type: a.type, date: a.date, ex_date: a.ex, record_date: a.record, payable_date: a.pay, effective_date: a.effective,
          ...(a.oldRate != null ? { old_rate: a.oldRate, new_rate: a.newRate } : {}),
          ...(a.rate != null ? { rate: a.rate } : {}), ...(a.special ? { special: true } : {}),
          ...(a.newSymbol ? { new_symbol: a.newSymbol } : {}), ...(a.role ? { role: a.role } : {}),
          ...(a.acquirer ? { acquirer: a.acquirer } : {}), ...(a.target ? { target: a.target } : {}),
          ...(a.cashRate != null ? { cash_per_share: a.cashRate } : {}),
          upcoming: a.date >= t, note: a.note || corpActionNote(a),
        }));
        const byType = {};
        for (const a of list) byType[a.type] = (byType[a.type] || 0) + 1;
        const results = { read_on: st.corp.date, window: "30 days back to 90 days ahead of the read", found: list.length, more: Math.max(0, list.length - rows.length), by_type: byType, actions: rows };
        const bounded = boundedJson(results, { maxItems: 200 });
        return envelope(ctx, { tool: "get_corporate_actions", source: { key: ALPACA_STATE_KEY, page: null }, payload: { builtAtIso: st.corp.lastOkAt || null }, owner: true, warnings, limitations: LIMITS, results: bounded.value });
      },
    },
  ];
}
