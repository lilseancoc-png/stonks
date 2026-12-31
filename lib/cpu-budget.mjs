// Same limits on both sites. Never depend on a temporary plan increase.
// This controls duplicate/background work only, never authorization, trading,
// quote age, or the ability to request a new reading.
export const BUDGET_KEY = '_stonks/cpu-meter/budget.json';
export const LIMIT_MIN = 240;
export const TARGET_MIN = 6;
export function budgetTier(used) {
  return used >= 216 ? 90 : used >= 204 ? 85 : used >= 180 ? 75 : 0;
}
export function budgetMode(tier) {
  return tier >= 90 ? 'Prefer verified saved results, refresh misses in Actions'
    : tier >= 85 ? 'Keep live rebuilds off Vercel'
    : tier >= 75 ? 'Reduce routine health probes' : 'Normal';
}
const last = new WeakMap();
export async function currentTier(store, now = Date.now()) {
  const old = last.get(store);
  if (old && now - old.at < 60000) return old.tier;
  // A missing or stale report selects the least Vercel work.
  let tier = 90;
  try {
    const state = JSON.parse(await store.rawGet(BUDGET_KEY));
    const age = now - Date.parse(state?.checkedAt);
    if (state?.v === 1 && age >= 0 && age <= 2 * 3600000 && [0,75,85,90].includes(state.tier)) tier = state.tier;
  } catch { /* budget report unavailable */ }
  last.set(store, { tier, at: now });
  return tier;
}
