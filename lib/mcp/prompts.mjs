// lib/mcp/prompts.mjs — MCP prompts: ready-made asks a client can offer as
// slash commands or a menu (prompts/list, prompts/get, 2026-12-22).
//
// Why: a new Owner session had to know which of ~76 tools to call, in what
// order, for the same few everyday questions ("what changed this morning?",
// "should I hold this?", "what's tonight's slate?"). A prompt is only text: it
// names the tools to call and what to report. It runs nothing, reads nothing
// and spends nothing; the client's model then calls the tools as usual, under
// the same per-principal tool list and call budgets.
//
// A prompt is listed only when every tool it names is in the caller's tool
// list (toolsFor), so a signed-out caller never sees an Owner prompt, and a
// switched-off section (SPORTS_ENABLED=0, MCP_POSITION_EVAL=0, ...) takes its
// prompts with it. Arguments arrive as strings and are checked here before
// they are written into the text.

const FOOTER =
  "Check `as_of` and `warnings` in every result and say how old the data is. " +
  "This is research, not investment advice, and nothing can be placed from here.";

const SPORTS_FOOTER = "Check the data timestamps and warnings. This is sports research. No bets can be placed here.";
const SPORTS = ["nba", "nfl", "mlb", "soccer"];
const SYMBOL_RE = /^[A-Z][A-Z0-9.]{0,5}$/;

// Argument kinds: each turns the raw string into a clean value or throws.
const KINDS = {
  symbol: (v) => {
    const s = String(v).trim().toUpperCase().replace(/^\$/, "");
    if (!SYMBOL_RE.test(s)) throw new PromptError("symbol must be a ticker such as AAPL");
    return s;
  },
  symbols: (v) => {
    const list = [...new Set(String(v).split(/[\s,]+/).filter(Boolean).map((s) => KINDS.symbol(s)))];
    if (list.length < 2 || list.length > 6) throw new PromptError("symbols must list 2 to 6 different tickers, such as AAPL, MSFT");
    return list.join(", ");
  },
  sport: (v) => {
    const s = String(v).trim().toLowerCase();
    if (!SPORTS.includes(s)) throw new PromptError("sport must be one of " + SPORTS.join(", "));
    return s;
  },
  kind: (v) => {
    const s = String(v).trim().toLowerCase();
    const k = s === "stock" || s === "share" ? "shares" : s;
    if (!["call", "put", "shares"].includes(k)) throw new PromptError("kind must be call, put or shares");
    return k;
  },
  number: (v) => {
    const s = String(v).trim().replace(/[$,]/g, "");
    if (!/^\d+(\.\d+)?$/.test(s) || !(Number(s) > 0) || Number(s) > 1e7) throw new PromptError("expected a positive number");
    return s;
  },
  date: (v) => {
    const s = String(v).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s + "T00:00:00Z"))) throw new PromptError("dates are YYYY-MM-DD");
    return s;
  },
  view: (v) => {
    const s = String(v).trim().toLowerCase();
    if (!["up", "down", "flat"].includes(s)) throw new PromptError("view must be up, down or flat");
    return s;
  },
  // Free text a person typed (the picks of an entry). Kept short and on one
  // line, and quoted in the text, so it reads as the person's ask.
  text: (v) => {
    const s = String(v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (!s) throw new PromptError("this argument is empty");
    if (s.length > 400) throw new PromptError("keep this under 400 characters");
    return s;
  },
};
const CHOICES = { sport: SPORTS, kind: ["call", "put", "shares"], view: ["up", "down", "flat"] };

export class PromptError extends Error {}

