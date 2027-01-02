// Owner settings (2026-11-10, owner request): the Owner Settings page lets an
// Owner change a short, fixed list of switches and numbers on the site instead
// of in the repo. Everything here is an override on top of the code default:
//
//   build  read by the bake. scripts/owner-settings-env.mjs (loaded with
//          `node --import` before scripts/build.mjs) copies the saved values
//          into process.env, so lib/top-picks-config.mjs and the other
//          switches read them exactly as if a repo variable were set. A value
//          already in the environment (a repo variable Sean set) wins and the
//          setting shows as pinned. Changes apply from the next build; Top
//          Picks changes from the next 11:00 or 15:30 ET run.
//   site   read at request time by api/auth/[action].js. These can only turn
//          a feature OFF. "On" means "follow the Vercel setting", so anything
//          switched off in Vercel stays off.
//
// The list is closed on purpose. Models, AI budgets, exits, grading weights,
// conviction bars, schedules, the stock list, secrets and Robinhood approvals
// stay in the repo; there is no track record reset here.
//
// Stored in owner-settings.json: Owner-only, request-time-owned (written only
// by api/auth/[action].js "owner-settings", never by a workflow). Shape:
//   { version, values: { KEY: value }, updatedAt, by, seq,
//     history: [{ id, at, by, kind, changes: [{ key, from, to }], undone? }] }
// A value missing from `values` is the default. from/to null = the default.

import { neverTradeView } from "./never-trade.mjs";
import { COST_PAYERS, COST_BUDGET_DEFAULT } from "./running-costs.mjs";

export const OWNER_SETTINGS_KEY = "owner-settings.json";
export const OWNER_SETTINGS_APPLIED_KEY = "owner-settings-applied.json";
export const OWNER_SETTINGS_HISTORY = 50;
export const OWNER_SETTINGS_VERSION = 1;

