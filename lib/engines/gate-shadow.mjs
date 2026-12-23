// Gate shadows (2026-12-03, owner: "yeah we can have the engine news gate
// tracked"). The news gate (GDELT news spike with a souring or brightening
// tone), the event gate (a high-impact news event the price has not taken in
// yet, #950), the credit gate (bonds in distress) and the storyline gate (a
// major running story getting worse, 2026-12-22) hold back a new engine
// trade. On most engines the held-back trade already runs as a shadow trade,
// so the gate can be scored against what it skipped. The Fundamentals
// engine reads a standing rank every run, so a gated name used to be looked
// at again next run with no shadow trade, and its skips were never scored.
//
// With ENGINES_GATE_SHADOW on (Owner Settings, on by default), a standing
// engine's gated name also opens a shadow trade, once per name while it is
// held back. When the gate clears and the engine opens the name for real, the
// shadow trade closes at that run's mark as "gate-cleared": its result is
// what waiting did. It is not counted by learning, the Allocator or the
// loser brake (the real trade carries on from there, so counting both would
// count one signal twice).
//
// gateScoreboard reads every engine's shadow trades (open and closed) and
// splits the ones a gate held back by gate: how many, how they did, and a
// first read once enough have closed. A held-back trade that lost means the
// gate helped; one that made money means the gate cost the engine that
// trade. Measure only: nothing here opens, closes or sizes a real trade.

import { ENGINES, ENGINE_IDS } from "./config.mjs";
import { PASS_RULE } from "../pass-rule.mjs";

// "unlock" (share unlocks from a prospectus table) and "story" (the storyline
// gate) since 2026-12-22.
export const GATE_KINDS = Object.freeze(["news", "event", "credit", "unlock", "story"]);
export const GATE_LABEL = Object.freeze({ news: "News gate", event: "Event gate", credit: "Credit gate", unlock: "Unlock gate", story: "Storyline gate" });
// A first read of a gate needs this many closed held-back trades of one kind
// (options and shares apart: their % results are on different scales). 200 since
// 2026-12-23 (20 before), the one pass rule's number for closed trades
// (lib/pass-rule.mjs): on 20, luck alone decides whether a gate reads "helped".
export const GATE_READ_MIN = PASS_RULE.sizeSide;

export function gateKindOf(why) {
  const m = /^(news|event|credit|unlock|story) gate:/.exec(String(why || ""));
  return m ? m[1] : null;
}

export function gateShadowEnabled(env = {}) {
  return !/^(0|off|false|no)$/i.test(String(env.ENGINES_GATE_SHADOW ?? "").trim());
}

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r1 = (v) => Math.round(v * 10) / 10;
const isShares = (t) => t?.contract?.structure === "shares";

const counted = (t) => t.status !== "left-coverage" && t.outcome !== "void" && fin(t.optionPnlPct);

// Running totals of held-back trades that fell off the kept shadow list
// (2026-12-04): engines keep the newest 400 closed shadow trades each, so a
// gate's scoreboard used to forget its oldest trades. Each trade cut from the
// list is first added here (per engine, per gate kind, options and shares
// apart), and gateScoreboard counts both. Pure: returns the new totals.
export function foldGatePast(past, dropped) {
  const out = JSON.parse(JSON.stringify(past && typeof past === "object" ? past : {}));
  for (const t of dropped || []) {
    const k = gateKindOf(t?.shadowWhy);
    if (!k) continue;
    const row = (out[k] ||= { held: 0, cleared: 0, options: { n: 0, wins: 0, sum: 0 }, shares: { n: 0, wins: 0, sum: 0 } });
    row.held++;
    if (t.status === "gate-cleared") row.cleared++;
    if (!counted(t)) continue;
    const side = row[isShares(t) ? "shares" : "options"];
    side.n++; if (t.optionPnlPct > 0) side.wins++;
    side.sum = Math.round((side.sum + t.optionPnlPct) * 100) / 100;
  }
  return out;
}

