// Every trade behind a flagged option contract (build 53, 2026-12-23, owner
// picked "Read every trade" from the block trades research;
// docs/top-picks.md "Read from every trade").
//
// The hourly scan flags a contract whose volume jumped. Until this build the
// whole hour took the side of its LAST trade, which was a median of one
// contract, and 27% of the volume behind the flags was packages (spreads,
// trades tied to stock) that say nothing about direction. This module reads
// the hour's own trades from Alpaca's free option trade history (15 minutes
// late, no paid plan, no AI) and keeps two numbers per flag:
//
//   net     contracts bought minus sold, over bought plus sold, -1 to +1,
//           single trades only. A trade above the last different price is a
//           buy, below it a sell; at the same price it keeps the last
//           direction (the tick rule: right on 73% of 240 trades that a quote
//           could settle).
//   single  the share of the hour's contracts that were single trades.
//
// lib/flow-direction.mjs turns them into the vote (tapeSide: no side under
// 10% either way) while FLOW_ALL_TRADES is on. The reads live in
// flow-tape.json, Owner only: our own result, never Alpaca's trades.
//
// A flag with no read has no side. It is never given the last trade's side
// instead; the next scan tries it again, since these are past trades. Nothing
// here throws past updateFlowTape, so a scan never fails because of Alpaca.
//
// The log lines print counts only: the Actions log is public.
import { flagKey, countablePrint, etDate, FEED_DELAY_MS, TAPE_SIDE_MIN } from "./flow-direction.mjs";

export const FLOW_TAPE_KEY = "flow-tape.json";
export const FLOW_TAPE_VERSION = 1;
export const TRADES_PATH = "/v1beta1/options/trades";
export const PAGE_LIMIT = 10000;
// Pages read for one contract at most (ten million-contract days fit in far
// fewer; this only stops a runaway loop).
export const MAX_PAGES = 12;
// One scan's limits. A normal scan needs about ten requests. The Daily build
// waits in the same queue, so a scan during the day stops after 45 seconds;
// the scans before the open and after the close may take 4 minutes. Nothing
// waits there on a normal day. After the switch-on, or a day without Alpaca,
// they catch up on the week before the 11:00 ET Top Picks run.
export const TAPE_MAX_CALLS = 900;
export const TAPE_BUDGET_MS = 45000;
export const TAPE_OFF_HOURS_BUDGET_MS = 240000;
export const tapeBudgetMs = (etMinSinceOpen) => (Number.isFinite(etMinSinceOpen) && (etMinSinceOpen < 0 || etMinSinceOpen >= 390) ? TAPE_OFF_HOURS_BUDGET_MS : TAPE_BUDGET_MS);
// This many failed reads in a row means Alpaca is down: stop, try next scan.
export const MAX_FAILS_IN_A_ROW = 4;
// The trades found must cover at least this share of the volume that flagged.
// Less means the contract or the day did not match, so the flag stays unread.
export const MIN_COVER = 0.5;
// A flag still short of trades this long after its scan is settled with no
// side, so one odd contract doesn't keep its stock waiting all week.
export const THIN_SETTLE_MS = 24 * 3600000;

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r3 = (v) => Math.round(v * 1000) / 1000;

// The exchange label (OPRA sale condition) on each option trade.
//   single   a plain trade: automatic, sweep, single-order auction, floor
//   package  part of a multi-leg order, tied to stock, or an arranged cross
//   other    anything else (late, cancelled, unknown): left out of the side
const SINGLE = new Set(["I", "S", "a", "b", "e"]);
const PACKAGE = new Set([..."cdfghijlmknopqrs"]);
export function tradeKind(code) {
  const chars = [...(Array.isArray(code) ? code.join("") : String(code ?? ""))].filter((x) => x.trim() !== "");
  if (chars.some((x) => PACKAGE.has(x))) return "package";
  return chars.every((x) => SINGLE.has(x)) ? "single" : "other"; // no label = a plain trade
}

