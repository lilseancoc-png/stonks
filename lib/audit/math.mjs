// Known-answer tests for the site's formulas: textbook values the code must
// reproduce, and the three Black-Scholes copies (lib/greeks.mjs, the inlined
// greeks and stratBsPrice in the generated app.js) against each other. No
// data, no network. The bench's own known-answer file runs in engines.bench.
import { result, fromItems, readText, skip, pass, nodeScript, tail, exists } from "./util.mjs";
import { runInNewContext } from "node:vm";

const near = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;

// Cut one top-level `function name(...) { ... }` out of a source by brace
// matching (strings and line comments skipped).
export function extractFunction(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) return null;
  const start = src.indexOf("{", at);
  let depth = 0, q = null;
  for (let j = start; j < src.length; j++) {
    const ch = src[j];
    if (q) { if (ch === "\\") j++; else if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") q = ch;
    else if (ch === "/" && src[j + 1] === "/") j = src.indexOf("\n", j);
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return src.slice(at, j + 1);
  }
  return null;
}

async function appCopies() {
  const src = await readText("app.js");
  if (!src) return null;
  const parts = ["npdf", "ncdf", "greeks", "stratBsPrice"].map((n) => extractFunction(src, n));
  if (parts.some((p) => !p)) return null;
  return runInNewContext(`${parts.join("\n")}\n({ greeks: greeks, price: stratBsPrice, ncdf: ncdf })`, Object.create(null), { timeout: 1000 });
}

export async function mathKnownAnswers() {
  const items = [];
  const add = (subject, ok, detail) => items.push({ subject, state: ok ? "pass" : "fail", detail });
  const G = await import("../greeks.mjs");
  // 1. Hull, Options, Futures and Other Derivatives, example 15.6.
  const c = G.bsPrice("call", 42, 40, 0.5, 0.2, 0.1), p = G.bsPrice("put", 42, 40, 0.5, 0.2, 0.1);
  add("Black-Scholes textbook price (lib)", near(c, 4.76, 0.005) && near(p, 0.81, 0.005), `call ${c?.toFixed(4)}, put ${p?.toFixed(4)}`);
  const g = G.greeks("call", 42, 40, 0.5, 0.2, 0.1);
  add("Black-Scholes delta (lib)", near(g?.delta, 0.7791, 0.0005), `delta ${g?.delta?.toFixed(4)}`);
  add("normal CDF (lib)", near(G.ncdf(1.96), 0.975, 0.0005) && near(G.ncdf(0), 0.5, 1e-6), `N(1.96) ${G.ncdf(1.96).toFixed(5)}`);
  // 2. Put-call parity on seeded random contracts.
  let s = 7, worstGap = 0;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 300; k++) {
    const S = 20 + 400 * r(), K = S * (0.7 + 0.6 * r()), T = 0.02 + 1.5 * r(), v = 0.1 + 0.9 * r(), rr = 0.05 * r();
    worstGap = Math.max(worstGap, Math.abs(G.bsPrice("call", S, K, T, v, rr) - G.bsPrice("put", S, K, T, v, rr) - (S - K * Math.exp(-rr * T))));
  }
  add("put-call parity (300 contracts)", worstGap < 1e-6, `worst gap ${worstGap.toExponential(2)}`);
  // 3. The browser's two copies agree with the library to the cent.
  const app = await appCopies();
  if (!app) items.push({ subject: "app.js Black-Scholes copies", state: "warn", detail: "could not extract greeks / stratBsPrice from app.js" });
  else {
    let worstPrice = 0, worstDelta = 0; s = 11;
    for (let k = 0; k < 200; k++) {
      const S = 20 + 400 * r(), K = S * (0.7 + 0.6 * r()), T = 0.02 + 1.5 * r(), v = 0.1 + 0.9 * r(), rr = 0.05 * r(), type = k % 2 ? "put" : "call";
      worstPrice = Math.max(worstPrice, Math.abs(app.price(type, S, K, T, v, rr) - G.bsPrice(type, S, K, T, v, rr)));
      worstDelta = Math.max(worstDelta, Math.abs(app.greeks(type, S, K, T, v, rr).delta - G.greeks(type, S, K, T, v, rr).delta));
    }
    add("app.js price copy = lib", worstPrice < 0.005, `worst ${worstPrice.toExponential(2)}`);
    add("app.js greeks copy = lib", worstDelta < 1e-4, `worst delta gap ${worstDelta.toExponential(2)}`);
    add("app.js price at expiry is intrinsic", app.price("call", 105, 100, 0, 0, 0.04) === 5 && app.price("put", 95, 100, 0, 0.3, 0.04) === 5, "");
  }
  // 4. Brier score and skill on a known set.
  const { scoreForecasts, trialsAdjustedT } = await import("../labs/stats.mjs");
  const sf = scoreForecasts([0.9, 0.1, 0.8, 0.2], [1, 0, 1, 0], { bins: 2 });
  add("Brier score", near(sf.brier, (0.01 + 0.01 + 0.04 + 0.04) / 4, 1e-9), `Brier ${sf.brier}`);
  add("Brier skill vs base rate", near(sf.skill, 1 - 0.025 / 0.25, 1e-9), `skill ${sf.skill}`);
  // 5. The trials penalty only rises with more tries.
  add("trials-adjusted t rises with tries", trialsAdjustedT(1) < trialsAdjustedT(10) && trialsAdjustedT(10) < trialsAdjustedT(100) && near(trialsAdjustedT(1), 1.96, 0.05), `t(1) ${trialsAdjustedT(1)?.toFixed(2)}, t(100) ${trialsAdjustedT(100)?.toFixed(2)}`);
  // 6. Wilson interval (8 of 10): 0.490 to 0.943.
  const { wilson } = await import("../engines/record.mjs");
  const w = wilson(8, 10);
  add("Wilson 95% interval", near(w.lo, 0.49, 0.002) && near(w.hi, 0.943, 0.002), `${w.lo} to ${w.hi}`);
  // 7. Track record arithmetic on three trades.
  const { computePicksAccuracyStats } = await import("../track-record-stats.mjs");
  const st = computePicksAccuracyStats([], [{ outcome: "win", optionPnlPct: 20 }, { outcome: "win", optionPnlPct: 10 }, { outcome: "loss", optionPnlPct: -50 }, { outcome: "flat", optionPnlPct: 0 }]);
  add("track record win rate and expectancy", st.decided === 3 && near(st.winRate, 2 / 3, 1e-9) && near(st.optionExpectancyPct, -6.7, 0.05), `decided ${st.decided}, win rate ${st.winRate}, expectancy ${st.optionExpectancyPct}`);
  // 8. One expensive-options rule.
  const { IV_RICHNESS } = await import("../iv-richness.mjs");
  const band = (pctile, iv, rv30) => IV_RICHNESS.classify({ pctile, iv, rv30 }).band ?? IV_RICHNESS.classify({ pctile, iv, rv30 });
  add("IV richness bands", band(95, 0.5, 0.3) === "very-rich" && band(85, 0.5, 0.3) === "rich" && band(95, 0.3, 0.5) === "normal" && band(10, 0.3, 0.3) === "cheap", `95/up ${band(95, 0.5, 0.3)}, 95/down ${band(95, 0.3, 0.5)}`);
  // 9. Shin's method removes the margin and keeps the order.
  const { shinProbabilities } = await import("../sports/nba-market.mjs");
  const sh = shinProbabilities([0.55, 0.5]);
  const shp = Array.isArray(sh) ? sh : sh?.probs || sh?.p || [];
  add("Shin no-vig chances sum to 1", shp.length === 2 && near(shp[0] + shp[1], 1, 1e-6) && shp[0] > shp[1], shp.map((x) => x.toFixed(4)).join(" / "));
  return fromItems(items, `All ${items.length} known-answer formula checks pass.`, (bad) => `${bad.length} of ${items.length} formula checks fail: ${bad.map((b) => b.subject).join(", ")}.`, { counts: { checks: items.length } });
}

