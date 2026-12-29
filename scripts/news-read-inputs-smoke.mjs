// Better inputs for the stock news read and the superseded-facts check
// (2026-12-22, lib/news-read-inputs.mjs, lib/news-facts.mjs,
// lib/news-story-memory.mjs and their wiring in scripts/build.mjs):
//   node scripts/news-read-inputs-smoke.mjs   (also run by news-pipeline-smoke)
// No network and no AI: the last part runs the real attachTickerJudgments
// against a stubbed fetch, on the NVDA case the research found (the read kept
// saying the CEO had resigned three weeks after he was back).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRecapTitle, isAnalystNote, storiesBySymbol, joinStories, pickReadRows, publicHeadlines, publicRow, cacheRows, forcingTitles, newsReadStoriesOn, READ_SLOTS, STORY_DAYS } from "../lib/news-read-inputs.mjs";
import { buildFactCheck, factCheckBlock, checkSuperseded, addCorrections, pruneCorrections, readCorrections, statesOldFact, dropStaleEvents, dropStaleSentences, markSuperseded, annotateCall, newsFactCheckOn, newsReadVersion, CORRECTION_DAYS } from "../lib/news-facts.mjs";
import { subjectsOf, SUBJECT_IDS, subjectLabel } from "../lib/news-subjects.mjs";
import { updateMemory, readMemory, memoryRow, seedDates, seedMemory, MEMORY_DAYS, MEMORY_PER_SYMBOL } from "../lib/news-story-memory.mjs";

const SELF = fileURLToPath(import.meta.url);
const NOW = Date.now(), iso = (d, h = 0) => new Date(NOW - d * 86400000 - h * 3600000).toISOString();

if (process.argv[2] === "bake") await bake();
else {
let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err.stack || err}`); process.exitCode = 1; } };
const art = (id, h, t, extra = {}) => ({ id, h, s: "", body: "", t, src: "fiscal.ai", url: `https://stored.example/${id}`, sym: ["NVDA"], ...extra });

await ok("subjects: the kinds of story the rules join on", () => {
  assert.ok(SUBJECT_IDS.includes("leadership") && subjectLabel("export"));
  const t = [["Nvidia CEO Jensen Huang resigns amid export probe", "leadership"], ["Commerce Department opens investigation into Nvidia", "probe"], ["Nvidia delays 10-Q filing", "accounting"], ["Nvidia raises full-year guidance", "guidance"], ["US halts Nvidia AI chip exports to China", "export"]];
  for (const [title, want] of t) assert.ok(subjectsOf(title).includes(want), `${title}: ${subjectsOf(title)}`);
  assert.deepEqual(subjectsOf("Nvidia shares rise 2%"), []);
});

await ok("titles: recaps and analyst notes are told apart from news", () => {
  for (const t of ["Weekly Market Recap: stocks slide", "Stocks to watch today", "Where will Nvidia stock in 2030 be"]) assert.ok(isRecapTitle(t), t);
  assert.ok(!isRecapTitle("Nvidia halts China shipments"));
  assert.ok(isAnalystNote("Morgan Stanley cuts Nvidia price target to $180")); assert.ok(!isAnalystNote("Nvidia halts China shipments; analyst sees 20% of revenue at risk"));
});

