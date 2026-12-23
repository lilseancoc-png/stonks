// THROWAWAY: measures what Sonnet 5.6 costs beside 5.5 on the write-ups.
// Never merged. Prints labels, token counts, dollars and seconds only.
import { createInsightClient, CLAUDE_ANALYSIS_MODEL, CLAUDE_WRITEUP_MODEL } from "./insight-provider.mjs";
import {
  TICKERS, buildNarrativeUserMessage, generateMarketNarratives, fetchTickerHeadlines, fetchMacroHeadlines,
  generateBrief, briefUserMessage, parseFoolTranscriptLinks, parseFoolTranscriptArticle, transcriptUserMessage,
  transcriptSummaryGenerateConfig, parseTranscriptSummaryResponse,
} from "./build.mjs";
import { prepareTranscriptInput } from "../lib/transcript-input.mjs";
import { bestBetItem, pickItem, gameItem, checkNote, promptFor, secondAsk, SYSTEM_PROMPT, AI_NOTES, AI_NOTES_MODEL } from "../lib/sports/ai-notes.mjs";

const DRY = process.env.DRY === "1";
const t0 = Date.now();
const STOP_AT = t0 + 9.5 * 60_000;
const OLD = CLAUDE_ANALYSIS_MODEL, NEW = CLAUDE_WRITEUP_MODEL;
const real = DRY ? null : createInsightClient(360_000);
const rows = [];
const print = console.log.bind(console);

// Runs the site's own request with the model and thinking swapped, and keeps
// the usage the adapter returns.
function client(kind, arm) {
  return { generateContent: async (r) => {
    const req = { ...r, model: arm.model, config: { ...r.config, thinkingConfig: { thinkingBudget: arm.think } } };
    const at = Date.now();
    if (DRY) { print("DRY", kind, arm.name, "contents", String(r.contents).length, "system", String(r.config.systemInstruction).length, "max", r.config.maxOutputTokens); throw Object.assign(new Error("dry"), { status: 400 }); }
    try {
      const out = await real.generateContent(req);
      const u = out.usageMetadata || {};
      const row = { kind, arm: arm.name, in: u.promptTokenCount, out: u.candidatesTokenCount, thought: u.thoughtsTokenCount || 0, usd: u.estimatedUsd || 0, extra: u.extraUsd || 0, s: Math.round((Date.now() - at) / 1000), finish: out.candidates?.[0]?.finishReason, fallback: out.fallbackModel ? 1 : 0, chars: String(out.text || "").length };
      rows.push(row);
      print(JSON.stringify(row));
      return out;
    } catch (e) {
      print(JSON.stringify({ kind, arm: arm.name, error: e.status || e.name, s: Math.round((Date.now() - at) / 1000) }));
      throw e;
    }
  } };
}
const A55 = { name: "5.5", model: OLD, think: 4096 };
const A56M = { name: "5.6-medium", model: NEW, think: 4096 };
const A56L = { name: "5.6-low", model: NEW, think: 0 };

// ---- inputs --------------------------------------------------------------
const nowIso = new Date().toISOString();
async function storyInput() {
  const chains = {};
  const queue = TICKERS.slice();
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const sym = queue.shift();
      let h = [];
      try { h = DRY ? [] : await fetchTickerHeadlines(sym); } catch { /* counted below */ }
      const heads = h.filter((x) => x?.title).slice(0, 8).map((x) => ({ title: x.title, publisher: x.publisher, publishedAt: x.publishedAt }));
      const paragraph = heads.slice(1, 5).map((x) => x.title.replace(/\s+/g, " ")).join(". ") || "No material company news in the last week; the stock moved with its sector.";
      chains[sym] = { news: { sentiment: ["bullish", "neutral", "bearish"][sym.charCodeAt(0) % 3], paragraph, headlines: heads.length ? heads : [{ title: `${sym} trades with its sector`, publisher: "Reuters", publishedAt: nowIso }], builtAt: nowIso } };
    }
  }));
  const macro = DRY ? [] : await fetchMacroHeadlines().catch(() => []);
  const list = Array.isArray(macro) ? macro : macro?.headlines || [];
  const message = buildNarrativeUserMessage(chains, [], list, {});
  print("stories input: names with news", Object.values(chains).filter((c) => c.news.headlines.length > 1).length, "macro", list.length, "characters", message.length);
  return { chains, list, message };
}

