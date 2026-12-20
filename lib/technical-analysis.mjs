// Broader technical analysis (2026-12-04, owner: "cover more types of
// technical analysis and use them in our engines that are based on technical
// analysis. Like regressions, SMA, retracements, volume").
//
// One O(n) pass per symbol over daily OHLCV columns builds every rolling
// array; the strategy engines read them through features.mjs (featAt), so the
// live bake and the history test see the same numbers, and taSnapshot() turns
// the last bar into the compact "chart read" the stock page, the MCP and the
// Top Picks grader show.
//
// What it covers:
//   Trend       EMA 8/21/50 stack, linear regression channels on log price
//               (50 and 100 sessions: slope, R², distance from the line in
//               residual standard deviations), ADX / +DI / -DI (Wilder 14),
//               Supertrend (10, 3), Ichimoku (9/26/52), Aroon (25), swing
//               structure (higher highs and higher lows).
//   Momentum    Stochastic (14, 3), Williams %R, CCI (20), rate of change (10).
//   Volume      On-balance volume (and its 20-day EMA and 55-day high), Chaikin
//               money flow (20), money flow index (14), up / down volume (20),
//               rolling 20-day VWAP, VWAP anchored at the last swing low and
//               swing high.
//   Levels      Fibonacci retracements and extensions of the latest swing leg
//               (ATR zigzag, a swing confirmed only once price turns 3 ATR, so
//               nothing reads ahead), daily and monthly floor pivots, Keltner
//               and Donchian channels, and support / resistance zones where
//               several of these agree.
//   Candles     Engulfing, hammer, shooting star, doji, inside day, NR7.
//
// Pure. No network, no AI.

export const TA_VERSION = 1;
// A swing is confirmed once price turns this many ATRs from its extreme.
export const SWING_ATR = 3;
export const FIB_RATIOS = Object.freeze([0.236, 0.382, 0.5, 0.618, 0.786]);
export const FIB_EXTENSIONS = Object.freeze([1.272, 1.618]);
const fibKey = (k) => String(Math.round(k * 1000) / 10);

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const nulls = (n) => new Array(n).fill(null);

function ema(a, n) {
  const out = nulls(a.length), k = 2 / (n + 1);
  let e = null, seen = 0, sum = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (!fin(x)) { out[i] = e; continue; }
    if (e == null) { sum += x; seen++; if (seen === n) { e = sum / n; out[i] = e; } continue; }
    e = x * k + e * (1 - k); out[i] = e;
  }
  return out;
}
function sma(a, n) {
  const out = nulls(a.length);
  let s = 0, cnt = 0;
  for (let i = 0; i < a.length; i++) {
    if (fin(a[i])) { s += a[i]; cnt++; }
    if (i >= n) { const d = a[i - n]; if (fin(d)) { s -= d; cnt--; } }
    if (i >= n - 1 && cnt === n) out[i] = s / n;
  }
  return out;
}
function rollMax(a, n) {
  const out = nulls(a.length), dq = [];
  for (let i = 0; i < a.length; i++) {
    while (dq.length && dq[0] <= i - n) dq.shift();
    while (dq.length && a[dq[dq.length - 1]] <= a[i]) dq.pop();
    dq.push(i);
    if (i >= n - 1) out[i] = a[dq[0]];
  }
  return out;
}
function rollMin(a, n) {
  const out = nulls(a.length), dq = [];
  for (let i = 0; i < a.length; i++) {
    while (dq.length && dq[0] <= i - n) dq.shift();
    while (dq.length && a[dq[dq.length - 1]] >= a[i]) dq.pop();
    dq.push(i);
    if (i >= n - 1) out[i] = a[dq[0]];
  }
  return out;
}
function wilder(tr, n) {
  const out = nulls(tr.length);
  let v = 0;
  for (let i = 1; i < tr.length; i++) {
    if (i <= n) v += tr[i] / n; else v = (v * (n - 1) + tr[i]) / n;
    if (i >= n) out[i] = v;
  }
  return out;
}

