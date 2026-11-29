// What the private store holds, by kind of object (2026-11-29, owner request:
// "keep track of everything we store and their size").
//
// Pure helpers for scripts/storage-inventory.mjs. A key's date, ticker,
// contract and generation parts are folded into placeholders, so the summary
// says "_stonks/webull-data/v1/options/snapshots/<date>/<SYM>.json.gz: 546
// objects, 6.1 MB" and never names a stock or a price (the workflow log is
// public).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const OCC = /^[A-Z][A-Z0-9.]{0,5}\d{6}[CP]\d{8}$/;
const SYM = /^[A-Z^][A-Z0-9.^=-]{0,9}$/;
// Long random-looking ids: hex hashes, a generation id (time stamp + owner
// + pid + counter + random, lib/datastore.mjs generationId), a long number
// (a sports game id) or a time-stamped snapshot id (signal-decisions).
const ID = /^[a-f0-9]{12,}$|^\d{14,}-[a-z0-9-]+$|^\d{6,}$|^\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9]{8,}$/i;

export function foldSegment(seg, { last = false } = {}) {
  const s = String(seg);
  if (DATE.test(s)) return "<date>";
  if (MONTH.test(s)) return "<month>";
  if (!last) {
    if (OCC.test(s)) return "<contract>";
    if (SYM.test(s)) return "<SYM>";
    if (ID.test(s)) return "<id>";
    return s;
  }
  // A file name: fold its stem, keep the extension.
  const m = /^(.*?)((?:\.[a-z0-9]+)+)$/i.exec(s);
  const stem = m ? m[1] : s, ext = m ? m[2] : "";
  let f = stem;
  if (DATE.test(stem)) f = "<date>";
  else if (OCC.test(stem)) f = "<contract>";
  else if (SYM.test(stem)) f = "<SYM>";
  else if (ID.test(stem)) f = "<id>";
  else f = stem.replace(/\d{4}-\d{2}-\d{2}/g, "<date>").replace(/-[A-Z][A-Z0-9.]{0,9}$/, "-<SYM>");
  return f + ext;
}

// A key's pattern: every segment folded.
export function keyPattern(key) {
  const parts = String(key).split("/");
  return parts.map((p, i) => (i === 2 && parts[0] === "_stonks" && parts[1] === "generations" && i < parts.length - 1) ? "<gen>"
    : foldSegment(p, { last: i === parts.length - 1 })).join("/");
}

// The area a key belongs to, for the top-level table: the first two folded
// directory levels (three under _stonks/, five under _stonks/webull-data/).
export function keyArea(key) {
  const dirs = keyPattern(key).split("/").slice(0, -1);
  if (!dirs.length) return "(store root files)";
  const depth = dirs[0] === "_stonks" ? (dirs[1] === "webull-data" ? 5 : dirs[1] === "generations" ? 2 : 3) : 2;
  return dirs.slice(0, depth).join("/") + "/";
}

const bump = (map, k, o) => {
  const g = map.get(k) || { objects: 0, bytes: 0, first: null, last: null };
  g.objects++; g.bytes += o.size || 0;
  const t = o.uploadedAt ? String(o.uploadedAt).slice(0, 10) : null;
  if (t && (!g.first || t < g.first)) g.first = t;
  if (t && (!g.last || t > g.last)) g.last = t;
  map.set(k, g);
};

// [{ key, size, uploadedAt }] -> { objects, bytes, areas, patterns, generations }
export function summarizeListing(list) {
  const areas = new Map(), patterns = new Map(), gens = new Map();
  let objects = 0, bytes = 0;
  for (const o of list || []) {
    if (!o?.key) continue;
    objects++; bytes += o.size || 0;
    bump(areas, keyArea(o.key), o);
    bump(patterns, keyPattern(o.key), o);
    const g = /^_stonks\/generations\/([^/]+)\//.exec(o.key);
    if (g) bump(gens, g[1], o);
  }
  const rows = (m, n) => [...m.entries()].map(([k, v]) => ({ k, ...v })).sort((a, b) => b.bytes - a.bytes).slice(0, n);
  const genRows = [...gens.values()].sort((a, b) => String(b.last).localeCompare(String(a.last)));
  return {
    objects, bytes,
    areas: rows(areas, 200),
    patterns: rows(patterns, 400),
    generations: { count: gens.size, bytes: genRows.reduce((a, g) => a + g.bytes, 0), newestBytes: genRows[0]?.bytes || 0 },
  };
}

// Growth per area between two summaries, per calendar day.
export function growth(prev, cur, prevIso, curIso) {
  const days = Math.max(1 / 24, (Date.parse(curIso) - Date.parse(prevIso)) / 86400000);
  const before = new Map((prev?.areas || []).map((a) => [a.k, a]));
  const out = (cur?.areas || []).map((a) => {
    const b = before.get(a.k);
    return { k: a.k, bytes: a.bytes, deltaBytes: a.bytes - (b?.bytes || 0), perDayBytes: Math.round((a.bytes - (b?.bytes || 0)) / days) };
  });
  return { days: Math.round(days * 100) / 100, totalPerDayBytes: Math.round(((cur?.bytes || 0) - (prev?.bytes || 0)) / days), areas: out };
}

export const mb = (b) => (b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 2);
