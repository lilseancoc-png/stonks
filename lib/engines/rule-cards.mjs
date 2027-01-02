// Rule cards (2026-12-22): what each hand-made engine rule is meant to do,
// written down before its results are in.
//
// Every dated rules step on an engine (lib/engines/config.mjs packs, trials
// and layers, and the steps lib/engines/nav-sizing.mjs puts in) carries a
// note saying what changed. A note alone can't fail: whatever happens next,
// some reading of it looks fine. From RULE_CARDS_SINCE on, a step also needs
// a card here with
//   expected   the effect it should have, as a number
//   smallest   the smallest effect worth keeping the rule for
//   decide     the date the result is read and the rule is kept or dropped
// scripts/rule-cards-smoke.mjs fails when a step has no card, and
// scripts/engines-smoke.mjs (which every pull request runs) runs it. Steps
// dated earlier are left as they are.
//
// The cards change nothing an engine does. The Strategy engines page shows
// them under "Rules changed by hand", with "Decision due" once the date has
// passed. A card is read once, on that date and not before (an early good
// month is luck too often, lib/pass-rule.mjs; the check refuses a `decided`
// dated before `decide`). Then add `decided` and leave the rest as written:
// moving `expected` or `decide` after results arrive defeats the point.
//
// Pure, no network, no AI.

export const RULE_CARDS_SINCE = "2026-12-22";
export const CARD_MAX_DAYS = 550; // a decision date further out is not one

const freeze = Object.freeze;

