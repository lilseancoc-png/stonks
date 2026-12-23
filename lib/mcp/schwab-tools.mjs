// lib/mcp/schwab-tools.mjs — live Schwab data on the Mingstreet MCP
// (2026-12-13, owner: "Make sure we use everything we get from the Schwab API
// hookup onto Mingstreet. Also it's MCP compatible too").
//
// Owner only. Each call reads Schwab live with the Owner's stored sign-in
// (lib/schwab.mjs, good for 7 days; /api/auth/schwab-login renews it):
//
//   schwab_quotes          real-time quotes for up to 50 symbols
//   schwab_option_chain    one stock's option chain for a date range
//   schwab_price_history   candles: intraday minutes to 20 years of days
//   schwab_market          index movers and market hours
//   schwab_fundamentals    a company's fundamentals (ratios, margins, dividend)
//   schwab_account         balances and positions of every account
//   schwab_orders          order history (read only)
//   schwab_transactions    trades, dividends, transfers (read only)
//
// Read-only: no tool can place, change or cancel an order. Account numbers
// show as their last four digits. Owner Settings: MCP_SCHWAB_LIVE turns off
// the market tools, MCP_SCHWAB_ACCOUNT the three account tools. No AI call.
import { liveSchwabClient, schwabSignerId, canonicalSymbol, schwabChainContracts, SCHWAB_MOVER_INDEXES, SCHWAB_TXN_TYPES, SCHWAB_ORDER_STATUSES } from "../schwab.mjs";

const OWNER = "owner";
const DAY_MS = 86_400_000;
const isOff = (v) => ["0", "off", "false", "no"].includes(String(v ?? "").trim().toLowerCase());
const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const READ_ONLY = "Read-only Schwab data for the Owner. Nothing can be placed, changed or cancelled from Mingstreet.";
const HISTORY_PRESETS = {
  "1d-1min": { periodType: "day", period: 1, frequencyType: "minute", frequency: 1 },
  "5d-5min": { periodType: "day", period: 5, frequencyType: "minute", frequency: 5 },
  "10d-30min": { periodType: "day", period: 10, frequencyType: "minute", frequency: 30 },
  "1m-daily": { periodType: "month", period: 1, frequencyType: "daily", frequency: 1 },
  "6m-daily": { periodType: "month", period: 6, frequencyType: "daily", frequency: 1 },
  "1y-daily": { periodType: "year", period: 1, frequencyType: "daily", frequency: 1 },
  "5y-weekly": { periodType: "year", period: 5, frequencyType: "weekly", frequency: 1 },
  "20y-monthly": { periodType: "year", period: 20, frequencyType: "monthly", frequency: 1 },
};
const MAX_CANDLES = 400;

// A real calendar day (2026-13-99 passes the pattern but is not one).
const realDay = (s) => ISO_DAY.test(s) && new Date(`${s}T12:00:00Z`).toISOString?.().slice(0, 10) === s;
const isRealDay = (s) => { try { return realDay(String(s)); } catch { return false; } };
// Today in New York (the market's day), not UTC.
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const UNITS = "Units: prices in dollars; IV as a decimal (0.25 = 25%); delta per share; gamma per $1 move; theta in dollars per share per day; vega in dollars per share per 1 point of IV.";
const FUNDAMENTAL_UNITS = "Margins, returns, growth, dividend yield and short interest to float are in percent as Schwab sends them (46.2 = 46.2%); market cap and shares in millions as Schwab sends them.";
// Every result stays under the MCP's usual size limit.
const MAX_ITEMS = 200;
// The option chain leaves whole expiries out to stay under this (the MCP's
// 48 KB cap less room for the rest of the answer).
const CHAIN_FIT_BYTES = 40 * 1024;

