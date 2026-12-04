#!/usr/bin/env node
// Event labels v2 smoke (event desk build A, 2026-12-03). Offline, no AI.
//   node scripts/event-labels-smoke.mjs   (also run by news-pipeline-smoke)
// Covers lib/news-events.mjs headlineStyle / reportsMove / relabelEvent /
// impactOf v2 / pricedCheck v2 / moveSince's reported-move base, the
// opinion rule in lib/news-positions.mjs killerFor, and scores the label
// answer key (research/events/label-answer-key.json) under both rule sets.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  headlineStyle, reportsMove, relabelEvent, relabelEvents, impactOf, withImpact, pricedCheck, moveSince, eventMoveSince,
  engineEvents, longEvents, reviewList, cleanNewsEvents, eventLabelsV2On, EVENT_LABELS_VERSION,
} from "../lib/news-events.mjs";
import { killerFor } from "../lib/news-positions.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const here = dirname(fileURLToPath(import.meta.url));
const NOW = "2026-12-03T21:14:40.769Z";

test("the switch: on unless EVENT_LABELS_V2 is 0, false or off", () => {
  assert.equal(eventLabelsV2On({}), true);
  for (const v of ["0", "false", "off", " OFF "]) assert.equal(eventLabelsV2On({ EVENT_LABELS_V2: v }), false, v);
  assert.equal(eventLabelsV2On({ EVENT_LABELS_V2: "1" }), true);
});

test("headline style: opinion pieces, questions and lists; speculation; plain news untouched", () => {
  const opinion = [
    "Can Target Stock Fall 30%?", "Worst CEOs Of 2026: Nike's Elliott Hill", "Home Depot or Rollins: The One Dividend Stock I'd Hold for the Next 10 Years",
    "Disney Finally Has Momentum. The Case to Buy the Stock Now.", "3 Reasons to Hold Zscaler Through the CrowdStrike Deal",
    "Okta earnings analysis: questions answered and next catalysts", "Why Is Alphabet (GOOGL) Spending $17 Billion On A Georgia Data Center?",
    "Marvell: 3 Key Takeaways for Long-Term Investors", "Wall Street Is Missing the Bigger Picture on Marvell Technology's AI Surge",
    "Advanced Micro (AMD) Down 6.4% Since Last Earnings Report: Can It Rebound?", "Should You Buy Nvidia Stock Now?", "Top 5 AI Stocks to Buy in December",
  ];
  for (const t of opinion) assert.equal(headlineStyle(t), "opinion", t);
  const spec = ["Tesla Could Use Intel AI Chips for Its Self-Driving Cars and Robots", "Market Chatter: ASML's China Exports at Risk as Dutch Lawmakers Oppose US Bill",
    "Meta Faces Potential EU Fine Over Alleged Failures to Address Scam Advertisements", "Fed May Cut Rates Again", "Apple might delay its foldable phone"];
  for (const t of spec) assert.equal(headlineStyle(t), "speculative", t);
  const plain = ["Nvidia to stop all China sales, a $10 billion hit", "Salesforce shares fall 6% as weaker guidance overshadows AI momentum",
    "Sales rose in May", "Novo Wins FDA Nod for Higher-Dose Ozempic Pill for Type 2 Diabetes", "Vistra & Diamondback Partner on $2.3B Texas AI Power Project",
    "Best Buy stock jumps on earnings", "FDA approves Merck drug with blockbuster potential", "Possible outcomes listed in filing",
    // Real company events that must keep their normal labels.
    "Nvidia shares tumble 8% after US bans H20 sales to China", "Apple CEO Tim Cook to step down; John Ternus named successor",
    "Intel cuts full-year revenue forecast, shares slide", "FTC sues Amazon over Prime cancellations", "Broadcom to acquire VMware for $61 billion",
    "Tesla recalls 2 million vehicles over Autopilot", "Boeing halts 737 MAX deliveries after FAA order", "UnitedHealth suspends guidance, CEO steps down",
    "Microsoft wins $10 billion Pentagon cloud contract", "Supreme Court opinion strikes down tariffs", "Apple says tariffs could cost $900 million this quarter",
    "Intel agrees to sell it to Broadcom", "Howmet Aerospace raises outlook", "Canada's Shopify beats estimates", "Disney names Josh D'Amaro CEO", "Oracle Fails to Get Suit Alleging It Misled Bondholders Tossed", "IBM tops estimates", "Willis Towers to buy rival"];
  for (const t of plain) assert.equal(headlineStyle(t), null, t);
});

