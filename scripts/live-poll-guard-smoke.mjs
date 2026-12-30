// Background polls guard (2026-12-18): the live pollers that run on a timer
// skip a hidden browser tab and slow to every 5 minutes outside the regular
// session, and the Owner session check runs on focus and every 15 minutes
// instead of every minute (each poll runs a Vercel function).
// Run: node scripts/live-poll-guard-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderAppJs } from "./render/app-js.mjs";

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

const src = readFileSync(new URL("./render/app-js.mjs", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

// The source of one top-level function in the page code, brace-matched.
function fnSource(text, name) {
  const start = text.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} found`);
  let depth = 0, i = text.indexOf("{", start);
  for (; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) break;
  }
  return text.slice(start, i + 1);
}

// --- livePollDue with a stubbed page clock -----------------------------------------
const body = fnSource(src, "livePollDue");
const make = ({ hidden = false, state = "open", hour = 12, now = 1_000_000_000, skip = false }) =>
  new Function("document", "getMarketStatus", "etNowParts", "Date", "LIVE_OFF_HOURS_MS", "paneSkipsTurn", `${body}; return livePollDue;`)(
    { hidden }, () => ({ state }), () => ({ hour }), { now: () => now }, 300000, () => skip);
const NOW = 1_000_000_000;
eq(make({ hidden: true })(0), false, "hidden tab: no poll, even in the session");
eq(make({ hidden: true, state: "closed" })(0), false, "hidden tab: no poll when closed");
eq(make({ state: "open" })(NOW - 1000), true, "regular session: every tick");
eq(make({ state: "open", skip: true })(0), false, "a small Mission Control window sits out every second tick");
for (const state of ["after", "closed"]) {
  eq(make({ state })(0), true, `${state}: the first tick polls`);
  eq(make({ state })(NOW - 60000), false, `${state}: a minute later it waits`);
  eq(make({ state })(NOW - 299000), false, `${state}: just under 5 minutes it waits`);
  eq(make({ state })(NOW - 300000), true, `${state}: 5 minutes later it polls`);
}
eq(make({ state: "pre", hour: 7 })(NOW - 60000), false, "early pre-market: 5-minute pace");
eq(make({ state: "pre", hour: 9 + 20 / 60 })(NOW - 30000), true, "from 9:20 ET: every tick, so the opening bell shows");
eq(make({ state: "pre", hour: 9.45 })(NOW - 30000), true, "9:27 ET: every tick");

// --- every timer-driven poller goes through the guard ---------------------------------
for (const [text, label] of [[src, "app-js.mjs"], [app, "app.js"]]) {
  ok(text.includes("timer = setInterval(function(){ if (livePollDue(lastAt)) poll(); }, 30000);"), `${label}: shared quotes poller (Tickers, Top Picks, OI)`);
  ok(!text.includes("timer = setInterval(poll, 30000);"), `${label}: no ungated quotes timer`);
  ok(text.includes("setInterval(function(){ if (livePollDue(tickersVixLast)) pollTickerVix(); }, 30000)"), `${label}: Tickers VIX poll`);
  ok(text.includes("setInterval(function(){ if (livePollDue(picksMarketLast)) pollPicksMarket(); },60000)"), `${label}: Top Picks market approval poll`);
  ok(text.includes("if (!livePollDue(st.pollAt)) return;"), `${label}: Home watch alerts poll`);
  // Owner session check: focus / visible (at most once a minute) and every 15 minutes in view.
  ok(text.includes("var OWNER_CHECK_EVERY_MS = 900000, OWNER_CHECK_MIN_GAP_MS = 60000"), `${label}: 15-minute session check`);
  ok(text.includes("setInterval(function(){ if (!document.hidden) revalidateOwnerAccess(); }, OWNER_CHECK_EVERY_MS);"), `${label}: session check skips a hidden tab`);
  ok(!text.includes("setInterval(revalidateOwnerAccess, 60000)"), `${label}: no every-minute session check`);
  ok(fnSource(text, "revalidateOwnerAccess").includes("Date.now() - ownerCheckAt < OWNER_CHECK_MIN_GAP_MS"), `${label}: focus checks at most once a minute`);
}
// The page that ships carries the same guard as its template. A pull request
// never commits app.js (the next build rewrites it), so between a merge that
// changes the renderer and that build the committed file trails: say so and
// check what the renderer writes.
const rendered = renderAppJs();
if (rendered !== app) console.log("NOTE shipped app.js trails its renderer; the next build regenerates it");
eq(fnSource(rendered, "livePollDue"), body, "app.js guard matches the template");
eq(fnSource(rendered, "revalidateOwnerAccess"), fnSource(src, "revalidateOwnerAccess"), "app.js session check matches the template");
// The windows of Mission Control leave the session check to the main window.
ok(/if \(!HAS_OWNER_ACCESS \|\| IN_MISSION\) return;/.test(fnSource(rendered, "revalidateOwnerAccess")), "one session check covers every Mission Control window");

console.log(`live-poll-guard smoke: ${checks} checks passed`);
