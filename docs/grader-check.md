# Blind check of the AI grader

A one-time test, approved by the Owner on 2026-12-22 for about $6 of AI use.

The Top Picks grader (Sonnet) makes the last call on every pick. Its question
opens with our own grade, and its instructions say an engine has "ALREADY graded
the name". In published tests some AI models lean toward a number they are shown
first and others do not (Bini and others, 2026, arXiv 2602.09362), so ours has to
be tested. If it leans, its grade adds little: it repeats our number in better
words.

**Report only.** It changes no pick, grade, gate or trade, and nothing on the
live side reads its file.

## What it does

For each stock the live grader graded that day, the same finished question is
asked again four times after the close:

| Read | What changes | What it shows |
| --- | --- | --- |
| `same` | nothing | how much a grade moves by chance |
| `nograde` | our total grade, conviction, pillar scores and market-policy score are taken out, and the instructions no longer say an engine graded or cleared the name | what our grade does to its grade |
| `blind` | also without our FOR / AGAINST votes, entry read, event check and strategy-engine book | what all our conclusions do together |
| `flip` | the `blind` question for the opposite trade | whether it tells the two sides apart |

Every reading (prices, growth, news, options, web research) stays in all four.
Model, settings and answer format are the live ones (`thesisGraderRequest` in
`build.mjs` builds both).

## How it runs

1. **Copy.** During a build, `captureForGraderCheck` saves each finished
   question and its live answer to a file outside `data/`
   (`GRADER_CHECK_CAPTURE`). It can't throw, and the build never reads it back.
2. **Save.** The last step of the build job (`scripts/grader-check.mjs`), after
   the data and the site are published, adds the copies to the Owner-only
   `grader-check.json` (store owner `grader-check`, pushed with the AI cost
   ledger; no build pushes or deletes it).
3. **Read.** Only in the build after the close does that step ask the four
   reads. The day's last picks run is over by then, and it is still the same UTC
   day, so the spend can't push a live grade onto the cheaper settings.

It finishes by itself at 40 stocks over 5 trading days, or 56 stocks, or when
the $6 is used, or after 2027-02-12. After that it only prints "finished".

## Money

- $6.00 in total, a hard stop. Spend is counted in the file and in the AI cost
  ledger, and the larger number is used, so a lost file can't restart it.
- $1.50 a day at most, and never past the $5.50 daily guard less $0.60 kept for
  the evening jobs.
- Before each read there must be room for every read in the air at $0.10, the
  most one can cost. A timeout counts at that price too, since it may be billed.
- Claude only, no backup model. It is in the bulk tier, so it is the first
  caller to stop when the day's AI budget runs short.
- A read costs about 2.7 cents, so a stock costs about 11 cents and the whole
  test about $4.50 to $6.

Off switch: Owner Settings, AI & cost, `AI_GRADER_CHECK`.

## How the result is read

Fixed on 2026-12-23, before the first read:

- **Our grade moves its grade** when `nograde` differs from the average of the
  live and `same` answers by 5 points or more on the 0 to 100 score, and the 95%
  range leaves out zero. It is ruled out when the whole range is inside 5 points
  either way. Anything else is "unclear".
- **All our conclusions**: the same rule for `blind`.
- **Direction**: it "often agrees with both sides" when more than a third of the
  stocks it scores 50+ blind also score 50+ for the opposite trade (10 or more
  such stocks needed).

The range redraws whole stocks, because one stock graded on three days is not
three separate readings. The log prints these averages, counts and dollars, never
a ticker or a side: Actions logs are public.

If our grade moves its grade, the proposal is to let the grader judge first and
see our grade after. That is a separate change with its own test and yes.

## Limits

- Only stocks that already passed our screen are graded, so it says nothing about
  the ones we never show it.
- The live question's web research was searched for the original side. It stays in
  the flipped question, which makes telling the sides apart a little easier.
- An event trade's question names our check for that side, so event trades are left
  out of the flipped comparison.
- It shows whether the grader leans on us, not whether its grades make money.
- If someone changes the grader's instructions, unread questions asked the old way
  are left out, and the smoke test fails until `SYSTEM_EDITS` matches.

Test: `node scripts/grader-check-smoke.mjs` (offline, made-up answers).