test("reports a move: 'Soars 7%', 'shares fall 6%', 'edge lower'; a question or plain news does not", () => {
  for (const t of ["CoreWeave Soars 7% as $4.3 Billion Meta-Backed Chip Loan Draws Over $8 Billion in Orders", "Salesforce shares fall 6% as weaker guidance overshadows AI momentum",
    "Alibaba Stocks Edge Lower as It Shifts Nvidia Budget to T-Head Chips", "AMD Jumps 8% on Waymo Deal", "Palantir Soars 12% in a Week on a $300 Million Poland Deal"]) assert.equal(reportsMove(t), true, t);
  for (const t of ["Can Target Stock Fall 30%?", "Nvidia to stop all China sales, a $10 billion hit", "CoreWeave speeds up $4.3 billion loan sale as orders top $8 billion - Bloomberg"]) assert.equal(reportsMove(t), false, t);
});

test("a company number that rose or fell is not a price move, unless the shares move too (audit 2026-12-04)", () => {
  for (const t of ["Nvidia revenue jumps 62% on data center demand", "Tesla profit falls 40% in third quarter", "Oracle backlog rises 30% to $500 billion", "Nvidia Q3 revenue jumps 62%", "Tesla deliveries drop 10%"]) assert.equal(reportsMove(t), false, t);
  for (const t of ["Oracle backlog rises 30%; shares jump 9%", "Tesla deliveries fall 10%, stock slides", "Nvidia shares jump 6% after earnings"]) assert.equal(reportsMove(t), true, t);
});

// Bars: Mon Nov 30 .. Thu Dec 3 2026. The stock jumps 7% on Wed Dec 2.
const bars = [
  { t: "2026-11-27", c: 100 }, { t: "2026-11-30", c: 100 }, { t: "2026-12-01", c: 100 }, { t: "2026-12-02", c: 107 }, { t: "2026-12-03", c: 107 },
];
const stock = { _bars: bars, spot: 107 };
const spy = { _bars: bars.map((b) => ({ t: b.t, c: 500 })), spot: 500 };

test("move base: an article reporting a move reads from the close before that move", () => {
  // Published Wed 18:05 ET (23:05 UTC) after the 7% day: the old base is
  // Wed's close (no move); the reported-move base is Tue's close (+7%).
  const at = "2026-12-02T23:05:00Z";
  assert.equal(moveSince(at, stock, spy).stock, 0);
  assert.equal(moveSince(at, stock, spy, { fromPrior: true }).stock, 7);
  // Published Thu 07:00 ET, before the open: the move was Wed's session.
  assert.equal(moveSince("2026-12-03T12:00:00Z", stock, spy, { fromPrior: true }).stock, 7);
  // Published Wed 13:00 ET, during the session that moved.
  assert.equal(moveSince("2026-12-02T18:00:00Z", stock, spy, { fromPrior: true }).stock, 7);
  // eventMoveSince follows the title and the switch.
  const ev = { title: "CoreWeave Soars 7% as loan draws orders", at };
  assert.equal(eventMoveSince(ev, stock, spy, {}).stock, 7);
  assert.equal(eventMoveSince(ev, stock, spy, { EVENT_LABELS_V2: "0" }).stock, 0, "switch off: the old base");
  assert.equal(eventMoveSince({ title: "CoreWeave signs a deal", at }, stock, spy, {}).stock, 0, "no reported move: the old base");
});

