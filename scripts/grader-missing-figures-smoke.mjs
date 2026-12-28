// Smoke test: a figure we do not have is left out of the AI grader's facts and
// the short interest vote, never read as a real zero (PICKS_GRADER_SKIP_MISSING,
// docs/top-picks.md "Missing figures", 2027-01-06). Offline, no AI, no network.
// Run: node scripts/grader-missing-figures-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildThesisUserMessage, graderContextBuilder, shortInterestVote, shortFloatGaps } from "./build.mjs";
import { PICKS_GRADER_SKIP_MISSING, PICKS_GRADER_CONTEXT_VERSION } from "../lib/top-picks-config.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const set = (obj, path, v) => { const k = path.split("."); const last = k.pop(); k.reduce((o, p) => o[p], obj)[last] = v; return obj; };

// One stock with every figure, in the shape the build stores (report moves and
// run-ups are fractions). `x` holds what rides in from the other desks.
const NEXT = "2027-02-04";
const full = () => ({
  r: {
    sym: "FULL", total: 8, side: "call", recommendation: { tier: "Strong Call" },
    pillars: { fundamentals: { score: 2, signals: [{ key: "epsGrowth", label: "EPS growth", score: 2, value: "+15%", available: true }] } },
    drivers: [], timing: null,
    streakRow: { current: { color: "green", sameDays: 3, cumulativePct: 4.2 } },
    data: {
      spot: 100,
      fundamentals: {
        name: "Full Figures Inc", sector: "Technology", earningsGrowthYoy: 15.2, revenueGrowthYoy: 9.1, targetMeanPrice: 120, trailingPE: 24.4,
        freeCashFlow: 5e9, shortPercentOfFloat: 12, dividendYield: 1.1, beta: 1.21, fiftyTwoWeekHigh: 130, fiftyTwoWeekLow: 70, nextEarningsDate: NEXT,
      },
      technicals: { rsi: 55, sma: { sma20: 99, sma50: 95, sma100: 90 }, volume: { rvol: 1.4 }, srPrior: { s20: 92, r20: 108 }, volRegime: { rv30: 0.3 } },
      oiTrackerRow: { callWall: { strike: 110, oi: 18400 }, putWall: { strike: 90, oi: 9100 }, cpRatio: 1.42, score: 3, flagged: false },
      ivRank: { pctile: 45, z: 0.4, iv: 0.35 },
      earningsHx: {
        events: [
          { date: "2026-08-05", surprisePct: 6.2, movePct: 0.041, pre10Pct: 0.02, pre15Pct: 0.031 },
          { date: "2026-11-04", surprisePct: 2.1, movePct: -0.02, pre10Pct: -0.03, pre15Pct: -0.04 },
        ],
        next: { date: NEXT, session: "PM", daysUntil: 7, impliedMovePct: 0.075, pre10Pct: null, pre15Pct: 0.05 },
      },
    },
  },
  x: {
    ivRow: { chg1dPct: 2.1, chg5dPct: 11.4, chg20dPct: 18.9, risingStreak: 4, tier: "trending" },
    earningsForecast: { outputs: { revenue: 2.5e9, eps: 1.31 }, baseline: { revenue: 2.2e9 }, sourcePeriod: { end: "2026-01-31" }, target: { end: "2027-01-31" } },
    peerEvents: [{ driver: "PEER", date: "2027-02-01", session: "PM", daysUntil: 4, expMovePct: 3.4 }],
  },
});
const say = ({ r, x }, skipMissing) => buildThesisUserMessage(r, "call", null, { ...x, skipMissing });
const line = (msg, head) => msg.split("\n").find((l) => l.startsWith(head)) || "";

