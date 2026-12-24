// Smaller copies of the two big browser files for the deploy (2026-12-22).
//
// app.js and styles.css are committed readable; scripts/prepare-vercel.mjs
// writes these smaller copies to public/ only. The browser runs the same
// program: whitespace, comments and local names shrink, nothing else.
//
// A copy that fails any check below is dropped and the readable file ships
// instead, so the minifier can never fail or break a deploy. MINIFY_ASSETS=0
// (a Vercel environment variable), or MINIFY = false here, turns it off.
import vm from "node:vm";
import { contentAssetVersion } from "./asset-version.mjs";

export const MINIFY = true;
export const minifyOn = (env = process.env) => MINIFY && env.MINIFY_ASSETS !== "0";

// Without a target esbuild writes newer syntax than the source uses (range
// media queries need Safari 16.4), so name the oldest browsers to serve.
export const MINIFY_TARGETS = ["chrome100", "edge100", "firefox100", "safari15", "ios15"];

// A real run lands at 65% (app.js) and 82% (styles.css) of the source. Far
// outside that range something was lost, or nothing was gained.
const SHARE = { js: [0.4, 0.98], css: [0.5, 0.98] };

const rules = (css) => (css.match(/\{/g) || []).length;

// { code, note }: code is null when the readable file should ship.
export async function minifyAsset(name, source, { transform } = {}) {
  const loader = name.endsWith(".css") ? "css" : "js";
  try {
    const run = transform || (await import("esbuild")).transform;
    const out = await run(source, { loader, minify: true, target: MINIFY_TARGETS, charset: "utf8", legalComments: "none", logLevel: "silent" });
    const errors = (out.warnings || []).filter((w) => loader === "css" && /syntax/i.test(w.id || ""));
    if (errors.length) return { code: null, note: `${errors.length} syntax warning(s), first: ${errors[0].text}` };
    const share = out.code.length / source.length;
    const [low, high] = SHARE[loader];
    if (!(share >= low && share <= high)) return { code: null, note: `size is ${(share * 100).toFixed(0)}% of the source, outside ${low * 100}-${high * 100}%` };
    if (loader === "js") new vm.Script(out.code);
    else if (rules(out.code) < rules(source) * 0.6) return { code: null, note: "too many rules disappeared" };
    return { code: out.code, note: `${(share * 100).toFixed(0)}% of the source` };
  } catch (err) {
    return { code: null, note: String(err?.message || err).split("\n")[0] };
  }
}

// app.js and styles.css are cached for a year under their ?v= address, which
// names the committed bytes. A smaller copy is different bytes, so it gets its
// own address; switching the minifier on or off then reaches every visitor.
export function pointPageAt(html, name, code) {
  const at = new RegExp(`(["'/])${name.replace(".", "\\.")}\\?v=[^"'\\s]+`, "g");
  let hits = 0;
  const next = html.replace(at, (_, lead) => { hits++; return `${lead}${name}?v=${encodeURIComponent(contentAssetVersion(code))}`; });
  return hits ? next : null;
}