// Rolling least-squares line through ln(close) over n sessions, from prefix
// sums (O(1) a bar). slope = change in ln price a session (about % a day),
// r2 = how straight the move is, z = today's close from the line in residual
// standard deviations, fit = the line's price today, sd = residual sd (ln).
function regression(c, n) {
  const len = c.length, slope = nulls(len), r2 = nulls(len), z = nulls(len), fit = nulls(len), sd = nulls(len);
  const y = c.map((x) => (x > 0 ? Math.log(x) : null));
  const P = new Float64Array(len + 1), Q = new Float64Array(len + 1), R = new Float64Array(len + 1), bad = new Int32Array(len + 1);
  for (let j = 0; j < len; j++) {
    const v = y[j];
    P[j + 1] = P[j] + (v ?? 0); Q[j + 1] = Q[j] + j * (v ?? 0); R[j + 1] = R[j] + (v ?? 0) ** 2; bad[j + 1] = bad[j] + (v == null ? 1 : 0);
  }
  const sx = (n * (n - 1)) / 2, sxx = ((n - 1) * n * (2 * n - 1)) / 6, dx = n * sxx - sx * sx;
  for (let b = n - 1; b < len; b++) {
    const a = b - n + 1;
    if (bad[b + 1] - bad[a]) continue;
    const sy = P[b + 1] - P[a], sxy = Q[b + 1] - Q[a] - a * sy, syy = R[b + 1] - R[a];
    const m = (n * sxy - sx * sy) / dx, k = (sy - m * sx) / n;
    const ssTot = syy - (sy * sy) / n;
    const sse = Math.max(0, syy - k * sy - m * sxy);
    const s = Math.sqrt(sse / Math.max(1, n - 2));
    const f = k + m * (n - 1);
    slope[b] = m; r2[b] = ssTot > 0 ? Math.max(0, Math.min(1, 1 - sse / ssTot)) : null;
    fit[b] = Math.exp(f); sd[b] = s; z[b] = s > 0 ? (y[b] - f) / s : null;
  }
  return { slope, r2, z, fit, sd };
}