await ok("slate: the stored company stories lead, lists and roundups go last, eight slots", () => {
  const days = new Map([[iso(1).slice(0, 10), { articles: [art(1, "Nvidia sets CEO Jensen Huang's pay after his return", iso(1), { s: "The board approved new terms for Jensen Huang." }), art(2, "Nvidia halts some China shipments", iso(0, 5), { s: "Shipments of two chips are on hold." }), art(3, "Old story on Nvidia", iso(STORY_DAYS + 3))] }]]);
  const stories = storiesBySymbol(days, { nowMs: NOW }).get("NVDA");
  assert.deepEqual(stories.map((s) => s.storyId), [2, 1], "newest first, inside the window"); assert.ok(stories.every((s) => s.stored && s.body));
  const pub = [
    { title: "Weekly Market Recap: tech slides", publisher: "Yahoo Finance", publishedAt: iso(0, 1), link: "https://a/1" },
    { title: "5 reasons investors are freaking out about AI", publisher: "Yahoo Finance", publishedAt: iso(0, 2), link: "https://a/2" },
    { title: "Broadcom reports earnings Thursday", publisher: "Yahoo Finance", publishedAt: iso(0, 3), link: "https://a/3" },
    { title: "Nvidia halts some China shipments", publisher: "Reuters", publishedAt: iso(0, 4), link: "https://a/4", body: "Short." },
    { title: "Nvidia expands Arizona output", publisher: "CNBC", publishedAt: iso(2), link: "https://a/5" },
  ];
  const joined = joinStories(pub, stories);
  assert.equal(joined.length, 6, "the story both have is listed once"); const both = joined.find((r) => /halts/.test(r.title));
  assert.ok(both.storedBody && !both.stored && /on hold/.test(both.body) && both.link === "https://a/4"); assert.equal(pub[3].body, "Short.", "the public rows are copies");
  const names = (t) => /nvidia/i.test(t);
  const { rows, ranked } = pickReadRows(joined, { names, material: () => false, nowMs: NOW, slots: 3 });
  assert.deepEqual(new Set(rows.map((r) => r.title)), new Set(["Nvidia halts some China shipments", "Nvidia sets CEO Jensen Huang's pay after his return", "Nvidia expands Arizona output"]));
  assert.equal(ranked[ranked.length - 1].tier, 3); assert.equal(READ_SLOTS, 8);
  const page = publicHeadlines(rows, ranked);
  assert.equal(page.length, 5); assert.ok(page.every((r) => !r.stored && !r.storedBody && !/on hold|new terms/.test(r.body || "")), "no stored text or row on the page");
  assert.equal(page.find((r) => /halts/.test(r.title)).body, "Short."); assert.equal(publicRow({ title: "x" }).title, "x");
});

await ok("cache: a new company story can force a read, an analyst note alone cannot", () => {
  const s = [{ title: "Nvidia cuts guidance", publisher: "x", publishedAt: iso(0), body: "b" }, { title: "Citi raises Nvidia price target to $250", publisher: "x", publishedAt: iso(0), body: "b" }];
  assert.deepEqual(forcingTitles([{ title: "Public one" }], s), ["Public one", "Nvidia cuts guidance"]);
  assert.equal(cacheRows([{ title: "Public one" }], s).length, 3);
});

await ok("switches: on by default, each off on its own", () => {
  assert.ok(newsReadStoriesOn({}) && newsFactCheckOn({})); assert.ok(!newsReadStoriesOn({ NEWS_READ_STORIES: "0" }) && !newsFactCheckOn({ NEWS_FACT_CHECK: "off" }));
  // The stamp on new record trades, each with a Track Record divider.
  const C = { NEWS_TITLE_CLEANUP: "0" }, both = { NEWS_READ_STORIES: "0", NEWS_FACT_CHECK: "0" };
  const stamps = [newsReadVersion(C), newsReadVersion({ ...C, NEWS_FACT_CHECK: "0" }), newsReadVersion({ ...C, NEWS_READ_STORIES: "0" }), newsReadVersion({}), newsReadVersion({ NEWS_FACT_CHECK: "0" }), newsReadVersion({ NEWS_READ_STORIES: "0" }), newsReadVersion(both)];
  assert.deepEqual(stamps, ["2026-12-22", "2026-12-22-stories", "2026-12-22-facts", "2026-12-22-titles", "2026-12-22-stories-titles", "2026-12-22-facts-titles", "titles-only"]); assert.equal(newsReadVersion({ ...C, ...both }), null);
  const js = readFileSync(new URL("./render/app-js.mjs", import.meta.url), "utf8"); const block = js.slice(js.indexOf("    newsread: {")); for (const v of stamps) assert.ok(block.includes(`'${v}': { note:`), v); assert.ok(js.includes("key:'newsread'"));
});

