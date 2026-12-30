#!/usr/bin/env node
// Offline test of the server time meter (lib/cpu-meter.mjs) and its sums and
// warning (lib/server-time.mjs), 2026-12-24.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createMeter, CPU_METER_PREFIX } from "../lib/cpu-meter.mjs";
import { SERVER_TIME, collectServerTime, serverTimeEstimate, serverTimeForPage, serverTimeLine, sumMeterDay, measuredToday } from "../lib/server-time.mjs";

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok - " + name); };
const memStore = (over = {}) => {
  const files = new Map();
  return { files, backend: "r2", reads: 0,
    async rawPut(k, b) { files.set(k, Buffer.from(b)); }, async rawGet(k) { this.reads++; return files.get(k) || null; },
    async rawList(p) { return [...files.keys()].filter((k) => k.startsWith(p)).map((key) => ({ key })); }, async rawDel(k) { files.delete(k); }, ...over };
};
const rig = (over = {}) => {
  const s = { cpu: 0, at: Date.parse("2026-12-24T15:00:00Z"), waits: [], loads: 0, store: memStore() };
  s.metered = createMeter({ env: { VERCEL_ENV: "production" }, cpu: () => s.cpu, now: () => s.at, id: "box-1", waitUntil: (p) => s.waits.push(p), loadStore: async () => { s.loads++; return s.store; }, ...over });
  s.saved = () => [...s.store.files].map(([k, b]) => [k, JSON.parse(b)]);
  s.settle = async () => { await Promise.all(s.waits); };
  return s;
};

await ok("off Vercel, and with CPU_METER=0, it is a pass-through", async () => {
  for (const env of [{}, { VERCEL_ENV: "production", CPU_METER: "0" }]) {
    const s = rig({ env }), h = s.metered("quote", (req, res) => [req.n, res.n]);
    s.cpu = 5000;
    assert.deepEqual(await h({ n: 1 }, { n: 2 }), [1, 2]);
    assert.equal(s.waits.length + s.loads, 0);
  }
});

await ok("a part's CPU is saved after the answer, cold start included, then batched", async () => {
  const s = rig(), quote = s.metered("quote", async () => { s.cpu += 120; return "a"; }), data = s.metered((req) => req.part, async () => { s.cpu += 90; return "b"; });
  s.cpu = 200; // the start itself
  assert.equal(await quote({}, {}), "a"); await s.settle();
  assert.deepEqual(s.saved().map(([k, b]) => [k, b.parts, b.env]), [[`${CPU_METER_PREFIX}2026-12-24/box-1.json`, { quote: [1, 320] }, "production"]]);
  for (let i = 0; i < 5; i++) await data({ part: "site data" }, {});
  await s.settle();
  assert.equal(s.waits.length, 1, "450 ms more waits for the next save");
  await data({ part: "site data" }, {}); await s.settle();
  assert.deepEqual(s.saved()[0][1].parts, { quote: [1, 320], "site data": [6, 540] }, "one object, its totals grow");
  s.at += 6 * 60000; await data({ part: "site data" }, {}); await s.settle();
  assert.deepEqual(s.saved()[0][1].parts["site data"], [7, 630], "after five minutes a small rest is saved too");
  s.at = Date.parse("2026-12-25T00:10:00Z"); s.cpu += 500; await data({ part: "site data" }, {}); await s.settle();
  assert.deepEqual(s.saved().map(([k, b]) => [k.split("/")[3], b.parts["site data"]]), [["2026-12-24", [7, 630]], ["2026-12-25", [1, 590]]], "a new UTC day starts a new object");
});

await ok("it never changes an answer or an error, and loses nothing to a failed save", async () => {
  const s = rig(); let broken = true; const put = s.store.rawPut;
  s.store.rawPut = async function (...a) { if (broken) throw new Error("R2 down"); return put.apply(this, a); };
  const boom = s.metered("quote", async () => { s.cpu += 700; throw new Error("handler"); });
  await assert.rejects(boom({}, {}), /handler/); await s.settle();
  assert.equal(s.saved().length, 0); broken = false;
  await assert.rejects(boom({}, {}), /handler/); await s.settle();
  assert.equal(s.saved().length, 0, "a store that just failed is left alone for a minute");
  s.at += 61000; await assert.rejects(boom({}, {}), /handler/); await s.settle();
  assert.deepEqual(s.saved()[0][1].parts, { quote: [3, 2100] });
  const odd = rig({ cpu: () => { throw new Error("no cpu"); } });
  assert.equal(await odd.metered("quote", async () => 7)({}, {}), 7);
  assert.equal(await rig({ waitUntil: () => { throw new Error("no context"); } }).metered("quote", async () => 8)({}, {}), 8);
  assert.equal(await s.metered("quote", async () => 9)(Object.freeze({}), {}), 9);
  const blob = rig(); blob.store.backend = "blob"; blob.cpu = 900;
  await blob.metered("quote", async () => 1)({}, {}); await blob.settle();
  assert.equal(blob.store.files.size, 0, "never written to the Blob fallback, whose free writes are few");
});

