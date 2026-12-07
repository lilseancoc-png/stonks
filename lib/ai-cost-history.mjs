// Daily AI cost ledger (2026-11-08).
//
// data/ai-usage.json keeps only 14 days of token buckets. This file keeps one
// compact row per day for about 400 days — calls, tokens, the estimated
// dollar cost at the paid token rates, and the cost split by call type and
// model — so the daily budget can be read over months instead of two
// weeks. It is upserted from the usage ledger every time that ledger is
// written (build.mjs writeAiUsageState), by the same producers, and is
// Owner-only. No AI call, no network.
//
// Version 2 (2026-11-30, Running costs page, docs/running-costs.md):
//   etDays  the same cost by US Eastern day and provider, added call by call
//           (addEtCost from recordAiUsage), so the 19:00 ET transcript job
//           counts on its trading day, not the next UTC day. `days` stays
//           by UTC day (Anthropic's and Google's billing day).
//   config  the Owner's budget, Claude credit, payers and plan prices as the
//           last bake applied them (lib/running-costs.mjs).
//   bill    Anthropic's own bill when an admin key is set (lib/anthropic-cost.mjs).
// Producers that do not pass config or bill keep the prior ones.

import { providerOfModel } from "./running-costs.mjs";

export const AI_COST_HISTORY_KEY = "ai-cost-history.json";
export const AI_COST_HISTORY_VERSION = 2;
export const AI_COST_HISTORY_DAYS = 400;
export const AI_COST_TARGET_USD = 6; // the default budget per trading day (owner, 2026-12-07; $4.50 from 2026-12-03, $4 from 2026-11-30, $3 from 2026-11-29)
export const AI_COST_ET_LEDGER_DAYS = 14;

const r4 = (v) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

export function etDayOf(at = Date.now()) {
  const ms = typeof at === "number" ? at : Date.parse(at);
  return ET_DAY.format(new Date(Number.isFinite(ms) ? ms : Date.now()));
}

export function emptyAiCostHistory() {
  return { v: AI_COST_HISTORY_VERSION, target: AI_COST_TARGET_USD, updatedAt: null, days: [], etDays: [], config: null, bill: null };
}

export function parseAiCostHistory(body) {
  if (body == null) return null;
  let parsed;
  try { parsed = typeof body === "string" ? JSON.parse(body) : body; } catch { return null; }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.days)) return null;
  const out = emptyAiCostHistory();
  out.days = parsed.days.filter((d) => d && DATE_RE.test(d.d || "")).map((d) => ({ ...d }));
  out.etDays = (Array.isArray(parsed.etDays) ? parsed.etDays : []).filter((d) => d && DATE_RE.test(d.d || "")).map((d) => ({ ...d }));
  out.config = parsed.config && typeof parsed.config === "object" ? parsed.config : null;
  out.bill = parsed.bill && typeof parsed.bill === "object" ? parsed.bill : null;
  if (Number.isFinite(parsed.target)) out.target = parsed.target;
  if (parsed.updatedAt) out.updatedAt = parsed.updatedAt;
  return out;
}

// Add one call's estimated cost to the usage ledger's US Eastern day buckets
// (state.etCost[etDay]). Called by build.mjs recordAiUsage for every call.
export function addEtCost(state, { at = Date.now(), model, callType, usd }) {
  if (!state || typeof state !== "object") return;
  const d = etDayOf(at);
  const book = (state.etCost ||= {});
  const day = (book[d] ||= { calls: 0, usd: 0, unpriced: 0, providers: {}, models: {}, types: {} });
  day.calls += 1;
  if (!Number.isFinite(usd)) { day.unpriced += 1; return; }
  const p = providerOfModel(model);
  day.usd = r6(day.usd + usd);
  day.providers[p] = r6((day.providers[p] || 0) + usd);
  day.models[model] = r6((day.models[model] || 0) + usd);
  const t = (day.types[callType || "other"] ||= { calls: 0, usd: 0 });
  t.calls += 1;
  t.usd = r6(t.usd + usd);
}

// Keep the in-ledger Eastern days to the same window as the token buckets.
export function pruneEtCost(state, cutoff) {
  if (!state?.etCost) return;
  for (const d of Object.keys(state.etCost)) if (d < cutoff) delete state.etCost[d];
}