// Every rolling array for one symbol. S: columns { t, o, h, l, c, v } as
// features.mjs builds them (bad rows already dropped, o/h/l filled).
// atr: Wilder ATR(14) array (features.mjs passes its own so the two agree).
export function taArrays(S, atr = null) {
  const n = S.c.length, { o, h, l, c } = S;
  const v = S.v.map((x) => (fin(x) && x >= 0 ? x : null));
  const tr = nulls(n);
  for (let i = 1; i < n; i++) tr[i] = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  const atr14 = atr || wilder(tr.map((x) => x ?? 0), 14), atr10 = wilder(tr.map((x) => x ?? 0), 10);

  // Trend: EMA stack, regression channels.
  const ema8 = ema(c, 8), ema21 = ema(c, 21), ema50 = ema(c, 50);
  const reg50 = regression(c, 50), reg100 = regression(c, 100);

  // ADX / DMI (Wilder 14).
  const pdm = nulls(n), mdm = nulls(n);
  for (let i = 1; i < n; i++) {
    const up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
    pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0;
  }
  const trS = wilder(tr.map((x) => x ?? 0), 14), pS = wilder(pdm.map((x) => x ?? 0), 14), mS = wilder(mdm.map((x) => x ?? 0), 14);
  const pdi = nulls(n), mdi = nulls(n), dx = nulls(n), adx = nulls(n);
  for (let i = 0; i < n; i++) {
    if (!(trS[i] > 0)) continue;
    pdi[i] = (100 * pS[i]) / trS[i]; mdi[i] = (100 * mS[i]) / trS[i];
    const s = pdi[i] + mdi[i]; dx[i] = s > 0 ? (100 * Math.abs(pdi[i] - mdi[i])) / s : 0;
  }
  { let a = null, cnt = 0, sum = 0;
    for (let i = 0; i < n; i++) {
      if (dx[i] == null) continue;
      if (a == null) { sum += dx[i]; cnt++; if (cnt === 14) { a = sum / 14; adx[i] = a; } continue; }
      a = (a * 13 + dx[i]) / 14; adx[i] = a;
    } }

  // Supertrend (10, 3): +1 up, -1 down.
  const st = nulls(n), stLine = nulls(n);
  { let ub = null, lb = null, dir = 1;
    for (let i = 0; i < n; i++) {
      if (!(atr10[i] > 0)) continue;
      const mid = (h[i] + l[i]) / 2, bu = mid + 3 * atr10[i], bl = mid - 3 * atr10[i];
      const nu = ub == null || bu < ub || c[i - 1] > ub ? bu : ub;
      const nl = lb == null || bl > lb || c[i - 1] < lb ? bl : lb;
      if (ub != null) { if (dir === 1 && c[i] < nl) dir = -1; else if (dir === -1 && c[i] > nu) dir = 1; }
      ub = nu; lb = nl; st[i] = dir; stLine[i] = dir === 1 ? lb : ub;
    } }

  // Ichimoku (9/26/52); the cloud at bar i is the spans computed 26 bars back.
  const hh9 = rollMax(h, 9), ll9 = rollMin(l, 9), hh26 = rollMax(h, 26), ll26 = rollMin(l, 26), hh52 = rollMax(h, 52), ll52 = rollMin(l, 52);
  const tenkan = hh9.map((x, i) => (x != null && ll9[i] != null ? (x + ll9[i]) / 2 : null));
  const kijun = hh26.map((x, i) => (x != null && ll26[i] != null ? (x + ll26[i]) / 2 : null));
  const spanA = nulls(n), spanB = nulls(n);
  for (let i = 26; i < n; i++) {
    const j = i - 26;
    if (tenkan[j] != null && kijun[j] != null) spanA[i] = (tenkan[j] + kijun[j]) / 2;
    if (hh52[j] != null && ll52[j] != null) spanB[i] = (hh52[j] + ll52[j]) / 2;
  }

  // Aroon (25): sessions since the 25-session high / low, as 0-100.
  const aroonUp = nulls(n), aroonDn = nulls(n);
  for (let i = 25; i < n; i++) {
    let hi = i, lo = i;
    for (let j = i - 25; j <= i; j++) { if (h[j] >= h[hi]) hi = j; if (l[j] <= l[lo]) lo = j; }
    aroonUp[i] = (100 * (25 - (i - hi))) / 25; aroonDn[i] = (100 * (25 - (i - lo))) / 25;
  }

  // Momentum: stochastic, Williams %R, CCI, ROC.
  const hh14 = rollMax(h, 14), ll14 = rollMin(l, 14);
  const stochK = c.map((x, i) => (hh14[i] != null && hh14[i] > ll14[i] ? (100 * (x - ll14[i])) / (hh14[i] - ll14[i]) : null));
  const stochD = sma(stochK, 3);
  const willR = stochK.map((x) => (x == null ? null : x - 100));
  const tp = c.map((x, i) => (h[i] + l[i] + x) / 3);
  const tp20 = sma(tp, 20), cci20 = nulls(n);
  for (let i = 19; i < n; i++) {
    if (tp20[i] == null) continue;
    let md = 0; for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - tp20[i]);
    md /= 20; cci20[i] = md > 0 ? (tp[i] - tp20[i]) / (0.015 * md) : 0;
  }
  const roc10 = c.map((x, i) => (i >= 10 && c[i - 10] > 0 ? x / c[i - 10] - 1 : null));

  // Volume: OBV, CMF, MFI, up / down volume, VWAP.
  const obv = nulls(n);
  { let s = 0; for (let i = 0; i < n; i++) { if (i > 0 && v[i] != null) s += c[i] > c[i - 1] ? v[i] : c[i] < c[i - 1] ? -v[i] : 0; obv[i] = s; } }
  const obvEma20 = ema(obv, 20), obvHi55 = rollMax(obv, 55), obvLo55 = rollMin(obv, 55);
  // Bars with volume among the last 20 (2026-12-20 math check): with none,
  // OBV sits flat at its average and must not read as falling.
  const volSeen20 = nulls(n);
  { let k = 0; for (let i = 0; i < n; i++) { if (v[i] > 0) k++; if (i >= 20 && v[i - 20] > 0) k--; volSeen20[i] = k; } }
  const mfv = c.map((x, i) => (v[i] == null ? null : h[i] > l[i] ? (((x - l[i]) - (h[i] - x)) / (h[i] - l[i])) * v[i] : 0));
  const sumMfv = sma(mfv, 20), sumV = sma(v, 20);
  const cmf20 = sumMfv.map((x, i) => (x != null && sumV[i] > 0 ? x / sumV[i] : null));
  const mfi14 = nulls(n);
  for (let i = 14; i < n; i++) {
    let pos = 0, neg = 0, ok = true;
    for (let j = i - 13; j <= i; j++) { if (v[j] == null) { ok = false; break; } const f = tp[j] * v[j]; if (tp[j] > tp[j - 1]) pos += f; else if (tp[j] < tp[j - 1]) neg += f; }
    if (ok) mfi14[i] = neg === 0 ? (pos === 0 ? 50 : 100) : 100 - 100 / (1 + pos / neg);
  }
  const udv20 = nulls(n);
  for (let i = 20; i < n; i++) {
    let up = 0, dn = 0, ok = true;
    for (let j = i - 19; j <= i; j++) { if (v[j] == null) { ok = false; break; } if (c[j] > c[j - 1]) up += v[j]; else if (c[j] < c[j - 1]) dn += v[j]; }
    if (ok) udv20[i] = dn > 0 ? up / dn : up > 0 ? 9.99 : 1;
  }
  const PV = new Float64Array(n + 1), PVV = new Float64Array(n + 1), vbad = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) { PV[i + 1] = PV[i] + (v[i] != null ? tp[i] * v[i] : 0); PVV[i + 1] = PVV[i] + (v[i] ?? 0); vbad[i + 1] = vbad[i] + (v[i] == null ? 1 : 0); }
  const vwapFrom = (a, b) => (b >= a && PVV[b + 1] - PVV[a] > 0 ? (PV[b + 1] - PV[a]) / (PVV[b + 1] - PVV[a]) : null);
  const vwap20 = nulls(n);
  for (let i = 19; i < n; i++) if (vbad[i + 1] - vbad[i - 19] === 0) vwap20[i] = vwapFrom(i - 19, i);

  // Swings: an ATR zigzag that confirms a swing high once price falls
  // SWING_ATR ATRs from it (and a low once price rises as far). Every value
  // at bar i uses bars through i only.
  //   legLo / legHi: the latest up leg (the swing low it started from and its
  //   top: the running high while it still climbs, the confirmed high once it
  //   turned). dnHi / dnLo: the latest down leg, the same way.
  const swingDir = nulls(n), legLo = nulls(n), legLoI = nulls(n), legHi = nulls(n), legHiI = nulls(n);
  const dnHi = nulls(n), dnHiI = nulls(n), dnLo = nulls(n), dnLoI = nulls(n);
  const lastHighP = nulls(n), prevHighP = nulls(n), lastLowP = nulls(n), prevLowP = nulls(n);
  const avwapLow = nulls(n), avwapHigh = nulls(n);
  { let dir = 0, exP = null, exI = null;
    const highs = [], lows = [];
    let upLeg = null, dnLeg = null; // { lo, loI, hi, hiI }
    for (let i = 0; i < n; i++) {
      const a = atr14[i];
      if (dir === 0) {
        if (exP == null) { exP = c[i]; exI = i; }
        if (a > 0) {
          if (h[i] - exP >= SWING_ATR * a) { // first leg up from the start's low
            let lo = l[0], loI = 0; for (let j = 0; j <= i; j++) if (l[j] < lo) { lo = l[j]; loI = j; }
            lows.push({ p: lo, i: loI }); dir = 1; exP = h[i]; exI = i; upLeg = { lo, loI, hi: h[i], hiI: i };
          } else if (exP - l[i] >= SWING_ATR * a) {
            let hi = h[0], hiI = 0; for (let j = 0; j <= i; j++) if (h[j] > hi) { hi = h[j]; hiI = j; }
            highs.push({ p: hi, i: hiI }); dir = -1; exP = l[i]; exI = i; dnLeg = { hi, hiI, lo: l[i], loI: i };
          }
        }
      } else if (dir === 1) {
        if (h[i] > exP) { exP = h[i]; exI = i; upLeg.hi = exP; upLeg.hiI = i; }
        else if (a > 0 && exP - l[i] >= SWING_ATR * a) {
          highs.push({ p: exP, i: exI }); dir = -1;
          dnLeg = { hi: exP, hiI: exI, lo: l[i], loI: i }; exP = l[i]; exI = i;
        }
      } else {
        if (l[i] < exP) { exP = l[i]; exI = i; dnLeg.lo = exP; dnLeg.loI = i; }
        else if (a > 0 && h[i] - exP >= SWING_ATR * a) {
          lows.push({ p: exP, i: exI }); dir = 1;
          upLeg = { lo: exP, loI: exI, hi: h[i], hiI: i }; exP = h[i]; exI = i;
        }
      }
      swingDir[i] = dir || null;
      if (upLeg) { legLo[i] = upLeg.lo; legLoI[i] = upLeg.loI; legHi[i] = upLeg.hi; legHiI[i] = upLeg.hiI; avwapLow[i] = vwapFrom(upLeg.loI, i); }
      if (dnLeg) { dnHi[i] = dnLeg.hi; dnHiI[i] = dnLeg.hiI; dnLo[i] = dnLeg.lo; dnLoI[i] = dnLeg.loI; avwapHigh[i] = vwapFrom(dnLeg.hiI, i); }
      if (highs.length) { lastHighP[i] = highs[highs.length - 1].p; if (highs.length > 1) prevHighP[i] = highs[highs.length - 2].p; }
      if (lows.length) { lastLowP[i] = lows[lows.length - 1].p; if (lows.length > 1) prevLowP[i] = lows[lows.length - 2].p; }
    } }
  // Structure: +1 higher high and higher low, -1 lower high and lower low.
  // The leg still running counts as the newest swing: a down leg that has
  // already broken the last swing low is a lower low before it is confirmed.
  const structure = nulls(n);
  for (let i = 0; i < n; i++) {
    let hiNew = lastHighP[i], hiOld = prevHighP[i], loNew = lastLowP[i], loOld = prevLowP[i];
    if (swingDir[i] === -1 && dnLo[i] != null && loNew != null) { loOld = loNew; loNew = dnLo[i]; }
    else if (swingDir[i] === 1 && legHi[i] != null && hiNew != null) { hiOld = hiNew; hiNew = legHi[i]; }
    if (hiNew == null || hiOld == null || loNew == null || loOld == null) continue;
    const hh = hiNew > hiOld, hl = loNew > loOld;
    structure[i] = hh && hl ? 1 : !hh && !hl ? -1 : 0;
  }
  // How far the latest up leg has been given back (0 = at its top, 1 = back
  // at its start), and the down leg's bounce the same way.
  const fibRet = c.map((x, i) => (legHi[i] != null && legHi[i] > legLo[i] ? (legHi[i] - x) / (legHi[i] - legLo[i]) : null));
  const fibBounce = c.map((x, i) => (dnHi[i] != null && dnHi[i] > dnLo[i] ? (x - dnLo[i]) / (dnHi[i] - dnLo[i]) : null));

  return {
    atr14, ema8, ema21, ema50, reg50, reg100, adx, pdi, mdi, st, stLine, tenkan, kijun, spanA, spanB, aroonUp, aroonDn,
    stochK, stochD, willR, cci20, roc10, obv, obvEma20, obvHi55, obvLo55, volSeen20, cmf20, mfi14, udv20, vwap20,
    swingDir, legLo, legLoI, legHi, legHiI, dnHi, dnHiI, dnLo, dnLoI, avwapLow, avwapHigh, structure, fibRet, fibBounce,
    _l: l,
  };
}

