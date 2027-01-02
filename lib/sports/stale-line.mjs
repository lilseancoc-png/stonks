// Stale-line flag (2026-12-03, Owner ask "use every data point we can"):
// read the line history (line-history.mjs) for a PrizePicks line the books
// have moved away from since PrizePicks last set it.
//
//   stale  the books' median line now sits 1 point or more from the
//          PrizePicks line and moved half a point or more that way since
//          PrizePicks set it (kind `line`); or both sit on the same line and
//          the books' no-vig Over chance moved 8 points or more since, to
//          58% or more one way (kind `price`). `favors` is the side the
//          books moved toward.
//   apart  1 point or more apart, but the books did not move since
//          PrizePicks set its line (a standing disagreement).
//   fresh  neither.
//
// Labeled and tracked, not trusted: every board and scan pick carries
// `stale_line`; the prop record splits by it (`by_stale_line`); the data job
// grades every flagged line in the history files against the box scores
// (`<sport>/stale-lines.json`, the model check's `stale_line`). It becomes a
// pick rule only once the issued picks that went WITH a stale line have 30+
// decided results whose whole 95% range clears the 2-pick power break-even
// (57.7%); from then a pick AGAINST a stale line is dropped. No AI, no fetch.
// Kill switch: SPORTS_STALE_LINE=0 (flag, grading and rule off).
import { readLineHistory, loadLineHistory, LINE_HISTORY_START, lineHistoryOn } from './line-history.mjs';
import { sportsKey, readSportsJson } from './store.mjs';
import { localDate } from './time.mjs';
import { storedGames, settledStat } from './late-stats.mjs';
import { wilsonRange, perPickBreakeven } from './payout.mjs';

// stale-line-2 (2026-12-22): a book step whose own two prices carry more
// than 10 points of margin (a thin exchange quote, such as the Dec 16 Maluach
// steps) is left out of "the books", now and then; history dates graded under
// stale-line-1 are graded again under the new rule.
export const STALE_LINE_VERSION = 'stale-line-2';
export const STALE_LINE = Object.freeze({ minGap: 1, minMove: 0.5, minBooks: 2, priceMove: 0.08, priceEdge: 0.58, ruleMin: 30, keepDays: 180, maxEntries: 20000, datesPerRun: 14, maxHold: 0.10 });
const impliedAm = (a) => (!isNum(a) || a === 0 ? null : a < 0 ? -a / (-a + 100) : 100 / (a + 100));
// A step [t, line, over_am, under_am, ...] is too wide when both prices are
// known and their implied chances sum to more than 1 + maxHold.
export function wideStep(p) {
  const o = impliedAm(p?.[2]), u = impliedAm(p?.[3]);
  return o != null && u != null && o + u - 1 > STALE_LINE.maxHold;
}
const BREAKEVEN = perPickBreakeven('power', { 2: 3 }, 2);
export const staleLineOn = (env = process.env) => String(env?.SPORTS_STALE_LINE ?? '').trim() !== '0' && lineHistoryOn(env);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (xs) => { const s = xs.filter(isNum).sort((a, b) => a - b); if (!s.length) return null; const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);

// Each book's newest step at or before `t` (ms).
function booksAt(s, t) {
  const out = [];
  for (const pts of Object.values(s?.bk || {})) {
    let b = null;
    // The book's newest step by then; a too-wide one leaves the book out
    // (its older tight step would be a line it no longer stands behind).
    for (const p of pts || []) { if (Date.parse(p[0]) > t) break; b = wideStep(p) ? null : p; }
    if (b && isNum(b[1])) out.push(b);
  }
  return out;
}

