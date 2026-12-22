# Memory turn watch

Added 2026-12-22 (owner: "add 1-4" from the emerging markets research,
item 4). Code: `lib/memory-turn.mjs`. Test: `node scripts/memory-turn-smoke.mjs`
(the RAM page card is also checked by `scripts/industry-trends-browser.mjs`).

Memory chips swing harder than any other part of the chip cycle, and memory
and storage makers (MU, SNDK, WDC) are among the covered names that move most with it.
The RAM prices page already showed wholesale spot and US retail prices. The
watch adds two free reads and one fixed rule set that says when the signs of a
turn line up, so the page, the shadow log and the AI grader all see the same
flag.

## The three signs

| Sign | Read from | Down sign | Up sign |
|---|---|---|---|
| DRAM spot, 30 days | the spot table already on the page (median 1-month change across chips) | -5% or lower | +5% or higher |
| Spot premium over contract | spot against TrendForce's contract table, chip by chip (median premium of the chips both tables carry) | 3% or lower | 10% or higher |
| Korea chip exports, year on year | Korea Customs Service's early 10- and 20-day trade reads | +10% or lower, or under half the mean of the three readings before (when that mean is +20% or more) | +20% or higher and not below that mean |

Two signs pointing the same way give a **Turn-down watch** or an **Upturn
watch**; fewer than two signs with data reads **Not enough data**; otherwise
**No turn signal**. The rules were set on 2026-12-22 before any test and are
not tuned to history: this is a watch, not a forecast. A carried (stale) read
never counts, a contract price more than 65 days older than spot gives no
premium, and a Korea read more than 40 days old is left out. The 65 days
are there because TrendForce's free contract table runs a month behind (on
2026-12-22 it showed 2H Oct, dated Oct 30; the newest month is for paying
members), so in a rising market the premium reads somewhat high. The spot
table's "eTT" rows (lower-grade chips at a fraction of the price) are never
set against a contract price.

Why these three: spot leads contract by weeks (buyers pay above contract when
supply is short, and the premium shrinks first when it loosens); Samsung and
SK hynix, both Korean, make most of the world's DRAM, and Korea publishes its
trade figures every ten days, well before the memory makers report.

## Sources

Both are free and keyless, read once a week by the Friday 11:30 ET Alt Data
workflow (`scripts/refresh-weekly-prices.mjs` → `writeRamPricesFile` in
`scripts/build.mjs`) through the page's existing fetch helper
(`fetchRamSourceHtml`). No new workflow, function or key.

- **DRAM contract prices**: TrendForce's public contract table
  (`www.trendforce.com/price/dram/dram_contract`, with `price_dram.html` as the
  fallback page). `parseTrendforceDramContract` reads item, session high, low,
  average and the average change; module rows (SO-DIMM) are kept for the table
  but have no chip key, so they never enter the premium. Chips are matched by
  generation, density and organisation (`dramPartKey`: "DDR4 16Gb (2Gx8)3200"
  and "DDR4 16Gb 2Gx8" are the same chip).
- **Korea Customs early reads**: the KDI Economic Information and Education
  Center copy of the Customs press releases ("수출입 현황 [잠정치]",
  `eiec.kdi.re.kr/policy/materialList.do`). `parseKoreaTradeList` finds the
  newest 10-day, 20-day or monthly read (the trade ministry's monthly
  "수출입 동향" and the ICT report are skipped); `parseKoreaTradeView` takes the
  chip line from the exports sentence only (the imports sentence also names
  chips), reads △ and 감소 as falls, and drops a change outside ±1,000%. The
  view's own page title must name the same period as the list entry.

Both hosts were read live from the sandbox on 2026-12-22 (14:45 ET) and the
parsers checked against the pages: TrendForce's free contract table showed
2H Oct (dated Oct 30) with seven rows (three modules, four chips: DDR4 16Gb
2Gx8 $54, DDR4 8Gb 1Gx8 $27.50, DDR4 4Gb, DDR3 4Gb), so two chips pair with
the spot table (premium +22.2% and +40.2%, median +31.2%); the KDI list's
newest read was Dec 1-20 (chip exports $39.3B, +237.3% y/y; all exports
$78.9B, +83.5%). The monthly release page carries no chip figure, so the
reader falls back to the newest 10- or 20-day read. With those two signs
that day the watch read **Upturn watch, 2 of 3** (the spot sign needs the
stored spot history). Two limits of that gap: only DDR4 chips pair (the free
contract table lists no DDR5 chip, and DDR5 16Gb spot averaged $50.17 that
day with no free contract price to set against it), and a contract seven
weeks older than the spot read makes the premium larger in a rising market
than a same-week one would be. The gap block names the chip kinds it reads
(`kinds`), and the page's sign card and the grader line say them
("DDR4 spot 31.2% above contract (2H Oct contract)"). A failed read carries the last-good block forward,
marked `stale`, and the flag then counts only what is fresh.

## Where it shows

- **`ram-prices.json`** gains `contract` (items, per-chip history, 104 weeks),
  `gap` (median premium, last week's premium, chip pairs, history), `korea`
  (period, chip change and dollars, all exports, 36 reads of history) and
  `turn` (flag, label, lit count, the three signs with their rules). Public,
  like the rest of the file.
- **RAM prices page**: a "Memory turn watch" card under the desk card
  (`rpTurnHtml` in `scripts/render/app-js.mjs`): the flag, the three sign
  tiles with their rules, the Korea line with its source link, and a folded
  spot-against-contract table.
- **Shadow log**: market gauges `dramCg` (median premium) and `krChip` (Korea
  chip change), shadow version 11. Logged only; nothing scores them yet.
- **AI grader**: one `MEMORY CYCLE` line for memory and storage makers only (MU, SNDK,
  WDC; the DRAM fund is shares-only and never graded; `memoryGraderLines`), when the file is at most 10 days old
  and the flag is not "Not enough data". It names the flag, the spot change,
  the premium and the Korea read, and says the rules are fixed and untested,
  so it is context for the grader, not a vote. Owner Settings switch
  `PICKS_GRADER_MEMORY` (Engine hooks, on by default); the grader context
  stamp becomes `2026-12-22-full:...,memory`, a dated Track Record divider.

## Cost

No new AI call. The grader line adds about 85 input tokens to each graded
memory-maker call: at most about $0.003 a day at the current Sonnet price,
even when four of them reach the grader at both Top Picks runs. The two weekly page reads cost nothing.

## Not done

- No history test: the contract and Korea series start with this read, so a
  test of the flag against memory-maker returns waits for a year of weekly
  rows (or a hand-built backfill from the archives).
- Korea's monthly ICT report and Taiwan's export orders were left out; one
  Korea read is enough for a first watch.
- No engine or Top Picks rule reads the flag.