export function schwabTools({ fail, envelope, ToolError, boundedJson = null, clientFor = null }) {
  const ownerOnly = (ctx) => { if (!ctx.principal?.owner) fail("FORBIDDEN", "Owner sign-in required"); };
  const nowOf = (ctx) => (typeof ctx.now === "function" ? ctx.now() : Date.now());
  const symbolOf = (raw) => {
    const s = String(raw ?? "").trim().toUpperCase();
    // The site's spelling (BRK.B and BRK/B become BRK-B), so lookups match
    // the rows the client returns.
    const out = canonicalSymbol(s);
    if (!out) fail("INVALID_INPUT", `${s.slice(0, 12) || "That"} is not a symbol Schwab can quote`);
    return out;
  };
  const dayArg = (v, name) => {
    if (v == null || v === "") return null;
    if (!isRealDay(v)) fail("INVALID_INPUT", `\`${name}\` is not a real date (YYYY-MM-DD)`);
    return v;
  };
  // A live client, or a clear error the Owner can act on.
  async function client(ctx, { accounts = false, maxCalls = 4 } = {}) {
    const off = accounts ? isOff(process.env.MCP_SCHWAB_ACCOUNT) : isOff(process.env.MCP_SCHWAB_LIVE);
    if (off) fail("FEATURE_OFF", `Schwab ${accounts ? "account" : "live"} tools are switched off in Owner Settings (Live site).`);
    // The MCP server hands tools a reader of the sign-in record alone
    // (ctx.schwabStore), never the read-write store.
    const got = clientFor ? await clientFor({ accounts, maxCalls, now: () => nowOf(ctx) }) : await liveSchwabClient({ accounts, maxCalls, now: () => nowOf(ctx), store: ctx.schwabStore || null });
    if (!got.client) {
      if (got.why === "no app key") fail("DATA_UNAVAILABLE", "Schwab is not set up: SCHWAB_APP_KEY and SCHWAB_APP_SECRET are not in Vercel yet.");
      if (got.why === "store unreadable") fail("DATA_UNAVAILABLE", "The private store could not be read, so the Schwab sign-in is not available.");
      if (got.why === "unreadable" || got.why === "other-app") fail("DATA_UNAVAILABLE", "The stored Schwab sign-in was made with a different Schwab app key or secret. Open /api/auth/schwab-login on mingstreet.app to sign in again.");
      fail("DATA_UNAVAILABLE", "The Owner's Schwab sign-in is missing or ran out (Schwab limits it to 7 days). Open /api/auth/schwab-login on mingstreet.app to sign in again.");
    }
    // Account reads: only the Owner who signed in to Schwab (the record's
    // signer), never another Owner or the shared owner key.
    if (accounts && (!got.signer || schwabSignerId(ctx.principal?.sub) !== got.signer)) {
      fail("FORBIDDEN", "Schwab account data is shown only to the Owner who signed in to Schwab. Market tools stay open to every Owner.");
    }
    return got;
  }
  const signWarn = (status) => (status?.state === "expiring" ? [`SCHWAB_SIGN_IN_EXPIRING: the Schwab sign-in runs out at ${status.expiresAt}; sign in again at /api/auth/schwab-login.`] : []);
  // Schwab answered with an error: one line, no detail beyond the code.
  const callFailed = (err) => {
    if (err instanceof ToolError) throw err;
    const code = String(err?.code || "error");
    if (code === "SIGN_IN_EXPIRED") fail("DATA_UNAVAILABLE", "Schwab refused the stored sign-in (it ran out or was revoked). Open /api/auth/schwab-login on mingstreet.app to sign in again.");
    if (code === "ACCOUNT") fail("INVALID_INPUT", "No Schwab account ends in those four digits.");
    fail("UPSTREAM_ERROR", `Schwab did not answer this request (${code}).`);
  };
  const out = (ctx, tool, results, warnings = [], limitations = [], maxItems = MAX_ITEMS) => {
    let value = results;
    if (typeof boundedJson === "function") {
      const b = boundedJson(results, { maxItems });
      value = b.value;
      if (b.reduced) warnings = [...warnings, "TRIMMED: the answer was too long and lists were shortened; narrow it (fewer symbols, strikes, days or a status)."];
    }
    return envelope(ctx, {
      tool, source: { provider: "Charles Schwab API", live: true }, payload: null, owner: true, warnings,
      limitations: ["Live Schwab data, read when you asked.", READ_ONLY, ...limitations], results: value,
    });
  };

  return [
    {
      name: "schwab_quotes",
      title: "Schwab real-time quotes",
      audience: OWNER,
      description: "Live real-time quotes from Schwab for up to 50 stocks, funds or indexes ($SPX, $COMPX, $DJI, $VIX): bid, ask, last, mark, change (dollars), changePct (percent, 1.06 = 1.06%), volume, day range, 52-week range, quote time. Any US symbol, not only covered names. Owner only; uses the Owner's Schwab sign-in.",
      inputSchema: { type: "object", properties: { symbols: { type: "array", items: { type: "string", maxLength: 12 }, minItems: 1, maxItems: 50 } }, required: ["symbols"], additionalProperties: false },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const list = [...new Set((Array.isArray(args.symbols) ? args.symbols : []).map(symbolOf))];
        if (!list.length) fail("INVALID_INPUT", "Give 1-50 symbols");
        const { client: c, status } = await client(ctx, { maxCalls: 3 });
        let read;
        try { read = await c.quotes(list); } catch (err) { callFailed(err); }
        if (!Object.keys(read.rows).length && read.errors.length) callFailed({ code: "NO_ANSWER" });
        const missing = list.filter((s) => !read.rows[s]);
        const quotes = list.filter((s) => read.rows[s]).map((s) => ({ ...read.rows[s], symbol: s }));
        return out(ctx, "schwab_quotes", { quotes }, [...signWarn(status), ...(missing.length ? [`NOT_QUOTED: Schwab returned nothing for ${missing.join(", ")}.`] : [])]);
      },
    },
    {
      name: "schwab_option_chain",
      title: "Schwab option chain (live)",
      audience: OWNER,
      description: "One stock's live option chain from Schwab with greeks: bid, ask, last, mark, IV (decimal), open interest, volume, delta, gamma, theta, vega (per share), theoretical value, shares per contract and an adjusted-contract flag, and quote time per contract. `from` / `to` pick expiries (YYYY-MM-DD; default the next 45 days), `side` call / put / both, `strikes` the number of strikes around the money (default 10), `expiries` how many expiries (default 4, at most 8). Calls and puts come as separate lists per expiry; if the answer is too long, later expiries are left out and a warning names them. With `expirations_only`, lists the expiry dates instead. Owner only.",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", maxLength: 12 },
          from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          side: { type: "string", enum: ["call", "put", "both"] },
          strikes: { type: "integer", minimum: 1, maximum: 40 },
          expiries: { type: "integer", minimum: 1, maximum: 8 },
          expirations_only: { type: "boolean" },
        },
        required: ["symbol"], additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const sym = symbolOf(args.symbol);
        const { client: c, status } = await client(ctx, { maxCalls: 3 });
        if (args.expirations_only) {
          let list; try { list = await c.expirationChain(sym); } catch (err) { callFailed(err); }
          return out(ctx, "schwab_option_chain", { symbol: sym, expirations: list.slice(0, 60) }, signWarn(status));
        }
        const today = etDay(nowOf(ctx));
        const from = dayArg(args.from, "from") || today;
        const to = dayArg(args.to, "to") || new Date(Date.parse(`${from}T12:00:00Z`) + 45 * DAY_MS).toISOString().slice(0, 10);
        if (to < from) fail("INVALID_INPUT", "`to` is before `from`");
        let body;
        try { body = await c.chain(sym, { side: args.side && args.side !== "both" ? args.side : null, from, to, strikeCount: args.strikes || 10 }); } catch (err) { callFailed(err); }
        const contracts = schwabChainContracts(body);
        const byExp = {};
        for (const k of contracts) (byExp[k.expiry] ||= []).push(k);
        const all = Object.keys(byExp).sort();
        let exps = all.slice(0, Math.min(8, Math.max(1, Math.floor(Number(args.expiries) || 4))));
        const warnings = [...signWarn(status)];
        // Calls and puts in their own lists, each by strike, so a long answer
        // never keeps one side and drops the other (audit round 2). Whole
        // expiries are left out, latest first, until the answer fits.
        const byStrike = (a, b) => a.strike - b.strike;
        const u = body?.underlying || {};
        // When one expiry alone is too long, keep the strikes nearest the
        // stock price on each side (audit round 3), not the lowest ones.
        let keep = Infinity;
        const strikesOf = (list) => [...new Set(list.map((k) => k.strike))];
        const spot = num(u.last) ?? num(body?.underlyingPrice) ?? (() => { const st = strikesOf(contracts).sort((a, b) => a - b); return st[Math.floor(st.length / 2)]; })();
        const near = (list) => {
          if (!Number.isFinite(keep)) return list;
          const ok = new Set(strikesOf(list).sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot) || a - b).slice(0, keep));
          return list.filter((k) => ok.has(k.strike));
        };
        const exp = (e) => ({ expiry: e, calls: near(byExp[e].filter((k) => k.side === "call")).sort(byStrike), puts: near(byExp[e].filter((k) => k.side === "put")).sort(byStrike) });
        const size = () => Buffer.byteLength(JSON.stringify(exps.map(exp)));
        while (exps.length > 1 && size() > CHAIN_FIT_BYTES) exps = exps.slice(0, -1);
        if (all.length > exps.length) warnings.push(`TRIMMED: showing ${exps.length} of ${all.length} expiries (through ${exps[exps.length - 1]}); later ones (from ${all[exps.length]}) were left out. Ask with \`from\` / \`to\` or fewer \`strikes\` for them.`);
        if (exps.length && size() > CHAIN_FIT_BYTES) {
          const total = strikesOf(byExp[exps[0]]).length;
          keep = total;
          while (keep > 1 && size() > CHAIN_FIT_BYTES) keep--;
          warnings.push(`TRIMMED_STRIKES: ${exps[0]} has ${total} strikes; showing the ${keep} nearest the stock price (${spot}) on each side. Ask with fewer \`strikes\` for a full list.`);
        }
        return out(ctx, "schwab_option_chain", {
          symbol: sym, underlying: { last: num(u.last) ?? num(body?.underlyingPrice), bid: num(u.bid), ask: num(u.ask), change_pct: num(u.percentChange) },
          expiries: exps.map(exp),
        }, warnings, [UNITS]);
      },
    },
    {
      name: "schwab_price_history",
      title: "Schwab price history",
      audience: OWNER,
      description: `Candles (open, high, low, close, volume) from Schwab for one symbol. \`range\` picks the span and bar size: ${Object.keys(HISTORY_PRESETS).join(", ")} (default 5d-5min). \`extended\` adds pre- and post-market bars to intraday ranges. At most ${MAX_CANDLES} bars, the most recent. Owner only.`,
      inputSchema: { type: "object", properties: { symbol: { type: "string", maxLength: 12 }, range: { type: "string", enum: Object.keys(HISTORY_PRESETS) }, extended: { type: "boolean" } }, required: ["symbol"], additionalProperties: false },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const sym = symbolOf(args.symbol);
        const range = HISTORY_PRESETS[args.range] ? args.range : "5d-5min";
        const { client: c, status } = await client(ctx, { maxCalls: 3 });
        let candles;
        try { candles = await c.priceHistory(sym, { ...HISTORY_PRESETS[range], extended: !!args.extended && HISTORY_PRESETS[range].frequencyType === "minute" }); } catch (err) { callFailed(err); }
        const warnings = [...signWarn(status)];
        if (candles.length > MAX_CANDLES) warnings.push(`TRIMMED: the last ${MAX_CANDLES} of ${candles.length} bars.`);
        return out(ctx, "schwab_price_history", { symbol: sym, range, bars: candles.slice(-MAX_CANDLES) }, warnings, [], MAX_CANDLES);
      },
    },
    {
      name: "schwab_market",
      title: "Schwab movers and market hours",
      audience: OWNER,
      description: "Live from Schwab: the 10 biggest gainers, losers or most active names of the S&P 500 ($SPX), Nasdaq ($COMPX) or Dow ($DJI), and the equity and option market hours for a day (default today). Owner only.",
      inputSchema: {
        type: "object",
        properties: { index: { type: "string", enum: SCHWAB_MOVER_INDEXES }, sort: { type: "string", enum: ["gainers", "losers", "volume"] }, hours_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } },
        additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const index = SCHWAB_MOVER_INDEXES.includes(args.index) ? args.index : "$SPX";
        const sort = { gainers: "PERCENT_CHANGE_UP", losers: "PERCENT_CHANGE_DOWN", volume: "VOLUME" }[args.sort] || "PERCENT_CHANGE_UP";
        const { client: c, status } = await client(ctx, { maxCalls: 4 });
        let movers, hours;
        const hoursDate = dayArg(args.hours_date, "hours_date");
        try { movers = await c.movers(index, sort); hours = await c.marketHours(hoursDate); } catch (err) { callFailed(err); }
        return out(ctx, "schwab_market", { index, sort: args.sort || "gainers", movers, market_hours: hours }, signWarn(status));
      },
    },
    {
      name: "schwab_fundamentals",
      title: "Schwab company fundamentals",
      audience: OWNER,
      description: "A company's fundamentals from Schwab: P/E, PEG, P/B, margins, returns, debt to equity, EPS and revenue growth, dividend yield and dates, beta, market cap, shares, 52-week range, average volume, short interest to float and days to cover, and the next earnings date when Schwab has it. Owner only.",
      inputSchema: { type: "object", properties: { symbol: { type: "string", maxLength: 12 } }, required: ["symbol"], additionalProperties: false },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const sym = symbolOf(args.symbol);
        const { client: c, status } = await client(ctx, { maxCalls: 3 });
        let list; try { list = await c.instrument(sym, "fundamental"); } catch (err) { callFailed(err); }
        if (!list.length) fail("DATA_UNAVAILABLE", `Schwab has no fundamentals for ${sym}.`);
        return out(ctx, "schwab_fundamentals", list[0], signWarn(status), [FUNDAMENTAL_UNITS]);
      },
    },
    {
      name: "schwab_account",
      title: "Schwab balances and positions",
      audience: OWNER,
      description: "The Owner's real Schwab accounts, live: each account (last four digits only) with its type, liquidation value, cash, buying power, market values, margin and every position (symbol, quantity long or short, average price, market value, today's P/L, open P/L; options with expiry, strike and call or put). Read only. Only the Owner who signed in to Schwab.",
      inputSchema: { type: "object", properties: { positions: { type: "boolean", description: "Include positions (default true)." } }, additionalProperties: false },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const { client: c, status } = await client(ctx, { accounts: true, maxCalls: 4 });
        let list; try { list = await c.accountsList({ positions: args.positions !== false }); } catch (err) { callFailed(err); }
        return out(ctx, "schwab_account", { accounts: list }, signWarn(status), ["Account numbers are shown as their last four digits."]);
      },
    },
    {
      name: "schwab_orders",
      title: "Schwab order history",
      audience: OWNER,
      description: "The Owner's Schwab orders entered in the last `days` (1-60, default 7), newest first: status, type, price, quantity filled, legs and fills. `status` filters (for example WORKING, FILLED, CANCELED); `account` (last four digits) picks one account. History only: Mingstreet cannot place, change or cancel an order. Only the Owner who signed in to Schwab.",
      inputSchema: {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 60 }, status: { type: "string", enum: SCHWAB_ORDER_STATUSES }, account: { type: "string", pattern: "^\\d{4}$" }, limit: { type: "integer", minimum: 1, maximum: 200 } },
        additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const toMs = nowOf(ctx), fromMs = toMs - (args.days || 7) * DAY_MS;
        const { client: c, status } = await client(ctx, { accounts: true, maxCalls: 4 });
        let list; try { list = await c.orders({ account: args.account || null, fromMs, toMs, status: args.status || null, maxResults: args.limit || 100 }); } catch (err) { callFailed(err); }
        list.sort((a, b) => String(b.entered).localeCompare(String(a.entered)));
        return out(ctx, "schwab_orders", { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), orders: list.slice(0, args.limit || 100) }, signWarn(status), ["Account numbers are shown as their last four digits."]);
      },
    },
    {
      name: "schwab_transactions",
      title: "Schwab transactions",
      audience: OWNER,
      description: "One Schwab account's transactions over the last `days` (1-60, default 30): trades, dividends and interest, transfers and journal entries, each with its time, type, net amount and the securities involved. `account` is the last four digits (schwab_account lists them; default the first account). `types` filters (TRADE, DIVIDEND_OR_INTEREST, ...); `symbol` narrows to one security. Read only. Only the Owner who signed in to Schwab.",
      inputSchema: {
        type: "object",
        properties: { account: { type: "string", pattern: "^\\d{4}$" }, days: { type: "integer", minimum: 1, maximum: 60 }, types: { type: "array", items: { type: "string", enum: SCHWAB_TXN_TYPES }, maxItems: SCHWAB_TXN_TYPES.length }, symbol: { type: "string", maxLength: 12 } },
        additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        const toMs = nowOf(ctx), fromMs = toMs - (args.days || 30) * DAY_MS;
        const sym = args.symbol ? symbolOf(args.symbol) : null;
        const { client: c, status } = await client(ctx, { accounts: true, maxCalls: 4 });
        let list;
        try {
          const acct = args.account || (await c.accountLast4s())[0];
          if (!acct) fail("DATA_UNAVAILABLE", "Schwab lists no account for this sign-in.");
          list = await c.transactions({ account: acct, fromMs, toMs, types: Array.isArray(args.types) && args.types.length ? args.types : SCHWAB_TXN_TYPES, symbol: sym });
        } catch (err) { callFailed(err); }
        list.sort((a, b) => String(b.time).localeCompare(String(a.time)));
        const warnings = [...signWarn(status)];
        if (list.length > 200) warnings.push(`TRIMMED: the newest 200 of ${list.length}.`);
        return out(ctx, "schwab_transactions", { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), transactions: list.slice(0, 200) }, warnings, ["Account numbers are shown as their last four digits; long numbers in descriptions are cut to their last four."]);
      },
    },
  ];
}
