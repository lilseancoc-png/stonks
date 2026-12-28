// How fast we read Kalshi (2027-01-15, build 58). Kalshi limits by address and
// says so in its own headers (x-ratelimit-limit, -cost, -reset, measured
// 2026-12-27 and 28): 600 points that refill at 200 a second; a list call
// (events, markets, series) costs 100, a price history 50. That is six list
// calls at once, then two a second. The prediction tracker asked every 120 ms
// and the Sports futures every 250 ms, so each of the day's list builds was
// refused twice ("too many requests"). This keeps our own count of the points
// and waits before a call that would pass them, a little under the limit
// because other readers can share the address.
//
// Used by lib/prediction/venues.mjs and lib/sports/venue-futures.mjs. The
// Crowd page's reads have their own queue (pacedFetch in lib/crowd/util.mjs).
// Switch: PREDICTION_KALSHI_FIXES=0 (Owner Settings) brings back the tracker's
// old pace, order and Fed label.
export const KALSHI_LIMIT = Object.freeze({ points: 600, perSec: 200 });
export const KALSHI_PACE = Object.freeze({ points: 500, perSec: 180, slowest: 100 });
export const kalshiFixesOn = (env = process.env) => !/^(?:0|false)$/i.test(String(env?.PREDICTION_KALSHI_FIXES ?? '').trim());
export const kalshiCost = (url) => (/\/candlesticks\b/.test(String(url)) ? 50 : 100);

// One reader's count. `take(cost)` resolves when the call may start; calls
// waiting together line up. `refused()` after a 429: the points we thought we
// had are gone, and the pace halves (never under one list call a second).
export function kalshiPacer({ points = KALSHI_PACE.points, perSec = KALSHI_PACE.perSec, slowest = KALSHI_PACE.slowest, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let left = points, rate = perSec, at = now();
  const fill = () => {
    const t = now();
    left = Math.min(points, left + (Math.max(0, t - at) / 1000) * rate);
    at = t;
  };
  return {
    async take(cost = 100) {
      fill();
      left -= cost;
      if (left < 0) await sleep(Math.ceil((-left / rate) * 1000));
    },
    refused() {
      fill();
      left = Math.min(left, 0);
      rate = Math.min(rate, Math.max(slowest, rate / 2));
    },
    get perSec() { return rate; },
  };
}
