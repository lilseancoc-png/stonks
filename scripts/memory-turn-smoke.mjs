#!/usr/bin/env node
// Smoke test for the memory turn watch (lib/memory-turn.mjs, 2026-12-22):
// the DRAM contract parse, the spot / contract gap, the Korea Customs list
// and press-text parse, the turn flag, the ram-prices.json blocks with their
// carry-forward, the injected fetch, the AI grader line and its switch.
// Fixed HTML only; no network.
//
//   node scripts/memory-turn-smoke.mjs

import { readFileSync } from "node:fs";
import {
  MEMORY_TURN_NAMES, MEMORY_TURN_RULES, DRAM_CONTRACT_URL, KOREA_LIST_URLS,
  dramPartKey, parseTrendforceDramContract, spotContractGap, gmt8Ms,
  koreaPeriodOf, parseKoreaTradeList, parseKoreaTradeView, koreaHistoryWith,
  memoryTurn, buildMemoryBlocks, fetchMemoryTurnInputs, memoryGraderLines,
} from "../lib/memory-turn.mjs";

let pass = 0;
let fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.error(`FAIL ${msg}`); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

// --- part keys ---
eq(dramPartKey("DDR4 16Gb (2Gx8)3200"), "DDR4|16Gb|2Gx8", "spot name with brackets and speed");
eq(dramPartKey("DDR4 16Gb 2Gx8"), "DDR4|16Gb|2Gx8", "contract name");
eq(dramPartKey("DDR5 16Gb (2Gx8) 4800/5600"), "DDR5|16Gb|2Gx8", "DDR5 spot name");
eq(dramPartKey("DDR4 8Gb (512Mx16) 3200"), "DDR4|8Gb|512Mx16", "M organisation");
eq(dramPartKey("DDR5 8GB SO-DIMM"), null, "a module has no chip key");

// --- the contract table (page with a menu link and a spot table first) ---
const CONTRACT_HTML = `
<nav><a href="/price/dram/dram_contract">DRAM Contract Price</a></nav>
<h3>DRAM Spot Price</h3><div>Last Update 2026-12-16 18:10 (GMT+8)</div>
<table><tr><td><span data-toggle="tooltip" title="x">DDR4 16Gb (2Gx8)3200</span></td>
<td class="lcd-num-l">60.00</td><td class="lcd-num-l">45.00</td><td class="lcd-num-l">58.00</td><td class="lcd-num-l">47.00</td><td class="lcd-num-l">52.50</td>
<td><span class="fall-trend">-1.20 %</span></td></tr></table>
<h3 class="price-title">DRAM Contract Price <span>(2H Dec)</span></h3>
<div class="update">Last Update 2026-12-15 15:00 (GMT+8)</div>
<table><thead><tr><th>Item</th><th>Session High</th><th>Session Low</th><th>Session Average</th><th>Average Change</th><th>Low Change</th><th>History</th></tr></thead>
<tbody>
<tr><td><span data-toggle="tooltip" title="Description">DDR5 8GB SO-DIMM</span><div class="tip">module</div></td><td class="lcd-num-l">175.00</td><td class="lcd-num-l">160.00</td><td class="lcd-num-l">165.00</td><td><span class="rise-trend">▲</span> 24.06 %</td><td>▲ 35.59 %</td><td><img src="h.png"></td></tr>
<tr><td><span data-toggle="tooltip" title="Description">DDR4 16Gb 2Gx8</span></td><td class="lcd-num-l">55.00</td><td class="lcd-num-l">48.00</td><td class="lcd-num-l">51.00</td><td><span class="fall-trend">▼</span> 2.00 %</td><td>▼ 1.00 %</td><td><img src="h.png"></td></tr>
<tr><td><span data-toggle="tooltip" title="Description">DDR4 8Gb 1Gx8</span></td><td class="lcd-num-l">36.00</td><td class="lcd-num-l">25.00</td><td class="lcd-num-l">27.50</td><td>▲ 5.77 %</td><td>▲ 6.38 %</td><td><img src="h.png"></td></tr>
<tr><td><span data-toggle="tooltip" title="Description">DDR5 16Gb 2Gx8</span></td><td class="lcd-num-l">40.00</td><td class="lcd-num-l">34.00</td><td class="lcd-num-l">37.00</td><td>— 0.00 %</td><td>— 0.00 %</td><td><img src="h.png"></td></tr>
</tbody></table>`;
const contract = parseTrendforceDramContract(CONTRACT_HTML);
ok(contract && contract.items.length === 4, "four contract rows read (the spot row is skipped)");
eq(contract?.period, "2H Dec", "contract period from the table title, not the menu link");
eq(contract?.updatedAt, "2026-12-15 15:00", "contract date from after the table title");
const c16 = contract?.items.find((x) => x.name === "DDR4 16Gb 2Gx8");
eq([c16?.high, c16?.low, c16?.avg, c16?.changePct], [55, 48, 51, -2], "a falling row reads negative");
eq(contract?.items.find((x) => x.name === "DDR5 8GB SO-DIMM")?.changePct, 24.06, "a rising row reads positive");
eq(contract?.items[0].name, "DDR5 8GB SO-DIMM", "the name comes from the tooltip span, not the hidden text");
eq(parseTrendforceDramContract("<html>nothing</html>"), null, "no rows = null");
eq(contract?.sourceUrl, DRAM_CONTRACT_URL, "source link");

