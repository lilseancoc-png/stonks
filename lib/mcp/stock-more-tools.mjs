// lib/mcp/stock-more-tools.mjs — more stock and options tools on the
// Mingstreet MCP (2026-12-02, Owner ask: "build every tool we can ... the MCP
// can use every site feature").
//
//   get_house_view       (Owner)  the market posture, risk reads, priorities,
//                                 book and controls in one call
//   scan_options                  screen covered stocks by option price (IV
//                                 against its own history), trend, earnings
//   get_event_risk                earnings, company and macro events ahead,
//                                 with implied moves, odds lines and news
//   price_strategy                price a 1-4 leg option (or stock) position
//                                 from the saved chain: cost, greeks, payoff,
//                                 breakevens, chance of profit (Strategy builder)
//   get_earnings_setup            one stock into its report: implied move vs
//                                 past moves, beat record, drift, last call
//   compare_stocks                2-6 stocks side by side (Compare page)
//   screen_wide                   the S&P 500 + Nasdaq-100 wide list screener
//   whats_changed_for_me (Owner)  trades opened / closed, grade moves on held
//                                 names, news flags and control changes since
//   get_data_health      (Owner)  data feeds, desk freshness, data checks and
//                                 the newest audit (Update checker)
//   get_site_settings    (Owner)  Owner Settings that differ from default
//   get_running_costs    (Owner)  AI spend against the budget (Running costs)
//
// Every tool reads saved build files through the same gated readKey as the
// rest of the MCP. Read-only, zero AI calls, no live request, no order.
import { greeks as bsGreeks, bsPrice, expiryCloseEpochSec, ncdf } from "../greeks.mjs";
import { valuationLabFactory, VALUATION_LAB_KEY } from "../valuation-lab.mjs";
import { sessionForDate } from "../us-equity-calendar.mjs";
import { loadFeedHealth, feedHealthView } from "../sports/feed-health.mjs";
import { pickTradeId } from "../pick-trade-text.mjs";
import { lastReportDate, otherReportDates } from "../report-dates.mjs";

const OWNER = "owner";
const ANY = "any";
const DAY_MS = 86_400_000;
const DATE = "^\\d{4}-\\d{2}-\\d{2}$";
const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const rd = (v, d = 2) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const dayOf = (v) => (typeof v === "string" ? v.slice(0, 10) : num(v) != null ? new Date(num(v) > 1e11 ? num(v) : num(v) * 1000).toISOString().slice(0, 10) : null);
const arr = (v) => (Array.isArray(v) ? v : []);
const clip = (s, n = 400) => (typeof s === "string" ? (s.length > n ? s.slice(0, n - 1) + "…" : s) : s ?? null);
const daysBetween = (a, b) => { const x = Date.parse(`${a}T12:00:00Z`), y = Date.parse(`${b}T12:00:00Z`); return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / DAY_MS) : null; };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Open and closed trades of a record file ({ open, closed }).
const tradesOf = (rec) => ({ open: arr(rec?.open), closed: arr(rec?.closed) });

// One company's Earnings Forecast (earnings-forecast.json `companies[]`, built
// by scripts/refresh-earnings-forecast.mjs) cut to what an agent needs: the
// quarter, revenue and EPS with their ranges, the same quarter's base and the
// history-tested rule when one is in use. Rounded; no inputs or manifests.
function forecastBrief(c) {
  const f = c?.forecast || {};
  const o = f.outputs || {}, b = f.bands || {};
  const big = (v) => (num(v) == null ? null : Math.round(num(v)));
  const eps = (v) => rd(v, 2);
  const pc = (v, d) => (num(v) == null ? null : rd(num(v) * 100, d));
  const band = (x, fn) => (x ? { p50: arr(x.p50).map(fn), p80: arr(x.p80).map(fn) } : null);
  return {
    status: f.status || null, reason: f.reason || null, quarter: f.target?.label || null, quarter_end: f.target?.end || null,
    currency: f.currency || null, cutoff_at: f.cutoffAt || null,
    revenue: big(o.revenue), eps: eps(o.eps), net_income: big(o.netIncome),
    revenue_range: band(b.revenue, big), eps_range: band(b.eps, eps),
    base: { revenue: big(f.baseline?.revenue), eps: eps(f.baseline?.eps) },
    history_rule: f.history ? { label: f.history.label || null, in_use: !!f.history.active, status: f.history.status || null } : null,
    currencies: c.currencyStep ? { sales_abroad_pct: pc(c.currencyStep.abroad, 0), this_quarter_pct: pc(c.currencyStep.now, 1), last_quarter_pct: pc(c.currencyStep.before, 1), revenue_change: big(c.currencyStep.amount), in_forecast: !!c.currencyStep.inUse } : null,
    warnings: arr(f.warnings).slice(0, 3).map((w) => clip(w, 200)),
    page: "/?tab=earnings-forecast",
  };
}

// Kalshi's open contracts on one company's results (earnings-odds.json): the
// middle and likely range of each ladder beside the analysts' figure.
function kalshiBrief(file, sym) {
  const list = arr(file?.companies?.[sym]);
  if (!list.length) return null;
  return {
    note: "Traded chances, context only. Profit per share settles on the basis named; analysts forecast adjusted profit. Guidance contracts also pay nothing when no guidance is given, so they have no middle.",
    contracts: list.slice(0, 8).map((x) => ({
      kind: x.kind, period: x.period?.label || null, period_end: x.period?.end || null, basis: x.basis || null, middle: num(x.mid), range_50: num(x.lo) != null && num(x.hi) != null ? [x.lo, x.hi] : null,
      ...(x.bound ? { bound: `${x.bound.side} ${x.bound.k}` } : {}), analysts: num(x.analysts), week_ago_middle: num(x.weekAgo?.mid), contracts_traded: num(x.volume), thin: !!x.thin, as_of: x.asOf || null, url: x.url,
    })),
  };
}