const pct = (i, a = 3) => Math.round((((i * 37) % 61) / 10 - a) * 100) / 100;
function briefSignals() {
  const S = TICKERS;
  const mv = (n, sign) => S.slice(n, n + 6).map((sym, i) => ({ sym, chPct: sign * (2.1 + i * 0.7) }));
  return {
    fearGreed: { score: 44, rating: "neutral", prevClose: 41, delta: 3 },
    macro: [["10Y Treasury", "4.31%", "+4 bp"], ["2Y Treasury", "3.92%", "+6 bp"], ["Dollar index", "101.4", "+0.3%"], ["VIX", "18.7", "-4.1%"], ["WTI crude", "$71.20", "-1.6%"], ["Gold", "$3,912", "+0.4%"], ["Copper", "$5.11", "+0.8%"], ["Bitcoin", "$91,400", "-2.2%"]].map(([label, value, change]) => ({ label, value, change })),
    bonds: [["Japan 10Y", "Japan", 1.92, 7, true], ["Germany 10Y", "Germany", 2.71, 3, false], ["UK 10Y", "UK", 4.44, 5, false], ["France 10Y", "France", 3.38, 4, false], ["Australia 10Y", "Australia", 4.52, 6, true]].map(([name, region, value, chgBp, significant]) => ({ name, region, value, chgBp, significant })),
    releases: [["Core PCE (m/m)", "0.2%", "0.3%", "0.2%", "cooler than expected"], ["Durable goods orders", "-0.8%", "0.4%", "1.1%", "weaker than expected"], ["New home sales", "712K", "705K", "698K", "slightly better"], ["Initial jobless claims", "224K", "221K", "219K", "in line"]].map(([title, actual, consensus, previous, read]) => ({ title, date: "2026-12-22", actual, consensus, previous, read })),
    headlines: [
      ["Reuters", "Treasury yields climb as traders trim bets on a January rate cut"], ["CNBC", "Chip stocks lead Nasdaq higher after memory maker lifts its outlook"], ["AP", "Lawmakers reach a deal to extend government funding through March"], ["Reuters", "Oil slips as OPEC+ delegates signal more supply in the first quarter"], ["Bloomberg", "Japan bond yields hit an 18-year high after central bank minutes"], ["WSJ", "Retailers report a slower final weekend before the holidays"], ["Reuters", "European regulators open a review of a large cloud software merger"], ["MarketWatch", "Small caps lag for a fourth session as credit spreads widen a little"], ["CNBC", "Drugmaker falls after a late-stage trial misses its main goal"], ["Reuters", "China pledges more support for consumers in its yearly policy meeting"], ["AP", "Winter storm disrupts travel and power across the Midwest"], ["Bloomberg", "Hedge funds cut tech exposure for a third week, prime broker data show"],
    ].map(([source, title], i) => ({ source, title, at: new Date(Date.now() - (i + 1) * 40 * 60000).toISOString() })),
    indexes: [["S&P 500", 0.42], ["Nasdaq 100", 0.91], ["Dow", -0.18], ["Russell 2000", -0.64]].map(([label, chPct]) => ({ label, chPct })),
    breadth: { up: 39, down: 38, flat: 6 },
    movers: { gainers: mv(0, 1), losers: mv(20, -1) },
    sectors: { leaders: [["Semiconductors", 1.9], ["Software", 0.8], ["Utilities", 0.5]].map(([name, chPct]) => ({ name, chPct })), laggards: [["Healthcare", -1.1], ["Consumer", -0.9], ["Banks", -0.6]].map(([name, chPct]) => ({ name, chPct })) },
    extremes: { highs: S.slice(3, 8).map((sym) => ({ sym })), lows: S.slice(40, 43).map((sym) => ({ sym })) },
    volume: S.slice(10, 16).map((sym, i) => ({ sym, rvol: (1.8 + i * 0.4).toFixed(1), chPct: pct(i + 3) })),
    watchlist: S.slice(5, 17).map((sym, i) => ({ sym, ch: pct(i + 7), reasons: [["earnings in 6 days, options price a 7.4% move", "unusual call volume, 4 contracts flagged"], ["raised full-year guidance on Monday", "heavy tape, 2.3x its 20-day average"], ["new debt sale of $2.5 billion filed", "analyst cut its target"], ["trial result due before year end", "implied volatility at a 12-month high"]][i % 4], take: ["The company raised its outlook for the year and said demand from large cloud customers stayed ahead of supply, while margins slipped on higher memory costs.", "Two brokers cut their targets after a slower holiday quarter; the company kept its guidance and said inventory is in line with plan.", "A supply deal with a large customer was extended for three years, though the price terms were not disclosed.", "Regulators asked for more documents on the pending purchase, which could push the close into the second quarter."][i % 4] })),
    flow: S.slice(0, 9).map((sym, i) => ({ sym, side: i % 3 ? "call" : "put", note: `${(4 + i) * 1000} contracts traded against open interest of ${(1 + i) * 700}; most printed near the ask, about $${(1.2 + i * 0.6).toFixed(1)}M of premium, ${9 + i * 3} days to expiry` })),
    ivTrend: S.slice(24, 29).map((sym, i) => ({ sym, tier: ["surging", "trending", "rich"][i % 3], richnessNote: "91st percentile of its own history and above realized volatility", ivPct: 48.2 + i * 6, meanPct: 36.1 + i * 3, z: 1.9 + i * 0.2, chg5dPct: 12.4 + i, risingStreak: i + 1, earnings: i % 2 ? null : { date: "2027-01-28", inDays: 37, impliedMovePct: 7.9 } })),
    gex: [["SPY", "positive", 3.1e9, "above", 672], ["QQQ", "negative", -0.8e9, "below", 604], ["NVDA", "positive", 0.9e9, "above", 181]].map(([sym, regime, net, flipSide, flip]) => ({ sym, regime, net, flipSide, flip })),
    events: [["Consumer confidence (December)", "10:00 ET, 98.5 expected"], ["7-year Treasury auction", "13:00 ET, $44 billion"], ["US markets close at 13:00 ET on Thursday", "Christmas Eve"], ["Jobs report (December)", "January 8, 08:30 ET"]].map(([label, detail]) => ({ label, detail })),
    toolScan: {
      total: 26, coreChecked: ["Tape", "News", "Calendar", "Flow"], checked: ["Rates", "Commodities", "Crowd", "Market map", "Trading volume", "Options walls", "Capital markets", "AI CapEx", "RAM prices", "GPU cloud prices", "Prediction markets", "Booms & busts", "Overnight markets", "13F", "Earnings week", "Buyouts", "Pattern lab", "Streaks"],
      facts: [
        ["Rates", "The 10-year yield is 41 basis points above its level of three months ago and sits in the 78th percentile of the last ten years; the 10-year minus 2-year spread is 0.39 points."],
        ["Commodities", "Copper is up 9.4% over 30 days and cocoa is down 18.2%; natural gas rose 6.1% this week on colder forecasts for the Midwest."],
        ["Crowd", "Speculators hold a net long in Nasdaq futures at the 84th percentile of three years; the equity put/call ratio is 0.58, in its lowest quarter."],
        ["Market map", "Average pair correlation across covered stocks fell to 0.27 from 0.41 a month ago; 52% of names are above their 50-day average."],
        ["Trading volume", "Zero-day options were 57% of index option volume, against a 20-day average of 52%."],
        ["Capital markets", "Investment-grade issuers sold $118 billion of bonds last month; two covered companies filed new debt sales this week."],
        ["AI CapEx", "The seven largest builders spent $512 billion over the last twelve months, up 58%; four of seven say next year will be higher and none says lower."],
        ["RAM prices", "DDR5 spot is up 6.8% in a week and 31% over three months."],
        ["GPU cloud prices", "Average on-demand price for the newest accelerator is $3.94 an hour, down 3% in a month."],
        ["Prediction markets", "The chance of a January cut fell to 31% from 44% a week ago; the chance of a recession in 2027 is 24%."],
        ["Booms & busts", "Three of seven signs in the AI buildout panel are lit; the closest past case is telecom and fiber."],
        ["Earnings week", "Six covered companies report in the next ten days; options price an average move of 6.1% against 5.4% over their last eight reports."],
        ["Buyouts", "One covered target trades 7.2% under its deal price, wider than 4.9% a week ago."],
        ["Pattern lab", "The current uptrend in the S&P 500 is 74 sessions old; trends of that age lasted 20 more sessions 63% of the time."],
      ].map(([source, text], i) => ({ source, text, symbols: i % 3 ? [] : TICKERS.slice(i, i + 3) })),
    },
    playbook: [
      { name: "Santa Claus rally window", cue: "the last 5 trading days of December start on Thursday", recognition: "Last 5 trading days of December plus the first 2 of January.", reaction: "Positive seasonal bias (S&P 500 since 1950: avg ~+1.2%, positive ~76% of years); a FAILED Santa rally has itself been a caution sign some years." },
      { name: "Macro data reaction", cue: "core PCE printed 0.2% against 0.3% expected", recognition: "A scheduled release (CPI, jobs, FOMC, GDP) just printed; the surprise vs consensus is what moves markets, not the level.", reaction: "Volatility spike around the print; in rate-sensitive regimes good news can be bad news. Post-event drift varies by release and regime." },
    ],
  };
}

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
async function transcripts(n) {
  if (DRY) return [];
  const get = async (u) => { const r = await fetch(u, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(20000) }); return r.ok ? r.text() : ""; };
  const out = [];
  try {
    const links = parseFoolTranscriptLinks(await get("https://www.fool.com/earnings-call-transcripts/"));
    for (const l of links) {
      if (out.length >= n) break;
      const a = parseFoolTranscriptArticle(await get(l.url), l.url);
      if (a?.text?.length > 25000) out.push({ sym: l.sym, meta: { ...a, quarter: a.quarter || l.quarter } });
    }
  } catch { /* none */ }
  print("call transcripts fetched", out.length, out.map((x) => x.meta.text.length).join(" "));
  return out;
}