// The exchange's name for a contract: NVDA261218C00180000.
export function occSymbol(e) {
  const strike = num(e?.strike), exp = num(e?.expSec), root = String(e?.symbol || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!root || root.length > 6 || !(strike > 0) || !(exp > 0) || (e.side !== "call" && e.side !== "put")) return null;
  const day = new Date(exp * 1000).toISOString().slice(2, 10).replaceAll("-", "");
  return `${root}${day}${e.side === "put" ? "P" : "C"}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
}

// The hour's read from one contract's trades, OLDEST FIRST: { p, s, c }. The
// window is the last trades that add up to `need` contracts; the trades before
// it only give the first one a price to be compared with.
export function readTrades(trades, need) {
  const list = (Array.isArray(trades) ? trades : []).filter((t) => num(t?.p) > 0 && num(t?.s) > 0);
  let from = list.length, left = num(need) || 0;
  while (from > 0 && left > 0) { from--; left -= Number(list[from].s); }
  let last = null, dir = 0, buy = 0, sell = 0, single = 0, total = 0, n = 0;
  for (let i = 0; i < list.length; i++) {
    const p = Number(list[i].p), s = Number(list[i].s), inside = i >= from;
    if (inside) total += s;
    if (tradeKind(list[i].c) !== "single") continue;
    if (last != null && p !== last) dir = p > last ? 1 : -1;
    last = p;
    if (!inside) continue;
    n++; single += s;
    if (dir > 0) buy += s; else if (dir < 0) sell += s;
  }
  return { net: buy + sell > 0 ? r3((buy - sell) / (buy + sell)) : null, single: total > 0 ? r3(single / total) : 0, n, total };
}

// Newest-first trades hold the whole window and one single trade before it at
// a different price (or the day has no more): nothing older can change the read.
function windowComplete(desc, need) {
  let left = need, i = 0, first = null;
  for (; i < desc.length && left > 0; i++) { left -= Number(desc[i].s) || 0; if (tradeKind(desc[i].c) === "single") first = Number(desc[i].p); }
  if (left > 0) return false;
  if (first == null) return true; // no single trade in the window: no side to find
  for (; i < desc.length; i++) if (tradeKind(desc[i].c) === "single" && Number(desc[i].p) !== first) return true;
  return false;
}

// One flag's read, or { error }. Trades run from the flag's own day up to 15
// minutes before the scan, the delay Yahoo's option volume carries.
export async function readFlag(client, e, { late = () => false } = {}) {
  const occ = occSymbol(e), end = Date.parse(e?.scannedAt) - FEED_DELAY_MS, day = etDate(e?.scannedAt), need = num(e?.deltaVol);
  if (!occ || !Number.isFinite(end) || !day || !(need > 0)) return { error: "flag cannot be matched to a contract", status: 0, skip: true };
  const desc = [];
  let token = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0 && late()) return { error: "time limit", status: 0, late: true };
    const r = await client.data(TRADES_PATH, { symbols: occ, start: `${day}T13:00:00Z`, end: new Date(end).toISOString(), limit: PAGE_LIMIT, sort: "desc", page_token: token });
    if (r?.status !== 200 || !r.body || typeof r.body !== "object") return { error: r?.error || "no answer", status: r?.status || 0 };
    const got = r.body.trades?.[occ];
    if (Array.isArray(got)) for (const t of got) desc.push(t);
    token = r.body.next_page_token || null;
    if (!token || windowComplete(desc, need)) break;
  }
  const read = readTrades(desc.reverse(), need);
  if (read.total < need * MIN_COVER) return { error: "too few trades found", status: 200, thin: true };
  return { net: read.net, single: read.single, n: read.n };
}

export function emptyFlowTape() {
  return { version: FLOW_TAPE_VERSION, updatedAt: null, sideMin: TAPE_SIDE_MIN, reads: {}, health: null };
}
export function cleanFlowTape(raw) {
  const out = emptyFlowTape();
  if (!raw || typeof raw !== "object" || raw.version !== FLOW_TAPE_VERSION) return out;
  for (const [k, v] of Object.entries(raw.reads && typeof raw.reads === "object" ? raw.reads : {})) {
    if (v && typeof v === "object" && num(v.single) != null && (v.net === null || num(v.net) != null)) out.reads[k] = v;
  }
  return { ...out, updatedAt: raw.updatedAt || null, health: raw.health && typeof raw.health === "object" ? raw.health : null };
}

// Counts for the log line, the health row and the engines page (`even` = read,
// but no side: balanced, all packages, or too few trades found).
export function tapeCounts(tape, entries) {
  const c = { flags: 0, countable: 0, side: 0, even: 0, unread: 0 };
  for (const e of Array.isArray(entries) ? entries : []) {
    c.flags++;
    if (!countablePrint(e)) continue;
    c.countable++;
    const r = tape?.reads?.[flagKey(e)];
    if (!r) c.unread++;
    else if (num(r.net) != null && Math.abs(r.net) >= TAPE_SIDE_MIN) c.side++;
    else c.even++;
  }
  return c;
}

// Reads every flag in the 7-day log that can count and has no read yet, newest
// first, and drops the reads whose flag left the log. Returns the new state;
// never throws.
export async function updateFlowTape({ entries, prior, client, nowMs = Date.now(), maxMs = TAPE_BUDGET_MS, clock = Date.now, on = true } = {}) {
  const was = cleanFlowTape(prior), nowIso = new Date(nowMs).toISOString(), reads = {};
  const list = Array.isArray(entries) ? entries : [], queue = [], queued = new Set();
  for (const e of list) {
    if (!countablePrint(e)) continue;
    const k = flagKey(e);
    if (was.reads[k]) reads[k] = was.reads[k];
    else if (!queued.has(k)) { queued.add(k); queue.push([k, e]); }
  }
  queue.sort((a, b) => String(b[1].scannedAt).localeCompare(String(a[1].scannedAt)));
  const health = { atIso: nowIso, ok: false, waiting: queue.length, read: 0, failed: 0, thin: 0, left: 0, calls: 0, why: null };
  if (!on) health.why = "switched off";
  else if (!client?.ok) health.why = "no Alpaca key";
  else {
    const start = clock(), late = () => clock() - start > maxMs;
    let row = 0;
    for (const [k, e] of queue) {
      if (late()) { health.why = "time limit"; break; }
      let r;
      try { r = await readFlag(client, e, { late }); } catch (err) { r = { error: client.scrub ? client.scrub(err?.message || err) : "failed", status: 0 }; }
      if (!r.error) { reads[k] = { ...r, at: nowIso }; health.read++; row = 0; continue; }
      if (r.late) { health.why = r.error; break; }
      if (r.skip || r.thin) {
        health.thin++; row = 0;
        if (r.skip || nowMs - Date.parse(e.scannedAt) > THIN_SETTLE_MS) reads[k] = { net: null, single: 0, n: 0, thin: true, at: nowIso };
        continue;
      }
      health.failed++; row++;
      health.why = String(r.error).slice(0, 160);
      // A refused key or plan won't change within this scan.
      if ([401, 403].includes(r.status) || /call budget/.test(health.why) || row >= MAX_FAILS_IN_A_ROW) break;
    }
    health.left = queue.length - health.read - health.thin;
    health.ok = health.failed === 0 && health.left === 0;
    health.calls = client.stats?.calls ?? 0;
  }
  if (!on || !client?.ok) health.left = queue.length;
  // What the health row and the data check read: flags that can count, how many
  // of them have their read, and the last scan that left none behind.
  const c = tapeCounts({ reads }, list);
  health.countable = c.countable;
  health.settled = c.countable - c.unread;
  health.lastOkAt = health.ok ? nowIso : was.health?.lastOkAt || null;
  return { version: FLOW_TAPE_VERSION, updatedAt: nowIso, sideMin: TAPE_SIDE_MIN, reads, health };
}
