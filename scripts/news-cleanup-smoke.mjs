#!/usr/bin/env node
// Option price pages and market report adverts (lib/news-cleanup.mjs, 2026-12-28):
//   node scripts/news-cleanup-smoke.mjs   (also run by news-pipeline-smoke)
// No network and no AI: the last part runs the real attachTickerJudgments with
// a stand-in for Google News and the model, switch on and off.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { newsCleanupOn, isOptionPageTitle, isResearchAdvert, dropOptionPages } from "../lib/news-cleanup.mjs";
import { relevanceOf, pickReadRows, publicHeadlines, isRecapTitle } from "../lib/news-read-inputs.mjs";
import { newsReadVersion } from "../lib/news-facts.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

const SELF = fileURLToPath(import.meta.url);
const NOW = Date.now(), iso = (h) => new Date(NOW - h * 3600000).toISOString();
const PAGES = ["HYG270122P00071000 Interactive Stock Chart", "UVXY261224C00050000 (UVXY261224C00050000) Stock Price", "F270115C00012000", "GOOGL270319P00290000 Interactive Stock Chart"];
const ADVERTS = [
  "Speech Synthesis Market Forecast to Grow from $4.84 Billion (2026) to $15.37 Billion by 2032, Profiling Amazon Web Services, IBM & 20 Other Key Players",
  "AI & Robotic Service Market Forecast to Reach $95 Billion by 2035, Profiling IBM, Siemens, Honeywell & Fanuc",
  "AI in Tourism - Global Strategic Business Report 2026: Capitalize on a 5.5X Surge to US$19.7 Billion by 2032 as Microsoft and IBM Battle for Share",
  "Power Electronics Market to Hit USD 83.59 Billion by 2034 as Data Centres Shift to 800 VDC: Maximize Market Research",
  "Global Agentic AI in Financial Services Market to Reach $49 Billion by 2032 | Microsoft, IBM, NVIDIA Dominate",
  "Global Green IT Services Market Report 2026 | Capitalize on 17.3% CAGR Through 2030 with Accenture and IBM",
  "Live Cell Encapsulation - Global Market Size, Share, Growth, and Forecast 2026-2035 Featuring Analysis of Merck",
  "Global AI Supercomputer Market Outlook to 2035: Trends and Competitive Analysis Featuring Meta, IBM, HP",
  "Airborne Surveillance - Capitalize on the $9 Billion Global Market by 2032 Against Airbus, Boeing, Lockheed Martin",
  "Citizen Services Platforms, Profiling Accenture, IBM, ServiceNow & 70 Other Key Players",
  "AI Edge Computing Presents a $137.7 Billion Global Market Opportunity by 2032 - AWS, Cisco, and Intel Battle for Share",
  "AI Chip Market to Reach $1 Trillion by 2032 | NVIDIA, AMD Dominate",
  "IT Outsourcing Market Forecast to Grow from $0.7 Trillion (2026) to $1.01 Trillion by 2030 as Accenture and IBM Add Seats",
  "Data Center Power Market Forecast to Reach $38 Billion by 2032, Profiling ABB, Eaton & 9 Other Key Players - ResearchAndMarkets.com",
  "Semiconductor Memory Market Strategic Research Report 2026 - A 5-Company Oligopoly Expands Capacity",
  "Global AR/VR Market Report 2027-2037: Industry Shifts to AI Glasses as Meta and Apple Compete",
  "Meal-Kit Logistics Market 2027-2032 Featuring Profiles of HelloFresh, Walmart, DoorDash & More",
  "NFC Market to Reach USD 37 Billion by 2032, Growing at 7.4% CAGR, Says MarketsandMarkets",
  "Aerospace Fasteners Market to Reach $10 Billion by 2031 as Output Grows | Profiles of Howmet Aerospace & More",
  "Assistive Technology - Global Market Report 2026 | Microsoft and Texthelp Compete for Share in a $4.4 Billion Field",
  "Data Lakehouse Market Analysis 2026-2036 | Benchmarks Leading Vendors by AI Strategy",
  "Generative AI in Financial Services - A $32 Billion Market Opportunity by 2032 - Track AWS, IBM, and Accenture",
  "Language Processing Market Outlook, 2032 | AWS, Google and IBM Reshape the Industry",
  "Predictive Analytics Market Size, Share, and Growth Forecast 2026-2035 | Cloud Adoption Drives a 14.5% CAGR",
  "Optical Fiber Switch Market Report 2026 | Capture 7.9% CAGR Through 2030 with Cisco and Siemens",
  "Robotics Platforms, Profiling Tesla, ABB & 12 Other Key Players - ResearchAndMarkets.com",
];
// Real stories that use the same words.
const REAL = [
  "Supply Grows “on a 25% CAGR Basis” While Demand Runs 25% Plus, Says Western Digital’s CEO",
  "AMD's Su says AI data-center chip market to reach $1 trillion by 2030",
  "Micron sees HBM market to hit $100 billion by 2028, a 40% CAGR",
  "Nvidia moves to capitalize on $200 billion sovereign AI market",
  "Palantir points to a $200 billion market opportunity by 2030 - and wants a third of it",
  "IBM expects quantum biz to generate $5B in annual revenue by 2030",
  "Schwab Center for Financial Research Reveals Its 2027 Market Outlook: Between Disruption and Equilibrium",
  "Stock Market Outlook 2027 | Bloomberg Surveillance", "Oil market report 2027 | IEA sees a glut",
  "Oracle Moves Ahead of Earnings; Shares Edge Lower | Stock Movers",
  "Boeing raises its 20-year market outlook for jets", "Tesla loses key players in its autopilot team",
  "Costco still has room to gain market share but less room to rally: analysts",
  "Trump to meet Nvidia's Huang and other key players on chip exports", "Trump to meet Nvidia's Huang and 5 other key players",
  "Barron's profiles Nvidia, AMD and other key players", "FTC probes ad profiling by Meta, Google and other key players",
  "Boeing Commercial Market Outlook to 2045: World Needs 44,000 New Jets", "Boeing Commercial Market Outlook 2026-2045: Airlines Need 44,000 Jets",
  "Boeing Commercial Market Outlook 2026 | Demand for jets holds", "Smartphone market forecast 2027 | Apple gains share, IDC says",
  "Novo Nordisk cuts outlook as obesity market forecast to reach $100 billion by 2030, down from $150 billion",
  "Micron CEO: HBM market to reach $100 billion by 2028 | Micron stock jumps", "Micron: Capitalize On HBM's 40% CAGR",
  "Nvidia says AI chip market forecast to grow from $200 billion to $1 trillion by 2030",
  "AI chip market 2026-2030: Nvidia's lead to shrink, Morgan Stanley says", "Nvidia, AMD dominate as AI chip market to reach $1 trillion by 2030",
  "Intel's plan: capture 20% of the foundry market by 2030", "Tesla: Capture the robotaxi market by 2030",
];

