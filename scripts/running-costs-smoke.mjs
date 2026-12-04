// Running costs smoke test (2026-11-30, docs/running-costs.md): the Owner
// Settings cost rows, the bake's copy of them, the US Eastern day ledger,
// and the optional Anthropic bill reader against a fake API (no network, no
// key). Run: node scripts/running-costs-smoke.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { COST_SERVICES, COST_PAYERS, COST_BUDGET_DEFAULT, runningCostsConfigFromEnv, providerOfModel } from "../lib/running-costs.mjs";
import { ANTHROPIC_BILL_DAYS, anthropicBillDue, fetchAnthropicBill, parseAnthropicCostRows } from "../lib/anthropic-cost.mjs";
import { addEtCost, etDayOf, parseAiCostHistory, pruneEtCost, upsertAiCostHistory } from "../lib/ai-cost-history.mjs";
import { OWNER_SETTINGS, OWNER_SETTINGS_TABS, readOwnerSettingsDoc } from "../lib/owner-settings.mjs";
import { OWNER_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";

let n = 0;
const ok = (label, cond) => { assert.ok(cond, label); n++; };

// --- Owner Settings rows ------------------------------------------------------
const costRows = OWNER_SETTINGS.filter((s) => s.tab === "Costs");
ok("settings: a Costs tab with 14 build rows", OWNER_SETTINGS_TABS.includes("Costs") && costRows.length === 14 && costRows.every((s) => s.scope === "build"));
ok("settings: none is marked high impact (display only)", costRows.every((s) => s.impact !== "high"));
const keys = new Set(costRows.map((s) => s.key));
ok("settings: every service's payer and price row exists", COST_SERVICES.every((s) => keys.has(s.payerKey) && (!s.usdKey || keys.has(s.usdKey))));
ok("settings: payer rows offer exactly the payer list, with the service defaults", COST_SERVICES.every((s) => {
  const row = costRows.find((r) => r.key === s.payerKey);
  return JSON.stringify(row.options) === JSON.stringify(COST_PAYERS) && row.default === s.payerDefault;
}));
ok("settings: budget default $4.50 a trading day", costRows.find((r) => r.key === "COST_BUDGET_DAY_USD").default === COST_BUDGET_DEFAULT && COST_BUDGET_DEFAULT === 4.5);
{
  const doc = readOwnerSettingsDoc(null);
  ok("settings: a blank document normalizes", doc && typeof doc === "object");
}

// --- the bake's copy ------------------------------------------------------------
const dflt = runningCostsConfigFromEnv({}, { at: "2026-11-30T15:00:00.000Z" });
ok("config: defaults", dflt.budgetPerTradingDay === 4.5 && dflt.monthlyCredit === 100 && dflt.services.claude.payer === "minime" && dflt.services.vercel.payer === "free" && dflt.services.domain.payer === "unset" && dflt.services.vercel.monthlyUsd === 0 && dflt.at === "2026-11-30T15:00:00.000Z");
const env = runningCostsConfigFromEnv({ COST_BUDGET_DAY_USD: "2.5", COST_CLAUDE_CREDIT_USD: "50", COST_PAYER_CLAUDE: "shared", COST_PAYER_DOMAIN: "lilsean", COST_DOMAIN_USD: "24", COST_VERCEL_USD: "20", COST_PAYER_VERCEL: "nobody" });
ok("config: env values, yearly price as a twelfth, unknown payer falls back", env.budgetPerTradingDay === 2.5 && env.monthlyCredit === 50 && env.services.claude.payer === "shared" && env.services.domain.payer === "lilsean" && env.services.domain.monthlyUsd === 2 && env.services.domain.per === "year" && env.services.vercel.monthlyUsd === 20 && env.services.vercel.payer === "free");
const bad = runningCostsConfigFromEnv({ COST_BUDGET_DAY_USD: "-1", COST_CLAUDE_CREDIT_USD: "x", COST_R2_USD: "99999" });
ok("config: out-of-range numbers keep the defaults", bad.budgetPerTradingDay === 4.5 && bad.monthlyCredit === 100 && bad.services.r2.price === 0);
ok("provider: by model id", providerOfModel("claude-sonnet-5-5") === "claude" && providerOfModel("gemini-3.6-flash") === "gemini" && providerOfModel("x") === "other");

// --- US Eastern day ledger ------------------------------------------------------
ok("et day: 19:00 ET on Monday is Monday, not Tuesday UTC", etDayOf("2026-12-01T00:30:00.000Z") === "2026-11-30" && etDayOf("2026-11-30T14:00:00.000Z") === "2026-11-30");
const state = { dates: {} };
addEtCost(state, { at: "2026-11-30T15:00:00.000Z", model: "claude-sonnet-5-5", callType: "pick-thesis", usd: 0.2 });
addEtCost(state, { at: "2026-12-01T00:10:00.000Z", model: "claude-haiku-5-5", callType: "earnings-call", usd: 0.05 });
addEtCost(state, { at: "2026-11-30T16:00:00.000Z", model: "gemini-3.6-flash", callType: "pick-thesis", usd: 0.1 });
addEtCost(state, { at: "2026-11-30T16:00:00.000Z", model: "mystery", callType: "x", usd: NaN });
addEtCost(state, { at: "2026-11-20T16:00:00.000Z", model: "claude-haiku-5-5", callType: "news", usd: 0.01 });
const mon = state.etCost["2026-11-30"];
ok("et ledger: calls, providers, models and jobs add up; the 7 PM call stays on Monday", mon.calls === 4 && Math.abs(mon.usd - 0.35) < 1e-9 && Math.abs(mon.providers.claude - 0.25) < 1e-9 && mon.providers.gemini === 0.1 && mon.types["pick-thesis"].calls === 2 && mon.unpriced === 1 && !state.etCost["2026-12-01"]);
pruneEtCost(state, "2026-11-25");
ok("et ledger: prune drops older days", !state.etCost["2026-11-20"] && state.etCost["2026-11-30"]);
const bill = { ok: true, fetchedAt: "2026-11-30T15:00:00.000Z", monthUsd: 1.2, days: [] };
const h1 = upsertAiCostHistory(null, state, () => 0, { now: "2026-11-30T15:00:00.000Z", config: env, bill });
ok("history: Eastern rows written, config and bill saved, target is the budget", h1.etDays.length === 1 && h1.etDays[0].usd === 0.35 && h1.config === env && h1.bill === bill && h1.target === 2.5 && h1.v === 2);
const h2 = upsertAiCostHistory(parseAiCostHistory(JSON.stringify(h1)), { dates: {} }, () => 0, { now: "2026-11-30T16:00:00.000Z" });
ok("history: a producer without settings keeps the prior config, bill and Eastern rows", h2.config.budgetPerTradingDay === 2.5 && h2.bill.monthUsd === 1.2 && h2.etDays.length === 1 && h2.target === 2.5);
const old = upsertAiCostHistory({ v: 1, target: 1, days: [{ d: "2026-11-01", usd: 1 }] }, { dates: {} }, () => 0);
ok("history: a version 1 file upgrades and takes the $4.50 default", old.v === 2 && old.target === 4.5 && old.etDays.length === 0 && old.days.length === 1);

// --- Anthropic bill reader --------------------------------------------------------
const rows = [
  { starting_at: "2026-11-29T00:00:00Z", group: { api_key_id: "k1", model: "claude-sonnet-5-5" }, cost: { amount: "12.5" } },
  { starting_at: "2026-11-29T00:00:00Z", group: { api_key_id: "k1", model: "claude-haiku-5-5" }, cost: { amount: "1.5" } },
  { starting_at: "2026-11-30T00:00:00Z", group: { api_key_id: null, model: "claude-sonnet-5-5" }, cost: { amount: "4" } },
  { starting_at: "bad", cost: { amount: "1" } }, { starting_at: "2026-11-30T00:00:00Z", cost: { amount: "x" } },
];
const parsed = parseAnthropicCostRows(rows);
ok("bill rows: cents to dollars by day, model and key; junk dropped", parsed.length === 2 && parsed[0].usd === 0.14 && parsed[0].models["claude-sonnet-5-5"] === 0.125 && parsed[1].keys.none === 0.04);
ok("bill due: once an hour", anthropicBillDue(null) && anthropicBillDue({ fetchedAt: "2026-11-30T13:00:00Z" }, Date.parse("2026-11-30T14:00:00Z")) && !anthropicBillDue({ fetchedAt: "2026-11-30T13:30:00Z" }, Date.parse("2026-11-30T14:00:00Z")));
const now = Date.parse("2026-11-30T15:00:00Z");
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
let calls = [];
const fake = (pages, { futureRefused = false } = {}) => async (url, init) => {
  calls.push({ url, init });
  const u = new URL(url);
  if (u.pathname.endsWith("/api_keys")) return res(200, { data: [{ id: "k1", name: "Mingstreet" }] });
  if (futureRefused && u.searchParams.get("ending_at") > "2026-11-30T00:00:00Z") return res(400, { error: { message: "ending_at in the future" } });
  const page = u.searchParams.get("page");
  return res(200, pages[page || "first"]);
};
calls = [];
const good = await fetchAnthropicBill({ adminKey: "sk-ant-admin01-secret", now, fetchImpl: fake({ first: { data: rows.slice(0, 2), has_more: true, next_page: "p2", data_refreshed_at: "2026-11-30T12:00:00Z" }, p2: { data: rows.slice(2, 3), has_more: false } }) });
ok("bill read: pages followed, month total, key names, refresh time", good.ok && good.days.length === 2 && good.monthUsd === 0.18 && good.keyNames.k1 === "Mingstreet" && good.refreshedAt === "2026-11-30T12:00:00Z" && good.from === "2026-10-31");
const first = new URL(calls[0].url);
ok("bill read: 31 days by day, grouped by key and model, admin headers", ANTHROPIC_BILL_DAYS === 31 && first.pathname === "/v1/organizations/analytics/cost" && first.searchParams.get("time_bucket_width") === "1d" && first.searchParams.getAll("group_by[]").join(",") === "api_key_id,model" && calls[0].init.headers["x-api-key"] === "sk-ant-admin01-secret" && /analytics-usage-cost/.test(calls[0].init.headers["anthropic-beta"]));
ok("bill read: the key is never in the result", !JSON.stringify(good).includes("sk-ant"));
calls = [];
const fallback = await fetchAnthropicBill({ adminKey: "k", now, fetchImpl: fake({ first: { data: rows.slice(0, 2), has_more: false } }, { futureRefused: true }) });
ok("bill read: an end in the future refused falls back to today 00:00 UTC", fallback.ok && fallback.days.length === 1 && calls.filter((c) => c.url.includes("/analytics/cost")).length === 2);
const denied = await fetchAnthropicBill({ adminKey: "sk-ant-admin01-secret", now, fetchImpl: async () => res(401, { error: { message: "invalid x-api-key sk-ant-admin01-secret" } }) });
ok("bill read: a refused key is an error with the key masked, never a throw", !denied.ok && /^HTTP 401/.test(denied.error) && !denied.error.includes("sk-ant") && denied.error.includes("[key]"));
const thrown = await fetchAnthropicBill({ adminKey: "k", now, fetchImpl: async () => { throw new Error("network down"); } });
ok("bill read: a network failure is an error", !thrown.ok && thrown.error === "network down");
const none = await fetchAnthropicBill({ adminKey: "", now, fetchImpl: async () => { throw new Error("should not call"); } });
ok("bill read: no key, no request", !none.ok && none.error === "no admin key");
const noNames = await fetchAnthropicBill({ adminKey: "k", now, fetchImpl: async (url) => (url.includes("/api_keys") ? res(403, {}) : res(200, { data: rows.slice(0, 1) })) });
ok("bill read: key names are optional", noNames.ok && Object.keys(noNames.keyNames).length === 0);

// --- page, access and wiring ----------------------------------------------------------
ok("page: Owner-only, ledger Owner-only", OWNER_PAGE_IDS.includes("running-costs") && isPremiumKey("ai-cost-history.json"));
const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
ok("build: the admin key is read only from the environment and never logged", /process\.env\.ANTHROPIC_ADMIN_KEY/.test(build) && !/console\.\w+\([^)]*adminKey/.test(build));
ok("build: the budget is only saved by a run with the Owner's settings applied", /OWNER_SETTINGS_REPORT != null \? runningCostsConfigFromEnv/.test(build));
const daily = await readFile(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
ok("workflow: the build step gets the optional secret", /ANTHROPIC_ADMIN_KEY: \$\{\{ secrets\.ANTHROPIC_ADMIN_KEY \}\}/.test(daily));
const client = await readFile(new URL("./render/running-costs-client.mjs", import.meta.url), "utf8");
ok("client: no AI call, writes only through Owner Settings", !/anthropic\.com|generativelanguage/.test(client) && (client.match(/method: 'POST'/g) || []).length === 1 && /\/api\/auth\/owner-settings/.test(client));

console.log(`Running costs: ${n} checks passed.`);
