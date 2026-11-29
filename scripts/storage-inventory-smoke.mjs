// Offline checks for the storage inventory and the Webull option data audit
// (2026-11-29). Run: node scripts/storage-inventory-smoke.mjs
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { keyPattern, keyArea, summarizeListing, growth } from "../lib/storage-inventory.mjs";
import { auditWebullOptions, missingSessions } from "../lib/webull-data/audit.mjs";
import { runInventory, printInventory, lastSavedSession, INVENTORY_PREFIX } from "./storage-inventory.mjs";
import { webullDataKeys } from "../lib/webull-data/store.mjs";

let n = 0;
const ok = (label, cond) => { assert.ok(cond, label); n++; };

ok("snapshot key folded", keyPattern("_stonks/webull-data/v1/options/snapshots/2026-11-20/AAPL.json.gz") === "_stonks/webull-data/v1/options/snapshots/<date>/<SYM>.json.gz");
ok("expired key folded", keyPattern("_stonks/webull-data/v1/options/expired/2026-11-21/AAPL261121C00150000.json.gz") === "_stonks/webull-data/v1/options/expired/<date>/<contract>.json.gz");
ok("generation folded", keyPattern("_stonks/generations/20261128211503123-bake-12-1f-ab12cd34/iv-history/NVDA.json") === "_stonks/generations/<gen>/iv-history/<SYM>.json");
ok("dated and per-name file names folded", keyPattern("_stonks/generations/20261128211503123-bake-12-1f-ab12cd34/picks-run-2026-11-20.json").endsWith("/picks-run-<date>.json")
  && keyPattern("transcript-AAPL.json") === "transcript-<SYM>.json");
ok("game ids and decision snapshot ids folded", keyPattern("_stonks/sports/v1/nba/research/2026/games/401910050.json") === "_stonks/sports/v1/nba/research/2026/games/<id>.json"
  && keyPattern("_stonks/generations/20261128211503123-bake-12-1f-ab12cd34/objects/signal-decisions/2026-11-02T16-04-51-941Z-25b1eb0718061b6b.json").endsWith("/signal-decisions/<id>.json")
  && keyPattern("_stonks/sports/v1/nba/player-games/2025.json").endsWith("/player-games/2025.json"));
ok("plain names kept", keyPattern("picks-accuracy.json") === "picks-accuracy.json" && keyArea("picks-accuracy.json") === "(store root files)");
ok("webull areas split by kind", keyArea("_stonks/webull-data/v1/options/registry/2026-12-18.json.gz") === "_stonks/webull-data/v1/options/registry/");
const s1 = summarizeListing([{ key: "a/x.json", size: 100, uploadedAt: "2026-11-20T00:00:00Z" }, { key: "a/y.json", size: 50, uploadedAt: "2026-11-22T00:00:00Z" }, { key: "_stonks/generations/20261128211503123-b-1-1-a/AAPL.json", size: 10 }]);
ok("summary totals and areas", s1.objects === 3 && s1.bytes === 160 && s1.areas[0].k === "a/" && s1.areas[0].first === "2026-11-20" && s1.generations.count === 1);
const g = growth({ bytes: 100, areas: [{ k: "a/", bytes: 100 }] }, { bytes: 300, areas: [{ k: "a/", bytes: 300 }] }, "2026-11-20T00:00:00Z", "2026-11-22T00:00:00Z");
ok("growth per day", g.totalPerDayBytes === 100 && g.areas[0].perDayBytes === 100);

ok("missing sessions skip weekends and Thanksgiving", missingSessions(["2026-11-20", "2026-11-23"], "2026-11-20", "2026-11-27").join() === "2026-11-24,2026-11-25,2026-11-27");
ok("last saved session: before 17:40 ET the previous one", lastSavedSession(Date.parse("2026-11-24T21:00:00Z")) === "2026-11-23" && lastSavedSession(Date.parse("2026-11-24T23:00:00Z")) === "2026-11-24");

