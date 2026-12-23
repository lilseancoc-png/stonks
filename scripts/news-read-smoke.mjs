// Smoke test for the news-read pack of 2026-12-22 (docs/news-pipeline.md):
// after-close call timing (lib/news-events.mjs), press-release text for the
// read (lib/filing-release-text.mjs), the read's own score
// (lib/news-read-score.mjs) and the good-news close for puts
// (lib/news-positions.mjs). No network, no AI, synthetic data only.
// Run: node scripts/news-read-smoke.mjs (news-pipeline-smoke runs it too)

import assert from "node:assert/strict";
import { afterCloseIso, callSessionOf, callChangesFor, eventInputsBlock, eventInputsKey, moveSince } from "../lib/news-events.mjs";
import { createReleaseReader, filingTextEnabled, isTableRow, releaseDocs, releaseStatsLine, trimItemText, trimRelease, wantsReleaseText, RELEASE_LIMITS } from "../lib/filing-release-text.mjs";
import { agreement, bigMoveVerdict, markEventText, newsReadEvidenceTest, newsReadScoreEnabled, onePerOutcome, reactionBase, scoreNewsReads, scoredRows, wilson } from "../lib/news-read-score.mjs";
import { checkNewsPositions, engineTrade, killerFor, newsPositionPutsEnabled, newsPositionSummary, newsPutRuleVersion, tradeIsHedge, topPickTrade, NEWS_POSITION_RULES, NEWS_PUT_VERSION } from "../lib/news-positions.mjs";
import { betaBefore } from "../lib/grade-research.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`not ok - ${name}\n${err?.stack || err}`); process.exitCode = 1; }
}

// --- 1. after-close calls ---------------------------------------------------------

const brief = (callDate) => ({ callDate, quarter: "Q3", summary: { epsVerdict: "miss", guidance: [{ metric: "Revenue", change: "Lowered", period: "FY26" }] }, prior: { epsVerdict: "beat" } });

await test("an after-close call is dated just after that day's close, winter and summer", () => {
  assert.equal(afterCloseIso("2026-12-02"), "2026-12-02T21:05:00Z");
  assert.equal(afterCloseIso("2026-07-02"), "2026-07-02T20:05:00Z");
  assert.equal(afterCloseIso("2026-11-02"), "2026-11-02T21:05:00Z", "the first Monday after the clocks go back");
  const now = Date.parse("2026-12-03T15:00:00Z");
  const bars = [{ t: "2026-12-01", c: 100 }, { t: "2026-12-02", c: 110 }];
  const spot = { spot: 99, _bars: bars };
  const pm = callChangesFor(brief("2026-12-02"), now, { session: "PM" });
  assert.equal(pm.callDate, "2026-12-02"); assert.equal(pm.session, "PM");
  assert.equal(moveSince(pm.publishedAt, spot).stock, -10, "the rise before the report is not part of the reaction");
  for (const session of ["AM", null, "TBD"]) assert.equal(moveSince(callChangesFor(brief("2026-12-02"), now, { session }).publishedAt, spot).stock, -1, `${session}: from the close before the call day`);
  assert.equal(callChangesFor(brief("2026-12-02"), now).publishedAt, "2026-12-02T12:00:00Z", "no session: as before");
  // Same inputs, same cache key: the new stamp re-reads nothing.
  assert.equal(eventInputsKey({ call: pm }), eventInputsKey({ call: callChangesFor(brief("2026-12-02"), now) }));
});

await test("the session comes from the stored report, then the results filing's own time", () => {
  const events = [{ date: "2026-12-02", session: "PM" }, { date: "2026-09-02", session: "AM" }];
  assert.equal(callSessionOf("2026-12-02", { events }), "PM");
  assert.equal(callSessionOf("2026-09-02", { events }), "AM");
  // Reported after the close on the 2nd, call on the morning of the 3rd: midday of the 3rd is already right.
  assert.equal(callSessionOf("2026-12-03", { events }), null);
  const filing = (publishedAt, items = ["2.02", "9.01"]) => ({ publishedAt, items });
  assert.equal(callSessionOf("2026-12-02", { events: [{ date: "2026-12-02", session: "TBD" }], filings: [filing("2026-12-02T21:06:00Z")] }), "PM");
  assert.equal(callSessionOf("2026-12-02", { filings: [filing("2026-12-02T12:01:00Z")] }), "AM");
  assert.equal(callSessionOf("2026-12-02", { filings: [filing("2026-12-02T21:06:00Z", ["5.02"])] }), null, "only a results filing says when results came out");
  assert.equal(callSessionOf("2026-12-02", { filings: [filing("2026-12-01T21:06:00Z")] }), null);
  assert.equal(callSessionOf(null), null);
});

