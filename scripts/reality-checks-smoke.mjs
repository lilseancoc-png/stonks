// Offline checks for the Valuation lab's reality checks (2026-12-22): the
// outside view on growth (lib/valuation-base-rates.mjs and outside() in the
// lab factory), the largest customers named in SEC filings
// (lib/customer-concentration.mjs), sales at risk from a sized report and
// filing red flags in the umbrella, and where each one is shown. The filing
// red flags reader itself is in filing-flags-smoke. Made-up companies only.
// Run: node scripts/reality-checks-smoke.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { valuationLabFactory, buildValuationLab, VALUATION_LAB_KEY } from "../lib/valuation-lab.mjs";
import { valuationUmbrellaFactory, umbrellaExposure, revenueAtRisk } from "../lib/valuation-umbrella.mjs";
import { outsideBlock, outsideViewEnabled, GROWTH_BASE_RATES_PATH } from "../lib/valuation-base-rates.mjs";
import { concentrationFacts, pickConcentration } from "../lib/customer-concentration.mjs";
import { valuationGraderLines } from "../lib/grader-context.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { TOOLS } from "../lib/mcp/tools.mjs";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const close = (a, b, tol, m) => { assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`); n++; };
const L = valuationLabFactory();
const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");

// ---- The committed history table ---------------------------------------------
const table = JSON.parse(await read(GROWTH_BASE_RATES_PATH));
{
  ok(table.version === 1 && table.buckets.length === 5 && table.companyYears > 5000, "five starting-growth buckets on thousands of company-years");
  const text = JSON.stringify(table);
  ok(!/"(symbol|ticker|name|cik|company)"/i.test(text) && text.length < 12000, "aggregates only: no company in the file");
  for (const b of [...table.buckets, table.bigFast]) for (const h of ["y1", "y3", "y5"]) {
    const qs = Object.entries(b[h].q).sort((a, c) => a[0] - c[0]).map((x) => x[1]);
    assert.ok(b[h].n >= table.minN && qs.every((v, i) => i === 0 || v >= qs[i - 1]), `${b.label} ${h}: enough cases and rising percentiles`);
  }
  n++;
  let hi = -Infinity;
  for (const b of table.buckets) { assert.ok(b.lo == null ? hi === -Infinity : b.lo === hi, "buckets meet with no gap"); hi = b.hi ?? Infinity; }
  ok(hi === Infinity, "the top bucket is open");
}

// ---- Picking the history for a stock -----------------------------------------
{
  ok(outsideBlock(table, { growthPct: 12, revenue: 5e9 }).label === "10 to 25%", "12% growth reads the 10 to 25% history");
  ok(outsideBlock(table, { growthPct: 10 }).label === "10 to 25%" && outsideBlock(table, { growthPct: 0 }).label !== outsideBlock(table, { growthPct: -0.1 }).label, "bucket edges belong to the upper bucket");
  const big = outsideBlock(table, { growthPct: 60, revenue: 200e9 });
  ok(big.big && /\$25B\+/.test(big.who) && big.n5 === table.bigFast.y5.n, "a fast grower with $25B+ of sales reads the already-large set");
  ok(!outsideBlock(table, { growthPct: 60, revenue: 2e9 }).big && !outsideBlock(table, { growthPct: 12, revenue: 200e9 }).big, "small, or not fast: the plain bucket");
  ok(/shrinking sales/.test(outsideBlock(table, { growthPct: -5 }).who), "a shrinking company is named as one");
  ok(outsideBlock(table, {}) === null && outsideBlock(null, { growthPct: 5 }) === null && outsideBlock({ ...table, minN: 1e6 }, { growthPct: 5 }) === null, "no growth, no table or too few cases: nothing");
  ok(outsideViewEnabled({}) && !outsideViewEnabled({ VALUATION_OUTSIDE_VIEW: "0" }), "kill switch");
  const d = ownerSettingDef("VALUATION_OUTSIDE_VIEW");
  ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.tab === "Research", "Owner Settings row");
}