// kind: switch (true/false), number, choice. env(v) is the environment string
// for a non-default value. picks: changes which Top Picks trades open, so new
// trades are stamped and the Track Record draws a dated divider.
// tab + group: where the page shows it (a tab, then a section inside it).
// Every key here must be read from process.env at bake or request time.
const tape = (key, label, help) => ({ key, scope: "build", tab: "Market tape", group: "Inputs the tape reads", kind: "switch", default: true, picks: true, label, help });
export const OWNER_SETTINGS_TABS = Object.freeze(["Top Picks", "Market tape", "AI & cost", "Data & desks", "Research", "Engine hooks", "Account limits", "Live site", "Costs"]);
export const OWNER_SETTINGS = Object.freeze([
  // --- Top Picks: engine ----------------------------------------------------
  { key: "PICKS_EVENT_AWARE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Changes which trades open around Fed days, CPI and jobs reports, and earnings. Off makes the engine wait out every event and stops post-shock puts, so far fewer trades open in event weeks.",
    label: "Event plays", help: "Trades through macro events and earnings when the evidence agrees, and post-shock puts. Off = the engine waits out events." },
  { key: "PICKS_MARKET_SIDE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off goes back to one bar of 7 for both sides, skips the AI grader when nothing clears that bar, and lets the macro block stop trades on the market's side too, so far fewer trades open.",
    label: "Market-side lanes", help: "On the side the market favors (puts in risk-off, calls in risk-on) a pick opens from a score of 5; against it, from 8. The AI grader runs every run, and the macro block applies only against the market. Off = the earlier rules." },
  { key: "PICKS_CALL_RELIEF", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off goes back to raising the call bar for as long as the market reads risk-off, even when only rates and oil keep it there and stocks are rising, so calls can stay shut for weeks.",
    label: "Call relief on a rates-only risk-off", help: "When the market has read risk-off for 5 sessions in a row but stocks are not selling off (the index vote is flat or up and VIX, credit and breadth are not risk-off), calls open from the normal bar of 7 instead of 8 and their scores are not cut for the risk-off market. The rates check still stops rate-sensitive calls, and puts keep the risk-off rules. Off = calls stay against a risk-off market however long it lasts." },
  // Stock pay as a cost (2026-12-22, owner: "implement 1-4" from the
  // fundamentals review). Read by lib/stock-pay.mjs and engineSwitches.
  { key: "FCF_AFTER_STOCK_PAY", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off treats pay in shares as free again: companies that hand out a lot of stock look like they make more cash than they do, in the Top Picks score, the Fundamentals engine's rank and the Valuation lab.",
    label: "Count stock pay as a cost", help: "Added 2026-12-22. Free cash flow is read after stock-based pay: the Top Picks free cash flow vote (up or down one point) and the AI grader's line, the free cash flow yield in the Fundamentals engine's rank, and the Valuation lab's cash-flow margin. It uses the last four quarters of the cash-flow statement; a company without both numbers for the same quarters keeps the reported figure. No AI and no new download. Off = the reported figure everywhere." },
  { key: "PICKS_MACRO_CONTEXT", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off removes the guard that keeps calls and puts from fighting the rates, credit and rotation backdrop, so trades can open against the market's direction.",
    label: "Macro context block", help: "Keeps calls and puts off when they fight the rates, credit and rotation backdrop." },
  // Company credit (2026-12-01, owner: "if a company's spread is rising fast
  // and hard it means it could be under distress"). Read by the Top Picks
  // gate (structuralVeto in scripts/build.mjs, gate credit-distress).
  { key: "PICKS_CREDIT_VETO", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off lets a new call open on a company whose own bonds read as distress.",
    label: "Credit distress block", help: "Added 2026-12-01. A new call is not opened on a company whose own bonds read as distress (a spread over Treasuries of 1,000bp or more, or 100bp or more wider than the market in five sessions, or 150bp in twenty). Puts are untouched; a company with no bonds in the funds is never held back. The AI grader reads the company's credit line either way. Off: the bond read never holds back a call." },
  { key: "FLOW_SIGNED", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off brings back the older Unusual flow vote, which counts every flagged call as bullish and every put as bearish even when the trade was a sale. It changes grades and the Flow engine's trades.",
    label: "Signed option flow", help: "The Unusual flow vote and the Flow engine read whether each flagged trade was bought or sold, in delta dollars, confirmed by the next morning's open interest. Off = the older call vs put count." },
  { key: "FLOW_OPEN_WINDOW", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off stops the unusual-flow scan from counting the first half hour after the open, so flags from 9:30 to 10:00 ET disappear again. It changes the Unusual flow vote in grades and the Flow engine's inputs.",
    label: "Flow scan: count the opening half hour", help: "The first scan after the 9:30 open counts each contract's volume since the open (the 9:00 scan is before the open, so there was nothing to compare with). Off = the first in-session scan flags nothing." },
  { key: "FLOW_STOCK_BARS", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off goes back to one 4,000 / 2,000 contract bar for every stock, so mostly NVDA, SPY and MU flag. It changes the Unusual flow vote in grades and the Flow engine's inputs.",
    label: "Flow scan: a bar per stock", help: "Each stock's hourly volume bar is 1% (0.5% past 14 days) of its normal full-day option volume, between 500 and 4,000 contracts, so smaller names can flag. Off = the same 4,000 / 2,000 bar for every stock." },
  { key: "VOLUME_MEASURED_CURVE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off brings back the fixed hour-by-hour volume curve, which expects too little volume in the first hour and too much in the afternoon. Morning volume then reads heavy, which changes the Unusual volume vote, the Volume page and the heatmap.",
    label: "Measured intraday volume curve", help: "What counts as normal volume by each time of day is measured from these stocks' own last 20 sessions. Off = the fixed 25/14/11/11/14/25% hour curve." },
  { key: "VOLUME_SESSION_READ", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off brings back the busiest-single-window read, which gives about half of all names an Unusual volume vote on an ordinary day. It changes grades and the strategy engines' relative volume.",
    label: "Session-so-far volume vote", help: "The Unusual volume vote reads all of today's volume against a normal day by this time, with the move since yesterday's close. Off = the busiest single hour of the day." },
  { key: "PICKS_MACRO_BLOCK_PTS", scope: "build", tab: "Top Picks", group: "Engine", kind: "number", default: 0.5, min: 0.25, max: 1.5, step: 0.25, picks: true,
    label: "Macro block strength", help: "How strongly the macro read must lean against a trade to block it. Lower blocks more trades." },
  { key: "PICKS_SINGLES_DEFAULT", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Changes the structure of every new trade. Off brings back the spread-heavy mix that lost to single options in the 2026 backtest.",
    label: "Single options by default", help: "Single calls and puts unless earnings fall inside the hold or a contract costs more than the cap. Off = the older spread-heavy mix." },
  { key: "PICKS_STRATEGY_AUTO", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off makes every new trade a plain single call or put, including into earnings and when options are very expensive. No debit or credit spreads open at all.",
    label: "Pick the option structure", help: "Chooses single, debit spread or credit spread from the IV level and events. Off = always a single call or put." },
  { key: "PICKS_EDGE_GATE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off removes the brake that raises the bar while the recent record is losing money. In a losing streak the engine keeps opening normal trades.",
    label: "Raise the bar after losses", help: "When the recent record is losing money, only the highest-conviction names may open. Relaxes as the record recovers." },
  // Flagship review changes (2026-11-22). Call hold and shorter contracts on
  // (owner decision after the combination test); the rest off by default.
  { key: "PICKS_SHORT_DTE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "On since 2026-11-22 (owner decision). Off makes new picks buy 30-90 day contracts again (ideal 45-75) instead of 21-45 (ideal 25-35). Shorter contracts lose value faster each day, so a pick that stalls loses more.",
    label: "Shorter contracts (about a month)", help: "New picks buy contracts 21 to 45 days out, ideally 25 to 35, instead of 30 to 90 (ideal 45 to 75). In the combination test 30-day contracts did better on the saved grades and lost less over 20 years. Open trades keep their contracts." },
  { key: "PICKS_SOFT_WAITS", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On lets names held only by the soft entry-timing checks open trades, so more trades open (about 2.5 times as many in the history test). The hard holds and the AI grader's wait still apply.",
    label: "Lift soft timing waits", help: "An entry held only by soft timing checks (one evidence family, direction or structure not yet confirmed, an unproven crowded or countertrend read) no longer waits. Parabolas, event defers, falling knives, reclaim or reversal waits, an unclear stop and a weak payoff still hold it." },
  { key: "PICKS_CALL_HOLD", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "On since 2026-11-22 (owner decision after the combination test). Off puts every NEW single call back on +25% / -50% with the stock stop. The history test liked the hold (on saved grades and over 20 years), but on modeled prices with a few big winners carrying it.",
    label: "Hold exit for calls", help: "New single calls are held a fixed number of sessions with a -60% premium stop, no take-profit and no stock stop, closing early only if the grade flips to the other side. Open trades keep their rules. Off = +25% / -50% with the stock stop." },
  { key: "PICKS_CALL_HOLD_SESSIONS", scope: "build", tab: "Top Picks", group: "Engine", kind: "number", default: 10, min: 5, max: 20, step: 1, unit: "sessions", picks: true,
    label: "Hold exit: sessions", help: "How many trading sessions the hold exit keeps a call (and the shadow exit tests). The history test held up only at 10 to 11." },
  { key: "PICKS_SKEW_RELATIVE", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On lets more puts open as single options in a sell-off, when every put skew is high.",
    label: "Put skew against the market", help: "A put counts as having expensive skew (which forces a spread) only when its skew is well above SPY's, not just high on its own." },
  { key: "PICKS_EDGE_GATE_LAST_N", scope: "build", tab: "Top Picks", group: "Engine", kind: "number", default: 0, min: 0, max: 40, step: 1, unit: "closes", picks: true,
    impact: "high", warn: "A number above 0 lets the losing-streak brake engage much more often, which raises the bar and opens fewer trades after losses.",
    label: "Losing-streak brake: newest closes", help: "Read the newest N decided closes instead of the last 10 days (which held 12 closes about once a quarter, so the brake almost never engaged). 0 = the 10-day window." },
  // --- Top Picks: book and sizes --------------------------------------------
  { key: "PICKS_COUNT", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 6, min: 1, max: 6, step: 1, picks: true,
    label: "Most picks per run", help: "How many actionable picks a run can ship. Capped at 6 so the AI grader never reads more names than today." },
  { key: "PICKS_MAX_OPEN_POSITIONS", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 20, min: 5, max: 30, step: 1, picks: true,
    impact: "high", warn: "Sets how many trades can be open at the same time. Higher means more money at risk at once; lower means new picks wait until trades close.",
    label: "Most open trades", help: "The book's limit. Once this many trades are open, new picks wait for a slot. Open trades are never closed by this." },
  { key: "PICKS_MAX_NEW_PER_FACTOR_RUN", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 2, min: 1, max: 4, step: 1, picks: true,
    impact: "high", warn: "Higher lets one run open more trades in the same kind of stock (for example four tech names at once), so one bad day for that group hits the book harder. Lower can leave good picks waiting.",
    label: "New trades per stock group per run", help: "At most this many new trades from one group (such as tech/AI) in a single run." },
  { key: "PICKS_WATCH_COUNT", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 6, min: 0, max: 10, step: 1,
    label: "Most watch ideas", help: "How many watch ideas show under the picks. Display only; no AI." },
  { key: "PICKS_SINGLE_MAX_COST", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 5000, min: 1000, max: 10000, step: 500, unit: "$", picks: true,
    impact: "high", warn: "Changes which picks are single options and which become spreads. Higher lets one contract cost up to this much, so a single losing trade can lose more money; lower turns more picks into debit spreads.",
    label: "Single option cost cap", help: "One contract of a single costing more than this becomes a debit spread." },
  { key: "PICKS_DISPLAY_ACCOUNT", scope: "build", tab: "Top Picks", group: "Book and sizes", kind: "number", default: 25000, min: 1000, max: 1000000, step: 1000, unit: "$",
    label: "Display account size", help: "The account size used for the suggested position sizes on cards. Display only." },
  // --- Top Picks: events ----------------------------------------------------
  { key: "PICKS_FOMC_ALWAYS_DEFER", scope: "build", tab: "Top Picks", group: "Events", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off lets single options open right before Fed decisions and CPI and jobs reports whenever prediction markets look sure. That is where IV crush and surprises do the most damage.",
    label: "Wait out Fed, CPI and jobs days", help: "Treats those releases as event risk inside the window however sure the odds look. Off = only coin-flip events count." },
  { key: "PICKS_EVENT_RISK", scope: "build", tab: "Top Picks", group: "Events", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off turns off the whole event check: entries are no longer delayed or limited before big scheduled releases.",
    label: "Event risk check", help: "Looks for big scheduled releases inside the entry window and lowers or defers entries before them." },
  { key: "PICKS_PPI_WAIT", scope: "build", tab: "Top Picks", group: "Events", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On brings back the wait before producer prices (about 16 more held sessions a year). Options barely price that report: it added 2 to 7% to one-day options from 2022 to 2026, against 20 to 36% for inflation, Fed and jobs days.",
    label: "Wait out producer prices too", help: "Off since December 2026: new picks no longer wait the two sessions before a producer price report. Each trade opened there keeps what the old rule would have done." },
  { key: "PICKS_STRATEGY_EARNINGS_DAYS", scope: "build", tab: "Top Picks", group: "Events", kind: "number", default: 14, min: 0, max: 30, step: 1, unit: "days", picks: true,
    label: "Earnings window for spreads", help: "Earnings this many days out or fewer counts as inside the hold, so the pick becomes a debit spread." },
  { key: "PICKS_CREDIT_INTO_MACRO_EVENT", scope: "build", tab: "Top Picks", group: "Events", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On lets credit spreads (which sell options) open with a Fed day or CPI inside the hold. A big move after the release can hit the spread's full loss.",
    label: "Credit spreads into macro events", help: "Lets a credit spread open when a macro release is inside the hold. Off keeps credit spreads out of event windows." },
  // --- Market tape ------------------------------------------------------------
  { key: "PICKS_MACRO_REGIME", scope: "build", tab: "Market tape", group: "Overall", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off makes every pick ignore the market tape: no bearish tilt, no size cut and no change to the put bar, even in a risk-off or severe market.",
    label: "Market tape on the picks", help: "The risk-on / risk-off read that tilts the book, cuts size and changes the put bar. Off = picks ignore the tape." },
  tape("PICKS_MACRO_INDEX", "Indexes (SPY and QQQ)", "The overall market's 1-day and 5-day moves."),
  tape("PICKS_MACRO_CREDIT", "Credit spreads", "High-yield spreads and the HYG/LQD ratio."),
  tape("PICKS_MACRO_BREADTH", "Breadth", "Share of covered stocks above their 50 and 200-day averages, and new highs minus new lows."),
  tape("PICKS_MACRO_PUTCALL", "Put/call", "The put/call read from covered stocks' options (or Cboe, see Engine hooks)."),
  tape("PICKS_MACRO_BONDVOL", "Bond volatility (MOVE)", "How much the bond market expects rates to swing."),
  tape("PICKS_MACRO_SENTIMENT", "Fear & Greed", "CNN's Fear & Greed index and its trend."),
  tape("PICKS_MACRO_INFLATION", "Inflation and jobs", "CPI and the unemployment trend."),
  tape("PICKS_MACRO_COMMODITY", "Oil and gold shocks", "Big moves in crude and gold."),
  tape("PICKS_MACRO_NEWS", "War, tariff and Iran headlines", "Geopolitical headlines from the last day."),
  tape("PICKS_MACRO_GLOBAL", "Overnight markets", "Asian and European sessions before the US open."),
  tape("PICKS_MACRO_ROTATION", "Sector rotation", "Defensive versus growth leadership over the past month."),
  // --- AI & cost (each can only lower AI spend; the explicit cache switch is
  // off by default and lowers spend when on) ----------------------------------
  { key: "AI_THESIS", scope: "build", tab: "AI & cost", group: "AI final grader", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off removes the AI's final grade and buy-now/wait call on every pick. The AI can no longer veto a weak thesis, and trades open on the rules alone, which have not been tested without it.",
    label: "AI final grader", help: "The AI grade and buy-now/wait call on the top names. Off saves its AI cost; grades and exits are unchanged and trades are stamped grader off." },
  { key: "AI_THESIS_SEARCH", scope: "build", tab: "AI & cost", group: "AI final grader", kind: "switch", default: true, picks: true,
    label: "Web search before grading", help: "A short Google-grounded search for fresh facts before the grader decides. Off saves that call; the grader judges the site's own data." },
  { key: "CORP_STRUCTURE_AI", scope: "build", tab: "AI & cost", group: "Stock data", kind: "switch", default: true,
    label: "Leadership document reads", help: "One Flash-Lite read of a company's proxy or annual report when a new one is filed (about once a year per company). Off keeps the last read; insider filings still update." },
  { key: "NEWS_EVENTS", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: true, picks: true,
    label: "Structured news events", help: "Added 2026-11-29. The same per-stock news read also lists each company event it finds (type, new or repeat, surprise -2 to +2, horizon, confidence, whether the move already happened), with the stock's 8-K items and the earnings-call changes fed in. About 600 more output tokens on a fresh read, no new call. The news vote and the catalyst vote read exactly as before. Off sends the old prompt and schema." },
  { key: "NEWS_READ_STORIES", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: true, picks: true,
    label: "Better stories for the stock news read", help: "Added 2026-12-22. The per-stock news read also gets the company's stored Alpaca stories (summary and the start of the text) beside the public headlines and 8-K items, puts the ones that name the company first and lists, roundups and opinion pieces last, and reads 8 items instead of the 5 newest. A new company story can cause a fresh read. About $0.15 to $0.40 a trading day more. The page still lists only the public headlines. Off goes back to the 5 newest public headlines; turning it on or off re-reads every stock once (about $0.20). The news read feeds the grade and Top Picks." },
  { key: "NEWS_FACT_CHECK", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: true, picks: true,
    label: "Drop facts newer news has overturned", help: "Added 2026-12-22. Before the stock news read repeats a fact from its last read, an earnings call or the event log (who the CEO is, guidance, a deal, a probe), it is shown the newer stories and filings on the same subject and has to say which facts they overturn. Code checks each answer against the story; a confirmed one is taken out of the read, and the old event is marked superseded so the engine gates, the grader and grade v2 stop reading it. About $0.03 to $0.07 a trading day, no new call. Off keeps the old facts as before; turning it on or off re-reads every stock once (about $0.20)." },
  { key: "NEWS_STORIES_IN_TEXT", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: true, picks: true,
    label: "Use Alpaca facts in the news paragraph", help: "Added 2026-12-22. On (default): the news paragraph and the fundamentals text may state a fact that only the stored Alpaca stories report. Only you and the AI steps that read them (the Top Picks grader, the market themes) get that text; signed-out visitors are never sent it. Off: such a fact is moved to a private note, listed under Company storylines on Open picks. Turn it off first if that text is ever shown to the public, because Alpaca's terms for that have not been checked. The word check behind Off is not perfect. Turning it on or off re-reads every stock once (about $0.20)." },
  { key: "NEWS_FILING_TEXT", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: true, picks: true,
    label: "Press-release text in the news read", help: "Added 2026-12-22. When a company files an 8-K for results, a material agreement, a restructuring, a leadership change, a disclosure or another event, the news read gets the text of its press release (exhibit 99.1) or, without one, the filing's own words, trimmed to the lead and the outlook. Before, it saw only the filing's item list. Two filings a stock at most, each downloaded once from SEC EDGAR (free). No new AI call: about 400 to 900 more input tokens on a read that has one, about a cent a trading day and up to three cents in the peak earnings week. Off sends the filing's item line alone." },
  { key: "AI_TICKER_EXPLICIT_CACHE", scope: "build", tab: "AI & cost", group: "Stock news read", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On moves the stock news read's instructions from the top of each stock's message into Gemini's system instruction slot. The words are the same, but the AI's news and fundamentals read can shift slightly, and that read feeds every grade and Top Picks.",
    label: "Explicit prompt cache", help: "Keeps the stock news read's shared instructions (about 2,900 of the 4,400 tokens in each call) in Gemini's cache during each build, billed at a tenth of the price: about $0.10 to $0.17 a trading day saved if Google accepts it. If Google refuses, that build runs as before. The build log's \"Ticker-judgment prompt cache\" line shows what it saved." },
  // AI upgrades (2026-12-03, build.mjs aiUpgradeOn): each switch only turns
  // its upgrade off, and the guard steps all four down for the day once
  // today's spend reaches it. Off = the settings before 2026-12-03.
  { key: "AI_UPGRADE_GUARD_USD", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "number", default: 5.5, min: 0, max: 50, step: 0.1, unit: "$",
    label: "Upgrade guard", help: "Added 2026-12-03 ($4; $5.50 since 2026-12-07 with the $6 budget). The four AI upgrades below run until today's estimated AI spend reaches this, then use their earlier, cheaper settings for the rest of the day (UTC). It sits under the daily budget on the Costs tab, which stays the hard stop. 0 = no guard." },
  { key: "AI_NARRATIVE_THINKING", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true,
    label: "Narratives and Briefs think first", help: "Added 2026-12-03. The market narratives and the Brief let Sonnet think at medium effort before it writes, instead of answering cold at low effort. With the stories on Sonnet 5.6 (below), it writes them at low effort either way. About $0.15 to $0.35 a trading day more. Off writes them the old way." },
  { key: "AI_NEWS_DEEPER", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true, picks: true,
    label: "Deeper stock news read", help: "Added 2026-12-03. The per-stock news read thinks at medium effort, writes 3 to 5 sentences instead of 2 to 4, and ends with what changed since the last read. About $0.10 to $0.25 a trading day more. Turning it on or off changes the read's instructions, so every stock is read fresh once (about $0.10 to $0.20). The news read feeds the grade and Top Picks." },
  { key: "AI_RESEARCH_DEEPER", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true, picks: true,
    label: "Deeper Top Picks research", help: "Added 2026-12-03. The web research before each Top Picks grade may run up to 5 searches (3 before) and thinks before it lists facts. About $0.15 to $0.25 a trading day more. The grader reads what it finds." },
  { key: "AI_CLAUDE_429_RETRY", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true, picks: true,
    label: "Retry Claude on a rate limit", help: "Added 2026-12-03. When Claude says it is busy and asks to wait 30 seconds or less, the call waits and tries Claude once more (three times while Space out Claude calls is on) before handing the work to the Gemini backup. About $0.01 a day. Off sends it straight to Gemini." },
  { key: "AI_CLAUDE_PACING", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: false, picks: true,
    label: "Space out Claude calls", help: "Added 2026-12-23, off by default. On: the build starts one Claude call every 2 seconds instead of 30 at once, and asks a busy Claude again up to three times instead of once. About 6% of the stock news reads now go to the Gemini backup because Claude is busy; with this on, most stay on Claude. The grade reads them, so a pick can change. The same calls at the same price; a build takes up to about a minute longer." },
  // Sonnet 5.6 for the write-ups (2026-12-23, build.mjs writeupModelNow). The
  // Top Picks grader and every other Sonnet job stay on Sonnet 5.5. The call
  // summaries and the stories have their own switches, off by default: the
  // Earnings engine and the grade read them.
  { key: "AI_BRIEFS_SONNET56", scope: "build", tab: "AI & cost", group: "Write-ups", kind: "switch", default: true,
    label: "Sonnet 5.6 for the Briefs", help: "Added 2026-12-23. The Briefs are written by Claude Sonnet 5.6. It costs the same per word as 5.5 but always thinks first and writes a little more: about $0.05 a trading day more. A Brief it can't finish is asked once more on Sonnet 5.5. No pick, grade or engine reads the Briefs. Off puts them back on 5.5." },
  { key: "AI_CALLS_SONNET56", scope: "build", tab: "AI & cost", group: "Write-ups", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On can change engine trades and the stock news read. They read from the call summary whether a company raised or lowered its guidance. On six earnings calls Sonnet 5.5 gave the same answer twice every time, and Sonnet 5.6 gave a different one on three: two said kept and one said lowered, where 5.5 read neither. Read by hand, 5.6 was right on the lowered one, 5.5 on one of the others, and the third can go either way. Three calls are too few to say which is better.",
    label: "Sonnet 5.6 for earnings calls", help: "Added 2026-12-23, off by default. On: Claude Sonnet 5.6 writes the earnings-call summaries too, for about a cent more a call, up to $0.30 on a busy earnings day. Only new calls are read again. Off keeps them on Sonnet 5.5." },
  { key: "AI_STORIES_SONNET56", scope: "build", tab: "AI & cost", group: "Write-ups", kind: "switch", default: false, picks: true,
    impact: "high", warn: "On moves stock grades. The market stories feed one vote in every grade, and in six side-by-side tests Sonnet 5.6's stories changed that vote for about 16 more of the 84 stocks than usual, nearly always by 1 point and mostly downward. Nothing shows yet which reading is better.",
    label: "Sonnet 5.6 for the market stories", help: "Added 2026-12-23, off by default. On: Claude Sonnet 5.6 writes the market stories too, for about $0.05 a trading day more. New Top Picks trades are stamped while it is on and the Track Record draws a divider. Off keeps the stories on Sonnet 5.5." },
  { key: "AI_WRITEUPS_EXTRA_USD", scope: "build", tab: "AI & cost", group: "Write-ups", kind: "number", default: 0.3, min: 0, max: 2, step: 0.05, unit: "$",
    label: "Most Sonnet 5.6 may add a day", help: "Added 2026-12-23. What Sonnet 5.6 may cost over Sonnet 5.5 in a day (UTC): its thinking, plus a fifth of what it writes for longer text. Past it, every write-up uses 5.5 for the rest of the day. The write-up that crosses the line still finishes, so the default $0.30 keeps a day within about $0.35. It also counts against the daily AI budget on the Costs tab. 0 = no limit of its own." },
  // Nightly AI analyst (2026-12-22, lib/nightly-analyst.mjs): one Sonnet run
  // with code execution after the 19:00 ET job on a trading day, report only.
  { key: "AI_NIGHTLY_ANALYST", scope: "build", tab: "AI & cost", group: "Nightly analyst", kind: "switch", default: true,
    label: "Nightly AI analyst", help: "Added 2026-12-22. After the 19:00 ET job on a trading day, Sonnet reads the day's engine and Top Picks trades, Webull paper fills, Unified Signal record, data checks and AI spend, works the numbers out with code, and writes a short note with 3 to 5 findings and charts (Owner brief, Nightly analyst tab). One run a night, about $0.15 to $0.50. A report only: it changes no pick, grade or trade. Off = no run." },
  { key: "AI_ANALYST_MAX_USD", scope: "build", tab: "AI & cost", group: "Nightly analyst", kind: "number", default: 0.5, min: 0, max: 2, step: 0.05, unit: "$",
    label: "Nightly analyst spending cap", help: "Added 2026-12-22. The most one nightly run may spend. The run stops asking the AI once its cost reaches this and keeps the last note. It also counts against the daily AI budget on the Costs tab and stops first when that runs short. 0 = no run." },
  // Blind check of the AI grader (2026-12-23, lib/grader-check.mjs): a
  // one-time test with its own $6 total, report only.
  { key: "AI_GRADER_CHECK", scope: "build", tab: "AI & cost", group: "Blind check of the grader", kind: "switch", default: true,
    label: "Blind check of the AI grader", help: "Added 2026-12-23. A one-time test: after the close, the Top Picks grader is asked again about the stocks it graded that day, once with the same question and then with our grade hidden, with all our conclusions hidden, and with the direction flipped. It shows whether the grader thinks for itself or agrees with the grade we show it. About $6 in all, at most $1.50 a day, then it stops for good. A report only: it changes no pick, grade or trade. Off = no copies and no reads." },
  { key: "NEWS_TEXT_TEST", scope: "build", tab: "AI & cost", group: "Fuller news text test", kind: "switch", default: true,
    label: "Test: does the story's text help the news read?", help: "Added 2026-12-23. A one-time test: after the 7 PM ET job, the news read reads saved stories from July to mid-December twice, once with the headlines only and once with the story text too, and checks which read called the next two days better. At most $0.60 a night and $9 in all, skipped on a day whose AI spend is already high; it ends by January 12, 2027. A report only: it changes no pick, grade or trade. Off = no reads." },
  // News log (2026-12-24, lib/news-log.mjs): one row a trading day, no AI,
  // report only.
  { key: "NEWS_LOG", scope: "build", tab: "AI & cost", group: "News log", kind: "switch", default: true,
    label: "Daily news log", help: "Added 2026-12-24. After the 7 PM ET job on a trading day, one row is saved on how many sector groups had unusually heavy bad news, how many outlets wrote about each stock and how fast the widest story spread, and how stocks moved on their own good and bad news. After 126 trading days (early July 2027) it gets one verdict on whether any of it says how big the next week's moves are. No AI, no cost. A report only: it changes no pick, grade or trade. Off = no new rows; what was saved stays." },
  // --- Data & desks -----------------------------------------------------------
  { key: "VOLUME_CLOSE_REREAD", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Closing auction volume", help: "The scan just after 16:00 ET waits about six minutes and reads every stock's day volume again, so the closing auction counts. One extra free quote call. Off keeps the 16:00 reading." },
  { key: "PREDICTION_MARKETS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    label: "Prediction-market odds", help: "Kalshi and Polymarket odds for macro releases and earnings. The event risk check uses them. Off skips the fetch." },
  // Company credit (2026-12-01): bond spreads from the iShares USIG / HYG
  // holdings files and ratings from SEC term sheets (lib/company-credit.mjs).
  { key: "COMPANY_CREDIT", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off stops new bond spread and rating reads. The engines' credit gate, the Top Picks distress block and the Valuation lab's company spread then read nothing new.",
    label: "Company credit (bond spreads, ratings)", help: "Added 2026-12-01. Each company's bond spread over Treasuries from the daily holdings files of two free iShares bond funds (investment grade and high yield), its 5, 20 and 60-session trend against the market, a distress read, and its credit ratings from the bond term sheets it files with the SEC. No AI. Off keeps the stored history and attaches nothing." },
  // Red flags in the company's own SEC filings (2026-12-22, lib/filing-flags.mjs).
  { key: "FILING_FLAGS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Red flags in SEC filings", help: "Added 2026-12-22. Watches each covered company for late-filing notices, an auditor change, past statements that can no longer be relied on, and a newest quarterly or annual report that says its reporting controls are not effective or that it may not keep going. Shown on the stock page, the Valuation lab and the MCP; the lab's legal and governance worry reads it (up to 0.9 points on the return investors ask for). One free SEC download per new report, no AI. Changes no grade and blocks no trade. Off keeps the stored reads and attaches nothing." },
  // Market mood line (2026-12-24, lib/market-mood.mjs). Display only.
  { key: "MARKET_MOOD", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Market mood line", help: "Added 2026-12-24. One word on the Market mood page for how fearful the market is (VIX against 3-month VIX, put/call volume, CNN Fear & Greed, risky bonds against Treasuries, company borrowing cost), with how often the S&P 500 fell and rose 5% within a month after days like it. It tells how big the moves may be, not which way. Display only: no pick, grade, engine or trade reads it. No AI, no download of its own. Off hides the line and keeps its stored days." },
  // tastytrade market data (2026-12-10, lib/tastytrade.mjs). Broker data:
  // Owner and engines only; every reader falls back to its earlier source.
  { key: "TASTYTRADE", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off stops the tastytrade read. The engines' IV read for new names, the AI grader's vol line and the report time fill then use our own data only.",
    label: "tastytrade vol metrics and report times", help: "Added 2026-12-10. One login and two calls a build read tastytrade's market metrics for every covered name: IV with its rank and percentile over the past year, IV by expiry, 30, 60 and 90-day realized vol, beta, borrow rate, liquidity and the next report's date and time of day. Saved to an Owner-only file (never on a public page), shown on Quant labs and in the MCP. If the login fails the last rows are kept for up to five days. No AI, no cost. Off writes an empty file." },
  { key: "TASTYTRADE_EARNINGS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off: report dates and times come only from Yahoo, Nasdaq and the Webull backup again, so a name with no date or time there is treated as before.",
    label: "Report dates and times from tastytrade", help: "Added 2026-12-10. For the Top Picks run and the strategy engines: a name with no upcoming report from Yahoo / Nasdaq or the Webull backup takes tastytrade's date, and a report whose time of day is not set takes tastytrade's (before the open or after the close) when both name the same day. That time sets the before-the-open cut-off, the event wait and the implied move. Engines use a backup date only to stay out of a report, never to open a trade. Nothing public reads it." },
  // Report dates that disagree (2026-12-26, lib/report-dates.mjs).
  { key: "REPORT_DATE_CHECK", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    impact: "high", warn: "Off: Top Picks and the engines count to our own report date again, even when Nasdaq, tastytrade or Webull has the report on an earlier day, so a trade can be open through a report.",
    label: "Keep away from the earlier report date", help: "Added 2026-12-26. When Nasdaq, tastytrade or Webull has a stock's next report on an earlier day than ours, the Top Picks run and the strategy engines keep away from the earlier day, as they do for any report, until it passes. A disputed day only holds trades back: it never opens a run-in, a straddle or an earnings pick. A date within 45 days of the last report is ignored. Nothing public reads it. Free, no AI, no extra request." },
  // Schwab market data (2026-12-13, lib/schwab.mjs). Read by the "Read
  // Schwab market data" step (scripts/refresh-schwab.mjs) and build.mjs.
  { key: "SCHWAB", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Schwab market data", help: "Added 2026-12-13. Once a build, after the Owner has signed in to Schwab (/api/auth/schwab-login, good for 7 days), reads Schwab's real-time quotes for every covered name, the 10 biggest gainers and losers of the S&P 500, Nasdaq and Dow, and today's market hours into an Owner-only file (about 10 requests). Market data only: no account is read and no order can be placed. Needs SCHWAB_APP_KEY and SCHWAB_APP_SECRET in Vercel and in the GitHub Actions secrets. No AI, no cost. Off writes an empty file." },
  { key: "CROWD", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    impact: "high", warn: "Off stops new crowd readings. The crowd test that judges the Engine hooks gets no new days while it is off.",
    label: "Crowd & positioning data", help: "The free crowd sources. Off carries the last files forward." },
  { key: "PREDICTION_TRACKER", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Prediction market tracker", help: "Tracks about 160 Kalshi and Polymarket contracts (Fed, economy, policy, politics, geopolitics, commodities, crypto, companies) for the Prediction odds page, and tests them against stock moves. Free public reads, no AI. Off keeps the last files." },
  { key: "HOME_SINCE_LOOK", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "\"Since you last looked\" on Home", help: "Added 2026-12-22. Each full build leaves a two-week list of trades opened and closed, grade moves and news flags in the Owner brief, and Home shows what is new since your last visit on that device. Free, no AI, no extra request. Off leaves the list out and the card goes away." },
  { key: "AI_DISRUPTION", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "AI launch tracker", help: "Reads the six AI labs' official release notes and news once a trading day and adds each new launch to the AI disruption log, tagged by rules. Free, no AI. Off keeps the last log." },
  { key: "CONGRESS_HEARINGS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Congress hearing schedule", help: "Added 2026-12-22. Reads the committee hearings ahead once a trading day and tags the ones whose title or witnesses touch a covered stock, for the event desk's company cards. The Senate's own schedule needs no key; House hearings need the free congress.gov key (CONGRESS_API_KEY, a GitHub secret). No AI. Off keeps the last read." },
  { key: "FEDERAL_REGISTER", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Federal Register rules and orders", help: "Reads the Federal Register once a trading day (rules, proposed rules, presidential documents, and notices that name a covered company or topic, plus tomorrow's filings) and tags each to the stocks it reaches by agency, topic words or company name. Free, no key, no AI; logged for later tests, nothing scores it. Off keeps the last read." },
  { key: "GDELT_NEWS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "News volume and tone (GDELT)", help: "Counts each covered company's news articles over the last day against its usual, once a trading day, and reads the tone when the count spikes. About 80 free requests, one every 5.5 seconds, while the option chains load. No AI; logged for later tests, nothing scores it. Off keeps the last read." },
  // Alpaca data (lib/alpaca/, 2026-12-10, owner: "lets start integrating all
  // our new API into our site features and data"). Free plan only; read by
  // alpacaOn / alpacaSwitches. ALPACA_NEWS_GATE sits with the engines.
  { key: "ALPACA", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Alpaca market data (all parts)", help: "Added 2026-12-10. Reads Alpaca's free market data API with the ALPACA_API_KEY secret: company news with full text, the whole market's most active stocks and biggest movers, and corporate actions on the covered stocks. Free plan, no AI, Owner-only. Off stops every Alpaca request and keeps the stored files; the engines' news gate goes back to GDELT and our own headline counts." },
  { key: "ALPACA_NEWS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Alpaca news archive", help: "Added 2026-12-10. Every story Alpaca carries on the covered stocks, with its full text, saved one Owner file per day, plus a one-time backfill to April 29, 2026 (where Alpaca's archive starts), about two weeks of days per build. Also counts each stock's stories for the engines' news gate. Off reads no news and keeps the archive." },
  { key: "ALPACA_MOVERS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Alpaca most active and movers", help: "Added 2026-12-10. The whole US market's 50 most active stocks by volume and its 50 biggest gainers and losers, read every build (2 requests) and kept 60 days, for the Owner brief and the MCP. Off keeps the last read." },
  { key: "ALPACA_CORP_ACTIONS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Alpaca corporate actions", help: "Added 2026-12-10. Splits, dividends, spin-offs, mergers and name changes on the covered stocks from 30 days back to 90 days ahead, once a day, for the Owner brief and the MCP. Display only. Off keeps the last read." },
  { key: "CROWD_BORROW", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: false,
    label: "Borrow fees (IBKR)", help: "Interactive Brokers' daily borrow-fee file for the crowd page. Off by default: the build machines cannot reach it, and the Market map's option-implied borrow covers each name. On tries the read again." },
  { key: "CROWD_KALSHI_PERPS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Kalshi stock perps", help: "Added 2026-12-22. Kalshi's stock perpetual futures for the crowd page's 24/7 prices tab: price against the last US close, daily funding and open interest, two free public reads a build. Logged as two shadow keys for testing; nothing trades them or reads them into a pick. Off keeps the last read." },
  { key: "CROWD_LEV_FLOWS", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: false,
    label: "Leveraged ETF flows (Yahoo)", help: "Creations and redemptions in the leveraged funds for the crowd page, from Yahoo's share counts and net assets. Off by default: Yahoo stopped sending share counts in mid-November and its net assets have not changed since, so no flow can be measured. On tries the read again." },
  { key: "CORP_STRUCTURE", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Leadership data (SEC)", help: "Board, officers, stakes and votes from SEC filings for each stock's Leadership tab. Free. Off keeps the last data." },
  { key: "QUANT_LABS_TEXT", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Report text (SEC)", help: "Reads each company's newest annual report from the SEC and compares its risk section with last year's, and (since 2026-12-22) its newest quarterly report's risk section with the last full one, a few companies per build. Free, no AI. Off keeps the comparisons already made." },
  { key: "WIDE_TIER", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true,
    label: "Wide tier (market-wide heat map)", help: "Watches the S&P 500 and Nasdaq-100 (about 530 names) with rules only: the Heatmap's Wide view, the sector table, the worth-a-look list and wide breadth on Market map. Free Yahoo reads, no AI, no trades. Off hides the Wide view from the next build (the hourly refresh then leaves it alone) and keeps the stored prices." },
  { key: "NEWS_STORY_MERGE", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    label: "One story across sources", help: "Added 2026-11-29. The same story from several publishers becomes one headline before the news read: the wire or official copy leads, the longest article text is kept and the others are listed as also in. Free. Off reads every copy as before." },
  { key: "NEWS_EVENT_LOG", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "News event log", help: "Added 2026-11-29. Keeps every structured news event with the stock's move 1, 5 and 20 sessions later after the market (beta x SPY) and its sector, and measures each event type on the Evidence board (News events). Owner-only, no AI. Off keeps the last log." },
  { key: "EVENT_LABELS_V2", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true, picks: true,
    label: "Stricter news event labels", help: "Added 2026-12-03 (event desk). Rules only, no AI. Opinion and question headlines (\"Can Target fall 30%?\", \"Worst CEOs of 2026\"), lists and speculation (could, may, chatter) are at most medium; a forecast or long-range target's dollar figure, money a company chose to spend or raise, and events with no direction are not sized high; a regulator, court or deal story with a surprise of 1 needs a filing, wire or second outlet to be high; an article that reports a move (\"Soars 7%\") is read from before that move; priced in needs one daily move per surprise point instead of 1.5. Every rule only lowers a label, so fewer trades are blocked by the engine event gate, and an opinion piece never closes a trade. Off goes back to the 2026-11-29 labels." },
  { key: "EVENT_LABELS_V3", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true, picks: true,
    label: "Serious news reads high, one count per story", help: "Added 2026-12-22. Rules only, no AI. Criminal charges, a late SEC filing and a company's own words that a loss could be material read high impact whatever number the read gave them, and are marked needs review. Every item about one filing, one earnings call or one story counts once, dated from its first report. Needs the stricter labels above. Off goes back to one count per headline." },
  { key: "EVENT_PRICED_GROUP", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true, picks: true,
    label: "Priced in, against the stock's own group", help: "Added 2026-12-22. Whether news is priced in is read from the stock's own move since the story's first report: its move less its beta times SPY and less its group (SMH for chips), against its own usual daily move. Rules and government news is read after the market only, since it moves the whole group. Used by the review list, the engines' event gate, the AI grader's news lines and the Valuation lab. No AI. Off goes back to the move after SPY from each headline." },
  { key: "NEWS_FILING_READ", scope: "build", tab: "Data & desks", group: "Data sources", kind: "switch", default: true, picks: true,
    label: "Read what a leadership filing says", help: "Added 2026-12-22. When a company files an 8-K about its officers or pay (item 5.02), the site opens the filing and works out by rules whether someone left, joined, was reinstated or only had pay changed, so a reinstatement or a pay filing is never logged as a resignation. Up to 10 filings a build from the SEC, each read once. Free, no AI. Off shows the item label only, as before." },
  { key: "EVENTS_SECOND_CHECK", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "choice", default: "on", picks: true,
    options: [["on", "On (applies once it passes)"], ["record", "Record only"], ["off", "Off"]],
    label: "Second check on big news", help: "Added 2026-12-03 (event desk build B). Sonnet reads every news event the rules still call high impact and says high, medium or low, quoting the words its answer rests on; code checks the quote is really in the headline or detail. It can only lower a label, never raise one. Before any verdict counts it is run once on the 40-item answer key and must get 80% or more right without lowering a true high; until then (and always with Record only) verdicts are only shown on the review list and in the MCP. A lowered event stops blocking engine trades, leaves grade v2's long reading, and one lowered to low never closes a trade. At most 40 events a day, within the event desk's daily spend below; about $0.10 to $0.30 a trading day. Off sends nothing." },
  { key: "EVENTS_AI_USD_DAY", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "number", default: 0.6, min: 0, max: 5, step: 0.05, unit: "$",
    label: "Event desk AI per day", help: "Added 2026-12-03. What the event desk's AI (the second check on big news and the event cards' written reads) may spend in one day (ET) before it stops for the day. Sits inside the daily AI budget, which stays the hard stop. 0 stops the event desk's AI." },
  { key: "NEWS_STORYLINES", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Company storylines", help: "Added 2026-12-22. Joins each company's news events and stories across days by subject (CEO, investigations, export rules and so on) into one running story with a status (getting worse, open, settled) and a severity (minor, serious, major). Rules, no AI. Shown on Open picks and in the MCP (get_storylines), and read by the engines' storyline gate. Off keeps the last file and the gate holds nothing back." },
  { key: "NEWS_STORYLINES_AI", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true,
    label: "Sonnet reads serious storylines", help: "Added 2026-12-22. Once a day Sonnet reads up to three serious open storylines that have something new, and writes a short summary, the figures being argued over with who said them, and the next dates. Every quote is checked against its story and anything not found is dropped. At most 3 calls and about $0.30 a trading day, usually about $0.10. Off leaves the storylines to the rules." },
  { key: "EVENTS_DESK", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Event cards and journal", help: "Added 2026-12-03 (event desk build C). A card for each Fed decision, CPI, jobs report and core PCE in the next two weeks, and for the earnings of every stock Top Picks or an engine holds or Top Picks names: the market's guess (Kalshi), how stocks moved on past releases or prints, and the moves to plan for. The MCP's get_event_desk adds what each would do to the paper book in dollars. The journal keeps what the desk said before each event and what happened (the run-up, the day, the day and week after). Changes no trade. Off keeps the last file." },
  { key: "COMPANY_EVENT_CARDS", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Company events on the event desk", help: "Added 2026-12-22. Cards for the dated company events of held, Top Picks and watched stocks: Congress hearings, federal rules taking effect, reports due or late at the SEC, court dates and the calendar's other dated events, each with the move the stock's options hold through that date. Shown and journaled only; no trade idea comes from one. Their short written read shares the event desk's daily AI cap (about $0.01 a day)." },
  { key: "EVENTS_DESK_READ", scope: "build", tab: "AI & cost", group: "AI upgrades", kind: "switch", default: true,
    label: "Event cards: written read", help: "Added 2026-12-03. Sonnet writes a short read (90 words at most) on each event card within four days, once a day per card, using only the card's own numbers; code drops any read with a number the card does not hold. Never suggests a trade. One call a bake at most, about $0.03 to $0.10 a trading day, inside the event desk's daily spend above. Off keeps the cards without a read." },
  { key: "EVENTS_SUGGEST", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Event desk suggestions", help: "Added 2026-12-03 (event desk build D). For events in the next three days the desk suggests defined-risk ideas you can approve or skip on Open picks: protect a held stock whose worst past move costs the paper book more than one engine risk budget (bought at-the-money puts, calls when the book is short it), a capped premium sale (iron condor) when the implied move is rich, stand aside, and a reaction trade on SPY after a CPI or jobs surprise with a one-way record (SPY shares, or a bought call or put); a cheap implied move is shown only. The Earnings engine trades protect ideas on paper, as the Strategy engines setting ENGINES_EVENT_DESK allows; reaction ideas are logged and scored, not traded, unless ENGINES_REACTION_LOG_ONLY is turned off; an iron condor is yours to place by hand. Every suggestion is logged at its price and scored at the 11:00 ET run after the event; after 20 scored, a kind with a negative record stops. No AI. Off makes no new suggestions and keeps scoring the logged ones." },
  { key: "NEWS_READ_SCORE", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "News read accuracy score", help: "Added 2026-12-22. Checks each good or bad call the news read made against the stock's first two sessions after the story, with the market and its sector taken out, and lists the big moves the read skipped, underrated or got backwards. Shown on the evidence board (News read accuracy) and in the MCP's get_event_risk. Measurement only, no AI. Off scores nothing." },
  { key: "NEWS_POSITION_FLAGS", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "News against open trades", help: "Added 2026-11-29. Checks each new event against the stocks held by open Top Picks and engine trades: flag (news against the trade), tighten (flag plus a 2%+ move the same way) or close candidate. Shown on Open picks and in the Owner brief, and logged with what the trade did after. Off checks nothing." },
  { key: "NEWS_POSITION_ACT", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "On lets two kinds of news close an open trade at the next run: a confirmed buyout of the stock (option trades only) and a clear thesis killer (a high-confidence guidance cut or a restatement, bankruptcy or similar from a reputable source, with the stock already down 2% after the market). Off only flags them.",
    label: "Close on buyout or thesis-killer news", help: "Added 2026-11-29. A close candidate from the news check closes the trade at the next run through the existing thesis-broken close (Top Picks) or a news close (engines). Puts have their own rule and switch, below. Every other news flag is log only." },
  { key: "NEWS_POSITION_PUTS", scope: "build", tab: "Top Picks", group: "Engine", kind: "switch", default: true, picks: true,
    impact: "high", warn: "On lets good news close an open put at the next run: a new story with a surprise of +1 or more, high confidence and a reputable source, with the stock already up 2% or more after the market and its own beta. Protective puts and earnings straddle legs are never closed by it. Off only flags those stories, as before.",
    label: "Close puts on confirmed good news", help: "Added 2026-12-22. The mirror of the thesis-killer close: until then a guidance cut closed a call, but a guidance raise never closed a put. Applies to every open Top Picks and engine put; new Top Picks trades carry the rule's date so the Track Record marks the change. Needs the switch above on. No AI." },
  { key: "LEAPS_SCORE", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "LEAPS desk", help: "Scores names for a one- to two-year hold. No AI. Off keeps the last scores." },
  { key: "STOCK_PICKS_MAX", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "number", default: 8, min: 1, max: 24, step: 1,
    label: "Stock picks shown", help: "How many quality-dip names the Stock picks desk lists. No AI." },
  { key: "EARNINGS_FORECAST_ENABLED", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Earnings Forecast refresh", help: "Refreshes the Earnings Forecast desk. Off keeps the last snapshot." },
  { key: "EARNINGS_FORECAST_WINNER", scope: "build", tab: "Data & desks", group: "Owner desks", kind: "switch", default: true,
    label: "Earnings Forecast: use the history test winner", help: "When a forecast rule beats the current one in both halves of the stored history, by more than chance allows, the Earnings Forecast page uses it. Off keeps the current rule; the history test still runs. The Top Picks grader reads the current rule either way." },
  // --- Strategy engines (lib/engines/) ---------------------------------------
  { key: "ENGINES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "on",
    options: [["on", "On"], ["pause", "Manage open trades only"], ["off", "Frozen"]],
    impact: "high", warn: "Frozen stops the engines marking and closing their open paper trades, so open positions stay open until it is back on. Use Manage open trades only to stop new trades and keep the exits working.",
    label: "Strategy engines", help: "The nine rules-only paper engines beside Top Picks: six signal engines and three core engines (Trend follower, Momentum basket, Multi-asset rotation) that hold stock month to month. Manage open trades only opens no new engine trades; Frozen carries their files forward untouched. Changes no Top Pick." },
  { key: "ENGINES_SHARES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines buy shares for slow setups", help: "The call side of the setups that moved the stock too little for an option to pay in the long history test (Technicals pullback and breakout, Reversion capitulation, Earnings drift, the Flow setups, Macro's gold and Asia-fund setups) buys $5,000 of stock instead, as a paper record line that is not placed in Webull. Off puts them back on calls; open share trades still run to their exits. Puts are always options. Changes no Top Pick." },
  { key: "ENGINES_ALLOCATOR", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "advise",
    options: [["advise", "Advise only"], ["on", "On (holds back)"], ["off", "Off"]],
    label: "Engine Allocator", help: "Reads each signal-engine setup's record in today's market type (its own results plus the 2007-2026 history test). Advise only (the default) records its read on every signal trade, holds nothing back, and counts what the trades it would have held back made. On holds back a setup expected to lose there, tracking it as a shadow trade instead (in the history test this lowered the dollar total in both runs). Both record the size it would give a trade (0.1x to 2x, a dollar line only; no lot is resized). Off does not run it. The Trend follower and Momentum basket are not allocated. Changes no Top Pick." },
  // The money-leak fixes (2026-11-17, docs/engines.md "Money-leak fixes"): on
  // by default; off puts that part back for new engine trades. Each is an
  // on/off return to one fixed earlier rule, not an exit or size number.
  { key: "ENGINES_FIX_RETIRE_PUTS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine fix: retire the two losing put setups", help: "Reversion's spike-in-a-downtrend puts (-10.3% a trade over 284 trades in the 2007-2026 history test) and Technicals' range-breakdown puts (-7.2% over 88) open nothing. Off brings them back for new trades. Changes no Top Pick." },
  { key: "ENGINES_FIX_BOUNCE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine fix: cheaper, shorter washout-bounce calls", help: "Reversion's washout bounce buys calls of about 0.3 delta, 14 to 35 days out, with a -60% stop (+7.7% a trade over 884 trades against +0.8% over 981 in the 2007-2026 history test, both halves ahead). Off goes back to the engine's 0.6-delta calls about 25 days out with a -35% stop. Changes no Top Pick." },
  { key: "ENGINES_FIX_SIZE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine fix: option trades buy about $2,000 of premium", help: "Each engine option trade records the number of contracts nearest $2,000 of premium (at least one), so a dear SPY contract no longer outweighs a cheap one in the dollar totals. Results in % are unchanged; the Webull paper account buys the same count (Webull quantities switch). Off goes back to one contract per trade. Changes no Top Pick." },
  { key: "ENGINES_FIX_TEC_SHARES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine fix: 3 ATR stop on Technicals share trades", help: "Technicals' share trades stop 3 ATR under the entry instead of at the setup's own tighter stop or 2 ATR (+0.9% a trade over 1,158 trades against +0.5% over 1,454 in the 2007-2026 history test). Off goes back to the earlier stop for new trades. Changes no Top Pick." },
  // Honest paper trades (2026-11-19, docs/engines.md "Honest paper trades"):
  // on by default; off puts that part back for new engine trades.
  { key: "ENGINES_FILL_BASIS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine trades book the ask and the bid", help: "A new engine option trade records what it would have cost at the ask and what it would have fetched at the bid, so the record counts the spread a real account pays. Stops and targets still fire on the mid. When the chain has no two-sided quote for the held strike, the exit uses the mid less half the spread the contract had at entry, marked as an estimate. Off books the mid both ways, as before. Changes no Top Pick." },
  { key: "ENGINES_SPLIT_GUARD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine trades follow stock splits", help: "When a held stock splits (Sandisk 8-for-1 on 2026-11-20), the engine trade's entry, stop, target and strike are divided by the split ratio and its share or contract count multiplied by it, the way the broker and the OCC adjust a real position, so the split never reads as a loss or trips a stop. A split is read from the price gap since the last mark, checked against Yahoo's split-adjusted history. Off marks the old prices against the new tape, as before. Changes no Top Pick (Top Picks has its own split guard)." },
  { key: "ENGINES_RISK_SIZE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Size engine trades by risk (1 contract up to the cap)", help: "Each new engine option trade buys 1 contract up to the contract and premium caps below (200 contracts or $200,000 of premium unless set, whichever comes first) so that it risks about the risk budget below: the whole premium for an option expiring within 30 days, the premium times the stop times 1.25 for a longer one. Share trades buy the budget divided by entry minus stop (at most the share cap below, $250,000 unless set). A contract dearer than twice the budget is not bought; a call signal buys shares instead. The Webull paper account buys the same count (Webull quantities switch). Off goes back to about $2,000 of premium a trade. Changes no Top Pick." },
  // Per-engine sizing in units of the account (2026-12-02, owner: "I would
  // want the engine to determine their sizing based off their percieved risk
  // and strategy"; lib/engines/nav-sizing.mjs). Read by runEngines in
  // lib/engines/index.mjs and, at request time, by the Webull mirror.
  { key: "ENGINES_NAV_SIZING", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Changes the size of every new engine trade, core holding and Top Picks order at Webull: each is set from the paper account's value instead of fixed dollars, so trades on a $10M account are about 30x the old size. Open trades keep their size.",
    label: "Size engine trades from the account's value", help: "Added 2026-12-02. Each signal engine risks its own share of the account a trade, set by how it trades: Reversion and Macro 0.20%, Technicals 0.12%, Fundamentals 0.10%, Flow and Earnings 0.08%, Downside 0.05% (the whole premium of a hedge put); Top Picks at Webull 0.10%. Each share moves 0.5x to 1.5x with the engine's own record once it has 30 closed trades, at most 0.1x a week. The engine still sizes from its own stop, premium at risk or a report's typical move, and its own conviction. Core holdings are 10% (Trend), 1% a name (Momentum) and 3% a fund (Rotation) of the account. Caps: one share position 3% of the account, one option's premium 0.5% and 10% of its open interest, one stock 5%, open risk 6%, option premium 10%, engine stock 75% (unless the cap on open engine stock is set), and the Webull account keeps 15% in cash. The account value is the Webull paper account's net liquidation value, read by the mirror, or the value below. Off, or no value under 5 days old (5 so a long weekend keeps the account sizing): the fixed-dollar sizing below. Trials keep their fixed lots. Changes no Top Pick." },
  { key: "ENGINES_NAV_RISK_SCALE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 1, min: 0.25, max: 2, step: 0.05, unit: "x",
    impact: "high", warn: "Multiplies the risk every engine trade and Top Picks order at Webull takes while sizing from the account's value. 2x doubles what each trade can lose at its stop; caps in % of the account still apply.",
    label: "Scale on every engine's risk share", help: "Added 2026-12-02. One multiplier on each engine's share of the account a trade (and Top Picks' 0.10% at Webull): 0.5x halves every trade, 2x doubles it. The account caps do not move. Used only while sizing from the account's value is on. Applies to new trades." },
  { key: "ACCOUNT_NAV_USD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 0, min: 0, max: 100000000, step: 10000, unit: "$",
    impact: "high", warn: "Once set, engine trades size from this account value whenever the Webull paper account's own value has not been read in the last 5 days.",
    label: "Account value when Webull's is not read ($)", help: "Added 2026-12-02. Engine sizing reads the Webull paper account's net liquidation value, saved by the mirror at each run. When that read is missing or more than 5 days old, this value stands in. 0 = none: the last value Webull gave then stands for up to 45 days (added 2026-12-22, for when the site is down), and after that the fixed-dollar sizing is used." },
  { key: "ENGINES_RISK_USD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 10000, min: 500, max: 10000, step: 250,
    label: "Engine risk budget per trade ($)", help: "What one engine trade may lose at its stop (or its whole premium for a short-dated option), before the conviction multiplier. $10,000 unless set ($2,000 until 1 December 2026). A contract dearer than twice this is not bought, and none over $5,000 is ever picked. Used only while sizing by risk is on, and not while sizing from the account's value (above) has a value. Applies to new trades. Changes no Top Pick (Top Picks at Webull use $2,000 unless this is saved here)." },
  // The contract cap (2026-11-20, owner: "both to 25 and we can raise or
  // lower in owner settings"; 10 before; 2026-11-23, owner: "Options up to
  // 200 contracts per trade or a limit of $200,000 whichever first"). Read by
  // engineSwitches in lib/engines/config.mjs. A cap other than 10 is a new
  // dated rules version on each signal engine, and changing it (or the
  // premium or share cap) later is logged as a rule change.
  // New signal-engine trades a run, all engines together (2026-11-23, owner:
  // "the signal engines should be able to open at most 15 instead of 5 new
  // trades per run", then "actually raise it to 20"). Read by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_PER_RUN_TOTAL", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 20, min: 1, max: 25, step: 1, unit: "trades",
    impact: "high", warn: "Changes how many new signal-engine trades one Top Picks run may open across all engines, in the record and in the Webull paper account. More trades a run means more open positions and more money at risk at once; no entry bar moves.",
    label: "Most new engine trades a run (all engines)", help: "Added 2026-11-23 (5 before). Each 11:00 and 15:30 ET run, the signal engines take turns opening trades that already pass their own entry bar, free slots and own per-run limit, until this many are open. It never lowers a bar or adds a weaker setup: it only stops turning away passing trades once the book has room. Core holdings and paper trials are not counted. The Webull paper account sends what fits Webull's call limits at once and the rest at the follow-up checks two minutes apart. Changes no Top Pick." },
  { key: "ENGINES_MAX_QTY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 200, min: 1, max: 200, step: 1, unit: "contracts",
    impact: "high", warn: "Changes how many contracts every new engine option trade can buy, in the record and in the Webull paper account. A higher cap lets a cheap contract or a high-conviction trade buy more, so a loss costs more dollars; the engine record splits at a new rules version.",
    label: "Most contracts an engine trade buys", help: "The cap on risk sizing: each new engine option trade buys 1 contract up to this many (200 since 2026-11-23; 25 before), and never more premium than the cap below, whichever comes first. Every trade records the cap and whether the cap set its size. The Riskier dial stops here too. Used only while sizing by risk is on. Trades already open keep their size. Changes no Top Pick." },
  { key: "ENGINES_MAX_PREMIUM_USD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 200000, min: 1000, max: 1000000, step: 1000, unit: "$",
    impact: "high", warn: "Changes how much premium every new engine option trade can buy, in the record and in the Webull paper account. A higher cap lets a big trade spend more, so a loss costs more dollars; the engine record logs a rule change.",
    label: "Most premium an engine option trade buys ($)", help: "Added 2026-11-23. A risk-sized engine option trade buys at most this much premium (contracts x price x 100), whichever of this and the contract cap comes first; never under one contract. The risk budget usually sets a smaller size. Trades already open keep their size. Changes no Top Pick." },
  { key: "ENGINES_SHARES_MAX_USD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 250000, min: 1000, max: 1000000, step: 1000, unit: "$",
    impact: "high", warn: "Changes how much stock every new risk-sized engine share trade can buy, in the record and in the Webull paper account (inside the Webull stock order range). The engine record logs a rule change.",
    label: "Most stock an engine share trade buys ($)", help: "Added 2026-11-23 ($25,000 before). A risk-sized engine share trade buys the risk budget divided by entry minus stop, at most this much stock. The total across open engine stock has its own cap (Account limits). Trades already open keep their size. Changes no Top Pick." },
  { key: "ENGINES_SIZE_MULTIPLIER", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine conviction multiplier (0.5x to 2x)", help: "Scales the risk size up or down from a stated read: how far the score clears the bar, the Allocator's read for the setup in today's market type, whether the stock's options are cheap or rich against its own history, the spread, and how many trades are already open in the name and its sector group. Every trade shows each part and the flat size beside it, and the engines page shows both records. Off keeps the flat risk size. Changes no Top Pick." },
  { key: "ENGINES_TEC_SHARES_ONLY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Technicals trades shares only", help: "The squeeze's up side buys shares instead of calls, and the squeeze's down side and the downtrend rally fade (both puts) open nothing; they stay listed as retired. Off brings the squeeze calls and puts and the rally fade back for new trades. Changes no Top Pick." },
  { key: "ENGINES_CRASH_STANDASIDE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Reversion stands aside after a crash day", help: "Reversion's washout bounce opens nothing when the stock fell 7% or more in one day during the five sessions before the signal (flagged trades lost 12.6% a trade on real option prices, in both halves of 2007-2026). The skip is listed with its reason. Off takes those trades again. Changes no Top Pick." },
  { key: "ENGINES_FEAR_BOUNCE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Extreme-fear bounce test", help: "A labeled test on the Reversion engine: when the fear and greed index is under 25, a washout buys one call and a shares twin, each with its own Webull fills and its own record line, and stands aside after a 7% one-day drop. It never shares a contract with another trade, and it leaves a name the RSI(2) dip paper trial holds. On real option prices this lost 9.3% a trade in 2007-2026, so it is here to measure, not to trust. Off opens no new test trades. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_EARNINGS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Earnings & events: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_MACRO", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Macro: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_TECHNICALS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Technicals: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_FUNDAMENTALS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Fundamentals: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. While Fundamentals shares only (no puts) is on (the default since 2026-12-07), Fundamentals buys shares whatever this says. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_FLOW", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Flow: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. Changes no Top Pick." },
  { key: "ENGINES_INSTRUMENT_REVERSION", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "both",
    options: [["default", "Each setup's own"], ["options", "Options only"], ["shares", "Shares on the up side"], ["both", "Both: an option and a shares twin"]],
    label: "Reversion: what its trades buy", help: "Both (the default since 2026-12-02) buys the option and a shares twin for every call signal, each scored on its own line, so bullish signals buy calls again beside their shares. Each setup's own keeps the setup's choice: options, or shares on the up side where the history test showed the stock moves too little for an option. Options only buys a call or put for every trade. Shares on the up side buys stock for every call signal. Puts are always options: the engines never short stock. Applies to new trades; open trades keep what they bought. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_RSI2_DIP", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: RSI(2) dip in an uptrend (shares)", help: "Unproven, on paper to prove itself. Reversion buys $5,000 of a stock above its 200-day when its 2-day RSI is under 5 and sells on a close back above the 5-day average or after 10 sessions. In the 2007-2026 test it made +0.62% a trade over 4,181 trades in both halves, ahead of random days on the same stocks, but not by enough to clear the bar for the number of ideas tried. Off retires it for new trades. Needs engine share trades on. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_FEAR_INDEX", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: index funds after extreme fear (shares)", help: "Unproven, on paper to see how it does live. The day after CNN Fear & Greed first closes under 25, Macro buys $5,000 each of SPY, QQQ and IWM and holds them 20 sessions, with no stop or target. In the engines' 2007-2026 history test on our rebuild of Fear & Greed it made +1.0% a trade over 216 trades (63% wins) but lost in 2008, 2020 and 2022, so it is not proven. Off retires it for new trades. Needs engine share trades on. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_BIG_ORDER", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: Webull big-order buying (shares)", help: "Untested, on paper to learn from live data (added 2026-11-20). The Flow engine buys $5,000 of a stock above its 50-day when Webull's capital flow shows large orders net buying at least 10% of everything traded over the last five sessions and net buying on the latest one, and holds it up to 10 sessions with a 2 ATR stop and a 3 ATR target. Webull keeps only five days of order flow, so it has no history test. Off retires it for new trades. Needs engine share trades on and the Webull order flow log. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_OPTION_SURGE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: call volume surge (shares)", help: "Untested, on paper to learn from live data (added 2026-11-20). The Flow engine buys $5,000 of a stock above its 50-day and rising today when today's flagged option volume 7+ days out holds $500k+ of call premium and 70%+ of the flagged premium is in calls. Most hourly prints have no readable bought or sold side, so the stock's own move stands in for it. Holds up to 10 sessions with a 2 ATR stop and a 3 ATR target. Off retires it for new trades. Needs engine share trades on. Changes no Top Pick." },
  { key: "ENGINES_ROTATION", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Multi-asset rotation engine (live paper test)", help: "Added 2026-11-20. Each month it holds up to three of ten funds (SPY, QQQ, IWM, SMH, TLT, GLD, SLV, USO, EWY, KWEB), the strongest by their average 3, 6 and 12-month rise, each only while above its 10-month average and ahead of T-bills; $10,000 each in shares, bought in the Webull paper account too. A multi-asset trend book did worse than the Trend follower in the 2007-2026 review, so this is a live test. Off opens no new holdings (open ones stay until you close them or switch it back on). Changes no Top Pick." },
  { key: "ENGINES_CONV_NO_SCORE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Reversion and Macro: conviction size leaves out the score", help: "Added 2026-11-20. In the 2007-2026 history test Reversion's 80-84 scores lost 5.2% a trade and Macro's 75-79 scores lost 4.1%, worse than their lower scores, so on these two engines the conviction multiplier leaves the setup score out and sizes from the Allocator, the option price and what is already open. Other engines keep it. Off puts the score back. Changes no Top Pick." },
  { key: "ENGINES_RUNIN_BY_IV", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Earnings run-in buys shares when options are rich", help: "Added 2026-11-20. The pre-earnings run-in's up side buys shares when the stock's options are rich or very rich against its own history (before, it bought calls and skipped very rich options) and calls otherwise; either way it is closed before the report. Off goes back to calls only. Needs engine share trades on. Changes no Top Pick." },
  // Downtrend pack (2026-11-20, owner: "We can increase fundamentals from 2
  // puts to 5 puts allowance", "Our engines should all be news aware too and
  // adjust based on sentiment", "for puts we can cap it at 10 contracts
  // max"). Read by engineSwitches in lib/engines/config.mjs; each is a new
  // dated rules version on the engines it reaches.
  { key: "ENGINES_DOWNSIDE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Downside puts engine (live paper test)", help: "Added 2026-11-20. Buys puts only, and only while the market tape Top Picks uses reads risk-off or severe risk-off: on stocks that just lost their 200-day after a run above it, with a falling 50-day and weaker than the S&P over three months. The bubble tracker, hikes priced and a news spike with a souring tone raise its score; it stands aside before a report and when options are very rich. Half the risk budget a trade (half again in extreme fear), at most 10 contracts, 4 open at most. In the 2007-2026 history test puts on stocks losing their 200-day lost money under every market gate that could be tested, so this is a live test. Off opens no new puts (open ones run to their exits). Changes no Top Pick." },
  { key: "ENGINES_PUT_MAX_QTY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 100, min: 1, max: 200, step: 1, unit: "contracts",
    impact: "high", warn: "Changes how many contracts every new engine put can buy, in the record and in the Webull paper account; the engine record splits at a new rules version.",
    label: "Most contracts an engine put buys", help: "Added 2026-11-20 (10; 100 since 2026-11-23). A risk-sized engine put buys 1 contract up to this many, and never more premium than the put premium cap below, whichever comes first (and never more than the caps above, which calls keep). The Riskier dial stops here too for puts. Used only while sizing by risk is on. Trades already open keep their size. Changes no Top Pick." },
  { key: "ENGINES_PUT_MAX_PREMIUM_USD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "number", default: 100000, min: 1000, max: 1000000, step: 1000, unit: "$",
    impact: "high", warn: "Changes how much premium every new engine put can buy, in the record and in the Webull paper account; the engine record splits at a new rules version.",
    label: "Most premium an engine put buys ($)", help: "Added 2026-11-23. A risk-sized engine put buys at most this much premium, whichever of this and the put contract cap comes first (never more than the calls' premium cap). Trades already open keep their size. Changes no Top Pick." },
  { key: "ENGINES_FUN_PUTS5", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Fundamentals holds up to 5 puts", help: "Added 2026-11-20. The Fundamentals engine holds puts on up to the five worst-ranked names (was two) and calls on the three best, eight trades in all. Since 2026-11-28 this applies only while \"Fundamentals puts only in a downtrend\" is off (that rule holds five puts since 2026-12-01, three before). Off goes back to two puts and five slots; open puts run to their exits. Changes no Top Pick." },
  { key: "ENGINES_NEWS_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines read the news before a new trade", help: "Added 2026-11-20. When a stock's news volume (GDELT) is at least twice its usual and the tone of that news turned down by a point or more against the six days before, the signal engines open no new call or share trade on it; when the tone turned up as much, no new put. The held-back trade is tracked as a shadow trade, so the gate gets its own record. A stock with no news read is never blocked. Core engines are not gated (they check their holdings monthly). Off: no news gate. Changes no Top Pick." },
  { key: "ENGINES_TAPE_SIZE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine longs shrink with market risk", help: "Added 2026-11-20. New signal-engine calls and share trades are sized by the market tape Top Picks uses (indexes, VIX, dollar, yields, the Fed path, credit, breadth, fear and greed and more), with its own multiplier: 0.8x on a fragile tape, 0.6x to 1x risk-off by stress, 0.4x severe risk-off. Puts keep their full size; paper trials keep their fixed lot. Every trade records the tape and the multiplier. Off: longs keep their full size. Changes no Top Pick." },
  // Scorecard pack (2026-11-21, owner chose "Scorecard, brake, variants" on
  // the 2026-11-20 engine scorecard review). Read by engineSwitches in
  // lib/engines/config.mjs; the first two are a new dated rules version.
  { key: "ENGINES_LOSER_BRAKE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine loser brake (half size for a losing setup)", help: "Added 2026-11-21. A setup whose own record (the 2007-2026 history test on real option prices plus every live and shadow close since) has 30 or more closes and a t value under -1 is sized at half, never under a quarter after the market-risk step and never skipped, so it keeps gathering live data instead of being retired. It only ever sizes down, and a setup that recovers is back to full size at the next run. On 2026-11-21 it brakes Reversion's washout bounce calls, the extreme-fear bounce calls (already one contract) and Macro's yields-rising TLT puts. Off: no setup is braked. Changes no Top Pick." },
  { key: "ENGINES_TEC_NO_SCORE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Technicals: conviction size leaves out the score", help: "Added 2026-11-21. In the 2007-2026 history test Technicals' 60-64 scores lost 0.84% a trade in both halves while higher scores earned, and sizing by the score cost the engine about $29,000, so its conviction multiplier leaves the score out (as on Reversion and Macro) and sizes from the Allocator and what is already open. Off puts the score back. Changes no Top Pick." },
  { key: "ENGINES_VARIANTS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine variant shadows (one changed variable each)", help: "Added 2026-11-21. Paper copies of an engine with exactly one variable changed (an entry bar, a stop, options or shares, a contract window, a budget), each with a stated hypothesis, run on the same data in the same runs, so the paired difference is the change. Nine to start, at most three an engine. They never send an order to Webull and never touch Top Picks, the Allocator, engine learning or the live record; a variant needs 30 paired closes and a t value of 2.4 before it is called ahead, and promoting one is your call. Shown on the Strategy engines page, Experiments. Off: no variant runs (their books are kept). Changes no Top Pick." },
  // VIX and rates pack (2026-11-21, owner: "Build all five, one PR"), from
  // the rotate-out-of-tech vs hedge test. Read by engineSwitches in
  // lib/engines/config.mjs; each is a dated rules version on its engines.
  { key: "ENGINES_VIX_PAUSE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Pause new tech longs while the VIX is rising", help: "Added 2026-11-21. When the VIX jumps while still under 25 (up 20% in five sessions, or 25% above its 50-day average), the signal engines open no new call or share trade on tech stocks or index funds (SPY, QQQ, IWM and the like) until the VIX closes back under its 50-day average. Puts, paper trials, non-tech stocks and Reversion (whose dip buys are what a VIX jump sets up; pausing them cost about half its profit in the history test) are not paused; the held-back trades are tracked as shadow trades. On a list of every engine trade the pause cut the worst drawdown by about a fifth for about 5% less profit; inside the engines' own 2007-2026 history test it was about even and trimmed drawdowns a little. Off: no VIX pause. Changes no Top Pick." },
  { key: "ENGINES_HIKE_PAUSE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: false,
    label: "Pause new tech longs while hikes are priced", help: "Added 2026-11-21. While the 2-year Treasury yield is at least 0.5 points over fed funds (the market pricing rate hikes) and QQQ closes under its 200-day average, the signal engines open no new call or share trade on tech stocks or index funds. Puts, paper trials, non-tech stocks and Reversion are not paused; held-back trades are tracked as shadow trades. A weak result in the test (about even). Off by default since 2026-11-22 (owner). Off: no rate pause. Changes no Top Pick." },
  { key: "ENGINES_MOM_SECTORS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Momentum moves to non-tech sectors when tech breaks down", help: "Added 2026-11-21. At the monthly check, when QQQ closes a month under its 10-month average while SPY does not, the Momentum basket holds the three strongest of nine non-tech sector funds (XLP, XLV, XLU, XLE, XLF, XLI, XLB, XLY, XLRE) instead of tech stocks, $10,000 each, ranked like the rotation engine and only while above their own 10-month average and ahead of T-bills. Bought in the Webull paper account too. Uses the wide tier's stored closes; with the wide tier off it stays on stocks. With the volatility target below, Momentum's worst drop in the 2007-2026 history test went from -40.8% to -29.5% for 0.6 points a year less. Off: Momentum always holds stocks (or TLT when SPY breaks). Changes no Top Pick." },
  { key: "ENGINES_VOL_TARGET", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Momentum sizes new lots to a volatility target", help: "Added 2026-11-21. Each new monthly Momentum lot is sized so the basket's past six months of daily swings point to about 35% a year; when the basket swings more, each lot is cut down (never below a tenth, never above full size) and the rest stays in cash. Holdings already open keep their size. The rotation engine was tried at 20% and is left out (it lost more return than it saved in drawdown). Off: full lots. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_VIX_ROLLOVER", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: buy QQQ when a VIX spike rolls over (shares)", help: "Added 2026-11-21. Unproven, on paper to prove itself. After the VIX has closed at 25 or more within ten sessions and then closes 15% under that peak, Macro buys $25,000 of QQQ (the Webull stock order cap) and holds it 20 sessions with no stop or target. In the engines' 2007-2026 history test: 72 trades, 69% up, +2.0% a trade and about $35,000 in all, though random entries in the same fund made +1.3%, so most of it is QQQ's own rise. Off retires it for new trades. Needs engine share trades on. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_STRADDLE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: earnings straddle when options are cheap", help: "Added 2026-11-27. Unproven, on paper to prove itself. At the 15:30 ET run before a report whose time is known, when a stock's last 8 report-day moves average at least 1.15 times the move its at-the-money straddle prices, the Earnings engine buys the call and the put at that strike in the first expiry that outlasts the report (about the risk budget, $10,000 unless set, for the pair) and sells both at the 11:00 ET run on the reaction day, with no stop or target. At most 2 a day and 4 open; both legs go to the Webull paper account. In the 2026-11-26 event study (AAPL, AMZN, IBM, GS since 2011, real pre-report implied moves) this cheap side made +44% a straddle over 99 prints and the rich side lost 26%; on the site's own 2026 prints the cheap side made +40% over 18, but three names carried it. No AI. Off retires it for new trades (open ones are still sold on schedule). Changes no Top Pick." },
  // Event desk trades (2026-12-04, owner: "We can let the engines execute
  // the trades whatever engines fits this"; "Doesn't have to be every event
  // just any event we have visibility on"). Read by eventDeskMode in
  // lib/engines/config.mjs.
  { key: "ENGINES_EVENT_DESK", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "auto",
    options: [["auto", "Engines trade them"], ["approved", "Only ideas I approve"], ["off", "Off"]],
    impact: "high", warn: "Engines trade the event desk's ideas on paper in the Webull account: protective puts before an earnings report on a stock the book holds (and a SPY reaction trade after a CPI or jobs surprise, only while the setting below is off). Off stops new ones; open ones still close at the 11:00 ET run after the event.",
    label: "Engines trade event desk ideas", help: "Added 2026-12-04. The Earnings engine buys the protective puts the event desk suggests before a report on a stock the paper book holds, and, only while \"Only log the reaction trade\" below is off, the Macro engine takes the SPY reaction trade after a CPI or jobs surprise (SPY shares when its options are rich, a call when they are not; a put on the down side, never short stock). Only events with real visibility: a known report time (before the open or after the close), 6+ past report moves, a known largest move and a priced move; a reaction trade only when its own past record says one way 75%+ of the time. Both are paper trials with their own slots (3 and 1, at most 3 new a day), sized to the risk budget, and close at the 11:00 ET run after the event. The iron condor idea stays place-by-hand (four legs). Skip on the Open picks card always stops an idea. Only ideas I approve waits for your Approve. No AI. Changes no Top Pick." },
  // Build 39 of the 2026-12-22 build list (owner's yes that night): the
  // reaction trade is logged, not traded. Read by engineSwitches.
  { key: "ENGINES_REACTION_LOG_ONLY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Only log the reaction trade", help: "Added 2026-12-30. After a CPI or jobs surprise the event desk still writes down its SPY reaction idea at its price and scores it at the 11:00 ET run the next day, but the Macro engine does not trade it: the engine can only buy from the 11:00 ET run on, once most of the move is over. Replayed on past reports, from SPY's open that day to the next open, it won 1 of 10 and lost 0.35% of SPY's price on average; ten cases are too few to prove it loses, so the log goes on. Off lets the Macro engine trade it again, as the setting above allows. Protective puts are not touched. A change is a dated rules step on the Macro engine. No AI. Changes no Top Pick." },
  // Logic audit fixes (2026-11-21, owner: "Build all 6 fixes" on the engine
  // logic audit). Read by engineSwitches in lib/engines/config.mjs; together
  // they are one dated rules version on each engine they reach.
  { key: "ENGINES_FIX_DEAR_FULL", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Downside puts: too-dear check reads the full budget", help: "Added 2026-11-21. Downside puts trade at half the risk budget, and in extreme fear at half again, so the check that skips a contract costing more than twice the budget was skipping any put over $1,000 or $2,000 (PLTR and UNH were skipped on Nov 20). The check now reads the full budget ($2,000 then, so one put up to $4,000 could open; $10,000 since 1 December 2026, so the $5,000 contract ceiling decides first); the half budgets still set how many contracts are bought. Off: the check reads the halved budget again. Changes no Top Pick." },
  { key: "ENGINES_FIX_ALLOC_ADVISE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Allocator on advise leaves trade sizes alone", help: "Added 2026-11-21. With the Allocator on advise (the default) it should only record its read, but its view of each setup still moved the conviction size up or down (0.75x to 1.15x), from a record built on modeled option prices that the loser brake's real-price record disagrees with. Now the Allocator's read moves the size only when the Allocator is switched on. Off: its read moves the size again. Changes no Top Pick." },
  { key: "ENGINES_FIX_HELD_SAME_SIDE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Name-held size cut counts only same-side trades", help: "Added 2026-11-21. A new engine trade is sized down when the stock is already held. That check also counted the Trend, Momentum and rotation holdings and trades on the other side (a put next to a call), so a QQQ call was cut because Trend owns QQQ. Now it counts only other signal-engine and Top Picks trades on the same side. Off: every holding counts again. Changes no Top Pick." },
  { key: "ENGINES_FIX_SLOT_RETRY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "A signal blocked by a full engine can open later", help: "Added 2026-11-21. When a signal is turned away only because its engine had no free slot or had used its new trades for that run, it was marked as done for good, so the 15:30 run could never take it (an earnings run-in signal keeps the same name all week). Now it is tracked once as a shadow trade and can still open for real at a later run while the signal holds. Off: it is marked done, as before. Changes no Top Pick." },
  { key: "ENGINES_FIX_RUNIN_EARLY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Earnings run-in also closes at the 11:00 run", help: "Added 2026-11-21. An earnings run-in trade must be out before the report. It closed only at the 15:30 run of its last day, so a missed or late 15:30 run left it held through the report. It now closes at whichever run comes first that day, 11:00 or 15:30. Off: 15:30 only. Changes no Top Pick." },
  // Bounce skip rule (2026-11-22, owner chose "Both skip rules, panic
  // exception" on the bounce falling-knife test, then "Keep sell-off rule
  // only" the same day). Read by engineSwitches in
  // lib/engines/config.mjs; one dated rules version on Reversion.
  { key: "ENGINES_BOUNCE_SKIP", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Bounce skip: no dip buys in a slow grind", help: "Added 2026-11-22. Reversion's washout bounce (calls) and its RSI(2) dip trial (shares) open no new trade while VIX is under 30 and the market is grinding lower (SPY under its 50-day with more than 60% of covered names under theirs). A rate-hike part was dropped the same day: it was true every session since July, so it kept bounces off whenever VIX was under 30. In the 2007-2026 test those bounces lost money in both halves, while bounces with VIX at 30 or more made 2.44% a trade, so a panic still trades. A skipped washout bounce is tracked as a shadow trade. Off: both setups trade in every market again. Changes no Top Pick." },
  // Trade audit fixes (2026-11-24, owner chose "Build fixes 1-3" from the
  // 2026-11-23 engine audit). Read by engineSwitches in
  // lib/engines/config.mjs; one dated rules step on the signal engines.
  { key: "ENGINES_FIX_CONTRACT_FIT", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines pick the option closest to their target", help: "Added 2026-11-24. An engine took the first expiry that had any usable strike, even a poor fit: on Nov 23 Downside wanted a 0.50 delta UNH put and bought one at 0.70 delta with a 13.6% spread. Now a strike is taken from the expiry nearest the ideal only when it is within 0.15 of the target delta; otherwise the best fit over the first four expiries wins. Off: the first expiry with any usable strike, as before. Changes no Top Pick." },
  { key: "ENGINES_FIX_LIQUIDITY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines skip options with almost no open interest", help: "Added 2026-11-24. A strike counted as liquid with open interest of 50 or 10 contracts traded that day, so one busy day let strikes with open interest of 3 or 4 through (MRK and ACN calls, both lost, partly to the spread). Now it needs open interest of 50 and 10 traded today, or open interest of 100. Off: either one, as before. Changes no Top Pick." },
  { key: "ENGINES_FIX_SHARE_RISK", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Share trades size off at least 1 ATR of risk", help: "Added 2026-11-24. A share trade buys the risk budget divided by the distance to its stop. With the $2,000 budget of that day and the $250,000 cap a stop 1% away bought about $200,000 of stock, and a 5% gap through the stop would lose about five times the budget. Now the risk counted a share is at least 1 ATR or 2% of the price, whichever is larger; the stop itself does not move. Off: the stop distance alone, as before. Changes no Top Pick." },
  // Exit pack (2026-11-27, owner: "Implement what you suggested and we can
  // test it out", after the bench test of dropping the take-profit). Read by
  // engineSwitches in lib/engines/config.mjs; one dated rules step on
  // Reversion, Macro and Technicals.
  { key: "ENGINES_OPT_TIME_EXITS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Reversion and Macro options: time-only exits", help: "Added 2026-11-27. Reversion and Macro option trades open with no take-profit and no premium stop (and no stock target or stop): each is held for its setup's sessions (Reversion 5, Macro 12, the event drift 5) and closes earlier only on a thesis break or two sessions before expiry. With no stop a trade is risk sized on its whole premium, so it buys fewer contracts for the same risk. On the 2007-2026 bench the engines together made about $1.16M against $924,000 with the fixed exits (worst drop -$72,000 against -$77,000), and more at double costs and on older option prices too, but random Reversion entries held the same way gained most of it, so it is a live test: shadows MAC-fixed-exits and REV-fixed-exits keep the old exits beside it. The extreme-fear bounce test keeps its own exits. Off: the fixed exits for new trades (Macro +30% / -40%, its event drift +25% / -35%; Reversion +30% / -35%, the washout bounce -60%). Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_TEC_NO_TARGET", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Technicals shares: no price target", help: "Added 2026-11-27. Technicals share trades open with no 3 ATR price target; the 3 ATR stop and the session limit stay, so a winner runs until the stop, a thesis break or the last session. On the 2007-2026 bench this made about $19,000 more. The TEC-target shadow keeps the old target beside it. Off: the 3 ATR target for new trades. Open trades keep their exits. Changes no Top Pick." },
  // Quantamental pack (2026-11-28, owner: "Mingstreet will be quantamental
  // investing", then "FUN puts can have 3 slots" and only in a downtrend,
  // after the point-in-time SEC research pass and its audit). Read by
  // engineSwitches in lib/engines/config.mjs; one dated rules step on
  // Fundamentals.
  { key: "ENGINES_FUN_PUTS_DOWN", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Fundamentals puts only in a downtrend (5 at most)", help: "Added 2026-11-28. The Fundamentals engine holds puts on up to five of the worst-ranked names (three from 2026-11-28 until the bigger budget and more room on 2026-12-01; five under the downtrend pack before) and opens one only while the stock is in a downtrend: a close under its 50-day average, the 50-day under the 200-day and lower than 10 sessions ago. On the 2011-2026 bench (point-in-time SEC numbers) every put rule tested lost 7% to 15% a trade and puts on randomly ranked stocks lost the same, so the rank has shown no skill on puts; the downtrend rule halves how often they trade (about -$177,000 to -$85,000). They are kept, small, to gather live data, and the FUN-put-anytrend shadow keeps the old rule beside it. Off: five puts (or two with the 5-put switch off) without the downtrend rule. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_FUN_SHARES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Fundamentals top picks buy shares, not calls", help: "Added 2026-11-28. The top of the Fundamentals rank buys shares instead of calls: a 3 ATR stop under the entry, no price target, held up to 60 sessions or until the stock leaves the top third. On the 2011-2026 bench these share trades made about 5% a trade ($261,000) against about 2% ($25,000) for the calls, though only about 1.3% a trade more than holding every covered stock on the same days. The FUN-top-calls shadow keeps the calls beside it. Off: calls for new trades. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_FUN_WEIGHTS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Fundamentals rank: 60% earnings, 30% quality, 10% price", help: "Added 2026-11-28. The Fundamentals rank weighs earnings power 60%, quality 30% and price (forward P/E against the sector group, the analysts' target) 10%; it was 40 / 30 / 30. On point-in-time numbers for 2011-2026 the cheap third of our stocks trailed the dear third by about 18% a year, and 60 / 30 / 10 made the most on the top-of-rank share trades. Every stock is ranked again on the run the weights change. Off: 40 / 30 / 30. Open trades keep their exits, so a held stock that leaves its third in that re-rank closes as rank-out, as at any re-rank. Changes no Top Pick." },
  // News events pack (2026-11-29, owner: big news must be labeled and
  // priced in "This helps our engines"). Read by engineSwitches in
  // lib/engines/config.mjs; one dated rules step on the signal engines.
  { key: "ENGINES_EVENT_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Wait on big news the market has not priced in", help: "Added 2026-11-29. When the news read marks a high-impact event on a stock (a big surprise, a legal or regulatory blow, a guidance change, a management exit, or a stated dollar size of about 2% of a year's revenue or more), the signal engines open nothing new against it while the stock has moved less than half of what a surprise that size usually moves it (its own move after the market and its group, since the story's first report): bad news holds back new calls and long shares, good news holds back new puts. It lasts 3 days, or 14 for news that changes the business over quarters. The skipped trade is kept as a shadow trade. Once the stock has moved, the gate lifts. Off: the news read never holds back a trade. Open trades keep their exits. Changes no Top Pick." },
  // Alpaca news counts in the engines' news gate (2026-12-10). Read by
  // alpacaSwitches in lib/alpaca/index.mjs; the counts are kept either way.
  { key: "ALPACA_NEWS_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "News gate reads Alpaca's story counts", help: "Added 2026-12-10. The engines' news gate (a stock with twice its usual news and a souring tone holds back new longs, a brightening one new puts; also Downside's news points and Reversion's news tag) has been close to blind since GDELT stopped answering the build machines. With this on, a stock GDELT has no fresh read for uses its Alpaca story count over the last day against its own last week instead (a stock needs at least one story a day on average for a reading); our own headline counts stay the last stand-in. Off: the counts are still kept, and the gate goes back to GDELT and our own headline counts. Changes no Top Pick." },
  // Company credit pack (2026-12-01). Read by engineSwitches in
  // lib/engines/config.mjs; one dated rules step on the signal engines.
  { key: "ENGINES_TASTY_IV", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Off: names with a short IV history (DIS, BA, HYG, ZS, CSCO, ANT) get no options cheap or rich read in the engines until our own history fills.",
    label: "tastytrade IV percentile for new names", help: "Added 2026-12-10. The engines decide options or shares partly by whether a name's options are cheap or rich against its own past year. Our own IV history is one sample a session, so names added this month have only days of it. For a name with under 60 sessions of our own history, the engines read tastytrade's past-year IV percentile through the same cheap / rich rule instead. Names with a full history keep ours. Changes no Top Pick." },
  { key: "ENGINES_CREDIT_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Hold back longs on companies with credit stress", help: "Added 2026-12-01. Reads each company's own bond spread over Treasuries. When it reads as distress (1,000bp or more, or 100bp or more wider than the market in five sessions, or 150bp in twenty), the signal engines open no new call or long shares on it, and the skipped trade is kept as a shadow trade. When it reads as a warning (500bp or more, or widening hard against the market), a new long is bought at half size. Puts are untouched; a company with no bonds in the funds is never held back. Off: the bond read never holds back or sizes a trade. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_STORYLINE_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Hold back longs while a company's story gets worse", help: "Added 2026-12-22. Reads each company's running storyline. While it is getting worse on bad news from the last 5 days, the signal engines open no new call or long shares on the name when the story is major, and buy at half size when it is serious. The skipped trade is kept as a shadow trade so the gate can be scored. Puts are untouched, and open trades keep their exits. Off: storylines never hold back or size a trade. Changes no Top Pick." },
  // Management pack and lead engines (2026-12-01, owner: Macro and Reversion
  // lead; tilt on share setups only; manage positions between runs). Read by
  // engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_LEAD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "macro,reversion",
    options: [["macro,reversion", "Macro and Reversion"], ["reversion,technicals", "Reversion and Technicals"], ["macro,technicals", "Macro and Technicals"], ["macro", "Macro only"], ["reversion", "Reversion only"], ["off", "No lead engine"]],
    impact: "high", warn: "A lead engine buys its share setups at up to 1.5x size and gets two more open slots, so more money rides on it in the Webull paper account.",
    label: "Lead engines", help: "Added 2026-12-01. The lead engines (Macro and Reversion by default: Reversion for today's choppy, fearful market, Macro for the trend that usually follows) buy their share setups at 1.5x size, get two more open slots and one more new trade a run. Only a share setup the Allocator rates above 1.0x in today's market type is tilted; options are never tilted; the conviction size and the lead together stop at 2x, and the loser brake wins over the lead. The tilt switches itself off for an engine once 20 or more of its tilted trades have closed and together they average a loss with t under -1; picking the leads again here starts a fresh record. Every tilted trade is stamped, and the engines page shows what the tilt added. No lead engine: every engine sizes as before. Changes no Top Pick." },
  { key: "ENGINES_MANAGE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines manage open trades at 10:00 and 13:30 ET", help: "Added 2026-12-01. The 10:00 and 13:30 ET builds also mark the signal engines' open trades and run their exits and scale-outs, and the Webull mirror is sent after a run that closed or trimmed something. New trades still open only at 11:00 and 15:30 ET; the core engines still trade monthly; learning still runs only at 11:00 and 15:30. Off: open trades are checked at 11:00 and 15:30 only, as before. Changes no Top Pick." },
  { key: "ENGINES_SCALE_OUT", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: false,
    label: "Engines scale out of winners", help: "Added 2026-12-01. A Reversion or Macro option trade that holds to its time limit (no take-profit) sells half its contracts the first time it is up 50%; a signal-engine share trade sells a third of its shares the first time the stock is 2 ATR (at entry) above its entry. Once a trade, only with 2+ contracts or 3+ shares; the rest runs to its own exits, and the record shows the blended result. The Webull paper account sells the same part. Off by default since 2026-12-01: in the 2007-2026 history test it lowered Reversion from about $195,000 to $158,000 and Macro from about +$11,000 to -$3,000 (more wins, smaller winners). Off: no part sales (an open trade still waiting to sell part holds its whole size to the exit); trades already part-sold keep their record. Changes no Top Pick." },
  // 23/5 trading (2026-12-07, owner: "23/5 trading is live now ... expand
  // when our engines can trade, when we do our refresh scans"). Read by
  // engineSwitches in lib/engines/config.mjs (extendedMode lives in
  // lib/extended-hours.mjs); the mirror reads ENGINES_EXTENDED too.
  { key: "ENGINES_EVERY_RUN", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "The engines open new trades at every in-session build instead of twice a day, so more trades reach the Webull paper account.",
    label: "Engines open new trades at every in-session build", help: "Added 2026-12-07 (owner, 23/5 trading). Every build inside the regular session - 10:00, 11:00, 12:00, 13:30, 14:30 and 15:30 ET - runs the signal engines in full: marks, exits, learning and new entries. Each run keeps its own per-run cap, so a run that finds nothing opens nothing. The core engines still hold their monthly targets, and Top Picks still refreshes only at 11:00 and 15:30. Off: new trades open at 11:00 and 15:30 only and the other builds just manage open trades, as before 2026-12-07. Changes no Top Pick." },
  { key: "ENGINES_EXTENDED", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "entries",
    options: [["entries", "Buy and sell before and after the open"], ["exits", "Sell only"], ["off", "Regular hours only"]],
    impact: "high", warn: "The engines place share orders outside 09:30-16:00 ET, where spreads are wider and a fill can be far from the last regular price.",
    label: "Engines trade outside regular hours", help: "Added 2026-12-07 (owner, 23/5 trading). Webull's 23/5 window takes stock orders from 04:00 to 20:00 ET and overnight from 20:00 to 04:00; options trade 09:30-16:00 ET only, so nothing here touches an option. Buy and sell before and after the open: the 16:10 ET build also opens and closes share trades, and the price passes from 16:30 ET through 09:15 ET mark open share trades and sell the ones that hit a stop, target or trail. Overnight (20:00-04:00 ET) is always sell-only, because overnight prices on the paper account arrive about 15 minutes late. Sell only: the extended-hours passes close trades and open none. Regular hours only: every engine order waits for 09:30 ET, as before 2026-12-07. Core engines, puts and options are never traded outside regular hours, and nothing is ever sold short. Changes no Top Pick." },
  // Midday options and close entries (2026-12-22, owner: "implement 1-2";
  // research doc https://claude.ai/artifact/F7HYFZNnv9xxQcqDQbDAUN). Read
  // literally by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_OPTION_MIDDAY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine options wait for midday", help: "Added 2026-12-22 (owner). Option spreads are widest early: on our saved chains (Dec 10-11) the same contract's gap between bid and ask was 1.33x its 13:30 ET width at the 10:00 build, 1.10x at 11:00 and 1.01x at 12:00. On: the signal engines buy options from the 12:00 ET run on, and an option that reaches its time limit or its days-to-expiry exit in the morning is sold at the 12:00 run that day. A signal that buys shares and a call buys the shares in the morning and the call at noon if the signal still holds. Shares, stops, targets, news and event exits, the earnings straddle and event desk trades keep their times; half days are unchanged. Off: options trade at every run again. Changes no Top Pick." },
  { key: "ENGINES_CLOSE_ENTRY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: false,
    label: "Buy channel lows at the close", help: "Added 2026-12-22, off by default. The first check said the night after a channel-low signal beat similar stocks by 0.24%, but it only counted trades picked with the next morning's price already known. Counting every signal it is 0.04%, less than an after-hours order costs. On: Reversion's channel-low paper trial reads the day's finished bar at the 16:10 ET run and buys its shares then, not the next morning. Needs Engines trade outside regular hours set to buy and sell. The size, stop, target and time limit do not change. Off: it buys the next morning. Changes no Top Pick." },
  // Strategy review pack (2026-12-02, owner: "should be no new puts while
  // fear and greed is under 20", "implement 4 ... 14"; review doc
  // https://claude.ai/artifact/M61ooj9AyXfwUjZsuWMreX). Read by
  // engineSwitches in lib/engines/config.mjs; one dated rules step on the
  // signal engines and Downside puts.
  { key: "ENGINES_FEAR_PUT_BRAKE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "No new engine puts while fear and greed is under 20", help: "Added 2026-12-02 (owner). While CNN fear and greed reads under 20, no strategy engine opens a new put, Downside puts included; the skipped put is kept as a shadow trade so the rule can be scored (a Fundamentals put is read again at the next run instead). A stale reading, or one more than 3 days old, does not count. The earnings straddle trial buys a call and a put together and is not held back. In the November 2026 loss review 6 of 8 losing engine puts were bought after the Nov 20 low with fear and greed at 9 to 19. Top Picks has its own \"No new puts\" market mode on its page and does not read this switch. Off: puts open at any fear and greed reading. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_RELIEF_TAPE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Call relief reaches the engines", help: "Added 2026-12-02. While the Top Picks call relief is on (the market tape has read risk-off for 5+ sessions on rates, oil and other non-stock votes while the indexes, VIX, credit and breadth are calm), the engines' longs are bought at full size instead of the risk-off cut, and Downside puts open no new put (the skipped put is kept as a shadow trade). Off: the engines read the tape as before, whatever the relief says. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_OPPOSITE_HALF", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Net the book: trades against a held side open at half size", help: "Added 2026-12-02. When an engine wants the other side of a stock that another engine or an open Top Pick already holds (a put on a name another engine owns, or a long on a name another engine holds puts on), the new trade opens at half size and says which side it is against. Before, two engines could hold about $10,000 that cancelled. Off: full size. Open trades keep their size. Changes no Top Pick." },
  { key: "ENGINES_THEME_CAP", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Theme cap: 10% of the account per sector group", help: "Added 2026-12-02; on the account since 2026-12-04 (Owner). With an account value read (per-engine sizing), no engine opens another long in a broad sector group whose open signal-engine longs already cost 10% of the account ($1.0M at $10M). With no account value: when one broad sector group already holds 25% or more of the dollars in the signal engines' open longs (counted once at least 4 longs are open), no engine opens another long in that group; the skipped trade is kept as a shadow trade. The covered list is mostly tech on purpose, so this cap can bind often in a tech run. Core engines, puts and index funds are not counted; puts, index funds and paper trials are never held back; a Fundamentals name held back is read again at the next run instead of being kept as a shadow trade. Off: no cap. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_DIP_LADDER", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Reversion: stepped buying on deeper dips", help: "Added 2026-12-02 (owner pick). When Reversion holds a washout or capitulation name and the stock falls another 1 ATR (at entry) under the last buy within 10 sessions, it buys again in shares at half the usual budget; each step needs another 1 ATR, three buys a name at most. A step is not bought under the 200-day average or on a day the stock fell 7% or more. Each step has its own 2 ATR stop, sells at the first buy's target (or the 20-day average) and lasts 10 sessions at most. Steps take no slot and are stamped on the trade. The RSI(2) dip trial and the extreme-fear test keep their own rules. Off: one buy a name. Open steps keep their exits. Changes no Top Pick." },
  { key: "ENGINES_IV_VEHICLE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Vehicle by IV: rich options buy shares only", help: "Added 2026-12-02. For an engine set to an option plus a shares twin, when the stock's options read rich or very rich against its own history (the site's one IV rule), the trade buys the shares only; cheap or normal options buy both, as before. Puts and paper trials are untouched. On the 2007-2026 bench with options priced on real implied volatility, the option legs bought at very rich IV lost about $342,000 over 309 trades (-6.3% a trade, a loss in both halves) and those at rich IV made about $23,000 over 355 (a loss in 2007-2016, a gain after), so buying only the shares there would have made about $318,000 more; the bench's IV band is partly a stand-in (VIX-scaled) for names with no IV index. Off: the option and the twin at any IV. Open trades keep their exits. Changes no Top Pick." },
  { key: "ENGINES_LEARN_MEASURE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine learning is measure-only", help: "Added 2026-12-02. The learning layer still reads every closed trade and records what it would do (raise or lower an engine's bar, pause it, mute a setup or a market type), but none of it is applied: each engine trades at its base bar. The engines page shows what learning would have done beside the live engine. On the 2007-2026 bench learning cost about $78,000 over 20 years; the loser brake and the Allocator keep holding back losing setups. Off: learning acts again, from the record it has. Changes no Top Pick." },
  // One budget per signal (2026-12-03, owner: "build 2" from the Webull book
  // review, doc https://claude.ai/artifact/Tpej7Nay2FtS9YFZfWsWEe). Read by
  // engineSwitches in lib/engines/config.mjs; one dated rules step on the
  // signal engines.
  { key: "ENGINES_TWIN_BUDGET", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "One budget per signal: an option and its shares twin split it", help: "Added 2026-12-03 (owner). When an engine buys an option and a shares twin on one signal, the option is sized on half the engine's risk budget and the shares on the other half, so the signal risks one budget. Before, each leg was sized on a whole budget: on 2026-12-02 Fundamentals' MU call (5 contracts) and its 63-share twin each risked about $12,400, about $24,800 on one signal. A signal that buys only the option or only the shares keeps the whole budget, the too-dear check still reads the whole budget, and paper trials and labeled tests keep their tested sizes. Off: each leg on a whole budget again. Open trades keep their size. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_FLOW_SCORE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: one flow score (shares)", help: "Added 2026-12-02. Unproven, on paper until it has 30 closes. Flow's five reads (signed delta flow, Webull's big-order buying, call-heavy option surges, a gamma wall just above the price and short covering) become one score from 0 to 100; a stock above its 50-day average scoring 65 or more buys $5,000 of shares for up to 10 sessions. While it is on, Flow's own long setups are tracked as shadow trades and its two older trials open nothing new, so the score is the only Flow long. Every other engine's trade logs the flow score beside it (log only). There is no flow history on the bench, so it starts with no test. Off: Flow's setups and older trials as before. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_HYG_CREDIT", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: HYG when credit spreads ease", help: "Added 2026-12-02. Unproven, on paper. When high-yield spreads (FRED BAMLH0A0HYM2) peaked at the year's 80th percentile or wider within 63 sessions, have since eased by a year's standard deviation, did not widen over 20 sessions, and HYG is above its 50-day average, Macro buys $25,000 of HYG and holds it 20 sessions. On the 2007-2026 bench (the HYG-to-IEF price ratio standing in for spreads, 63 trades) it made +0.35% a trade against +0.30% for HYG on any day (t 1.08), and only +0.05% a trade since 2017, so it is close to holding the fund. Off: no new HYG trades. Changes no Top Pick." },
  { key: "ENGINES_TRIAL_QUALITY_DIP", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: Stock picks quality dips (shares)", help: "Added 2026-12-02. Unproven, on paper. Fundamentals buys $5,000 of shares in the top three names on the Stock picks quality-on-a-dip list it does not already hold, for up to 20 sessions with a 2 ATR stop and no target. On the bench (2011-2026, 3,221 trades) it made +1.37% a trade but trailed buying every covered stock on the same days (+1.48%), so it has shown no edge yet. Off: no new quality-dip trades. Changes no Top Pick." },
  // The technical analysis pack (2026-12-04, owner: "cover more types of
  // technical analysis and use them in our engines"). Read by engineSwitches
  // in lib/engines/config.mjs (ENGINE_TRIALS, layer "ta").
  { key: "ENGINES_TRIAL_FIB_PULLBACK", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: Fibonacci pullback (shares)", help: "Added 2026-12-04. Unproven, on paper. Technicals buys $5,000 of shares in an uptrend whose latest swing up (4+ ATR, a swing confirmed only once price turns 3 ATR, so nothing reads ahead) gave back 38.2% to 65% in the last three sessions and then closed up in the top half of the day, unless money is flowing out (Chaikin money flow under zero and on-balance volume falling). Stop under the 78.6% level, target the swing's top. Its own 4 slots, never a place from Technicals' own setups, and its lots don't shrink their size. On the 2007-2026 bench: +1.36% a trade over 1,000 trades (+0.98% in 2007-2016, +1.71% after), losing in 2008 and 2022. Off: no new trades (open ones keep their exits). Changes no Top Pick." },
  { key: "ENGINES_TRIAL_CHANNEL_LOW", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: regression channel low (shares)", help: "Added 2026-12-04. Unproven, on paper. Reversion buys $5,000 of shares in a stock above its 200-day whose last 100 sessions fit a straight rising line (R² 0.5 or more), when it closes 2 or more standard deviations under that line and then closes back up; target the line, 2 ATR stop, none after a crash day. Its own 4 slots, never a place from Reversion's own setups, and its lots don't shrink their size. On the 2007-2026 bench: +0.95% a trade over 590 trades (+0.88% in 2007-2016, +1.02% after). Off: no new trades (open ones keep their exits). Changes no Top Pick." },
  // The month-end rebalance (2026-12-22, owner). Read by engineSwitches in
  // lib/engines/config.mjs (ENGINE_TRIALS, layer "month").
  { key: "ENGINES_TRIAL_MONTH_END", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine paper trial: month-end rebalance (TLT or SPY shares)", help: "Added 2026-12-22. Unproven, on paper. Funds that hold a fixed stock and bond mix sell the side that led the month and buy the other into the month's close. At the 15:30 ET run on the month's third-to-last session, Macro buys $25,000 of TLT when SPY's month to date is 3.45 points or more ahead of TLT's, or $25,000 of SPY when it is 0.96 points or more behind, and sells at the 15:30 ET run on the month's last session, with no stop or target. In the 2006-2026 test TLT made +0.50% (t 3.6) and SPY +0.53% (t 2.5) over those two sessions, before costs, about eight trades a year. Off: no new month-end trades (an open one is still sold on its day). Changes no Top Pick." },
  { key: "ENGINES_WIDE_MOMENTUM", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Wide-list Momentum shadow basket", help: "Added 2026-12-02. Paper only, never traded or mirrored. Runs the Momentum basket's own monthly rule (the 10 strongest by 12-month return skipping the last month while SPY is above its 10-month average) on the wide list of about 520 S&P 500 and Nasdaq-100 names beside the same rule on the covered list, so the engines page shows live how much of Momentum's record comes from the covered list, which was picked with hindsight (on the bench a hindsight-free list made about 9.9% a year against about 24%). Needs the wide tier. Off: the basket stops updating (its record is kept). Changes no trade and no Top Pick." },
  // Entry EV gate (built 2026-12-02, live 2026-12-04, owner: "build fixes 1 to 3" after the Webull
  // paper losses). Read by engineSwitches in lib/engines/config.mjs; one
  // dated rules step on the signal engines and Downside.
  { key: "ENGINES_EV_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Off lets the engines buy option trades whose expected gain at entry is negative again; most of the Webull paper account's option losses from Nov 17 to Dec 1 were such trades.",
    label: "Skip option trades with a negative expected gain", help: "Added 2026-12-04 (built 2026-12-02). Before a signal engine buys an option, it runs the same chance-of-profit simulation shown on Open picks (the option's own IV, its real exits, ask in and bid out, the setup's forecast move). When the expected gain is under -1%, the option is not bought: a call buys shares instead when shares rate better, a put is skipped, and the skipped trade is kept as a shadow trade so the gate can be scored. A setup whose 2007-2026 history test made +5% a trade or more over 100+ option trades is exempt, because the estimate cannot see that edge. Off: options are bought as before. Trials, tests and the core engines are never gated. Changes no Top Pick." },
  // Fundamentals shares only (2026-12-07, owner picked it from the exits
  // review). Read by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_FUN_SHARES_ONLY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Off lets Fundamentals buy calls (with the instrument choice above) and bottom-of-rank puts again; on the 2011-2026 bench its calls at the delta it actually buys lost money and its puts lost at every delta.",
    label: "Fundamentals: shares only, no puts", help: "Added 2026-12-07. The top of the Fundamentals rank buys shares only (3 ATR stop, no target, 60 sessions), whatever \"Fundamentals: what its trades buy\" says, and the bottom-of-rank puts are retired. On the 2011-2026 bench the share trades made about $261,000 (t 4.5); calls made about $25,000 at 0.62 delta and lost $60,000 to $80,000 at the 0.36-0.45 delta the $5,000 contract ceiling buys on high-priced stocks; puts lost at every delta. Open calls and puts keep their own exits. Off: calls (per the instrument choice) and downtrend puts come back. Changes no Top Pick." },
  // Order flow clean-up (2026-12-22, owner: "implement 5-7"). Read by
  // engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_FLOW_NO_SHORT_VOL", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Flow: short-sale volume scores nothing", help: "Added 2026-12-22. FINRA's daily short-sale volume mixes in market makers' own short sales. In published tests, heavy short volume came before slightly lower returns, not a squeeze, and the effect in large stocks is tiny (0.01% to 0.02% a day). The Flow engine's short squeeze no longer gets 3 points for it and the one flow score no longer takes half a vote off for it. The squeeze keeps its other parts (short interest, shorts covering, the price rise, the volume and hard-to-borrow shares), and the number is still logged as a test signal so it can earn its way back. Only new trades. Off: the points and the vote come back. Changes no Top Pick." },
  { key: "ENGINES_FLOW_WALL_3ATR", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Flow: gamma set-up sells at 3 ATR, not at the call wall", help: "Added 2026-12-22. The gamma set-up buys a stock within 4% under its call wall (the strike with the most open calls). It used to sell the shares at the wall. In 13 scans from May 27 to June 12, 2026 those stocks reached the wall within 7 sessions 68% of the time, against 70% for other stocks and a level the same distance away, so the wall did not pull the price, and it sat only about 0.75 ATR (average daily range) up against a stop 2 ATR down. The entry rule is unchanged; the shares now sell at 3 ATR over the entry, like the engine's other share trades. The engines page keeps counting how often walls are reached. Only new trades. Off: sell at the wall again. Changes no Top Pick." },
  // Core rebalance (2026-12-22, from the engines and backtesting research).
  // Read by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_CORE_RESIZE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Off leaves holdings the Trend follower, Momentum and Rotation bought before December 2, 2026 at their old $10,000 to $50,000 size for as long as the monthly check keeps them (a median of 11 months), while new names open at 1% to 10% of the account.",
    label: "Core engines: bring kept holdings to the month's size", help: "Added 2026-12-22. At each monthly check a holding that stays in the Trend follower, Momentum or Rotation target and is more than 20% under that month's size is topped up to it; on Momentum and Rotation one more than 20% over it is cut back. The first check it acts on is Monday, January 4, 2027. On the 2008-2026 bench this rule made a median $76,000 more over the next 12 months than leaving the old lots (better in 68% of starts, worst about $379,000 less), and trimming Momentum and Rotation winners back cut their worst drops by about a third and gave up some dollars (about 12% on Momentum); trimming the Trend follower did not pay for its risk cut, so it only buys more. Works only while engine trades are sized from the account's value. Off: a kept holding keeps the size it opened with. No AI. Changes no Top Pick." },
  // Weekly parts (2027-01-11; the owner picked "From January 11" on
  // 2026-12-22, from the quant fund research). Read by engineSwitches in
  // lib/engines/config.mjs.
  { key: "ENGINES_CORE_WEEKLY", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    impact: "high", warn: "Switching it off after January 11, 2027 puts the Trend follower, Momentum and Rotation back on their month-end targets at the next build, all at once: names only the later quarters hold are sold and the rest go back to full size.",
    label: "Core engines: trade a quarter each week", help: "Added 2026-12-23, starts Monday, January 11, 2027. The Trend follower, Momentum and Rotation split their money into four equal parts. Each part has its own monthly check on the same rules, at the month-end close and 5, 10 and 15 sessions after it, and trades the next session, so about a quarter of each engine moves in a week instead of all of it on one day. In January: the 4th (still the whole engine), then a quarter on the 11th, 19th and 26th. The size check runs by quarter too. Why: with one check a month, the day it falls on changes the result by luck; on 2007-2026 prices the same Momentum rules earned 6.9% to 14.2% a year on S&P 500 stocks depending on that day alone. Weekly parts are not expected to earn more, only to land near the average day. The Trend follower missed its test, landing 0.47 point a year above the average day where the limit was 0.25, and went in by your choice on December 28. Off: one check a month, at the month-end close. No AI. Changes no Top Pick." },
  // Live VIX for the engines (2026-11-22, owner chose the site review's
  // recommendation). Read by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_LIVE_VIX", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engines read today's VIX, not the prior close", help: "Added 2026-11-22. On each 11:00 and 15:30 run the engines' VIX reads (the VIX pause, the VIX rollover trial, the 30+ panic exception of the bounce skip and the VIX bands) use the VIX and VIX3M quote the bake just fetched for the market tape. Before, they read the prior close, so on Nov 20 they saw 28.4 while the tape saw about 40 and Top Picks disagreed with them on the same run. The history test still uses closes, so live trades react a session sooner than the test did. Off: prior close again. Changes no Top Pick." },
  // Gate shadows (2026-12-03, owner: "yeah we can have the engine news gate
  // tracked"). Read by engineSwitches in lib/engines/config.mjs.
  { key: "ENGINES_GATE_SHADOW", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Track what the news, event, credit, unlock and storyline gates skip on Fundamentals", help: "Added 2026-12-03. The news gate, the event gate, the credit gate and (since 2026-12-22) the unlock gate and the storyline gate hold back new engine trades. The other engines already run each skipped trade as a shadow trade so the gate can be scored; Fundamentals re-reads its rank every run and did not, so its skips were never measured. On: a Fundamentals name a gate holds back runs as a shadow trade once, and if the gate clears and the engine opens it for real, the shadow closes then as gate-cleared (its result is what waiting did). The engines page shows how every gate's skipped trades did. Off: no shadow trade, as before. Measure only: changes no real trade and no Top Pick." },
  // Report dates that move after a run-in trade is bought (2026-12-30, owner:
  // "you can go ahead with the 5", the engine faults the audit found). Read by
  // lib/engines/index.mjs (lib/engines/report-reread.mjs).
  { key: "ENGINES_RUNIN_REREAD", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Earnings run-ins: follow the report date after buying", help: "Added 2026-12-30. The Earnings engine's run-in buys 4 to 9 trading days before a report and always sells before it. The sale day was set once, at the buy, so a report the company moved earlier would have come out with the trade still open. On: each run reads the report date again, the sale day moves up when the report does (or when another source names an earlier day), and a trade whose report is already out is sold at that run. A report moved later keeps the first sale day. Buys, sizes, stops and targets do not change, and no AI is used. Off: the sale day set at the buy stays. Changes no Top Pick." },
  // The run-in repair (owner, 2026-12-29). Read by engineSwitches in
  // lib/engines/config.mjs (rules step 37 on Earnings).
  { key: "ENGINES_RUNIN_DEAR_SHARES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Earnings run-ins: buy shares when options are very rich", help: "Added 2026-12-30. The Earnings engine's run-in buys a stock 4 to 9 trading days before a report and sells before it. When the stock's options are very rich, its rule says to buy shares, but since December 2 it bought nothing. Now it buys the shares alone, on the same risk budget and share limits as every other share trade. A repair, not a proven gain: there is too little option history to test it. No AI. Off: nothing is bought when options are very rich. Changes no Top Pick." },
  // Shares left over from a call-and-shares pair (2027-01-02, the engine
  // faults the 2026-12-28 audit found; owner 2026-12-29: "you can go ahead
  // with the 5"). Read by lib/engines/index.mjs (ridesAlong in contracts.mjs).
  { key: "ENGINES_HELD_HALF", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Count left-over shares as holding the stock", help: "Added 2027-01-02. A buy signal often opens a call and shares together, and each is sold on its own rules. The shares did not count as a holding, because they rode beside the call. When the call was sold first, the engine saw no holding and could buy the same stock a second time on a new signal. On: shares left over after their call has closed count as holding the stock, so the engine that holds them does not buy it again, and the other engines size a new trade on it as they do for any stock already held. They still take no slot. Nothing is sold by this, and no AI is used. Off: left-over shares do not count, as before. Changes no Top Pick." },
  // The entry EV gate's forecast and skipped trades (2027-01-02, the engine
  // faults the 2026-12-28 audit found). Read by lib/engines/index.mjs (popCtx).
  { key: "ENGINES_SKIPPED_MOVES", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Count skipped trades in the expected-gain check", help: "Added 2027-01-02. The check that skips option trades with a negative expected gain forecasts the stock's move from the setup's history test, its closed trades and the trades it skipped. The skipped ones were saved without their stock prices, so they never counted, though the text said they did. On: a trade skipped from January 2, 2027 (or still being tracked then) counts how its stock moved. Trades a news, event or credit gate held back on Fundamentals stay out, as they are measured only. This mostly matters for setups with few closed trades, such as Downside's puts. No AI is used. Off: only closed trades and the history test count, as before. Changes no Top Pick." },
  // Unlock gate (2026-12-22, owner: "add 1-4", the emerging-markets list's
  // item 2: real share-unlock dates "read by the event desk and the engines'
  // event gate"). Read by the bake (scripts/build.mjs, the engines' unlocks
  // input); lib/engines/config.mjs unlockBlock.
  { key: "ENGINES_UNLOCK_GATE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Hold back new longs around a big share unlock", help: "Added 2026-12-22. A company's prospectus sets dates from which locked-up holders may sell more shares (Anthropic's: Jan 5, Jan 19 and Feb 2, then after each results release). These are on the Calendar from the prospectus table. On: when one step frees a tenth or more of the shares already trading, the engines open no new long on that stock from two trading sessions before it through the day itself; puts are untouched, and each skipped trade runs as a shadow trade so the gate can be scored (engines page, gate scoreboard). Off: the unlocks stay on the Calendar and the event desk, and the engines trade as before. Changes no Top Pick." },
  // Webull settles (2026-12-11, owner from the Webull review: "build 1, 2";
  // lib/engines/webull-settle.mjs). Read by engineSwitches.
  { key: "ENGINES_WEBULL_SETTLE", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Engine record follows Webull on unfilled and hand-sold trades", help: "Added 2026-12-11. The engine record is a paper record and kept two kinds of trade the Webull paper account never held: an entry Webull never filled (Fundamentals' NKE and AMZN puts from Nov 20 and 24), and an engine option you sold by hand in the Webull app (the CRWV 70 put). On: at the next build each closes on the record as not counted (a hand sale at your sale price), so the record matches the account and no engine result, learning or sizing read moves. A missed entry is settled only after its entry window has passed, and a trade opened while the site was down (no order was ever sent) stays on the record. Signal engines only; core holdings are left alone. A missed entry is often one whose price ran away, so leaving misses out can make the record read a little worse than the signals were. Off: those trades run to their own exits on the record, as before. Changes no Top Pick." },
  // Automatic data checks (2026-11-24, lib/data-checks.mjs). Read by
  // dataChecksMode in the bake.
  { key: "DATA_CHECKS", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "choice", default: "guard",
    options: [["guard", "Check and guard"], ["report", "Check only"], ["off", "Off"]],
    label: "Automatic data checks", help: "Added 2026-11-24. Every build checks each feed the engines read: did it cover most of its names, is every number possible, and is it from the latest session (GDELT news read 2 of 64 stocks on Nov 23 while source health said ok). Check and guard: a feed that fails is taken away from that engine run, so the rules that read it skip it as if there were no reading, and a name whose price bars are not believable opens nothing new that run. Check only: the results show on the Update Checker and in the Owner brief, and the engines read every feed as before. Off: no checks. Changes engine trades only when a feed fails. Changes no Top Pick." },
  // Learned per-stock price checks (R3, 2026-12-04, lib/price-sanity.mjs).
  // Read by dataChecksLearnedOn in the bake.
  { key: "DATA_CHECKS_LEARNED", scope: "build", tab: "Data & desks", group: "Strategy engines", kind: "switch", default: true,
    label: "Learned price checks per stock", help: "Added 2026-12-04. Every build learns each stock's own normal from its last year of daily bars and warns about what that stock does not do: the same close on more sessions in a row than it has had all year, a bar that copies the day before, no volume on a trading day, a smaller spike (6+ of its usual daily moves, under the 50% the fixed check owns) that the next session undoes while the market was quiet, and a close that Yahoo and Webull disagree on by more than their usual gap. Shown on the Update Checker as one row; warnings only, so the engines still read every name. Off: the row is not built. Changes no trade and no Top Pick." },
  // --- Research and measurement ---------------------------------------------
  { key: "PICKS_SHADOW_EXIT", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Shadow exit check", help: "Every open single option also runs the other exit rule (hold 10 sessions with a -60% stop, or today's +25% / -50%) on the same marks, kept after the real close, so the Track Record can compare them on live prices. Changes no trade." },
  { key: "PICKS_RUN_ARCHIVE", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Runs made while it is off are never saved and can't be rebuilt later, so the engine review and later backtests have a hole for those days.",
    label: "Top Picks run archive", help: "Saves every decision run's scored universe for later tests. Measurement only." },
  { key: "REGIME_LAB", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Days while it is off are missing from the Regime Lab paper books and can't be filled in later.",
    label: "Regime Lab", help: "The Owner Lab regime paper books. Changes no pick." },
  { key: "LOOP", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Off stops the prediction ledger. Chances not written on those days can't be added later, so the loop's record and the tuning check lose those days.",
    label: "Self-improving loop", help: "Prediction ledger, diagnosis and challengers. Off stops the measurement and keeps the prior files." },
  { key: "QUANT_LABS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Days while it is off are missing from the log of stated market odds and the weekly factor panel, and can't be filled in later.",
    label: "Quant labs", help: "Market fall and recovery odds, the calibration lab, factor and volatility reads and the research registry (the Quant labs page). No AI. Changes no pick." },
  // Pattern lab odds and the irregularity radar (2026-12-04, R4 and R6 of the
  // ML / pattern-mining roadmap): counting and rules only, no AI.
  { key: "PATTERN_LAB_ODDS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Pattern lab: trend age and big days", help: "Added 2026-12-04. Pattern lab's trend-age odds (the chance a trend above or below the 50-day average lasts 20 more sessions, by age) and SPY / QQQ next-day odds after big days, each half of the history shown apart. No AI. Changes no pick. Off: the study says it is switched off." },
  { key: "IRREGULARITY_RADAR", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Irregularity radar", help: "Added 2026-12-04. The Quant labs page's list of stock-only shocks (4+ standard deviations against both the market and the sector), 3x volume days and pairs that broke apart, each linked to the news events and earnings beside it. No AI. Changes no pick. Off: nothing new is written and the last copy stays." },
  { key: "GRADE_V2", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Days while it is off are missing from the grade v2 log (grades-daily, the run archive and new trades' snapshots) and can't be filled in later, so its test in June 2027 comes later.",
    label: "Grade v2 challenger", help: "Added 2026-11-29. Logs a second grade beside today's: a fast score (one trend reading, the 21-day reversal, flow, news events, options) and a slow score (quality, revisions, valuation, growth vs sector), with the chance each stock is up over 10 sessions and the chance it beats its sector and the market. Measured on the Evidence board and in the Calibration lab. Changes no pick, grade or gate." },
  { key: "ML_RANKER", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Days while it is off are missing from the ML ranker log (grades-daily, the run archive and new trades' snapshots) and can't be filled in later.",
    label: "ML ranker (shadow)", help: "Added 2026-12-04. Logs a machine-learning score per stock (key mlr): a tree model trained on 20 years of S&P 500 members on the backtest bench ranks each covered stock's likely 5-session return from its own price and volume history and SPY's. Measured on the Evidence board like every shadow signal. No AI, no download. Changes no pick, grade, gate or engine trade." },
  { key: "VALUATION_LAB", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Valuation lab", help: "Saves each stock's valuation inputs (cash flow, earnings, peers, rates, analyst targets) for the Valuation lab page and the MCP value_stock tool. No AI, no download. Off keeps the last saved inputs. Changes no pick." },
  { key: "STOCK_DRIVERS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    impact: "high", warn: "Sessions while it is off are missing from the daily driver record and can't be filled in later.",
    label: "What drives each stock", help: "Added 2026-12-28. Splits each stock's distance from its 200-day average into the market, its sector, fundamentals and the rest, names the driver in charge and the day it took over, and saves one row a session so the labels can be judged later. Shown at the top of the stock page and on its own Owner page. No AI, no download. Changes no pick, grade, gate or engine trade. Off: the card and the page say so and the record stops." },
  { key: "VALUATION_LONG_HISTORY", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Long valuation ranges", help: "Added 2026-12-10. Rebuilds each stock's P/E and price/sales week by week since 2006 from weekly prices and SEC filings as first filed, and shows the 10+ year range (low, middle half, median, high, where today sits) beside the 3-year one. The Valuation lab's own-history method then uses the long medians. The lab value is context for the Top Picks AI grader, so the grader's valuation line can read differently; no new AI call. Off: the 3-year ranges only (the store keeps refreshing). Changes no pick rule, gate or engine." },
  { key: "FORWARD_CALLS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Forward calls log", help: "Added 2026-12-22. Writes down what the site says about dates ahead (option odds about 30 and 90 days out, the expectations gap, the valuation umbrella's value and demand odds) once per stock per period, and grades each when its date passes, in the Calibration lab. The event desk's company events are graded there too. No AI, no request; changes nothing. Off logs nothing new and keeps grading what is waiting." },
  { key: "OPTION_ODDS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Odds from option prices", help: "Added 2026-12-22. What each stock's options say about its key prices (analyst targets, the 52-week range, the Valuation lab's bear case and the umbrella's stress value): the chance of closing past each one and of touching it, by about 1, 3, 6 and 12 months, and the range options cover 80% of the time. Shown on the stock page and the Valuation lab and used for the move priced through each event card. Option-implied, so it holds a premium for fear. Changes no grade, pick or engine. No AI, no fetch. Off removes them." },
  { key: "EXPECTATIONS_GAP", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Expectations gap", help: "Added 2026-12-22. One card per stock on the Valuation lab: the growth today's price needs, what analysts expect next year, the company's own sales guide from its last call, and the growth the options' low case would need. For NVDA and AMD it adds where prediction markets price the hourly rent of an H200. Changes no grade, pick or engine. No AI, no fetch. Off removes the card." },
  { key: "VALUATION_UMBRELLA", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Valuation umbrella", help: "Added 2026-11-30. Puts six worries over each Valuation lab value (rates path, financing squeeze, policy and export rules, legal and governance, demand and margins, a Taiwan tail for chip names) with odds set by written rules from the build's own data, and shows the clean, risk-weighted, lifted and stress values, the odds the price implies and where Mingstreet sits against the analysts. Reads SEC legal-reserve figures once a week (free). No AI. Off: the lab shows no umbrella and the daily log pauses, so the three-month check has fewer days. Changes no pick." },
  { key: "VALUATION_TRENDS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Valuation trends", help: "Added 2026-12-01. Reads which way things are moving from data the site already has (rates, credit spreads, bond sales, hyperscaler capex, money by sector, each stock's own raises and price trend) and prices it into the Valuation lab: rate and credit trends tilt the umbrella's odds, and each stock's trends are a seventh umbrella factor with a Trends card. No AI, no download. Off: the umbrella is exactly as before. Changes no pick, grade or engine." },
  { key: "VALUATION_OUTSIDE_VIEW", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Outside view on growth", help: "Added 2026-12-22. The Valuation lab compares the sales growth today's price needs with how often S&P 500 companies that were growing as fast went on to deliver it (fiscal years since 2009, first-filed revenue), and offers that history as an environment. The Top Picks AI grader's valuation line gets one clause of it (about 30 tokens a graded name). No download, no AI call of its own. Off: the comparison, the environment and the clause are gone." },
  { key: "TRADE_POP", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Chance of profit on Webull trades", help: "Added 2026-11-22. Every new Top Picks and strategy-engine trade gets a stated chance of profit when it opens: a simulation of the stock at the option's own implied volatility run through the trade's real exits, blended with how often the same kind of trade has won before. When the trade closes its outcome is written next to it, and Open picks shows stated against actual. No AI. Off: new trades get no chance (stored ones and the check stay). Changes no pick, size or exit." },
  { key: "ENGINES_OPPOSITE_TAG", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Opposite-side tags on engine trades", help: "Added 2026-11-26. When a new strategy-engine trade takes the other side of a stock another open trade holds (an engine's or Top Picks'), both are tagged at entry, and the Strategy engines page keeps an Opposite sides scoreboard (which side won, what each made) with a line in the Owner brief. Tags sit on the engine record only, never on the Top Picks record. No AI. Off: no new tags and the scoreboard hides (stored tags stay). Changes no pick, size or exit." },
  { key: "BUBBLE_CAPEX_DOUBT", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true, confirm: true,
    impact: "high", warn: "Changes the Booms & busts AI buildout stage, which the Downside engine reads for its bubble points, so it can change which Downside puts score high enough to open.",
    label: "Builders' plans in the bubble tracker", help: "Added 2026-12-10. Booms & busts reads a seventh AI buildout sign, a bust sign: what the builders say about next year's spending and dated outside forecast cuts (ai-capex.json totals.outlook). Lit when more builders say spending goes down than up or slower; partly when any says down or outside cuts and delays outnumber raises. The suppliers' share tape is left out (another sign reads it). A clear reading also counts, so builders still planning to spend more dilute the bust share. No AI. Off: the panel reads its six earlier signs." },
  { key: "ENGINES_HISTORY_TAGS", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "History tags on engine trades", help: "Added 2026-12-10. Each new strategy-engine trade records where rates, credit spreads, financial conditions, the dollar, CPI inflation, VIX and CNN Fear & Greed sat in their own 1-year, 10-year and full history at entry (percentiles), and the Strategy engines page shows today's table. A later study can ask whether trades opened at a historical extreme did better or worse (first read after 30 tagged closes). No AI. Off: no new tags and the table hides (stored tags stay). Changes no pick, size or exit." },
  { key: "ENGINES_HISTORY", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Engine history on the site", help: "Shows the 1971-2026 engine history test across the site: Pattern lab's styles by era, today's regime fit in the Regime Lab and Owner brief, the style strips on Booms & busts and Historical Data, and the MCP dataset. Aggregates only, no AI. Off hides them all. Changes no pick." },
  { key: "RATES_LONG_HISTORY", scope: "build", tab: "Research", group: "Measurement", kind: "switch", default: true,
    label: "Rates since 1857", help: "Each build rebuilds the long rates chart on Rates & the dollar (rates since 1857, with recessions shaded) from data the site already holds. No AI and no download. Off: the chart stays on its last stored copy. Changes no pick." },
  // --- Engine hooks (off by default; each needs a confirm) --------------------
  // These were locked until 2026-12-07. The Owner lifted the lock on
  // 2026-11-16, so each can be switched on now. None is switched on here.
  { key: "PICKS_CROWD_SQUEEZE_VETO", scope: "build", tab: "Engine hooks", group: "Crowd hooks", kind: "switch", default: false, picks: true, confirm: true,
    impact: "high", warn: "Blocks new puts on hard-to-borrow names, so it changes which puts open. Turn it on only if the Evidence board shows it passing.",
    label: "Crowd squeeze veto", help: "No new puts on hard-to-borrow names. Turn on only after the Evidence table shows it clearing the bar." },
  { key: "PICKS_CROWD_GRADER", scope: "build", tab: "Engine hooks", group: "Crowd hooks", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "Crowd lines in the AI grader", help: "Adds the crowd facts and the name's credit and forced-selling line (debt-stress default chance, pledged shares, hot funds, insiders) to the AI grader's prompt. On by default since 2026-12-01." },
  // The full picture for the AI grader (2026-12-01, lib/grader-context.mjs):
  // each block on by default, each its own kill switch.
  { key: "PICKS_GRADER_NEWS", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on names with recent news.",
    label: "News events in the AI grader", help: "Adds the labeled news events still in force on the name (type, surprise, horizon) and whether the stock has priced them in. About 100 tokens a graded name." },
  { key: "PICKS_GRADER_VALUATION", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "Valuation in the AI grader", help: "Adds the Valuation lab's blended value, the analysts' target, the growth the price implies and the umbrella values (from the last build), worded as room for the trade, not a direction. About 120 tokens a graded name." },
  { key: "PICKS_GRADER_MARKET", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "Market type in the AI grader", help: "Adds the Regime Lab market type, the Bottom tracker verdict and the Quant labs odds of a market fall. About 100 tokens a graded name." },
  { key: "PICKS_GRADER_ENGINES", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on names the strategy engines trade.",
    label: "Strategy engines in the AI grader", help: "Adds the strategy engines' open trades on the name (same or opposite side), their closes in the last 30 days and the Fundamentals rank. About 60 tokens a graded name." },
  // Technical analysis pack (2026-12-04): the code chart read in the grader.
  { key: "PICKS_GRADER_CHART", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "Chart read in the AI grader", help: "Added 2026-12-04. Adds one line of the code chart read (from daily bars, no AI): how many of seven trend reads point up (EMA and SMA stacks, the 100-day regression line, ADX, Supertrend, Ichimoku cloud, swing highs and lows), volume (on-balance volume, Chaikin money flow), how much of the last swing leg was given back (Fibonacci) and the nearest support and resistance zones where several levels agree. Context only: it adds no points and blocks nothing. About 60 to 100 tokens a graded name, under $0.01 a day. Off: the prompt is as before." },
  { key: "PICKS_GRADER_BROKER", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "tastytrade vol line in the AI grader", help: "Added 2026-12-10. Adds one line from tastytrade for each graded name: IV with its rank and percentile over the past year, 30-day realized vol and how far IV sits over it, IV by expiry, beta, borrow rate when above zero, and the next report's date and time of day. Context only: it adds no points and blocks nothing. About 40 to 60 tokens a graded name, under $0.01 a day. Off: the prompt is as before." },
  // History standing (2026-12-10): one HISTORY line in the grader.
  { key: "PICKS_GRADER_HISTORY", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick.",
    label: "History standing in the AI grader", help: "Added 2026-12-10. Adds one line saying where the 10-year yield, fed funds, the 10-year minus 2-year curve, the Baa corporate spread, CPI inflation, VIX and CNN Fear & Greed sit in their own past: a percentile over the last year, the last ten years and all the history we hold (back to 1954 for fed funds, 1962 for the 10-year). The same line for every name. Context only: it adds no points and blocks nothing. About 200 tokens a graded name, well under $0.01 a day. Off: the prompt is as before." },
  // Memory turn watch (2026-12-22): one MEMORY CYCLE line for memory makers.
  { key: "PICKS_GRADER_MEMORY", scope: "build", tab: "Engine hooks", group: "AI grader context", kind: "switch", default: true, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads for MU, SNDK and WDC, so their grades and buy-now calls can change.",
    label: "Memory turn line in the AI grader", help: "Added 2026-12-22. Adds one line for memory and storage makers only (MU, SNDK, WDC) from the Friday RAM prices read: the memory-turn flag (turn-down watch, upturn watch or none), the 30-day DRAM spot change, how far spot sits above the contract price and Korea's latest chip export change from the customs early read. Context only: it adds no points and blocks nothing; a file over 10 days old adds no line. About 85 tokens a graded memory name, at most about $0.003 a day. Off: the prompt is as before." },
  { key: "PICKS_ODDS_GRADER", scope: "build", tab: "Engine hooks", group: "Prediction odds hooks", kind: "switch", default: false, picks: true, confirm: true,
    impact: "high", warn: "Changes what the AI grader reads, so its grades and buy-now calls can change on every pick that has linked prediction markets.",
    label: "Prediction odds in the AI grader", help: "Adds the name's linked prediction-market odds and their weekly moves to the AI grader's prompt. Turn on only if the Prediction odds tests show the odds lead stock moves." },
  { key: "PICKS_MACRO_PUTCALL_SRC", scope: "build", tab: "Engine hooks", group: "Crowd hooks", kind: "choice", default: "universe", picks: true, confirm: true,
    options: [["universe", "Covered stocks"], ["cboe", "Cboe equity put/call"]],
    impact: "high", warn: "Changes one of the market tape's votes, which can move the tape between neutral and risk-off and with it the whole book's tilt.",
    label: "Put/call source for the market tape", help: "Which put/call reading votes on the market tape." },
  { key: "SELF_TUNE", scope: "build", tab: "Engine hooks", group: "Self-tuning", kind: "choice", default: "shadow", picks: true, confirm: true,
    options: [["shadow", "Shadow (proposals only)"], ["off", "Off (frozen base)"], ["on", "On (applies inside the limits)"]],
    impact: "high", warn: "On lets the loop change input weights by itself every week (up to 2 points per name, never flipping a side). Off freezes the loop's tuning.",
    label: "Self-tuning", help: "Shadow shows proposals and changes nothing. On applies the tuned weights inside the loop's limits from the next Top Picks run." },
  // --- Account limits (2026-11-19, lib/owner-controls.mjs) --------------------
  // All 0 = off until the Owner sets them. Read by the bake (the strategy
  // engines) and at request time by the Webull paper mirror (the saved value,
  // unless Vercel sets one). The "Stop new trades" switch itself lives on the
  // Strategy engines page controls (and its banner on Top Picks and Open picks).
  { key: "OWNER_CONTROLS", scope: "build", tab: "Account limits", group: "Owner controls", kind: "switch", default: true,
    impact: "high", warn: "Off ignores Stop new trades, Avoid, Watch closely, catalyst stamps and the risk dial everywhere: Top Picks, the engines and the Webull paper mirror trade as if none were set.",
    label: "Owner controls", help: "The kill switch for the quick controls on the Strategy engines page. Off keeps what you saved but nothing applies; the account limits below still apply." },
  { key: "ACCOUNT_LIMIT_OPEN_USD", scope: "build", tab: "Account limits", group: "Engines and Webull paper", kind: "number", default: 0, min: 0, max: 5000000, step: 500, unit: "$",
    impact: "high", warn: "Once set, new strategy-engine option trades and new Webull paper opens that would push open premium past this cap are not opened. Open trades are never closed by it.",
    label: "Cap on open option premium", help: "Most option premium open at once across the engines (and, in the Webull paper account, across both records). 0 = off." },
  { key: "ACCOUNT_LIMIT_DAY_LOSS_USD", scope: "build", tab: "Account limits", group: "Engines and Webull paper", kind: "number", default: 0, min: 0, max: 1000000, step: 250, unit: "$",
    impact: "high", warn: "Once set, a day down this much stops new strategy-engine trades and new Webull paper opens until the next day. Exits keep running.",
    label: "Daily loss stop", help: "Engines: closed results today plus the open book's move since the day's first run. Webull paper: today's closed fills. 0 = off." },
  { key: "ACCOUNT_LIMIT_NAME_USD", scope: "build", tab: "Account limits", group: "Engines and Webull paper", kind: "number", default: 0, min: 0, max: 1000000, step: 250, unit: "$",
    impact: "high", warn: "Once set, a new trade that would put more than this into one stock across all engines (or the Webull paper account) is not opened.",
    label: "Cap per stock across engines", help: "Most money in one stock across every engine's open trades, options and shares at cost. 0 = off." },
  { key: "ACCOUNT_LIMIT_NEW_PER_DAY", scope: "build", tab: "Account limits", group: "Engines and Webull paper", kind: "number", default: 0, min: 0, max: 100, step: 1,
    impact: "high", warn: "Once set, the strategy engines and the Webull paper account open no more than this many new trades in a day. Later setups that day are skipped.",
    label: "Most new trades a day", help: "New signal-engine trades a day (core engines' monthly holdings not counted there), and new Webull paper opens a day (every paper order counts, core engine share lots included). 0 = off." },
  // Engine stock orders at Webull (2026-11-19, Owner rule): read at request
  // time by the Webull paper mirror (stockRangeFromSettings in
  // lib/webull-mirror.mjs; a Vercel value wins). The engine records keep
  // their own share counts.
  { key: "ACCOUNT_LIMIT_SHARES_USD", scope: "build", tab: "Account limits", group: "Engines and Webull paper", kind: "number", default: 1000000, min: 0, max: 10000000, step: 10000, unit: "$",
    impact: "high", warn: "New engine share trades and core holdings that would push open engine stock past this cap are not opened, in the engine records and in the Webull paper account. Open positions are never sold by it. 0 turns it off.",
    label: "Cap on open engine stock", help: "Added 2026-11-23 (owner: a $1,000,000 total position at any point). Most stock open at once at cost: every engine share trade and core holding (in the Webull paper account, every stock lot). A new lot that would pass it is not bought. 0 = off." },
  // 2026-11-23 (owner: "For shares its minimum is $10,000 and at most
  // $250,000"; $2,000 to $25,000 before).
  { key: "WEBULL_STOCK_MIN_USD", scope: "build", tab: "Account limits", group: "Webull paper stock orders", kind: "number", default: 10000, min: 0, max: 100000, step: 100, unit: "$",
    impact: "high", warn: "Changes how many shares the Webull paper account buys for every new engine share trade and core holding. A smaller engine lot is bought up to this much; the engine records keep their own share counts.",
    label: "Smallest engine stock order", help: "Each new engine stock order at Webull buys at least this much stock at the engine's price: a smaller lot is raised to the fewest whole shares that reach it. 0 = no minimum. Above the largest order, the largest wins." },
  { key: "WEBULL_STOCK_MAX_USD", scope: "build", tab: "Account limits", group: "Webull paper stock orders", kind: "number", default: 250000, min: 1000, max: 1000000, step: 500, unit: "$",
    impact: "high", warn: "Changes how many shares the Webull paper account buys for every new engine share trade and core holding. A bigger engine lot is cut to this much, and a stock whose single share costs more is not bought.",
    label: "Largest engine stock order", help: "Each new engine stock order at Webull buys at most this much stock at the engine's price: a bigger lot is cut to the most whole shares that fit. Shares already bought keep their size." },
  // Top Picks option orders at Webull (2026-11-20, owner: "both to 25 and we
  // can raise or lower in owner settings"; 10 before; 2026-11-23: 200
  // contracts or $200,000 of premium, a put 100 or $100,000, whichever comes
  // first): read at request time by the mirror (picksCapFromSettings in
  // lib/webull-mirror.mjs; a Vercel value wins). The Top Picks record stays
  // in percent per contract.
  { key: "WEBULL_PICKS_MAX_QTY", scope: "build", tab: "Account limits", group: "Webull paper option orders", kind: "number", default: 200, min: 1, max: 200, step: 1, unit: "contracts",
    impact: "high", warn: "Changes how many contracts the Webull paper account buys for every new Top Picks trade. A higher cap lets a cheap contract buy more, so a loss costs more dollars; trades already sent keep their size.",
    label: "Most contracts a Top Pick buys at Webull", help: "Top Picks orders at Webull are sized by risk (the engines' risk budget over one contract's risk) from 1 contract up to this many (200 since 2026-11-23; 25 before), and never more premium than the cap below, whichever comes first. Each order records the cap and the count the budget asked for when the cap set it. Needs Webull quantities above one and Top Picks risk sizing on (Live site). Orders already sent keep their size. The Top Picks record is in percent per contract either way." },
  { key: "WEBULL_PICKS_MAX_PREMIUM_USD", scope: "build", tab: "Account limits", group: "Webull paper option orders", kind: "number", default: 200000, min: 1000, max: 1000000, step: 1000, unit: "$",
    impact: "high", warn: "Changes how much premium the Webull paper account can spend on every new Top Picks trade. Orders already sent keep their size.",
    label: "Most premium a Top Pick buys at Webull ($)", help: "Added 2026-11-23. A Top Picks order at Webull buys at most this much premium (a credit spread: its width less the credit), whichever of this and the contract cap comes first; never under one contract." },
  { key: "WEBULL_PICKS_PUT_MAX_QTY", scope: "build", tab: "Account limits", group: "Webull paper option orders", kind: "number", default: 100, min: 1, max: 200, step: 1, unit: "contracts",
    impact: "high", warn: "Changes how many contracts the Webull paper account buys for every new Top Picks put. Orders already sent keep their size.",
    label: "Most contracts a Top Picks put buys at Webull", help: "Added 2026-11-23. A Top Picks put (a long put or a put spread) buys at most this many contracts at Webull, never more than the cap above." },
  { key: "WEBULL_PICKS_PUT_MAX_PREMIUM_USD", scope: "build", tab: "Account limits", group: "Webull paper option orders", kind: "number", default: 100000, min: 1000, max: 1000000, step: 1000, unit: "$",
    impact: "high", warn: "Changes how much premium the Webull paper account can spend on every new Top Picks put. Orders already sent keep their size.",
    label: "Most premium a Top Picks put buys at Webull ($)", help: "Added 2026-11-23. A Top Picks put buys at most this much premium at Webull, whichever of this and the put contract cap comes first, never more than the premium cap above." },
  // --- Live site switches (request time, can only turn off) -------------------
  { key: "CONTACT_ENABLED", scope: "site", tab: "Live site", group: "Public", kind: "switch", default: true,
    impact: "high", warn: "Off hides the public message form for every visitor. Nobody can send a message until it is back on.",
    label: "Message box", help: "The public Send us a message form. Off stops new messages; the inbox keeps every message." },
  { key: "MCP_PUBLIC_ACCESS", scope: "site", tab: "Live site", group: "Public", kind: "switch", default: true,
    impact: "high", warn: "Off cuts off everyone who uses the MCP tools without signing in, at once.",
    label: "Public MCP tools", help: "The MCP tools anyone can use without signing in, when Vercel allows them. Off = the MCP is Owner-only." },
  { key: "SPORTS_ENABLED", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports boards", help: "Enable NBA, NFL, MLB, soccer, Pick Builder and the Sports connector." },
  // Line history (2026-12-03, Owner ask): every step of every PrizePicks and
  // sportsbook line the props scans see (lib/sports/line-history.mjs). Read
  // by the props board route and, from the store, by the hourly props scan.
  { key: "SPORTS_LINE_HISTORY", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports line history", help: "Added 2026-12-03. Keeps every change of every PrizePicks line (standard, Goblin, Demon) and each sportsbook's line and odds for the same player, plus the game spread, total and moneyline, as the hourly props scan and the props board see them, and draws them on the player page's Lines tab and the game panel. No extra line requests and no AI; about 0.3 to 0.5 MB a busy day in R2. Off: no new steps are saved; the stored history stays readable." },
  // Closing prices and the low receiving-line spread (2026-12-28, build 57
  // and one fault of build 58): lib/sports/closing-prices.mjs, written by the
  // props scan and read by the data job, and lib/sports/book-grid.mjs
  // spreadFor. Read by the Sports routes and, from the store, by both jobs.
  { key: "SPORTS_CLOSING_PRICES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports closing prices", help: "Added 2026-12-28. The hourly props scan keeps each sportsbook's exact last price before a game, and the line history keeps a price step for every 1-point move instead of 3. The Best Bets record then grades each pick against the real closing price when a scan ran within 45 minutes of the start. Uses the lines the scan already reads: no extra requests, no AI. Off (or with the line history off): no closing file is written, steps go back to 3 points and the record reads the close from the steps, as before." },
  { key: "SPORTS_LOW_LINE_SPREAD", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "NFL low receiving-yards lines", help: "Added 2026-12-28. Books often post different numbers on receiving-yards lines under about 7 yards, and moving a price from one number to another used a spread of 0.4 to 9 yards where real results miss by 10 and more. On: that spread is never under 10 yards, so chances at those lines stop reading near 0% or 100%. Lines of 7.5 yards and up, other stats and other sports are unchanged. No AI. Off: the old spread." },
  // Stale-line flag (2026-12-03): lib/sports/stale-line.mjs, read by the
  // props board route and, from the store, by the hourly props scan.
  { key: "SPORTS_STALE_LINE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports stale-line flag", help: "Added 2026-12-03. Marks each props pick whose PrizePicks line the sportsbooks have moved away from since PrizePicks set it (stale), or that sits a point or more from the books without a move (apart), and splits the prop record by it. Tracking only: it drops a pick that goes against a stale line only after 30+ decided picks with a stale line win above the 57.7% break-even. Reads the saved line history; no extra requests, no AI. Off: no flags, and the rule never applies." },
  // Kalshi NBA player props (2026-12-03, Owner ask "use every data point"):
  // Kalshi's player ladders read as one more reference book beside the
  // sportsbooks (lib/sports/kalshi-props.mjs). Read by the props board route
  // and, from the store, by the hourly props scan.
  { key: "SPORTS_KALSHI_PROPS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Kalshi NBA player props", help: "Added 2026-12-03. Reads Kalshi's free public NBA player ladders (points, rebounds, assists, threes) and counts a tight Kalshi market as one more book beside the sportsbooks on the props board, the scan's picks, the line history and the MCP; a line needs three books to be priced, so Kalshi can complete a line two sportsbooks price. At most 8 free Kalshi reads a refresh, no AI. Off: Kalshi is not read and the sportsbooks alone price the lines." },
  // Cross-book comparison (2026-12-09, Owner asks: compare lines and payouts
  // across books, a consensus landing spot, our model against it, graded):
  // lib/sports/book-grid.mjs, book-grid-view.mjs, book-accuracy.mjs,
  // payout-compare.mjs. Read by the Sports route and the MCP; the extra books
  // also by the hourly props scan, the grading by the data job.
  { key: "SPORTS_BOOK_GRID", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports book grid", help: "Added 2026-12-09. Shows every book's line for a player or game side by side (sportsbooks, exchanges, Kalshi, Polymarket US, Underdog, with PrizePicks' line against them), where each book expects the player to land, the books' consensus, our model beside it and a \"check why\" flag when the model is far from the books and his last 10 games side with them. Reads the saved line history; no extra requests, no AI, changes no pick. Off: the Books tabs and the MCP's sports_compare_books say it is off." },
  { key: "SPORTS_UNDERDOG", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Underdog, Polymarket US and Hard Rock lines", help: "Added 2026-12-09. Asks for Underdog, Polymarket US and Hard Rock in one extra PropLine request beside the other books (NBA and MLB; NFL already has Polymarket US and Hard Rock, and since 2026-12-11 asks for Underdog in an extra request of its own). They show in the book grid, the line history and the MCP only: they never price a pick, move the books' median or the stale-line flag. The pick'em apps below ride the same request. No AI. Off: no extra-books request, the pick'em apps included." },
  // Pick'em apps (2026-12-11, Owner: "Build Part 1 only"): lib/sports/pickem-apps.mjs.
  { key: "SPORTS_PICKEM_APPS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sleeper, Dabble, ParlayPlay and DraftKings Pick6 lines", help: "Added 2026-12-11. Asks PropLine for four more pick'em apps in the same extra-books request as Underdog (NBA and MLB: no new request; NFL: its one extra-books request, with Underdog). Each app's line for a player and stat is shown against the books' consensus like PrizePicks' line, with Sleeper's multipliers, Dabble's own lean and Pick6's alt rungs, in the book grid, the line history, the outlier list (a pick'em line far from the books) and the MCP (sports_get_board, sports_compare_books, sports_line_moves, sports_compare_payouts). Their prices are not bettable odds: they never price a pick, enter the books' consensus or median, or the stale-line flag. No AI. Off: the request leaves the apps out." },
  // PropLine request budget (2026-12-22, Sports research item 6): lib/sports/propline-budget.mjs.
  { key: "SPORTS_PROPLINE_BUDGET", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "PropLine request budget", help: "Added 2026-12-22. The free PropLine key allows 1,000 requests a day across every sport, the board, the MCP and the NBA research collector. Each scheduled props scan reads the day's count first: from 75% it leaves out the extra-books request (Underdog, Polymarket US, Hard Rock and the pick'em apps; display only), from 88% also the game spreads, totals and moneylines (the last archived line stays), the NBA research collector reads nothing and the data job's NBA tracking reads at most 12 games, from 95% also the NBA lineups and no tracking reads. PrizePicks lines, sportsbook player prices and injuries always read. At 95% NBA picks lose the lineup: the injury report stands in, picks are marked lineup-unconfirmed, the starting role is unknown and the confirmed-inactive skip is not available. A sport past its share (NBA 35%, NFL 25%, MLB 20%, soccer 10%) gives up its extra-books request once the key passes 60%. No AI, no new request. Off: every read, as before." },
  { key: "SPORTS_PM_GAMES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Kalshi and Polymarket game lines", help: "Added 2026-12-10. The hourly props scan reads Kalshi's, Polymarket US's and Polymarket International's open game contracts (winner, spread, total, team total; full game only) from their free public APIs, no key or account, for games in the next 48 hours, and prices each after the venue's fee. Shown beside the model on each game panel's Team bets, in the MCP's sports_team_odds and the book grid as extra books (Polymarket International is reference only: not open to US traders). Never a pick, the books' median or the stale-line flag. No AI. Off: no read; the last read stays shown." },
  { key: "SPORTS_PM_PROPS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Kalshi and Polymarket player props", help: "Added 2026-12-10. The hourly props scan reads Kalshi's player-prop ladders (NBA, NFL, MLB and soccer) and Polymarket International's NBA player lines from their free public APIs, no key or account, for games in the next 48 hours. Each ladder becomes one curve: where the market expects the player to land and its chance at any line. Shown in the book grid and line history as extra books at PrizePicks' line, in the MCP's sports_compare_books (ladders) and the Pick Builder's combo check. Never a pick, the books' median or the stale-line flag; the NBA picks rule is unchanged. No AI. Off: no read; the last read stays." },
  { key: "SPORTS_PM_FUTURES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Kalshi and Polymarket futures", help: "Added 2026-12-10. The Sports data job (twice a day) reads Kalshi's and Polymarket US's open season markets from their free public APIs, no key or account: champion, conference, division, top seed, best record, awards (MVP, rookie, defense, coach), playoff spots and win totals for the NBA, NFL, MLB and the big soccer leagues. Each venue's chance (its book scaled to 100% in a one-winner market), cost after the fee, both venues side by side and the 1-day and 7-day moves from 60 days of daily points. Read in the MCP's sports_futures. Never a pick or a model input. No AI. Off: no read; the last read stays." },
  { key: "SPORTS_PM_SIGNALS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Prediction-market signals", help: "Added 2026-12-10. After each read of the Kalshi and Polymarket game lines, the hourly props scan keeps a dated point per game and venue when something changed (money traded, open interest, the main moneyline, spread and total chances) and flags money moved: a chance that moved 5+ points with 1,000+ contracts or dollars traded in that market meanwhile. After the game it grades each move against the venue's own closing chance; a verdict only from 30 graded money moves. Shown on each game panel's Team bets and in the MCP's sports_line_moves and sports_team_odds. Context only: never a pick, a grade or a model input. No AI, no new request. Off: no new points; the record stays." },
  { key: "SPORTS_SLEEPER", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sleeper injury news and fantasy adds", help: "Added 2026-12-10. The hourly props scan reads Sleeper's free public API (no key or account) for the NFL and NBA: each player's injury status, body part, NFL practice participation, depth-chart order and news time (the players file, once a day as Sleeper asks) and the most added and dropped players in Sleeper fantasy leagues over 24 hours (once an hour). It keeps a dated list of changes and flags news before books: a PrizePicks or sportsbook line that had not moved since the news, for the player and, when he is ruled out or doubtful, his teammates; later scans note when the line moved. Shown on the props board, player page, game panel and in the MCP (sports_get_player, sports_get_slate_news, sports_get_board). Context only: never a pick or a model input. No AI. Off: no read, nothing shown; the record stays." },
  { key: "SPORTS_WEATHER", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports game-day weather", help: "Added 2026-12-11. The hourly props scan reads the weather for every outdoor NFL, MLB and soccer game from free, keyless sources: Open-Meteo's best-match forecast plus the American, European and German models, and in the US the National Weather Service's hourly forecast and active alerts (wind, flood, winter storm). It keeps one read per game for the game window (an hour before to three after: rain chance, rain and snow amounts, wind, gusts, temperature) with how far the sources disagree, the history of changes, the Kalshi and Polymarket daily high-temperature and rain markets for the nearest city (whole day, context only), then what actually fell after the game, each source's rain chance graded and NFL rain games set against the closing total. Shown on each game panel, the player page's weather splits, Best bets tags and the MCP (sports_weather, sports_get_game, sports_game_day, sports_team_odds). Context only: never a pick or a model input. No AI. Off: no read, nothing shown; the record stays." },
  { key: "SPORTS_BEST_BETS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports best-bets summary", help: "Added 2026-12-10. Each sport page's Today view and the MCP's sports_best_bets: the day's best PrizePicks lines (led by the lowest of 3+ books' no-vig chance at PrizePicks' line), Goblin and Demon lines, sportsbook player props, moneylines, spreads and totals, each ranked with plain reasons. The hourly props scan freezes the first copy after 10 AM ET and the last before each game; the data job grades them after the games, by list and tier, and says whether any list has an edge yet. From the line history and stored records: no new PropLine request, no AI. Research only: never a pick or a model input. Off: nothing shown, no new copies or grading; the record stays." },
  { key: "SPORTS_OUTLIER_BOOK", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports outlier-book bets", help: "Added 2026-12-11. One book's player line, spread, total or moneyline set against the consensus of the other 3+ books (median of where each lands, with the plain average, the accuracy-weighted average once a stat passes its held-out test with 300+ graded lines, and the other books at the same line beside it). When that book sits far off (1.5 units or 12% for players) and our own model sides with the other books, the bet toward them at that book is listed in Best bets, tagged on the props board and returned by the MCP, with its own graded record. From the line history the scan already keeps: no new PropLine request, no AI. Research only: never a pick or a model input. Off: no list, no tags, no new copies; the record stays." },
  { key: "SPORTS_AI_NOTES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports reason paragraphs (Claude Haiku)", help: "Added 2026-12-10. After each hourly props scan, Claude Haiku writes a short plain-English paragraph from the numbers the site already shows for each best bet, each pick the rules issued, each of today's game-day reports, the weekly book study and each Sleeper news-before-books flag. A paragraph with a number or name not in its facts is thrown away. Written again only when those numbers change; the page, the Pick Builder and the MCP only read the saved text. About $0.0002 a paragraph; Sports' own cap is $0.25 a day (repo variable SPORTS_AI_MAX_USD) on the Sports ledger, separate from Stocks. Never a pick, a rank or a model input. Off: no calls, and saved paragraphs stop showing (the template reasons stay)." },
  { key: "SPORTS_DISTRIBUTIONS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports probability ranges", help: "Added 2026-12-11. Each player's Range tab, the board's steady / swingy tag, the game panel's score and total ranges and the MCP's sports_distribution: how a player's stat has spread out (last 5, 10, 20, 50 games and the season: standard deviation, typical range, skew, boom and bust games, hit rate at every line), our model's curve with its ranges, the chance it gives each and how often each held in testing, and the market's curve (the books' consensus with the usual width at that number; a width from a Kalshi / Polymarket ladder or the books' own lines is graded beside it and used for a stat only once it scores better on 300+ games). The hourly props scan freezes both curves before each game and the data job grades them after (Brier score at every posted line, whole-curve score, range coverage). From stored records: no new request, no AI. Research only: never a pick or a model input. Off: nothing shown, nothing frozen or graded; the record stays." },
  { key: "SPORTS_PLAYER_WIDTH", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports player width (far lines)", help: "Added 2026-12-11. The stat model's chance at a line away from a player's projection (Goblins, Demons, an outlier book's line, safe overs, ladder rungs) uses how widely his own results have swung around our forecasts (his last 60 scored games, pulled toward the league), instead of the league's usual width. Nothing changes within half a spread of the projection; the full effect starts one spread out. Used only for the stats and sides (above / below the projection) that beat the league width on the model's held-out games (300+ lines, better Brier and log loss by more than the noise, no loss at the stand-in or real PrizePicks lines); the data job refits it every run and drops a stat the live probability-range record scores worse. Can change pick chances at those lines. No AI, no requests. Off: the league width everywhere at once; the check and record stay." },
  { key: "SPORTS_NFL_QB_STARTS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "NFL quarterbacks: starts only", help: "Added 2026-12-29. A quarterback listed as the starter is projected from the games where he threw 10 or more passes, once he has two of them. Before, his games as a backup pulled a new starter's numbers far down (his 2nd to 4th start in a row: 154 passing yards projected, 222 thrown). The player page says how many games were left out. Changes NFL picks on quarterbacks. No AI, no requests. Off: every game counts again." },
  { key: "SPORTS_NFL_FILL_IN", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "NFL fill-ins: 40% of the missing work", help: "Added 2026-12-29. When a runner or receiver is ruled out, 40% of his carries and targets go to the teammates in his position group; it was 80%, which ran 14 to 20% too high this season (40%: within about 5%). Changes NFL picks on those teammates. No AI, no requests. Off: 80% again." },
  { key: "SPORTS_ROSTERS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports rosters: teams and who is out", help: "Added 2026-12-29. The data job reads today's rosters (ESPN for the NBA, MLB's own site for baseball; the NFL's were already read), so a player's page shows the team they are on now, and a player who is on none says so. An NFL regular on injured reserve counts as out even when the injury list leaves them off, so teammates' numbers take in the missing work. An NBA game a player missed is worked out from the team's schedule, so 'without this teammate' reads real games. If a roster can't be read, the team last known stays and nobody is marked out. Can change NFL and NBA picks. No AI, no PropLine requests. Off: teams come from each player's last game, and only the injury list says who is out." },
  { key: "SPORTS_PAYOUT_COMPARE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports payout comparison", help: "Added 2026-12-09. Prices one entry at every venue on one yardstick: the share of a fair price each pays (top payout x the books' chance all picks hit), from payouts you type and each book's own prices. Pick Builder card and the MCP's sports_compare_payouts. Read only, no AI. Off: both say it is off." },
  { key: "SPORTS_BOOK_STUDY", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports book accuracy and study", help: "Added 2026-12-09. The data job freezes each book's last line before every game and our model's forecast, grades them against the final stats and game scores, and refreshes a weekly study of each book's hold, outliers and who moves first. Recalibration is a proposal only: a stat needs 300+ graded lines, a held-out win and the model off by a lot; a player needs the same big miss in 3+ of his last 10 games. Picks never read it. No AI, no requests. Off: nothing is graded; stored results stay readable." },
  // Looser NBA price check (2026-12-04, Owner "we can loosen it to maybe
  // 45%"): lib/sports/nba-selection.mjs nbaSelectiveVersion. Read by the
  // props board route and, from the store, by the half-hourly props scan.
  { key: "SPORTS_NBA_LOOSE_FLOOR", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Looser NBA price check", help: "Added 2026-12-04. An NBA props pick may be issued when the lowest of its 3+ sportsbooks puts it above 45% (rules nba-market-4); before, every book had to put it above 50% (nba-market-3), and since 2026-11-30 no game cleared that. The 2-pick power play still needs 57.7% a pick to break even, so these picks are research picks, split in the prop record by rule set. No AI, no extra requests. Off: back to the 50% check (nba-market-3)." },
  // NBA lineup fallback (2026-12-13 audit: the selective rules issued no pick
  // in 68 games, every line waiting on a confirmed lineup):
  // lib/sports/nba-selection.mjs nbaSelectiveVersion. Read by the props board
  // route and, from the store, by the hourly props scan.
  { key: "SPORTS_NBA_LINEUP_FALLBACK", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "NBA lineup fallback", help: "Added 2026-12-13. When PropLine's confirmed lineup is missing for a game (feed down or old, or tonight's not posted yet), an NBA props pick may still be issued from the latest ESPN injury report (rules nba-market-5); the pick is marked lineup-unconfirmed. A player missing from a posted lineup still blocks. From 2026-11-30 to 2026-12-13 the confirmed-lineup check blocked every game. No AI, no extra requests. Off: back to confirmed lineups only (nba-market-4). The looser price check off still means nba-market-3." },
  // NBA official injury report (2026-12-22, Owner "Read PropLine
  // official_status (the NBA official injury report), with the NBA injury
  // PDFs as backup"): lib/sports/nba-official.mjs, read by
  // lib/sports/prop-sources.mjs; rules nba-market-6. Read by the props board
  // route and, from the store, by the props scans.
  { key: "SPORTS_NBA_OFFICIAL_INJURIES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "NBA official injury report", help: "Added 2026-12-22. Lays the NBA's own injury report (Out, Doubtful, Questionable, Probable, Available) over ESPN's for NBA props picks, the board, best bets and the MCP: a player the league lists Available plays, one it lists Out is skipped even when ESPN has not caught up (rules nba-market-6). Read from PropLine's injury feed (one more request a read), else from the league's own report PDF (free, no PropLine request). No AI. Off: ESPN's report only (nba-market-5)." },
  // The props scan's saved board (2026-12-22, lib/sports/saved-board.mjs).
  { key: "SPORTS_SAVED_BOARD", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports props from the saved board", help: "Added 2026-12-22. The props page shows the board the hourly props scan (or the last Refresh) built and saved, up to 90 minutes old, instead of rebuilding it on every open and every poll; Refresh lines & injuries still reads the feeds and saves the new board. Cuts the site's CPU and PropLine requests. A page set to a zone other than Pacific, a changed rule switch, or an NBA payout you entered builds the board live. NBA picks still need prices under five minutes old to be added, so on an older board they wait for a refresh. No AI. Off: every open and poll builds the board live, as before." },
  // Sports pages never build a board on their own (2026-12-24,
  // refreshOnly in lib/sports/saved-board.mjs), after the Vercel CPU limit
  // paused the site on 2026-12-17.
  { key: "SPORTS_REFRESH_ONLY", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Build Sports boards only on Refresh", help: "Added 2026-12-24, after the site used up its Vercel processing time. The props page and the Props board tab show the last saved board with its age, up to 24 hours old, and never build one just because a page is open; Refresh builds a new one. On a board over 90 minutes old no pick can be added until a refresh. With no saved board for today the page asks for a refresh. Checking an NBA payout still builds one board. The MCP tools are not affected. No AI. Off: a board over 90 minutes old is rebuilt on every open and poll, as before. Needs the saved board switch above." },
  // The props scan's saved copy of the heavy Sports MCP answers (2026-12-22,
  // lib/sports/mcp-slate.mjs). Read by the MCP and the props board route and,
  // from the store, by the props scans.
  { key: "SPORTS_MCP_SLATE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Sports MCP answers from the props scan", help: "Added 2026-12-22. After each hourly props scan the slate's heavy Owner MCP answers (the props board, safe overs, game-day reports, best bets) are built once from the scan's own feed read and saved; the MCP tools and the Props board tab serve that copy, up to 90 minutes old, while it holds every game a live answer would (default arguments, today's games, no game started that it ranked) instead of rebuilding the slate on every call. Answers say when they come from the scan; a call can ask for a fresh read, and Refresh on the Props board still reads the feeds. Cuts the site's CPU. No AI, no new request. Off: every call builds live, as before." },
  // The All picks page (2026-12-31, lib/sports/all-picks.mjs). Read by the
  // Sports route and MCP and, from the store, by the props scans.
  { key: "SPORTS_ALL_PICKS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "All picks page", help: "Added 2026-12-31. One Sports page with every recommended player line and moneyline across the four sports, each with the sportsbook to use and its price, plus the MCP tool sports_all_picks. Since 2027-01-01 only its best picks are recommended (a price 2% or more over what it needs after fees, with three or more other places all agreeing), and their results are scored on the page. The hourly props scan saves the list from what it has just stored; opening the page builds nothing. It changes no other pick or record. No AI, no new request. Off: the page says it is switched off, the scan saves no list and the score stops." },
  // Soccer closing-odds check (2026-12-03, lib/sports/soccer-market-check.mjs):
  // documented as SPORTS_MARKET_CHECK=0 since #988 but no workflow passed it
  // and no setting set it, so it could not be turned off (audit 2026-12-03).
  // Read from the store by the sports data job (scripts/sports-ingest.mjs).
  { key: "SPORTS_MARKET_CHECK", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Soccer closing-odds check", help: "Added 2026-12-03. Once per ET day the sports data job reads football-data.co.uk's closing odds for the big five soccer leagues and scores the frozen win-by forecasts against them (three-way Brier score and log loss, game by game), plus a score cross-check against ESPN. Context only: it changes no forecast or pick. Free, no AI. Off: the check is not read; the last saved check stays readable." },
  { key: "MCP_ENABLED", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off disconnects ChatGPT, Claude and every other AI client from the site at once, for both owners.",
    label: "MCP server", help: "The read-only research server for ChatGPT, Claude and other AI clients." },
  { key: "MCP_BOOK_EXPOSURE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "MCP book exposure", help: "The Owner MCP tool get_book_exposure: the Webull paper book's net direction, decay, exposure by engine and stock and opposite bets. It reads only each open trade's held size from the Webull paper ledger. Off removes the tool." },
  { key: "MCP_POSITION_EVAL", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "MCP position check", help: "The Owner MCP tool evaluate_position: P/L, greeks, odds, a price x date grid, an exit plan, alternatives and a hold / trim / exit read for one call, put or stock you hold. It makes one live Yahoo quote call and no AI call. Off removes the tool." },
  { key: "MCP_APPS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "MCP answer cards", help: "Show cards for the price chart (get_price_history) and position check in chat apps that support MCP Apps. The card shows only the answer's own numbers, makes no request and calls no tool. Off keeps the text answers and drops the cards." },
  { key: "JOURNAL_ENABLED", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Intuition journal", help: "The Owner journal panel (Journal button in the header) and its MCP tool. Off hides it for both owners; every entry and picture is kept." },
  { key: "WEBULL_MIRROR", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Trades that open or close while it is off are not copied when they happen, so the Webull paper record gets gaps or late fills.",
    label: "Webull paper mirror", help: "Copies Top Picks trades into the Webull paper account. Off pauses it. It only runs when Vercel has it on." },
  // Webull paper sizing (2026-11-19). Each can only turn its part off; trades
  // already in the paper account keep being managed and closed either way.
  { key: "WEBULL_SHARES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off stops new share orders reaching the Webull paper account: engine share trades and the Trend, Momentum and Multi-asset rotation holdings stay on their own records only. Shares already bought keep being sold when their trades close.",
    label: "Webull share orders", help: "Engine share trades and the Trend follower, Momentum basket and Multi-asset rotation holdings are bought and sold as stock in the Webull paper account." },
  { key: "WEBULL_CORE_CATCHUP", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Webull: catch up core holdings", help: "A Trend follower, Momentum basket or Multi-asset rotation holding the engine bought while the site was down is bought once when the mirror is back, in a regular session at that day's price, and labeled as bought late (added 2026-12-22). Also, since 2026-12-02: The Trend follower bought its lot on 17 November 2026, two days before share orders reached the Webull paper account, so it was never bought there and the engine has no live fills. While it is still held, the mirror buys it once in a regular session at today's price; the engine record keeps its own entry and the trade is labeled as bought late. And since 2 January 2027 a core buy that missed (the price ran from the limit, or orders were paused all day) is tried again once a day, up to ten days, at that day's price, while the engine still holds it; never after a not-enough-cash hold. Needs Webull share orders on. Off: a missed or older core holding stays on its engine's record only." },
  { key: "WEBULL_QTY", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off sends one contract per option trade to Webull again, whatever size the record or the risk budget asks for. Trades already sent keep their size.",
    label: "Webull quantities above one", help: "Option orders send each trade's size (1 to 200 contracts): an engine trade's own quantity, a Top Pick's risk size up to the Top Picks cap (Account limits). Off = one contract per trade." },
  { key: "WEBULL_PICKS_SIZING", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off sends one contract per Top Picks trade to Webull. The Top Picks record is in percent per contract either way.",
    label: "Webull Top Picks risk sizing", help: "Top Picks orders at Webull are sized by risk (the engines' risk budget, $2,000 unless set): the whole premium under a month to expiry, else premium x stop x 1.25. 1 contract up to the Top Picks caps (Account limits: 200 contracts or $200,000 of premium, a put 100 or $100,000, unless set). Needs quantities above one on." },
  // Webull's own data in the mirror (2026-11-19, wave 2 build A). Each can
  // only turn its part off; trades already sent are untouched.
  { key: "WEBULL_CONTRACT_CHECK", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off sends option orders without checking Webull's contract list first, so an order for a contract Webull won't trade is sent and rejected, and limits use the old price step.",
    label: "Webull contract check", help: "Before the first order of an option trade, the mirror looks the contract up in Webull's own contract list. Not listed or not tradable: no order, logged as missed (Not tradable at Webull). Also uses Webull's Penny Pilot flag for the price step." },
  { key: "WEBULL_REAL_FEES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Webull real fees", help: "After each mirror run, reads the real commission and fees of filled orders from Webull's order history (last 7 days). Off keeps the order preview's estimate where the order record had no fee." },
  // The Owner's own hand-placed trades (2026-11-29, lib/owner-trades.mjs).
  { key: "OWNER_TRADES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "My trades (hand-placed)", help: "Each mirror run first reads Webull's order history for orders you placed by hand in the Webull app (any order whose ID doesn't start with ms), keeps them in your own record for the My trades page, and tells the mirror they are yours so they never pause or change an engine trade. Off stops the reading; the mirror then treats a hand trade as it did before (it pauses for review) and your record is kept." },
  // The Owner's P/L kept out of the engines' account value (2026-12-07).
  { key: "NAV_WITHOUT_OWNER", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off sizes the engines and Top Picks from the whole Webull account value again, so your own hand trades' gains and losses make their trades bigger or smaller.",
    label: "Engines size without my trades' P/L", help: "The engines and Top Picks size each Webull trade as a % of the account value. With this on, that value is the account value less the P/L of your own hand trades (My trades), priced at Webull's own last prices, so your trades never resize an engine trade. A hand trade with no Webull price counts at its cost. Needs My trades on." },
  { key: "WEBULL_TASTY_QUOTES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off prices option orders off Yahoo's quote again, not tastytrade's real-time quote.",
    label: "tastytrade option quotes for option orders", help: "Added 2026-12-10. Option orders in the Webull paper account are priced off tastytrade's real-time option quote (one call for a batch of contracts) instead of Yahoo's delayed one. Yahoo is the backup when tastytrade has no login, fails twice, or the quote is missing, halted, crossed or over 30 minutes old. Needs TASTYTRADE_API_KEY in Vercel; without it Yahoo is used as before." },
  { key: "MCP_SCHWAB_QUOTES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Schwab quotes in the MCP position check", help: "Added 2026-12-13. The MCP's evaluate_position prices a held option off Schwab's real-time quote, with greeks, while the Owner's Schwab sign-in is good (7 days); then tastytrade, then Yahoo. Needs SCHWAB_APP_KEY and SCHWAB_APP_SECRET in Vercel. Off: tastytrade and Yahoo as before." },
  { key: "MCP_SCHWAB_LIVE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Schwab live market tools in the MCP", help: "Added 2026-12-13. Owner-only MCP tools that read Schwab live with the Owner's Schwab sign-in: schwab_quotes, schwab_option_chain, schwab_price_history, schwab_market (movers and hours) and schwab_fundamentals. Needs SCHWAB_APP_KEY and SCHWAB_APP_SECRET in Vercel. Off: those tools answer that they are switched off." },
  { key: "MCP_SCHWAB_ACCOUNT", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "On lets the MCP of the Owner who signed in to Schwab, and no other Owner, read their real Schwab balances, positions, orders and transactions (read only, account numbers cut to their last four digits).",
    label: "Schwab account data in the MCP", help: "Added 2026-12-13. Owner-only, read-only MCP tools schwab_account (balances and positions), schwab_orders (order history, up to 60 days) and schwab_transactions. Nothing can be placed, changed or cancelled. Account data is read live and never saved. Off: those three tools answer that they are switched off." },
  { key: "MCP_TASTY_QUOTES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "tastytrade quotes in the MCP position check", help: "Added 2026-12-10. The MCP's evaluate_position prices a held option off tastytrade's real-time quote, with greeks, and falls back to Yahoo. Needs TASTYTRADE_API_KEY in Vercel. Off: Yahoo only." },
  { key: "WEBULL_STOCK_QUOTES", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off prices share orders off Yahoo's quote again, not Webull's own real-time quote.",
    label: "Webull stock quotes for share orders", help: "Share orders are priced off Webull's real-time stock quote. Yahoo is the backup when Webull fails, is stale (no trade in 5 minutes) or differs from Yahoo by over 1%. Option orders keep Yahoo either way." },
  // The Webull loss review (2026-12-02, docs/webull-paper-controls.md "Exit
  // chase" and "Resting stops"). Each can only turn its part off.
  { key: "WEBULL_EXIT_CHASE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off puts exits back on the old rule: after the 2% and 4% steps an unfilled exit waits for the end-of-day sweep, which sells at any price.",
    label: "Webull exit chase", help: "When an exit misses its 2% and 4% steps, the next orders sell at the quote's mid and then the bid (about 8 minutes in all) instead of waiting for the end-of-day sweep. Applies to every Webull exit, Top Picks included (the Track Record is unchanged). Entries are unchanged." },
  { key: "WEBULL_SHARE_GUARD", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off cancels no stop already at Webull, but sends no new one: a share trade that falls through its stop between builds is sold at the next build or the end-of-day sweep.",
    label: "Webull resting stops for engine shares", help: "Each open engine share trade keeps a stop order at Webull at the engine's own stop price (good till cancelled, or for the day when Webull refuses that), so a fall through the stop sells at once. The stop comes off before any exit or scale-out order. Core holdings and paper trials with no stop get none." },
  // Hand closes (2026-12-11, lib/webull-mirror.mjs adoptOwnerHandCloses).
  { key: "WEBULL_HAND_CLOSE", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    label: "Adopt my hand sale of an engine's option", help: "Added 2026-12-11. When you sell an engine's option by hand in the Webull app, the mirror used to hold that engine trade for review with no end, and My trades showed your sale as a short. On: when the sale exactly matches one open engine option (same contract and count, nothing else of yours on it, Webull now holds none), the mirror takes your sale as that trade's exit, My trades drops it at the next read, and the engine record closes the trade at your sale price as not counted. Anything that does not match exactly still waits for review on My trades. Top Picks and share trades are never adopted. Needs My trades on. Off: held for review, as before." },
  // A stuck sale (2026-12-22, lib/webull-mirror.mjs saleReviewOnly).
  { key: "WEBULL_SALE_HOLD", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off puts the old rule back: one sale Webull keeps refusing stops every new Webull buy, for every engine and Top Picks, until it goes through.",
    label: "A stuck sale holds only its own stock", help: "Added 2026-12-22. When Webull refuses or doesn't fill a sale 12 times in a day, or it is still unfilled at the close, the trade is marked for review. On: that mark stops new buys in the same stock only, and clears by itself once the sale goes through. The run still shows red until then. An order whose outcome is unknown, or holdings that don't match Webull, still stop every new buy." },
  // A review mark left by one odd answer from Webull (2026-12-30,
  // lib/webull-mirror.mjs checkReview).
  { key: "WEBULL_REVIEW_CLEAR", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off puts the old rule back: one odd answer from Webull about one trade stops every new Webull buy, for every engine and Top Picks, until a person clears the mark.",
    label: "Clear a review mark once Webull agrees again", help: "Added 2026-12-30. When Webull's answer about an order doesn't fit the trade (a fill count, the contracts), the trade is marked for review and no new buy goes out. On: the mark clears by itself after two looks at Webull, at least a minute apart, that both show the trade's orders finished exactly as ordered, that same position held, and the trade still open on our record. It stays, and a person has to look, when any count differs, an order's outcome is unknown, Webull refused the order three times, the stock split or the option expired." },
  // The Owner's open sell orders before a sale (2026-12-24,
  // lib/owner-trades.mjs ownerSellReader, lib/webull-mirror.mjs heldByOwnerOrder).
  { key: "WEBULL_OWNER_ORDERS", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off puts the old rule back: the site sends an engine's sale without looking at your open orders, tries a refused sale up to 12 times a day, and misses an order of yours that fills more than a day after you placed it.",
    label: "Check my open orders before an engine sells", help: "Added 2026-12-24. Your own open sell order can hold an engine's contracts or shares too, and Webull then refuses the engine's sale. On: before a sale the site reads your open orders. If one holds what it is about to sell, it sends nothing and says why on the Engines page and on My trades, and your order never pauses an engine's buys. If none does and Webull still refuses, it stops after 3 refusals a day (the last just before the close) and shows Webull's answer. If you sell exactly the engine's contracts or shares by hand, the stuck trade closes. A sale that was held up this way has no paper result, so it stays out of the averages; the engine's own record is unchanged. The site also keeps reading an order you placed days ago until it fills or ends, so My trades stays right. Your orders are never changed or cancelled. Needs My trades on." },
  // The daily Webull data runner (2026-11-19, docs/webull-data.md): read-only
  // Webull data saved after the close. Each can only turn its part off.
  { key: "WEBULL_DATA", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off stops every daily Webull data save. Days missed while it is off are not saved later, and expired option contracts whose prices Webull deletes in the meantime are lost for good.",
    label: "Webull daily data", help: "After the close, saves read-only Webull data for research: option prices, and the other daily Webull logs. Never shown on public pages." },
  { key: "WEBULL_OPTION_SAVER", scope: "site", tab: "Live site", group: "Owner", kind: "switch", default: true,
    impact: "high", warn: "Off stops saving option prices. Expired contracts' price histories that Webull deletes about a week after expiry are lost for good while it is off.",
    label: "Webull option price saver", help: "Saves bid, ask, IV, Greeks and open interest for our names' near-the-money options every day, and each expired contract's full daily price history before Webull deletes it." },
  // Webull data logs (W3, lib/webull-data/, 2026-11-19). Each stops both the
  // daily save (the Vercel webull-data runner reads the same switch) and the
  // bake's use of what is saved. Owner pages only.
  { key: "WEBULL_FLOW_LOG", scope: "site", tab: "Live site", group: "Webull data", kind: "switch", default: true,
    label: "Webull order flow log", help: "Saves Webull's large, medium and small money in and out for every covered stock once a day (Webull keeps only 5 days). Shown on the stock page's Owner tab and logged as shadow inputs; never a vote." },
  { key: "WEBULL_BREADTH_LOG", scope: "site", tab: "Live site", group: "Webull data", kind: "switch", default: true,
    label: "Webull market breadth log", help: "Saves Webull's market sectors (up, down, flat), the spread of every US stock's daily move, 52-week highs and lows, top gainers, losers and most active once a day. Shown on Market analysis and the Bottom tracker; never a vote." },
  { key: "WEBULL_CLOSES_LOG", scope: "site", tab: "Live site", group: "Webull data", kind: "switch", default: true,
    label: "Webull daily closes log", help: "Added 2026-12-04. Saves Webull's regular close and previous close for every covered name once a day after the close (about two calls). The learned price checks compare them with Yahoo's bars and warn when the two disagree; only the % gap is shown, never a Webull price. Off stops the save and the cross-check." },
  { key: "WEBULL_BACKUPS", scope: "site", tab: "Live site", group: "Webull data", kind: "switch", default: true,
    impact: "high", warn: "Off stops Webull's earnings dates from filling in for a missing Yahoo or Nasdaq date in the Top Picks decision, which can change whether earnings fall inside a trade and so its structure.",
    label: "Webull backups", help: "Saves Webull's earnings calendar, analyst ratings and targets, Fear & Greed and the economic calendar. The bake uses a value only when our main source has none, labels it backup source, and lists every disagreement on Market analysis." },
  // --- Costs (Running costs page, 2026-11-30, lib/running-costs.mjs) ------------
  // The budget draws a line and a warning on the Running costs page, and since
  // 2026-11-30 it is also the build's daily dollar cap (aiUsdCapFrom in
  // build.mjs; AI_DAILY_USD_CAP wins). Read by the bake into
  // ai-cost-history.json; the page reads the live values.
  { key: "COST_BUDGET_DAY_USD", scope: "build", tab: "Costs", group: "Budget", kind: "number", default: COST_BUDGET_DEFAULT, min: 0.5, max: 50, step: 0.25, unit: "$",
    label: "AI budget per trading day", help: "What AI may cost in one day ($6 since 2026-12-07 for the 23/5 engine runs; $4.50 from 2026-12-03). It is also the hard daily cap: once today's estimated AI spend reaches it, no more AI calls run that day (bulk calls stop $0.20 short so the narratives and Brief still run). The Running costs page draws it as a line, warns when a day or the month runs over, and sets the month's budget (this × the month's trading days)." },
  { key: "COST_CLAUDE_CREDIT_USD", scope: "build", tab: "Costs", group: "Budget", kind: "number", default: 100, min: 0, max: 1000, step: 5, unit: "$",
    label: "Claude credit per month", help: "The monthly Claude credit the API key draws from. The page shows how much of it this month's Claude calls have used. 0 hides the line." },
  ...[["CLAUDE", "Claude API", "minime"], ["GEMINI", "Gemini API (backup)", "unset"], ["VERCEL", "Vercel", "free"], ["R2", "Cloudflare R2", "free"], ["GITHUB", "GitHub", "free"], ["DOMAIN", "Domain (mingstreet.app)", "unset"], ["OTHER", "Other subscriptions", "unset"]].map(([id, name, dflt]) => (
    { key: `COST_PAYER_${id}`, scope: "build", tab: "Costs", group: "Who pays", kind: "choice", default: dflt,
      options: COST_PAYERS.map((o) => o.slice()),
      label: `Who pays: ${name}`, help: `Whose card or account ${name} is billed to. The Running costs page totals each Owner's share from this.` })),
  ...[["VERCEL", "Vercel", "month"], ["R2", "Cloudflare R2", "month"], ["GITHUB", "GitHub", "month"], ["DOMAIN", "Domain (mingstreet.app)", "year"], ["OTHER", "Other subscriptions", "month"]].map(([id, name, per]) => (
    { key: `COST_${id}_USD`, scope: "build", tab: "Costs", group: "Plan prices", kind: "number", default: 0, min: 0, max: 1000, step: 1, unit: "$",
      label: `${name}: price per ${per}`, help: `What ${name} costs per ${per} today. 0 = free plan.${per === "year" ? " The page counts a twelfth of it each month." : ""}` })),
]);

const BY_KEY = new Map(OWNER_SETTINGS.map((d) => [d.key, d]));
export const ownerSettingDef = (key) => BY_KEY.get(key) || null;

// The environment value that means "off" for each site switch.
const SITE_OFF = { CONTACT_ENABLED: "0", JOURNAL_ENABLED: "0", MCP_BOOK_EXPOSURE: "0", MCP_POSITION_EVAL: "0", MCP_APPS: "0", SPORTS_ENABLED: "0", SPORTS_SAVED_BOARD: "0", SPORTS_REFRESH_ONLY: "0", SPORTS_MCP_SLATE: "0", SPORTS_ALL_PICKS: "0", SPORTS_LINE_HISTORY: "0", SPORTS_CLOSING_PRICES: "0", SPORTS_LOW_LINE_SPREAD: "0", SPORTS_KALSHI_PROPS: "0", SPORTS_STALE_LINE: "0", SPORTS_NBA_LOOSE_FLOOR: "0", SPORTS_NBA_LINEUP_FALLBACK: "0", SPORTS_NBA_OFFICIAL_INJURIES: "0", SPORTS_MARKET_CHECK: "0", SPORTS_BOOK_GRID: "0", SPORTS_UNDERDOG: "0", SPORTS_PICKEM_APPS: "0", SPORTS_PROPLINE_BUDGET: "0", SPORTS_PM_GAMES: "0", SPORTS_PM_PROPS: "0", SPORTS_PM_FUTURES: "0", SPORTS_PM_SIGNALS: "0", SPORTS_SLEEPER: "0", SPORTS_WEATHER: "0", SPORTS_BEST_BETS: "0", SPORTS_OUTLIER_BOOK: "0", SPORTS_DISTRIBUTIONS: "0", SPORTS_PLAYER_WIDTH: "0", SPORTS_NFL_QB_STARTS: "0", SPORTS_NFL_FILL_IN: "0", SPORTS_ROSTERS: "0", SPORTS_AI_NOTES: "0", SPORTS_PAYOUT_COMPARE: "0", SPORTS_BOOK_STUDY: "0", MCP_ENABLED: "0", MCP_PUBLIC_ACCESS: "0", WEBULL_MIRROR: "off",
  WEBULL_SHARES: "0", WEBULL_CORE_CATCHUP: "0", WEBULL_QTY: "0", WEBULL_PICKS_SIZING: "0", WEBULL_CONTRACT_CHECK: "0", WEBULL_REAL_FEES: "0", WEBULL_STOCK_QUOTES: "0", WEBULL_EXIT_CHASE: "0", WEBULL_SHARE_GUARD: "0", WEBULL_HAND_CLOSE: "0", WEBULL_SALE_HOLD: "0", WEBULL_REVIEW_CLEAR: "0", WEBULL_OWNER_ORDERS: "0", OWNER_TRADES: "0", NAV_WITHOUT_OWNER: "0",
  // Added 2026-12-11: missing since #1050, so turning these off did nothing.
  WEBULL_TASTY_QUOTES: "0", MCP_TASTY_QUOTES: "0", MCP_SCHWAB_LIVE: "0", MCP_SCHWAB_ACCOUNT: "0",
  // Added 2026-12-13 with the Schwab position check.
  MCP_SCHWAB_QUOTES: "0",
  WEBULL_DATA: "0", WEBULL_OPTION_SAVER: "0", WEBULL_FLOW_LOG: "0", WEBULL_BREADTH_LOG: "0", WEBULL_BACKUPS: "0", WEBULL_CLOSES_LOG: "0" };

export function etDate(at = new Date()) {
  const d = at instanceof Date ? at : new Date(at);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// True when this value may not be set yet (before the lock date).
export function isLocked(def, value, today = etDate()) {
  if (!def || !def.lockedUntil || today >= def.lockedUntil) return false;
  if (sameValue(value, def.default)) return false;
  if (Array.isArray(def.lockedValues)) return def.lockedValues.includes(value);
  return true;
}

function sameValue(a, b) { return a === b; }

// True when a change away from the default needs an "are you sure".
export const needsConfirm = (def) => !!(def && (def.confirm || def.impact === "high"));

// Clean one value for a setting; undefined when it is not allowed.
export function cleanValue(def, raw) {
  if (!def) return undefined;
  if (def.kind === "switch") {
    if (raw === true || raw === "on" || raw === "1" || raw === 1) return true;
    if (raw === false || raw === "off" || raw === "0" || raw === 0) return false;
    return undefined;
  }
  if (def.kind === "number") {
    if (raw === "" || raw == null || typeof raw === "boolean") return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < def.min || n > def.max) return undefined;
    const steps = Math.round((n - def.min) / def.step);
    if (Math.abs(def.min + steps * def.step - n) > 1e-9) return undefined;
    return Math.round(n * 1e6) / 1e6;
  }
  if (def.kind === "choice") {
    const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    return def.options.some((o) => o[0] === v) ? v : undefined;
  }
  return undefined;
}

// The environment string for a value.
export function envValue(def, value) {
  if (def.kind === "switch") {
    if (def.scope === "site") return value ? null : SITE_OFF[def.key];
    return value ? "1" : "0";
  }
  return String(value);
}

function emptyDoc() {
  return { version: OWNER_SETTINGS_VERSION, values: {}, updatedAt: null, by: null, seq: 0, history: [] };
}

function cleanChange(c) {
  const def = c && ownerSettingDef(c.key);
  if (!def) return null;
  const v = (x) => (x == null ? null : cleanValue(def, x) ?? null);
  return { key: def.key, from: v(c.from), to: v(c.to) };
}

// Also handle pre-split records when restoring a legacy backup.
function keepHistory(rows) {
  const remaining = { stocks: OWNER_SETTINGS_HISTORY, sports: OWNER_SETTINGS_HISTORY };
  return rows.filter(h => {
    if (!Array.isArray(h?.changes)) return false;
    const sites = new Set(h.changes.filter(c => typeof c?.key === "string")
      .map(c => c.key.startsWith("SPORTS_") ? "sports" : "stocks"));
    if (![...sites].some(site => remaining[site] > 0)) return false;
    for (const site of sites) remaining[site]--;
    return true;
  });
}

// Persist only the validated changes. The other deployment may already know
// about keys this server cannot parse. Its raw data never reaches the client.
export function mergeStoredSettings(previous, next) {
  const entry = next.history[0];
  const values = { ...previous?.values };
  for (const { key, to } of entry.changes) {
    if (to == null) delete values[key];
    else values[key] = to;
  }
  const history = (previous?.history || []).map(h =>
    entry.kind === "undo" && h?.id === entry.of ? { ...h, undone: true } : h);
  return { ...previous, ...next, values, history: keepHistory([entry, ...history]) };
}

// Read the stored record. A missing, unreadable or unknown record reads as
// every default, and unknown keys or out-of-range values are dropped, so a bad
// file can never push a setting outside its range.
export function readOwnerSettingsDoc(raw) {
  let doc = null;
  try {
    if (raw == null) doc = null;
    else if (typeof raw === "string") doc = JSON.parse(raw);
    else if (raw instanceof Uint8Array) doc = JSON.parse(Buffer.from(raw).toString("utf8"));
    else doc = raw;
  } catch { doc = null; }
  if (!doc || typeof doc !== "object") return emptyDoc();
  const values = {};
  const src = doc.values && typeof doc.values === "object" ? doc.values : {};
  for (const def of OWNER_SETTINGS) {
    if (!Object.prototype.hasOwnProperty.call(src, def.key)) continue;
    const v = cleanValue(def, src[def.key]);
    if (v !== undefined && !sameValue(v, def.default)) values[def.key] = v;
  }
  const history = keepHistory(Array.isArray(doc.history) ? doc.history : []).map((h) => ({
    id: Number.isFinite(Number(h.id)) ? Number(h.id) : 0,
    at: typeof h.at === "string" ? h.at : null,
    by: typeof h.by === "string" ? h.by.slice(0, 64) : null,
    kind: ["set", "reset", "reset-all", "undo"].includes(h.kind) ? h.kind : "set",
    changes: (Array.isArray(h.changes) ? h.changes : []).map(cleanChange).filter(Boolean),
    ...(h.undone ? { undone: true } : {}),
    ...(Number.isFinite(Number(h.of)) ? { of: Number(h.of) } : {}),
  })).filter(h => h.changes.length);
  return {
    version: OWNER_SETTINGS_VERSION,
    values,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    by: typeof doc.by === "string" ? doc.by.slice(0, 64) : null,
    seq: Number.isFinite(Number(doc.seq)) ? Number(doc.seq) : history.reduce((m, h) => Math.max(m, h.id), 0),
    history,
  };
}

export const currentValue = (doc, def) => (Object.prototype.hasOwnProperty.call(doc.values, def.key) ? doc.values[def.key] : def.default);

// Apply one Owner request:
//   { act: "set", values: { KEY: value, ... }, confirm? }
//   { act: "reset", key }        one setting back to its default
//   { act: "reset-all" }         every setting back to its default
//   { act: "undo" }              reverse the newest change not yet undone
// Returns { doc } | { doc, unchanged: true } | { error }.
// The jobs still read the full document. Browser reads, writes, resets and
// undo are restricted to one site, including pre-split mixed history entries.
const inSite = (key, site) => !site || (key.startsWith("SPORTS_") === (site === "sports"));
export function applyOwnerSettingsRequest(current, body, { site, at = new Date().toISOString(), by = null } = {}) {
  const cur = readOwnerSettingsDoc(current);
  const who = typeof by === "string" && by ? by.slice(0, 64) : null;
  const today = etDate(at);
  const act = body && typeof body === "object" ? body.act : null;
  let target = null; // { KEY: value|null(default) }
  let kind = act;
  let undoOf = null;
  if (act === "set") {
    const vals = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? body.values : null;
    const keys = vals ? Object.keys(vals) : [];
    if (!keys.length || keys.length > OWNER_SETTINGS.length) return { error: "nothing to change" };
    target = {};
    for (const k of keys) {
      const def = ownerSettingDef(k);
      if (!def || !inSite(k, site)) return { error: `unknown setting ${String(k).slice(0, 40)}` };
      const v = cleanValue(def, vals[k]);
      if (v === undefined) return { error: `${def.label}: value out of range` };
      if (isLocked(def, v, today)) return { error: `${def.label} can't be turned on before ${def.lockedUntil}` };
      target[k] = sameValue(v, def.default) ? null : v;
    }
  } else if (act === "reset") {
    const def = ownerSettingDef(body.key);
    if (!def || !inSite(def.key, site)) return { error: "unknown setting" };
    target = { [def.key]: null };
  } else if (act === "reset-all") {
    target = Object.fromEntries(OWNER_SETTINGS.filter(d => inSite(d.key, site)).map((d) => [d.key, null]));
  } else if (act === "undo") {
    const last = cur.history.find((h) => h.kind !== "undo" && !h.undone && h.changes.every(c => inSite(c.key, site)));
    if (!last) return { error: "nothing to undo" };
    target = {};
    for (const c of last.changes) {
      const def = ownerSettingDef(c.key);
      // An undo may never turn a locked value back on early.
      if (c.from != null && isLocked(def, c.from, today)) return { error: `${def.label} can't be turned on before ${def.lockedUntil}` };
      target[c.key] = c.from;
    }
    undoOf = last.id;
  } else return { error: "bad request" };

  const changes = [];
  const values = { ...cur.values };
  for (const [k, v] of Object.entries(target)) {
    const def = ownerSettingDef(k);
    const from = Object.prototype.hasOwnProperty.call(values, k) ? values[k] : null;
    if (sameValue(from, v)) continue;
    if (v == null) delete values[k]; else values[k] = v;
    changes.push({ key: def.key, from, to: v });
  }
  if (!changes.length && undoOf == null) return { doc: cur, unchanged: true };
  // Moving a big-impact or locked-hook setting off its default needs an
  // explicit "are you sure" (body.confirm), whether by a set or an undo.
  // Going back to the default (reset, reset all) never does.
  const needs = changes.filter((c) => c.to != null && needsConfirm(ownerSettingDef(c.key)));
  if (needs.length && body.confirm !== true) return { error: `${needs.map((c) => ownerSettingDef(c.key).label).join(", ")}: needs confirmation`, needsConfirm: true };
  const id = cur.seq + 1;
  const history = cur.history.map((h) => (undoOf != null && h.id === undoOf ? { ...h, undone: true } : h));
  const entry = { id, at, by: who, kind, changes, ...(undoOf != null ? { of: undoOf } : {}) };
  return { doc: { version: OWNER_SETTINGS_VERSION, values, updatedAt: at, by: who, seq: id, history: keepHistory([entry, ...history]) } };
}

// What the page shows: the catalog with each setting's value.
export function ownerSettingsView(doc, { site, today = etDate(), applied = null, env = null } = {}) {
  const d = readOwnerSettingsDoc(doc);
  const history = d.history.filter(h => h.changes.every(c => inSite(c.key, site)));
  if (site && applied) {
    const visible = key => ownerSettingDef(key) && inSite(key, site);
    const latest = history.find(h => h.id <= applied.seq || (!applied.seq && h.at === applied.settingsUpdatedAt));
    applied = {
      appliedAt: applied.appliedAt, builtAtIso: applied.builtAtIso,
      settingsUpdatedAt: latest?.at ?? null,
      applied: Object.fromEntries(Object.entries(applied.applied || {}).filter(([key]) => visible(key))),
      pinned: (applied.pinned || []).filter(visible),
      skipped: (applied.skipped || []).filter(row => visible(row.key)),
      ...(site === "stocks" ? { picksTag: applied.picksTag } : {}),
    };
  }
  const pinned = new Set(Array.isArray(applied?.pinned) ? applied.pinned : []);
  return {
    version: d.version,
    updatedAt: site ? history[0]?.at ?? null : d.updatedAt,
    by: site ? history[0]?.by ?? null : d.by,
    today,
    settings: OWNER_SETTINGS.filter(d => inSite(d.key, site)).map((def) => {
      const value = currentValue(d, def);
      // A site switch is held off by Vercel when its env already says off.
      const vercelOff = def.scope === "site" && env ? siteEnvOff(def.key, env) : false;
      return {
        key: def.key, scope: def.scope, tab: def.tab, group: def.group, kind: def.kind, label: def.label, help: def.help,
        default: def.default, value, changed: !sameValue(value, def.default),
        ...(def.kind === "number" ? { min: def.min, max: def.max, step: def.step, unit: def.unit || null } : {}),
        ...(def.kind === "choice" ? { options: def.options } : {}),
        ...(def.picks ? { picks: true } : {}),
        ...(needsConfirm(def) ? { confirm: true } : {}),
        ...(def.impact === "high" ? { impact: "high", warn: def.warn } : {}),
        ...(def.lockedUntil && today < def.lockedUntil ? { lockedUntil: def.lockedUntil, lockedValues: def.lockedValues || null } : {}),
        ...(pinned.has(def.key) ? { pinned: true } : {}),
        ...(vercelOff ? { vercelOff: true } : {}),
      };
    }),
    history,
    applied: applied || null,
    // The never-trade list (lib/never-trade.mjs): shown read-only on the
    // Account limits tab. It is code, not a setting, so nothing here changes it.
    ...(site === "sports" ? {} : { neverTrade: neverTradeView() }),
  };
}

function siteEnvOff(key, env) {
  const v = String(env[key] ?? "").trim().toLowerCase();
  if (key === "WEBULL_MIRROR") return v !== "on";
  if (key === "MCP_PUBLIC_ACCESS") return v !== "1";
  return v === "0";
}

// --- build side ---------------------------------------------------------------
// Copy saved build values into env. A key already set (non-empty) in env is a
// repo variable and wins (pinned). Locked values are skipped again here, so a
// hand-edited file can't switch one on early. Returns the report the build
// writes to owner-settings-applied.json and stamps on new trades.
export function applyOwnerSettingsToEnv(doc, env = process.env, { at = new Date() } = {}) {
  const d = readOwnerSettingsDoc(doc);
  const today = etDate(at);
  const applied = {}, pinned = [], skipped = [];
  for (const def of OWNER_SETTINGS) {
    if (def.scope !== "build") continue;
    const envNow = env[def.key];
    const has = envNow != null && String(envNow).trim() !== "";
    if (has) pinned.push(def.key);
    if (!Object.prototype.hasOwnProperty.call(d.values, def.key)) continue;
    const value = d.values[def.key];
    if (has) { skipped.push({ key: def.key, reason: "repo variable" }); continue; }
    if (isLocked(def, value, today)) { skipped.push({ key: def.key, reason: `locked until ${def.lockedUntil}` }); continue; }
    env[def.key] = envValue(def, value);
    applied[def.key] = value;
  }
  // Once a Top Picks setting has ever been changed here, trades opened back on
  // the defaults are stamped "default", so the Track Record starts a new
  // segment when the Owner reverts instead of folding those trades in with
  // the ones from before the Settings page existed.
  const everPicks = d.history.some((h) => h.changes.some((c) => ownerSettingDef(c.key)?.picks));
  const tag = picksTag(applied) || (everPicks ? "default" : "");
  return { appliedAt: new Date(at).toISOString(), settingsUpdatedAt: d.updatedAt, seq: d.seq, applied, pinned, skipped, picksTag: tag };
}

// Short stable tag of the applied Top Picks settings, e.g.
// "PICKS_COUNT=4,PICKS_EVENT_AWARE=off". Empty when every one is the default.
export function picksTag(applied) {
  return Object.keys(applied || {}).filter((k) => ownerSettingDef(k)?.picks).sort().map((k) => {
    const v = applied[k];
    return `${k}=${v === true ? "on" : v === false ? "off" : v}`;
  }).join(",");
}

// Plain words for a tag, for the Track Record divider.
export function describePicksTag(tag) {
  if (!tag) return "";
  if (tag === "default") return "back on the defaults";
  return String(tag).split(",").map((part) => {
    const [k, v] = part.split("=");
    const def = ownerSettingDef(k);
    return def ? `${def.label} ${v}` : part;
  }).join("; ");
}

// --- request side ---------------------------------------------------------------
// Site switches the Owner turned off, as env overrides for this request.
export function runtimeEnvOverrides(doc) {
  const d = readOwnerSettingsDoc(doc);
  const out = {};
  for (const def of OWNER_SETTINGS) {
    if (def.scope !== "site") continue;
    if (Object.prototype.hasOwnProperty.call(d.values, def.key) && d.values[def.key] === false) out[def.key] = SITE_OFF[def.key];
  }
  return out;
}
