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
  // Limits for the whole book: the bad-day limit is only as good as the
  // estimate under it, so that card reads the estimate. The tech cap is off by
  // the Owner's choice (2026-12-23), so Reversion, which only the cap touches,
  // has no such step and the page does not show the second card. The card
  // stays for the day the cap is switched on: it is read across every engine
  // the cap holds back, on the loss it is there to make smaller.
  freeze({
    id: "booklimits", engines: ["earnings", "macro", "technicals", "fundamentals", "flow", "downside"], date: "2027-01-13", match: "limits for the whole book",
    measure: "share of trading days on which the whole paper book lost more than the 1-in-20 bad day set the day before, less the same share for last year's days replayed alone (both are kept in the engines' record)",
    unit: "points of days", expected: -1.5, smallest: -0.5, decide: "2028-06-16",
    basis: "the engines' whole book at live sizes over 5,002 days, 2007 to 2026: 5.0% of days with the larger of the two (the same before and from 2017) against 6.6% with the replay alone, and 6.3% against 9.1% with VIX at 20 or more. The 2% limit itself is a judgment call and is not shown to cut losses dependably: over 19 monthly check days on our own list the engines' worst drop was smaller with it on 7, and on S&P 500 members of the time on 4 of 7, while the profit changed by no more than luck (t -0.2). Read its held-back trades, kept as shadow trades, beside this. The step's other limit, a 20% cap across the three tech groups, is built but off by the Owner's choice: it cost $11,173 a year, with less profit on 16 of the 19 check days",
  }),
  freeze({
    id: "techcap", engines: ["reversion"], date: "2027-01-13", match: "limits for the whole book",
    measure: "average loss of the signal engines on days the Nasdaq 100 falls 1% or more while, without the cap, over 20% of the account would be in their tech longs: the bench over the live dates, cap on against cap off",
    unit: "% change in the average loss", expected: -8, smallest: -4, decide: "2028-06-16",
    basis: "off by the Owner's choice (2026-12-23), so this is read only if the cap is switched on (Owner Settings). The 2007 to 2026 bench at live sizes: $62,000 against $68,000 over 30 such days, with the highest share of the account in tech longs at 23% against 32%. It is not free: over 19 monthly check days the engines made $11,173 a year less with it (t -2.6, less on 16 of the 19), their worst drop went from 11.6% to 11.5% of the account, and what it held back did about as well as what it let through. On S&P 500 members of the time it was never reached. Drop it if the held-back trades, kept as shadow trades, have clearly beaten the others by then",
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
