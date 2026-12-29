// Search by word (lib/site-search.mjs): everyday searches reach the
// right page, tickers still lead, and no Owner page reaches a visitor.
//   node scripts/site-search-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { SITE_SECTIONS, SITE_HUBS } from "./render/site-map.mjs";
import { OWNER_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { searchByWord, siteSearchFactory } from "../lib/site-search.mjs";
import { renderAppJs } from "./render/app-js.mjs";

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const S = siteSearchFactory();
const all = SITE_SECTIONS.flatMap((s) => s.items.map((i) => ({ id: i.id, owner: !!i.owner, label: i.label, alias: i.alias, blurb: i.blurb, group: s.label + (i.hub ? " · " + SITE_HUBS[i.hub].label : "") })));
const open = all.filter((p) => !p.owner);
const top = (q, pages = all, k = 3) => S.findPages(S.pageIndex(pages), q).slice(0, k).map((x) => x.page.id);

// Everyday searches, one per idea: separate words, everyday names, plurals,
// a word still being typed, and old page names.
for (const [q, id] of [
  ["insider buying", "f13"], ["interest rates", "bonds-usd"], ["open interest", "oi"], ["max pain", "grade"], ["win rate", "track"],
  ["fed meeting", "calendar"], ["200 day moving average", "ma-tracker"], ["gold", "central-bank-gold"], ["oil price", "commodities"],
  ["earnings calendar", "earnings-week"], ["merger", "pending-buyouts"], ["volat", "iv-trend"], ["Fear & Greed", "fear-greed"],
  ["MA tracker", "ma-tracker"], ["Unusual flow", "flow"], ["my positions", "open-picks"], ["s&p", "index-cal"],
  ["what is delta", "glossary"], ["kill switch", "owner-settings"], ["News", "news"], ["watchlist", "home"],
]) ok(top(q).includes(id), `"${q}" must reach ${id}, got ${top(q).join(", ") || "nothing"}`);
eq(top("Fear & Greed")[0], "fear-greed", "an old page name still leads");
for (const p of all) eq(top(p.label, all, 1), [all.find((x) => x.label === p.label).id], `a page's own name leads: ${p.label}`);
for (const p of all.filter((x) => x.alias)) ok(top(p.alias.split(" ").slice(0, 2).join(" "), all, 12).includes(p.id), `${p.id} is found by its older name`);

// Same words, same answer: case, accents, punctuation, filler and plurals.
eq(top("the Treasury Yields!"), top("treasury yield"));
eq(S.words("what is the S&P 500"), ["s&p", "500"]);
eq(S.words("s&p500"), ["s&p", "500"]);
eq(S.words("p/e"), ["p&e"]);
eq([S.words("news"), S.words("the"), S.words("  &  ")], [["news"], ["the"], []]);
eq(top("news")[0], "news", "news is not the plural of new");
eq([top(""), top("zzzz"), top("&")], [[], [], []]);
eq(["nba", "nfl props", "soccer"].map((q) => top(q)), [[], [], []], "Sports is its own site: no page here answers for it");

// Stocks: a ticker typed in full leads every page; a company name leads too.
const page = (q) => S.findPages(S.pageIndex(all), q)[0]?.score || 0;
ok(S.stockScore("MA", "Mastercard Incorporated", "Credit Services", "ma") > page("ma"), "a full ticker leads");
ok(S.stockScore("NVDA", "NVIDIA Corporation", "Semiconductors", "nvidia") > page("nvidia"), "a company name leads");
ok(S.stockScore("NVDA", "NVIDIA Corporation", "Semiconductors", "nv") > page("nv"), "the start of a ticker leads");
ok(S.stockScore("GLD", "SPDR Gold Shares", "", "gold") < page("gold"), "a page with that name leads a fund that mentions it");
ok(S.stockScore("NVDA", "NVIDIA Corporation", "Semiconductors", "nvda earnings") > 0 && S.stockScore("NVDA", "NVIDIA Corporation", "Semiconductors", "earnings") === 0);
eq(S.stockScore("IT", "Gartner", "", "what is it") > 0, false, "a small word is not a ticker inside a sentence");
ok(S.stockScore("AMD", "Advanced Micro Devices", "Semiconductors", "semis") > 0 && S.stockScore("AMD", null, undefined, "micro") === 0);
ok(S.textScore("AI Infrastructure Buildout", "Technology", "ai buildout") > S.textScore("AI Infrastructure Buildout", "Technology", "ai technology"));

// The sidebar filter keeps a page when every word is there; slips are a last resort.
ok(S.has("Ownership & deals Who owns what Insider buying", "insider deals") && !S.has("Ownership & deals", "insider") && S.has("anything", ""));
// Typing a page's name letter by letter never hides it, in any language the site has.
for (const p of all) for (let k = 1; k <= p.label.length; k++) assert.ok(S.has(p.label, p.label.slice(0, k)), `the sidebar keeps "${p.label}" at "${p.label.slice(0, k)}"`);
for (const lang of ["zh-CN", "zh-TW", "ja", "ko"]) {
  const words = JSON.parse(readFileSync(new URL(`../i18n/${lang}.json`, import.meta.url), "utf8")).strings;
  const names = all.map((p) => words[p.label]).filter((v) => typeof v === "string" && /[^\x00-\x7f]/.test(v));
  ok(names.length > 40, `${lang}: page names to check`);
  for (const v of names) for (const part of v.split(/[\x00-\x7f]+/).filter(Boolean)) for (let i = 0; i < part.length; i++) assert.ok(S.has(v, part.slice(i, i + 2)), `${lang}: "${part.slice(i, i + 2)}" finds ${v}`);
  ok(!S.has(names[0], "\u9f98") && names.filter((v) => S.has(v, names[0])).length < 5, `${lang}: other names drop out`);
}
ok(S.close("Commodities", "comodities") && S.close("Rising volatility", "volitility") && !S.close("Calendar", "nba") && !S.close("Earnings results", "mission control"));

// Visitors: Owner pages are never searched for them. The page list comes from
// buildCorpus, which skips them, so run the shipped code for both.
eq(all.filter((p) => p.owner).map((p) => p.id).sort(), [...OWNER_PAGE_IDS].filter((id) => all.some((p) => p.id === id)).sort());
const app = renderAppJs({});
const cut = (from, to) => { const a = app.indexOf(from), b = app.indexOf(to, a); assert.ok(a > 0 && b > a, from); return app.slice(a, b); };
const body = cut("    var TABS = [];\n", "    function update(){\n");
const shipped = (owner, q, source = body, search = S) => vm.runInNewContext(`${source}; ${search ? "searchWords(q)" : "corpus.map(function(it){ return { it: it, s: scoreMatch(it, q) }; }).filter(function(x){ return x.s >= 0; }).map(function(x){ return x.it; })"}`, {
  q, SITE_SEARCH: search, HAS_OWNER_ACCESS: owner, SYMBOLS: ["NVDA", "GLD"], INDUSTRIES: { NVDA: "Semiconductors" }, NARRATIVES: [], SECTOR_OF_INDUSTRY: {}, SECTOR_ORDER: ["Technology"], SITE_HUBS: Object.fromEntries(Object.entries(SITE_HUBS).map(([id, h]) => [id, [h.label, h.blurb]])),
  SITE_MAP: JSON.parse(app.match(/var SITE_MAP = (.*);\n/)[1]), OWNER_TABS: JSON.parse(app.match(/var OWNER_TABS = (\{[^;]*\});/)[1]), STOCK_PAGE: { nameOf: (s) => ({ NVDA: "NVIDIA Corporation", GLD: "SPDR Gold Shares" })[s] },
});
const asks = [...new Set([...all.map((p) => p.label), ...all.flatMap((p) => (p.alias || "").split(" ")).filter((w) => w.length > 1), "a", "kill switch", "win rate", "nba picks"])];
let seen = 0;
for (const q of asks) for (const it of shipped(false, q)) { seen++; assert.ok(it.type !== "grade" && !OWNER_PAGE_IDS.includes(it.payload), `"${q}" shows a visitor ${it.payload}`); }
ok(seen > 500, "the visitor check looked at real results");
ok(shipped(true, "win rate").some((it) => it.payload === "track") && shipped(true, "nvda")[0].type === "ticker" && shipped(true, "nvda")[1].type === "grade", "the Owner finds Owner pages, stock first");
ok(shipped(false, "gold")[0].payload === "central-bank-gold" && shipped(false, "gold").some((it) => it.payload === "GLD"));
ok(shipped(false, "comodities").some((it) => it.payload === "commodities"), "a slip still finds the page");

// Switch: off puts the old match back, on a page built that way.
ok(searchByWord({}) && searchByWord({ SITE_SEARCH_WORDS: "1" }) && !searchByWord({ SITE_SEARCH_WORDS: "0" }) && !searchByWord({ SITE_SEARCH_WORDS: "off" }), "SITE_SEARCH_WORDS=0 turns it off");
eq([ownerSettingDef("SITE_SEARCH_WORDS").scope, ownerSettingDef("SITE_SEARCH_WORDS").default], ["build", true], "Owner Settings has the switch");
const was = process.env.SITE_SEARCH_WORDS;
process.env.SITE_SEARCH_WORDS = "0";
const off = renderAppJs({});
if (was === undefined) delete process.env.SITE_SEARCH_WORDS; else process.env.SITE_SEARCH_WORDS = was;
new vm.Script(off);
ok(/var SITE_SEARCH = null;/.test(off) && !/siteSearchFactory/.test(off) && /var SITE_SEARCH = \(function siteSearchFactory/.test(app));
eq(Array.from(shipped(false, "buying insider", body, null)), [], "off is the old whole-phrase match");
ok(!/fetch\(|localStorage|XMLHttpRequest/.test(siteSearchFactory.toString()), "the search makes no request and stores nothing");
console.log(`site-search-smoke: ${n} checks passed (${asks.length} visitor searches show no Owner page)`);
