// What the props scan asks Haiku to write about (lib/sports/ai-notes.mjs,
// 2026-12-10): the items of one sport, in the order they get the run's calls.
// Issued picks and Sleeper flags first (each is written once), then the weekly
// book study, then today's game-day cards, then the best-bets lists. Every
// builder reads records the scan already wrote; nothing here calls an AI.
import { bestBetItem, pickItem, gameItem, studyItem, sleeperItem, noteHash } from './ai-notes.mjs';
import { storedSeasons } from './read.mjs';
import { teamFullName } from './props.mjs';
import { localDate } from './time.mjs';

// How many items of each best-bets list get a paragraph. The outlier-book
// list (2026-12-11) gets none: it was approved at $0 AI.
export const BEST_LIMITS = Object.freeze({ player: 10, moneyline: 5, goblin: 3, demon: 3, book_prop: 5, spread: 3, total: 3 });
export const PICK_HOURS = 36;     // issued picks: games starting within this window
export const STUDY_DAYS = 8;      // a study older than this is not summed up
export const GAME_MS = 45000;     // the game-day build may take this long

export function bestBetItems(sport, summary, limits = BEST_LIMITS) {
  const out = [];
  for (const [list, n] of Object.entries(limits)) for (const p of (summary?.lists?.[list] || []).slice(0, n)) out.push(bestBetItem(sport, p));
  return out.filter(Boolean);
}

// Issued picks of games not started yet (the record of the current seasons).
export async function pickItems({ load, sport, now = Date.now(), hours = PICK_HOURS }) {
  const status = await load('status', { sport }).catch(() => null);
  const seasons = storedSeasons(status, sport, now).slice(-2);
  const out = [];
  for (const season of seasons) {
    const rec = await load('prop-record', { sport, season }).catch(() => null);
    for (const p of rec?.picks || []) {
      const start = Date.parse(p.game_start_utc || p.start_utc);
      if (start > now && start - now <= hours * 3600e3) out.push(pickItem(sport, p));
    }
  }
  return out.filter(Boolean);
}

// Open news-before-books flags. `names`: player_id -> name (the players file).
export function sleeperItems(sport, rec, names) {
  return (rec?.lags || []).filter((L) => !L.closed).map((L) => sleeperItem(sport, L, names)).filter(Boolean);
}

export function studyItems(sport, study, now = Date.now()) {
  if (!study?.generated_utc || now - Date.parse(study.generated_utc) > STUDY_DAYS * 86400e3) return [];
  const it = studyItem(sport, study);
  return it ? [it] : [];
}

// Today's game-day cards (ET), built by the MCP's own slateGameDay with the
// scan's feeds, so the paragraph covers the same report the MCP shows.
export async function gameItems({ slateGameDay, ctx, sport, ms = GAME_MS }) {
  let timer;
  try {
    const G = await Promise.race([slateGameDay(ctx, sport, {}), new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
    return (G?.games || []).map((c) => gameItem(sport, c)).filter(Boolean);
  } catch { return []; } finally { clearTimeout(timer); }
}

// Copy the saved paragraphs onto the Sleeper flags they describe (the flags
// live in <sport>/sleeper.json, which every Sleeper reader passes through).
// Returns how many flags changed.
export function applySleeperNotes(rec, notesRec, sport, names) {
  let changed = 0;
  for (const L of rec?.lags || []) {
    if (L.closed) continue;
    const it = sleeperItem(sport, L, names);
    const n = it && notesRec?.notes?.[it.key];
    const want = n && n.hash === noteHash(it.kind, it.facts) ? { text: n.text, written_utc: n.at, model: n.model } : null;
    if (want ? L.ai_note?.text !== want.text : L.ai_note) {
      if (want) L.ai_note = want; else delete L.ai_note;
      changed++;
    }
  }
  return changed;
}

// Team code -> full name for the prompt. Soccer's clubs come from the players
// record's club registry ({ espnId: { code, name } }).
export function teamNamer(sport, people) {
  if (sport !== 'soccer') return (code) => teamFullName(sport, code);
  const clubs = new Map(Object.values(people?.teams || {}).filter((t) => t?.code && t.name).map((t) => [t.code, t.name]));
  return (code) => clubs.get(String(code || '').toLowerCase()) || null;
}

export const playerNames = (people) => new Map((people?.players || []).map((p) => [p.player_id, p.name]));