// The feature fields one bar carries for the engines (features.mjs merges
// them into featAt's row). Null-safe: a missing read is null.
export function taFeatAt(T, i, c, atr) {
  if (!T || i < 1) return {};
  const g = (a) => (a && fin(a[i]) ? a[i] : null);
  const legHi = g(T.legHi), legLo = g(T.legLo), dnHi = g(T.dnHi), dnLo = g(T.dnLo);
  const prevObvHi = i >= 1 ? T.obvHi55[i - 1] : null;
  return {
    ema8: g(T.ema8), ema21: g(T.ema21), ema50: g(T.ema50),
    reg50Slope: g(T.reg50.slope), reg50R2: g(T.reg50.r2), reg50Z: g(T.reg50.z),
    reg100Slope: g(T.reg100.slope), reg100R2: g(T.reg100.r2), reg100Z: g(T.reg100.z), reg100Fit: g(T.reg100.fit),
    adx: g(T.adx), pdi: g(T.pdi), mdi: g(T.mdi),
    stDir: g(T.st), stochK: g(T.stochK), stochD: g(T.stochD), cci20: g(T.cci20), mfi14: g(T.mfi14), cmf20: g(T.cmf20), udv20: g(T.udv20),
    obvUp: fin(T.obv[i]) && fin(T.obvEma20[i]) && T.volSeen20?.[i] > 0 ? T.obv[i] > T.obvEma20[i] : null,
    obvNewHigh: fin(T.obv[i]) && fin(prevObvHi) && T.volSeen20?.[i] > 0 ? T.obv[i] > prevObvHi : null,
    vwap20: g(T.vwap20), avwapLow: g(T.avwapLow), avwapHigh: g(T.avwapHigh),
    swingDir: g(T.swingDir), structure: g(T.structure),
    legHi, legLo, legAtr: legHi != null && legLo != null && atr > 0 ? (legHi - legLo) / atr : null,
    fibRet: g(T.fibRet), dnHi, dnLo, dnAtr: dnHi != null && dnLo != null && atr > 0 ? (dnHi - dnLo) / atr : null, fibBounce: g(T.fibBounce),
    // The lowest low of the last three bars as a share of the up leg given back.
    fibRetLow3: legHi != null && legHi > legLo && i >= 2 ? (legHi - Math.min(T._l[i], T._l[i - 1], T._l[i - 2])) / (legHi - legLo) : null,
  };
}