// --- spot against contract ---
const spot = {
  sourceName: "TrendForce DRAM spot", updatedAt: "2026-12-16 18:10",
  items: [
    { name: "DDR5 16Gb (2Gx8) 4800/5600", sessionAvg: 38.1, m1Pct: -9.5 },
    { name: "DDR4 16Gb (2Gx8)3200", sessionAvg: 52.5, m1Pct: -12.5 },
    { name: "DDR4 16Gb (1Gx16)3200", sessionAvg: 50, m1Pct: -11 },
    { name: "DDR4 8Gb (1Gx8) 3200", sessionAvg: 28.0, m1Pct: -6 },
    // Lower-grade "eTT" chips (live 2026-12-22: $10.31 against $66) are
    // never set against a contract price.
    { name: "DDR4 16Gb (2Gx8) eTT", sessionAvg: 10.3, m1Pct: -2 },
    { name: "DDR5 16Gb (2Gx8) eTT", sessionAvg: 30, m1Pct: -1 },
  ],
};
const gap = spotContractGap(spot, contract);
eq(gap?.pairs.length, 3, "three chips match (the 1Gx16 part has no contract row)");
eq(gap?.pairs.find((p) => p.key === "DDR4|16Gb|2Gx8")?.gapPct, 2.9, "52.50 spot over 51.00 contract = +2.9%");
eq(gap?.pairs.find((p) => p.key === "DDR4|16Gb|2Gx8")?.gapUsd, 1.5, "gap in dollars");
eq(gap?.medianPct, 2.9, "median of +3.0, +2.9, +1.8");
eq(gap?.kinds, [...new Set(gap.pairs.map((p) => p.key.split("|")[0]))].sort(), "the gap names the chip kinds it pairs");
eq(spotContractGap({ ...spot, items: spot.items.filter((x) => /^DDR4/.test(x.name)) }, contract)?.kinds, ["DDR4"], "DDR4 pairs alone name DDR4 only");
eq(dramPartKey("DDR4 16Gb (2Gx8) eTT"), null, "eTT chips have no chip key");
ok(!gap?.pairs.some((p) => /eTT/.test(p.spot)), "no eTT row is paired");
// TrendForce's free contract table runs a month behind (2H Oct on Dec 22).
ok(spotContractGap({ ...spot, updatedAt: "2026-12-22 18:10" }, { ...contract, updatedAt: "2026-10-30 15:00" })?.pairs.length === 3, "a contract 53 days old still gives a premium");
const oldContract = { ...contract, updatedAt: "2026-10-01 15:00" };
ok(spotContractGap(spot, oldContract)?.tooOld === true, "a contract 76 days older than spot is too old for a gap");
eq(gmt8Ms("2026-12-16 08:00"), Date.UTC(2026, 11, 16, 0, 0), "GMT+8 time to UTC");