await ok("nested handlers count once; odd names become 'other'", async () => {
  const s = rig(), inner = s.metered("top-picks", async () => { s.cpu += 100; return 1; }), outer = s.metered("me", (req, res) => inner(req, res));
  await outer({}, {}); await s.settle();
  assert.deepEqual(s.saved()[0][1].parts, { me: [1, 100] });
  const t = rig(), any = t.metered((r) => r.p, async () => { t.cpu += 600; });
  for (const p of [undefined, "UPPER", "x".repeat(60), "<script>", ["a", "b"]]) { await any({ p }, {}); await t.settle(); }
  assert.deepEqual(Object.keys(t.saved()[0][1].parts), ["other"], JSON.stringify(t.saved()[0][1].parts));
  for (let i = 0; i < 80; i++) { await any({ p: "p" + i }, {}); await t.settle(); }
  assert.ok(Object.keys(t.saved()[0][1].parts).length <= 41, "a flood of names stays bounded");
});

await ok("every deployed function is metered, and the sign-in function names its parts", async () => {
  const root = new URL("../api/", import.meta.url);
  const files = [...readdirSync(root).filter((f) => f.endsWith(".js")), "auth/[action].js", "data/[...path].js"];
  assert.ok(files.length >= 15);
  for (const f of files) assert.match(readFileSync(new URL(f.replace(/\[/g, "%5B").replace(/\]/g, "%5D"), root), "utf8"), /^export default metered\(/m, f);
  const { meterPart, default: handler } = await import("../api/auth/[action].js");
  assert.equal(typeof handler, "function");
  const { meterPart: sportsPart } = await import("../sports/api/auth/[action].js");
  for (const [query, want] of [[{ action: "me" }, "sign-in check"], [{ action: "me", data: "AAPL.json" }, "site data"], [{ action: "me", sports: "props" }, "sports props"], [{ action: "me", checker: "status" }, "update checker"], [{ action: "webull-mirror" }, "webull-mirror"], [{ action: "mcp" }, "mcp"], [{ action: "hello-there" }, "other"], [{ action: "constructor" }, "other"], [{ action: "me", sports: "my-words" }, "sports other"], [{ action: "me", sports: ["props", "x"] }, "sports other"]]) assert.equal((query.sports ? sportsPart : meterPart)({ url: "/api/auth/" + query.action, query }), want);
});

await ok("a visitor's own words never become a part's name", async () => {
  const src = readFileSync(new URL("../api/auth/%5Baction%5D.js", import.meta.url), "utf8"), sports = readFileSync(new URL("../lib/sports/http.mjs", import.meta.url), "utf8");
  const names = (text) => [...text.matchAll(/["']([a-z-]+)["']/g)].map((m) => m[1]).sort(), setOf = (text, name) => names(text.match(new RegExp(`const ${name} = new Set\\(\\[(.*?)\\]\\)`, "s"))[1]);
  const body = src.slice(src.indexOf("async function handler(req, res) {")), cases = [...body.slice(0, body.indexOf("\n}\n")).matchAll(/case "([a-z-]+)"/g)].map((m) => m[1]).filter((a) => a !== "me").sort();
  assert.ok(cases.length > 25); assert.deepEqual(setOf(src, "METER_ACTIONS"), cases, "a new action needs its name in METER_ACTIONS");
  assert.deepEqual(setOf(readFileSync(new URL("../sports/api/auth/%5Baction%5D.js", import.meta.url), "utf8"), "METER_SPORTS"), [...setOf(sports, "GET_OPS"), ...setOf(sports, "POST_OPS")].sort(), "a new Sports route needs its name in METER_SPORTS");
  const s = rig(), any = s.metered((r) => r.p, async () => { s.cpu += 600; });
  for (const p of ["constructor", "valueof", "quote"]) { await any({ p }, {}); await s.settle(); }
  assert.deepEqual(s.saved()[0][1].parts, { constructor: [1, 600], valueof: [1, 600], quote: [1, 600] }, "a built-in object name loses nothing");
  assert.equal(sumMeterDay([s.saved()[0][1]]).ms, 1800);
});

const day = (min) => ({ ms: min / SERVER_TIME.margin * 60000, starts: 1, requests: 1, previewMs: 0, parts: { quote: [1, min / SERVER_TIME.margin * 60000] } });
const daysFrom = (from, mins) => Object.fromEntries(mins.map((m, i) => [new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10), day(m)]));
await ok("the 30-day estimate starts from Vercel's own number and lets old days drop out", () => {
  const start = serverTimeEstimate({}, "2026-12-23T23:00:00Z");
  assert.ok(Math.abs(start.usedMin - 218) < 0.2, "the number on Vercel's page that evening: " + start.usedMin);
  const light = daysFrom("2026-12-24", Array(26).fill(3));
  const later = serverTimeEstimate(light, "2027-01-18T12:00:00Z");
  assert.ok(Math.abs(later.usedMin - (26 * 3 + 1)) < 0.2, "by mid January only measured days are left: " + later.usedMin);
  assert.equal(later.why, null);
  const now = serverTimeEstimate(daysFrom("2026-12-24", [4, 4, 4, 4]), "2026-12-27T12:00:00Z");
  assert.equal(now.why, null, "4 minutes a day is safe: more drops out than comes in");
  assert.equal(serverTimeEstimate({}, "2026-12-28T00:00:00Z").paceMin, SERVER_TIME.unmeteredMin, "a day with no record is not read as free");
});
await ok("it warns when the pace, what is left or one day says so", () => {
  const hot = serverTimeEstimate(daysFrom("2026-12-24", [14, 14, 14, 9]), "2026-12-27T12:00:00Z");
  assert.equal(hot.why, "reach"); assert.ok(hot.reach >= "2026-12-27" && hot.reach <= "2027-01-03", hot.reach);
  assert.match(serverTimeLine({ estimate: hot }), /runs out around 20\d\d-\d\d-\d\d, and Vercel would pause the site/);
  const heavy = serverTimeEstimate(daysFrom("2027-01-20", [2, 2, 2, 2, 12]), "2027-01-24T22:00:00Z");
  assert.equal(heavy.why, "heavy"); assert.equal(heavy.heavy.day, "2027-01-24");
  const near = serverTimeEstimate(daysFrom("2027-02-01", [...Array(27).fill(8.4), 1, 1, 1]), "2027-03-02T12:00:00Z");
  assert.equal(near.why, "left", JSON.stringify(near));
});
await ok("the job sums objects, freezes old days, tidies its own files and alerts once a day", async () => {
  const store = memStore(), put = (d, id, parts, env = "production") => store.rawPut(`${CPU_METER_PREFIX}${d}/${id}.json`, JSON.stringify({ v: 1, env, parts }));
  await put("2026-12-24", "a1b2-x", { quote: [2, 30000], "site data": [9, 60000] }); await put("2026-12-24", "a1b2-y", { "site data": [1, 30000] }, "preview");
  await store.rawPut(`${CPU_METER_PREFIX}2026-12-24/bad-1.json`, "{nope"); await store.rawPut(`${CPU_METER_PREFIX}notes.txt`, "x");
  let r = await collectServerTime({ store, now: "2026-12-24T20:00:00Z" });
  assert.deepEqual([r.days["2026-12-24"].ms, r.days["2026-12-24"].starts, r.days["2026-12-24"].requests, r.days["2026-12-24"].previewMs], [120000, 2, 12, 30000]);
  assert.equal(r.fail, false);
  assert.equal(measuredToday(r), "Measured today (UTC): 12 calls on 2 server starts, 2 min.");
  assert.match(measuredToday({ ...r, days: {} }), /no record for today/); assert.match(measuredToday(null), /no record/);
  const page = serverTimeForPage(r);
  assert.deepEqual(page.parts[0], { part: "site data", requests: 10, min: 1.5, share: 75 }); assert.match(page.line, /of the free 4 h in the last 30 days/);
  await put("2026-12-27", "c-1", { mcp: [5, 900000] });
  r = await collectServerTime({ store, previous: r, now: "2026-12-27T20:00:00Z" });
  assert.equal(r.fail, true, "15 minutes in one day is a warning"); assert.equal(r.lastAlertAt, r.checkedAt);
  r = await collectServerTime({ store, previous: r, now: "2026-12-27T21:00:00Z" });
  assert.equal(r.fail, false, "one red run a day");
  store.reads = 0; r = await collectServerTime({ store, previous: r, now: "2026-12-29T12:00:00Z" });
  assert.equal(store.reads, 0, "a day before yesterday is not read again"); assert.equal(r.days["2026-12-24"].ms, 120000);
  r = await collectServerTime({ store, previous: r, now: "2027-01-02T12:00:00Z" });
  assert.deepEqual([...store.files.keys()].sort(), [`${CPU_METER_PREFIX}2026-12-27/c-1.json`, `${CPU_METER_PREFIX}notes.txt`].sort(), "only its own files of a summed day over a week old go");
  assert.equal(r.days["2026-12-24"].ms, 120000, "the day's sum stays");
  r = await collectServerTime({ store, previous: r, now: "2027-01-28T12:00:00Z" });
  assert.equal(r.days["2026-12-24"], undefined, "until it leaves the 30 days");
  assert.equal(serverTimeForPage(null), null); assert.deepEqual(sumMeterDay([null, { v: 2 }, { v: 1, parts: { a: ["x", 1] } }]).ms, 0);
});
console.log(`cpu meter smoke: ${passed} passed`);