const r = (x, d = 2) => (fin(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const pctOf = (x) => (fin(x) ? Math.round(x * 10000) / 100 : null);

function candles(S, i, atr) {
  const out = [];
  const { o, h, l, c } = S;
  if (i < 7) return out;
  const body = Math.abs(c[i] - o[i]), range = h[i] - l[i];
  const pb = Math.abs(c[i - 1] - o[i - 1]);
  const upper = h[i] - Math.max(o[i], c[i]), lower = Math.min(o[i], c[i]) - l[i];
  const fell = c[i - 1] < c[i - 5], rose = c[i - 1] > c[i - 5];
  if (c[i - 1] < o[i - 1] && c[i] > o[i] && o[i] <= c[i - 1] && c[i] >= o[i - 1] && body > pb) out.push({ key: "bull-engulfing", label: "Bullish engulfing", lean: 1 });
  if (c[i - 1] > o[i - 1] && c[i] < o[i] && o[i] >= c[i - 1] && c[i] <= o[i - 1] && body > pb) out.push({ key: "bear-engulfing", label: "Bearish engulfing", lean: -1 });
  if (range > 0 && lower >= 2 * body && upper <= Math.max(body, 0.1 * range) && fell) out.push({ key: "hammer", label: "Hammer after a drop", lean: 1 });
  if (range > 0 && upper >= 2 * body && lower <= Math.max(body, 0.1 * range) && rose) out.push({ key: "shooting-star", label: "Shooting star after a rise", lean: -1 });
  if (range > 0 && body <= 0.1 * range && atr > 0 && range >= 0.5 * atr) out.push({ key: "doji", label: "Doji (indecision)", lean: 0 });
  if (h[i] < h[i - 1] && l[i] > l[i - 1]) out.push({ key: "inside-day", label: "Inside day", lean: 0 });
  let nr7 = range > 0;
  for (let j = i - 6; j < i && nr7; j++) if (h[j] - l[j] <= range) nr7 = false;
  if (nr7) out.push({ key: "nr7", label: "Narrowest range of 7 sessions", lean: 0 });
  return out;
}

// Classic floor pivots from one high / low / close.
function floorPivots(H, L, C) {
  if (!fin(H) || !fin(L) || !fin(C)) return null;
  const P = (H + L + C) / 3;
  return { P: r(P), R1: r(2 * P - L), S1: r(2 * P - H), R2: r(P + (H - L)), S2: r(P - (H - L)) };
}

// Price zones where several levels agree (within half an ATR), split into
// support under the price and resistance over it, nearest first.
function zones(levels, price, atr) {
  // Each side is grouped on its own, so a zone never straddles the price.
  const side = (list) => {
    const groups = [];
    for (const x of list.sort((a, b) => a.p - b.p)) {
      const g = groups[groups.length - 1];
      if (g && atr > 0 && x.p - g.hi <= 0.5 * atr) { g.items.push(x); g.hi = x.p; }
      else groups.push({ hi: x.p, items: [x] });
    }
    return groups.map((g) => {
      const p = g.items.reduce((s, x) => s + x.p, 0) / g.items.length;
      return { price: r(p), sources: [...new Set(g.items.map((x) => x.src))], distAtr: atr > 0 ? r((p - price) / atr, 1) : null };
    });
  };
  const ok = levels.filter((x) => fin(x.p) && x.p > 0);
  const support = side(ok.filter((x) => x.p < price)).sort((a, b) => b.price - a.price).slice(0, 3);
  const resistance = side(ok.filter((x) => x.p > price)).sort((a, b) => a.price - b.price).slice(0, 3);
  return { support, resistance };
}

// The compact chart read of the last bar: what the stock page, the MCP and the
// Top Picks grader see. bars: [{t,o,h,l,c,v}] (or columns). Needs 60+ bars.
export function taSnapshot(input, { toColumns = null, sr = null } = {}) {
  const S = toColumns ? toColumns(input) : input;
  const n = S?.c?.length || 0;
  if (n < 60) return null;
  const T = taArrays(S);
  const i = n - 1, c = S.c[i], atr = T.atr14[i];
  if (!(c > 0) || !(atr > 0)) return null;
  const F = taFeatAt(T, i, c, atr);
  const sma = (k) => (n >= k ? S.c.slice(-k).reduce((a, b) => a + b, 0) / k : null);
  const sma20 = sma(20), sma50 = sma(50), sma100 = sma(100), sma200 = sma(200);

  // Trend votes: each -1 / 0 / +1.
  const votes = [];
  const vote = (key, val, why) => votes.push({ key, vote: val, why });
  if (F.ema8 != null && F.ema21 != null && F.ema50 != null) vote("ema-stack", F.ema8 > F.ema21 && F.ema21 > F.ema50 ? 1 : F.ema8 < F.ema21 && F.ema21 < F.ema50 ? -1 : 0, "EMA 8 / 21 / 50 order");
  if (sma50 != null && sma200 != null) vote("sma-stack", c > sma50 && sma50 > sma200 ? 1 : c < sma50 && sma50 < sma200 ? -1 : 0, "Price, 50-day and 200-day order");
  if (F.reg100Slope != null && F.reg100R2 != null) vote("regression", F.reg100R2 >= 0.4 ? Math.sign(F.reg100Slope) : 0, "100-session regression line");
  if (F.adx != null && F.pdi != null) vote("adx", F.adx >= 20 ? (F.pdi > F.mdi ? 1 : -1) : 0, "ADX trend strength with direction");
  if (F.stDir != null) vote("supertrend", F.stDir, "Supertrend (10, 3)");
  const spanA = T.spanA[i], spanB = T.spanB[i];
  const ichi = fin(spanA) && fin(spanB) ? (c > Math.max(spanA, spanB) ? "above" : c < Math.min(spanA, spanB) ? "below" : "inside") : null;
  if (ichi) vote("ichimoku", ichi === "above" ? 1 : ichi === "below" ? -1 : 0, "Price against the Ichimoku cloud");
  if (F.structure != null) vote("structure", F.structure, "Swing highs and lows");
  const trendScore = votes.reduce((s, x) => s + x.vote, 0);

  // Volume votes.
  const vvotes = [];
  if (F.obvUp != null) vvotes.push(F.obvUp ? 1 : -1);
  if (F.cmf20 != null) vvotes.push(F.cmf20 >= 0.05 ? 1 : F.cmf20 <= -0.05 ? -1 : 0);
  if (F.mfi14 != null) vvotes.push(F.mfi14 >= 60 ? 1 : F.mfi14 <= 40 ? -1 : 0);
  if (F.udv20 != null) vvotes.push(F.udv20 >= 1.2 ? 1 : F.udv20 <= 0.83 ? -1 : 0);
  const volScore = vvotes.reduce((s, x) => s + x, 0);

  // Fibonacci levels of the leg the price is working in. Falling: the up leg
  // it is giving back, while the price is still above that leg's start, else
  // the down leg. Rising: the down leg it is winning back, while the price is
  // still under that leg's top, else the up leg.
  const sd = F.swingDir;
  const upNewer = F.legHi != null && (F.dnHi == null
    || (sd === -1 ? c > F.legLo : sd === 1 ? !(c < F.dnHi) : (T.legLoI[i] ?? -1) > (T.dnHiI[i] ?? -1)));
  let fib = null;
  if (upNewer && F.legHi > F.legLo) {
    const span = F.legHi - F.legLo;
    fib = { leg: "up", from: r(F.legLo), fromDate: S.t[T.legLoI[i]] || null, to: r(F.legHi), toDate: S.t[T.legHiI[i]] || null, legAtr: r(F.legAtr, 1),
      retrace: r(F.fibRet, 3), levels: FIB_RATIOS.map((k) => ({ pct: fibKey(k), price: r(F.legHi - k * span) })),
      extensions: FIB_EXTENSIONS.map((k) => ({ pct: fibKey(k), price: r(F.legLo + k * span) })) };
  } else if (F.dnHi != null && F.dnHi > F.dnLo) {
    const span = F.dnHi - F.dnLo;
    fib = { leg: "down", from: r(F.dnHi), fromDate: S.t[T.dnHiI[i]] || null, to: r(F.dnLo), toDate: S.t[T.dnLoI[i]] || null, legAtr: r(F.dnAtr, 1),
      retrace: r(F.fibBounce, 3), levels: FIB_RATIOS.map((k) => ({ pct: fibKey(k), price: r(F.dnLo + k * span) })),
      extensions: FIB_EXTENSIONS.map((k) => ({ pct: fibKey(k), price: r(F.dnHi - k * span) })) };
  }
  const zone = fib && fin(fib.retrace) ? (fib.retrace < 0.236 ? "shallow, under 23.6%" : fib.retrace <= 0.382 ? "23.6% to 38.2% zone" : fib.retrace <= 0.5 ? "38.2% to 50% zone" : fib.retrace <= 0.618 ? "50% to 61.8% zone" : fib.retrace <= 0.786 ? "61.8% to 78.6% zone" : "deep, past 78.6%") : null;
  if (fib) fib.zone = zone;

  const daily = floorPivots(S.h[i], S.l[i], S.c[i]);
  // Monthly pivots from the last finished calendar month.
  let monthly = null;
  { const mNow = String(S.t[i]).slice(0, 7); let j = i; while (j >= 0 && String(S.t[j]).slice(0, 7) === mNow) j--;
    if (j >= 0) { const m = String(S.t[j]).slice(0, 7); let H = -Infinity, L = Infinity; const C = S.c[j]; for (let k = j; k >= 0 && String(S.t[k]).slice(0, 7) === m; k--) { if (S.h[k] > H) H = S.h[k]; if (S.l[k] < L) L = S.l[k]; } monthly = floorPivots(H, L, C); } }
  const ema20 = (() => { const k = 2 / 21; let e = null; for (let j = Math.max(0, n - 120); j < n; j++) e = e == null ? S.c[j] : S.c[j] * k + e * (1 - k); return e; })();
  const keltner = { upper: r(ema20 + 2 * atr), mid: r(ema20), lower: r(ema20 - 2 * atr) };
  const hi20 = Math.max(...S.h.slice(-20)), lo20 = Math.min(...S.l.slice(-20)), hi55 = n >= 55 ? Math.max(...S.h.slice(-55)) : null, lo55 = n >= 55 ? Math.min(...S.l.slice(-55)) : null;
  const regFit = T.reg100.fit[i], regSd = T.reg100.sd[i];
  const channel = fin(regFit) && fin(regSd) ? { mid: r(regFit), upper: r(regFit * Math.exp(2 * regSd)), lower: r(regFit * Math.exp(-2 * regSd)) } : null;

  const levels = [
    { p: sma20, src: "20-day" }, { p: sma50, src: "50-day" }, { p: sma100, src: "100-day" }, { p: sma200, src: "200-day" },
    { p: F.ema21, src: "EMA 21" }, { p: F.vwap20, src: "20-day VWAP" }, { p: F.avwapLow, src: "VWAP from swing low" }, { p: F.avwapHigh, src: "VWAP from swing high" },
    { p: hi20, src: "20-day high" }, { p: lo20, src: "20-day low" }, { p: hi55, src: "55-day high" }, { p: lo55, src: "55-day low" },
    ...(sr ? [{ p: sr.s200, src: "200-day low" }, { p: sr.r200, src: "200-day high" }] : []),
    ...(fib ? fib.levels.map((x) => ({ p: x.price, src: `Fib ${x.pct}%` })) : []),
    ...(daily ? [{ p: daily.S1, src: "Daily S1" }, { p: daily.R1, src: "Daily R1" }] : []),
    ...(monthly ? [{ p: monthly.P, src: "Monthly pivot" }, { p: monthly.S1, src: "Monthly S1" }, { p: monthly.R1, src: "Monthly R1" }] : []),
    ...(channel ? [{ p: channel.lower, src: "Regression -2 sd" }, { p: channel.upper, src: "Regression +2 sd" }] : []),
  ];
  const sz = zones(levels, c, atr);

  const pats = candles(S, i, atr);
  const squeeze = sma20 != null && (() => { const m = sma20, sd = Math.sqrt(S.c.slice(-20).reduce((s, x) => s + (x - m) ** 2, 0) / 20); return fin(sd) ? m + 2 * sd < keltner.upper && m - 2 * sd > keltner.lower : null; })();
  if (squeeze) pats.push({ key: "ttm-squeeze", label: "Bollinger bands inside Keltner (squeeze)", lean: 0 });

  const trendLabel = trendScore >= 4 ? "strong uptrend" : trendScore >= 2 ? "uptrend" : trendScore <= -4 ? "strong downtrend" : trendScore <= -2 ? "downtrend" : "no clear trend";
  const volLabel = !vvotes.length ? "no volume data" : volScore >= 2 ? "accumulation" : volScore <= -2 ? "distribution" : "neutral volume";
  const fibLine = fib ? `${fib.leg === "up" ? "gave back" : "won back"} ${Math.round((fib.retrace ?? 0) * 100)}% of its last ${fib.leg} leg (${fib.from} to ${fib.to}, ${fib.zone})` : null;
  const s1 = sz.support[0], r1 = sz.resistance[0];
  // OBV and money flow in brackets, each only when it was read (2026-12-20
  // math check: a missing OBV read used to print "OBV falling").
  const volDetail = (f) => {
    const parts = [f.obvUp == null ? null : `OBV ${f.obvUp ? "rising" : "falling"}`, f.cmf20 != null ? `money flow ${r(f.cmf20)}` : null].filter(Boolean);
    return parts.length ? ` (${parts.join(", ")})` : "";
  };
  const read = [
    `${trendLabel[0].toUpperCase()}${trendLabel.slice(1)} (${trendScore >= 0 ? "+" : ""}${trendScore} of ${votes.length} trend reads${F.adx != null ? `, ADX ${Math.round(F.adx)}` : ""})`,
    `${volLabel}${volDetail(F)}`,
    fibLine,
    s1 ? `support ${s1.price} (${s1.sources.slice(0, 3).join(", ")})` : null,
    r1 ? `resistance ${r1.price} (${r1.sources.slice(0, 3).join(", ")})` : null,
    pats.length ? pats.map((x) => (/^Bollinger/.test(x.label) ? x.label : x.label[0].toLowerCase() + x.label.slice(1))).join(", ") : null,
  ].filter(Boolean).join("; ");

  return {
    v: TA_VERSION, asOf: S.t[i] || null, close: r(c), atr: r(atr),
    trend: {
      score: trendScore, of: votes.length, label: trendLabel, votes,
      ema: { e8: r(F.ema8), e21: r(F.ema21), e50: r(F.ema50) },
      sma: { s20: r(sma20), s50: r(sma50), s100: r(sma100), s200: r(sma200) },
      regression: {
        d50: { slopePctDay: pctOf(F.reg50Slope), r2: r(F.reg50R2), z: r(F.reg50Z) },
        d100: { slopePctDay: pctOf(F.reg100Slope), r2: r(F.reg100R2), z: r(F.reg100Z), channel },
      },
      adx: r(F.adx, 1), pdi: r(F.pdi, 1), mdi: r(F.mdi, 1),
      supertrend: F.stDir === 1 ? "up" : F.stDir === -1 ? "down" : null, supertrendLine: r(T.stLine[i]),
      ichimoku: ichi, aroon: { up: r(T.aroonUp[i], 0), down: r(T.aroonDn[i], 0) },
      structure: F.structure === 1 ? "higher highs and lows" : F.structure === -1 ? "lower highs and lows" : F.structure === 0 ? "mixed" : null,
    },
    momentum: { stochK: r(F.stochK, 1), stochD: r(F.stochD, 1), willR: r(T.willR[i], 1), cci20: r(F.cci20, 0), roc10Pct: pctOf(T.roc10[i]) },
    volume: {
      score: volScore, label: volLabel, obvRising: F.obvUp, obvNewHigh: F.obvNewHigh, cmf20: r(F.cmf20), mfi14: r(F.mfi14, 1), upDownVol20: r(F.udv20),
      vwap20: r(F.vwap20), avwapFromLow: r(F.avwapLow), avwapFromHigh: r(F.avwapHigh),
    },
    levels: { fib, pivots: { daily, monthly }, keltner, donchian: { hi20: r(hi20), lo20: r(lo20), hi55: r(hi55), lo55: r(lo55) }, ...sz },
    patterns: pats,
    read,
  };
}