// ---- runs ----------------------------------------------------------------
const listCount = (v) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : v == null ? 0 : 1);
async function guard(label, fn) {
  if (Date.now() > STOP_AT) { print("skipped (time)", label); return; }
  try { await fn(); } catch (e) { print("failed", label, e.name, String(e.message).slice(0, 80)); }
}

const LENGTH = "\n\nLENGTH: thinking first helps you pick and check the stories; it must not make the answer longer. Keep every thesis, case, rationale and watchFor item as short as the instructions above ask: one sentence, under 200 characters (watchFor items under 140).";
const story = (arm, input) => guard("stories " + arm.name, async () => {
  const c = client("stories", arm);
  const wrapped = { generateContent: (r) => c.generateContent({ ...r, config: { ...r.config, systemInstruction: r.config.systemInstruction + (arm.note || "") } }) };
  const r = await generateMarketNarratives(wrapped, input.chains, [], input.list, input.message, { maxAttempts: 1 });
  const n = r?.narratives || [];
  const all = [...n, ...Object.values(r?.sectorOverviews || {})];
  const cases = all.flatMap((x) => [x.bullCase, x.baseCase, x.bearCase, x.lifecycleOutlook?.rationale, x.lifecycleOutlook?.trigger]).filter(Boolean);
  const watch = all.flatMap((x) => x.watchFor || []);
  const src = input.message.replace(/,/g, "");
  const numbers = n.flatMap((x) => (String(x.thesis).replace(/,/g, "").match(/\d+(?:\.\d+)?/g) || []));
  const len = (a) => Math.round(a.reduce((s, x) => s + String(x).length, 0) / Math.max(1, a.length));
  print("stories", arm.name, JSON.stringify({ stories: n.length, sectors: Object.keys(r?.sectorOverviews || {}).length, noSource: n.filter((x) => !x.sources?.length).length, sources: n.reduce((s, x) => s + (x.sources?.length || 0), 0), tickers: new Set(n.flatMap((x) => [...(x.longs || []), ...(x.shorts || [])])).size, thesisChars: len(n.map((x) => x.thesis)), caseChars: len(cases), casesCut: cases.filter((c) => c.length >= 240).length, cases: cases.length, watchCut: watch.filter((w) => w.endsWith("\u2026")).length, watch: watch.length, thesisNumbers: numbers.length, notInInput: numbers.filter((x) => !src.includes(x)).length, bearish: n.filter((x) => x.sentiment === "bearish").length }));
});
const brief = (arm, signals) => guard("brief " + arm.name, async () => {
  const b = await generateBrief(client("brief", arm), "intraday", nowIso.slice(0, 10), signals);
  print("brief", arm.name, "usable:", JSON.stringify({ summary: b.summary.length, highlights: b.highlights.length, analog: b.analog ? 1 : 0 }));
});
const call = (arm, t) => guard("call " + arm.name, async () => {
  const src = prepareTranscriptInput(t.meta.text, 150000);
  const cfg = transcriptSummaryGenerateConfig("claude");
  const out = await client("call", arm).generateContent({ model: arm.model, config: cfg, contents: transcriptUserMessage(t.sym, t.meta, src) });
  let ok = "no", counts = {};
  try { const p = parseTranscriptSummaryResponse(out); const j = p.summary || p.parsed || p; ok = "yes"; counts = { financials: listCount(j.financials), guidance: listCount(j.guidance), qa: listCount(j.qa), risks: listCount(j.risks), quotes: listCount(j.quotes) }; } catch (e) { ok = "no: " + String(e.message).slice(0, 60); }
  print("call", arm.name, "usable:", ok, JSON.stringify(counts));
});