test("priced in v2: one daily move per surprise point, floor 1.5%", () => {
  const ev = { surprise: 1 };
  assert.deepEqual(pricedCheck(ev, { stock: 7, spy: 0 }, 6, { v2: true }), { state: "yes", afterSpyPct: 7, needPct: 6 });
  assert.equal(pricedCheck(ev, { stock: 7, spy: 0 }, 6, { v2: false }).state, "partly", "the ne2 bar needed 9 points");
  assert.equal(pricedCheck(ev, { stock: 1, spy: 0 }, 0.8, { v2: true }).needPct, 1.5, "floor 1.5% for a quiet stock");
  assert.equal(pricedCheck({ surprise: -2 }, { stock: -3, spy: 0 }, 3, { v2: true }).state, "partly");
});

const REFS = { revenue: 100e9, marketCap: 1000e9 };
const base = { novelty: "new", horizon: "quarters", confidence: "high", priced: "no", role: "none", hits: "none", src: { kind: "headline", tier: "publication" }, at: "2026-12-03T15:00:00Z" };

test("impact v2: each rule only lowers a label", () => {
  // A quarters-long story with surprise 1 from one outlet: medium; backed by
  // a wire, a second outlet or a filing: high.
  const thin = { ...base, type: "regulatory", surprise: -1, title: "Senator warns on chip exports" };
  assert.equal(impactOf(thin, REFS, { v2: false }).level, "high");
  assert.equal(impactOf(thin, REFS, { v2: true }).level, "medium");
  assert.equal(impactOf({ ...thin, src: { kind: "headline", tier: "wire" } }, REFS, { v2: true }).level, "high");
  assert.equal(impactOf({ ...thin, src: { kind: "headline", tier: "publication", alsoIn: 2 } }, REFS, { v2: true }).level, "high");
  assert.equal(impactOf({ ...thin, src: { kind: "filing", tier: "official" } }, REFS, { v2: true }).level, "high");
  assert.equal(impactOf({ ...thin, confidence: "medium", src: { kind: "headline", tier: "wire" } }, REFS, { v2: true }).level, "medium", "a wire story read at medium confidence");
  // A major surprise stays high whatever the source.
  assert.equal(impactOf({ ...thin, surprise: -2 }, REFS, { v2: true }).level, "high");
  // Dollar figures.
  const big = { ...base, type: "contract", surprise: 1, horizon: "days", hits: "revenue", amountUsdM: 3000, title: "Wins $3B order" };
  assert.equal(impactOf(big, REFS, { v2: true }).level, "high", "3% of revenue from a real order");
  assert.equal(impactOf({ ...big, type: "analyst" }, REFS, { v2: true }).level, "medium", "an analyst's figure is not counted");
  assert.equal(impactOf({ ...big, title: "Could hit $1 trillion by 2032", period: "by 2032", type: "product" }, REFS, { v2: true }).level, "medium", "a target years out is not counted");
  assert.equal(impactOf({ ...big, hits: "cash", type: "deal", horizon: "days", amountUsdM: 15000 }, REFS, { v2: true }).level, "medium", "money the company chose to spend or raise (1.5% of market value)");
  assert.equal(impactOf({ ...big, hits: "cash", type: "deal", horizon: "days", amountUsdM: 15000 }, REFS, { v2: false }).level, "high", "the ne2 rules sized it high");
  assert.equal(impactOf({ ...big, hits: "cash", type: "legal", horizon: "days", surprise: -1, amountUsdM: 15000 }, REFS, { v2: true }).level, "high", "a fine is sized as before");
  // No direction: at most medium, unless a hard 8-K item.
  assert.equal(impactOf({ ...big, surprise: 0 }, REFS, { v2: true }).level, "medium");
  assert.equal(impactOf({ ...base, type: "legal", surprise: -2, hard: "restatement", src: { kind: "filing", tier: "official" } }, REFS, { v2: true }).level, "high");
  // Never raises: everything v2 marks high, v1 marked high too.
  for (const e of [thin, big, { ...thin, surprise: -2 }, { ...big, surprise: 0 }, { ...big, hits: "cash", type: "deal" }]) {
    if (impactOf(e, REFS, { v2: true }).level === "high") assert.equal(impactOf(e, REFS, { v2: false }).level, "high");
  }
});

