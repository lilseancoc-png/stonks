// Sports reason paragraphs (2026-12-10). Owner: "we can use haiku reason
// paragraph on best bets and for any other use case", then "All five spots":
// best bets, issued picks, game-day notes, the weekly book study and Sleeper's
// news-before-books flags.
//
// Each paragraph is written by Claude Haiku from the numbers the site already
// shows for that item (its reasons, rounded to whole percents), never from
// anything else: no new claim, no prediction, no advice. A paragraph with a
// number or a name that is not in its facts is thrown away and the template
// reasons stay. Since 2026-12-23 (about a third of the paragraphs were lost
// from December 10 to 22) it is asked once more first, told what was wrong,
// it is given the teams' full names, because the facts name teams by code
// only, and why a paragraph was lost is counted in the scan log. The props
// scan writes them after each run's best bets; every reader (route, MCP, page)
// only reads the saved text, so the MCP stays AI-free. A paragraph is written
// again only when its facts change.
//
// Spend: Sports keeps its own ledger (markets/ai-notes-usage.json) with a hard
// daily cap (SPORTS_AI_MAX_USD, default $0.25 an ET day). No market
// ledger is loaded by the Sports job. Switch SPORTS_AI_NOTES=0
// (Owner Settings, Live site): no calls; saved paragraphs stop showing.
import { createHash } from 'node:crypto';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { localDate } from './time.mjs';
import { propIdOf } from './prop-record.mjs';
import { decidedGames, tiesOut } from './ties.mjs';

export const AI_NOTES_VERSION = 'sports-ai-notes-1';
export const AI_NOTES_MODEL = 'claude-haiku-5-5';
export const AI_NOTE_LABEL = 'AI-written summary of the numbers shown here (Claude Haiku). The numbers and reasons are the source; check them.';
export const AI_NOTES = Object.freeze({
  maxUsdDay: 0.25,      // Sports' own cap, per US Eastern day
  perRunCalls: 30,      // paragraphs per sport per scan (each asked at most twice)
  concurrency: 3,
  maxOutputTokens: 300,
  maxChars: 700,
  callUsdGuess: 0.001,  // headroom held per call before it is made (a real call is ~$0.0002)
  maxMisses: 3,         // scans that may try the same facts again after a rejection
  staleHours: 3,        // the game-day MCP shows an older paragraph, marked, for this long
  keepDays: { best: 2, game: 2, pick: 21, study: 21, sleeper: 3 },
  maxNotes: 1500,
  keepUsageDays: 60,
});
export const KINDS = Object.freeze(['best', 'pick', 'game', 'study', 'sleeper']);

export const aiNotesOn = (env = process.env) => String(env?.SPORTS_AI_NOTES ?? '').trim() !== '0';
export function notesMaxUsd(env = process.env) {
  const raw = env?.SPORTS_AI_MAX_USD;
  if (raw == null || String(raw).trim() === '') return AI_NOTES.maxUsdDay;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 2) : AI_NOTES.maxUsdDay;
}

const r4 = (x) => Math.round(x * 10000) / 10000;
const sha = (s) => createHash('sha256').update(s).digest('hex');
// Whole percents: the paragraph should not churn on a 0.1-point move, and the
// page shows the exact numbers beside it.
// The 57.7% break-even stays as it is (it is a fixed bar, not a moving number).
export const roundPcts = (s) => String(s ?? '').replace(/(\d+(?:\.\d+)?)%/g, (m, n) => (n === '57.7' ? m : Math.round(Number(n)) + '%'));
const clean = (s) => roundPcts(String(s ?? '').replace(/\s+/g, ' ').trim());
const pctOf = (x) => (Number.isFinite(x) ? Math.round(x * 100) + '%' : null);

export function noteHash(kind, facts) {
  return sha([AI_NOTES_VERSION, kind, ...facts].join('\n')).slice(0, 16);
}
export function noteKey(kind, parts) {
  return kind + ':' + sha(parts.map((x) => String(x ?? '')).join('|')).slice(0, 20);
}

// ---- facts per kind (the same function on the writing and the reading side) ----