// ---- Sports paragraphs ----------------------------------------------------
const NAMES = {
  nfl: { kc: "Kansas City Chiefs", buf: "Buffalo Bills", phi: "Philadelphia Eagles", dal: "Dallas Cowboys", sf: "San Francisco 49ers", det: "Detroit Lions", gb: "Green Bay Packers", bal: "Baltimore Ravens" },
  nba: { bos: "Boston Celtics", ny: "New York Knicks", phi: "Philadelphia 76ers", mil: "Milwaukee Bucks", den: "Denver Nuggets", okc: "Oklahoma City Thunder", lal: "Los Angeles Lakers", dal: "Dallas Mavericks" },
  soccer: { ars: "Arsenal", liv: "Liverpool", mci: "Manchester City", che: "Chelsea", rma: "Real Madrid", bar: "Barcelona", bay: "Bayern Munich", int: "Internazionale" },
};
const PLAYERS = {
  nfl: ["Patrick Mahomes", "Josh Allen", "Jalen Hurts", "CeeDee Lamb", "George Kittle", "Amon-Ra St. Brown", "Josh Jacobs", "Derrick Henry"],
  nba: ["Jaylen Brown", "Jalen Brunson", "Tyrese Maxey", "Giannis Antetokounmpo", "Nikola Jokic", "Shai Gilgeous-Alexander", "Austin Reaves", "Kyrie Irving"],
  soccer: ["Bukayo Saka", "Mohamed Salah", "Erling Haaland", "Cole Palmer", "Kylian Mbappe", "Lamine Yamal", "Harry Kane", "Lautaro Martinez"],
};
const STATS = { nfl: ["receiving yards", "rush + rec yards", "passing yards", "receptions"], nba: ["points", "rebounds", "assists", "PRA"], soccer: ["shots", "shots on target", "shots", "passes attempted"] };
const LINES = { nfl: [54.5, 71.5, 246.5, 4.5], nba: [24.5, 7.5, 5.5, 36.5], soccer: [2.5, 1.5, 1.5, 38.5] };
function sportsItems() {
  const out = [];
  for (const sport of ["nfl", "nba", "soccer"]) {
    const codes = Object.keys(NAMES[sport]);
    for (let i = 0; i < 7; i++) {
      const away = codes[i % 8], home = codes[(i + 1) % 8], U = (s) => s.toUpperCase();
      const who = PLAYERS[sport][i % 8], stat = STATS[sport][i % 4], line = LINES[sport][i % 4], side = i % 2 ? "Under" : "Over";
      const base = 0.545 + i * 0.011;
      const p = (x) => (Math.round(x * 1000) / 10).toFixed(1) + "%";
      const matchup = `${U(away)} @ ${U(home)}`;
      out.push({ sport, it: bestBetItem(sport, { list: i % 3 === 2 ? "demon" : "player", game_id: "g" + i, matchup, label: `${who} ${side} ${line} ${stat}`, tier: base > 0.577 ? "clears" : "best_of_today", ...(i === 4 ? { injury: { status: "Questionable" } } : {}), why: [
        `${3 + i} sportsbooks price ${side.toLowerCase()} ${line}: the lowest of them gives ${p(base)} (median ${p(base + 0.012)}), no-vig; ${1 + (i % 3)} of them post another number, moved to ${line} on the same curve.`,
        i % 2 ? `The books moved from ${line + 1} to ${line - 1} since PrizePicks set ${line}; PrizePicks has not followed.` : `The books' price moved toward ${side.toLowerCase()} since PrizePicks set ${line} (${p(0.51)} → ${p(base)} Over).`,
        i % 3 ? `Our model agrees: ${p(base + 0.02)} (forecast ${(line * 1.06).toFixed(1)}).` : `Our model says ${p(0.471)} (forecast ${(line * 0.97).toFixed(1)}), not counted: it trails a coin flip at real lines for this stat.`,
        `Last-10 average: ${(line * 1.12).toFixed(1)}.`] }) });
      out.push({ sport, it: bestBetItem(sport, i % 2 ? { list: "moneyline", game_id: "m" + i, matchup, label: `${U(home)} to win`, tier: "better_than_fair", why: [`${U(home)} to win at -${118 + i} (DraftKings). The other books' fair chance is ${p(0.561)}, so $1 there returns +${(1.2 + i * 0.3).toFixed(1)}% at fair.`, "DraftKings has not changed this line for 2+ hours while other books moved: check it is still up.", `Team model: ${p(0.548)}; this kind of bet has not beaten the books' own chances on held-out games.`] }
        : { list: "spread", game_id: "s" + i, matchup, label: `${U(away)} +${2.5 + i}`, tier: "best_price", why: [`${U(away)} +${2.5 + i} at FanDuel at -${108 + i}. The books' consensus has ${U(home)} by ${(2.1 + i).toFixed(1)}, so this number comes out ${p(0.518)} (a push ${p(0.031)} of the time, left out).`, `Team model: ${p(0.506)}; this kind of bet has not beaten the books' own chances on held-out games.`] }) });
      out.push({ sport, it: gameItem(sport, { game_id: "c" + i, text: [
        `${matchup} | Wed Dec 23, 8:15 PM ET | ${["Arena One", "Lakeside Stadium", "Union Park"][i % 3]}`,
        `${U(home)} favored: books ${p(0.612)} to win (-${152 + i}), model ${p(0.597)}.`,
        `Spread ${U(home)} -${3.5 + i}: books ${p(0.502)} for ${U(home)} to cover, model ${p(0.489)}.`,
        `Total ${sport === "nba" ? 226.5 : sport === "nfl" ? 47.5 : 2.5}: books ${p(0.507)} over, model ${p(0.531)}.`,
        "No lean: the model and the books agree within 3 points on every market, so there is no edge on the game lines.",
        sport === "soccer" ? "No free soccer injury report: only the posted lineup (about an hour before kickoff) says who plays." : `${U(away)} out: ${PLAYERS[sport][(i + 2) % 8]}, ${PLAYERS[sport][(i + 5) % 8]} (injured reserve).`,
        `${U(away)} ${8 + i}-${7 - i}, 5-5 in the last 10, average margin +${(1.4 + i).toFixed(1)}. Offense ${3 + i}th, defense ${11 + i}th.`,
        `${U(home)} ${10 + i}-${5 - (i % 5)}, 7-3 in the last 10, average margin +${(4.2 + i / 2).toFixed(1)}. Offense ${2 + i}th, defense ${6 + i}th.`,
        `Rest: ${U(away)} 6 days since their last game, ${U(home)} 7.`,
        `Spread moved 1.5 toward ${U(home)} (${U(home)} -2 -> -3.5): money or news on that side.`,
        "Player overs (lowest line each player cleared in his recent games):",
        `- ${who} (${U(away)}) over ${line} ${stat}. Cleared ${line} in 9 of his last 10 (lowest ${(line * 0.8).toFixed(1)}, typical ${(line * 1.2).toFixed(1)}); 38 of his last 50. Model ${p(0.63)} to go over (forecast ${(line * 1.1).toFixed(1)}, validated). ${U(home)} allows ${(line * 1.05).toFixed(1)} ${stat} a game (4th-most of 30): a soft matchup.`,
      ].join("\n") }) });
      out.push({ sport, it: pickItem(sport, { prop_id: "p" + sport + i, player_name: who, side: i % 2 ? "under" : "over", threshold: line, stat, team: away, opponent: home, model: { probability: 0.56, mean: line * 1.05 }, market: { probability: 0.588, low: 0.579, book_count: 5 }, history: { hits: 14, games: 22 }, last10: { hits: 7, games: 10 }, evidence: [
        { label: "Opponent defense", text: `${U(home)} allows ${(line * 1.04).toFixed(1)} to this position per game vs ${(line * 0.98).toFixed(1)} league average; rank 24/30 (1 = fewest allowed).` },
        { label: "Matchup & location", text: `Vs ${U(home)}: average ${(line * 1.1).toFixed(1)}, 3/4 cleared; away: 9/15 cleared (average ${(line * 1.02).toFixed(1)}).` },
        { label: "Game lines", text: `Spread ${U(away)} +3.5, total ${sport === "nba" ? 226.5 : 47.5}: implied team total ${sport === "nba" ? 111.5 : 22} (in the forecast).` },
        { label: "Workload & rest", text: "34.2 minutes last 5 vs 33.8 last 10; 2 calendar day(s) since the previous team game." }] }) });
    }
  }
  return out;
}
async function sports() {
  const items = sportsItems().filter((x) => x.it);
  const tot = { old: { ok: 0, no: 0, why: {}, words: [] }, neu: { first: 0, second: 0, no: 0, why: {}, words: [] }, usdOld: 0, usdNew: 0, err: 0 };
  if (DRY) { print("DRY sports items", items.length); print(items[2].it.facts.join("\n")); return; }
  const ask = async (contents) => { const o = await real.generateContent({ model: AI_NOTES_MODEL, contents, config: { systemInstruction: SYSTEM_PROMPT, maxOutputTokens: AI_NOTES.maxOutputTokens } }); return [o.text, o.usageMetadata?.estimatedUsd || 0]; };
  const q = items.slice();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (q.length && Date.now() < STOP_AT) {
      const { sport, it } = q.shift();
      const names = (it.teams || []).map((c) => [c, NAMES[sport][c]]).filter(([, n]) => n);
      try {
        const [a, ua] = await ask(promptFor(it)); tot.usdOld += ua;
        const ca = checkNote(a, it.facts);
        if (ca.ok) tot.old.ok++; else { tot.old.no++; tot.old.why[sport + " " + it.kind + " " + ca.why] = (tot.old.why[sport + " " + it.kind + " " + ca.why] || 0) + 1; tot.old.words.push(ca.word); }
        const [b, ub] = await ask(promptFor(it, names)); tot.usdNew += ub;
        let cb = checkNote(b, it.facts, names);
        if (cb.ok) tot.neu.first++;
        else {
          tot.neu.words.push(cb.word);
          const [c, uc] = await ask(secondAsk(it, names, cb)); tot.usdNew += uc;
          cb = checkNote(c, it.facts, names);
          if (cb.ok) tot.neu.second++; else { tot.neu.no++; tot.neu.words.push("2nd:" + cb.word); }
          tot.neu.why[sport + " " + it.kind + " " + (cb.why || "saved")] = (tot.neu.why[sport + " " + it.kind + " " + (cb.why || "saved")] || 0) + 1;
        }
      } catch (e) { tot.err++; print("sports error", e.status || e.name); }
    }
  }));
  print("SPORTS", JSON.stringify(tot));
}