// --- Korea periods and the list ---
eq(koreaPeriodOf("2026년 12월 1일 ~ 12월 20일 수출입 현황 [잠정치]")?.end, "2026-12-20", "20-day read period");
eq(koreaPeriodOf("2026년 12월 1일 ~ 12월 10일 수출입 현황")?.label, "Dec 1-10", "10-day read label");
eq(koreaPeriodOf("2026년 11월 수출입 현황 [잠정치]")?.end, "2026-11-30", "month read ends on the month's last day");
eq(koreaPeriodOf("2026년 11월 수출입 동향"), null, "the trade ministry's report is not read");
eq(koreaPeriodOf("2026년 11월 정보통신산업(ICT) 수출입 동향"), null, "the ICT report is not read");
const LIST_HTML = `
<ul class="list">
<li><a href="/policy/materialView.do?num=291724&amp;pg=&amp;pp=50&amp;topic=O"><span class="tit">2026년 12월 1일 ~ 12월 20일 수출입 현황 [잠정치]</span></a><span>2026.12.21</span></li>
<li><a href="/policy/materialView.do?num=291253&amp;pg=&amp;pp=50&amp;topic=O">2026년 11월 정보통신산업(ICT) 수출입 동향</a></li>
<li><a href="/policy/materialView.do?num=290515">2026년 11월 수출입 동향</a></li>
<li><a href="https://eiec.kdi.re.kr/policy/materialView.do?num=290514">2026년 11월 수출입 현황 [잠정치]</a></li>
</ul>
<div class="most-viewed"><a href="/policy/materialView.do?num=291201">2026년 12월 1일 ~ 12월 10일 수출입 현황 [잠정치]</a></div>`;
const list = parseKoreaTradeList(LIST_HTML);
eq(list.map((x) => x.num), ["291724", "291201", "290514"], "three customs reads, newest period first");
eq(list[0].url, "https://eiec.kdi.re.kr/policy/materialView.do?num=291724", "view link built from the num");
const SCRIPT_LIST = `<li onclick="fn_view('291724')"><p>2026년 12월 1일 ~ 12월 20일 수출입 현황 [잠정치]</p></li>`;
eq(parseKoreaTradeList(SCRIPT_LIST).map((x) => x.num), ["291724"], "links drawn by script fall back to the nearest num");
eq(parseKoreaTradeList(""), [], "empty list");

// --- Korea press text ---
const VIEW_DEC = `<html><head><title>2026년 12월 1일 ~ 12월 20일 수출입 현황 [잠정치] | 경제정책자료 |KDI 경제교육·정보센터</title></head><body>
<aside>많이 본 자료 <a href="?num=291201">2026년 12월 1일 ~ 12월 10일 수출입 현황 [잠정치]</a></aside>
<div class="view">
<p>관세청은 &rsquo;26.12.21.(월) 12월 1일~20일 기간의 수출입 현황 잠정치를 발표했다.</p>
<p>동기간 수출은 789억 달러로 전년동기대비 83.5% 증가, 수입은 501억 달러로 27.8% 증가했으며, 무역수지는 288억 달러 흑자를 기록함.</p>
<p>동기간(1~20일) 수출실적은 역대최대이며, 반도체(393억 달러) 수출도 동기간 역대최대임.</p>
<p>전년동기대비 수출은 반도체(237.3%), 컴퓨터 주변기기(382.2%), 석유제품(36.1%), 승용차(7.6%) 등 증가함.</p>
</div></body></html>`;
const dec = parseKoreaTradeView(VIEW_DEC);
eq(dec?.period?.end, "2026-12-20", "period from the page title, not the most-viewed box");
eq([dec?.chipYoyPct, dec?.chipUsdB, dec?.totalUsdB, dec?.totalYoyPct], [237.3, 39.3, 78.9, 83.5], "chips +237.3% ($39.3B), all exports $78.9B +83.5%");
const VIEW_OCT = `<title>2026년 10월 1일 ~ 10월 10일 수출입 현황 [잠정치] | 경제정책자료</title>
<p>수출은 261억 달러로 전년동기대비 102.0% 증가, 수입은 223억 달러로 65.5% 증가함.</p>
<p>주요 수출 품목은 반도체(170.9%), 석유제품(45.6%), 승용차(82.7%), 무선통신기기(62.6%) 등에서 큰 폭 증가함.</p>
<p>수입은 원유(56.2%), 반도체(66.7%), 가스(125.5%) 등 증가, 석유제품은 10.9% 감소, 에너지 수입액 64.8% 증가함.</p>`;
const oct = parseKoreaTradeView(VIEW_OCT);
eq([oct?.chipYoyPct, oct?.chipUsdB], [170.9, null], "exports sentence read, the imports sentence (+66.7%) left out");
const VIEW_FALL = `<title>2026년 3월 1일 ~ 3월 10일 수출입 현황</title><p>수출은 150억 달러로 전년동기대비 △5.2% 감소함.</p><p>전년동기대비 수출은 반도체(△12.4%), 승용차(3.0%) 등에서 감소함.</p>`;
const fall = parseKoreaTradeView(VIEW_FALL);
eq([fall?.chipYoyPct, fall?.totalYoyPct], [-12.4, -5.2], "△ reads as a fall");
const VIEW_FALL2 = `<title>2026년 3월 1일 ~ 3월 20일 수출입 현황</title><p>수출은 반도체(12.4%), 석유제품(3.0%) 등에서 감소, 승용차(9.0%) 등 증가함.</p>`;
eq(parseKoreaTradeView(VIEW_FALL2)?.chipYoyPct, -12.4, "an unsigned change in a 감소 clause reads as a fall");
eq(parseKoreaTradeView("<p>no figures</p>"), null, "no chip figure = null");
eq(parseKoreaTradeView(`<title>2026년 3월 수출입 현황</title><p>수출은 반도체(5000.0%) 등 증가함.</p>`), null, "an out-of-range change is dropped");
const hist = koreaHistoryWith([{ start: "2026-11-01", end: "2026-11-30", kind: "month", chipYoyPct: 150 }, { start: "2026-12-01", end: "2026-12-20", kind: "days", chipYoyPct: 1 }], { start: "2026-12-01", end: "2026-12-20", kind: "days", label: "Dec 1-20", chipYoyPct: 237.3 });
eq(hist.map((r) => r.chipYoyPct), [150, 237.3], "a reading for the same period is replaced, not added");