// --- 2. press-release text --------------------------------------------------------

const ACC = "0001234567-26-000099";
const BASE = "https://www.sec.gov/Archives/edgar/data/1234567/000123456726000099/";
const filing = (over = {}) => ({ title: "Acme files an 8-K: Results of operations (Item 2.02)", publishedAt: "2026-12-02T21:06:00Z", items: ["2.02", "9.01"], accession: ACC, link: BASE + "acme-8k.htm", ...over });
const row = (n, desc, file, type) => `<tr><td>${n}</td><td>${desc}</td><td><a href="/Archives/edgar/data/1234567/000123456726000099/${file}">${file}</a></td><td>${type}</td><td>12345</td></tr>`;
const indexHtml = `<table><tr><th>Seq</th></tr>${row(1, "8-K", "acme-8k.htm", "8-K")}${row(2, "CFO COMMENTARY", "ex992.htm", "EX-99.2")}${row(3, "PRESS RELEASE", "ex991.htm", "EX-99.1")}${row(4, "LOGO", "logo.jpg", "GRAPHIC")}</table>`;
const long = Array.from({ length: 40 }, (_, i) => `<p>Segment ${i + 1} sold more of its line this quarter than a year ago as customers in that region came back, the company said.</p>`).join("");
const releaseHtml = `<html><body><p>Exhibit 99.1</p><p>FOR IMMEDIATE RELEASE</p><p>Acme Reports Third Quarter Results</p><p>Revenue was $4.1&#160;billion, up 12% from a year ago.</p><p>Investor Contact: ir@acme.example</p>${long}
<table><tr><td>Revenue</td><td>4,100</td><td>3,660</td><td>12,300</td><td>11,010</td></tr></table>
<p>Fourth Quarter Outlook</p><p>Acme expects revenue of $3.6 billion, below its earlier view of $4.0 billion.</p>
<p>Cautionary Note Regarding Forward-Looking Statements</p><p>This release contains statements about the future.</p><p>Condensed Consolidated Balance Sheets</p></body></html>`;
const itemHtml = `<html><body><p>UNITED STATES SECURITIES AND EXCHANGE COMMISSION</p><p>Item 5.02 Departure of Directors or Certain Officers.</p><p>On December 1, 2026, Pat Roe told the board of Acme Corp. of a decision to step down as chief financial officer on January 15, 2027. The decision was not the result of any disagreement with the company on any matter. Sam Doe, the controller, will serve in the interim while a search is under way.</p><p>Item 9.01 Financial Statements and Exhibits.</p><p>104 Cover page</p><p>SIGNATURES</p><p>Pursuant to the requirements of the Act</p></body></html>`;
const server = (pages, log = []) => async (url) => {
  log.push(url.replace(BASE, ""));
  const v = pages[url.replace(BASE, "")];
  if (typeof v === "number") return { ok: false, status: v, url, headers: new Map(), text: async () => "" };
  if (v == null) return { ok: false, status: 404, url, headers: new Map(), text: async () => "" };
  return { ok: true, status: 200, url, headers: new Map(), text: async () => v };
};
const reader = (pages, log, limits = {}) => createReleaseReader({ fetchImpl: server(pages, log), sleep: async () => {}, limits });

await test("the press release is found in the filing's index, trimmed to the lead and the outlook", async () => {
  const log = [];
  const r = reader({ [`${ACC}-index.htm`]: indexHtml, "ex991.htm": releaseHtml }, log);
  const { filings, kept } = await r.attach([filing()]);
  const f = filings[0];
  assert.deepEqual(log, [`${ACC}-index.htm`, "ex991.htm"], "99.1 before 99.2, no other download");
  assert.equal(f.textKind, "release");
  assert.match(f.text, /^Acme Reports Third Quarter Results\nRevenue was \$4\.1 billion, up 12%/);
  assert.match(f.text, /\[\.\.\.\]\nFourth Quarter Outlook\nAcme expects revenue of \$3\.6 billion/, "the outlook past the lead is kept");
  assert.doesNotMatch(f.text, /Cautionary|about the future|Balance Sheets|3,660|IMMEDIATE/);
  assert.match(f.text, /Segment 9 /, "a contact line near the top does not end the story");
  assert.ok(f.text.length <= RELEASE_LIMITS.results + 20, String(f.text.length));
  // Title, date and link are untouched (events match filings by title).
  for (const k of ["title", "publishedAt", "link", "accession"]) assert.equal(f[k], filing()[k]);
  assert.equal(kept[ACC].text, f.text);
  // The next build reads the kept text and downloads nothing.
  const log2 = [];
  const again = await reader({}, log2).attach([filing()], kept);
  assert.equal(again.filings[0].text, f.text); assert.equal(log2.length, 0);
});