t("a name with every figure reads word for word as before, bar the report moves", () => {
  const a = say(full(), true);
  const before = say(full(), false).split("\n");
  assert.deepEqual(a.split("\n").filter((l) => !before.includes(l)).map((l) => l.split(/[ (:]/).slice(0, 2).join(" ")), ["NEXT EARNINGS", "PRE-EARNINGS DRIFT"], "only the two report-move lines differ");
  for (const head of ["PRICE", "TECHNICAL STRUCTURE", "OI POSITIONING", "FUNDAMENTALS", "NEXT EARNINGS", "PRE-EARNINGS DRIFT", "SITE EARNINGS FORECAST", "PEER EARNINGS", "OPTIONS / IV", "IV MOMENTUM"]) assert.ok(line(a, head), `${head} is in the fixture`);
  assert.equal(line(a, "FUNDAMENTALS:"), "FUNDAMENTALS: EPS growth +15.2% YoY, revenue +9.1% YoY, analyst target $120 (+20.0% vs spot), P/E 24.4, FCF positive, short interest 12% of float, div yield 1.1%, beta 1.21.");
});

// Every figure alone: what the old text said when it was missing, and that the
// new text differs from the full one only by that figure.
const ONE = [
  ["r.data.fundamentals.earningsGrowthYoy", "EPS growth +0.0% YoY"],
  ["r.data.fundamentals.revenueGrowthYoy", "revenue +0.0% YoY"],
  ["r.data.fundamentals.targetMeanPrice", "analyst target $0 (-100.0% vs spot)"],
  ["r.data.fundamentals.trailingPE", "P/E 0.0"],
  ["r.data.fundamentals.beta", "beta 0.00"],
  ["r.data.fundamentals.fiftyTwoWeekLow", "77% of 52-wk range"],
  ["r.data.technicals.rsi", "RSI 0,"],
  ["r.data.technicals.sma.sma50", "above 50D SMA", 2], // PRICE and its distance under TECHNICAL STRUCTURE
  ["r.data.technicals.volume.rvol", "volume 0.0x normal"],
  ["r.data.technicals.srPrior.s20", "prior 20-day low (support) $0.00"],
  ["r.data.technicals.srPrior.r20", "broke above the prior 20-day high $0.00"],
  ["r.streakRow.current.cumulativePct", "(+0.0% cumulative)"],
  ["r.data.oiTrackerRow.cpRatio", "total OI 0.00 C/P"],
  ["r.data.oiTrackerRow.callWall.oi", "call wall $110 (0 OI)"],
  ["r.data.oiTrackerRow.putWall.strike", "put wall $null"],
  ["r.data.ivRank.pctile", "ATM IV 0th percentile"],
  ["r.data.ivRank.z", "(z 0.0)"],
  ["r.data.earningsHx.next.impliedMovePct", "the straddle already implies a ±0.0% move"],
  ["r.data.earningsHx.next.pre15Pct", "current run-up into this print: +0.0% so far"],
  ["x.ivRow.chg1dPct", "1d +0.0%"],
  ["x.ivRow.chg5dPct", "5d +0.0%"],
  ["x.ivRow.chg20dPct", "20d +0.0%"],
  ["x.earningsForecast.outputs.revenue", "revenue $0M"],
  ["x.earningsForecast.outputs.eps", "EPS $0.00"],
];
t(`${ONE.length} figures, each missing alone: left out, nothing else changes`, () => {
  const whole = say(full(), true).split("\n");
  for (const [path, falseZero, lines = 1] of ONE) {
    const one = set(full(), path, null);
    assert.ok(say(one, false).includes(falseZero), `${path}: the old text said "${falseZero}"`);
    const msg = say(one, true);
    assert.ok(!msg.includes(falseZero), `${path}: "${falseZero}" is gone`);
    assert.doesNotMatch(msg, /null|undefined|NaN/, path);
    const kept = msg.split("\n");
    const changed = whole.filter((l) => !kept.includes(l));
    assert.equal(changed.length, lines, `${path}: only its own line changes`);
    for (const l of kept) if (!whole.includes(l)) assert.ok(changed.some((c) => l.split(":")[0] === c.split(":")[0]), `${path}: no new line`);
    for (const gone of ["", undefined]) assert.equal(say(set(full(), path, gone), true), msg, `${path}: ${JSON.stringify(gone)} reads as missing too`);
  }
});

t("a name with no figures shows none", () => {
  const f = full();
  for (const [path] of ONE) set(f, path, null);
  for (const p of ["shortPercentOfFloat", "dividendYield", "freeCashFlow", "fiftyTwoWeekHigh"]) f.r.data.fundamentals[p] = null;
  for (const p of ["sma20", "sma100"]) f.r.data.technicals.sma[p] = null;
  f.r.data.oiTrackerRow = { callWall: { strike: 110, oi: null }, putWall: null, cpRatio: null, score: null };
  f.r.data.earningsHx.next.pre10Pct = null;
  f.r.data.earningsHx.events = [];
  const msg = say(f, true);
  for (const head of ["FUNDAMENTALS:", "PRE-EARNINGS DRIFT", "SITE EARNINGS FORECAST", "IV MOMENTUM"]) assert.equal(line(msg, head), "", `${head} has nothing to say`);
  assert.equal(line(msg, "PRICE:"), "PRICE: spot $100.00.");
  assert.match(line(msg, "TECHNICAL STRUCTURE:"), /^TECHNICAL STRUCTURE: 3-day green streak — [a-z ]+\.$/);
  assert.equal(line(msg, "NEXT EARNINGS:"), `NEXT EARNINGS: ${NEXT} (PM), 7d out.`);
  assert.match(line(msg, "OI POSITIONING"), /: call wall \$110 — heavy walls/);
  assert.doesNotMatch(msg, /null|undefined|NaN|\$0\b|[+±-]?\b0\.0+%|\b0\.0\b/);
});

t("a fund: no target, growth or P/E is made up", () => {
  const f = full();
  Object.assign(f.r, { sym: "SPY" });
  f.r.data.fundamentals = { name: "SPDR S&P 500 ETF", earningsGrowthYoy: null, revenueGrowthYoy: null, targetMeanPrice: null, trailingPE: 26.1, beta: null, dividendYield: 1.1 };
  f.r.data.earningsHx = null;
  f.x = {};
  assert.equal(line(say(f, true), "FUNDAMENTALS:"), "FUNDAMENTALS: P/E 26.1, div yield 1.1%.");
  assert.equal(line(say(f, false), "FUNDAMENTALS:"), "FUNDAMENTALS: EPS growth +0.0% YoY, revenue +0.0% YoY, analyst target $0 (-100.0% vs spot), P/E 26.1, div yield 1.1%, beta 0.00.");
});

t("report moves and run-ups are percent, not fractions", () => {
  const msg = say(full(), true), old = say(full(), false);
  assert.match(line(msg, "NEXT EARNINGS"), /7d out — the straddle already implies a ±7\.5% move\.$/);
  assert.match(line(msg, "PRE-EARNINGS DRIFT"), /\(avg -0\.4% over .*current run-up into this print: \+5\.0% so far\.$/);
  assert.match(line(old, "NEXT EARNINGS"), /±0\.1% move/, "the old text, 100 times too small");
  assert.match(line(old, "PRE-EARNINGS DRIFT"), /current run-up into this print: \+0\.1% so far/);
});

t("a real zero still shows", () => {
  const f = full();
  f.r.data.earningsHx.events = []; f.r.data.earningsHx.next.impliedMovePct = null;
  for (const p of ["r.data.fundamentals.earningsGrowthYoy", "r.data.fundamentals.revenueGrowthYoy", "r.data.fundamentals.beta", "r.data.technicals.volume.rvol", "r.data.ivRank.pctile", "r.data.ivRank.z", "x.ivRow.chg1dPct", "x.earningsForecast.outputs.eps", "r.data.earningsHx.next.pre15Pct"]) set(f, p, 0);
  const msg = say(f, true);
  assert.equal(msg, say(f, false).replace(" — the straddle already implies a ±0.0% move", ""));
  for (const s of ["EPS growth +0.0% YoY", "revenue +0.0% YoY", "beta 0.00", "volume 0.0x normal", "0th percentile (z 0.0)", "1d +0.0%", "EPS $0.00", "+0.0% so far"]) assert.ok(msg.includes(s), s);
});

t("a missing 15-day run-up falls back to the 10-day one", () => {
  const f = set(set(full(), "r.data.earningsHx.events.0.pre15Pct", null), "r.data.earningsHx.events.0.pre10Pct", 0.08);
  // Averages 8% and -4% (the old text averaged 0 and -0.04 points).
  assert.match(line(say(f, true), "PRE-EARNINGS DRIFT"), /\(avg \+2\.0% over/);
  assert.match(line(say(f, false), "PRE-EARNINGS DRIFT"), /\(avg -0\.0% over/);
});

t("peer reports: a missing typical move is left out, and the second estimate is used", () => {
  const spill = (expA, expB) => ({ upcoming: [{ driver: "PEER", date: "2027-02-01", session: "PM", daysUntil: 4, impliedMovePct: null, followers: [{ follower: "FULL", pairQualified: true, expA, expB }] }] });
  const ev = (a, b, skipMissing) => graderContextBuilder({ spillover: spill(a, b), skipMissing })("FULL").peerEvents[0];
  assert.equal(ev(2.2, null, true).expMovePct, 2.2);
  assert.equal(ev(2.2, 3.4, true).expMovePct, 3.4);
  assert.equal(ev(null, null, true).expMovePct, null);
  assert.equal(ev(2.2, null, false).expMovePct, 0, "the old read stopped at the missing one");
  const f = full(); f.x.peerEvents = [ev(null, null, true)];
  assert.equal(line(say(f, true), "PEER EARNINGS"), "PEER EARNINGS IN THE HOLD (validated ripple pairs): PEER reports 2027-02-01 PM (4d) — a peer print can move this stock before its own news does.");
  const fc = (revenue) => graderContextBuilder({ skipMissing: true, earningsForecast: { companies: [{ symbol: "FULL", forecast: { status: "ok", outputs: { revenue, eps: 1 } } }] } })("FULL").earningsForecast;
  assert.equal(fc(null), undefined, "a forecast with no sales figure is no forecast");
  assert.ok(fc(2.5e9));
});

// The grade's short interest vote (same switch). `si` is FINRA's row, `f` what
// Yahoo gave; the bars rise 5% over the last five sessions.
const recent = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
const finra = (o = {}) => ({ source: "FINRA", settlementDate: recent, sharesShort: 120, priorSharesShort: 100, changePct: 20, daysToCover: 2, percentFloat: null, ...o });
const name = (si, f = {}) => ({ spot: 105, fundamentals: { ...f, ...(si ? { shortInterest: si } : {}) }, _bars: [100, 101, 102, 103, 104, 105].map((c) => ({ c })) });

t("short interest: no share-of-float figure, no vote (a fund)", () => {
  const fund = name(finra(), { shortPercentOfFloat: null });
  const now = shortInterestVote(fund, true), old = shortInterestVote(fund, false);
  assert.deepEqual([now.vote, now.ok, now.value], [0, false, null]);
  assert.match(now.note, /no vote/);
  assert.deepEqual([old.vote, old.ok], [-1, true], "the old vote took the point");
  assert.match(old.value, /^0% float/);
});

t("short interest: Yahoo's figure is used when FINRA's row has none", () => {
  const covering = name(finra({ sharesShort: 80, changePct: -20 }), { shortPercentOfFloat: 22 });
  assert.equal(shortInterestVote(covering, true).vote, 1);
  assert.match(shortInterestVote(covering, true).value, /^22% float/);
  assert.equal(shortInterestVote(covering, false).vote, 0, "the old vote could never give the point");
  assert.equal(shortInterestVote(name(finra(), { shortPercentOfFloat: 22 }), true).vote, -1, "shorts building still costs the point");
  // A missing share count is not shorts covering.
  assert.equal(shortInterestVote(name(finra({ sharesShort: null, changePct: null }), { shortPercentOfFloat: 22 }), true).vote, 0);
});

t("short interest: a name with FINRA's figure votes as before, a real zero counts, an old report does not", () => {
  for (const pf of [0, 3, 15, 40]) for (const now of [70, 97, 100, 104, 130]) for (const d of [name(finra({ percentFloat: pf, sharesShort: now, changePct: now - 100 })), name(null, { shortPercentOfFloat: pf, sharesShort: now, sharesShortPriorMonth: 100, shortRatio: 2, dateShortInterest: recent })]) {
    assert.deepEqual(shortInterestVote(d, true), shortInterestVote(d, false));
    assert.equal(shortInterestVote(d, true).ok, true);
  }
  for (const d of [name(finra({ percentFloat: 20, settlementDate: "2026-01-15" })), name(null), {}, null]) {
    assert.deepEqual(shortInterestVote(d, true), shortInterestVote(d, false));
    assert.equal(shortInterestVote(d, true).ok, false);
  }
});

t("short interest: the build log counts funds and stocks, never names", () => {
  const chains = { SPY: name(finra()), DRAM: name(finra({ sharesShort: 90 })), NVDA: name(finra({ percentFloat: 1.2 })), ANT: name(finra({ sharesShort: 100 })), QQQ: name(null) };
  assert.deepEqual(shortFloatGaps(chains), { funds: 2, stocks: 1, lifted: 1 });
});

t("the switch, its Owner Settings row, the stamp and the dated note", () => {
  assert.equal(PICKS_GRADER_SKIP_MISSING, true);
  assert.equal(say(full(), undefined), say(full(), true), "on by default");
  assert.match(PICKS_GRADER_CONTEXT_VERSION, /^2027-01-06-full:.*,gaps(,nofunds)?$/);
  const app = readFileSync(new URL("./render/app-js.mjs", import.meta.url), "utf8");
  assert.ok(app.includes(`'${PICKS_GRADER_CONTEXT_VERSION}': { since:'2027-01-06'`));
  const row = OWNER_SETTINGS.find((d) => d.key === "PICKS_GRADER_SKIP_MISSING");
  assert.ok(row && row.default === true && row.picks === true && row.confirm === true && row.impact === "high" && row.scope === "build");
  const off = spawnSync(process.execPath, ["--input-type=module", "-e", "const c = await import(process.argv[1]); console.log(JSON.stringify([c.PICKS_GRADER_SKIP_MISSING, c.PICKS_GRADER_CONTEXT_VERSION]));", fileURLToPath(new URL("../lib/top-picks-config.mjs", import.meta.url))], { env: { ...process.env, PICKS_GRADER_SKIP_MISSING: "0", PICKS_GRADER_FUND_STRESS: "1" }, encoding: "utf8" });
  const [on, stamp] = JSON.parse(off.stdout);
  assert.equal(on, false);
  assert.match(stamp, /^2026-12-22-full:.*,group$/, "off = the stamp as before");
});

console.log(`grader missing figures smoke: ${n} checks passed`);
