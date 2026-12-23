// The one pass rule (2026-12-23), for everything on the site that is logged
// or run on paper first and may later move a pick or a live rule: the shadow
// signals, dealer gamma's size test, grade v2, the news event types, the
// company storylines, the self-improving loop's inputs and challengers, and
// the engine variants.
//
//   t 2.5 or more   "watch": worth a look, moves nothing.
//   t 3 or more, on 126 trading days of results nobody had looked at when the
//                   test was set up: may move a pick, and only with the
//                   Owner's yes where the test asks for one.
//   judged once     on the day the 126 days are in, whatever the read says
//                   that day. The verdict is stored with its date and is never
//                   worked out again. Before this a test was read afresh at
//                   every build, and the first lucky day settled it: noise
//                   checked after each of 30 to 200 trades clears a 5% test
//                   about 26% of the time.
//   a second try    uses new days only, and there are at most four tries, so
//                   noise passes at most about 1 time in 20 over all of them
//                   (t 3 on a dozen dates is a 1.2% fluke).
//   200 a side      closed trades in each group before the engines page says
//                   whether bigger size does better, and closed held-back
//                   trades of one kind before it says a gate helped or cost.
//
// Each test keeps its own other conditions (effect size, both halves, the
// false-discovery check). Rule cards (lib/engines/rule-cards.mjs) follow the
// same idea: read on their own date, not before.
//
// Pure, no imports, no network, no AI.

export const PASS_RULE = Object.freeze({ watchT: 2.5, passT: 3, days: 126, fdr: 0.1, tests: 4, sizeSide: 200 });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// The stored verdicts: { testId: [{ on, verdict, ... }, ...] }, oldest first.
// They ride grades-daily.json beside the rows they were judged on (`verdicts`),
// so the evidence and its verdicts are kept, copied and wiped together.
export function parseVerdicts(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, list] of Object.entries(raw)) {
    const ok = (Array.isArray(list) ? list : []).filter((v) => v && DATE_RE.test(String(v.on)) && typeof v.verdict === "string");
    if (ok.length) out[id] = ok;
  }
  return out;
}

// Where a test stands. n: which try this is (1 to 4). since: only results
// after this date count toward it (null: all of them). last: the newest
// verdict. over: no further try, because it passed or used its four.
export function testOf(book, id, rule = PASS_RULE) {
  const list = Array.isArray(book?.[id]) ? book[id] : [];
  const last = list.at(-1) || null;
  return { n: Math.min(list.length + 1, rule.tests), since: last?.on || null, last, over: last?.verdict === "pass" || list.length >= rule.tests };
}

// Writes a verdict down. Returns it, or null when the test is over or was
// already judged on that date or later: a verdict is never replaced.
export function recordVerdict(book, id, on, verdict, read = {}, rule = PASS_RULE) {
  const t = testOf(book, id, rule);
  if (!book || t.over || !DATE_RE.test(String(on)) || !verdict || (t.since && on <= t.since)) return null;
  const row = { on, verdict, ...read };
  (book[id] ||= []).push(row);
  return row;
}