test("relabel: an opinion headline keeps surprise -1..+1, at most medium, never reviewed; the stored row is unchanged", () => {
  const row = { ...base, sym: "MRVL", type: "guidance", surprise: 2, title: "Wall Street Is Missing the Bigger Picture on Marvell Technology's AI Surge", impact: "high", review: true };
  const out = relabelEvent(row, REFS, { v2: true });
  assert.equal(out.style, "opinion"); assert.equal(out.surprise, 1); assert.equal(out.surpriseRead, 2);
  assert.equal(out.impact, "medium"); assert.equal(out.review, false); assert.equal(out.labels, EVENT_LABELS_VERSION);
  assert.match(out.why[0], /Opinion or question headline/);
  assert.equal(row.surprise, 2, "not mutated"); assert.equal(row.impact, "high");
  assert.equal(relabelEvent(row, REFS, { v2: false }), row, "switch off: a row the v2 rules never touched comes back as stored");
  const back = relabelEvent(out, REFS, { v2: false });
  assert.equal(back.style, undefined); assert.equal(back.surprise, 2); assert.equal(back.impact, "high", "switch off: a v2-labeled row goes back to the ne2 label");
  assert.equal(relabelEvents([out], { refs: REFS, v2: false })[0].impact, "high");
  const list = relabelEvents([row], { refsOf: (s) => (s === "MRVL" ? REFS : null), v2: true });
  assert.equal(list[0].impact, "medium");
  // A filing is the company speaking: never styled.
  assert.equal(relabelEvent({ ...row, title: "Why we restated: 8-K item 4.02?", src: { kind: "filing", tier: "official" } }, REFS, { v2: true }).style, undefined);
});

test("readers: the engine gate, long news and the review list leave opinion out; an opinion piece never closes a trade", () => {
  const op = relabelEvent({ ...base, sym: "TGT", type: "regulatory", surprise: -1, title: "Can Target Stock Fall 30%?", at: "2026-12-03T11:30:14Z" }, REFS, { v2: true });
  assert.equal(op.impact, "medium");
  // Even if a stale label said high, the style keeps it off the gate.
  const forced = { ...op, impact: "high" };
  assert.deepEqual(engineEvents({ current: { TGT: [forced] }, nowIso: NOW }), {});
  assert.deepEqual(longEvents({ rows: [{ ...forced, at: "2026-11-20T12:00:00Z" }], nowIso: NOW }), {});
  assert.equal(reviewList({ current: { TGT: [op] }, nowIso: NOW }).count, 0);
  const guide = { ...base, type: "guidance", surprise: -2, confidence: "high", novelty: "new", src: { kind: "headline", tier: "wire" }, title: "x" };
  const trade = { long: true, option: true };
  assert.equal(killerFor(guide, trade, { stock: -5, spy: 0 }), "guide-cut");
  assert.equal(killerFor({ ...guide, style: "opinion" }, trade, { stock: -5, spy: 0 }), null);
  assert.equal(killerFor({ ...guide, style: "opinion", hard: "restatement" }, trade, null), "integrity", "a hard 8-K item still closes");
});