// --- the turn flag ---
const korea = { label: "Dec 1-20", end: "2026-12-20", chipYoyPct: 237.3, history: [{ end: "2026-11-20", chipYoyPct: 180 }, { end: "2026-11-30", chipYoyPct: 200 }, { end: "2026-12-10", chipYoyPct: 243.8 }, { end: "2026-12-20", chipYoyPct: 237.3 }] };
const t1 = memoryTurn({ spot, gap, korea, builtAtIso: "2026-12-18T17:00:00Z" });
eq([t1.flag, t1.lit, t1.of, t1.known], ["down", 2, 3, 3], "spot -10.3% and a 2.9% premium light two down signs");
eq(t1.signs.map((x) => [x.key, x.down, x.up]), [["spot", true, false], ["gap", true, false], ["korea", false, true]], "Korea still points up");
ok(Math.abs(t1.signs[2].before - 207.9) < 0.1, "Korea compared with the mean of the three readings before");
const t2 = memoryTurn({ spot: { items: [{ m1Pct: 8 }, { m1Pct: 12 }] }, gap: { medianPct: 15 }, korea: { chipYoyPct: 90, end: "2026-12-10", history: [] }, builtAtIso: "2026-12-18T17:00:00Z" });
eq([t2.flag, t2.lit], ["up", 3], "three up signs");
const t3 = memoryTurn({ spot: { items: [{ m1Pct: 1 }] }, gap: null, korea: null });
eq(t3.flag, "unknown", "one sign with data = not enough data");
const t4 = memoryTurn({ spot: { items: [{ m1Pct: 1 }] }, gap: { medianPct: 6 }, korea: null });
eq(t4.flag, "none", "two signs with data, none lit = no turn signal");
const t5 = memoryTurn({ spot: { items: [{ m1Pct: -1 }] }, gap: { medianPct: 6 }, korea: { chipYoyPct: 80, end: "2026-12-10", history: [{ end: "2026-11-10", chipYoyPct: 200 }, { end: "2026-11-20", chipYoyPct: 210 }, { end: "2026-11-30", chipYoyPct: 190 }, { end: "2026-12-10", chipYoyPct: 80 }] }, builtAtIso: "2026-12-18T17:00:00Z" });
ok(t5.signs[2].down === true, "Korea growth falling to under half its recent mean is a down sign");
const t6 = memoryTurn({ spot: { items: [{ m1Pct: -9 }] }, gap: { medianPct: 1 }, korea: { chipYoyPct: 5, end: "2026-09-10" }, builtAtIso: "2026-12-18T17:00:00Z" });
ok(t6.signs[2].known === false, "a Korea read over 40 days old is unknown");
const t7 = memoryTurn({ spot: { stale: true, items: [{ m1Pct: -9 }] }, gap: { medianPct: 1 }, korea: null });
ok(t7.signs[0].known === false && t7.flag === "unknown", "a carried (stale) spot read does not count");