// One day's row from the usage ledger's per-model / per-call-type buckets.
// priceFn(model, bucket) -> USD or null (build.mjs estimateAiBucketCost).
export function costRowFromUsage(date, byModel, priceFn) {
  const row = { d: date, calls: 0, in: 0, out: 0, cached: 0, thought: 0, search: 0, usd: 0, types: {}, models: {}, unpriced: [] };
  for (const [model, buckets] of Object.entries(byModel || {})) {
    if (!buckets || typeof buckets !== "object") continue;
    let modelUsd = 0;
    for (const [type, b] of Object.entries(buckets)) {
      if (!b || typeof b !== "object") continue;
      row.calls += Number(b.calls) || 0;
      row.in += Number(b.inputTokens) || 0;
      row.out += Number(b.outputTokens) || 0;
      row.cached += Number(b.cachedTokens) || 0;
      row.thought += Number(b.thoughtTokens) || 0;
      row.search += Number(b.searchQueries) || 0;
      const usd = typeof priceFn === "function" ? priceFn(model, b) : null;
      if (usd == null) { if (!row.unpriced.includes(model)) row.unpriced.push(model); continue; }
      row.usd += usd;
      modelUsd += usd;
      const t = (row.types[type] ||= { calls: 0, usd: 0 });
      t.calls += Number(b.calls) || 0;
      t.usd = r4(t.usd + usd);
    }
    if (modelUsd) row.models[model] = r4((row.models[model] || 0) + modelUsd);
  }
  row.usd = r4(row.usd);
  if (!row.unpriced.length) delete row.unpriced;
  return row;
}

// Upsert every day the usage ledger still carries, keep the newest N days.
// config / bill: pass them from the bake; left out, the prior ones are kept.
export function upsertAiCostHistory(prev, usageState, priceFn, { now = new Date().toISOString(), config, bill } = {}) {
  const hist = prev && Array.isArray(prev.days)
    ? { ...emptyAiCostHistory(), ...prev, days: prev.days.slice(), etDays: Array.isArray(prev.etDays) ? prev.etDays.slice() : [] }
    : emptyAiCostHistory();
  const byDate = new Map(hist.days.map((d) => [d.d, d]));
  for (const [date, byModel] of Object.entries(usageState?.dates || {})) {
    if (!DATE_RE.test(date)) continue;
    byDate.set(date, costRowFromUsage(date, byModel, priceFn));
  }
  hist.days = [...byDate.values()].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)).slice(-AI_COST_HISTORY_DAYS);
  const byEt = new Map(hist.etDays.map((d) => [d.d, d]));
  for (const [date, day] of Object.entries(usageState?.etCost || {})) {
    if (!DATE_RE.test(date) || !day || typeof day !== "object") continue;
    const row = { d: date, calls: day.calls || 0, usd: r4(day.usd || 0), providers: {}, models: {}, types: {} };
    for (const [k, v] of Object.entries(day.providers || {})) row.providers[k] = r4(v);
    for (const [k, v] of Object.entries(day.models || {})) row.models[k] = r4(v);
    for (const [k, v] of Object.entries(day.types || {})) row.types[k] = { calls: v.calls || 0, usd: r4(v.usd || 0) };
    if (day.unpriced) row.unpriced = day.unpriced;
    byEt.set(date, row);
  }
  hist.etDays = [...byEt.values()].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)).slice(-AI_COST_HISTORY_DAYS);
  if (config !== undefined && config !== null) hist.config = config;
  if (bill !== undefined && bill !== null) hist.bill = bill;
  hist.v = AI_COST_HISTORY_VERSION;
  hist.target = Number.isFinite(hist.config?.budgetPerTradingDay) ? hist.config.budgetPerTradingDay : AI_COST_TARGET_USD;
  hist.updatedAt = now;
  return hist;
}

// Averages for the board: calendar days and the days that actually ran AI.
export function summarizeAiCost(hist, { today = null, windowDays = 30 } = {}) {
  const days = (hist?.days || []).filter((d) => !today || d.d <= today);
  if (!days.length) return { days: 0, last7: null, last30: null, activeAvg30: null, overTarget30: 0, max30: null, total30: null };
  const asOf = today || days[days.length - 1].d;
  const cut = (n) => new Date(Date.parse(`${asOf}T12:00:00Z`) - (n - 1) * 86400000).toISOString().slice(0, 10);
  const win = (n) => days.filter((d) => d.d >= cut(n));
  const avg = (list, n) => (list.length ? r4(list.reduce((a, d) => a + (d.usd || 0), 0) / n) : null);
  const w7 = win(7), w30 = win(windowDays);
  const active = w30.filter((d) => (d.calls || 0) > 0);
  return {
    days: days.length, first: days[0].d, last: days[days.length - 1].d,
    last7: avg(w7, 7), last30: avg(w30, windowDays),
    activeAvg30: active.length ? r4(active.reduce((a, d) => a + (d.usd || 0), 0) / active.length) : null,
    overTarget30: w30.filter((d) => (d.usd || 0) > (hist.target || AI_COST_TARGET_USD)).length,
    max30: w30.length ? r4(Math.max(...w30.map((d) => d.usd || 0))) : null,
    total30: w30.length ? r4(w30.reduce((a, d) => a + (d.usd || 0), 0)) : null,
    target: hist.target || AI_COST_TARGET_USD,
  };
}