// ---- The comparison in the lab -----------------------------------------------
const quarters = (values) => values.map((value, i) => ({ date: new Date(Date.parse("2024-12-31") + i * 91.3 * 86400000).toISOString().slice(0, 10), value }));
const chains = {
  FAST: { spot: 200, fundamentals: { name: "Fast Chips (made up)", marketCap: 2e12, sharesOutstanding: 1e10, trailingPE: 40, forwardPE: 30, revenue: 120e9, freeCashFlow: 50e9, totalCash: 60e9, totalDebt: 10e9, beta: 1.6, revenueGrowthYoy: 48, profitMargin: 50,
    revenueHistory: quarters([15, 17, 19, 21, 25, 28, 31, 36].map((x) => x * 1e9)),
    segments: { geographic: [{ name: "United States", value: 90e9 }, { name: "China", value: 10e9 }, { name: "Taiwan", value: 20e9 }], concentration: { periodEnd: "2026-10-25", basis: "quarter", form: "10-Q", filed: "2026-11-20", customers: [{ name: "Customer A", share: 0.23 }, { name: "Customer B", share: 0.16 }], groups: [], top: 0.23, topSum: 0.39 } } },
    filingFlags: { asOf: "2026-12-21", level: "serious", read: "Its newest 10-Q says its controls are not effective.", controls: "not-effective", weaknessOpen: true, items: [{ kind: "controls", label: "Controls called not effective", open: true, date: "2026-11-20", form: "10-Q", link: "https://www.sec.gov/x", quote: "were not effective" }] } },
  LOAN: { spot: 50, fundamentals: { name: "Made-up Bank", marketCap: 50e9, sharesOutstanding: 1e9, trailingPE: 11, forwardPE: 10, revenue: 20e9, priceToBook: 1.2, revenueGrowthYoy: 5 } },
};
const build = (extra = {}) => buildValuationLab({ chains, symbols: ["FAST", "LOAN"], sectors: { FAST: "Semis", LOAN: "Bank" }, industries: {}, builtAtIso: "2026-12-22T15:30:00Z", ...extra });
const lab = build({ growthBaseRates: table });
const row = lab.rows.FAST;
{
  close(row.outside.start, (120 / 72 - 1) * 100, 0.06, "starting growth: the last four quarters against the four before, not the quarter's own rate");
  ok(row.outside.big && row.outside.basis === "last four quarters", "the already-large history, and the basis is said");
  ok(!lab.rows.LOAN.outside && !build().rows.FAST.outside, "no block for a bank, or without the table");
  const def = L.defaults(row), a = L.analyze(row, def.inputs), o = a.outside;
  ok(o && o.lines.length === 3 && o.lines.every((x) => !/undefined|NaN|null/.test(x)), "three plain lines");
  // The five-year average follows the lab's own fade.
  const d = { g1: 20, gT: 2, years: 5 };
  let x = 1; for (const g of [20, 15.5, 11, 6.5, 2]) x *= 1 + g / 100;
  const need = L.outside(row, { ...def.inputs, ...d }, { g1: 20 });
  close(need.need5, (x ** 0.2 - 1) * 100, 1e-9, "the average a year is the fade path's own");
  const three = L.outside(row, { ...def.inputs, g1: 20, gT: 2, years: 3 }, { g1: 20 });
  let y = 1; for (const g of [20, 11, 2, 2, 2]) y *= 1 + g / 100;
  close(three.need5, (y ** 0.2 - 1) * 100, 1e-9, "after a short fade the long-run rate runs on");
  // The share is read off the percentiles.
  const q = row.outside.q5, path = { ...def.inputs, g1: 12, gT: 3, years: 5 }, mid = L.outside(row, path, { g1: 12 }).need5;
  // `by` = how far the need sits above the made-up median, in points.
  const at = (by) => L.outside({ ...row, outside: { ...row.outside, q5: { 10: mid - by - 10, 50: mid - by, 90: mid - by + 10 } } }, path, { g1: 12 });
  close(at(0).shareNeed, 50, 1e-6, "at the median, half did it"); close(at(5).shareNeed, 30, 1e-6, "between two percentiles, a straight line");
  ok(at(15).shareNeed === 10 && /fewer than 10%/.test(at(15).lines[1]) && /more than 90%/.test(at(-15).lines[1]), "past the ends only the bound is claimed");
  ok(at(15).level === "rare" && at(5).level === "uncommon" && at(0).level === "usual", "rare, uncommon, usual");
  ok(Object.keys(q).length >= 9, "percentiles kept on the row");
  // A price no first-year growth on the dial reaches.
  const dear = { ...row, spot: row.spot * 50 }, far = L.analyze(dear, L.defaults(dear).inputs).outside;
  ok(far && far.beyond && far.level === "rare" && /more than/.test(far.lines[0]) && /over 80/.test(far.lines[0]), "past the top of the dial: said as more than, never skipped");
  // Shrinking and negative wording.
  const down = L.outside({ ...row, outside: outsideBlock(table, { growthPct: -8 }) }, { ...def.inputs, g1: -10, gT: 0 }, { g1: -10 });
  ok(/even if sales shrink about/.test(down.lines[0]) && /Sales fell 8\.0%/.test(down.lines[1]), "a falling path reads in plain words");
  // The environment.
  const sc = L.scenarios(row).find((s) => s.id === "outside"), next = L.applyScenario(row, def.inputs, "outside");
  ok(sc && sc.group === "History" && next.g1 === Math.round(row.outside.q1[50] * 10) / 10 && next.years >= 3 && next.years <= 10, "the Outside view environment sets growth to the middle company's");
  const back = L.outside(row, next, { g1: next.g1 });
  ok(Math.abs(back.mine5 - row.outside.q5[50]) < 3 && back.shareMine > 30 && back.shareMine < 70, "and lands near the middle of history over five years");
  ok(!L.scenarios(lab.rows.LOAN).some((s) => s.id === "outside"), "no environment without the history");
  // It changes no value by itself.
  assert.deepEqual(L.compute(row, def.inputs).value, L.compute(build().rows.FAST, def.inputs).value); n++;
}