// The two team codes of an item, from "KC @ BUF". Kept beside the facts, not
// in them: the readers match a paragraph by its facts and know no full names.
const teamsOf = (matchup) => { const m = /^([A-Z0-9]{2,9}) @ ([A-Z0-9]{2,9})\b/.exec(String(matchup || '')); return m ? [m[1].toLowerCase(), m[2].toLowerCase()] : []; };

const LIST_NAMES = { player: 'PrizePicks line', goblin: 'PrizePicks Goblin line', demon: 'PrizePicks Demon line', book_prop: 'Sportsbook player prop', moneyline: 'Moneyline', spread: 'Spread', total: 'Total', outlier_book: 'Outlier-book bet' };
const TIER_NAMES = { clears: 'clears the 57.7% break-even of a 2-pick Power play', best_of_today: 'best of today (does not clear the break-even)', better_than_fair: 'better than the other books’ fair chance', model_lean: 'the team model leans this way', best_price: 'best price available (not better than fair)' };

// No rank in the facts: a game that starts moves every rank below it, and the
// paragraph would be written again for nothing.
export function bestBetItem(sport, p) {
  if (!p || !p.label) return null;
  const facts = [`Sport: ${String(sport).toUpperCase()}.`, `List: ${LIST_NAMES[p.list] || p.list}.`, `Bet: ${p.label}.`];
  if (p.matchup) facts.push(`Game: ${p.matchup}.`);
  if (p.tier) facts.push(`Tier: ${TIER_NAMES[p.tier] || p.tier}.`);
  if (p.injury?.status) facts.push(`Injury report: ${p.injury.status}.`);
  if (p.sleeper?.injury) facts.push(`Sleeper lists him: ${p.sleeper.injury}.`);
  for (const w of p.why || []) facts.push(clean(w));
  return { kind: 'best', key: noteKey('best', [sport, p.list, p.game_id, p.label]), facts: facts.map(clean), teams: teamsOf(p.matchup) };
}

const SIDE = (s) => (s === 'over' ? 'More than' : 'Less than');
export function pickItem(sport, p) {
  if (!p || !p.prop_id) return null;
  const stat = String(p.stat || '').replace(/_/g, ' ');
  const facts = [`Sport: ${String(sport).toUpperCase()}.`, `Pick issued by the site's rules: ${p.player_name} ${SIDE(p.side)} ${p.threshold} ${stat}.`];
  if (p.team && p.opponent) facts.push(`Team ${String(p.team).toUpperCase()} against ${String(p.opponent).toUpperCase()}.`);
  if (p.model && Number.isFinite(p.model.probability)) facts.push(`Our model's chance for this side: ${pctOf(p.model.probability)}${Number.isFinite(p.model.mean) ? ', forecast ' + r4(p.model.mean) : ''}.`);
  const m = p.market;
  if (m && Number.isFinite(m.probability)) facts.push(`Sportsbooks' no-vig chance: ${pctOf(m.probability)}${Number.isFinite(m.low) ? ', lowest ' + pctOf(m.low) : ''} from ${m.book_count ?? (m.books || []).length} book(s).`);
  if (p.history?.games) facts.push(`Cleared in ${p.history.hits} of his last ${decidedGames(p.history)} games${tiesOut(p.history)}.`);
  if (p.last10?.games) facts.push(`Last 10: cleared ${p.last10.hits} of ${decidedGames(p.last10)}${tiesOut(p.last10)}.`);
  for (const e of (p.evidence || []).slice(0, 10)) if (e?.text) facts.push(clean((e.label ? e.label + ': ' : '') + e.text));
  facts.push('Break-even for a 2-pick Power play at 3x: 57.7% a pick.');
  return { kind: 'pick', key: 'pick:' + p.prop_id, facts: facts.map(clean), teams: [p.team, p.opponent].filter(Boolean).map((t) => String(t).toLowerCase()) };
}

export function gameItem(sport, card) {
  if (!card || !card.game_id || !card.text) return null;
  const facts = [`Sport: ${String(sport).toUpperCase()}.`, ...String(card.text).split('\n').map(clean).filter(Boolean)];
  return { kind: 'game', key: 'game:' + card.game_id, facts, teams: teamsOf(card.text) };
}

