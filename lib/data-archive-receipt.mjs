// Clearing the store once the Mac has the data (2026-12-05, owner: "to keep
// storage small after my mac downloads the data we can remove that site data
// next week"; "we don't want to overload Mingstreet storages").
//
// The Mac copy (scripts/archive-export.mjs) holds only a read-only key, so it
// cannot tell the store what it has. Instead it prints a receipt: one line per
// archive day with the first 16 hex characters of the SHA-256 of each daily
// file it downloaded and checked. The Owner pastes it on the Data archive page
// (POST /api/auth/data-archive), which saves it under
// _stonks/archive/v1/index/receipt.json. The next Daily build reads each named
// file from the store, hashes it, and deletes it only when:
//   - the hash equals the receipt's (the Mac holds exactly these bytes),
//   - the day is at least CLEAR_AFTER_DAYS old (flow days: FLOW_CLEAR_DAYS,
//     because the flow scan still rewrites the last 7 days),
//   - it is not a month-end backup (one backup a month stays in the store as
//     a spare),
//   - today is on or after CLEAR_START_DATE (2026-12-07, owner: "the drive
//     doesn't come in yet. We need to extend the delete date by 3 days":
//     the first clearing moved from Mon 2026-12-14 to Thu 2026-12-17, so the
//     drive can take a copy before the store lets go of any day).
// A cleared day is written down (index/pruned.json) and never written again,
// so a late rewrite cannot replace the Mac's full copy with a partial one.
// A file that changed after the Mac copied it stays until the next receipt.
// Nothing is cleared without a receipt. No AI, no market data.
//
// Sending it without pasting (2026-12-05): the store holds a random token at
// RECEIPT_TOKEN_KEY (written by the bake, never published or served). Only a
// key that can read the private store can read it, so the weekly Mac copy
// reads it with its read-only key and posts the receipt to
// /api/auth/data-archive with the token as a bearer; the site checks it
// against the stored copy. The bake still hashes every file before deleting
// it, so a receipt only ever clears bytes the Mac proved it holds.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ARCHIVE_PREFIX, ARCHIVE_KINDS, archiveKey, parseArchiveKey } from "./data-archive.mjs";

export const RECEIPT_KEY = `${ARCHIVE_PREFIX}index/receipt.json`;
export const PRUNED_KEY = `${ARCHIVE_PREFIX}index/pruned.json`;
export const RECEIPT_TOKEN_KEY = `${ARCHIVE_PREFIX}index/receipt-token.json`;
export const RECEIPT_HEAD = "MINGSTREET ARCHIVE RECEIPT v1";
export const CLEAR_AFTER_DAYS = 7;
export const FLOW_CLEAR_DAYS = 10;
// No day is cleared before this ET date (move it later to wait longer).
export const CLEAR_START_DATE = "2026-12-17";
export const RECEIPT_MAX_CHARS = 200000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HASH = /^[0-9a-f]{16}$/;

export const hash16 = (buf) => createHash("sha256").update(Buffer.from(buf)).digest("hex").slice(0, 16);

// The Mac side: files = [{ key, sha256 }] it downloaded and checked, that the
// store listed this run. One line per day, kinds in a fixed order.
export function buildReceipt(files, { atIso }) {
  const byDate = new Map();
  for (const f of files || []) {
    const p = parseArchiveKey(f?.key);
    if (!p || !/^[0-9a-f]{64}$/.test(String(f.sha256 || ""))) continue;
    if (!byDate.has(p.date)) byDate.set(p.date, new Map());
    byDate.get(p.date).set(p.kind, f.sha256.slice(0, 16));
  }
  const lines = [...byDate.keys()].sort().map((d) => {
    const m = byDate.get(d);
    return d + " " + ARCHIVE_KINDS.filter((k) => m.has(k)).map((k) => `${k}:${m.get(k)}`).join(" ");
  });
  return [`${RECEIPT_HEAD} ${atIso}`, ...lines].join("\n") + "\n";
}