function sideStats(list, past = null) {
  const done = list.filter(counted);
  const pn = past?.n || 0;
  if (!done.length && !pn) return { closed: 0, wins: 0, avgPct: null, read: "too-few" };
  const n = done.length + pn;
  const wins = done.filter((t) => t.optionPnlPct > 0).length + (past?.wins || 0);
  const avg = (done.reduce((s, t) => s + t.optionPnlPct, 0) + (past?.sum || 0)) / n;
  // Lost on average = the gate kept the engine out of losers (it helped);
  // made money on average = the gate cost the engine winners.
  const read = n < GATE_READ_MIN ? "too-few" : avg < 0 ? "helped" : avg > 0 ? "cost" : "flat";
  return { closed: n, wins, avgPct: r1(avg), read, ...(pn ? { archived: pn } : {}) };
}

// state: engines-state.json (state.engines[id].shadow.{open,closed}).
export function gateScoreboard(state, { enabled = true, recent = 30 } = {}) {
  const kinds = {};
  for (const k of GATE_KINDS) kinds[k] = { kind: k, label: GATE_LABEL[k], held: 0, open: 0, cleared: 0, byEngine: {}, options: null, shares: null };
  const closedAll = [];
  const openAll = [];
  const past = {};
  for (const k of GATE_KINDS) past[k] = { options: { n: 0, wins: 0, sum: 0 }, shares: { n: 0, wins: 0, sum: 0 } };
  for (const id of ENGINE_IDS) {
    const sh = state?.engines?.[id]?.shadow;
    if (!sh) continue;
    for (const [k, row] of Object.entries(sh.gatePast || {})) {
      if (!kinds[k]) continue;
      kinds[k].held += row.held || 0; kinds[k].cleared += row.cleared || 0;
      if (row.held) kinds[k].byEngine[id] = (kinds[k].byEngine[id] || 0) + row.held;
      for (const side of ["options", "shares"]) for (const f of ["n", "wins", "sum"]) past[k][side][f] += row[side]?.[f] || 0;
    }
    for (const t of sh.open || []) {
      const k = gateKindOf(t.shadowWhy);
      if (!k) continue;
      kinds[k].held++; kinds[k].open++;
      kinds[k].byEngine[id] = (kinds[k].byEngine[id] || 0) + 1;
      openAll.push({ engine: id, kind: k, symbol: t.symbol, side: t.side, setup: t.setup, entryDate: t.entryDate, optionPnlPct: fin(t.optionPnlPct) ? t.optionPnlPct : null, shares: isShares(t) });
    }
    for (const t of sh.closed || []) {
      const k = gateKindOf(t.shadowWhy);
      if (!k) continue;
      kinds[k].held++;
      if (t.status === "gate-cleared") kinds[k].cleared++;
      kinds[k].byEngine[id] = (kinds[k].byEngine[id] || 0) + 1;
      closedAll.push({ ...t, engine: t.engine || id, kind: k });
    }
  }
  for (const k of GATE_KINDS) {
    const mine = closedAll.filter((t) => t.kind === k);
    kinds[k].options = sideStats(mine.filter((t) => !isShares(t)), past[k].options);
    kinds[k].shares = sideStats(mine.filter((t) => isShares(t)), past[k].shares);
    kinds[k].byEngine = Object.entries(kinds[k].byEngine).map(([engine, n]) => ({ engine, name: ENGINES[engine]?.name || engine, n })).sort((a, b) => b.n - a.n);
  }
  const byDate = (a, b) => String(b.exitDate || b.entryDate || "").localeCompare(String(a.exitDate || a.entryDate || ""));
  const rows = closedAll.sort(byDate).slice(0, recent).map((t) => ({
    engine: t.engine, name: ENGINES[t.engine]?.name || t.engine, kind: t.kind, symbol: t.symbol, side: t.side, setup: t.setup,
    entryDate: t.entryDate || null, exitDate: t.exitDate || null, status: t.status || null, optionPnlPct: fin(t.optionPnlPct) ? t.optionPnlPct : null,
    shares: isShares(t), why: t.shadowWhy || null, ...(t.clearedBy ? { clearedBy: t.clearedBy } : {}),
  }));
  const held = GATE_KINDS.reduce((s, k) => s + kinds[k].held, 0);
  return { enabled: !!enabled, held, readMin: GATE_READ_MIN, kinds: GATE_KINDS.map((k) => kinds[k]), open: openAll.sort(byDate).slice(0, recent), closed: rows };
}