// ---- The AI grader's one clause ----------------------------------------------
{
  const calc = (outside) => ({ value: 150, street: 220, used: ["dcf"], impliedG1: 45, inputG1: 30, outside });
  const line = (o) => valuationGraderLines({ sym: "FAST" }, "call", { calc: calc(o), spot: 200 }).join(" ");
  const a = line({ need5: 22.4, shareNeed: 7.4, beyond: false });
  ok(/the price needs sales growth of about 22% a year for five years, which about 7% of S&P 500 companies growing this fast went on to do/.test(a), "one clause with the share");
  ok(/over 39% a year/.test(line({ need5: 38.6, shareNeed: 5, beyond: true })) && /which under 5%/.test(line({ need5: 38.6, shareNeed: 5, beyond: true })), "beyond the dial and the table's end");
  ok(line(null) === line(undefined) && !/five years/.test(line(null)), "off: the line is as before");
  ok(a.length - line(null).length < 170, "about 30 tokens a name");
}

// ---- Largest customers -------------------------------------------------------
{
  const B = "us-gaap:ConcentrationRiskByBenchmarkAxis", T = "us-gaap:ConcentrationRiskByTypeAxis", C = "srt:MajorCustomersAxis", S = "us-gaap:StatementBusinessSegmentsAxis";
  const REV = [B, "us-gaap:RevenueFromContractWithCustomerMember"], CUST = [T, "us-gaap:CustomerConcentrationRiskMember"];
  const ctx = (dims, s = "2026-07-27", e = "2026-10-25") => ({ dims: dims.map(([axis, member]) => ({ axis, member })), periodStart: s, periodEnd: e });
  const m = new Map([
    ["a", ctx([REV, CUST, [C, "x:CustomerAMember"]])], ["aSeg", ctx([REV, CUST, [C, "x:CustomerAMember"], [S, "x:ComputeMember"]])], ["bSeg", ctx([REV, CUST, [C, "x:CustomerBMember"], [S, "x:ComputeMember"]])],
    ["ar", ctx([[B, "us-gaap:AccountsReceivableMember"], CUST, [C, "x:CustomerCMember"]])], ["group", ctx([REV, CUST, [C, "x:TopThreeCustomersMember"]])],
    ["ytd", ctx([REV, CUST, [C, "x:CustomerAMember"]], "2026-01-26")], ["old", ctx([REV, CUST, [C, "x:CustomerZMember"]], "2025-07-28", "2025-10-26")],
    ["supplier", ctx([REV, [T, "us-gaap:SupplierConcentrationRiskMember"], [C, "x:CustomerDMember"]])], ["noCust", ctx([REV, CUST])],
  ]);
  const f = (id, v) => `<us-gaap:ConcentrationRiskPercentage1 contextRef="${id}" decimals="2" unitRef="pure">${v}</us-gaap:ConcentrationRiskPercentage1>`;
  const facts = concentrationFacts(f("a", ".23") + f("aSeg", ".41") + f("bSeg", "16") + f("ar", ".4") + f("group", ".5") + f("ytd", ".19") + f("old", ".3") + f("supplier", ".3") + f("noCust", ".3") + f("a", "0.01"), m);
  const c = pickConcentration([{ filed: "2026-11-20", form: "10-Q", facts }], { label: (x) => String(x).replace(/^x:/, "").replace(/Member$/, "") });
  assert.deepEqual(c.customers, [{ name: "CustomerA", share: 0.23 }, { name: "CustomerB", share: 0.16, segment: "Compute" }]); n++;
  assert.deepEqual(c.groups, [{ name: "TopThreeCustomers", share: 0.5 }]); n++;
  ok(c.basis === "quarter" && c.periodEnd === "2026-10-25" && c.top === 0.23 && c.topSum === 0.39, "the newest quarter, not the year so far or last year; receivables and suppliers left out");
  ok(pickConcentration([{ facts: [] }, { filed: "2026-02-01", form: "10-K", facts: concentrationFacts(f("old", ".3"), m) }]).top === 0.3, "a newer filing that says nothing falls back to the one before");
  ok(pickConcentration([]) === null && concentrationFacts("", m).length === 0, "nothing named: nothing shown");
  const over = pickConcentration([{ facts: ["A", "B", "D"].map((k) => ({ member: `x:Customer${k}Member`, share: 0.4, segment: null, periodEnd: "2026-10-25", days: 90 })) }]);
  ok(over.topSum === null, "overlapping shares are not added up");
}