// The store side: the pasted text -> { atIso, entries: [{ kind, date, hash }] }
// or { error }. Extra spaces, blank lines and a pasted shell prompt are fine.
export function parseReceipt(text) {
  const s = String(text ?? "");
  if (!s.trim()) return { error: "The receipt is empty. Paste the lines your Mac copy printed." };
  if (s.length > RECEIPT_MAX_CHARS) return { error: "The receipt is too long." };
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const headAt = lines.findIndex((l) => l.startsWith(RECEIPT_HEAD));
  if (headAt < 0) return { error: `The first line should start with "${RECEIPT_HEAD}". Paste everything the Mac copy printed under "Receipt".` };
  const atIso = lines[headAt].slice(RECEIPT_HEAD.length).trim();
  if (!Number.isFinite(Date.parse(atIso))) return { error: "The receipt's time is not readable." };
  const entries = [];
  for (const line of lines.slice(headAt + 1)) {
    const parts = line.split(/\s+/);
    if (!DATE.test(parts[0])) { if (/^\d{4}-/.test(parts[0])) return { error: `Unreadable line: ${line.slice(0, 60)}` }; continue; }
    for (const part of parts.slice(1)) {
      const [kind, hash] = part.split(":");
      if (!ARCHIVE_KINDS.includes(kind) || !HASH.test(hash || "")) return { error: `Unreadable entry "${part.slice(0, 40)}" on ${parts[0]}.` };
      entries.push({ kind, date: parts[0], hash });
    }
  }
  if (!entries.length) return { error: "The receipt names no archive files." };
  return { atIso: new Date(Date.parse(atIso)).toISOString(), entries };
}

// The token record: { v, token (64 hex), createdAtIso } or null.
export function readReceiptToken(body) {
  try {
    const j = JSON.parse(Buffer.from(body).toString("utf8"));
    return j && /^[0-9a-f]{64}$/.test(String(j.token || "")) ? j : null;
  } catch { return null; }
}

// Store side: make the token once (the bake, or the Owner's page); later
// calls only read it.
export async function ensureReceiptToken(store, nowIso = new Date().toISOString()) {
  let b = null;
  try { b = await store.rawGet(RECEIPT_TOKEN_KEY); } catch { return null; }
  const have = b == null ? null : readReceiptToken(b);
  if (have) return have;
  if (b != null) return null; // unreadable copy: leave it for a person, never overwrite blind
  const doc = { v: 1, token: randomBytes(32).toString("hex"), createdAtIso: nowIso };
  await store.rawPut(RECEIPT_TOKEN_KEY, Buffer.from(JSON.stringify(doc)));
  return doc;
}

// Constant-time check of a bearer against the stored token.
export function receiptTokenOk(stored, given) {
  const a = Buffer.from(String(stored?.token || ""), "utf8");
  const b = Buffer.from(String(given || "").trim(), "utf8");
  return a.length === 64 && b.length === a.length && timingSafeEqual(a, b);
}

export function receiptSummary(rec) {
  const dates = [...new Set((rec?.entries || []).map((e) => e.date))].sort();
  return { atIso: rec?.atIso || null, receivedAtIso: rec?.receivedAtIso || null, by: rec?.by || null, files: (rec?.entries || []).length, first: dates[0] || null, last: dates.at(-1) || null };
}

export function readPruned(text) {
  try {
    const j = typeof text === "string" ? JSON.parse(text) : text;
    if (j && typeof j === "object" && j.days && typeof j.days === "object") return { v: 1, days: j.days, checked: j.checked || {}, last: j.last || null };
  } catch { /* fresh */ }
  return { v: 1, days: {}, checked: {}, last: null };
}
export const isPruned = (pruned, kind, date) => !!pruned?.days?.[kind]?.[date];

const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
const monthEnd = (dates, d) => !dates.some((x) => x > d && x.slice(0, 7) === d.slice(0, 7));

// Decide, per receipt entry, what to do. listing = raw list of the archive
// prefix ({ key, size, uploadedAt }). Pure: the caller reads and deletes.
export function planClear({ receipt, listing, pruned, today, clearAfterDays = CLEAR_AFTER_DAYS, flowClearDays = FLOW_CLEAR_DAYS, startDate = CLEAR_START_DATE }) {
  const byKey = new Map((listing || []).map((o) => [o.key, o]));
  const backupDates = (listing || []).map((o) => parseArchiveKey(o.key)).filter((p) => p?.kind === "backups").map((p) => p.date);
  const out = [];
  for (const e of receipt?.entries || []) {
    const key = archiveKey(e.kind, e.date);
    const o = byKey.get(key);
    if (isPruned(pruned, e.kind, e.date)) { out.push({ ...e, key, act: "done" }); continue; }
    if (!o) { out.push({ ...e, key, act: "gone" }); continue; }
    const age = daysBetween(e.date, today);
    if (startDate && DATE.test(startDate) && String(today) < startDate) { out.push({ ...e, key, act: "wait", age, until: startDate }); continue; }
    if (age < (e.kind === "flow" ? flowClearDays : clearAfterDays)) { out.push({ ...e, key, act: "wait", age }); continue; }
    if (e.kind === "backups" && monthEnd(backupDates, e.date)) { out.push({ ...e, key, act: "keep-month-end" }); continue; }
    const c = pruned?.checked?.[key];
    if (c && c.hash === e.hash && c.size === Number(o.size) && c.up === (o.uploadedAt || null)) { out.push({ ...e, key, act: "changed", cached: true }); continue; }
    out.push({ ...e, key, act: "check", size: Number(o.size) || 0, up: o.uploadedAt || null });
  }
  return out;
}