export function stockMoreTools({ fail, envelope, boundedJson, readKey, normSymbol, coveredSymbol, ToolError }) {
  // A read that may be missing or Owner-only: null instead of an error.
  const tryRead = async (ctx, key) => {
    try { return (await readKey(ctx, key)).payload; }
    catch (err) { if (err instanceof ToolError && ["DATA_UNAVAILABLE", "FORBIDDEN"].includes(err.code)) return null; throw err; }
  };
  const ownerOnly = (ctx) => { if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required"); };
  // Open record trades the Webull paper account never bought, as the last
  // market-day build saved them in the Owner brief (desk.notAtWebull, trade
  // IDs only): they stay on the record and count, so they are labeled, never
  // left out (Owner decision, 2026-12-24).
  const NOT_AT_WEBULL = "not at Webull";
  const notAtWebull = (brief) => new Set(arr(brief?.desk?.notAtWebull));
  const heldSymbols = (picks, engines, missed = new Set()) => {
    const out = new Map();
    const tag = (id) => (missed.has(id) ? ` (${NOT_AT_WEBULL})` : "");
    // A share trade carries side "call" (long) on the record; name it
    // "shares" (fixed 2026-12-11: MU shares read "fundamentals call").
    const what = (t) => (t?.contract?.structure === "shares" ? "shares" : t?.side || "");
    for (const t of tradesOf(picks).open) if (t?.symbol) out.set(t.symbol, [...(out.get(t.symbol) || []), `Top Picks ${what(t)}`.trim() + tag(pickTradeId(t))]);
    for (const t of tradesOf(engines).open) if (t?.symbol) out.set(t.symbol, [...(out.get(t.symbol) || []), `${t.engine || "engine"} ${what(t)}`.trim() + tag(t.tradeId)]);
    return out;
  };

  // ------------------------------------------------------------------------
  // price_strategy: the option math (Black-Scholes at each leg's own IV).
  const legValue = (leg, S, tYears, ivAdd, r) => {
    if (leg.type === "shares") return leg.sign * leg.qty * S;
    const iv = Math.max(0.01, leg.iv + ivAdd);
    const v = tYears <= 1e-6 ? Math.max(0, leg.type === "call" ? S - leg.strike : leg.strike - S) : bsPrice(leg.type, S, leg.strike, tYears, iv, r);
    return leg.sign * leg.qty * 100 * (v ?? 0);
  };

  return [
    // ----------------------------------------------------------------------
    {
      name: "get_house_view",
      title: "Mingstreet's house view",
      audience: OWNER,
      description: "One call for where Mingstreet stands today: the Owner brief's market posture and summary, the cross-asset tape state, the market-risk reads side by side (Bottom tracker verdict, the Quant labs chance of a 10% / 20% S&P 500 fall and of a recovery, the Booms & busts stages for AI and the whole market), the top priorities and findings, the open book (Top Picks and strategy engine trades by side), the Owner controls in force and Top Picks market mode, and the data checks. Each part names its file and as-of time; a missing file is listed, never guessed. Owner only.",
      inputSchema: { type: "object", properties: { max_findings: { type: "integer", minimum: 1, maximum: 20, description: "Priorities and findings to return (default 8)." } }, additionalProperties: false },
      async run(ctx, args) {
        ownerOnly(ctx);
        const keys = ["owner-market-brief.json", "market-analysis.json", "bottom-tracker.json", "quant-labs.json", "history-rhymes.json", "picks-accuracy.json", "engines-record.json", "owner-controls.json", "top-picks-mode.json"];
        const got = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await tryRead(ctx, k)])));
        const brief = got["owner-market-brief.json"], ma = got["market-analysis.json"], bt = got["bottom-tracker.json"], ql = got["quant-labs.json"], hr = got["history-rhymes.json"];
        const n = args.max_findings || 8;
        const missed = notAtWebull(brief);
        const card = ql?.card || null;
        const odds = (rows) => arr(rows).map((x) => ({ label: x.label || x.id, chance_pct: rd(num(x.p) * 100, 1), usual_pct: num(x.base) != null ? rd(num(x.base) * 100, 1) : null }));
        const sideCount = (list) => list.reduce((m, t) => { const s = t?.contract?.structure === "shares" ? "shares" : t?.side || "?"; m[s] = (m[s] || 0) + 1; return m; }, {});
        const pk = tradesOf(got["picks-accuracy.json"]), en = tradesOf(got["engines-record.json"]);
        const ctl = got["owner-controls.json"];
        const regime = ma?.macroRegime || null;
        const results = {
          posture: brief ? { headline: brief.headline || null, summary: clip(brief.summary, 600), as_of: brief.builtAtIso || null } : null,
          tape: regime ? { state: regime.state || regime.band || null, stress: rd(regime.stress, 2), as_of: ma?.builtAtIso || null } : null,
          market_risk: {
            bottom_tracker: bt ? { verdict: bt.verdict || null, as_of: bt.asOf || bt.builtAtIso || null } : null,
            fall_odds: card ? odds(card.fall) : null,
            recovery_odds: card ? odds(card.recovery) : null,
            in_decline: card ? !!card.inDecline : null,
            odds_as_of: card?.asOf || null,
            booms_busts: hr?.now ? { ai_buildout_stage: hr.now.stage || null, whole_market_stage: hr.now.market?.stage || null, closest_case: hr.now.mostLike || null } : null,
            note: "The four reads look at different horizons (days to a year), so they can disagree; none of them votes on a pick.",
          },
          priorities: arr(brief?.priorities).slice(0, n).map((f) => ({ title: f.title, detail: clip(f.detail, 500), page: f.tab ? `/?tab=${f.tab}` : null, symbol: f.symbol || null })),
          findings: arr(brief?.findings).filter((f) => (f.priority ?? 9) <= 1).slice(0, n).map((f) => ({ title: f.title, detail: clip(f.detail, 400), source: f.source || null, page: f.tab ? `/?tab=${f.tab}` : null })),
          scenarios: arr(brief?.scenarios).slice(0, 3).map((s) => ({ name: s.name, driver: s.driver, horizon: s.horizon, paths: arr(s.paths).map((p) => p.label) })),
          book: { top_picks_open: pk.open.length, top_picks_by_side: sideCount(pk.open), engine_open: en.open.length, engine_by_side: sideCount(en.open),
            // Counted above, but the Webull paper account never bought them.
            ...(Array.isArray(brief?.desk?.notAtWebull) ? { not_at_webull: { top_picks: pk.open.filter((t) => missed.has(pickTradeId(t))).length, engines: en.open.filter((t) => missed.has(t.tradeId)).length } } : {}) },
          controls: ctl ? { stop_new_trades: !!ctl.stop, avoid: arr(ctl.avoid).map((a) => a.symbol || a), watch: arr(ctl.watch).map((w) => w.symbol || w), risk_dial: ctl.dial?.level || ctl.dial || null } : { stop_new_trades: false, avoid: [], watch: [], risk_dial: null },
          top_picks_mode: got["top-picks-mode.json"]?.mode || "auto",
          data_checks: brief?.desk?.dataChecks || null,
          missing: keys.filter((k) => got[k] == null),
        };
        return envelope(ctx, { tool: "get_house_view", source: { files: keys, page: "/?tab=owner-market-brief" }, payload: brief, owner: true, results,
          limitations: ["A summary of saved desks; each desk's own tool or page has the full read. Chances are Mingstreet's models, not market prices."] });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "scan_options",
      title: "Scan option prices across covered stocks",
      audience: ANY,
      description: "Screen every covered stock by how expensive its options are against its own history: at-the-money ~30-day implied volatility, its percentile and z-score against the stock's ~18-month history, the band (cheap / normal / rich / very rich; rich needs IV above 30-day realized moves too), 1/5/20-day IV change, the rising streak, the Trending IV tier, and the next earnings date with its implied move. Filter by band, percentile, tier, rising IV, earnings window or sector; sort by percentile, z, 5-day change, score or implied move. The Owner also gets each stock's grade (side and total). Facts only, not a trade suggestion.",
      inputSchema: {
        type: "object",
        properties: {
          band: { type: "array", maxItems: 4, items: { type: "string", enum: ["cheap", "normal", "rich", "very-rich"] }, description: "Keep these IV bands only." },
          min_percentile: { type: "number", minimum: 0, maximum: 100 },
          max_percentile: { type: "number", minimum: 0, maximum: 100 },
          tier: { type: "array", maxItems: 3, items: { type: "string", enum: ["surging", "trending", "building"] }, description: "Trending IV tiers to keep." },
          min_change_5d_pct: { type: "number", minimum: -100, maximum: 1000, description: "Keep IV that rose at least this much over 5 sessions (negative for falling)." },
          max_change_5d_pct: { type: "number", minimum: -100, maximum: 1000 },
          earnings_within_days: { type: "integer", minimum: 0, maximum: 90, description: "Only stocks reporting within this many days." },
          no_earnings_within_days: { type: "integer", minimum: 0, maximum: 90, description: "Leave out stocks reporting within this many days." },
          sector: { type: "string", maxLength: 40, description: "Sector text to match (e.g. Semis, Software)." },
          sort: { type: "string", enum: ["percentile", "z", "change_5d", "score", "implied_move", "iv"], description: "Default percentile (high first)." },
          ascending: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 80, description: "Rows (default 25)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const { payload } = await readKey(ctx, "iv-trending.json");
        const grades = ctx.principal.owner ? (await tryRead(ctx, "grades.json"))?.grades || null : null;
        const sector = args.sector ? String(args.sector).toLowerCase() : null;
        let rows = arr(payload?.tickers).map((t) => {
          const e = t.earnings || null;
          const g = grades?.[t.symbol];
          return {
            symbol: t.symbol, name: t.name || null, sector: t.sector || null, spot: rd(t.spot),
            iv_pct: rd(num(t.iv) * 100, 1), iv_mean_pct: rd(num(t.mean) * 100, 1), percentile: num(t.pctile), z: rd(t.z), band: t.band || null,
            change_1d_pct: rd(t.chg1dPct, 1), change_5d_pct: rd(t.chg5dPct, 1), change_20d_pct: rd(t.chg20dPct, 1), rising_streak: t.risingStreak ?? null,
            tier: t.tier || null, score: rd(t.score), provisional: !!t.provisional,
            earnings: e ? { date: e.date, session: e.session || null, in_days: e.inDays ?? null, implied_move_pct: rd(e.impliedMovePct, 1) } : null,
            ...(g ? { grade: { side: g.side || null, total: rd(g.total, 1), tier: g.recommendation?.tier || null } } : {}),
          };
        });
        if (args.band?.length) rows = rows.filter((r) => args.band.includes(r.band));
        if (args.tier?.length) rows = rows.filter((r) => args.tier.includes(r.tier));
        if (args.min_percentile != null) rows = rows.filter((r) => r.percentile != null && r.percentile >= args.min_percentile);
        if (args.max_percentile != null) rows = rows.filter((r) => r.percentile != null && r.percentile <= args.max_percentile);
        if (args.min_change_5d_pct != null) rows = rows.filter((r) => r.change_5d_pct != null && r.change_5d_pct >= args.min_change_5d_pct);
        if (args.max_change_5d_pct != null) rows = rows.filter((r) => r.change_5d_pct != null && r.change_5d_pct <= args.max_change_5d_pct);
        if (args.earnings_within_days != null) rows = rows.filter((r) => r.earnings?.in_days != null && r.earnings.in_days <= args.earnings_within_days);
        if (args.no_earnings_within_days != null) rows = rows.filter((r) => !(r.earnings?.in_days != null && r.earnings.in_days <= args.no_earnings_within_days));
        if (sector) rows = rows.filter((r) => String(r.sector || "").toLowerCase().includes(sector));
        const sortKey = { percentile: "percentile", z: "z", change_5d: "change_5d_pct", score: "score", iv: "iv_pct" }[args.sort || "percentile"];
        const val = (r) => (args.sort === "implied_move" ? r.earnings?.implied_move_pct : r[sortKey]);
        rows.sort((a, b) => { const x = val(a), y = val(b); if (x == null) return 1; if (y == null) return -1; return args.ascending ? x - y : y - x; });
        const total = rows.length;
        return envelope(ctx, { tool: "scan_options", source: { key: "iv-trending.json", page: "/?tab=iv-trend" }, payload, owner: !!grades,
          limitations: ["Bands come from each stock's own IV history (lib/iv-richness.mjs): cheap at or under the 20th percentile; rich at the 80th or higher with IV above 30-day realized moves; very rich at the 90th. A band describes the price of options, not a direction."],
          results: { matched: total, rows: rows.slice(0, args.limit || 25), summary: payload?.summary?.text || null } });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "get_event_risk",
      title: "Events ahead for stocks",
      audience: ANY,
      description: "What is scheduled ahead and how big the market thinks it is: each stock's next earnings date and session, the options' implied move against its own past report moves (rich / cheap against history), company events (launches, conferences), share unlocks (lock-up release steps from the prospectus, with shares and their share of the stock already trading), prediction-market lines tied to the stock, plus the macro calendar (FOMC, CPI, jobs, PCE, expirations) over the window. Give `symbols`, or leave it out: the Owner then gets every stock in the open book (Top Picks and engines), anyone else the market-wide view. The Owner also gets big news the price may not have taken in yet. Saved build data.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: { type: "array", maxItems: 20, items: { type: "string", maxLength: 12 }, description: "Covered tickers (default: the open book for the Owner)." },
          days: { type: "integer", minimum: 1, maximum: 30, description: "Days ahead (default 10)." },
          macro_importance: { type: "string", enum: ["high", "all"], description: "Macro events to include (default high)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const days = args.days || 10;
        const today = etDay(ctx.now()), end = etDay(ctx.now() + days * DAY_MS);
        const [cal, week, odds] = await Promise.all([tryRead(ctx, "calendar.json"), tryRead(ctx, "earnings-week.json"), tryRead(ctx, "prediction-odds.json")]);
        let held = new Map();
        if (ctx.principal.owner) held = heldSymbols(await tryRead(ctx, "picks-accuracy.json"), await tryRead(ctx, "engines-record.json"));
        let syms = arr(args.symbols).map((s) => coveredSymbol(s));
        const fromBook = !syms.length && held.size > 0;
        if (!syms.length) syms = [...held.keys()];
        const inWin = (d) => d && d >= today && d <= end;
        const events = arr(cal?.events);
        const macro = events.filter((e) => !e.symbol && inWin(dayOf(e.date)) && (args.macro_importance === "all" || e.importance === "high"))
          .map((e) => ({ date: dayOf(e.date), time: e.time || null, type: e.type || null, title: e.title, importance: e.importance || null }))
          .sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 40);
        const weekRows = new Map(arr(week?.rows).map((r) => [r.symbol, r]));
        let news = null, newsCheck = null, newsScore = null;
        if (ctx.principal.owner) {
          const ne = await tryRead(ctx, "news-events.json");
          news = arr(Array.isArray(ne?.review) ? ne.review : ne?.review?.items);
          // Event desk build B: whether the second check's verdicts change
          // labels yet, and its answer-key result.
          const sc = ne?.review?.secondCheck;
          if (sc && typeof sc === "object") newsCheck = { mode: sc.mode || null, applies: !!sc.applies, answer_key: sc.answerKey ? { right: sc.answerKey.correct, of: sc.answerKey.n, score_pct: rd((sc.answerKey.score || 0) * 100, 0), true_highs_lowered: sc.answerKey.highsLowered, passed: !!sc.answerKey.passed } : null };
          // How often the read's good/bad calls matched the stock's first two
          // sessions, and the big moves it did not have (lib/news-read-score.mjs).
          const rs = ne?.readScore;
          if (rs && typeof rs === "object") {
            const pct = (x) => (x && x.n ? { stories: x.n, right_pct: rd(x.rate * 100, 0), range_pct: [rd(x.lo * 100, 0), rd(x.hi * 100, 0)], chance_pct: rd(x.chance * 100, 0), avg_move_with_call_pct: rd(x.move, 2), status: x.status } : { stories: 0 });
            const bm = rs.bigMoves || {};
            newsScore = {
              read_before_the_reaction: pct(rs.blind), all_stories: pct(rs.overall),
              splits: arr(rs.splits).map((g) => ({ by: g.label, rows: arr(g.rows).filter((x) => x.n >= 10).map((x) => ({ group: x.label, ...pct(x) })) })).filter((g) => g.rows.length),
              big_moves: { count: bm.n || 0, caught_pct: bm.caughtRate == null ? null : rd(bm.caughtRate * 100, 0), by_result: bm.counts || {},
                not_caught: arr(bm.list).filter((m) => m.verdict !== "caught" && (!syms.length || syms.includes(m.sym))).slice(0, 8).map((m) => ({ symbol: m.sym, date: m.date, move_after_market_and_sector_pct: m.res, result: m.verdict, headlines: arr(m.headlines).slice(0, 3).map((h) => clip(h.title, 140)) })) },
              note: rs.note || null,
            };
          }
        }
        const companyEvents = arr(cal?.companyCalendar?.events);
        const bySymbol = odds?.bySymbol || {};
        // bySymbol rows are links only ({ id, sign, rule }); the contract's
        // title, odds and days left live in the themes (the same join as
        // lib/prediction predictionContextFor). Fixed 2026-12-03: the lines
        // came back with every field blank.
        const contractById = new Map();
        for (const t of arr(odds?.themes)) for (const c of arr(t?.contracts)) if (c?.id != null) contractById.set(c.id, c);
        const one = (sym) => {
          const er = events.find((e) => e.symbol === sym && /earn/i.test(String(e.type || e.category || e.title)) && inWin(dayOf(e.date)));
          const w = weekRows.get(sym);
          const earnings = w && inWin(w.date) ? {
            date: w.date, session: w.session || null, sessions_out: w.sessionsOut ?? null, implied_move_pct: rd(w.impliedMovePct, 1), avg_past_move_pct: rd(w.avgMovePct, 1),
            max_past_move_pct: rd(w.maxMovePct, 1), past_prints: w.prints ?? null, vs_history: w.vsHistory || null, run_in_pct: rd(w.runInPct, 1), iv_percentile: w.ivPctile ?? null,
          } : er ? { date: dayOf(er.date), session: er.session || er.time || null } : null;
          const lines = arr(bySymbol[sym]).map((l) => ({ l, c: contractById.get(l?.id) || null }))
            .filter(({ l, c }) => c || l?.title || l?.question)
            .sort((a, b) => Math.abs(num(b.c?.ch7) || 0) - Math.abs(num(a.c?.ch7) || 0)).slice(0, 4)
            .map(({ l, c }) => {
              const yes = c ? num(c.p) : l.yes != null ? num(l.yes) * (num(l.yes) <= 1 ? 100 : 1) : num(l.pct ?? l.p);
              const daysLeft = num(c?.daysLeft);
              return {
                title: clip(c?.title || l.title || l.question || l.q || null, 160), yes_pct: rd(yes, 1), change_7d_pts: rd(num(c?.ch7), 1),
                moves_stock: num(l.sign) ? (num(l.sign) > 0 ? "up if yes" : "down if yes") : l.dir || null, rule: l.rule || null,
                days_left: daysLeft, closes: daysLeft != null ? etDay(ctx.now() + daysLeft * DAY_MS) : dayOf(l.close || l.closes || l.closeDate), venue: c?.venue || null,
              };
            });
          return {
            symbol: sym, held_by: held.get(sym) || null, earnings,
            company_events: companyEvents.filter((e) => e.symbol === sym && dayOf(e.endDate || e.date) >= today && dayOf(e.date) <= end).map((e) => ({ date: dayOf(e.date), title: e.title, category: e.category || null })),
            // Share unlocks (lock-up release steps) in the window: from the
            // prospectus table when there is one, else the 180-day estimate.
            unlocks: events.filter((e) => e.type === "market" && e.subtype === "lockup" && e.ipoSymbol === sym && inWin(dayOf(e.date))).map((e) => ({
              date: dayOf(e.date), up_to_shares: num(e.unlock?.shares), pct_of_shares_trading: rd(num(e.unlock?.pctOfFloat), 1), importance: e.importance || null,
              rule: e.unlock?.rule || null, from_prospectus: !!e.unlock?.prospectus, estimate: !!e.estimate, source: e.source || null,
            })),
            odds_lines: lines.length ? lines : undefined,
            ...(news ? { big_news: news.filter((x) => (x.sym || x.symbol) === sym).slice(0, 4).map((x) => ({ at: x.at, label: x.label || x.type, title: clip(x.title, 160), impact: x.impact, surprise: x.surprise, priced: x.priced?.state || x.priced?.verdict || x.readPriced || null, ...(x.style ? { headline_style: x.style } : {}), ...(x.secondCheck ? { second_check: { verdict: x.secondCheck.verdict, applied: !!x.secondCheck.applied, quote_found: !!x.secondCheck.verified, reason: clip(x.secondCheck.reason, 160) } } : {}), why: arr(x.why).slice(0, 2) })) } : {}),
          };
        };
        const per = syms.map(one);
        const results = {
          window: { from: today, to: end },
          symbols_from: args.symbols?.length ? "request" : fromBook ? "open book" : "none (market-wide view)",
          macro,
          ...(newsCheck ? { big_news_second_check: newsCheck } : {}),
          ...(newsScore ? { news_read_score: newsScore } : {}),
          by_symbol: per,
          ...(!syms.length ? { earnings_ahead: arr(week?.rows).filter((r) => inWin(r.date)).map((r) => ({ symbol: r.symbol, date: r.date, session: r.session, implied_move_pct: rd(r.impliedMovePct, 1), vs_history: r.vsHistory || null })) } : {}),
        };
        const bounded = boundedJson(results, { maxItems: 40 });
        return envelope(ctx, { tool: "get_event_risk", source: { files: ["calendar.json", "earnings-week.json", "prediction-odds.json", ...(news ? ["news-events.json"] : [])], page: "/?tab=calendar" }, payload: cal, owner: !!news || held.size > 0,
          warnings: bounded.reduced ? ["TRIMMED: some lists were shortened."] : [], results: bounded.value });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "price_strategy",
      title: "Price an option strategy",
      audience: ANY,
      description: "The Strategy builder as a tool: price a position of 1 to 4 legs (calls, puts, shares; buy or sell) on one covered stock from its saved option chain. Returns each leg's quote and IV, the net cost (debit) or credit, position greeks in dollars, the profit or loss at the first expiry across stock prices, max profit and max loss (or unlimited), breakevens, the chance of profit at the first expiry (log-normal at the legs' average IV), and the value after `days_forward` with an IV change. Prices at the mid by default or at the natural price (buy the ask, sell the bid). Expiry and strike must exist in the saved chain; the result lists the nearest ones when they don't. Research only; places nothing.",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", maxLength: 12, description: "Covered ticker." },
          legs: {
            type: "array", minItems: 1, maxItems: 4,
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["call", "put", "shares"] },
                side: { type: "string", enum: ["buy", "sell"] },
                strike: { type: "number", minimum: 0.01, maximum: 1000000 },
                expiry: { type: "string", pattern: DATE, maxLength: 10, description: "YYYY-MM-DD (options only)." },
                quantity: { type: "number", minimum: 1, maximum: 100000, description: "Contracts, or shares for a shares leg (default 1 / 100)." },
              },
              required: ["type", "side"],
              additionalProperties: false,
            },
          },
          price_at: { type: "string", enum: ["mid", "natural"], description: "Default mid." },
          days_forward: { type: "integer", minimum: 0, maximum: 365, description: "Also value the position this many days ahead (default 0 = skip)." },
          iv_change_points: { type: "number", minimum: -50, maximum: 100, description: "IV change in points for the days_forward value (default 0)." },
        },
        required: ["symbol", "legs"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        const sym = coveredSymbol(args.symbol);
        const { payload } = await readKey(ctx, `${sym}.json`);
        const S = num(payload?.spot);
        if (!(S > 0)) fail("DATA_UNAVAILABLE", `${sym} has no saved price.`);
        let r = 0.045;
        try { const rf = await tryRead(ctx, "rfr-history.json"); if (num(rf?.rate) != null) r = num(rf.rate); } catch { /* default */ }
        const chains = payload?.chains || {};
        const expByDay = new Map(Object.keys(chains).map((k) => [dayOf(Number(k)), k]));
        const nowSec = ctx.now() / 1000;
        const natural = args.price_at === "natural";
        const warnings = [];
        const legs = args.legs.map((l, i) => {
          const sign = l.side === "sell" ? -1 : 1;
          if (l.type === "shares") {
            const qty = num(l.quantity) || 100;
            return { i, type: "shares", side: l.side, sign, qty, price: S, iv: 0, T: 0 };
          }
          if (!(num(l.strike) > 0) || !l.expiry) fail("INVALID_INPUT", `Leg ${i + 1}: options need strike and expiry.`);
          const key = expByDay.get(l.expiry);
          if (!key) fail("NOT_FOUND", `Leg ${i + 1}: no saved ${sym} expiry on ${l.expiry}. Saved expiries: ${[...expByDay.keys()].sort().join(", ")}`);
          const side = chains[key]?.[l.type === "call" ? "c" : "p"] || [];
          const row = side.find((x) => Math.abs(num(x.s) - num(l.strike)) < 1e-6);
          if (!row) {
            const near = side.map((x) => num(x.s)).filter((x) => x != null).sort((a, b) => Math.abs(a - l.strike) - Math.abs(b - l.strike)).slice(0, 6).sort((a, b) => a - b);
            fail("NOT_FOUND", `Leg ${i + 1}: no ${l.type} at ${l.strike} on ${l.expiry}. Nearest strikes: ${near.join(", ")}`);
          }
          const b = num(row.b), a = num(row.a), last = num(row.l);
          const mid = b != null && a != null && a > 0 ? (b + a) / 2 : last;
          const price = natural ? (sign > 0 ? a ?? mid : b ?? mid) : mid;
          if (price == null) fail("DATA_UNAVAILABLE", `Leg ${i + 1}: the saved chain has no price for this contract.`);
          const T = Math.max(1e-6, (expiryCloseEpochSec(Number(key)) - nowSec) / (365.25 * 86400));
          let iv = num(row.iv);
          if (!(iv > 0.01)) { iv = 0.45; warnings.push(`IV_ESTIMATED: leg ${i + 1} has no IV in the chain; 45% stands in.`); }
          if (b != null && a != null && a > 0 && (a - b) / Math.max(0.01, (a + b) / 2) > 0.25) warnings.push(`WIDE_SPREAD: leg ${i + 1} bid ${b} / ask ${a}.`);
          return { i, type: l.type, side: l.side, sign, qty: num(l.quantity) || 1, strike: num(l.strike), expiry: l.expiry, expSec: Number(key), T, iv, price, bid: b, ask: a, oi: num(row.oi), volume: num(row.v) };
        });
        const opts = legs.filter((l) => l.type !== "shares");
        const firstT = opts.length ? Math.min(...opts.map((l) => l.T)) : 30 / 365.25;
        const cost = legs.reduce((s, l) => s + l.sign * l.qty * (l.type === "shares" ? l.price : l.price * 100), 0);
        const valueAt = (Sx, dt, ivAdd) => legs.reduce((s, l) => s + legValue(l, Sx, l.type === "shares" ? 0 : Math.max(0, l.T - dt), ivAdd, r), 0);
        const g = { delta_usd: 0, gamma_usd_per_1pct: 0, theta_usd_per_day: 0, vega_usd_per_vol_point: 0 };
        for (const l of legs) {
          if (l.type === "shares") { g.delta_usd += l.sign * l.qty * S; continue; }
          const k = bsGreeks(l.type, S, l.strike, l.T, l.iv, r);
          if (!k) continue;
          const m = l.sign * l.qty * 100;
          g.delta_usd += m * k.delta * S; g.gamma_usd_per_1pct += m * k.gamma * S * S * 0.01; g.theta_usd_per_day += m * k.thetaDay; g.vega_usd_per_vol_point += m * k.vega;
        }
        // P/L at the first expiry over a wide price grid.
        const lo = 0.0001, hi = S * 4, N = 800;
        const grid = Array.from({ length: N + 1 }, (_, j) => lo + (hi - lo) * (j / N));
        const pnlAt = (Sx) => valueAt(Sx, firstT, 0) - cost;
        const pnl = grid.map(pnlAt);
        const be = [];
        for (let j = 1; j < grid.length; j++) if (Math.sign(pnl[j]) !== Math.sign(pnl[j - 1]) && pnl[j] !== 0) be.push(rd(grid[j - 1] + (grid[j] - grid[j - 1]) * (-pnl[j - 1] / (pnl[j] - pnl[j - 1])), 2));
        const slopeHi = (pnlAt(hi * 1.5) - pnlAt(hi)) / (hi * 0.5);
        const maxP = Math.max(...pnl), maxL = Math.min(...pnl);
        // Chance of profit at the first expiry: log-normal at the average leg IV.
        const avgIv = opts.length ? mean(opts.map((l) => l.iv)) : 0.3;
        const sd = avgIv * Math.sqrt(firstT), mu = (r - 0.5 * avgIv * avgIv) * firstT;
        let pop = 0;
        for (let j = 1; j < grid.length; j++) {
          const pr = ncdf((Math.log(grid[j] / S) - mu) / sd) - ncdf((Math.log(grid[j - 1] / S) - mu) / sd);
          if (pnlAt((grid[j] + grid[j - 1]) / 2) > 0) pop += pr;
        }
        const moves = [-20, -10, -5, -2, 0, 2, 5, 10, 20];
        const days = args.days_forward || 0, ivAdd = (num(args.iv_change_points) || 0) / 100;
        const results = {
          symbol: sym, spot: S, spot_as_of: payload?.quoteAsOf || payload?.builtAtIso || null, rate: r, price_at: natural ? "natural (buy at ask, sell at bid)" : "mid",
          legs: legs.map((l) => ({ leg: l.i + 1, type: l.type, side: l.side, quantity: l.qty, strike: l.strike ?? null, expiry: l.expiry ?? null, price: rd(l.price, 2), bid: l.bid ?? null, ask: l.ask ?? null, iv_pct: l.type === "shares" ? null : rd(l.iv * 100, 1), open_interest: l.oi ?? null, volume: l.volume ?? null, days_to_expiry: l.type === "shares" ? null : rd(l.T * 365.25, 1) })),
          net: { [cost >= 0 ? "debit_usd" : "credit_usd"]: rd(Math.abs(cost), 2) },
          greeks: { delta_usd: rd(g.delta_usd, 0), share_equivalent: rd(g.delta_usd / S, 1), delta_usd_change_per_1pct_up_move: rd(g.gamma_usd_per_1pct, 0), theta_usd_per_day: rd(g.theta_usd_per_day, 2), vega_usd_per_vol_point: rd(g.vega_usd_per_vol_point, 2) },
          at_first_expiry: {
            date: opts.length ? opts.reduce((a, l) => (l.T < a.T ? l : a)).expiry : null,
            max_profit_usd: slopeHi > 1e-6 ? "unlimited" : rd(maxP, 0),
            max_loss_usd: slopeHi < -1e-6 ? "unlimited" : rd(maxL, 0),
            breakevens: be,
            chance_of_profit_pct: rd(pop * 100, 1),
            by_move: moves.map((m) => ({ move_pct: m, stock: rd(S * (1 + m / 100), 2), pnl_usd: rd(pnlAt(S * (1 + m / 100)), 0) })),
          },
          ...(days ? { after_days: { days, iv_change_points: num(args.iv_change_points) || 0, by_move: moves.map((m) => ({ move_pct: m, pnl_usd: rd(valueAt(S * (1 + m / 100), days / 365.25, ivAdd) - cost, 0) })) } } : {}),
        };
        return envelope(ctx, { tool: "price_strategy", source: { key: `${sym}.json`, page: `/?tab=strategies&s=${sym}` }, payload, owner: false, warnings,
          limitations: ["Prices are the saved chain from the last build, not live quotes (get_option_chain and get_live_quotes for newer). Black-Scholes at each leg's own IV, no dividends; American early exercise is ignored.", "Chance of profit assumes no drift beyond the risk-free rate and one IV for the whole move; it is not a forecast."],
          results });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "get_earnings_setup",
      title: "One stock into its earnings report",
      audience: ANY,
      description: "Everything Mingstreet has on one covered stock's next report: date and session, the options' implied move against its own past moves (average, largest, how often the move beat the implied one), the beat record (EPS surprise per print), the run-in before past reports and the reaction and first-week drift after, the season so far, and the last earnings call (summary, guidance, tone). The Owner also gets the Earnings Forecast (revenue and EPS against the street, and what currencies add or take), Kalshi's contracts on the results and what the Top Picks event rules would do. Saved build data.",
      inputSchema: { type: "object", properties: { symbol: { type: "string", maxLength: 12 } }, required: ["symbol"], additionalProperties: false },
      async run(ctx, args) {
        const sym = coveredSymbol(args.symbol);
        const { payload } = await readKey(ctx, `${sym}.json`);
        // earnings-calls.json keeps its index as `calls`, an object keyed by
        // symbol whose rows name the stock `sym` (fixed 2026-12-11: this read
        // an array with `symbol`, so the last call was null for every stock).
        // The call's guidance and summary points live in transcript-<SYM>.json.
        const [week, calls, detail, cal, tasty] = await Promise.all([tryRead(ctx, "earnings-week.json"), tryRead(ctx, "earnings-calls.json"), tryRead(ctx, `transcript-${sym}.json`), tryRead(ctx, "calendar.json"), ctx.principal.owner ? tryRead(ctx, "tastytrade-metrics.json") : null]);
        const hx = payload?.earningsHx || {};
        // earningsHx keeps price moves as fractions (0.066 = 6.6%) and the EPS
        // surprise in percent. Every *_pct field below is in percent (fixed
        // 2026-12-03: moves were shown as rounded fractions, 0.1 for 6.6%).
        const P = (v) => { const x = num(v); return x == null ? null : x * 100; };
        const ev = arr(hx.events).map((e) => ({ ...e, movePct: P(e.movePct), gapPct: P(e.gapPct), week1Pct: P(e.week1Pct), pre10Pct: P(e.pre10Pct), pre15Pct: P(e.pre15Pct), impliedMovePct: P(e.impliedMovePct), impliedMoveEstPct: P(e.impliedMoveEstPct) }));
        const longRun = hx.longRun && typeof hx.longRun === "object"
          ? Object.fromEntries(Object.entries(hx.longRun).map(([k, v]) => [k, /Pct$/.test(k) && typeof v === "number" ? rd(v * 100, 1) : v]))
          : null;
        const moves = ev.map((e) => num(e.movePct)).filter((x) => x != null);
        const absMoves = moves.map(Math.abs);
        const implied = ev.map((e) => ({ imp: num(e.impliedMovePct) ?? num(e.impliedMoveEstPct), mv: num(e.movePct) })).filter((x) => x.imp != null && x.mv != null);
        const surprises = ev.map((e) => num(e.surprisePct)).filter((x) => x != null);
        const w = arr(week?.rows).find((r) => r.symbol === sym) || null;
        const callIndex = calls?.calls && typeof calls.calls === "object" ? calls.calls : {};
        const callRow = (Array.isArray(callIndex) ? callIndex.find((c) => (c?.sym || c?.symbol) === sym) : callIndex[sym]) || null;
        const brief = detail && (!callRow?.callDate || !detail.callDate || detail.callDate === callRow.callDate) ? detail.summary || null : null;
        const toneOf = (t) => (t && typeof t === "object" ? t.label || null : t || null);
        const results = {
          symbol: sym, spot: num(payload?.spot),
          next_report: w ? { date: w.date, session: w.session || null, sessions_out: w.sessionsOut ?? null, implied_move_pct: rd(w.impliedMovePct, 1), implied_from: w.impliedSource || null, vs_history: w.vsHistory || null, run_in_so_far_pct: rd(w.runInPct, 1), iv_percentile: w.ivPctile ?? null, reported: !!w.reported, reaction_pct: rd(w.reactionPct, 1) }
            // earningsHx names the upcoming report `next` (fixed 2026-12-26:
            // this read `upcoming`, so the session and the implied move were
            // blank for every stock more than ten days from its report).
            : hx.next?.date ? { date: hx.next.date, session: hx.next.session || null, implied_move_pct: rd(P(hx.next.impliedMovePct), 1) } : { date: dayOf(payload?.fundamentals?.nextEarningsDate) },
          past_reports: {
            count: ev.length,
            avg_abs_move_pct: rd(mean(absMoves), 1), avg_move_pct: rd(mean(moves), 1), largest_move_pct: absMoves.length ? rd(Math.max(...absMoves), 1) : null,
            up_count: moves.filter((x) => x > 0).length,
            beat_implied: implied.length ? `${implied.filter((x) => Math.abs(x.mv) > x.imp).length} of ${implied.length}` : null,
            eps_beats: surprises.length ? `${surprises.filter((x) => x > 1).length} of ${surprises.length} beat by more than 1%` : null,
            avg_run_in_10d_pct: rd(mean(ev.map((e) => num(e.pre10Pct)).filter((x) => x != null)), 1),
            avg_first_week_pct: rd(mean(ev.map((e) => num(e.week1Pct)).filter((x) => x != null)), 1),
            prints: ev.slice(-8).map((e) => ({ date: e.date, session: e.session, eps_surprise_pct: rd(e.surprisePct, 1), implied_move_pct: rd(e.impliedMovePct ?? e.impliedMoveEstPct, 1), implied_estimated: e.impliedMovePct == null && e.impliedMoveEstPct != null, move_pct: rd(e.movePct, 1), gap_pct: rd(e.gapPct, 1), first_week_pct: rd(e.week1Pct, 1), run_in_10d_pct: rd(e.pre10Pct, 1), guidance: e.guidance || null })),
            long_run: longRun,
          },
          season: week?.season || null,
          last_call: callRow ? {
            quarter: callRow.quarter || null, date: callRow.callDate || null, published: callRow.published || null, source: callRow.source || null,
            headline: clip(callRow.headline || brief?.headline, 300),
            summary: arr(brief?.execSummary).slice(0, 5).map((x) => clip(x, 300)),
            management_tone: toneOf(callRow.mgmtTone) || toneOf(brief?.mgmtTone), stance: callRow.stance || brief?.mgmtTone?.stance || null,
            analyst_tone: toneOf(callRow.analystTone) || toneOf(brief?.analystTone), eps_verdict: callRow.epsVerdict || brief?.epsVerdict || null,
            guidance: arr(brief?.guidance).slice(0, 10).map((g) => ({ metric: clip(g.metric, 120), value: clip(g.value, 160), period: g.period || null, change: g.change || null })),
            page: `/?tab=calls&s=${sym}`,
          } : null,
        };
        // The date is not always settled: the Calendar's row and, for the
        // Owner, tastytrade's can name another day. Say so rather than show one
        // date as certain (2026-12-26).
        const warnings = [];
        if (results.next_report.date && !results.next_report.reported) {
          const today = etDay(ctx.now()), mine = { date: results.next_report.date, session: results.next_report.session };
          const said = arr(cal?.events).filter((e) => e?.type === "earnings" && e.symbol === sym).map((e) => ({ date: dayOf(e.date), session: e.session, source: `Calendar page${e.source ? ` (${clip(e.source, 40)})` : ""}` }));
          const te = tasty?.rows?.[sym]?.earn;
          if (te?.date) said.push({ date: dayOf(te.date), session: te.session, source: "tastytrade" });
          const other = otherReportDates(mine, said, { todayEt: today, lastReport: lastReportDate(today, hx.events) });
          if (other.length) {
            results.next_report.other_dates = other;
            warnings.push(`DATE_DISAGREES: sources name different days for ${sym}'s next report: ${mine.date} here, ${other.map((o) => `${o.date} from ${o.sources.join(" and ")}`).join("; ")}. Check the company's own announcement before trading around it.`);
          }
        }
        let owner = false;
        if (ctx.principal.owner) {
          const [plan, fc, contracts] = await Promise.all([tryRead(ctx, "earnings-week-plan.json"), tryRead(ctx, "earnings-forecast.json"), tryRead(ctx, "earnings-odds.json")]);
          // earnings-week-plan.json keeps `plans` keyed by symbol (lib/earnings-week.mjs);
          // earnings-forecast.json keeps `companies`, an array of { symbol, forecast }
          // (fixed 2026-12-11: both were read in shapes the files never had, so
          // both fields were null for every stock).
          const p = plan?.plans && typeof plan.plans === "object" ? plan.plans[sym] || null : null;
          const c = arr(fc?.companies).find((x) => x?.symbol === sym) || null;
          results.top_picks_event_plan = p ? { action: p.action || null, side: p.side || null, conviction: p.conviction ?? null, reason: clip(p.reason, 300), votes: p.votes || null, open_trade: p.openTrade ?? null, plan_built_at: plan.builtAtIso || null } : null;
          results.earnings_forecast = c ? forecastBrief(c) : null;
          results.kalshi_contracts = kalshiBrief(contracts, sym);
          owner = true;
        }
        const bounded = boundedJson(results, { maxItems: 12 });
        return envelope(ctx, { tool: "get_earnings_setup", source: { files: [`${sym}.json`, "earnings-week.json", "earnings-calls.json", "calendar.json", ...(owner ? ["earnings-week-plan.json", "earnings-forecast.json", "earnings-odds.json", "tastytrade-metrics.json"] : [])], page: "/?tab=earnings-week" }, payload, owner, warnings, results: bounded.value,
          limitations: ["Past moves are close before to close after the report; an implied move marked estimated was rebuilt from the IV drop, not a saved straddle."] });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "compare_stocks",
      title: "Compare stocks side by side",
      audience: ANY,
      description: "The Compare page as a tool: 2 to 6 covered stocks side by side: price, returns (1 week to 1 year, year to date), distance from the 52-week high and low, 50/200-day averages, relative volume, market value, key technicals and fundamentals (valuation, growth, margins), option IV with its percentile and band, and the next report. The Owner also gets each stock's grade (side, total, the four pillars) and the Valuation lab's modeled value against the price. Saved build data.",
      inputSchema: { type: "object", properties: { symbols: { type: "array", minItems: 2, maxItems: 6, items: { type: "string", maxLength: 12 } } }, required: ["symbols"], additionalProperties: false },
      async run(ctx, args) {
        const syms = [...new Set(args.symbols.map((s) => coveredSymbol(s)))];
        if (syms.length < 2) fail("INVALID_INPUT", "Give at least two different covered stocks.");
        const [wide, ivt] = await Promise.all([tryRead(ctx, "wide-tier.json"), tryRead(ctx, "iv-trending.json")]);
        const wideRows = new Map(arr(wide?.tickers).map((t) => [t.t, t]));
        const ivRows = new Map(arr(ivt?.tickers).map((t) => [t.symbol, t]));
        let grades = null, lab = null, labRows = null;
        if (ctx.principal.owner) {
          grades = (await tryRead(ctx, "grades.json"))?.grades || null;
          labRows = (await tryRead(ctx, VALUATION_LAB_KEY))?.rows || null;
          if (labRows) lab = valuationLabFactory();
        }
        const FUND_RE = /pe$|^pe|peg|growth|margin|yield|debt|beta|roe|roic|fcf|target|ps$|ev/i;
        const rows = await Promise.all(syms.map(async (sym) => {
          const p = await tryRead(ctx, `${sym}.json`);
          const w = wideRows.get(sym), iv = ivRows.get(sym), g = grades?.[sym];
          const f = p?.fundamentals || {};
          const fund = Object.fromEntries(Object.entries(f).filter(([k, v]) => FUND_RE.test(k) && num(v) != null).slice(0, 16).map(([k, v]) => [k, rd(v, 3)]));
          const tech = p?.technicals || {};
          let valuation = null;
          if (lab && labRows?.[sym]) {
            try { const row = labRows[sym]; const a = lab.analyze(row, lab.defaults(row).inputs); valuation = { modeled_value: rd(a.result.value), gap_pct: rd(a.result.gapPct, 1), analysts_target: rd(row.street?.mean) }; } catch { valuation = null; }
          }
          const spot = num(p?.spot) ?? num(w?.sp);
          return {
            symbol: sym, name: w?.n || p?.name || null, sector: w?.s || null, spot,
            change_1d_pct: rd(w?.ch, 2), returns_pct: w?.perf || null,
            off_52w_high_pct: w?.hi52 && spot ? rd((spot / w.hi52 - 1) * 100, 1) : null, above_52w_low_pct: w?.lo52 && spot ? rd((spot / w.lo52 - 1) * 100, 1) : null,
            above_50d: w?.ma50 && spot ? spot > w.ma50 : null, above_200d: w?.ma200 && spot ? spot > w.ma200 : null,
            relative_volume: rd(w?.rv, 2), market_value_usd_bn: w?.mc ? rd(w.mc / 1e9, 1) : null,
            rsi: rd(tech.rsi ?? tech.rsi14, 1),
            fundamentals: Object.keys(fund).length ? fund : null,
            options: iv ? { iv_pct: rd(num(iv.iv) * 100, 1), percentile: iv.pctile ?? null, band: iv.band || null, change_5d_pct: rd(iv.chg5dPct, 1) } : null,
            next_report: dayOf(p?.fundamentals?.nextEarningsDate) || w?.er || null,
            ...(g ? { grade: { side: g.side || null, total: rd(g.total, 1), tier: g.recommendation?.tier || null, pillars: Object.fromEntries(Object.entries(g.pillars || {}).map(([k, v]) => [k, rd(typeof v === "object" ? v?.score : v, 1)])) } } : {}),
            ...(valuation ? { valuation } : {}),
            missing: p ? undefined : "no saved stock file",
          };
        }));
        return envelope(ctx, { tool: "compare_stocks", source: { files: ["<SYMBOL>.json", "wide-tier.json", "iv-trending.json", ...(grades ? ["grades.json"] : []), ...(lab ? [VALUATION_LAB_KEY] : [])], page: `/?tab=compare` }, payload: wide, owner: !!grades,
          limitations: ["Returns and averages come from the wide list's daily closes; fundamentals are the fields saved on each stock's file (names vary by source)."], results: { stocks: rows } });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "screen_wide",
      title: "Screen the S&P 500 and Nasdaq-100",
      audience: ANY,
      description: "Screen the wide list (every S&P 500 and Nasdaq-100 member, about 520 names, plus the covered stocks): filter by GICS sector, market value, relative volume, returns over 1 week / 1 month / 3 months / 1 year / year to date, the 50/200-day trend (above, below, golden or death cross), distance from the 52-week high or low, and days to the next report; sort by any of them. Also returns the market's breadth today and the 'worth a look' list. Rules only, saved daily closes plus hourly marks.",
      inputSchema: {
        type: "object",
        properties: {
          sector: { type: "string", maxLength: 40, description: "GICS sector text (e.g. Information Technology, Energy)." },
          industry: { type: "string", maxLength: 60 },
          min_market_value_bn: { type: "number", minimum: 0, maximum: 100000 },
          max_market_value_bn: { type: "number", minimum: 0, maximum: 100000 },
          min_relative_volume: { type: "number", minimum: 0, maximum: 100 },
          window: { type: "string", enum: ["1d", "1w", "1m", "3m", "1y", "ytd"], description: "Return window for min_return_pct / max_return_pct and the default sort (default 1m)." },
          min_return_pct: { type: "number", minimum: -100, maximum: 10000 },
          max_return_pct: { type: "number", minimum: -100, maximum: 10000 },
          trend: { type: "string", enum: ["above_50", "below_50", "above_200", "below_200", "golden", "death"], description: "golden: 50-day over 200-day; death: under." },
          within_pct_of_high: { type: "number", minimum: 0, maximum: 100, description: "Within this % of the 52-week high." },
          within_pct_of_low: { type: "number", minimum: 0, maximum: 100 },
          earnings_within_days: { type: "integer", minimum: 0, maximum: 120 },
          covered_only: { type: "boolean", description: "Only stocks Mingstreet covers in depth." },
          sort: { type: "string", enum: ["return", "relative_volume", "market_value", "off_high", "change_1d"], description: "Default return over `window`, high first." },
          ascending: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Rows (default 30)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        const { payload } = await readKey(ctx, "wide-tier.json");
        if (payload?.enabled === false) fail("DATA_UNAVAILABLE", "The wide list is switched off.");
        const win = args.window || "1m";
        const today = etDay(ctx.now());
        const has = (s, q) => String(s || "").toLowerCase().includes(String(q).toLowerCase());
        let rows = arr(payload?.tickers).map((t) => {
          const off = t.hi52 && t.sp ? (t.sp / t.hi52 - 1) * 100 : null, up = t.lo52 && t.sp ? (t.sp / t.lo52 - 1) * 100 : null;
          return { t, ret: win === "1d" ? num(t.ch) : num(t.perf?.[win]), off, up, erDays: t.er ? daysBetween(today, t.er) : null };
        });
        if (args.sector) rows = rows.filter((x) => has(x.t.s, args.sector));
        if (args.industry) rows = rows.filter((x) => has(x.t.i, args.industry));
        if (args.min_market_value_bn != null) rows = rows.filter((x) => num(x.t.mc) != null && x.t.mc / 1e9 >= args.min_market_value_bn);
        if (args.max_market_value_bn != null) rows = rows.filter((x) => num(x.t.mc) != null && x.t.mc / 1e9 <= args.max_market_value_bn);
        if (args.min_relative_volume != null) rows = rows.filter((x) => num(x.t.rv) != null && x.t.rv >= args.min_relative_volume);
        if (args.min_return_pct != null) rows = rows.filter((x) => x.ret != null && x.ret >= args.min_return_pct);
        if (args.max_return_pct != null) rows = rows.filter((x) => x.ret != null && x.ret <= args.max_return_pct);
        const T = { above_50: (t) => t.sp > t.ma50, below_50: (t) => t.sp < t.ma50, above_200: (t) => t.sp > t.ma200, below_200: (t) => t.sp < t.ma200, golden: (t) => t.ma50 > t.ma200, death: (t) => t.ma50 < t.ma200 }[args.trend];
        if (T) rows = rows.filter((x) => num(x.t.ma50) != null && num(x.t.ma200) != null && num(x.t.sp) != null && T(x.t));
        if (args.within_pct_of_high != null) rows = rows.filter((x) => x.off != null && -x.off <= args.within_pct_of_high);
        if (args.within_pct_of_low != null) rows = rows.filter((x) => x.up != null && x.up <= args.within_pct_of_low);
        if (args.earnings_within_days != null) rows = rows.filter((x) => x.erDays != null && x.erDays >= 0 && x.erDays <= args.earnings_within_days);
        if (args.covered_only) rows = rows.filter((x) => x.t.tr);
        const key = { return: (x) => x.ret, relative_volume: (x) => num(x.t.rv), market_value: (x) => num(x.t.mc), off_high: (x) => x.off, change_1d: (x) => num(x.t.ch) }[args.sort || "return"];
        rows.sort((a, b) => { const p = key(a), q = key(b); if (p == null) return 1; if (q == null) return -1; return args.ascending ? p - q : q - p; });
        const out = rows.slice(0, args.limit || 30).map(({ t, ret, off, erDays }) => ({
          symbol: t.t, name: t.n, sector: t.s, industry: t.i, covered: !!t.tr, price: num(t.sp), change_1d_pct: rd(t.ch, 2), [`return_${win}_pct`]: rd(ret, 2),
          off_52w_high_pct: rd(off, 1), above_50d: num(t.ma50) ? t.sp > t.ma50 : null, above_200d: num(t.ma200) ? t.sp > t.ma200 : null,
          relative_volume: rd(t.rv, 2), market_value_bn: t.mc ? rd(t.mc / 1e9, 1) : null, next_report: t.er || null, days_to_report: erDays,
        }));
        return envelope(ctx, { tool: "screen_wide", source: { key: "wide-tier.json", page: "/?tab=heatmap" }, payload, owner: false,
          results: { matched: rows.length, rows: out, breadth_today: payload?.today || null, worth_a_look: arr(payload?.worth?.list).slice(0, 10).map((x) => ({ symbol: x.t, why: x.why, change_1d_pct: x.ch, relative_volume: x.rv })) } });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "whats_changed_for_me",
      title: "What changed for me",
      audience: OWNER,
      description: "Since a time you give (default 24 hours, at most 14 days): Top Picks and strategy engine trades opened and closed (with result), grade moves on the stocks you hold plus any 2-point move elsewhere, news flags on open trades, Owner control changes, and what the Owner brief says changed since its last build. Owner only.",
      inputSchema: { type: "object", properties: { since: { type: "string", maxLength: 30, description: "ISO time or YYYY-MM-DD (default 24 hours ago)." }, min_grade_move: { type: "number", minimum: 0.5, maximum: 10, description: "Grade move to list for stocks you do not hold (default 2)." } }, additionalProperties: false },
      async run(ctx, args) {
        ownerOnly(ctx);
        let since = args.since ? Date.parse(args.since) : ctx.now() - DAY_MS;
        if (!Number.isFinite(since)) fail("INVALID_INPUT", "Give `since` as an ISO time or YYYY-MM-DD.");
        since = Math.max(since, ctx.now() - 14 * DAY_MS);
        const after = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) && t >= since; };
        const keys = ["picks-accuracy.json", "engines-record.json", "grades-history.json", "news-positions.json", "owner-controls.json", "owner-market-brief.json"];
        const got = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await tryRead(ctx, k)])));
        const pk = tradesOf(got["picks-accuracy.json"]), en = tradesOf(got["engines-record.json"]);
        const missed = notAtWebull(got["owner-market-brief.json"]);
        const held = heldSymbols(got["picks-accuracy.json"], got["engines-record.json"], missed);
        const trade = (t, by) => ({ made_by: by || t.engine || "Top Picks", symbol: t.symbol, side: t.contract?.structure === "shares" ? "shares" : t.side, opened: t.entryDate || null, closed: t.exitDate || null, status: t.status || null, result_pct: rd(t.optionPnlPct, 1), ...(missed.has(by ? pickTradeId(t) : t.tradeId) ? { note: NOT_AT_WEBULL } : {}) });
        const minMove = args.min_grade_move ?? 2;
        const moves = arr(got["grades-history.json"]?.changes).filter((c) => after(c.date) && (held.has(c.symbol) || Math.abs(num(c.deltaScore) || 0) >= minMove))
          .map((c) => ({ symbol: c.symbol, held: held.has(c.symbol), at: c.date, from: rd(c.prevTotal, 1), to: rd(c.total, 1), move: rd(c.deltaScore, 1), tier: c.curTier || null }));
        const brief = got["owner-market-brief.json"];
        const results = {
          since: new Date(since).toISOString(),
          top_picks: { opened: [...pk.open, ...pk.closed].filter((t) => after(t.entryDate)).map((t) => trade(t, "Top Picks")), closed: pk.closed.filter((t) => after(t.exitDate)).map((t) => trade(t, "Top Picks")) },
          engines: { opened: [...en.open, ...en.closed].filter((t) => after(t.entryDate)).map((t) => trade(t)), closed: en.closed.filter((t) => after(t.exitDate)).map((t) => trade(t)) },
          grade_moves: moves.slice(0, 40),
          // news-positions.json rows (lib/news-positions.mjs): level is the
          // ladder step (flag / tighten / close), rule the thesis killer,
          // acted whether a close was applied, event the news itself (audit
          // fix 2026-12-03: these read action / label / title, which the rows
          // never carry, so all three were null).
          news_flags: arr(got["news-positions.json"]?.rows).filter((r) => after(r.flaggedAt)).map((r) => ({ symbol: r.symbol || r.sym, at: r.flaggedAt, made_by: r.src === "top-picks" ? "Top Picks" : r.engine || null, action: r.level || r.action || null, rule: r.rule || null, acted: r.acted === true, label: r.event?.type || r.label || null, surprise: r.event?.surprise ?? null, title: clip(r.event?.title || r.title, 160) })),
          control_changes: arr(got["owner-controls.json"]?.log).filter((l) => after(l.at)).map((l) => ({ at: l.at, action: l.act, text: l.text, undone: !!l.undone })),
          brief_changes: brief && Date.parse(brief.builtAtIso || "") >= since ? { since: brief.changesSince || null, changes: arr(brief.changes).map((c) => ({ kind: c.kind, title: c.title, page: c.tab ? `/?tab=${c.tab}` : null })) } : null,
          held_now: Object.fromEntries(held),
        };
        const bounded = boundedJson(results, { maxItems: 40 });
        return envelope(ctx, { tool: "whats_changed_for_me", source: { files: keys }, payload: got["picks-accuracy.json"], owner: true, warnings: bounded.reduced ? ["TRIMMED: some lists were shortened; narrow `since`."] : [], results: bounded.value });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "get_data_health",
      title: "Data health",
      audience: OWNER,
      description: "Is the data behind Mingstreet fresh and sound? Each outside data feed's state (ok / stale / failing) from source health, the Sports props scan's feeds (lines, injuries, book prices, extra books, pick'em apps, Kalshi) with PropLine's requests used today against its free daily limit and each sport's own requests and budget level, each Owner desk's saved file with its as-of and stale-at time, the engines' data checks (which feeds are guarded), and the newest audit (pass / warn / fail counts and the failing checks). Filter to problems only with `problems_only`. Owner only.",
      inputSchema: { type: "object", properties: { problems_only: { type: "boolean", description: "Only feeds, desks and checks that are not ok." } }, additionalProperties: false },
      async run(ctx, args) {
        ownerOnly(ctx);
        const [sh, audit, brief, sportsFeeds] = await Promise.all([tryRead(ctx, "source-health.json"), tryRead(ctx, "audit-report.json"), tryRead(ctx, "owner-market-brief.json"), loadFeedHealth(ctx.sportsStore).catch(() => null)]);
        const bad = (s) => !["ok", "available", "pass", "fresh"].includes(String(s || "").toLowerCase());
        let feeds = arr(sh?.sources).map((s) => ({ id: s.id, label: s.label || s.id, provider: s.provider || null, state: s.state || null, note: clip(s.note || s.why || s.detail || null, 200), as_of: s.asOf || s.lastOk || null }));
        let desks = arr(brief?.coverage).map((c) => ({ id: c.id, label: c.label, file: c.key, status: c.status, as_of: c.asOf || null, stale_at: c.staleAt || null }));
        const now = ctx.now();
        desks = desks.map((d) => (d.status === "available" && d.stale_at && Date.parse(d.stale_at) < now ? { ...d, status: "stale" } : d));
        const results = arr(audit?.results ? Object.entries(audit.results) : []).filter(([, r]) => r && ["fail", "warn"].includes(r.state)).map(([id, r]) => ({ id, state: r.state, finding: clip(r.finding || r.summary || null, 240) }));
        // Sports feeds (audit 2026-12-13, SB-4): the props scan's own record.
        const sv = sportsFeeds ? feedHealthView(sportsFeeds, now) : null;
        let sportsRows = sv ? sv.rows : [];
        if (args.problems_only) { feeds = feeds.filter((f) => bad(f.state)); desks = desks.filter((d) => bad(d.status)); sportsRows = sportsRows.filter((r) => !r.ok); }
        return envelope(ctx, { tool: "get_data_health", source: { files: ["source-health.json", "owner-market-brief.json", "audit-report.json"], page: "/?tab=update-checker" }, payload: sh || brief, owner: true,
          // The desk rows are the Owner brief's own coverage list, so a file a
          // scanner wrote after the brief's build still shows its older as-of
          // (2026-12-11: the 17:00 ET OI scan read as the 08:30 one overnight).
          limitations: ["Desk as-of times are as the Owner brief saw them at its last build (desks_checked_at); a scan written since then is not counted. Intraday scans (flow, volume, OI) stop after the close, so they read stale overnight by design."],
          results: {
            feeds: { counts: sh?.counts || null, rows: feeds },
            desks_checked_at: brief?.builtAtIso || null,
            desks,
            data_checks: brief?.desk?.dataChecks || null,
            sports_feeds: sv ? { scanned_utc: sv.updated_utc, rows: sportsRows, propline_quota: sv.propline_quota, propline_by_sport: sv.propline_by_sport } : null,
            audit: audit ? { finished_at: audit.finishedAt || null, overall: audit.overall || null, summary: audit.summary || null, not_passing: results.slice(0, 40) } : null,
          } });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "get_site_settings",
      title: "Owner Settings in force",
      audience: OWNER,
      description: "The Owner Settings page as a read: every setting that differs from its default (label, tab, value, default, whether it changes trading), the settings a repo variable pins, the ones the last build skipped and why, when the build last applied them, and the newest changes. `all: true` lists every setting. Read-only: settings change only on the site. Owner only.",
      inputSchema: { type: "object", properties: { all: { type: "boolean" }, tab: { type: "string", maxLength: 40, description: "Only settings on this tab." } }, additionalProperties: false },
      async run(ctx, args) {
        ownerOnly(ctx);
        const S = await import("../owner-settings.mjs");
        const [doc, applied] = await Promise.all([tryRead(ctx, S.OWNER_SETTINGS_KEY), tryRead(ctx, S.OWNER_SETTINGS_APPLIED_KEY)]);
        const view = S.ownerSettingsView(doc, { today: etDay(ctx.now()), applied, env: ctx.env || null });
        let rows = view.settings.filter((s) => args.all || s.changed || s.pinned || s.vercelOff);
        if (args.tab) rows = rows.filter((s) => String(s.tab || "").toLowerCase().includes(String(args.tab).toLowerCase()));
        return envelope(ctx, { tool: "get_site_settings", source: { files: [S.OWNER_SETTINGS_KEY, S.OWNER_SETTINGS_APPLIED_KEY], page: "/?tab=owner-settings" }, payload: applied ? { builtAtIso: applied.appliedAt } : null, owner: true,
          results: {
            updated_at: view.updatedAt || null,
            changed_count: view.settings.filter((s) => s.changed).length,
            settings: rows.map((s) => ({ key: s.key, label: s.label, tab: s.tab, scope: s.scope, value: s.value, default: s.default, changed: s.changed, high_impact: s.impact === "high" || undefined, warn: s.impact === "high" ? s.warn : undefined, pinned_by_repo_variable: s.pinned || undefined, off_in_vercel: s.vercelOff || undefined })),
            last_applied: applied ? { at: applied.appliedAt, pinned: applied.pinned || [], skipped: applied.skipped || [], top_picks_tag: applied.picksTag || "" } : null,
            recent_changes: arr(view.history).slice(0, 10).map((h) => ({ at: h.at, changes: arr(h.changes).map((c) => ({ key: c.key, from: c.from, to: c.to })) })),
          } });
      },
    },

    // ----------------------------------------------------------------------
    {
      name: "get_running_costs",
      title: "Running costs",
      audience: OWNER,
      description: "The Running costs page as a read: AI spend today (US Eastern day), the average per trading day over the last 10 trading days, this month so far against the month's budget (the daily budget times the month's trading days) and at this pace (the page's projection: the trading-day and closed-day run rates over the days left), calendar-day averages over 7 and 30 days, spend by US Eastern day and provider for the last two weeks, spend by model, and the Anthropic bill when the build could read it. Dollar amounts only. Owner only.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run(ctx) {
        ownerOnly(ctx);
        const H = await import("../ai-cost-history.mjs");
        const raw = await tryRead(ctx, H.AI_COST_HISTORY_KEY);
        if (!raw) fail("DATA_UNAVAILABLE", "No saved AI cost history yet.");
        const hist = H.parseAiCostHistory(JSON.stringify(raw));
        const today = etDay(ctx.now());
        const budget = num(hist.config?.budgetPerTradingDay) ?? hist.target ?? H.AI_COST_TARGET_USD;
        const month = today.slice(0, 7);
        // One row per day as the page builds it (scripts/render/running-costs-client.mjs
        // dayMap): the US Eastern rows the build adds call by call, and the UTC usage
        // rows only for days before those began (fixed 2026-12-11: the month,
        // today and the averages mixed the two, and the projection ran on
        // calendar days, so it read about $57 where the page read about $50).
        const map = new Map();
        for (const d of arr(hist.days)) if (d?.d) map.set(d.d, { ...d, approx: true });
        for (const d of arr(hist.etDays)) if (d?.d) map.set(d.d, d);
        const rows = [...map.values()].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
        const sum = H.summarizeAiCost({ ...hist, days: rows, target: budget }, { today });
        const isTrading = (d) => { const s = sessionForDate(d); if (s) return s.open; const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return wd !== 0 && wd !== 6; };
        const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
        let tdMonth = 0, tdLeft = 0, offLeft = 0, mtdUsd = 0, approx = false;
        for (let d = `${month}-01`; d.slice(0, 7) === month; d = addDays(d, 1)) {
          const trading = isTrading(d);
          if (trading) tdMonth++;
          if (d > today) { if (trading) tdLeft++; else offLeft++; continue; }
          const r = map.get(d); if (!r) continue;
          if (r.approx) approx = true;
          mtdUsd += num(r.usd) || 0;
        }
        // Run rate: the last ten trading days and the last eight closed days before today.
        const tr = [], off = [];
        for (let d = addDays(today, -1); (tr.length < 10 || off.length < 8) && d > addDays(today, -60); d = addDays(d, -1)) {
          const r = map.get(d); if (!r) continue;
          if (isTrading(d)) { if (tr.length < 10) tr.push(num(r.usd) || 0); } else if (off.length < 8) off.push(num(r.usd) || 0);
        }
        const avgTr = mean(tr), avgOff = mean(off) || 0;
        const projected = avgTr == null ? null : mtdUsd + avgTr * tdLeft + avgOff * offLeft;
        const todayRow = map.get(today) || null;
        const top = (obj, n = 6) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, rd(typeof v === "object" ? v?.usd : v, 4)]).sort((a, b) => (b[1] || 0) - (a[1] || 0)).slice(0, n));
        const cfg = hist.config;
        return envelope(ctx, { tool: "get_running_costs", source: { key: H.AI_COST_HISTORY_KEY, page: "/?tab=running-costs" }, payload: { builtAtIso: hist.updatedAt }, owner: true,
          warnings: hist.bill ? [] : ["NO_BILL: no Anthropic bill has been read (the build needs the ANTHROPIC_ADMIN_KEY secret), so every number here is the build's own estimate."],
          limitations: ["Estimated from token counts and list prices, call by call; the provider's bill (when shown) is the real number. Display only: nothing here stops an AI call.", "last_7_avg_usd and last_30_avg_usd are calendar-day averages (weekends and holidays count as days); the budget is per trading day, so compare it with avg_per_trading_day_usd."],
          results: {
            budget_per_trading_day_usd: budget,
            today: { date: today, trading_day: isTrading(today), usd: todayRow ? rd(todayRow.usd, 4) : 0, calls: todayRow?.calls ?? 0, ...(todayRow ? { by_provider: top(todayRow.providers), by_model: top(todayRow.models), by_job: top(todayRow.types, 10) } : {}) },
            avg_per_trading_day_usd: rd(avgTr, 2), trading_days_averaged: tr.length,
            last_7_avg_usd: sum.last7, last_30_avg_usd: sum.last30, last_30_total_usd: sum.total30, days_over_budget_30: sum.overTarget30, max_day_30_usd: sum.max30,
            month: { month, so_far_usd: rd(mtdUsd, 2), budget_usd: rd(budget * tdMonth, 2), trading_days: tdMonth, trading_days_left: tdLeft, at_this_pace_usd: rd(projected, 2), by: approx ? "US Eastern day (earlier days by UTC day)" : "US Eastern day" },
            recent_days: rows.slice(-14).map((d) => ({ date: d.d, trading_day: isTrading(d.d), usd: rd(d.usd, 4), calls: d.calls ?? null, by_provider: d.providers ? top(d.providers) : undefined })),
            bill: hist.bill || null,
            config: cfg ? { monthly_claude_credit_usd: cfg.monthlyCredit ?? null, services: cfg.services || null, at: cfg.at || null } : null,
          } });
      },
    },
  ];
}