await test("a filing with no exhibit gives its own item text; nothing usable is asked for once", async () => {
  const noEx = `<table>${row(1, "8-K", "acme-8k.htm", "8-K")}</table>`;
  const f5 = filing({ items: ["5.02", "9.01"], title: "Acme files an 8-K: Director or officer change (Item 5.02)" });
  const a = await reader({ [`${ACC}-index.htm`]: noEx, "acme-8k.htm": itemHtml }).attach([f5]);
  assert.equal(a.filings[0].textKind, "item");
  assert.match(a.filings[0].text, /^Item 5\.02 Departure[\s\S]*step down as chief financial officer/);
  assert.doesNotMatch(a.filings[0].text, /SECURITIES AND EXCHANGE|Cover page|Pursuant/);
  const b = await reader({ [`${ACC}-index.htm`]: noEx, "acme-8k.htm": "<p>Item 7.01 Reg FD</p><p>See slides.</p>" }).attach([filing({ items: ["7.01"] })]);
  assert.equal(b.filings[0].text, undefined); assert.equal(b.kept[ACC].text, "");
  const log = [];
  await reader({}, log).attach([filing({ items: ["7.01"] })], b.kept);
  assert.equal(log.length, 0, "an empty answer is remembered");
});

await test("a failed, slow or refused download leaves the filing line alone and is tried again", async () => {
  const r = reader({ [`${ACC}-index.htm`]: 503 });
  const a = await r.attach([filing()]);
  assert.equal(a.filings[0].text, undefined); assert.deepEqual(a.kept, {}); assert.equal(r.stats.failed, 1);
  const log = [];
  const limited = reader({ [`${ACC}-index.htm`]: 429 }, log);
  await limited.attach([filing()]); await limited.attach([filing({ accession: "0001234567-26-000100", link: BASE + "acme-8k.htm" })]);
  assert.equal(log.length, 1, "after a rate refusal nothing else is asked this build");
  const slow = createReleaseReader({ fetchImpl: () => new Promise(() => {}), sleep: async () => {}, limits: { waitMs: 20 } });
  const s = await slow.attach([filing()]);
  assert.equal(s.filings[0].text, undefined); assert.deepEqual(s.kept, {}); assert.equal(slow.stats.late, 1);
  const elsewhere = createReleaseReader({ fetchImpl: async () => ({ ok: true, url: "https://example.com/x", headers: new Map(), text: async () => releaseHtml }), sleep: async () => {} });
  assert.equal((await elsewhere.attach([filing()])).filings[0].text, undefined, "only www.sec.gov answers count");
  assert.match(releaseStatsLine(r.stats), /1 filing\(s\), 0 kept from an earlier build, 0 read .* 1 missed \(SEC HTTP 503\)/);
  assert.deepEqual(await r.attach([]), { filings: [], kept: {} });
});

await test("two filings a stock at most; other item types and odd links are never asked for", async () => {
  assert.ok(wantsReleaseText(filing())); assert.ok(!wantsReleaseText(filing({ items: ["2.03", "9.01"] })));
  assert.ok(!wantsReleaseText(filing({ link: "https://example.com/Archives/edgar/data/1/1/x.htm" }))); assert.ok(!wantsReleaseText(filing({ accession: null })));
  const accs = [1, 2, 3].map((n) => `0001234567-26-00010${n}`);
  const pages = Object.fromEntries(accs.map((a) => [`${a}-index.htm`, indexHtml])); pages["ex991.htm"] = releaseHtml;
  const fetchImpl = async (url) => ({ ok: true, status: 200, url, headers: new Map(), text: async () => (/index/.test(url) ? indexHtml : releaseHtml) });
  const out = await createReleaseReader({ fetchImpl, sleep: async () => {} }).attach(accs.map((a) => filing({ accession: a })));
  assert.deepEqual(out.filings.map((f) => !!f.text), [true, true, false]);
});