// One stored series as of `at` (ms; default: its newest steps).
export function staleLineOf(s, at = Infinity) {
  const pp = (s?.pp || []).filter((p) => Date.parse(p[0]) <= at);
  const last = pp[pp.length - 1];
  if (!last || !isNum(last[1])) return null;
  const ppLine = last[1], setMs = Date.parse(last[0]);
  const now = booksAt(s, at);
  if (now.length < STALE_LINE.minBooks) return { version: STALE_LINE_VERSION, state: 'unknown', reason: 'few_books', pp_line: ppLine, books: now.length };
  // The books when PrizePicks set its line; when the history starts after
  // that, the first steps the scans saw.
  let then = booksAt(s, setMs), thenFrom = 'pp_set';
  if (then.length < STALE_LINE.minBooks) {
    then = Object.values(s.bk || {}).map((pts) => (pts || []).find((p) => Date.parse(p[0]) <= at && !wideStep(p))).filter((p) => p && isNum(p[1]));
    thenFrom = 'first_seen';
  }
  const line = median(now.map((p) => p[1])), lineThen = median(then.map((p) => p[1]));
  const prob = median(now.map((p) => p[4])), probThen = median(then.map((p) => p[4]));
  const gap = line - ppLine, move = isNum(lineThen) ? line - lineThen : 0, dp = isNum(prob) && isNum(probThen) ? prob - probThen : 0;
  let state = 'fresh', favors = null, kind = null;
  if (Math.abs(gap) >= STALE_LINE.minGap) {
    if (Math.sign(move) === Math.sign(gap) && Math.abs(move) >= STALE_LINE.minMove) { state = 'stale'; kind = 'line'; }
    else state = 'apart';
    favors = gap > 0 ? 'over' : 'under';
  } else if (Math.abs(gap) < 0.5 && isNum(prob) && Math.abs(dp) >= STALE_LINE.priceMove && (prob >= STALE_LINE.priceEdge || prob <= 1 - STALE_LINE.priceEdge) && Math.sign(dp) === Math.sign(prob - 0.5)) {
    state = 'stale'; kind = 'price'; favors = prob > 0.5 ? 'over' : 'under';
  }
  return { version: STALE_LINE_VERSION, state, ...(favors ? { favors } : {}), ...(kind ? { kind } : {}),
    pp_line: ppLine, pp_set_utc: last[0], books_line: r1(line), books_line_then: r1(lineThen), books_over_no_vig: r3(prob), books_over_then: r3(probThen),
    books: now.length, then_from: thenFrom, ...(isFinite(at) ? { minutes_since_pp: Math.max(0, Math.round((at - setMs) / 60000)) } : {}) };
}

// How a pick sits against its line's flag: with / against / none.
export function staleSide(p) {
  const f = p?.stale_line;
  if (!f || f.state !== 'stale') return f?.state === 'apart' ? 'apart' : f?.state === 'fresh' ? 'fresh' : 'no read';
  return f.favors === p.side ? 'with' : 'against';
}

const tally = (list) => {
  const wins = list.filter((x) => x.result === 'win').length, losses = list.filter((x) => x.result === 'loss').length, graded = wins + losses;
  const range = graded ? wilsonRange(wins, graded) : null;
  return { n: list.length, wins, losses, graded, win_rate: graded ? r3(wins / graded) : null, win_range: range ? { low: r3(range.low), high: r3(range.high) } : null };
};

// The rule: on only when the issued picks WITH a stale line have 30+ decided
// results and their whole range clears the break-even.
export function staleRule(picks) {
  const withs = picks.filter((p) => staleSide(p) === 'with'), against = picks.filter((p) => staleSide(p) === 'against');
  const w = tally(withs), a = tally(against);
  const on = w.graded >= STALE_LINE.ruleMin && w.win_range && w.win_range.low > BREAKEVEN;
  const pct = (x) => Math.round(x * 100) + '%';
  return { state: on ? 'on' : 'off', min_decided: STALE_LINE.ruleMin, breakeven: r3(BREAKEVEN), with: w, against: a,
    text: on ? 'On: picks that went with a stale line won ' + w.wins + ' of ' + w.graded + ' (' + pct(w.win_rate) + '), the whole range above ' + pct(BREAKEVEN) + '. A pick against a stale line is dropped.'
      : 'Off (tracking only): ' + (w.graded ? 'picks with a stale line won ' + w.wins + ' of ' + w.graded + ', range ' + pct(w.win_range.low) + ' to ' + pct(w.win_range.high) : 'no decided picks with a stale line yet') + '; it needs ' + STALE_LINE.ruleMin + ' decided and the whole range above ' + pct(BREAKEVEN) + '.' };
}