export const PROMPTS = Object.freeze([
  {
    name: "check_stock",
    title: "Check a stock",
    description: "Price trend, the options' price against the stock's own history, the next report and the events ahead for one stock.",
    tools: ["get_price_history", "get_earnings_setup", "get_event_risk", "get_option_chain"],
    arguments: [{ name: "symbol", description: "Ticker, such as AAPL", required: true, kind: "symbol" }],
    text: (a) =>
      `Give me a short read on ${a.symbol}. ` +
      `1) get_price_history (ticker ${a.symbol}, interval daily, bars 260): the trend over the last 3 and 12 months and where the price sits against its 50- and 200-day averages. ` +
      `2) get_earnings_setup (symbol ${a.symbol}): the next report, the move the options price in and how that compares with its past moves. ` +
      `3) get_event_risk (symbols ${a.symbol}, days 14): anything scheduled in the next two weeks. ` +
      `4) If I ask about options, get_option_chain (ticker ${a.symbol}) for the nearest monthly expiration. ` +
      `End with three lines: what stands out, what would change the picture, and what you could not check. ` + FOOTER,
  },
  {
    name: "price_options_idea",
    title: "Price an options idea",
    description: "Turns a view on a stock (up, down or flat, by a date) into two or three defined-risk option trades priced on the saved chain.",
    tools: ["get_option_chain", "price_strategy", "get_event_risk", "get_earnings_setup"],
    arguments: [
      { name: "symbol", description: "Ticker, such as NVDA", required: true, kind: "symbol" },
      { name: "view", description: "up, down or flat", required: true, kind: "view" },
      { name: "by_date", description: "When the view should play out, YYYY-MM-DD (optional)", required: false, kind: "date" },
    ],
    text: (a) =>
      `I think ${a.symbol} goes ${a.view}${a.by_date ? " by " + a.by_date : ""}. ` +
      `1) get_earnings_setup and get_event_risk for ${a.symbol}: say if a report or a big release falls before that date. ` +
      `2) get_option_chain (ticker ${a.symbol}) for the expiration just after ${a.by_date ? "that date" : "about 45 days out"}. ` +
      `3) Use price_strategy to price two or three defined-risk structures that fit the view (for example a single call or put, a debit spread, or for a flat view an iron condor), at the mid and at the natural price. ` +
      `For each: cost, most it can lose, most it can make, break-even and the price it needs by expiration. No naked short options. ` + FOOTER,
  },
  {
    name: "compare_side_by_side",
    title: "Compare stocks side by side",
    description: "Lays two to six stocks side by side on trend, valuation, options price and events ahead.",
    tools: ["compare_stocks", "get_event_risk"],
    arguments: [{ name: "symbols", description: "2 to 6 tickers, such as AAPL, MSFT, GOOGL", required: true, kind: "symbols" }],
    text: (a) =>
      `Compare ${a.symbols}. Call compare_stocks with those symbols, then get_event_risk for the same names over 14 days. ` +
      `Give one table (one row per stock) and then two sentences on what separates them most. ` + FOOTER,
  },
  {
    name: "morning_desk",
    title: "Morning desk",
    description: "Owner: what changed since yesterday, the house view, today's Top Picks, the event desk and any data problems, in one read.",
    tools: ["whats_changed_for_me", "get_house_view", "get_top_picks", "get_event_desk", "get_data_health"],
    arguments: [],
    text: () =>
      `Give me my morning desk. ` +
      `1) whats_changed_for_me: grade moves, trades opened or closed, new flags. ` +
      `2) get_house_view: the market read and its top findings. ` +
      `3) get_top_picks: the current picks in compact rows (call it with symbol only if I ask about one). ` +
      `4) get_event_desk (days 3): releases and reports in the next three days and what the desk says about them. ` +
      `5) get_data_health (problems_only true): any feed that is stale or failing, so I know what to trust less. ` +
      `Lead with the three things I most need to know today, then one short section per step. ` + FOOTER,
  },
  {
    name: "why_no_picks",
    title: "Why no picks today",
    description: "Owner: the names that came closest to a Top Pick and the rule that stopped each one.",
    tools: ["get_near_misses", "get_top_picks", "get_house_view"],
    arguments: [],
    text: () =>
      `Explain today's Top Picks roster. Call get_top_picks, then get_near_misses, then get_house_view. ` +
      `If there are fewer picks than usual, say which rule held back each near miss (in plain words) and whether the market read explains it. ` +
      `Do not suggest loosening a rule; just say what would have to change for each name to qualify. ` + FOOTER,
  },
  {
    name: "check_position",
    title: "Check a position I hold",
    description: "Owner: hold, trim or exit for one call, put or stock you hold, with the events ahead and how it sits in the paper book.",
    tools: ["evaluate_position", "get_event_risk", "get_book_exposure"],
    arguments: [
      { name: "symbol", description: "Ticker, such as TSLA", required: true, kind: "symbol" },
      { name: "kind", description: "call, put or shares", required: true, kind: "kind" },
      { name: "quantity", description: "Contracts or shares held", required: true, kind: "number" },
      { name: "cost", description: "Cost per share (per-share option price, such as 4.20)", required: true, kind: "number" },
      { name: "strike", description: "Option strike (calls and puts)", required: false, kind: "number" },
      { name: "expiry", description: "Option expiration, YYYY-MM-DD (calls and puts)", required: false, kind: "date" },
    ],
    check: (a) => {
      if (a.kind !== "shares" && (!a.strike || !a.expiry)) throw new PromptError("a call or put needs strike and expiry");
    },
    text: (a) =>
      `I hold ${a.quantity} ${a.kind === "shares" ? "shares of " + a.symbol : a.symbol + " " + a.strike + " " + a.kind + (Number(a.quantity) === 1 ? "" : "s") + " expiring " + a.expiry} at ${a.cost} a share. ` +
      `1) evaluate_position with symbol ${a.symbol}, kind ${a.kind}, quantity ${a.quantity}, cost ${a.cost}` + (a.kind === "shares" ? "" : `, strike ${a.strike}, expiry ${a.expiry}`) + `. ` +
      `2) get_event_risk (symbols ${a.symbol}, days ${a.kind === "shares" ? "30" : "30, or fewer if the option expires sooner"}): anything scheduled before then. ` +
      `3) get_book_exposure with symbol ${a.symbol}: whether the paper book already holds this stock, and on which side. ` +
      `Lead with the verdict (hold, trim or exit) and its two main reasons, then the P/L, the price it needs, the exit plan and what would flip the verdict. ` + FOOTER,
  },
  {
    name: "book_risk",
    title: "Paper book risk",
    description: "Owner: the Webull paper book as one position, and what a market drop or a past sell-off would do to it.",
    tools: ["get_book_exposure", "stress_book"],
    arguments: [],
    text: () =>
      `Show me the risk in the paper book. Call get_book_exposure, then stress_book with spy_move_pct -5, again with -10, and once with replays true for the past sell-offs. ` +
      `Lead with the net direction and the biggest single risk (one stock, one engine or one side), then the dollar loss in each case and any opposite bets that cancel each other. ` + FOOTER,
  },
  {
    name: "stock_deep_dive",
    title: "Stock deep dive",
    description: "Owner: the site's full read on one stock: grade and its parts, valuation, report setup and events ahead.",
    tools: ["get_stock", "value_stock", "get_earnings_setup", "get_event_risk"],
    arguments: [{ name: "symbol", description: "Ticker, such as MSFT", required: true, kind: "symbol" }],
    text: (a) =>
      `Do a deep dive on ${a.symbol}. ` +
      `1) get_stock (ticker ${a.symbol}): the grade, each pillar and the signals behind it, the news read and the chart read. ` +
      `2) value_stock (symbol ${a.symbol}): the blended value against the price, the growth the price implies and the main risks in the umbrella. ` +
      `3) get_earnings_setup and get_event_risk (14 days) for ${a.symbol}. ` +
      `End with the bull case, the bear case and the one number that would settle it. ` + FOOTER,
  },
  {
    name: "sports_slate",
    title: "Tonight's slate",
    description: "Owner: one sport's games for today with the best bets, news that moved the lines and the weather for outdoor games.",
    tools: ["sports_game_day", "sports_best_bets", "sports_get_slate_news", "sports_weather"],
    arguments: [{ name: "sport", description: "nba, nfl, mlb or soccer", required: true, kind: "sport" }],
    text: (a) =>
      `Walk me through today's ${a.sport.toUpperCase()} slate. ` +
      `1) sports_game_day (sport ${a.sport}, text_only true): each game's lines, the model's lean and who is out. ` +
      `2) sports_best_bets (sport ${a.sport}): the top lines and why each ranks where it does. ` +
      `3) sports_get_slate_news (sport ${a.sport}): injury and lineup news, and any line a book had not moved yet. ` +
      (a.sport === "nba" ? "" : `4) sports_weather (sport ${a.sport}): only for outdoor games with rain, snow, wind or cold. `) +
      `Lead with games starting soonest. Say plainly when the model shows no edge. ` + SPORTS_FOOTER,
  },
  {
    name: "sports_check_entry",
    title: "Check a pick'em entry",
    description: "Owner: prices an entry you describe (players, stats, lines, over or under) against the books and the model, and compares payouts across apps.",
    tools: ["sports_find_players", "sports_evaluate_entry", "sports_compare_payouts"],
    arguments: [
      { name: "sport", description: "nba, nfl, mlb or soccer", required: true, kind: "sport" },
      { name: "picks", description: "The picks, such as: Jokic points over 26.5, Murray assists over 6.5", required: true, kind: "text" },
      { name: "payout", description: "The app's payout for the entry if you have it, such as 3x (optional)", required: false, kind: "text" },
    ],
    text: (a) =>
      `Check this ${a.sport.toUpperCase()} pick'em entry. My picks, in my words: "${a.picks}". ` +
      `1) sports_find_players (sport ${a.sport}) for each player named, to get the ids. ` +
      `2) sports_evaluate_entry with those legs` + (a.payout ? ` and the payout I was offered ("${a.payout}")` : "; do not invent a payout") + `. ` +
      `3) sports_compare_payouts with the same picks, to see which app pays most for them. ` +
      `Lead with whether the entry clears its break-even (the books' chance and the model's), then each pick's chance and its weakest link. ` +
      `Use the Pick Builder link to save the entry. Checking an entry with a payout records that payout in the private log. ` + SPORTS_FOOTER,
  },
]);