if (process.argv[2] === "bake") await bake();
else {
let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err.stack || err}`); process.exitCode = 1; } };

await ok("an option contract's page is told apart from a story", () => {
  for (const t of PAGES) assert.ok(isOptionPageTitle(t), t);
  for (const t of [...REAL, ...ADVERTS, "HYG options volume jumps to 270122 contracts", "SPY 260116C puts in play", "", null]) assert.ok(!isOptionPageTitle(t), String(t));
  const rows = [{ title: PAGES[0] }, { title: REAL[0] }];
  assert.deepEqual(dropOptionPages(rows), [rows[1]]); assert.deepEqual(dropOptionPages(rows, { on: false }), rows); assert.deepEqual(dropOptionPages(null), []);
});

await ok("a report seller's advert is told apart from a company's own words", () => {
  for (const t of ADVERTS) assert.ok(isResearchAdvert(t), t);
  for (const t of [...REAL, ...PAGES, "", null]) assert.ok(!isResearchAdvert(t), String(t));
});

await ok("adverts come last, behind opinion pieces and lists, and stay in the list", () => {
  const names = (t) => /\bIBM\b/.test(t);
  const row = (title, h) => ({ title, publisher: "Yahoo Finance", publishedAt: iso(h) });
  const ad = row(ADVERTS[0], 1), story = row("IBM wins a cloud contract from the Navy", 30), other = row("Broadcom raises its outlook", 20), list = row("3 stocks to buy now", 2);
  assert.equal(relevanceOf(ad, { names, adverts: true, nowMs: NOW }).tier, 4);
  assert.equal(relevanceOf(story, { names, adverts: true, nowMs: NOW }).tier, 0);
  // Off, and for the news text test, which passes no switch: as before.
  assert.equal(relevanceOf(ad, { names, nowMs: NOW }).tier, 0);
  const all = [ad, story, other, list];
  const on = pickReadRows(all, { names, nowMs: NOW, slots: 3, adverts: true }), off = pickReadRows(all, { names, nowMs: NOW, slots: 3 });
  assert.ok(!on.rows.includes(ad) && on.rows.length === 3); assert.ok(off.rows.includes(ad));
  assert.equal(on.ranked[3].row, ad);
  // Nothing is deleted: with room left the advert is still read and shown.
  assert.ok(pickReadRows(all, { names, nowMs: NOW, slots: 8, adverts: true }).rows.includes(ad));
  assert.equal(publicHeadlines([story], on.ranked, { min: 4 }).length, 4);
  // The title rules other parts share have not moved.
  assert.ok(!isRecapTitle(ADVERTS[0]));
});

await ok("one switch, on by default, stamped on new record trades", () => {
  assert.ok(newsCleanupOn({}) && newsCleanupOn({ NEWS_TITLE_CLEANUP: "1" }));
  for (const v of ["0", "false", "off", "no", " 0 "]) assert.ok(!newsCleanupOn({ NEWS_TITLE_CLEANUP: v }), v);
  const def = ownerSettingDef("NEWS_TITLE_CLEANUP");
  assert.ok(def && def.default === true && def.picks === true && def.scope === "build");
  assert.equal(newsReadVersion({}), "2026-12-22-titles"); assert.equal(newsReadVersion({ NEWS_TITLE_CLEANUP: "0" }), "2026-12-22");
});

await ok("the real read: pages leave every list, adverts go last, off is as before", () => {
  const run = (v) => {
    const r = spawnSync(process.execPath, [SELF, "bake"], { encoding: "utf8", env: { ...process.env, NEWS_TITLE_CLEANUP: v }, timeout: 120000, maxBuffer: 1 << 26 });
    const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
    assert.ok(line, `no result: ${r.stdout.slice(-400)} ${r.stderr.slice(-800)}`);
    return JSON.parse(line.slice(7));
  };
  const on = run("1"), off = run("0");
  // Switched off: 25 fresh pages fill all 20 places and the real story is lost.
  assert.ok(off.slate.length === 20 && off.slate.every(isOptionPageTitle), "off");
  // Switched on: the older story the pages had pushed out is there.
  assert.ok(!on.slate.some(isOptionPageTitle) && on.slate.includes("IBM wins a cloud contract from the Navy"), "on");
  assert.ok(!/Interactive Stock Chart/.test(on.message) && /wins a cloud contract/.test(on.message), "the message to the model");
  assert.ok(on.page.length >= 5 && !on.page.some((t) => isOptionPageTitle(t) || isResearchAdvert(t)) && off.page.some(isOptionPageTitle), "the stock page's headlines");
  // Ten stories and one newer advert for eight places: the advert waits.
  assert.ok(on.slate.some(isResearchAdvert) && !/Other Key Players/.test(on.message), "the advert is in the slate, not in the read");
  assert.ok(on.log.some((l) => l === "Option price pages left out of the headlines: 25 from 1 name(s)."), on.log.filter((l) => /Option/.test(l)).join());
  assert.ok(!off.log.some((l) => /^Option price pages/.test(l)));
});

await ok("both fetchers and the fallback use the filter; the news text test keeps its order", () => {
  const b = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  assert.equal((b.match(/(?<!function )withoutOptionPages\(symbol,/g) || []).length, 3);
  assert.equal(b.split("adverts: NEWS_CLEANUP_ON").length - 1, 1);
  assert.ok(!/news-cleanup|adverts/.test(readFileSync(new URL("../lib/news-text-test.mjs", import.meta.url), "utf8")));
});

console.log(`news-cleanup-smoke: ${passed} passed`);
}

async function bake() {
  Object.assign(process.env, { AI_PROVIDER: "claude", INSIGHT_PROVIDER: "claude", ANTHROPIC_API_KEY: "test-key", AI_GEMINI_FALLBACK: "0", AI_OPENAI_FALLBACK: "0" });
  const print = console.log, lines = []; console.log = (...a) => { lines.push(a.join(" ")); };
  const item = (t, h, i) => `<item><title>${t.replace(/&/g, "&amp;")} - Yahoo Finance</title><link>https://news.example/${i}</link><pubDate>${new Date(NOW - h * 3600000).toUTCString()}</pubDate><source url="https://finance.yahoo.com">Yahoo Finance</source></item>`;
  const items = [
    ...Array.from({ length: 25 }, (_, i) => item(`IBM270122P${String(200000 + i * 5000).padStart(8, "0")} Interactive Stock Chart`, 1 + i / 100, i)),
    item(ADVERTS[0], 3, 30),
    ...["wins a cloud contract from the Navy", "names a finance chief", "opens a chip lab in Albany", "buys a data firm", "settles a patent suit", "raises its dividend", "cuts jobs in Europe", "signs a deal with SAP", "delays a mainframe", "sells its weather unit"].map((t, i) => item(`IBM ${t}`, 20 + i, 40 + i)),
  ];
  const google = `<?xml version="1.0"?><rss><channel>${items.join("")}</channel></rss>`;
  const asked = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (/news\.google\.com\/rss/.test(u)) return new Response(google, { status: 200 });
    if (!/api\.anthropic\.com/.test(u)) return new Response("", { status: 404 });
    const req = JSON.parse(opts.body); asked.push(req);
    const answer = { news: { paragraph: "IBM won a cloud contract from the Navy.", sentiment: "bullish" }, fundamentals: { verdict: "mixed", summary: "Margins are steady.", earningsRecap: "", positives: ["Profit margin of 15%."], negatives: ["Forward P/E of 22."] }, catalysts: [], events: [] };
    return new Response(JSON.stringify({ model: req.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const B = await import("./build.mjs");
  const chains = { IBM: { spot: 250, fundamentals: { name: "International Business Machines Corporation", forwardPE: 22, profitMargin: 0.15 }, _bars: [] } };
  await B.attachTickerJudgments(chains, {}, {}, { secEvents: Promise.resolve([]), secPriorEvents: [], stories: Promise.resolve({ stories: new Map(), memory: null }), corrections: {}, eventRows: () => [] });
  console.log = print;
  console.log("RESULT " + JSON.stringify({ slate: (chains.IBM._signalHeadlines || []).map((h) => h.title), message: JSON.stringify(asked.map((r) => r.messages)), page: (chains.IBM.news?.headlines || []).map((h) => h.title), log: lines }));
  process.exit(0);
}