// One entry per rules step (one entry may cover the same step on several
// engines).
//   id        short name
//   engines   the engines the step is on
//   date      the step's own date
//   match     words from the step's note, so two steps on one day stay apart
//   measure   what is compared with what, in plain words
//   unit      the unit of `expected` and `smallest`
//   basis     where the expected number comes from (a bench run, a study, or
//             "judgment" when there is none)
//   decided   later: { date, verdict: "keep" | "change" | "drop", read }
export const RULE_CARDS = freeze([
  // The numbers are lower than the test's on purpose: half of the TLT leg
  // (t 3.6) and a quarter of the SPY leg (t 2.5), since tested effects shrink.
  freeze({
    id: "monthend", engines: ["macro"], date: "2026-12-22", match: "the month-end rebalance",
    measure: "average result a trade on the month-end trial's closed trades, both legs together, as a % of the shares bought",
    unit: "% a trade", expected: 0.2, smallest: 0.1, decide: "2028-06-16",
    basis: "SPY and TLT daily closes, 2006 to October 2026: TLT +0.50% (t 3.6), SPY +0.53% (t 2.5) over the two sessions, before costs. About 12 trades by the decision date, too few to prove it alone, so the same test is re-run on the newer closes beside them",
  }),
  freeze({
    id: "stockpay", engines: ["fundamentals"], date: "2026-12-22", match: "stock pay counted as a cost",
    measure: "21-session rank skill of the cash flow yield after stock pay (fcfPay) less that of the reported yield (fcfRep), on the Factor lab's weekly rows",
    unit: "rank correlation", expected: 0.005, smallest: 0.002, decide: "2028-06-16",
    basis: "judgment: no history of stock pay was tested. In the Factor lab's 500-company history test (194 months to 2026) the reported cash flow yield had a one-month rank skill of +0.013 (t 1.4) and issuing few new shares +0.019 (t 2.3), and stock pay is new shares. About 7.5% of the rank, so the effect is small and will not be proven by the date: it stays unless the reported yield ranks better",
  }),
  freeze({
    id: "orderflow", engines: ["flow"], date: "2026-12-22", match: "order flow clean-up",
    measure: "average result of a share trade on every covered stock logged within 4% under its call wall (one case a stock every 7 sessions, bought at the next open, 2 ATR stop, 20 sessions at most), sold at 3 ATR less sold at the wall; the gamma set-up's own trades, real and shadow, are read beside it",
    unit: "points a trade", expected: 0.25, smallest: 0.1, decide: "2027-12-15",
    basis: "half of a 0.51-point gap (+0.79% against +0.28%, t 4.9) over 110,000 stock-days since 2006, any stock on any day. Against it: on the 51 gamma cases of May and June 2026 the wall target lost less (-0.65% against -3.53%). The set-up alone trades too rarely to settle it. The step's other half, no points for short-sale volume, is not measured here: it stays logged as a test signal",
  }),
  // The core rebalance: the Trend follower only tops up, the other two also
  // trim, so each is judged on what its own rule is for.
  freeze({
    id: "coretopup", engines: ["trend"], date: "2026-12-22", match: "core rebalance",
    measure: "the Trend follower's result over 2027 with the top-ups less the same holdings left at the size they opened with, as a share of the account",
    unit: "% of the account", expected: 0.2, smallest: 0.1, decide: "2028-01-07",
    basis: "about half of the Trend follower's own share in the 2008-2026 bench: median +$34K on a $10M account over 12 months across 214 overlapping starts (better in 62%, no difference in 14%, worst -$190K). One year mostly shows which way the market went, so the same test is re-run on the newer closes beside it",
  }),
  freeze({
    id: "coretrimmom", engines: ["momentum"], date: "2026-12-22", match: "core rebalance",
    measure: "size of the Momentum basket's daily swings as a share of the account with the monthly resize, against the same holdings never resized, counted from when each holding is at full size",
    unit: "% change in the daily swings", expected: -5, smallest: -3, decide: "2028-06-16",
    basis: "half of the 2008-2026 bench over windows of this length: median -10%, and a cut of 3% or more in 89% of 209 overlapping starts. The worst drop is noisier (median -17%, from 0 to -41% in the middle 80%). It costs dollars when winners run: $4.90M against $5.59M over 19 years",
  }),
  freeze({
    id: "coretrimrot", engines: ["rotation"], date: "2026-12-22", match: "core rebalance",
    measure: "size of the Rotation's daily swings as a share of the account with the monthly resize, against the same holdings never resized, counted from when each holding is at full size",
    unit: "% change in the daily swings", expected: -2.5, smallest: -1, decide: "2028-06-16",
    basis: "half of the 2008-2026 bench over windows of this length: median -5% across 209 overlapping starts, larger swings in 14% of them. The gain over 19 years is weak (t 1.5), so the same test is re-run on the newer closes beside it",
  }),
  // The gate should skip falls that go on, not falls that turn back.
  freeze({
    id: "storygate", engines: ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion", "downside"], date: "2026-12-22", match: "storyline pack",
    measure: "average 10-session move after market and sector once a serious or major storyline starts to escalate on bad news (the storyline record)",
    unit: "% over 10 sessions", expected: -0.3, smallest: -0.15, decide: "2027-12-15",
    basis: "judgment: no history of storylines exists. Closest tests on our own data: large falls on an earnings report fell a further 0.55% over 5 sessions (715 cases, t 2.6), falls on S&P 500 filings since 2016 went on by 0% to 0.2% over 10, and other large falls turned back by about 0.3%. Read with the gate's shadow trades; dropped if the average is at or above zero",
  }),
  // A rule that stops a trade is judged on what the trade would have done.
  freeze({
    id: "reactionlog", engines: ["macro"], date: "2026-12-30", match: "event rules",
    measure: "average move of SPY, the way the idea points, from the price the event desk logged its reaction idea at to the next session's 11:00 ET run, over every idea logged after a CPI or jobs surprise and not traded; the rule is right while this is a loss",
    unit: "% of SPY's price an idea", expected: -0.2, smallest: -0.05, decide: "2028-06-16",
    basis: "about half of the replay's average: 10 ideas from February 2024 to November 2026, from SPY's open on the report day to the next open, won 1 and lost 0.35% on average (2 of 10 and -0.45% on the corrected Kalshi guess). About five more ideas come by the decision date, too few alone, so the same replay is re-run on the newer reports beside them",
  }),
  freeze({
    id: "runindear", engines: ["earnings"], date: "2026-12-30", match: "run-in repair",
    measure: "average result a trade after costs of the pre-earnings run-ins bought as shares because the options were very rich, which the engine skipped before the step; the repair stays while this is a gain",
    unit: "% a trade", expected: 0.3, smallest: 0.1, decide: "2028-06-16",
    basis: "about half of what every up-side run-in made as shares: 628 reports of 75 stocks since 2018, bought at the first signal and sold before the report, +0.66% after costs (t 2.5; any stock in an uptrend made +0.81% over the same days, so this is no edge of its own). Runs with very rich options could not be split out: option prices are stored since May 2026 only",
  }),
  // The weekly parts aim at less luck in the check day, not at more return,
  // so each card is about how far the result lands from the average check day.
  freeze({
    id: "coreweektrd", engines: ["trend"], date: "2027-01-11", match: "weekly parts",
    measure: "how far the engine's result from January 11, 2027 to the decision date lands from the average of the same rules run on each of the 19 possible check days: the four parts' distance less the distance of one check at month-end",
    unit: "points a year", expected: -0.5, smallest: -0.25, decide: "2028-07-07",
    basis: "it missed its test and went in by the owner's choice on December 28, 2026: over 19 years the parts made 11.33% a year against 10.86% for the average check day, 0.47 apart where the limit was 0.25. Expected is half of the 2007-2026 test through the engine's own code with the 15% volatility target it runs with: over 375 sessions the parts landed a median 1.0 point a year closer than one month-end check, closer in 83% of 218 overlapping starts. It says nothing about return: parts starting one to three sessions later landed 0.23 below to 0.98 above the average day, and one check at month-end made 12.12%",
  }),
  freeze({
    id: "coreweekmom", engines: ["momentum"], date: "2027-01-11", match: "weekly parts",
    measure: "how far the engine's result from January 11, 2027 to the decision date lands from the average of the same rules run on each of the 19 possible check days: the four parts' distance less the distance of one check at month-end",
    unit: "points a year", expected: -1.4, smallest: -0.7, decide: "2028-07-07",
    basis: "half of the 2007-2026 test through the engine's own code on S&P 500 members at the time: over 375 sessions the parts landed a median 2.7 points a year closer than one month-end check, closer in 80% of 218 overlapping starts. It says nothing about return: over 19 years the parts made 10.70% a year against 10.62% for the average check day, and parts starting one or two sessions later made 9.67% and 11.82%",
  }),
  freeze({
    id: "coreweekrot", engines: ["rotation"], date: "2027-01-11", match: "weekly parts",
    measure: "how far the engine's result from January 11, 2027 to the decision date lands from the average of the same rules run on each of the 19 possible check days: the four parts' distance less the distance of one check at month-end",
    unit: "points a year", expected: -0.65, smallest: -0.3, decide: "2028-07-07",
    basis: "half of the 2007-2026 test through the engine's own code: with the 15% volatility target it runs with, over 375 sessions the parts landed a median 1.3 points a year closer than one month-end check, closer in 81% of 218 overlapping starts. It says nothing about return: over 19 years the parts made 9.08% a year against 9.32% for the average check day",
  }),
]);