export function studyItem(sport, study) {
  if (!study || !Array.isArray(study.books) || !study.books.length) return null;
  const facts = [`Sport: ${String(sport).toUpperCase()}.`, `Weekly book study over the last ${study.window_days} days: ${study.series} player lines in ${study.files} day files.`];
  for (const b of study.books.slice(0, 10)) {
    const bits = [`${b.name || b.book}${b.kind === 'pickem' ? ' (pick’em app)' : ''}: ${b.series} lines`];
    if (Number.isFinite(b.median_hold)) bits.push(`median margin ${pctOf(b.median_hold)}`);
    if (Number.isFinite(b.avg_distance_from_consensus)) bits.push(`average distance from the books' consensus ${b.avg_distance_from_consensus}`);
    if (Number.isFinite(b.outlier_share)) bits.push(`outlier on ${pctOf(b.outlier_share)} of lines`);
    if (b.moved_lines) bits.push(`moved ${b.moved_lines} lines, first on ${b.moved_first}`);
    facts.push(bits.join(', ') + '.');
  }
  const pp = study.prizepicks;
  if (pp) facts.push(`PrizePicks against the books' consensus: median gap ${pp.median_gap_to_consensus}, off by 1 or more on ${pctOf(pp.off_by_1_or_more)} of ${pp.series} lines; Goblins sit a median ${pp.goblin_median_below_line} under the line, Demons ${pp.demon_median_above_line} over.`);
  return { kind: 'study', key: 'study', facts: facts.map(clean), generated_utc: study.generated_utc || null };
}

const KIND_WORDS = { injury: 'injury status', practice: 'practice participation', depth: 'depth chart', team: 'team', status: 'roster status' };
export function sleeperItem(sport, L, names = new Map()) {
  if (!L || !L.key || !L.news) return null;
  const who = names.get(L.player_id) || L.player_id;
  const stat = String(L.stat || '').replace(/_/g, ' ');
  const n = L.news;
  const facts = [`Sport: ${String(sport).toUpperCase()}.`, `Line: ${who}, ${stat}${L.pp_line != null ? ', PrizePicks line ' + L.pp_line : ''}${L.books_line != null ? ', books’ line ' + L.books_line : ''}.`,
    `Sleeper news${L.role === 'teammate' ? ' about a teammate, ' + n.name : ' about ' + n.name}: ${KIND_WORDS[n.kind] || n.kind} changed from ${n.from ?? 'none'} to ${n.to ?? 'none'}.`,
    `${L.pp_lag ? 'PrizePicks had not moved this line since the news.' : ''} ${L.books_lag ? 'The books had not moved this line since the news.' : ''}`.trim()];
  const A = L.after || {};
  if (A.pp_moved_utc) facts.push(`Later PrizePicks moved the line to ${A.pp_line}.`);
  if (A.pulled) facts.push('Later PrizePicks pulled the line.');
  if (A.books_moved_utc) facts.push(`Later the books moved to ${A.books_line}.`);
  facts.push('Context only: a line may already price the news.');
  return { kind: 'sleeper', key: noteKey('sleeper', [L.key]), facts: facts.filter(Boolean).map(clean) };
}

// ---- the prompt and its check -------------------------------------------------------

export const SYSTEM_PROMPT = [
  'You write one short paragraph for a private sports research page.',
  'Use only the facts given. Never add a number, a name, an injury, a trend, a result or any claim that is not in the facts.',
  'Never work out a new number, such as a gap between two percentages, a share or a rounded value.',
  'Never say a bet will win or that someone should bet. No advice; explain what the numbers say, for and against.',
  'Plain English, 2 to 4 sentences, under 90 words. No lists, headings, quotes or emojis. Percentages as whole numbers, exactly as in the facts.',
].join(' ');
const ASK = {
  best: 'This is one item on today’s ranked best-bets list. In plain words, say why it ranks here and what argues against it, if anything does.',
  pick: 'This is a player prop the site’s rules issued before the game. In plain words, say what the evidence shows for it and against it.',
  game: 'This is the game-day report for one game. Sum up what matters most: the prices, who is out or doubtful, and anything else notable in the facts.',
  study: 'This is the weekly study of how each book priced player lines. Sum up the two or three most useful findings for someone comparing books.',
  sleeper: 'Sleeper reported news before this line moved. Say what the news was, which line it touches and whether the line has moved since.',
};
// `names`: full team names for the item's codes, such as [["kc", "Kansas City Chiefs"]].
export function promptFor(item, names = []) {
  const teams = names.length ? '\n\nTeam names you may use: ' + names.map(([code, name]) => code.toUpperCase() + ' = ' + name).join('; ') + '.' : '';
  return ASK[item.kind] + '\n\nFacts:\n' + item.facts.map((f) => '- ' + f).join('\n') + teams;
}
// The second ask, after the check threw a paragraph away: what was wrong.
const WRONG = {
  number: (w) => `it used the number ${w}, which is not in the facts. Use only numbers written in the facts, exactly as written there; do not add, subtract, round or convert them.`,
  name: (w) => `it used the name "${w}", which is not in the facts. Use only names written there.`,
  length: () => 'it was too long. Stay under 90 words.',
  shape: () => 'it was a list or more than one paragraph. Write one plain paragraph.',
  empty: () => 'it was empty.',
};
export function secondAsk(item, names, checked) {
  return promptFor(item, names) + '\n\nAn earlier paragraph for this was thrown away: ' + WRONG[checked.why](checked.word) + ' Write only the new paragraph.';
}

