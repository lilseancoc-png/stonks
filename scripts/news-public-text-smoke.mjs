// Who is sent the text of the news read, and the check that holds back facts only Alpaca reports (2026-12-22, lib/news-public-text.mjs):
//   node scripts/news-public-text-smoke.mjs   (also run by news-pipeline-smoke)
// Made-up sources and sentences; no network, no AI. The wiring in the real
// read is tested by news-read-inputs-smoke.
import assert from "node:assert/strict";
import { textCorpus, heldBackReason, splitPublicText, readCorpus, keepPublic, ownerNotes, newsStoriesInText, NOTHING_PUBLIC, OWNER_NOTE_MAX } from "../lib/news-public-text.mjs";
import { publicDataPayload } from "../lib/public-data-policy.mjs";
import { factCheckBlock, annotateCall, dropStaleSentences } from "../lib/news-facts.mjs";

let passed = 0;
const ok = (name, fn) => { try { fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err.stack || err}`); process.exitCode = 1; } };

const CASES = [{
  about: "NVDA NVIDIA Corporation",
  publicTexts: ["Weekly Market Recap: tech slides.", "Nvidia halts some China shipments after export curbs. The company paused deliveries of H20 chips.", "Nvidia CEO Jensen Huang resigned as chief executive.", "Nvidia expands Arizona output with TSMC.",
    "Ticker: NVDA NVIDIA Corporation. Profit margin 55%. Revenue growth 62% YoY. Forward P/E 28. Free cash flow $77B. Next earnings Feb 24.", "Earnings call lines: guidance raised to $65 billion; data center revenue up 66%."],
  privateTexts: ["Nvidia reinstates Jensen Huang as CEO after board review. Huang is back as chief executive. The board approved new pay terms worth $50 million.", "Luria sees up to 20% of Nvidia revenue at risk from China halt. DA Davidson analyst Gil Luria said $11.05B of $115.8B is tied to customers headquartered in China.",
    "Commerce Department widens probe into Nvidia deliveries through Taiwan. Investigators are reviewing server resellers in Singapore.", "Nvidia delays 10-Q filing. The company told the SEC it needs more time to finish its review."],
  hold: ["Jensen Huang has been reinstated as CEO.", "Huang has returned to run the company after the board finished its review.", "Up to 20% of revenue could be at risk from the China halt.", "One analyst, Gil Luria, sees a large hit from China.", "About $11 billion of sales is tied to customers based in China.",
    "The Commerce Department is widening its investigation into deliveries through Taiwan.", "Regulators are also looking at resellers in Singapore.", "The quarterly filing is late while a review is finished."],
  keep: ["Nvidia halted some China shipments after new export curbs, which puts part of its sales in doubt.", "The company paused deliveries of its H20 chips to China.", "Data center revenue rose 66% and guidance was raised to $65 billion on the last call.", "Since the last read, the export limits have turned from a risk into a halt in some shipments.",
    "Profit margin of 55% is best in class for the sector.", "Next earnings are due February 24.", "Nothing material has changed since the last read.", "Its valuation leaves little room for error if AI spending slows."],
}, {
  about: "LLY Eli Lilly and Company",
  publicTexts: ["Lilly to build $6 billion plant in Alabama.", "Novo Nordisk cuts Wegovy price for cash payers.", "FDA decision on orforglipron expected in early 2027.", "Ticker: LLY Eli Lilly. Profit margin 31%. Forward P/E 33. Next earnings Feb 4.", "Earnings call lines: guidance raised to $63.5 billion; Zepbound supply no longer constrained."],
  privateTexts: ["Eli Lilly's retatrutide cut body weight 24% in a late-stage trial, but 11% of patients dropped out over side effects.", "Express Scripts to drop Zepbound from its largest formulary in July, favouring Wegovy.", "Lilly CFO Lucas Montarce to leave in March; the company began a search for a successor.", "Leerink downgrades Lilly to market perform, cites pricing pressure."],
  hold: ["A late-stage trial of retatrutide showed 24% weight loss.", "Zepbound will lose its spot on Express Scripts' biggest drug list this summer.", "Its CFO is stepping down in the spring.", "Leerink no longer rates the stock a buy."],
  keep: ["The company plans a $6 billion plant in Alabama.", "Novo Nordisk cut the price of Wegovy for patients who pay cash, which raises pricing pressure across the group.", "An FDA decision on orforglipron is expected in early 2027.", "At 33 times forward earnings, much of the growth is priced in.", "Patients and insurers are pushing back on drug prices."],
}, {
  about: "CRM Salesforce Inc",
  publicTexts: ["Salesforce rolls out new Agentforce pricing.", "Software stocks fall as AI fears return.", "Salesforce shares drop 4% with peers.", "Ticker: CRM Salesforce. Profit margin 17%. Revenue growth 9% YoY. Next earnings Feb 25.", "Earnings call lines: guidance raised to $41.5 billion; $50 billion buyback in place."],
  privateTexts: ["Salesforce to cut about 1,000 jobs in January, people familiar say.", "Salesforce in talks to buy data startup Hex for $2.5 billion.", "Starboard adds to Salesforce stake and pushes for wider margins.", "EU opens antitrust probe of Slack bundling at Salesforce."],
  hold: ["About 1,000 staff are to lose their jobs next month.", "Layoffs are planned for January.", "A deal worth $2.5 billion is being discussed.", "Starboard is pressing for wider margins.", "Brussels has opened an antitrust case."],
  keep: ["Salesforce changed how it prices Agentforce.", "Shares fell 4% along with other software names.", "Guidance was raised to $41.5 billion and a $50 billion buyback supports the stock.", "The next report on February 25 will show whether the new pricing works.", "Peers fell for the same reason, so the drop says little about the company itself."],
}];
ok("sentences: what only a stored story reports is held back, the rest stays", () => {
  for (const c of CASES) {
    const corpus = textCorpus(c);
    for (const s of c.hold) assert.ok(heldBackReason(s, corpus), `should be held back: ${s}`);
    for (const s of c.keep) assert.equal(heldBackReason(s, corpus), null, `should stay: ${s}`);
    // The same sentences with nothing Owner-only in the read: nothing to hold.
    const open = textCorpus({ ...c, privateTexts: [] });
    for (const s of c.hold) assert.equal(heldBackReason(s, open), null);
    // And with every story public too.
    const both = textCorpus({ ...c, publicTexts: [...c.publicTexts, ...c.privateTexts] });
    for (const s of c.hold) assert.equal(heldBackReason(s, both), null, `public as well: ${s}`);
  }
});

ok("text: a sentence that leans on a held-back one goes with it", () => {
  const corpus = textCorpus(CASES[0]);
  const r = splitPublicText("Nvidia halted some China shipments. Jensen Huang has been reinstated as CEO. That removes the leadership worry. Next earnings are due February 24.", corpus);
  assert.equal(r.text, "Nvidia halted some China shipments. Next earnings are due February 24."); assert.equal(r.held.length, 2);
  assert.equal(splitPublicText("", corpus).text, "");
});

const row = (title, body, extra = {}) => ({ title, body, publisher: "Reuters", publishedAt: "2026-12-22T12:00:00Z", link: "https://a/1", ...extra });
ok("the read's inputs: public rows count with their own text, stored ones and their corrections do not", () => {
  const corr = [{ fact: "Huang resigned as CEO", now: "Jensen Huang was reinstated as CEO", by: { title: "x", at: "2026-12-20T00:00:00Z", stored: true } }, { fact: "Guidance was $60 billion", now: "Guidance is $65 billion", by: { title: "y", at: "2026-12-20T00:00:00Z" } }];
  const corpus = readCorpus({ about: "NVDA NVIDIA", headlines: [row("Nvidia halts shipments", "Shipments worth $900 million are on hold.", { storedBody: true, own: { body: "Short." } }), row("Nvidia board meets in Reno", "A stored text.", { stored: true })], publicRows: [row("Nvidia opens a Phoenix lab", "")], context: ["Profit margin 55%"], check: { items: [{ title: "Nvidia widens recall to 40,000 boards", text: "" }] }, corrections: corr });
  assert.equal(heldBackReason("Nvidia halted shipments.", corpus), null, "the public headline stands");
  for (const s of ["Shipments worth $900 million are on hold.", "The board met in Reno.", "It recalled 40,000 boards.", "Huang was reinstated."]) assert.ok(heldBackReason(s, corpus), s);
  for (const s of ["Its Phoenix lab is open.", "Guidance stands at $65 billion.", "The margin is 55%."]) assert.equal(heldBackReason(s, corpus), null, s);
  // The message tells the read which corrections are Owner-only.
  const block = factCheckBlock(null, corr, { markOwner: true }); assert.match(block, /reinstated as CEO \(2026-12-20, owner-only\)/); assert.match(block, /\$65 billion \(2026-12-20\)/); assert.doesNotMatch(factCheckBlock(null, corr), /owner-only/);
  assert.match(annotateCall({ publishedAt: "2026-11-01T00:00:00Z", lines: ["Huang resigned as CEO"] }, [{ ...corr[0], subject: "leadership" }], { markOwner: true }).lines[0], /no longer true, owner-only: /);
});

ok("the fields: paragraph, fundamentals and note; never empty, never a leftover", () => {
  const corpus = textCorpus(CASES[0]);
  const judgment = { verdict: "strong", summary: "Margins are wide.", earningsRecap: "", positives: ["Profit margin of 55%."], negatives: ["Forward P/E of 28.", "Up to 20% of revenue is at risk in China."] };
  const r = keepPublic({ paragraph: "Jensen Huang has been reinstated as CEO.", ownerNote: "Jensen Huang has been reinstated as CEO after a board review.", judgment }, corpus);
  assert.equal(r.paragraph, NOTHING_PUBLIC); assert.deepEqual(r.judgment.negatives, ["Forward P/E of 28."]); assert.equal(r.judgment.verdict, "strong"); assert.equal(judgment.negatives.length, 2, "the input is not changed");
  assert.equal(r.ownerNote, "Jensen Huang has been reinstated as CEO after a board review. Up to 20% of revenue is at risk in China.", "told once"); assert.equal(r.held, 2);
  assert.deepEqual(keepPublic({}, corpus), { paragraph: "", judgment: null, ownerNote: "", held: 0 });
  assert.ok(keepPublic({ ownerNote: "word ".repeat(400) }, corpus).ownerNote.length <= OWNER_NOTE_MAX);
  const c = { subject: "leadership", fact: "Jensen Huang resigned as CEO", now: "Jensen Huang was reinstated as CEO" };
  assert.equal(dropStaleSentences("Jensen Huang resigned as CEO.", [c]).dropped, 0); assert.deepEqual(dropStaleSentences("Jensen Huang resigned as CEO.", [c], { mayEmpty: true }), { text: "", dropped: 1 });
});

ok("notes for the Owner file: current reads only; holding facts back is off by default", () => {
  const now = Date.parse("2026-12-22T20:00:00Z"), at = (d) => new Date(now - d * 86400000).toISOString();
  const notes = ownerNotes({ NVDA: { ownerNote: "a", news: { builtAt: at(0), sentiment: "bearish" } }, AMD: { ownerNote: "b", news: { builtAt: at(5) } }, MU: { news: { builtAt: at(0) } }, TSM: null }, { nowMs: now });
  assert.deepEqual(notes, { NVDA: { text: "a", at: at(0), tone: "bearish" } }); assert.deepEqual(ownerNotes(null), {});
  assert.ok(newsStoriesInText({}) && newsStoriesInText({ NEWS_STORIES_IN_TEXT: "1" }) && !newsStoriesInText({ NEWS_STORIES_IN_TEXT: "0" }));
});

// The default rests on this: if it ever fails, the paragraph has become public
// and NEWS_STORIES_IN_TEXT must default to off before that ships.
ok("a signed-out visitor is never sent the text the read writes", () => {
  const file = { symbol: "NVDA", spot: 1, news: { paragraph: "ONLY-ALPACA", sentiment: "bearish", headlines: [{ title: "x" }] }, catalysts: [{ title: "ONLY-ALPACA" }], fundamentals: { forwardPE: 30, judgment: { summary: "ONLY-ALPACA" } }, valuation: { judgment: { summary: "ONLY-ALPACA" } } };
  const sent = publicDataPayload("NVDA.json", file);
  assert.equal(sent.spot, 1); assert.equal(sent.fundamentals.forwardPE, 30); assert.doesNotMatch(JSON.stringify(sent), /ONLY-ALPACA|bearish/);
  assert.equal(file.news.paragraph, "ONLY-ALPACA", "the Owner's copy keeps it");
});
console.log(`news-public-text-smoke: ${passed} passed${process.exitCode ? " (with failures)" : ""}`);