export const CARD_EXAMPLE = `{ id: "tightstop", engines: ["technicals"], date: "2027-01-05", match: "tighter stop",
  measure: "average result a trade after costs, Technicals shares opened after the step against the bench run of the same dates on the old rule",
  unit: "points a trade", expected: 0.4, smallest: 0.2, decide: "2027-04-30",
  basis: "2007-2026 bench, 1,158 share trades: +0.9% a trade against +0.5%" }`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (d) => typeof d === "string" && DATE_RE.test(d) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const text = (v, min) => typeof v === "string" && v.trim().length >= min;
const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v !== 0;
const VERDICTS = ["keep", "change", "drop"];

// Every rules step of an engine, oldest first, its first rules included (a
// new engine is a new rule too).
export function stepsOf(rules) {
  const out = [];
  for (let x = rules; x; x = x.before) out.unshift({ n: x.n || 1, date: x.date || null, note: x.note || "" });
  return out;
}

export const cardFor = (engine, step, cards = RULE_CARDS) => cards.find((c) => c.engines?.includes(engine) && c.date === step.date && text(c.match, 1) && String(step.note).includes(c.match)) || null;

// What is wrong with one card, in words; empty when it is complete.
export function cardProblems(card) {
  const bad = [];
  if (!text(card?.id, 2)) bad.push("id: a short name");
  if (!Array.isArray(card?.engines) || !card.engines.length) bad.push("engines: the engines the step is on");
  if (!isDate(card?.date)) bad.push("date: the step's date");
  if (!text(card?.match, 4)) bad.push("match: words from the step's note");
  if (!text(card?.measure, 20)) bad.push("measure: what is compared with what");
  if (!text(card?.unit, 1)) bad.push("unit: the unit of the two numbers");
  if (!isNum(card?.expected)) bad.push("expected: the effect it should have, a number other than 0");
  if (!isNum(card?.smallest)) bad.push("smallest: the smallest effect worth keeping it for, a number other than 0");
  else if (isNum(card?.expected) && (Math.sign(card.smallest) !== Math.sign(card.expected) || Math.abs(card.smallest) > Math.abs(card.expected))) bad.push("smallest: the same direction as expected and no larger");
  if (!isDate(card?.decide)) bad.push("decide: the date the result is read (YYYY-MM-DD)");
  else if (isDate(card?.date)) {
    const days = (Date.parse(card.decide) - Date.parse(card.date)) / 86400000;
    if (days <= 0) bad.push("decide: after the step's own date");
    else if (days > CARD_MAX_DAYS) bad.push(`decide: within ${CARD_MAX_DAYS} days of the step`);
  }
  if (!text(card?.basis, 8)) bad.push("basis: where the expected number comes from");
  if (card?.decided != null && !(isDate(card.decided.date) && card.decided.date >= String(card.decide) && VERDICTS.includes(card.decided.verdict) && text(card.decided.read, 8))) bad.push(`decided: { date, verdict: ${VERDICTS.join(" / ")}, read }, dated on or after the decision date`);
  return bad;
}