// --- the blocks in ram-prices.json ---
const built = "2026-12-18T16:40:00Z";
const blocks = buildMemoryBlocks({ spot, contract, korea: { ...dec, period: dec.period, url: "https://eiec.kdi.re.kr/policy/materialView.do?num=291724", title: "t" }, prior: { korea: { history: [{ start: "2026-11-01", end: "2026-11-30", kind: "month", chipYoyPct: 150 }] }, gap: { history: [{ d: "2026-12-11", pct: 8.5 }] } }, builtAtIso: built });
eq(blocks.contract.stale, false, "fresh contract block");
eq(blocks.contract.history["DDR4 16Gb 2Gx8"], [{ d: "2026-12-15", avg: 51 }], "contract history keyed by its own date");
eq([blocks.gap.medianPct, blocks.gap.prevPct, blocks.gap.prevDate], [2.9, 8.5, "2026-12-11"], "gap keeps last week's premium");
eq(blocks.korea.history.map((r) => r.end), ["2026-11-30", "2026-12-20"], "Korea history grows");
eq(blocks.korea.label, "Dec 1-20", "Korea label");
eq(blocks.turn.flag, "down", "turn flag in the file");
const carried = buildMemoryBlocks({ spot, contract: null, korea: null, prior: blocks, builtAtIso: "2026-12-25T16:40:00Z" });
ok(carried.contract.stale === true && carried.korea.stale === true, "failed reads carry the prior blocks, marked stale");
ok(carried.gap && carried.gap.stale === true, "a gap from a carried contract is marked stale");
ok(carried.turn.signs[2].known === false, "a stale Korea read does not count in the flag");

// --- the RAM payload builder carries the blocks ---
const { buildRamPricesPayload } = await import("./build.mjs");
const payload = buildRamPricesPayload({ spot: { ...spot, sourceUrl: "x" }, retail: null, contract, korea: { ...dec, url: "https://eiec.kdi.re.kr/x", title: "t" }, prior: null, builtAtIso: built });
ok(payload.contract && payload.gap && payload.korea && payload.turn, "ram-prices.json gets contract, gap, korea and turn");
ok(Array.isArray(payload.spot.items), "the spot block is unchanged");
const empty = buildRamPricesPayload({ spot: null, retail: null, contract: null, korea: null, prior: payload, builtAtIso: built });
ok(empty.stale === true && empty.contract.stale === true && empty.turn, "an all-failed read keeps the memory blocks from the prior file");

// --- injected fetch ---
const pages = {
  [DRAM_CONTRACT_URL]: CONTRACT_HTML,
  [KOREA_LIST_URLS[0]]: LIST_HTML,
  "https://eiec.kdi.re.kr/policy/materialView.do?num=291724": VIEW_DEC,
};
const asked = [];
const got = await fetchMemoryTurnInputs({ fetchHtml: async (u) => { asked.push(u); return pages[u] || null; } });
eq(got.contract?.items.length, 4, "contract read through the injected fetcher");
eq([got.korea?.chipYoyPct, got.korea?.period?.label, got.korea?.url], [237.3, "Dec 1-20", "https://eiec.kdi.re.kr/policy/materialView.do?num=291724"], "Korea read through the newest list item");
ok(!asked.includes(KOREA_LIST_URLS[1]), "the second list page is read only when the first has nothing");
const mismatch = await fetchMemoryTurnInputs({ fetchHtml: async (u) => (u === KOREA_LIST_URLS[0] ? LIST_HTML : u.endsWith("291724") ? VIEW_OCT : null) });
eq(mismatch.korea, null, "a view whose title names another period is not used");
const throwing = await fetchMemoryTurnInputs({ fetchHtml: async () => { throw new Error("boom"); } });
eq([throwing.contract, throwing.korea], [null, null], "a throwing fetcher leaves both empty");
eq((await fetchMemoryTurnInputs({ fetchHtml: async () => "", enabled: false })).skipped, true, "disabled = skipped");