// The bench's own known-answer and look-ahead checks (outside the repo).
export async function enginesBench(ctx) {
  if (!ctx.benchDir) return skip("The bench folder is not on this machine (it runs in a Claude session, not on GitHub).");
  const items = [];
  for (const f of ["kat.mjs", "lookahead-engines.mjs", "lookahead-toppicks.mjs"]) {
    const path = `${ctx.benchDir}/checks/${f}`;
    const { existsSync } = await import("node:fs");
    if (!existsSync(path)) { items.push({ subject: f, state: "warn", detail: "missing" }); continue; }
    const r = await nodeScript([path, "--repo", ctx.root], { cwd: ctx.benchDir, timeoutMs: 600000 });
    const fails = (r.out.match(/^FAIL\b/gm) || []).length;
    const crashed = r.code !== 0 && !fails && /Error|at file:/.test(r.out);
    items.push({ subject: f, state: r.code === 0 && !fails ? "pass" : "fail", detail: r.timedOut ? "timed out" : r.code === 0 ? `passed in ${Math.round(r.ms / 1000)} s` : crashed ? `crashed before its checks finished: ${(r.out.match(/^\w*Error[^\n]*/m) || [tail(r.out, 2)])[0].slice(0, 200)}` : `${fails} failing checks: ${tail(r.out, 3)}` });
  }
  return fromItems(items, "The bench's known-answer and look-ahead checks pass.", (bad) => `${bad.length} bench check file(s) fail.`);
}