// Board and scan: flag every pick, then drop picks against a stale line when
// the rule is on. Reads the newest history (written just before) and the
// small rule record. Best effort: a failed read leaves the picks unflagged.
export async function attachStaleLines({ store, sport, view, now = Date.now(), env = process.env }) {
  if (!staleLineOn(env)) return { state: 'off' };
  try {
    const lists = (g) => [g.picks, g.opportunity?.picks].filter(Array.isArray);
    const dates = [...new Set((view?.games || []).flatMap((g) => lists(g).flat().map((p) => localDate(Date.parse(p.start_utc || g.start_utc), 'America/New_York'))))].filter((d) => d >= LINE_HISTORY_START);
    const files = new Map(await Promise.all(dates.map(async (d) => [d, await loadLineHistory(store, sport, d).catch(() => null)])));
    const record = await readSportsJson(store, sportsKey('stale-lines', { sport })).catch(() => null);
    const ruleOn = record?.rule?.state === 'on';
    const counts = { state: 'ok', rule: ruleOn ? 'on' : 'off', flagged: 0, with: 0, against: 0, dropped: 0 };
    for (const g of view?.games || []) {
      for (const list of lists(g)) {
        for (const p of list) {
          const file = files.get(localDate(Date.parse(p.start_utc || g.start_utc), 'America/New_York'));
          const s = file?.series?.[g.game_id + '|' + p.player_id + '|' + p.stat];
          const f = p.offer_type ? null : s ? staleLineOf(s, now) : null;
          p.stale_line = !file ? { version: STALE_LINE_VERSION, state: 'unknown', reason: 'no_history' } : !f ? { version: STALE_LINE_VERSION, state: 'unknown', reason: p.offer_type ? 'not_standard' : 'no_series' }
            : f.pp_line !== p.threshold ? { version: STALE_LINE_VERSION, state: 'unknown', reason: 'line_changed', pp_line: f.pp_line } : f;
          const side = staleSide(p);
          if (side === 'with' || side === 'against') { counts.flagged++; counts[side]++; }
        }
      }
      if (ruleOn) {
        const keep = (p) => staleSide(p) !== 'against';
        const before = g.picks?.length || 0;
        if (Array.isArray(g.picks)) g.picks = g.picks.filter(keep);
        if (Array.isArray(g.opportunity?.picks)) g.opportunity.picks = g.opportunity.picks.filter(keep);
        const gone = before - (g.picks?.length || 0);
        if (gone) { counts.dropped += gone; g.skipped = { ...(g.skipped || {}), against_stale_line: (g.skipped?.against_stale_line || 0) + gone }; }
      }
    }
    view.stale_lines = { ...counts, rule_text: record?.rule?.text || null, note: 'A stale line: the sportsbooks moved away from the PrizePicks line since PrizePicks set it. Tracked; it changes picks only after it proves out.' };
    return counts;
  } catch {
    return { state: 'unavailable' };
  }
}