// --- the AI grader line ---
const ram = { builtAtIso: built, contract: blocks.contract, gap: blocks.gap, turn: blocks.turn };
const line = memoryGraderLines(ram, "MU", "call", { nowIso: "2026-12-22T15:00:00Z" });
eq(line.length, 1, "MU gets one line");
ok(/^MEMORY CYCLE/.test(line[0]) && /Turn-down watch, 2 of 3 signs lit/.test(line[0]) && /2H Dec contract/.test(line[0]) && /DDR\d[^;]* spot /.test(line[0]) && !/whole DRAM market/.test(line[0]) && /\+237\.3% y\/y \(Dec 1-20\)/.test(line[0]) && /call's 1-2 week hold/.test(line[0]), "the line names the flag, the gap, Korea and the hold");
ok(line[0].length < 520, `the line stays short (${line[0].length} chars)`);
eq(memoryGraderLines(ram, "AAPL", "call", { nowIso: "2026-12-22T15:00:00Z" }), [], "non-memory names get no line");
eq(memoryGraderLines(ram, "MU", "put", { nowIso: "2027-01-05T15:00:00Z" }), [], "a file over 10 days old adds no line");
eq(memoryGraderLines({ ...ram, turn: t3 }, "MU", "call", { nowIso: "2026-12-22T15:00:00Z" }), [], "an unknown flag adds no line");
ok(/no turn signal/.test(memoryGraderLines({ ...ram, turn: t4 }, "SNDK", "put", { nowIso: "2026-12-22T15:00:00Z" })[0] || ""), "no-signal weeks still say so");
eq(MEMORY_TURN_NAMES.slice(0, 3), ["MU", "SNDK", "WDC"], "memory makers");
eq(MEMORY_TURN_RULES.lit, 2, "two signs for a watch");

// --- wiring: the grader builder, the switch, the stamp, the page ---
const { graderFullPictureBuilder } = await import("./build.mjs");
const off = { news: false, valuation: false, market: false, engines: false, history: false };
const fp = graderFullPictureBuilder({ graderInputs: { memory: ram }, builtAtIso: "2026-12-22T15:00:00Z" }, [], { ...off, memory: true });
ok(/MEMORY CYCLE/.test(fp({ sym: "MU", data: {} }, "call")), "the grader builder adds the line for MU");
eq(fp({ sym: "NVDA", data: {} }, "call"), "", "and nothing for NVDA");
eq(graderFullPictureBuilder({ graderInputs: { memory: ram } }, [], { ...off, memory: false })({ sym: "MU", data: {} }, "call"), "", "switch off = no line");
const { OWNER_SETTINGS } = await import("../lib/owner-settings.mjs");
const row = OWNER_SETTINGS.find((d) => d.key === "PICKS_GRADER_MEMORY");
ok(row && row.default === true && row.impact === "high" && row.picks === true && row.confirm === true, "PICKS_GRADER_MEMORY is an Owner Settings switch, on by default, big impact, behind a confirm");
const cfg = await import("../lib/top-picks-config.mjs");
ok(cfg.PICKS_GRADER_MEMORY === true && /^2027-01-06-full:.*,memory,group,gaps(,nofunds)?$/.test(cfg.PICKS_GRADER_CONTEXT_VERSION), "the grader context stamp holds memory, then group");
const appSrc = readFileSync(new URL("./render/app-js.mjs", import.meta.url), "utf8");
ok(appSrc.includes(`'${cfg.PICKS_GRADER_CONTEXT_VERSION}': {`), "the Track Record has a divider note for the new stamp");
ok(appSrc.includes("function rpTurnHtml(d)") && appSrc.includes("html += rpTurnHtml(d);"), "the RAM prices page draws the turn card");
const buildSrc = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
ok(/gi\.memory = JSON\.parse\(weeklyAltCarry\["ram-prices\.json"\]/.test(buildSrc), "the grader reads the RAM file kept across the wipe");

// --- shadow gauges read the same file ---
const { altDataGauges, SHADOW_MARKET_KEYS } = await import("../lib/shadow-signals.mjs");
const gg = altDataGauges({ ram: { gap: blocks.gap, korea: blocks.korea } });
eq([gg.dramCg, gg.krChip], [2.9, 237.3], "shadow gauges dramCg and krChip read the gap and the Korea chip change");
const gs = altDataGauges({ ram: { gap: { ...blocks.gap, stale: true }, korea: { ...blocks.korea, stale: true } } });
ok(gs.dramCg === undefined && gs.krChip === undefined, "stale blocks log no gauge");
ok(SHADOW_MARKET_KEYS.includes("dramCg") && SHADOW_MARKET_KEYS.includes("krChip"), "both are market gauge keys");

console.log(`memory-turn smoke: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
