#!/usr/bin/env node
// Rule cards (lib/engines/rule-cards.mjs): every engine rules step dated
// 2026-12-22 or later says what it should do before its results are in.
// Run: node scripts/rule-cards-smoke.mjs (scripts/engines-smoke.mjs, which
// every pull request runs, runs it too). No network, no AI.
import assert from "node:assert/strict";
import { ENGINES, engineSwitches, engineSpecs } from "../lib/engines/config.mjs";
import { navPlan, navSpecs } from "../lib/engines/nav-sizing.mjs";
import { buildEnginesView } from "../lib/engines/index.mjs";
import { emptyState } from "../lib/engines/book.mjs";
import { RULE_CARDS, RULE_CARDS_SINCE, CARD_EXAMPLE, cardFor, cardProblems, cardView, checkRuleCards, stepsOf } from "../lib/engines/rule-cards.mjs";

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// ---- the real registry: as shipped, and with per-engine sizing on top (its
// steps go in at run time, so they are read the way a run reads them) --------
const sw = engineSwitches({});
const shipped = engineSpecs(sw.fixes, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
const sized = navSpecs(shipped, navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: "2026-12-22T15:00:00Z" }));
for (const [name, specs] of [["every switch on", ENGINES], ["as shipped", shipped], ["with per-engine sizing", sized]]) {
  const missing = checkRuleCards(specs).filter((p) => !/fits no rules step/.test(p));
  if (missing.length) throw new Error(`Engine rules without a complete rule card (${name}):\n\n${missing.join("\n\n")}`);
  checks++;
}
// A card has to fit a real step in one of the three; the sized registry
// carries the most steps.
const orphans = checkRuleCards(sized).filter((p) => /fits no rules step/.test(p)).filter((p) => checkRuleCards(ENGINES).includes(p));
if (orphans.length) throw new Error(orphans.join("\n"));
checks++;
ok(Object.values(sized).reduce((n, s) => n + stepsOf(s.rules).length, 0) > 60, "the walk reaches the whole rules chain");
ok(RULE_CARDS_SINCE === "2026-12-22", "the start date does not move: moving it later would excuse a step");

// ---- the check itself, on made-up engines ----------------------------------
const old = { n: 4, date: "2026-12-07", note: "New rules (old pack): something.", before: { n: 1, date: "2026-11-17", note: "First rules." } };
const step = (over = {}) => ({ n: 5, date: "2027-01-05", note: "New rules (tighter stop): share trades stop 2 ATR under the entry.", before: old, ...over });
const card = Object.freeze({ id: "tightstop", engines: ["technicals"], date: "2027-01-05", match: "tighter stop", measure: "average result a trade after costs, new rule against old", unit: "points a trade", expected: 0.4, smallest: 0.2, decide: "2027-04-30", basis: "2007-2026 bench, 1,158 share trades" });
const specs = (rules) => ({ technicals: { rules } });
eq(checkRuleCards(specs(old), []), [], "steps before the start date need no card");
{
  const [p] = checkRuleCards(specs(step()), []);
  ok(/Rules 5 on technicals \(2027-01-05/.test(p) && /has no rule card/.test(p) && /effect you expect, the smallest effect that matters and the date it is decided/.test(p) && p.includes(CARD_EXAMPLE), "a step with no card fails and says what to add");
}
eq(checkRuleCards(specs(step()), [card]), [], "a complete card satisfies it");
ok(checkRuleCards(specs({ n: 1, date: "2027-02-01", note: "First rules: a new engine." }), []).length === 1, "a new engine's first rules need one too");
for (const field of ["expected", "smallest", "decide", "measure", "unit", "basis"]) {
  const { [field]: _, ...rest } = card;
  ok(checkRuleCards(specs(step()), [rest]).some((p) => p.includes(`${field}:`)), `a card without ${field} fails`);
}
for (const [why, over] of [["no effect at all", { expected: 0 }], ["a number written as text", { expected: "0.4" }], ["the smallest effect over the expected one", { smallest: 0.5 }], ["opposite directions", { smallest: -0.1 }], ["a decision before the step", { decide: "2027-01-05" }], ["a decision years out", { decide: "2029-01-05" }], ["a date that does not exist", { decide: "2027-02-30" }], ["a verdict without its read", { decided: { date: "2027-04-30", verdict: "keep" } }], ["a verdict before its date", { decided: { date: "2027-04-29", verdict: "keep", read: "+0.5 points over 90 trades" } }]]) {
  ok(cardProblems({ ...card, ...over }).length === 1, `refused: ${why}`);
}
eq(cardProblems({ ...card, expected: -3, smallest: -1 }), [], "an effect can be a drop, such as a smaller worst loss");
eq(cardProblems({ ...card, decided: { date: "2027-04-30", verdict: "drop", read: "-0.1 points over 210 trades" } }), []);
ok(/fits no rules step on technicals/.test(checkRuleCards(specs(old), [card])[0]), "a card that fits no step is named");
ok(checkRuleCards(specs(step()), [card, { ...card, id: "second" }]).some((p) => /fits two rule cards/.test(p)), "two cards on one step are named");
ok(checkRuleCards(specs(step()), [card, card]).some((p) => /Two rule cards are called/.test(p)));
{
  // Two steps on one day stay apart by their words.
  const both = { n: 6, date: "2027-01-05", note: "New rules (more room): ten slots.", before: step() };
  ok(checkRuleCards(specs(both), [card]).length === 1 && checkRuleCards(specs(both), [card, { ...card, id: "room", match: "more room" }]).length === 0, "each step on a day needs its own card");
}

// ---- what the page shows ---------------------------------------------------
eq(cardView("technicals", old, "2027-05-01", [card]), null, "an older step shows only its note");
eq(cardView("technicals", step(), "2027-05-01", []), { missing: true });
eq([cardView("technicals", step(), "2027-04-29", [card]).due, cardView("technicals", step(), "2027-04-30", [card]).due], [false, true], "due from the decision date");
ok(cardView("technicals", step(), "2027-05-01", [{ ...card, decided: { date: "2027-04-30", verdict: "keep", read: "+0.5 points" } }]).due === false, "a decided card is not due");
{
  const rules = { n: 99, date: "2027-01-05", note: "New rules (tighter stop).", before: ENGINES.technicals.rules };
  const view = buildEnginesView({ record: { open: [], closed: [] }, state: emptyState(), ctx: {}, builtAtIso: "2027-01-06T16:00:00Z", specs: { ...ENGINES, technicals: { ...ENGINES.technicals, rules } } });
  const steps = view.engines.find((e) => e.id === "technicals").rules.steps;
  const first = buildEnginesView({ record: { open: [], closed: [] }, state: emptyState(), ctx: {}, builtAtIso: "2027-01-06T16:00:00Z", specs: { ...ENGINES, technicals: { ...ENGINES.technicals, rules: { n: 1, date: "2027-01-05", note: "First rules." } } } });
  ok(first.engines.find((e) => e.id === "technicals").rules.steps.length === 1, "a new engine's first rules show with their card");
  ok(steps[0].n === 2 && steps.at(-1).card.missing === true && steps.filter((s) => s.date < RULE_CARDS_SINCE).every((s) => !("card" in s)), "the page file carries the card on the step");
}
eq(cardFor("macro", step(), [card]), null, "a card counts only on its own engines");

console.log(`rule cards smoke: ok (${checks} checks, ${RULE_CARDS.length} card${RULE_CARDS.length === 1 ? "" : "s"})`);