// Store side: run the plan. Deletes only files whose bytes hash to the receipt.
export async function clearWithReceipt(store, log, { nowIso, today, listing, clearAfterDays, flowClearDays, startDate = CLEAR_START_DATE }) {
  let receipt = null;
  try { const b = await store.rawGet(RECEIPT_KEY); if (b != null) receipt = JSON.parse(Buffer.from(b).toString("utf8")); } catch { receipt = null; }
  let pruned = readPruned(null);
  try { const b = await store.rawGet(PRUNED_KEY); if (b != null) pruned = readPruned(Buffer.from(b).toString("utf8")); } catch { /* fresh */ }
  if (!receipt?.entries?.length) return { pruned, summary: null };
  const plan = planClear({ receipt, listing, pruned, today, clearAfterDays, flowClearDays, startDate });
  const notYet = !!(startDate && DATE.test(startDate) && String(today) < startDate);
  const s = { receipt: receiptSummary(receipt), checkedAtIso: nowIso, startsOn: notYet ? startDate : null, cleared: 0, clearedBytes: 0, waiting: 0, changed: 0, monthEnds: 0, gone: 0, done: 0, failed: 0 };
  let dirty = false;
  for (const p of plan) {
    if (p.act === "wait") { s.waiting++; continue; }
    if (p.act === "keep-month-end") { s.monthEnds++; continue; }
    if (p.act === "gone") { s.gone++; continue; }
    if (p.act === "done") { s.done++; continue; }
    if (p.act === "changed") { s.changed++; continue; }
    try {
      const body = await store.rawGet(p.key);
      if (body == null) { s.gone++; continue; }
      if (hash16(body) !== p.hash) {
        s.changed++;
        pruned.checked[p.key] = { hash: p.hash, size: p.size, up: p.up };
        dirty = true;
        continue;
      }
      // Record first, then delete: a crash between the two leaves a day
      // marked cleared that still sits in the store (safe), never the reverse.
      pruned.days[p.kind] ||= {};
      pruned.days[p.kind][p.date] = { at: nowIso, bytes: Buffer.from(body).length, hash: p.hash };
      delete pruned.checked[p.key];
      await store.rawPut(PRUNED_KEY, Buffer.from(JSON.stringify(pruned)));
      await store.rawDel(p.key);
      s.cleared++; s.clearedBytes += Buffer.from(body).length;
    } catch (err) {
      s.failed++;
      log?.(`archive clear ${p.kind} ${p.date}: skipped (${String(err?.message || err).split("\n")[0]})`);
    }
  }
  const same = (a) => JSON.stringify({ ...(a || {}), checkedAtIso: null });
  const changedSummary = same(pruned.last) !== same(s);
  pruned.last = s;
  if (dirty || s.cleared || changedSummary) {
    try { await store.rawPut(PRUNED_KEY, Buffer.from(JSON.stringify(pruned))); } catch { /* next build */ }
  }
  if (notYet) log?.(`archive clear: nothing cleared before ${startDate}; ${s.waiting} files waiting`);
  else log?.(`archive clear: ${s.cleared} files cleared (${(s.clearedBytes / 1048576).toFixed(1)} MB) the Mac has; ${s.waiting} waiting to be ${clearAfterDays ?? CLEAR_AFTER_DAYS}+ days old; ${s.changed} changed since the Mac copy; ${s.monthEnds} month-end backups kept`);
  return { pruned, summary: s };
}

// A store wrapper that refuses to write an archive day already cleared (the
// Mac holds the full copy; a late partial rewrite must not replace it).
export function guardCleared(store, pruned, log) {
  return {
    ...store,
    rawPut: async (key, body) => {
      const p = parseArchiveKey(key);
      if (p && isPruned(pruned, p.kind, p.date)) {
        log?.(`archive ${p.kind} ${p.date}: already on the Mac and cleared here; not written again`);
        throw Object.assign(new Error("archive day already cleared"), { code: "ARCHIVE_CLEARED" });
      }
      return store.rawPut(key, body);
    },
  };
}