const DATE_WORD = /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|june|july|august|september|october|november|december)$/i;
const NUM_RE = /\d+(?:[.,]\d+)*/g;
const nums = (s) => (String(s).match(NUM_RE) || []).map((x) => x.replace(/,/g, ''));
// Words a paragraph may use capitalized without them being in the facts.
const COMMON = new Set(['PrizePicks', 'Power', 'Over', 'Under', 'More', 'Less', 'Goblin', 'Goblins', 'Demon', 'Demons', 'The', 'This', 'That', 'These', 'It', 'Its', 'His', 'He', 'Both', 'With', 'But', 'And', 'Even', 'Still', 'Also', 'However', 'Our', 'No', 'Not', 'One', 'Two', 'Three', 'NBA', 'NFL', 'MLB', 'ET', 'AM', 'PM', 'Sleeper', 'Kalshi', 'Polymarket', 'US']);
// `names`: the full team names the prompt offered. Numbers in them (76ers,
// 49ers) are part of the name, not a number a paragraph may use.
export function checkNote(text, facts, names = []) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return { ok: false, why: 'empty' };
  if (t.length > AI_NOTES.maxChars) return { ok: false, why: 'length' };
  if (/^([-*#]|\d+[.)])\s/.test(t) || /\n/.test(String(text).trim())) return { ok: false, why: 'shape' };
  const src = facts.join('\n');
  const allowed = new Set();
  for (const n of nums(src)) { allowed.add(n); allowed.add(String(Math.round(Number(n)))); allowed.add(String(Number(n))); }
  const offered = names.map(([, name]) => name).join('\n').toLowerCase();
  const counted = t.replace(/\b\d+ers\b/gi, (w) => (offered.includes(w.toLowerCase()) ? '' : w));
  for (const n of nums(counted)) if (!allowed.has(n) && !allowed.has(String(Number(n)))) return { ok: false, why: 'number', word: n };
  const lower = src.toLowerCase() + '\n' + offered;
  // A capitalized word inside a sentence (not its first word) must come from the facts.
  const words = t.split(/(?<=[.!?:;])\s+/).flatMap((sentence) => sentence.split(/\s+/).slice(1));
  for (const w of words) {
    const word = w.replace(/^[^A-Za-z]+|[^A-Za-z'’.-]+$/g, '').replace(/['’]s?$/, '').replace(/\.$/, '');
    if (!/^[A-Z][A-Za-z'’.-]+$/.test(word) || COMMON.has(word)) continue;
    // The facts write "Wed Dec 23"; the paragraph may say Wednesday or December.
    if (DATE_WORD.test(word) && new RegExp('\\b' + word.slice(0, 3) + '\\b', 'i').test(src)) continue;
    if (!lower.includes(word.toLowerCase())) return { ok: false, why: 'name', word };
  }
  return { ok: true, text: t };
}

// ---- the saved record --------------------------------------------------------------

export async function loadNotes(load, sport) {
  try { return await load('ai-notes', { sport }); } catch { return null; }
}

// The saved paragraph for an item, or null. `staleMs` lets a reader show a
// recent paragraph whose facts moved since (marked stale).
export function noteFor(rec, item, { now = Date.now(), staleMs = 0 } = {}) {
  if (!rec?.notes || !item) return null;
  const n = rec.notes[item.key];
  if (!n || !n.text) return null;
  const hash = noteHash(item.kind, item.facts);
  if (n.hash === hash) return { text: n.text, written_utc: n.at, model: n.model || AI_NOTES_MODEL };
  if (staleMs > 0 && now - Date.parse(n.at) <= staleMs) return { text: n.text, written_utc: n.at, model: n.model || AI_NOTES_MODEL, stale: true };
  return null;
}

// Best bets (route, MCP, share text): a paragraph on each listed item whose
// facts still match. Returns the count attached.
export function attachBestBetNotes(view, rec, { env = process.env } = {}) {
  if (!view?.lists) return 0;
  let n = 0, total = 0;
  if (aiNotesOn(env)) {
    for (const list of Object.values(view.lists)) for (const p of list) {
      total++;
      const note = noteFor(rec, bestBetItem(view.sport, p));
      if (note) { p.ai_note = note; n++; }
    }
  }
  view.ai_notes = { state: aiNotesOn(env) ? (rec ? 'on' : 'none_yet') : 'off', attached: n, items: total, ...(n ? { label: AI_NOTE_LABEL } : {}) };
  return n;
}

// The props board: each pick the record already holds (same id as the
// record's prop_id) gets its saved paragraph.
export function attachPickNotes(view, rec, { now = Date.now() } = {}) {
  if (!view || !rec) return 0;
  let n = 0;
  for (const g of view.games || []) for (const p of g.picks || []) {
    const id = p.prop_id || propIdOf(view.sport, { ...p, game_id: p.game_id || g.game_id });
    // The board recomputes a pick's evidence on every load; the paragraph was
    // written from the pick as recorded, so a later difference only marks it.
    const note = noteFor(rec, pickItem(view.sport, { ...p, prop_id: id }), { now, staleMs: 36 * 3600e3 });
    if (note) { p.ai_note = note; n++; }
  }
  return n;
}

export function prune(rec, now = Date.now()) {
  const notes = rec.notes || {};
  for (const [k, v] of Object.entries(notes)) {
    const days = AI_NOTES.keepDays[v.kind] ?? 3;
    if (!(now - Date.parse(v.at) <= days * 86400000)) delete notes[k];
  }
  const keys = Object.keys(notes);
  if (keys.length > AI_NOTES.maxNotes) keys.sort((a, b) => String(notes[a].at).localeCompare(String(notes[b].at))).slice(0, keys.length - AI_NOTES.maxNotes).forEach((k) => delete notes[k]);
  rec.notes = notes;
  for (const [k, v] of Object.entries(rec.misses || {})) if (!(now - Date.parse(v.at) <= 3 * 86400000)) delete rec.misses[k];
  return rec;
}

// ---- spend ---------------------------------------------------------------------------

// Today's spend in the site's ai-usage.json (the bake's ledger; UTC day).
// Claude buckets carry estimatedUsd; a Gemini bucket (fallback only) has none
// and counts 0 here, as in the Running costs page's Claude view.
export function siteUsdOn(usage, utcDay) {
  const byDate = usage?.dates?.[utcDay];
  if (!byDate) return 0;
  let total = 0;
  for (const byModel of Object.values(byDate)) for (const b of Object.values(byModel || {})) if (Number.isFinite(b?.estimatedUsd)) total += b.estimatedUsd;
  return total;
}

export function spendGate({ ledger, siteUsage, siteCap, maxUsd, now = Date.now() }) {
  const et = localDate(now, 'America/New_York'), utc = new Date(now).toISOString().slice(0, 10);
  const sportsEt = ledger?.days?.[et]?.usd || 0, sportsUtc = ledger?.utc?.[utc] || 0;
  const site = siteUsage ? siteUsdOn(siteUsage, utc) : 0;
  return {
    et, utc, sports_today: r4(sportsEt), site_today: r4(site), cap: maxUsd, site_cap: siteCap,
    room: (extra = 0) => sportsEt + extra + AI_NOTES.callUsdGuess <= maxUsd && (!Number.isFinite(siteCap) || site + sportsUtc + extra + AI_NOTES.callUsdGuess <= siteCap),
  };
}

// Why a call that failed did not answer: the HTTP status, a timeout, or the
// error's class. Never its message (the scan's log is public).
export function errorKind(e) {
  if (Number.isFinite(e?.status)) return 'HTTP ' + e.status;
  if (/abort|time(?:d )?-?out/i.test(String(e?.name) + ' ' + String(e?.message))) return 'timeout';
  return /^[A-Za-z]{1,40}$/.test(String(e?.name)) ? e.name : 'error';
}
const tally = (into, more) => { for (const [k, v] of Object.entries(more || {})) into[k] = (into[k] || 0) + v; return into; };

// `why`: rejections by reason (each answer the check threw away); `errors`:
// failed calls by kind; `saved`: paragraphs the second ask rescued.
export function addSpend(ledger, { et, utc, usd, calls, kept, rejected, failed, byKind, why, errors, saved = 0, now = Date.now() }) {
  const L = ledger && ledger.days ? ledger : { version: AI_NOTES_VERSION, days: {}, utc: {} };
  L.utc ||= {};
  const d = L.days[et] || (L.days[et] = { usd: 0, calls: 0, kept: 0, rejected: 0, failed: 0, by_kind: {} });
  d.usd = r4(d.usd + usd); d.calls += calls; d.kept += kept; d.rejected += rejected; d.failed += failed;
  tally(d.by_kind, byKind);
  d.why = tally(d.why || {}, why); d.errors = tally(d.errors || {}, errors); d.saved = (d.saved || 0) + saved;
  L.utc[utc] = r4((L.utc[utc] || 0) + usd);
  const cut = localDate(now - AI_NOTES.keepUsageDays * 86400000, 'America/New_York');
  for (const k of Object.keys(L.days)) if (k < cut) delete L.days[k];
  for (const k of Object.keys(L.utc)) if (k < cut) delete L.utc[k];
  L.version = AI_NOTES_VERSION; L.updated_utc = new Date(now).toISOString();
  return L;
}

// ---- the writer (props scan only) --------------------------------------------------

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const j = i++; out[j] = await fn(items[j], j); }
  }));
  return out;
}