// ---- the whole run --------------------------------------------------------
const A56N = { name: "5.6-medium-short", model: NEW, think: 4096, note: LENGTH };
const input = await storyInput();
const s1 = Date.now();
await Promise.all([
  (async () => { await story(A55, input); await story(A55, input); })(),
  (async () => { await story(A56L, input); await story(A56L, input); })(),
  (async () => { await story(A56N, input); await story(A56N, input); })(),
  sports(),
]);
const by = {};
for (const r of rows) { const k = r.kind + " " + r.arm; const b = by[k] ||= { n: 0, in: 0, out: 0, thought: 0, usd: 0, extra: 0, s: 0, fallback: 0 }; b.n++; for (const f of ["in", "out", "thought", "usd", "extra", "s", "fallback"]) b[f] += r[f] || 0; }
for (const [k, b] of Object.entries(by)) print("AVG", k, JSON.stringify({ n: b.n, in: Math.round(b.in / b.n), out: Math.round(b.out / b.n), thought: Math.round(b.thought / b.n), usd: +(b.usd / b.n).toFixed(4), extra: +(b.extra / b.n).toFixed(4), s: Math.round(b.s / b.n), fallback: b.fallback }));
print("TOTAL write-ups $" + rows.reduce((a, r) => a + r.usd, 0).toFixed(4), "seconds", Math.round((Date.now() - t0) / 1000));
process.exit(0);
