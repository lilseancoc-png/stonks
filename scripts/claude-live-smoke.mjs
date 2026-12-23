// THROWAWAY: measures what Sonnet 5.6 costs beside 5.5 on the write-ups.
// Never merged. Prints labels, token counts, dollars and seconds only.
import { createInsightClient, CLAUDE_ANALYSIS_MODEL, CLAUDE_WRITEUP_MODEL } from "./insight-provider.mjs";
import {
  TICKERS, buildNarrativeUserMessage, generateMarketNarratives, fetchTickerHeadlines, fetchMacroHeadlines,
  generateBrief, briefUserMessage, parseFoolTranscriptLinks, parseFoolTranscriptArticle, transcriptUserMessage,
  transcriptSummaryGenerateConfig, parseTranscriptSummaryResponse,
} from "./build.mjs";
import { prepareTranscriptInput } from "../lib/transcript-input.mjs";
import { AI_NOTES_MODEL } from "../lib/sports/ai-notes.mjs";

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
async function realReads(input) {
  // One Haiku call gives each stock a side and a short read from its own headlines.
  const names = Object.entries(input.chains).filter(([, c]) => c.news.headlines.length > 1);
  const schema = { type: "object", properties: { reads: { type: "array", items: { type: "object", properties: { sym: { type: "string" }, sentiment: { type: "string", enum: ["bullish", "neutral", "bearish"] }, paragraph: { type: "string" } }, required: ["sym", "sentiment", "paragraph"] } } }, required: ["reads"] };
  let usd = 0, got = 0; const count = { bullish: 0, neutral: 0, bearish: 0 };
  for (let i = 0; i < names.length; i += 21) {
    const part = names.slice(i, i + 21);
    const o = await real.generateContent({ model: AI_NOTES_MODEL, contents: part.map(([sym, c]) => sym + "\n" + c.news.headlines.map((h) => "- " + h.title).join("\n")).join("\n\n"), config: { systemInstruction: "For each stock below, read its own headlines from the last week and give the sentiment for that stock over the next one to two weeks (bullish, neutral or bearish) and a two-sentence plain summary of what happened, using only the headlines.", maxOutputTokens: 6000, responseMimeType: "application/json", responseSchema: schema } });
    usd += o.usageMetadata?.estimatedUsd || 0;
    for (const r of JSON.parse(o.text).reads || []) { const c = input.chains[r.sym]; if (!c) continue; c.news.sentiment = r.sentiment; c.news.paragraph = r.paragraph; got++; count[r.sentiment]++; }
  }
  for (const [, c] of Object.entries(input.chains)) if (c.news.headlines.length <= 1) c.news.sentiment = "neutral";
  input.message = buildNarrativeUserMessage(input.chains, [], input.list, {});
  print("READS", JSON.stringify({ got, ...count, usd: +usd.toFixed(4), characters: input.message.length }));
}
// The grade's Sector narrative vote (scoreNarrative in build.mjs), per stock.
function votes(narratives) {
  return TICKERS.map((sym) => {
    let v = 0;
    for (const n of narratives) {
      if (n.status !== "active" || !(n.strength >= 35)) continue;
      const long = (n.longs || []).includes(sym), short = (n.shorts || []).includes(sym);
      if (!long && !short) continue;
      let s = long ? 2 : -2;
      if (/peak|challenges|collapse/i.test(n.lifecycleStage || "")) s = Math.round(s / 2);
      if (Math.abs(s) > Math.abs(v)) v = s;
    }
    return v;
  });
}
const out = { "5.5": [], "5.6-low": [] };
const story = (arm, input) => (async () => {
  try {
    const r = await generateMarketNarratives(client("stories", arm), input.chains, [], input.list, input.message, { maxAttempts: 1 });
    const n = r?.narratives || [], v = votes(n);
    out[arm.name].push(v);
    const c = (f) => n.filter(f).length;
    print("stories", arm.name, JSON.stringify({ stories: n.length, bearish: c((x) => x.sentiment === "bearish"), active: c((x) => x.status === "active"), strong: c((x) => x.strength >= 35), late: c((x) => /peak|challenges|collapse/i.test(x.lifecycleStage || "")), avgStrength: Math.round(n.reduce((s, x) => s + (x.strength || 0), 0) / Math.max(1, n.length)), longNames: new Set(n.flatMap((x) => x.longs || [])).size, shortNames: new Set(n.flatMap((x) => x.shorts || [])).size, votes: Object.fromEntries([2, 1, 0, -1, -2].map((k) => [k, v.filter((x) => x === k).length])), net: v.reduce((a, b) => a + b, 0) }));
  } catch (e) { print("failed", arm.name, e.name, String(e.message).slice(0, 80)); }
})();
const pair = (a, b) => ({ same: a.filter((x, i) => x === b[i]).length, flips: a.filter((x, i) => x * b[i] < 0).length, gap: +(a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length).toFixed(3) });

const input = await storyInput();
await realReads(input);
await Promise.all([
  (async () => { for (let i = 0; i < 3; i++) await story(A55, input); })(),
  (async () => { for (let i = 0; i < 3; i++) await story(A56L, input); })(),
]);
const o5 = out["5.5"], o6 = out["5.6-low"];
for (const [name, l] of [["5.5 with itself", o5], ["5.6 with itself", o6]]) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) print("PAIR", name, JSON.stringify(pair(l[i], l[j])));
for (const a of o5) for (const b of o6) print("PAIR 5.5 with 5.6", JSON.stringify(pair(a, b)));
print("TOTAL write-ups $" + rows.reduce((a, r) => a + r.usd, 0).toFixed(4), "seconds", Math.round((Date.now() - t0) / 1000));
process.exit(0);
