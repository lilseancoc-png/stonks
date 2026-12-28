// "Since you last looked" on Owner Home (lib/since-look.mjs): what goes in the
// list, what counts as a new look, and that the card adds no request and no
// public text. Pure; no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deskRecent, sinceLookEnabled, sinceLookFactory } from "../lib/since-look.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const now = Date.parse("2026-12-22T20:00:00Z");
const H = 3600000;
const at = (h) => new Date(now - h * H).toISOString();

const picks = {
  open: [{ symbol: "NVDA", side: "call", entryDate: at(5) }, { symbol: "OLD", side: "put", entryDate: at(24 * 30) }],
  closed: [{ symbol: "AMD", side: "put", entryDate: at(24 * 20), exitDate: at(2), optionPnlPct: -31.26 }, { symbol: "BAD", entryDate: "not a date", exitDate: null }],
};
const engines = {
  open: [{ symbol: "MU", side: "call", engine: "reversion", contract: { structure: "shares" }, entryDate: at(4) }],
  closed: [{ symbol: "KO", side: "call", engine: "macro", entryDate: at(50), exitDate: at(1), optionPnlPct: null }],
};
const grades = { changes: [
  { symbol: "NVDA", date: at(3), prevTotal: 6, total: 6.5, deltaScore: 0.5 },
  { symbol: "NVDA", date: at(9), prevTotal: 4.5, total: 6, deltaScore: 1.5 },
  { symbol: "ZZZ", date: at(3), prevTotal: 1, total: 2, deltaScore: 1 },
  { symbol: "TSLA", date: at(3), prevTotal: 1, total: -2.04, deltaScore: -3.04 },
  { symbol: "NEW", date: at(3), prevTotal: null, total: 3, deltaScore: null },
] };
const news = { rows: [{ symbol: "NVDA", src: "top-picks", level: "tighten", flaggedAt: at(6) }, { symbol: "MU", src: "engines", engine: "reversion", level: "flag", flaggedAt: at(24 * 15) }] };

const rec = deskRecent({ picks, engines, grades, news }, { nowMs: now });
const has = (k, s) => rec.rows.filter((r) => r.k === k && r.s === s);
eq(rec.from, at(24 * 14), "covers 14 days");
ok(rec.rows.every((r, i) => !i || rec.rows[i - 1].t >= r.t), "newest first");
eq(has("opened", "NVDA")[0], { t: at(5), k: "opened", s: "NVDA", by: "Top Picks", side: "call" }, "an open pick");
eq(has("opened", "MU")[0].side, "shares", "a share trade reads shares, not call");
eq(has("closed", "AMD")[0].pct, -31.3, "a closed trade carries its result");
eq(has("closed", "KO")[0].pct, null, "a close with no result has none");
ok(!has("opened", "OLD").length && !has("opened", "AMD").length, "older than two weeks is left out");
ok(!has("opened", "BAD").length, "a bad date is left out");
eq([has("grade", "NVDA").length, has("grade", "ZZZ").length, has("grade", "TSLA").length, has("grade", "NEW").length], [2, 0, 1, 0], "grade moves: any on a held name, 2 points or more elsewhere");
eq([has("news", "NVDA")[0].by, has("news", "NVDA")[0].step, has("news", "MU").length], ["Top Picks", "tighten", 0], "news flags");
eq(deskRecent({}, { nowMs: now }).rows, [], "no files, no rows");
const many = { closed: Array.from({ length: 400 }, (_, i) => ({ symbol: "S" + i, side: "call", entryDate: at(1 + i / 10), exitDate: at(0.5) })) };
ok(deskRecent({ engines: many }, { nowMs: now }).rows.length === 150, "at most 150 rows");
ok(JSON.stringify(deskRecent({ engines: many }, { nowMs: now })).length < 20000, "and under 20 KB");

// The browser half, run from its own text the way app.js gets it.
const L = new Function("return (" + sinceLookFactory.toString() + ")()")();
const first = L.visit(null, now);
eq(first, { base: now - 24 * H, last: now, first: true }, "first look: the last 24 hours");
first.cur = L.ids(rec);
const reload = L.visit(first, now + 5 * 60000);
eq([reload.base, reload.first], [first.base, true], "a reload within 30 minutes is the same look");
const next = L.visit(reload, now + 20 * H);
eq([next.base, next.first], [reload.last, false], "a later visit starts from the end of the last one");
eq(L.visit({ base: now + 9e9, last: now + 9e9 }, now).first, true, "a clock that ran ahead starts over");
eq(L.visit({ base: "x", last: null }, now).first, true, "a broken saved value starts over");
eq([reload.seen, next.seen], [null, null], "what a reload keeps comes from its own look");
const again = L.visit({ ...reload, cur: L.ids(rec).slice(2) }, now + 20 * H);
eq(again.seen.length, rec.rows.length - 2, "a later visit remembers the rows the last one ended on");
eq(L.visit({ ...again, cur: L.ids(rec) }, now + 20 * H + 60000).seen.length, again.seen.length, "and a reload of it still shows them as new");
const late = L.pick(rec, [], again.base, again.seen);
eq(late.closed.length + late.opened.length + late.grade.length + late.news.length, 2, "a trade that reached the list after the last look is new, though it happened before it");
eq(L.pick(rec, [], now - 10 * H, L.ids(rec)).total, 0, "a row already on the list last time is not new");
ok(L.pick({ rows: [{ t: at(24 * 9), k: "closed", s: "AAA", by: "macro" }] }, [], now - H, []).total === 0, "an old row that slips back onto the list is not news");
const log = [{ at: at(1), text: "Avoid TSLA" }, { at: at(1), text: "undone one", undone: true }, { at: at(40), text: "old" }];
const got = L.pick(rec, log, now - 10 * H);
eq([got.closed.length, got.opened.length, got.news.length, got.control.length, got.total], [2, 2, 1, 1, 8], "only what is newer than the last look");
eq([got.grade[0].s, got.grade[0].from, got.grade[0].to], ["NVDA", 4.5, 6.5], "held first, and two gradings read as one move");
eq(L.pick(rec, log, now).total, 0, "nothing new");
eq(L.pick(null, null, now).total, 0, "no list");
ok(rec.rows.find((r) => r.k === "grade" && r.s === "NVDA").from === 6, "pick does not change the list it was given");

// Switch and wiring.
ok(sinceLookEnabled({}) && !sinceLookEnabled({ HOME_SINCE_LOOK: "0" }) && !sinceLookEnabled({ HOME_SINCE_LOOK: "off" }), "HOME_SINCE_LOOK=0 turns it off");
eq([ownerSettingDef("HOME_SINCE_LOOK").scope, ownerSettingDef("HOME_SINCE_LOOK").default], ["build", true], "Owner Settings has the switch");
const client = readFileSync(new URL("./render/since-look-client.mjs", import.meta.url), "utf8");
ok(!/fetch\(|dataUrl\(|bootJson\(/.test(client), "the card makes no request of its own");
const html = readFileSync(new URL("./render/html.mjs", import.meta.url), "utf8");
ok(/id="landing-desk"[^>]*data-owner-only hidden>[\s\S]{0,900}id="landing-desk-since" hidden/.test(html), "the box sits inside the Owner-only section and starts hidden");
console.log(`since-look-smoke: ${n} checks passed`);