await test("trimming helpers", () => {
  assert.deepEqual(releaseDocs([{ type: "EX-99.2", file: "b.htm" }, { type: "EX-10.1", file: "c.htm" }, { type: "EX-99.1", file: "a.pdf" }, { type: "EX-99.01", file: "a.htm" }]).map((r) => r.file), ["a.htm", "b.htm"]);
  assert.ok(isTableRow("Total revenue 4,100 3,660 12,300 11,010")); assert.ok(!isTableRow("Revenue was $4.1 billion, up 12% from $3.66 billion a year ago."));
  assert.equal(trimItemText(["no items here"]), "");
  assert.ok(trimRelease(Array(80).fill("A sentence about the business that is long enough to count here.")).length <= RELEASE_LIMITS.other);
});

// The shapes real results releases came in (55 recent filings, 2026-12-22).
await test("a results release keeps its headline and its guidance", () => {
  const talk = Array(50).fill("The company described its products and its customers at some length in this paragraph.");
  const out = trimRelease([
    "EXHIBIT 99.1", "Contacts:", "Pat Example", "Investor Relations", "ir@example.com", "(408) 555-0199",
    "ACME CORP. REPORTS RECORD RESULTS FOR THE FIRST QUARTER", "Revenue of $63.6 billion, up 366% from a year ago",
    ...talk, "“Results came in above the high end of our guidance, up 40%,” said the chief executive.",
    "Total revenue 63,610 54,230 13,640 361,000", "Business Outlook", "The following table gives guidance for the second quarter:",
    "Revenue $68.0 billion ± $1.5 billion $68.0 billion", "Conference Call", "The webcast starts at 2:30 p.m.", "About Acme Corp, Inc.", "Acme makes things.",
  ], { results: true }).split("\n");
  assert.equal(out[0], "ACME CORP. REPORTS RECORD RESULTS FOR THE FIRST QUARTER", "the contact block above the headline is dropped");
  const at = out.indexOf("[...]");
  assert.deepEqual(out.slice(at + 1), ["Business Outlook", "The following table gives guidance for the second quarter:", "Revenue $68.0 billion ± $1.5 billion $68.0 billion"], "the section, not the passing mention, its table row kept, the call notice and the small print dropped");
  assert.ok(!out.some((l) => /63,610|@|555/.test(l)));
  assert.ok(out.join("\n").length <= RELEASE_LIMITS.results);
  // No section: the sentence that states it, even inside the call notice.
  const pulled = trimRelease(["Acme Announces First Quarter Results", ...talk, "Acme will not host a conference call and is withdrawing its previously issued financial guidance."], { results: true });
  assert.match(pulled, /withdrawing its previously issued financial guidance\.$/);
  // Neither: the lead alone.
  assert.ok(!trimRelease(["Acme Announces First Quarter Results", ...talk], { results: true }).includes("[...]"));
});

await test("the text sits under its filing line and never in the cache key", () => {
  const plain = { filings: [filing(), filing({ accession: "0001234567-26-000098", title: "Acme files an 8-K: Other events (Item 8.01)" })], call: null };
  const withText = { ...plain, filings: [{ ...plain.filings[0], text: "Line one\nLine two", textKind: "release" }, plain.filings[1]] };
  assert.equal(eventInputsKey(withText), eventInputsKey(plain));
  const block = eventInputsBlock(withText);
  assert.match(block, /1\. \[2026-12-02T21:06:00Z\] Acme files an 8-K: Results of operations \(Item 2\.02\)\n     Its press release, trimmed \(quote the filing line above as the source\):\n     \| Line one\n     \| Line two\n  2\. /);
  assert.equal(eventInputsBlock(plain).includes("press release"), false, "no text: the block reads as before");
  assert.equal(filingTextEnabled({}), true); assert.equal(filingTextEnabled({ NEWS_FILING_TEXT: "0" }), false);
});

// --- 3. the read's score ------------------------------------------------------------

