// What each check touched in this run: pages loaded, data files read, live
// endpoints called, tests run. Each check runs inside its own async scope
// (`inCheck`), so a read anywhere below it is booked to that check. The
// coverage map (coverage.mjs) joins these with the inventory of pages,
// library files, data files, endpoints and tests. Read-only bookkeeping.
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage();
export const KINDS = Object.freeze(["page", "lib", "data", "endpoint", "test"]);

// Run fn with checkId as the current check.
export const inCheck = (checkId, fn) => scope.run(checkId, fn);
export const currentCheck = () => scope.getStore() || null;

// Per-symbol, per-day and per-id keys collapse to one family, so the map
// lists "<SYM>.json" once instead of 78 times.
export function normalizeDataKey(key) {
  let k = String(key || "").trim().replace(/^\/+/, "").replace(/^(api\/)?data\//, "").split("?")[0];
  if (!k) return "";
  // Catalog spellings of a family ({SYMBOL}, {DATE}) are the same family.
  k = k.replace(/\{(?:SYMBOL|SYM|TICKER)\}/g, "<SYM>").replace(/\{DATE\}/g, "<date>");
  k = k.replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, "<date>");
  k = k.replace(/(^|[/-])\^?[A-Z][A-Z0-9.=]{0,9}(\.json(?:\.gz)?)$/, "$1<SYM>$2");
  k = k.replace(/\/\^?[A-Z][A-Z0-9.=]{0,9}\//g, "/<SYM>/");
  k = k.replace(/\/[0-9a-f]{16,}(\.\w+)?$/i, "/<id>$1");
  return k;
}

export function normalizeEndpoint(path) {
  const p = String(path || "").split("?")[0].split("#")[0];
  if (/^\/(api\/)?data\//.test(p)) return "/data/*";
  return p.replace(/\/+$/, "") || "/";
}

export function createTouches() {
  const map = new Map(); // "kind\u0000id" -> Map(checkId -> via)
  // via: "live" (read or requested) or "source" (its code was read and
  // checked, not run). A live touch wins over a source one.
  function touch(kind, id, via = "live") {
    const check = currentCheck();
    if (!check || !KINDS.includes(kind)) return;
    const name = kind === "data" ? normalizeDataKey(id) : kind === "endpoint" ? normalizeEndpoint(id) : String(id || "");
    if (!name) return;
    const k = `${kind}\u0000${name}`;
    let m = map.get(k);
    if (!m) map.set(k, (m = new Map()));
    const v = via === "source" ? "source" : "live";
    if (m.get(check) !== "live") m.set(check, v);
  }
  // [{ kind, id, checks: [...], via: { checkId: "live" | "source" } }]
  const list = () => [...map].map(([k, m]) => { const [kind, id] = k.split("\u0000"); return { kind, id, checks: [...m.keys()].sort(), via: Object.fromEntries(m) }; });
  return { touch, list, map };
}

// The run's recorder, so helpers with no ctx (nodeScript) can book what
// they run. createContext sets it.
let sink = null;
export const setTouchSink = (fn) => { sink = typeof fn === "function" ? fn : null; };
const RUNNERS = /^scripts\/(audit-checks|audit-suite)\.mjs$/;
// A check that reads a library file's code to test it (not a bulk scan of
// every file) books it as "source".
export function sourceRead(path) { if (/^lib\/.*\.mjs$/.test(String(path || ""))) sink?.("lib", path, "source"); }
export function scriptRan(args) { for (const a of Array.isArray(args) ? args : []) if (/^scripts\/.*\.m?js$/.test(a) && !RUNNERS.test(a)) sink?.("test", a); }

// A store whose reads book the key to the current check. Writes pass
// through untouched (the audit writes only its own report).
export function touchingStore(store, touch) {
  if (!store) return store;
  const w = Object.create(store);
  for (const m of ["get", "rawGet"]) if (typeof store[m] === "function") w[m] = (key, ...rest) => { touch("data", key); return store[m](key, ...rest); };
  if (typeof store.rawList === "function") w.rawList = (prefix, ...rest) => { touch("data", `${prefix}*`); return store.rawList(prefix, ...rest); };
  return w;
}