const TOOL_NAMES_OF = (tools) => new Set(tools.map((t) => t.name));

// The prompts a caller may see: every tool a prompt names must be in their
// tool list (pass the result of toolsFor(principal, env)).
export function promptsFor(tools) {
  const names = TOOL_NAMES_OF(tools);
  return PROMPTS.filter((p) => p.tools.every((t) => names.has(t)));
}

export function promptDefinition(p) {
  return {
    name: p.name,
    title: p.title,
    description: p.description,
    arguments: p.arguments.map((a) => ({ name: a.name, description: a.description, required: !!a.required })),
  };
}

// prompts/get for one prompt the caller may see. Unknown arguments are
// refused, required ones must be present, and each value is checked.
export function getPrompt(prompt, rawArgs) {
  const raw = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  const known = new Set(prompt.arguments.map((a) => a.name));
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new PromptError(`Unknown argument: ${String(k).slice(0, 40)}`);
  const args = {};
  for (const a of prompt.arguments) {
    const v = raw[a.name];
    if (v == null || String(v).trim() === "") {
      if (a.required) throw new PromptError(`Missing argument: ${a.name}`);
      continue;
    }
    if (typeof v !== "string" && typeof v !== "number") throw new PromptError(`${a.name} must be text`);
    try { args[a.name] = KINDS[a.kind](v); } catch (e) { throw new PromptError(`${a.name}: ${e.message}`); }
  }
  if (prompt.check) prompt.check(args);
  return {
    description: prompt.description,
    messages: [{ role: "user", content: { type: "text", text: prompt.text(args) } }],
  };
}

// completion/complete for a prompt argument with a fixed list of values.
export function completePromptArgument(prompt, argName, value) {
  const arg = prompt?.arguments.find((a) => a.name === argName);
  const choices = arg ? CHOICES[arg.kind] || [] : [];
  const v = String(value || "").toLowerCase();
  const values = choices.filter((c) => c.startsWith(v));
  return { values, total: values.length, hasMore: false };
}