// ---- Sales at risk and filing flags in the umbrella --------------------------
{
  const item = (x = {}) => ({ type: "regulatory", label: "Regulatory", surprise: -2, hits: "revenue", amountUsdM: 24000, title: "Made-up export probe", ...x });
  close(revenueAtRisk([item()], 120e9).share, 0.2, 1e-9, "$24B of $120B");
  close(revenueAtRisk([item({ amountUsdM: 6000, period: "Q4 2026" })], 120e9).share, 0.2, 1e-9, "a quarter's amount counts four times");
  ok(revenueAtRisk([item({ amountUsdM: 900000 })], 120e9).share === 0.5, "capped at half");
  ok(revenueAtRisk([item({ hits: "cash" }), item({ surprise: 1 }), item({ type: "deal" }), item({ amountUsdM: null }), item({ amountUsdM: 100 })], 120e9) === null, "cash bills, good news, deals, unsized and tiny amounts are not sales at risk");
  const base = JSON.parse(JSON.stringify(row)); base.news = []; base.filings = null; base.concentration = null;
  const run = (x) => umbrellaExposure({ row: { ...base, ...x }, ctx: {} });
  const none = run({}), hit = run({ news: [item()] });
  ok(hit.exposure.policy.atRiskFrom === "news" && hit.exposure.policy.atRisk === 0.2 && (none.exposure.policy.atRisk || 0) < 0.2, "the larger of the sized report and the China line");
  const U = valuationUmbrellaFactory(L);
  ok(/20% of a year's revenue/.test(hit.exposure.policy.note), "the note says so");
  const val = (e) => U.evaluate({ ...base, umbrella: { exposure: e.exposure, odds: e.odds } }, L.defaults(base).inputs);
  const worst = (e) => val(e).factors.find((x) => x.key === "policy").moveIfWorse ?? 0;
  ok(worst(hit) < worst(none) && Number.isFinite(val(hit).today), "the sized report makes the policy worse case worth less");
  const flagged = run({ filings: row.filings });
  ok(flagged.exposure.legal.governance && flagged.exposure.legal.governanceErp === 0.9 && flagged.odds.legal.worse > (none.odds.legal?.worse || 0), "controls not effective: 0.9 points in the worse case, and higher odds");
  const legalBill = run({ news: [item({ type: "legal", hits: "revenue" })] });
  ok(legalBill.exposure.legal.worseUsd < 24e9, "sales at risk are not also charged as a legal bill");
  const one = run({ concentration: { ...row.concentration, customers: [{ name: "Customer A", share: 0.23 }], topSum: 0.23 } }), odd = run({ concentration: { ...row.concentration, topSum: null } });
  ok(one.why.demand.some((s) => /One customer was 23% of revenue/.test(s)) && odd.why.demand.some((s) => /One customer was 23%/.test(s)) && run({ concentration: row.concentration }).why.demand.some((s) => /2 customers were 39% of revenue .* the largest 23%/.test(s)), "largest customers are named in the demand factor");
  ok(JSON.stringify(one.odds.demand) === JSON.stringify(none.odds.demand), "and move no odds");
}

// ---- Shown: the page, the stock page and the MCP -----------------------------
{
  const t = TOOLS.find((x) => x.name === "value_stock");
  const store = { get: async (k) => (k === VALUATION_LAB_KEY ? Buffer.from(JSON.stringify(lab)) : null) };
  const out = await t.run({ principal: { owner: true }, store, now: () => Date.parse("2026-12-22T16:00:00Z") }, { symbol: "FAST" });
  const r = out.results;
  ok(r.outside_view.past_cases === row.outside.n5 && r.outside_view.read.length === 3 && r.filing_flags.level === "serious" && r.largest_customers.top === 0.23, "value_stock returns all three");
  // get_stock, with a made-up research file under a covered ticker.
  const file = { symbol: "NVDA", asOf: "2026-12-22T15:30:00Z", builtAtIso: "2026-12-22T15:30:00Z", spot: 200, fundamentals: chains.FAST.fundamentals, filingFlags: chains.FAST.filingFlags, chains: {}, technicals: {} };
  const g = async (f) => TOOLS.find((x) => x.name === "get_stock").run({ principal: { owner: true }, store: { get: async (k) => (k === "NVDA.json" ? Buffer.from(JSON.stringify(f)) : null) }, now: () => Date.parse("2026-12-22T16:00:00Z") }, { ticker: "NVDA" });
  const st = await g(file), text = JSON.stringify(st);
  ok(/"filing_flags":\{"level":"serious"/.test(text) && /"pct_revenue":23/.test(text) && (st.warnings || []).some((w) => /^FILING_RED_FLAG: NVDA/.test(w)), "get_stock carries the red flag, its warning and the customers");
  const quiet = JSON.stringify(await g({ ...file, filingFlags: undefined, fundamentals: { ...file.fundamentals, segments: null } }));
  ok(!/filing_flags|largest_customers|FILING_RED_FLAG/.test(quiet), "and none of it when there is nothing to say");
  const lc = await read("scripts/render/valuation-lab-client.mjs"), app = await read("scripts/render/app-js.mjs"), mcp = await read("lib/mcp/tools.mjs");
  ok(/vlChecksHtml\(row, a\)/.test(lc) && /data-vl-preset="outside"/.test(lc), "the lab page has the Reality checks card and its button");
  ok(/filingFlagMetricsHtml\(state\.filingFlags\)/.test(app) && /customerMetricsHtml\(f\.segments && f\.segments\.concentration\)/.test(app), "the stock page has both tiles");
  ok(/FILING_RED_FLAG/.test(mcp) && /filing_flags: filingFlags/.test(mcp) && /largest_customers: largestCustomers/.test(mcp), "get_stock returns both, with a warning on a red flag");
}

console.log(`reality-checks smoke: ${n} checks passed`);
