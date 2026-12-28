// Pages use the whole screen (scripts/render/wide-pages-css.mjs): one block near
// the end of styles.css, for wide screens only, gone when it is switched off.
// node scripts/wide-pages-smoke.mjs
import assert from "node:assert/strict";
import { pagesWide } from "../lib/site-display.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { renderStylesCss } from "./render/styles-css.mjs";
import { renderWidePagesCss } from "./render/wide-pages-css.mjs";

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };
const at = (value) => {
  const was = process.env.PAGES_WIDE;
  if (value == null) delete process.env.PAGES_WIDE; else process.env.PAGES_WIDE = value;
  try { return { block: renderWidePagesCss(), css: renderStylesCss() }; } finally { if (was === undefined) delete process.env.PAGES_WIDE; else process.env.PAGES_WIDE = was; }
};
const on = at(null), off = at("0"), block = on.block.trim();

ok(pagesWide({}) && pagesWide({ PAGES_WIDE: "1" }) && ["0", "off", "false", "no"].every((v) => !pagesWide({ PAGES_WIDE: v })));
const def = ownerSettingDef("PAGES_WIDE");
ok(def.scope === "build" && def.default === true, "Owner Settings has the switch");

// Phones, tablets and small laptop windows never see a rule from this block.
const rules = block.replace(/\/\*[\s\S]*?\*\//g, "").trim();
ok(rules.startsWith("@media (min-width: 1200px) {") && rules.endsWith("}"), "one media query holds it all");
let depth = 0, closed = 0;
for (const c of rules) { if (c === "{") depth++; else if (c === "}" && --depth === 0) closed++; }
ok(depth === 0 && closed === 1, "nothing sits outside the media query");
const after = on.css.slice(on.css.indexOf(block) + block.length);
ok(on.css.includes(block) && !/--w-(content|shell)/.test(after), "it is there, and nothing after it sets a width again");
ok(on.css.replace(on.block, "").replace(/\s+/g, " ") === off.css.replace(/\s+/g, " ") && off.block === "", "off is exactly the stylesheet from before");

// The two width names it changes exist and set the page, header and footer.
for (const name of ["--w-content", "--w-shell"]) {
  ok(new RegExp(`${name}:\\s*1[12]20px`).test(off.css), `${name}: the usual width`);
  ok(new RegExp(`max-width: var\\(${name}\\)`).test(off.css), `${name}: used by the page`);
  ok(new RegExp(`${name}: 2\\d{3}px`).test(block), `${name}: the wide width`);
}
console.log(`wide-pages-smoke: ${n} checks passed`);