// Write the paragraphs a sport's items still need. `items` in priority order;
// `client` is createInsightClient(..., 'claude') (or a stub in tests);
// `teamName(code)` gives a team's full name. Never throws; the result is
// counts only (safe for the public log).
export async function writeNotes({ store, sport, items, client, env = process.env, now = Date.now(), siteUsage = null, siteCap = Infinity, deadline = Infinity, teamName = () => null }) {
  const res = { state: 'ok', items: 0, fresh: 0, wanted: 0, written: 0, rejected: 0, failed: 0, capped: 0, given_up: 0, saved: 0, why: {}, errors: {}, usd: 0, notes: null };
  if (!aiNotesOn(env)) return { ...res, state: 'off' };
  if (!client) return { ...res, state: 'no_key' };
  if (store?.backend !== 'r2' || typeof store.withLease !== 'function') return { ...res, state: 'skipped' };
  const list = [];
  const seen = new Set();
  for (const it of items || []) if (it && !seen.has(it.key)) { seen.add(it.key); list.push(it); }
  res.items = list.length;
  try {
    const key = sportsKey('ai-notes', { sport }), usageKey = sportsKey('ai-notes-usage');
    const prior = (await readSportsJson(store, key).catch(() => null)) || { notes: {} };
    const ledger = await readSportsJson(store, usageKey).catch(() => null);
    const stale = list.filter((it) => prior.notes?.[it.key]?.hash !== noteHash(it.kind, it.facts));
    const missed = (it) => { const m = prior.misses?.[it.key]; return m && m.hash === noteHash(it.kind, it.facts) ? m.n : 0; };
    const need = stale.filter((it) => missed(it) < AI_NOTES.maxMisses);
    res.fresh = list.length - stale.length; res.wanted = need.length; res.given_up = stale.length - need.length;
    const gate = spendGate({ ledger, siteUsage, siteCap, maxUsd: notesMaxUsd(env), now });
    const todo = need.slice(0, AI_NOTES.perRunCalls);
    res.capped = need.length - todo.length;
    let spent = 0, calls = 0;
    const byKind = {}, made = {}, misses = {};
    const ask = async (contents) => {
      calls++;
      const out = await client.generateContent({ model: AI_NOTES_MODEL, contents, config: { systemInstruction: SYSTEM_PROMPT, maxOutputTokens: AI_NOTES.maxOutputTokens } });
      const usd = Number(out?.usageMetadata?.estimatedUsd);
      spent += Number.isFinite(usd) ? usd : AI_NOTES.callUsdGuess;
      return out?.text;
    };
    await mapLimit(todo, AI_NOTES.concurrency, async (it) => {
      if (Date.now() > deadline || !gate.room(spent)) { res.capped++; return; }
      const hash = noteHash(it.kind, it.facts);
      const names = (it.teams || []).map((code) => [code, teamName(code)]).filter(([, name]) => name);
      try {
        let checked = checkNote(await ask(promptFor(it, names)), it.facts, names);
        if (!checked.ok) {
          tally(res.why, { [checked.why]: 1 });
          if (Date.now() <= deadline && gate.room(spent)) {
            checked = checkNote(await ask(secondAsk(it, names, checked)), it.facts, names);
            if (checked.ok) res.saved++; else tally(res.why, { [checked.why]: 1 });
          }
        }
        if (!checked.ok) { res.rejected++; misses[it.key] = { hash, n: missed(it) + 1, at: new Date(now).toISOString() }; return; }
        made[it.key] = { kind: it.kind, hash, text: checked.text, at: new Date(now).toISOString(), model: AI_NOTES_MODEL };
        byKind[it.kind] = (byKind[it.kind] || 0) + 1;
        res.written++;
      } catch (e) { res.failed++; tally(res.errors, { [errorKind(e)]: 1 }); }
    });
    res.usd = r4(spent);
    // One lease for both files; the notes file is merged with whatever is
    // stored now (a page load never writes it, so this is the only writer).
    const leased = await store.withLease('sports-ai-notes', async (guard) => {
      const rec = (await readSportsJson(store, key).catch(() => null)) || { notes: {} };
      rec.notes = { ...(rec.notes || {}), ...made };
      rec.misses = { ...(rec.misses || {}), ...misses };
      for (const k of Object.keys(made)) delete rec.misses[k];
      prune(rec, now);
      if (calls) {
        const L = addSpend(await readSportsJson(store, usageKey).catch(() => null), { et: gate.et, utc: gate.utc, usd: spent, calls, kept: res.written, rejected: res.rejected, failed: res.failed, byKind, why: res.why, errors: res.errors, saved: res.saved, now });
        guard();
        await writeSportsJson(store, usageKey, { schema_version: 1, ...L });
      }
      guard();
      if (res.written || res.rejected || Object.keys(rec.notes).length !== Object.keys(prior.notes || {}).length) await writeSportsJson(store, key, { schema_version: 1, version: AI_NOTES_VERSION, sport, updated_utc: new Date(now).toISOString(), notes: rec.notes, misses: rec.misses });
      res.notes = rec;
    });
    if (leased?.busy) return { ...res, state: 'busy' };
    res.spent_today = r4(gate.sports_today + spent);
    res.cap = gate.cap;
    return res;
  } catch (e) {
    return { ...res, state: 'unavailable', error: errorKind(e) };
  }
}

// A public-log line: counts, reasons and dollars only.
const listed = (o) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + v).join(', ');
export function notesLine(r) {
  if (!r) return 'reason paragraphs: off';
  if (r.state !== 'ok') return 'reason paragraphs ' + r.state + (r.error ? ' (' + r.error + ')' : '');
  const why = listed(r.why), errors = listed(r.errors);
  return `reason paragraphs ok; ${r.items} items, ${r.fresh} current, ${r.written} written${r.saved ? ' (' + r.saved + ' on the second ask)' : ''}, ${r.rejected} rejected by the facts check${why ? ' (answers thrown away: ' + why + ')' : ''}, ${r.failed} failed${errors ? ' (' + errors + ')' : ''}, ${r.capped} left for later${r.given_up ? ', ' + r.given_up + ' given up until their facts change' : ''}; $${(r.usd || 0).toFixed(4)} this run, $${(r.spent_today || 0).toFixed(4)} of $${(r.cap ?? 0).toFixed(2)} today`;
}