const row = (sym, expiry, k, right, delta, extra = {}) => ({ symbol: sym, expiry, strike: k, right, bid: 1, ask: 1.1, iv: 0.3, delta, oi: 10, volume: 1, spot: 100, quote_time: "x", ...extra });
const docs = [
  { v: 2, date: "2026-11-20", underlying: "AAA", spot: 100, under: { price: 100.5, close: 100 }, _bytes: 2000,
    rows: [row("AAA261218C00100000", "2026-12-18", 100, "C", 0.5), row("AAA261218C00110000", "2026-12-18", 110, "C", 0.25), row("AAA261218P00100000", "2026-12-18", 100, "P", -0.5),
      row("AAA261218P00100000", "2026-12-18", 100, "P", -0.5), row("AAA270115C00100000", "2027-01-15", 100, "C", 0.55, { bid: 0, ask: 0.2, iv: null })] },
  { v: 1, date: "2026-11-23", underlying: "AAA", spot: 100, _bytes: 1000, rows: [row("AAA261218C00100000", "2026-12-18", 100, "C", 0.5)] },
];
const a = auditWebullOptions({ docs, registry: { "2026-11-21": { contracts: { X: {}, Y: {}, Z: {} } } },
  expired: [{ expiry: "2026-11-21", bytes: 500, doc: { bars: [1, 2, 3], first: "2026-10-01", expiry: "2026-11-21" } }],
  state: { jobs: { "option-expiry": { state: { gone: { "2026-11-21": ["Y"] } } } } }, lastSession: "2026-11-24" });
ok("days, gaps, names", a.snapshots.days === 2 && a.snapshots.missingSessions.join() === "2026-11-24" && a.snapshots.names === 1);
ok("duplicate row counted", a.snapshots.quality.duplicateRows === 1);
ok("no-bid share and IV gap", a.snapshots.quality.noBidPct > 0 && a.snapshots.quality.ivMissingWhenQuoted === 0);
ok("30-delta wings in the 20-60 day window", a.snapshots.wing30Delta20to60.expiries === 3 && a.snapshots.wing30Delta20to60.withCallWingPct === 33.3 && a.snapshots.wing30Delta20to60.withPutWingPct === 0);
ok("after-hours spot gap", a.snapshots.quality.afterHoursSpotGapMedianPct === 0.5 && a.snapshots.quality.v2Docs === 1);
ok("field fill rates", a.snapshots.fieldFillPct.bid === 100 && a.snapshots.fieldFillPct.rho === 0);
ok("expired: registered, saved, gone, unsaved", a.expired.pastRegistered === 3 && a.expired.pastSaved === 1 && a.expired.pastGone === 1 && a.expired.pastUnsaved === 1 && a.expired.barsPerContractMedian === 3);

// The whole run on a fake store: one report written, nothing named in the log.
const m = new Map();
const put = (k, v) => m.set(k, gzipSync(Buffer.from(JSON.stringify(v))));
put(webullDataKeys.snapshot("2026-11-20", "AAA"), docs[0]);
put(webullDataKeys.registry("2026-11-21"), { v: 1, expiry: "2026-11-21", contracts: { AAA261121C00100000: { u: "AAA" } } });
put(webullDataKeys.expired("2026-11-21", "AAA261121C00100000"), { symbol: "AAA261121C00100000", expiry: "2026-11-21", first: "2026-10-01", bars: [{ date: "2026-10-01", close: 1.25 }] });
m.set("picks-accuracy.json", Buffer.from("{}"));
put(`${INVENTORY_PREFIX}2026-11-20.json.gz`, { atIso: "2026-11-20T15:00:00Z", bytes: 10, areas: [] });
const store = { rawList: async (p) => [...m.keys()].filter((k) => k.startsWith(p)).map((key) => ({ key, size: m.get(key).length, uploadedAt: "2026-11-25T00:00:00Z" })),
  rawGet: async (k) => m.get(k) || null, rawPut: async (k, v) => { m.set(k, Buffer.from(v)); } };
const inv = await runInventory(store, { nowMs: Date.parse("2026-11-29T15:00:00Z") });
ok("report written for the day", m.has(`${INVENTORY_PREFIX}2026-11-29.json.gz`) && JSON.parse(gunzipSync(m.get(`${INVENTORY_PREFIX}2026-11-29.json.gz`))).objects === inv.objects);
ok("growth against the previous report", inv.growth && inv.prevAtIso === "2026-11-20T15:00:00Z");
ok("webull audit inside", inv.webullOptions.snapshots.rows === 5 && inv.webullOptions.expired.contractsSaved === 1);
const lines = [];
const log = console.log; console.log = (s) => lines.push(String(s));
printInventory(inv);
console.log = log;
const text = lines.join("\n");
ok("log names no ticker, contract or price", !/AAA|1\.25|100\.5/.test(text) && text.includes("STORAGE_INVENTORY_JSON "));

console.log(`storage inventory smoke: ${n} checks passed`);