test("clean: a fresh read is labeled by v2 when the switch is on", () => {
  const headlines = [{ title: "Can Target Stock Fall 30%?", publishedAt: "2026-12-03T11:30:14Z", publisher: "Motley Fool", body: "long text" }];
  const raw = [{ type: "regulatory", novelty: "new", surprise: -2, horizon: "quarters", confidence: "high", priced: "no", role: "none", detail: "x", hits: "none", amountUsdM: 0, period: "", sourceTitle: "Can Target Stock Fall 30%?" }];
  const prev = process.env.EVENT_LABELS_V2;
  try {
    delete process.env.EVENT_LABELS_V2;
    const on = cleanNewsEvents(raw, { headlines, builtAtIso: NOW, refs: REFS }).events[0];
    assert.equal(on.style, "opinion"); assert.equal(on.surprise, -1); assert.equal(on.impact, "medium");
    process.env.EVENT_LABELS_V2 = "0";
    const off = cleanNewsEvents(raw, { headlines, builtAtIso: NOW, refs: REFS }).events[0];
    assert.equal(off.style, undefined); assert.equal(off.surprise, -2); assert.equal(off.impact, "high");
  } finally { if (prev === undefined) delete process.env.EVENT_LABELS_V2; else process.env.EVENT_LABELS_V2 = prev; }
});

// --- the answer key ------------------------------------------------------------------
const key = JSON.parse(readFileSync(resolve(here, "../research/events/label-answer-key.json"), "utf8"));
function eventOf(it) {
  return {
    type: it.type, novelty: "new", surprise: it.surprise, horizon: it.horizon, confidence: it.confidence, priced: "no", role: "none",
    hits: it.hits || "none", amountUsdM: it.amountUsdM || null, period: it.period || null, title: it.title,
    src: { kind: "headline", tier: it.tier || "publication", ...(it.alsoIn ? { alsoIn: it.alsoIn } : {}) }, at: "2026-12-03T15:00:00Z",
  };
}
function score(fn) {
  let tp = 0, fp = 0, fn_ = 0, tn = 0;
  const wrong = [];
  for (const it of key.items) {
    if (it.truth === "either") continue;
    const hi = fn(it) === "high";
    const truth = it.truth === "high";
    if (hi && truth) tp++; else if (hi && !truth) { fp++; wrong.push(`FP ${it.sym}: ${it.title.slice(0, 70)}`); }
    else if (!hi && truth) { fn_++; wrong.push(`FN ${it.sym}: ${it.title.slice(0, 70)}`); } else tn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : null;
  const recall = tp + fn_ ? tp / (tp + fn_) : null;
  return { tp, fp, fn: fn_, tn, precision, recall, accuracy: (tp + tn) / (tp + fp + fn_ + tn), wrong };
}

test("answer key: the assumed fields reproduce every high label the site showed", () => {
  for (const it of key.items) assert.equal(withImpact(eventOf(it), it.refs || null, { v2: false }).impact, "high", `${it.sym}: ${it.title}`);
});

test("answer key: v2 keeps every true high and is right on 80%+ of what it marks high", () => {
  const v1 = score((it) => withImpact(eventOf(it), it.refs || null, { v2: false }).impact);
  const v2 = score((it) => relabelEvent(eventOf(it), it.refs || null, { v2: true }).impact);
  const pct = (x) => (x == null ? "n/a" : Math.round(x * 100) + "%");
  console.log(`   answer key (${key.items.length} items, ${key.items.filter((i) => i.truth === "either").length} either): ne2 rules precision ${pct(v1.precision)}, accuracy ${pct(v1.accuracy)}; v2 precision ${pct(v2.precision)}, recall ${pct(v2.recall)}, accuracy ${pct(v2.accuracy)}`);
  for (const w of v2.wrong) console.log(`   v2 miss: ${w}`);
  assert.equal(v2.recall, 1, "no true high lost");
  assert.ok(v2.precision >= 0.8, `precision ${v2.precision}`);
  const opinions = key.items.filter((it) => headlineStyle(it.title) === "opinion");
  assert.ok(opinions.length >= 14, `opinion items caught: ${opinions.length}`);
});

console.log(`event-labels-smoke: ${passed} passed`);
// Event desk build B rides the same run.
await import("./event-second-check-smoke.mjs");
// Event desk build C too.
await import("./event-desk-smoke.mjs");
// Event desk build D: defined-risk suggestions, the log and its scoring.
await import("./event-suggest-smoke.mjs");