// 40 stocks and SPY over 60 weekdays; `shock(sym, i)` is that day's own move (%).
function market(shock = () => 0) {
  const dates = [];
  for (let t = Date.parse("2026-10-01T12:00:00Z"); dates.length < 60; t += 86400000) { const d = new Date(t).getUTCDay(); if (d && d < 6) dates.push(new Date(t).toISOString().slice(0, 10)); }
  const out = {};
  for (let k = 0; k <= 40; k++) {
    const sym = k ? `S${k}` : "SPY";
    let c = 100;
    const closes = dates.map((_, i) => (c *= 1 + (0.4 * Math.sin(i * 1.7) + (k ? 0.3 * Math.sin(i * 2.3 + k) : 0) + (k ? shock(sym, i) : 0)) / 100));
    out[sym] = { dates, closes, index: new Map(dates.map((d, i) => [d, i])) };
  }
  return out;
}
const sectors = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S${i + 1}`, i % 2 ? "Tech" : "Health"]));
const ev = (sym, at, surprise, over = {}) => ({ id: `${sym}|${at}|${over.title || "x"}`, sym, seen: at.slice(0, 10), seenAt: at, at, type: "contract", novelty: "new", surprise, confidence: "high", impact: "high", title: `${sym} news`, src: { kind: "headline", tier: "wire", text: true }, ...over });

await test("the reaction is measured from the close the story could not have moved", () => {
  const series = market(), d = series.SPY.dates, i = d.indexOf("2026-11-04");
  assert.ok(i > 0);
  const base = (at, over) => reactionBase(ev("S1", at, 1, over), series)?.base;
  assert.equal(base("2026-11-04T14:00:00Z"), d[i - 1], "09:00 ET: that day reacts");
  assert.equal(base("2026-11-04T21:30:00Z"), d[i], "16:30 ET: the next day reacts");
  assert.equal(base("2026-11-07T15:00:00Z"), "2026-11-06", "a Saturday story: from Friday's close");
  assert.equal(base("2026-11-04T17:00:00Z", { title: "S1 shares jump 8% on contract win" }), d[i - 1]);
  assert.equal(base("2026-11-04T14:00:00Z", { title: "S1 shares jump 8% on contract win" }), d[i - 2], "before the open it reports the day before's move");
  const call = ev("S1", "2026-11-04T12:00:00Z", 1, { src: { kind: "call", tier: "official" } });
  assert.equal(reactionBase(call, series).base, d[i - 1]);
  assert.equal(reactionBase(call, series, { sessionOf: () => "PM" }).base, d[i], "a call logged at midday whose report came after the close");
  assert.equal(reactionBase(ev("NONE", "2026-11-04T14:00:00Z", 1), series), null);
});

await test("agreement: right and wrong calls, one outcome once, repeats and industry stories left out", () => {
  // S1 jumps 6% on 11-04, S2 falls 6%; S3 has no move of its own.
  const series0 = market(), i = series0.SPY.dates.indexOf("2026-11-04");
  const series = market((s, k) => (k === i ? { S1: 6, S2: -6 }[s] || 0 : 0));
  const at = "2026-11-04T13:00:00Z", late = "2026-11-04T20:00:00Z";
  const rows = [
    ev("S1", at, 1, { title: "a" }), ev("S1", at, 2, { title: "b", type: "guidance" }), ev("S1", at, -1, { title: "c", type: "legal" }),
    ev("S2", at, 1, { title: "d", seenAt: late }),
    ev("S3", at, 1, { novelty: "repeat" }), ev("S4", at, 1, { type: "macro" }), ev("S5", at, 1, { offTopic: true }), ev("S6", at, 0), ev("S7", at, 1, { superseded: "s" }),
  ];
  const list = scoredRows(rows, { series, sectors });
  assert.deepEqual(list.map((x) => x.row.title).sort(), ["a", "b", "c", "d"]);
  assert.equal(onePerOutcome(list).length, 2, "three S1 stories are one outcome");
  const a = agreement(list);
  assert.equal(a.n, 2); assert.equal(a.right, 1); assert.equal(a.rate, 0.5); assert.equal(a.status, "collecting");
  assert.equal(a.clear.n, 2); assert.ok(a.chance > 0.2 && a.chance < 0.8);
  assert.deepEqual(list.filter((x) => x.blind).map((x) => x.row.title), ["a", "b", "c"], "15:00 ET is after the reaction began");
  const s1 = list.find((x) => x.row.title === "b");
  assert.ok(s1.d2 > 5 && s1.d2 < 7, `the market and sector are out: ${s1.d2}`);
  // Too recent to have two sessions: not scored yet.
  assert.equal(scoredRows([ev("S1", series.SPY.dates.at(-1) + "T14:00:00Z", 1)], { series, sectors }).length, 0);
});

await test("agreement is judged against chance with enough outcomes", () => {
  const mk = (n, right, chance = 0.5) => Array.from({ length: n }, (_, k) => ({ sym: `X${k}`, base: "d", sign: 1, d2: k < right ? 2 : -2, d1: 1, vol: 1, chance, row: { surprise: 1, confidence: "high", id: String(k), seenAt: "" } }));
  assert.equal(agreement(mk(29, 29)).status, "collecting");
  assert.equal(agreement(mk(100, 70)).status, "better than chance");
  assert.equal(agreement(mk(100, 55)).status, "no better than chance");
  assert.equal(agreement(mk(100, 30)).status, "worse than chance");
  assert.equal(agreement(mk(100, 70, 0.68)).status, "no better than chance", "a rising tape is not skill");
  const [lo, hi] = wilson(70, 100); assert.ok(Math.abs(lo - 0.604) < 0.002 && Math.abs(hi - 0.781) < 0.002);
  assert.deepEqual(agreement([]), { n: 0, status: "waiting" });
});

await test("big moves: caught, underrated, backwards, no direction, skipped; the day's headlines are kept", () => {
  assert.equal(bigMoveVerdict([], 1), "skipped");
  assert.equal(bigMoveVerdict([{ surprise: 1, confidence: "medium", impact: "medium" }], 1), "caught");
  assert.equal(bigMoveVerdict([{ surprise: 1, confidence: "low", impact: "low" }], 1), "underrated");
  assert.equal(bigMoveVerdict([{ surprise: 1, confidence: "high", impact: "low" }], 1), "underrated");
  assert.equal(bigMoveVerdict([{ surprise: -1, confidence: "high", impact: "high" }], 1), "backwards");
  assert.equal(bigMoveVerdict([{ surprise: 0, confidence: "high", impact: "medium" }], 1), "no-direction");
  const n = market().SPY.dates.length, last = n - 3;
  const series = market((s, k) => (k === last ? { S1: 9, S2: -9, S3: 9 }[s] || 0 : 0));
  const d = series.SPY.dates, day = d[last], prev = d[last - 1];
  const log = { rows: [ev("S1", `${day}T13:00:00Z`, 1), ev("S4", `${d[5]}T13:00:00Z`, 1)] };
  const headlinesOf = (sym) => (sym === "S2" ? [{ title: "S2 loses its largest customer", publisher: "Reuters", publishedAt: `${day}T12:00:00Z` }, { title: "Old", publishedAt: `${d[last - 4]}T12:00:00Z` }, { title: "Morning of the day before", publishedAt: `${prev}T15:00:00Z` }] : []);
  const one = scoreNewsReads(log, { series, sectors, headlinesOf, isFund: (s) => s === "S3", builtAtIso: `${d.at(-1)}T21:30:00Z` });
  const by = Object.fromEntries(one.bigMoves.list.map((m) => [m.sym, m]));
  assert.deepEqual(Object.keys(by).sort(), ["S1", "S2"], "funds are left out");
  assert.equal(by.S1.verdict, "caught"); assert.equal(by.S2.verdict, "skipped"); assert.equal(by.S2.date, day); assert.ok(by.S2.res < -8);
  assert.deepEqual(by.S2.headlines.map((h) => h.title), ["S2 loses its largest customer"]);
  assert.equal(one.bigMoves.caughtRate, 0.5);
  // The next build: the headlines first seen stay, a story logged late changes the verdict.
  const two = scoreNewsReads({ rows: [...log.rows, ev("S2", `${day}T12:00:00Z`, -1, { title: "S2 loses its largest customer" })] }, { prior: one, series, sectors, headlinesOf: () => [], isFund: (s) => s === "S3" });
  const s2 = two.bigMoves.list.find((m) => m.sym === "S2");
  assert.equal(s2.verdict, "caught"); assert.equal(s2.headlines.length, 1); assert.equal(two.bigMoves.n, 2);
  // A story from the session before answers for a move on its second day; one two sessions back does not.
  const late = (k) => scoreNewsReads({ rows: [ev("S1", `${d[k]}T13:00:00Z`, 1)] }, { series, sectors, isFund: (s) => s !== "S1" }).bigMoves.list.map((m) => m.verdict);
  assert.deepEqual(late(last - 1), ["caught"]); assert.deepEqual(late(last - 2), ["skipped"]);
});

await test("the whole score: splits, the note on hindsight, the evidence row without names", () => {
  const series = market(), d = series.SPY.dates;
  const rows = [];
  for (let k = 10; k < 50; k++) for (const s of ["S1", "S2", "S3"]) rows.push(ev(s, `${d[k]}T12:00:00Z`, k % 2 ? 1 : -1, { src: { kind: "headline", tier: k % 3 ? "wire" : "aggregator", ...(k % 4 ? { text: k % 4 === 1 } : {}) } }));
  const sc = scoreNewsReads({ rows }, { series, sectors });
  assert.equal(sc.overall.n, 120); assert.equal(sc.blind.n, 120); assert.ok(sc.overall.lo < sc.overall.rate && sc.overall.rate < sc.overall.hi);
  const split = (id) => sc.splits.find((g) => g.id === id).rows;
  assert.equal(split("type")[0].key, "contract"); assert.deepEqual(split("tier").map((r) => r.key), ["wire", "aggregator"]);
  assert.equal(split("text").reduce((a, r) => a + r.n, 0), 90, "rows that never said whether they had text are left out of that split");
  const row = newsReadEvidenceTest(sc);
  assert.equal(row.id, "news-read"); assert.equal(row.progress.have, 120); assert.ok(["pass", "fail", "inconclusive"].includes(row.verdict)); assert.equal(row.status, row.verdict);
  assert.doesNotMatch(JSON.stringify(row), /"S\d+"|S\d+ news/);
  assert.equal(newsReadEvidenceTest(null), null); assert.equal(newsReadEvidenceTest(scoreNewsReads({ rows: [] }, { series, sectors })).status, "waiting");
  assert.equal(newsReadScoreEnabled({}), true); assert.equal(newsReadScoreEnabled({ NEWS_READ_SCORE: "off" }), false);
  assert.doesNotThrow(() => scoreNewsReads(null, {}));
});

await test("events say whether the read had the story's text", () => {
  const events = [{ title: "A wins", src: { kind: "headline" } }, { title: "B wins", src: { kind: "headline" } }, { title: "Acme files an 8-K", src: { kind: "filing" } }, { title: "Earnings call Q3", src: { kind: "call" } }, { title: "no src" }];
  const out = markEventText(events, { headlines: [{ title: "A wins", body: "text" }, { title: "B wins" }], filings: [{ title: "Acme files an 8-K", text: "x" }] });
  assert.deepEqual(out.map((e) => e.src?.text), [true, false, true, true, undefined]);
  assert.equal(events[0].src.text, undefined, "the input is not changed");
});

// --- 7. puts and confirmed good news --------------------------------------------------

const NOW = "2026-12-22T16:00:00Z";
const put = { tradeId: "P1", src: "top-picks", engine: null, symbol: "ACME", long: false, option: true, entryAt: "2026-12-18T16:00:00Z", pnl: -10 };
const good = { type: "guidance", novelty: "new", surprise: 1, horizon: "quarters", confidence: "high", role: "none", title: "Acme raises its outlook", src: { tier: "wire" }, at: "2026-12-21T21:30:00Z" };
const up = { stock: 6, spy: 1, beta: 1.5 };

await test("a put closes on confirmed good news, and only then", () => {
  assert.equal(killerFor(good, put, up), "good-news");
  assert.equal(killerFor(good, { ...put, long: true }, up), null, "good news is not against a call");
  for (const [why, e] of Object.entries({ repeat: { novelty: "repeat" }, medium: { confidence: "medium" }, none: { surprise: 0 }, bad: { surprise: -1 }, analyst: { type: "analyst" }, macro: { type: "macro" }, other: { type: "other" }, aggregator: { src: { tier: "aggregator" } }, analysis: { src: { tier: "analysis" } }, opinion: { style: "opinion" }, secondCheck: { secondCheck: { applied: true, verdict: "low" } } }))
    assert.equal(killerFor({ ...good, ...e }, put, up), null, why);
  assert.equal(killerFor(good, put, { stock: 1.9, spy: 0 }), null, "under 2% after the market");
  assert.equal(killerFor(good, put, { stock: 2, spy: 0 }), "good-news");
  assert.equal(killerFor(good, put, { stock: 6, spy: 3, beta: 2 }), null, "a high-beta stock riding a market bounce");
  assert.equal(killerFor(good, put, { stock: 2.5, spy: 1, beta: 0.2 }), null, "both counts must clear the bar");
  assert.equal(killerFor(good, put, { stock: 6, spy: 1 }), "good-news", "no beta: the plain count");
  assert.equal(killerFor(good, put, null), null, "no price, no close");
  // The long side is untouched.
  const cut = { ...good, surprise: -1, title: "Acme cuts its outlook" };
  assert.equal(killerFor(cut, { ...put, long: true }, { stock: -6, spy: 0, beta: 3 }), "guide-cut");
  assert.equal(killerFor(cut, put, { stock: -6, spy: 0 }), null);
});

await test("protective puts and straddle legs are left alone; the marks come from the trade itself", () => {
  const base = { symbol: "ACME", tradeId: "E1", side: "put", engine: "earnings", entryDate: put.entryAt, optionPnlPct: 5 };
  const protect = { ...base, setup: "event-protect", eventDesk: { id: "x" } }, leg = { ...base, setup: "straddle", straddle: { id: "y" } }, plain = { ...base, setup: "breakdown" };
  assert.ok(tradeIsHedge(protect)); assert.ok(tradeIsHedge(leg)); assert.ok(!tradeIsHedge(plain));
  assert.ok(!tradeIsHedge({ ...base, setup: "event-reaction", eventDesk: { id: "x" } }), "a reaction trade is a view, not a hedge"); assert.ok(!tradeIsHedge(null));
  const shape = (t) => engineTrade(t, () => false);
  assert.equal(shape(plain).hedge, undefined); assert.equal(shape(protect).hedge, true);
  const run = (trades, opts = {}) => checkNewsPositions({ trades, events: { ACME: [good] }, moves: () => up, nowIso: NOW, ...opts });
  assert.equal(run([shape(plain)]).closes.get("E1").rule, "good-news");
  for (const t of [protect, leg]) { const r = run([shape(t)]); assert.equal(r.closes.size, 0); assert.equal(r.rows[0].level, "tighten"); assert.equal(r.rows[0].hedge, true); }
  // A buyout still closes a hedge option: the stock pins and the hedge has nothing left to do.
  assert.equal(killerFor({ ...good, type: "deal", role: "target", surprise: 2 }, shape(protect), null), "buyout");
});

await test("switches: off is the behavior before, and news from before the entry never closes", () => {
  const run = (over = {}, e = good, t = put) => checkNewsPositions({ trades: [t], events: { ACME: [e] }, moves: () => up, nowIso: NOW, ...over });
  const off = run({ puts: false }); assert.equal(off.rows[0].level, "tighten"); assert.equal(off.closes.size, 0);
  const held = run({ act: false }); assert.equal(held.rows[0].level, "close"); assert.equal(held.rows[0].acted, false); assert.equal(held.closes.size, 0);
  assert.equal(run({}, good, { ...put, entryAt: "2026-12-22T15:00:00Z" }).rows.length, 0);
  assert.equal(run({}, { ...good, at: "2026-12-15T15:00:00Z" }).rows.length, 0);
  assert.equal(newsPositionPutsEnabled({}), true); assert.equal(newsPositionPutsEnabled({ NEWS_POSITION_PUTS: "0" }), false);
  assert.equal(newsPutRuleVersion({}), NEWS_PUT_VERSION);
  for (const k of ["NEWS_POSITION_PUTS", "NEWS_POSITION_ACT", "NEWS_POSITION_FLAGS"]) assert.equal(newsPutRuleVersion({ [k]: "0" }), null, k);
  assert.equal(newsPositionSummary(null, { puts: false }).puts, false); assert.ok(NEWS_POSITION_RULES["good-news"]);
  assert.equal(topPickTrade({ symbol: "ACME", side: "put", tradeId: "T" }).hedge, undefined);
  for (const key of ["NEWS_POSITION_PUTS", "NEWS_FILING_TEXT", "NEWS_READ_SCORE"]) { const s = OWNER_SETTINGS.find((x) => x.key === key); assert.ok(s && s.default === true && s.kind === "switch" && s.scope === "build", key); }
});

await test("beta is read from the sessions before the story", () => {
  const spyMoves = Array.from({ length: 50 }, (_, i) => Math.sin(i * 1.3)), dates = market().SPY.dates.slice(0, 51);
  const mk = (b, jump = 0) => { let c = 100; const closes = [c, ...spyMoves.map((m, i) => (c *= 1 + (b * m + (i === 49 ? jump : 0)) / 100))]; return { dates, closes, index: new Map(dates.map((d, i) => [d, i])) }; };
  const spy = mk(1), s = mk(2, 40);
  assert.ok(Math.abs(betaBefore(s, spy, `${dates[50]}T14:00:00Z`) - 2) < 0.05, "the news day's own jump is left out");
  assert.equal(betaBefore(s, spy, dates[3]), 1, "too few sessions: 1");
  assert.equal(betaBefore(null, spy, dates[3]), 1);
});

console.log(`${passed} news-read checks passed.`);