// Data job: grade every flagged line (stale or apart, at its last pregame
// step) in the history files of finished game days, and the rule from the
// issued picks. Returns the record to write and a short summary.
export async function updateStaleLineRecord({ store, sport, games, rows, prior, propPicks = [], now = Date.now() }) {
  const byGame = new Map(games.map((g) => [g.game_id, g]));
  const rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r])), stored = storedGames(rows);
  const grade = (gameId, playerId, stat, side, line) => {
    const row = rowIndex.get(gameId + '|' + playerId), game = byGame.get(gameId);
    if (!game || game.status !== 'final') return { result: 'pending', actual: null };
    // NFL stats can land hours after the final score: pending until then (late-stats.mjs).
    const r = settledStat({ sport, game, row, stat, stored, now });
    if (r.state !== 'ok') return { result: r.state === 'wait' ? 'pending' : 'void', actual: null };
    const actual = r.value;
    return { actual, result: actual === line ? 'push' : (side === 'over' ? actual > line : actual < line) ? 'win' : 'loss' };
  };
  const today = localDate(now, 'America/New_York');
  // A record graded under an older rule version is graded again from the
  // kept history files (14 dates a run).
  const same = prior?.version === STALE_LINE_VERSION;
  const done = new Set(same && Array.isArray(prior?.graded_dates) ? prior.graded_dates : []);
  let entries = same && Array.isArray(prior?.entries) ? prior.entries.slice() : [];
  const dates = [];
  for (let d = LINE_HISTORY_START; d < today && dates.length < 400; d = new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)) if (!done.has(d)) dates.push(d);
  let read = 0, graded = 0, unreadable = 0;
  for (const date of dates.slice(0, STALE_LINE.datesPerRun)) {
    // A failed read (not a missing file) leaves the day for the next run.
    let file = null;
    try { file = await readLineHistory(store, sportsKey('line-history', { sport, date })); } catch { unreadable++; continue; }
    read++;
    const dayGames = games.filter((g) => g.local_date === date || localDate(Date.parse(g.start_utc), 'America/New_York') === date);
    const waiting = dayGames.some((g) => !['final', 'canceled', 'postponed'].includes(g.status));
    const old = Date.parse(today + 'T12:00:00Z') - Date.parse(date + 'T12:00:00Z') > 3 * 86400000;
    if (waiting && !old) continue;
    const found = [];
    for (const [k, s] of Object.entries(file?.series || {})) {
      const [gameId, playerId, stat] = k.split('|');
      const game = byGame.get(gameId);
      if (!game) continue;
      const f = staleLineOf(s, Date.parse(game.start_utc));
      if (!f || (f.state !== 'stale' && f.state !== 'apart')) continue;
      const g = grade(gameId, playerId, stat, f.favors, f.pp_line);
      found.push([date, gameId, playerId, stat, f.state, f.favors, f.kind || null, f.pp_line, f.books_line, g.actual, g.result]);
    }
    if (!old && found.some((e) => e[10] === 'pending')) continue; // the day is graded once all its stats are in
    entries = entries.filter((e) => e[0] !== date).concat(found);
    graded += found.length;
    done.add(date);
  }
  const keepFrom = new Date(now - STALE_LINE.keepDays * 86400000).toISOString().slice(0, 10);
  entries = entries.filter((e) => e[0] >= keepFrom).slice(-STALE_LINE.maxEntries);
  const asObj = (e) => ({ state: e[4], kind: e[6], result: e[10] });
  const all = entries.map(asObj);
  const summary = {
    stale: tally(all.filter((e) => e.state === 'stale')),
    stale_line_kind: tally(all.filter((e) => e.state === 'stale' && e.kind === 'line')),
    stale_price_kind: tally(all.filter((e) => e.state === 'stale' && e.kind === 'price')),
    apart: tally(all.filter((e) => e.state === 'apart')),
  };
  // The issued picks, graded from the same box scores.
  const picks = propPicks.filter((p) => p?.stale_line && (p.stale_line.version || 'stale-line-1') === STALE_LINE_VERSION).map((p) => ({ ...p, ...grade(p.game_id, p.player_id, p.stat, p.side, p.threshold) }));
  const rule = staleRule(picks);
  const record = { version: STALE_LINE_VERSION, sport, generated_utc: new Date(now).toISOString(), graded_dates: [...done].filter((d) => d >= keepFrom).sort(),
    fields: ['date', 'game_id', 'player_id', 'stat', 'state', 'favors', 'kind', 'pp_line', 'books_line', 'actual', 'result'], entries, summary, rule,
    note: 'Every line the scans saw where the books sat 1+ point from PrizePicks at the last pregame step (apart), and those the books moved toward since PrizePicks set it (stale), graded on the side the books favored. Research; the rule reads the issued picks only.' };
  return { record, run: { dates_read: read, dates_unreadable: unreadable, graded, entries: entries.length }, check: { version: STALE_LINE_VERSION, summary, rule: { state: rule.state, with: rule.with, against: rule.against, min_decided: rule.min_decided, breakeven: rule.breakeven, text: rule.text } } };
}
