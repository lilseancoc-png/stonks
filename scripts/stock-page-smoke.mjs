// Smoke test for the public stock page and the shared chart kit.
// Pure: renders the page shell, app.js and the site map, no browser or network.
// Run: node scripts/stock-page-smoke.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { SITE_SECTIONS } from "./render/site-map.mjs";
import { OWNER_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { renderAppJs } from "./render/app-js.mjs";
import { CHART_LIB } from "./render/chart-kit-js.mjs";

// The stock page is public and sits in the Stocks section.
const stocks = SITE_SECTIONS.find((s) => s.id === "stocks");
assert.ok(stocks.items.some((i) => i.id === "stock"), "Stocks section lists the stock page");
assert.ok(!OWNER_PAGE_IDS.includes("stock"), "the stock page is public");

// The chart library is vendored under js/ (the CSP allows only self and
// jsdelivr for scripts), with its licence beside it.
assert.ok(CHART_LIB.startsWith("js/vendor/"), "chart library is served from this site");
assert.ok(existsSync(new URL("../" + CHART_LIB, import.meta.url)), "vendored chart library exists");
assert.ok(existsSync(new URL("../js/vendor/lightweight-charts-4.2.3.LICENSE.txt", import.meta.url)), "chart library licence is shipped");
const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
assert.match(vercel, /script-src 'self'/, "CSP still allows same-origin scripts");

// app.js wires the page, the kit, the tab and public stock links.
const app = renderAppJs({ riskFreeRate: 0.04 });
assert.match(app, /var CHART_KIT = \(function\(\)\{/);
assert.match(app, /var STOCK_PAGE = \(function\(\)\{/);
assert.match(app, /var PAGE_TAB_IDS = \[[^\]]*'stock'/, "stock is a page tab");
assert.match(app, /if \(name === 'stock'\) STOCK_PAGE\.load\(\);/, "opening the tab loads the page");
assert.match(app, /if \(!HAS_OWNER_ACCESS\) return STOCK_PAGE\.href\(sym\);/, "public stock links point at the stock page");
assert.match(app, /else if \(params\.get\('s'\)\) tab = \(HAS_OWNER_ACCESS && validList\.indexOf\('grade'\) >= 0\) \? 'grade' : 'stock';/, "?s= opens the stock page for the public");
// The Owner tab reads Owner-only files only behind the Owner check.
const ownerTab = app.slice(app.indexOf("function tabOwner()"), app.indexOf("// --- events", app.indexOf("function tabOwner()")));
assert.match(ownerTab, /if \(!HAS_OWNER_ACCESS\) return '';/);
assert.ok(ownerTab.indexOf("picks-accuracy.json") > ownerTab.indexOf("HAS_OWNER_ACCESS"), "picks-accuracy.json is fetched after the Owner check");
// The grade tool is the stock page's Grade tab for Owners only; old Grade links redirect.
assert.match(app, /if \(HAS_OWNER_ACCESS\)\{ list\.splice\(1, 0, \['grade', 'Grade'\]\); list\.push\(\['owner', 'Top Picks trades'\]\); \}/);
assert.match(app, /function mountGrade\(body\)\{[\s\S]*?if \(!sec \|\| !HAS_OWNER_ACCESS\)/, "the grade only mounts for Owners");
assert.match(app, /if \(name === 'grade'\)\{\s*if \(HAS_OWNER_ACCESS && typeof STOCK_PAGE !== 'undefined'\) STOCK_PAGE\.showTab\('grade', true\);\s*name = 'stock';/, "old Grade links open the stock page");
assert.match(app, /function render\(root\)\{[\s\S]*?parkGrade\(\);\s*root\.innerHTML/, "the grade tool is parked before the page re-renders");
// The price line names the session the quote comes from: overnight Yahoo reads
// PREPRE / POSTPOST with no extended price, so the regular close says
// "Last close", not "Pre-market" (2026-12-11 data check).
const grab = (name) => {
  const start = app.indexOf("    function " + name + "(");
  assert.ok(start >= 0, "app.js has " + name);
  return app.slice(start, app.indexOf("\n    }\n", start) + 6);
};
const sessionOf = (quote, saved = {}) => {
  const run = new Function("state", "money", "num", "chg", "ago", "dateLabel", "escapeHtml",
    grab("lastClose") + app.match(/    function etDay\(iso\)\{.*\n/)[0] + grab("savedMidSession") + grab("priceBlock") + "return priceBlock();");
  const html = run({ data: { spot: 441.6, ...saved }, quote }, String, String, String, () => "11h ago", String, String);
  return (html.match(/class="stp-session[^"]*">([^<·]+)/) || [])[1].trim();
};
const quote = (marketState, field) => ({ spot: 441.6, change: -16.29, changePct: -3.56, marketState, quoteAsOf: "2026-12-10T21:00:00Z", quoteProvenance: { field } });
assert.equal(sessionOf(quote("PREPRE", "regularMarketPrice")), "Last close", "overnight regular close is the last close");
assert.equal(sessionOf(quote("POSTPOST", "regularMarketPrice")), "Last close");
assert.equal(sessionOf(quote("PRE", "preMarketPrice")), "Pre-market", "a pre-market price says pre-market");
assert.equal(sessionOf(quote("POST", "postMarketPrice")), "After hours");
assert.equal(sessionOf(quote("REGULAR", "regularMarketPrice")), "Live");
assert.equal(sessionOf(quote("CLOSED", "regularMarketPrice")), "Market closed");
// Before the live quote arrives the page shows the saved file. Saved while the
// market was open, its last daily point is not a close (2026-12-29 notes check).
const savedAt = (marketState, quoteAsOf, last) => ({ marketState, quoteAsOf, priceSeries: { t: ["2026-12-28", last], c: [440, 441.6] } });
assert.equal(sessionOf(null, savedAt("REGULAR", "2026-12-29T16:05:00Z", "2026-12-29")), "Price at the last update", "a price saved mid-session is not called a close");
assert.equal(sessionOf(null, savedAt("POST", "2026-12-29T21:00:00Z", "2026-12-29")), "Last close", "a finished day is a close");
assert.equal(sessionOf(null, savedAt("REGULAR", "2026-12-29T14:31:00Z", "2026-12-28")), "Last close", "no point for today yet: the last one is a close");
assert.equal(sessionOf(null), "Last close", "a file with no market state reads as before");
assert.match(app, /Held at quarter end/); assert.doesNotMatch(app, />Held now</, "a 13F says what was held at quarter end");

// Compare names the same unfinished day (2026-12-29 notes check).
const unfinished = new Function(app.match(/  function etDateKeyOfIso\(iso\)\{[\s\S]*?\n  \}\n/)[0] + app.match(/  function cmpDateKey\(raw\)\{[\s\S]*?\n  \}\n/)[0] + app.match(/  function cmpUnfinishedDay\(j\)\{[\s\S]*?\n  \}\n/)[0] + "return cmpUnfinishedDay;")();
assert.equal(unfinished(savedAt("REGULAR", "2026-12-29T16:05:00Z", "2026-12-29")), "2026-12-29");
assert.equal(unfinished(savedAt("POST", "2026-12-29T21:00:00Z", "2026-12-29")), null);
assert.equal(unfinished(savedAt("REGULAR", "2026-12-29T14:31:00Z", "2026-12-28")), null);
assert.equal(unfinished(null), null);
// Trading volume: another stock drops the old numbers before its file loads.
assert.match(app, /if \(volCalState\.symbol !== sym\) volCalState\.data = null;\s*volCalState\.symbol = sym;/);

// Generated script parses.
new Function(app);
console.log("stock-page-smoke: ok");