// Every problem across a set of engine specs: a step with no card, a card
// with a field missing, two cards for one step, a card that fits no step.
export function checkRuleCards(specs, cards = RULE_CARDS, since = RULE_CARDS_SINCE) {
  const problems = [];
  const used = new Set(), ids = new Set();
  for (const card of cards) {
    const bad = cardProblems(card);
    if (bad.length) problems.push(`Rule card "${card?.id || "?"}" needs ${bad.join("; ")}.`);
    if (ids.has(card?.id)) problems.push(`Two rule cards are called "${card.id}".`);
    ids.add(card?.id);
  }
  for (const [engine, spec] of Object.entries(specs || {})) {
    for (const step of stepsOf(spec?.rules)) {
      if (!step.date || step.date < since) continue;
      const card = cardFor(engine, step, cards);
      if (!card) {
        problems.push(`Rules ${step.n} on ${engine} (${step.date}, "${step.note.slice(0, 90)}${step.note.length > 90 ? "..." : ""}") has no rule card. Add one to RULE_CARDS in lib/engines/rule-cards.mjs with the effect you expect, the smallest effect that matters and the date it is decided, for example:\n${CARD_EXAMPLE}`);
        continue;
      }
      const twin = cards.find((c) => c !== card && cardFor(engine, step, [c]));
      if (twin) problems.push(`Rules ${step.n} on ${engine} (${step.date}) fits two rule cards, "${card.id}" and "${twin.id}": make their match words differ.`);
      used.add(`${card.id}|${engine}`);
    }
  }
  for (const card of cards) for (const engine of Array.isArray(card?.engines) ? card.engines : []) {
    if (!used.has(`${card.id}|${engine}`)) problems.push(`Rule card "${card.id}" fits no rules step on ${engine}: check its engine, date and match words.`);
  }
  return problems;
}

// What the Strategy engines page shows for a step: the card with a `due` mark
// once its decision date has come and nothing is decided, or null (an older
// step). A step that should have a card and has none says so.
export function cardView(engine, step, today, cards = RULE_CARDS) {
  const card = cardFor(engine, step, cards);
  if (!card) return step.date && step.date >= RULE_CARDS_SINCE ? { missing: true } : null;
  const { measure, unit, expected, smallest, decide, basis, decided = null } = card;
  return { measure, unit, expected, smallest, decide, basis, decided, due: !decided && !!today && today >= decide };
}