const RESIGNED = "Nvidia's Jensen Huang resigned as CEO on November 10 and an interim chief runs the company.";
const mem = [memoryRow(art(9, "Nvidia reinstates Jensen Huang as CEO after board review", iso(20), { s: "Huang is back as chief executive." }))];
const lastRead = { paragraph: `${RESIGNED} Demand for its chips stays strong.`, builtAt: iso(1) };
await ok("facts: a standing fact is checked against newer stories and corrected only by a real one", () => {
  const check = buildFactCheck({ sym: "NVDA", lastRead, memory: mem, nowMs: NOW });
  assert.ok(check && check.facts.length === 1 && /resigned/.test(check.facts[0].text) && check.items.length === 1);
  assert.match(factCheckBlock(check), /Standing facts[\s\S]*F1 \[last read[\s\S]*N1 \[/);
  const good = checkSuperseded([{ fact: "F1", now: "Jensen Huang was reinstated as CEO after the board review", source: "N1" }], check);
  assert.equal(good.corrections.length, 1); const c = good.corrections[0]; assert.equal(c.subject, "leadership"); assert.match(c.by.title, /reinstates/);
  for (const [bad, why] of [[{ fact: "F9", now: "x y z reinstated", source: "N1" }, /no such fact/], [{ fact: "F1", now: "Huang reinstated as CEO", source: "N7" }, /no such item/], [{ fact: "F1", now: "Lisa Su took over the company in March", source: "N1" }, /not in the item/], [{ fact: "F1", now: "Huang reinstated as CEO with a 40% stake", source: "N1" }, /number/]]) {
    const r = checkSuperseded([bad], check); assert.equal(r.corrections.length, 0); assert.match(r.reasons[0], why);
  }
  assert.ok(statesOldFact("Jensen Huang resigned as CEO in November", c)); assert.ok(!statesOldFact("Nvidia launches a new chip", c));
  for (const t of ["After resigning in November, Huang was reinstated as CEO.", "Nvidia's CFO resigned on Monday.", "CEO Jensen Huang said demand is strong."]) assert.ok(!statesOldFact(t, c), t);
  const g = { subject: "guidance", fact: "Intel raised its full-year revenue guidance to $58 billion in October.", now: "Intel cut its full-year revenue guidance to $52 billion" };
  assert.ok(statesOldFact("Intel raised its full-year guidance to $58 billion.", g)); for (const t of ["Intel raised its dividend.", "Intel cut its full-year revenue guidance to $52 billion on weak demand."]) assert.ok(!statesOldFact(t, g), t);
  // The read, the events, the log and the call lose the old version; new news stays.
  const cut = dropStaleSentences(`${RESIGNED} Demand for its chips stays strong.`, [c]); assert.equal(cut.dropped, 1); assert.equal(cut.text, "Demand for its chips stays strong.");
  assert.equal(dropStaleSentences(RESIGNED, [c]).text, RESIGNED, "never emptied");
  const ev = (title, at) => ({ sym: "NVDA", type: "management", title, detail: title, at, impact: "high", surprise: -2, confidence: "high", src: { kind: "headline" } });
  const old = ev("Nvidia CEO Jensen Huang resigned", iso(40)), again = ev("Nvidia CEO Jensen Huang resigned again", iso(0, 1));
  assert.deepEqual(dropStaleEvents([old, again], [c]).events, [again], "a later resignation is new news");
  const marked = markSuperseded([old, again, { ...old, sym: "AMD" }], { NVDA: [c] }); assert.equal(marked.marked, 1); assert.ok(marked.rows[0].superseded.now && !old.superseded && !marked.rows[2].superseded);
  const call = annotateCall({ publishedAt: iso(35), lines: ["Risk: Jensen Huang resigned as CEO and an interim chief runs the company"], extra: [] }, [c]); assert.match(call.lines[0], /\[no longer true: /);
  // Kept for a while, one per claim, and gone once too old.
  const twice = addCorrections([c], [{ ...c, id: "again", now: "Huang is CEO" }]); assert.equal(twice.length, 1); assert.equal(twice[0].id, "again");
  assert.deepEqual(pruneCorrections({ NVDA: [{ ...c, at: iso(CORRECTION_DAYS + 5) }] }, NOW), {}); assert.deepEqual(readCorrections({ NVDA: [{ fact: "x" }] }), {});
  // Nothing newer on the subject: nothing is asked.
  assert.equal(buildFactCheck({ sym: "NVDA", lastRead, memory: [], nowMs: NOW }), null); assert.equal(factCheckBlock(null, []), "");
});

await ok("story memory: tagged stories only, capped, pruned, filled back a few days a build", async () => {
  const many = Array.from({ length: MEMORY_PER_SYMBOL + 10 }, (_, i) => art(100 + i, `Commerce Department widens probe into Nvidia, part ${i}`, iso(1, i / 10)));
  const { memory, added } = updateMemory(null, new Map([[iso(1).slice(0, 10), { articles: [...many, art(1, "Nvidia shares rise", iso(1)), art(2, "Nvidia probe", iso(MEMORY_DAYS + 5))] }]]), { nowMs: NOW, symbols: ["NVDA"] });
  assert.equal(memory.syms.NVDA.length, MEMORY_PER_SYMBOL); assert.ok(added >= MEMORY_PER_SYMBOL); assert.ok(memory.syms.NVDA.every((r) => r.s.length));
  assert.equal(updateMemory(memory, new Map(), { nowMs: NOW }).memory.syms.NVDA.length, MEMORY_PER_SYMBOL); assert.equal(readMemory({ v: 99 }).v, 1);
  const today = new Date(NOW).toISOString().slice(0, 10); assert.equal(seedDates(readMemory(null), today, { perBake: 3 }).length, 3);
  const none = await seedMemory(memory, { ok: false }, { symbols: ["NVDA"], nowMs: NOW }); assert.equal(none.days, 0); assert.equal(none.memory.syms.NVDA.length, MEMORY_PER_SYMBOL, "no key: nothing lost");
});

await ok("the bake: both switches on, then both off (the read exactly as before)", () => {
  const run = (env) => { const r = spawnSync(process.execPath, [SELF, "bake"], { encoding: "utf8", env: { ...process.env, ...env } }); assert.equal(r.status, 0, `${r.stdout.slice(-1500)}\n${r.stderr.slice(-3000)}`); return JSON.parse(r.stdout.split("\n").find((l) => l.startsWith("RESULT ")).slice(7)); };
  const split = { NEWS_READ_STORIES: "1", NEWS_FACT_CHECK: "1", NEWS_STORIES_IN_TEXT: "0" }, on = run(split), open = run({ NEWS_READ_STORIES: "", NEWS_FACT_CHECK: "", NEWS_STORIES_IN_TEXT: "" }), off = run({ NEWS_READ_STORIES: "0", NEWS_FACT_CHECK: "0" });
  // On: the stored story is in the message, the old CEO fact is asked about, corrected and gone.
  assert.match(on.message, /· stored story\) Nvidia sets CEO Jensen Huang's pay/); assert.match(on.message, /Standing facts/); assert.match(on.system, /SUPERSEDED FIELD/); assert.match(on.system, /ARTICLE ORDER AND STORED STORIES/);
  assert.ok(on.schema.includes("superseded")); assert.equal(on.corrections.length, 1); assert.doesNotMatch(on.paragraph, /resigned/); assert.match(on.paragraph, /China shipments/);
  assert.equal(on.events.length, 1, "the event that repeats the overturned fact is dropped"); assert.match(on.events[0].title, /China shipments/);
  assert.ok(on.headlines.length >= 5 && on.headlines.every((h) => !/stored\.example|fiscal\.ai/.test(JSON.stringify(h))), "no stored story on the page"); assert.ok(!on.sources.includes("fiscal.ai"));
  assert.equal(on.reusedCalls, 0, "an unchanged slate is reused, no second call");
  // NEWS_STORIES_IN_TEXT off: a fact only the stored story has leaves the text for the Owner note,
  // whatever the model wrote; the correction says it rests on an Owner story.
  assert.match(on.system, /PUBLIC TEXT AND OWNER NOTE/); assert.ok(on.schema.includes("ownerNote"));
  assert.doesNotMatch(on.paragraph, /pay terms|\$50 million|reinstated/); assert.match(on.ownerNote, /Huang is back as CEO[\s\S]*\$50 million/); assert.equal(on.corrections[0].by.stored, true);
  assert.equal(on.judgment.summary, "Margins are wide."); assert.deepEqual(on.judgment.negatives, ["Forward P/E of 30."]);
  assert.ok(!JSON.stringify(on.public).includes("50 million"), "nothing of it in the public record");
  assert.match(on.reusedNote, /\$50 million/, "a reused read keeps its note");
  // The defaults: the same inputs and corrections, the text stands as written (it is Owner-only), no note is asked for.
  assert.match(open.message, /· stored story\) Nvidia sets CEO Jensen Huang's pay/); assert.match(open.system, /SUPERSEDED FIELD/); assert.equal(open.corrections.length, 1); assert.doesNotMatch(open.paragraph, /resigned/); assert.equal(open.events.length, 1);
  assert.ok(open.headlines.every((h) => !/stored\.example|fiscal\.ai/.test(JSON.stringify(h)))); assert.ok(!open.sources.includes("fiscal.ai"));
  assert.match(open.paragraph, /\$50 million/); assert.equal(open.ownerNote, ""); assert.ok(!open.schema.includes("ownerNote")); assert.doesNotMatch(open.system, /OWNER NOTE/);
  // Off: five newest public headlines, no new instruction, field or block.
  assert.ok(!off.schema.includes("ownerNote")); assert.doesNotMatch(off.system, /OWNER NOTE/); assert.equal(off.ownerNote, "");
  assert.doesNotMatch(off.message, /stored story|Standing facts|Corrected facts/); assert.doesNotMatch(off.system, /SUPERSEDED|STORED STORIES/); assert.ok(!off.schema.includes("superseded"));
  assert.equal(off.headlines.length, 5); assert.match(off.paragraph, /resigned/); assert.deepEqual(off.corrections, []); assert.equal(off.events.length, 2);
});
console.log(`news-read-inputs-smoke: ${passed} passed${process.exitCode ? " (with failures)" : ""}`);
}

// One bake's read of NVDA with the network stubbed: public headlines from
// RSS, one stored story, a prior read that still says the CEO left, and a
// model that answers as asked but repeats the old fact in its text.
async function bake() {
  Object.assign(process.env, { AI_PROVIDER: "claude", INSIGHT_PROVIDER: "claude", ANTHROPIC_API_KEY: "test-key", AI_GEMINI_FALLBACK: "0", AI_OPENAI_FALLBACK: "0" });
  const log = console.log; console.log = () => {};
  const items = [["Weekly Market Recap: tech slides", 1], ["5 reasons investors are freaking out about AI", 2], ["Nvidia Corp halts some China shipments after export curbs", 4], ["Nvidia Corp CEO Jensen Huang resigned as chief executive", 5], ["Broadcom reports earnings Thursday", 6], ["Nvidia Corp expands Arizona output", 30], ["Nvidia Corp opens a research lab in Japan", 40]];
  const rss = `<?xml version="1.0"?><rss><channel>${items.map(([t, h], i) => `<item><title>${t}</title><link>https://news.example/${i}</link><pubDate>${new Date(NOW - h * 3600000).toUTCString()}</pubDate><description>${t}, in short.</description></item>`).join("")}</channel></rss>`;
  const asked = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (/finance\.yahoo\.com\/rss/.test(u)) return new Response(rss, { status: 200 });
    if (!/api\.anthropic\.com/.test(u)) return new Response("", { status: 404 });
    const req = JSON.parse(opts.body); asked.push(req);
    const answer = {
      news: { paragraph: "Nvidia halted some China shipments after new export curbs. Jensen Huang resigned as CEO and an interim chief runs the company. The board approved pay terms worth $50 million.", sentiment: "bearish" },
      fundamentals: { verdict: "strong", summary: "Margins are wide.", earningsRecap: "", positives: ["Profit margin of 55%."], negatives: ["Forward P/E of 30.", "The new pay terms cost $50 million."] },
      catalysts: [],
      events: ["Nvidia Corp halts some China shipments after export curbs", "Nvidia Corp CEO Jensen Huang resigned as chief executive"].map((t) => ({ sourceTitle: t, source: t, title: t, type: /CEO/.test(t) ? "management" : "regulatory", detail: t, novelty: "new", surprise: -1, horizon: "quarters", confidence: "high", movedAlready: false, hits: "revenue" })),
    };
    if (JSON.stringify(req).includes("OWNER NOTE")) answer.news.ownerNote = "Jensen Huang is back as CEO.";
    if (JSON.stringify(req).includes("SUPERSEDED FIELD")) answer.superseded = [{ fact: "F1", now: "Jensen Huang was reinstated as CEO after the board review", source: "N1" }];
    return new Response(JSON.stringify({ model: req.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const B = await import("./build.mjs");
  const art = (id, h, t, s) => ({ id, h, s, body: "", t, src: "fiscal.ai", url: `https://stored.example/${id}`, sym: ["NVDA"] });
  const days = new Map([[iso(1).slice(0, 10), { articles: [art(1, "Nvidia sets CEO Jensen Huang's pay after his return", iso(1), "The board approved new terms worth $50 million.")] }]]);
  const memory = updateMemory(null, new Map([[iso(1).slice(0, 10), { articles: [art(9, "Nvidia reinstates Jensen Huang as CEO after board review", iso(0, 3), "Huang is back as chief executive.")] }]]), { nowMs: NOW }).memory;
  const chains = () => ({ NVDA: { spot: 100, fundamentals: { name: "NVIDIA Corporation", forwardPE: 30, profitMargin: 0.55 }, _bars: [] }, SPY: { spot: 500, fundamentals: { name: "SPDR S&P 500 ETF" }, _bars: [] } });
  const prior = { NVDA: { sig: "old", news: { paragraph: "Nvidia's Jensen Huang resigned as CEO on November 10 and an interim chief runs the company.", sentiment: "bearish", builtAt: iso(0, 6) }, titles: [], spot: 100 } };
  const corrections = {};
  const opts = { secEvents: Promise.resolve([]), secPriorEvents: [], stories: Promise.resolve({ stories: storiesBySymbol(days, { nowMs: NOW }), memory }), corrections, eventRows: () => [] };
  const first = chains(); delete first.SPY;
  const cache = await B.attachTickerJudgments(first, {}, prior, opts);
  const req = asked[asked.length - 1], n = asked.length;
  const again = chains(); delete again.SPY;
  const next = await B.attachTickerJudgments(again, {}, cache, opts);
  console.log = log;
  const d = first.NVDA;
  console.log("RESULT " + JSON.stringify({
    message: JSON.stringify(req.messages).replace(/\\"/g, '"'), system: JSON.stringify(req.system), schema: JSON.stringify(req.output_config || req.output_format || req.tools || {}), paragraph: d.news?.paragraph || "", headlines: d.news?.headlines || [], sources: d.news?.sources || [],
    events: d._newsEvents?.list || [], corrections: corrections.NVDA || [], reusedCalls: asked.length - n,
    ownerNote: cache.NVDA.ownerNote || "", reusedNote: again.NVDA.news?.builtAt === d.news?.builtAt ? next.NVDA.ownerNote || "" : "", judgment: d.fundamentals.judgment || {}, public: { news: d.news, fundamentals: d.fundamentals, catalysts: d.catalysts },
  }));
  process.exit(0);
}
