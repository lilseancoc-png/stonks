// The smaller copies of app.js and styles.css that a deploy ships
// (lib/deploy-assets.mjs): they parse, get their own cache address, and any
// problem falls back to the readable file. No network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { minifyAsset, minifyOn, pointPageAt, MINIFY_TARGETS } from "../lib/deploy-assets.mjs";
import { contentAssetVersion } from "../lib/asset-version.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

// The committed files shrink and still hold every page.
const app = read("app.js"), css = read("styles.css"), page = read("index.html");
const js = await minifyAsset("app.js", app), sheet = await minifyAsset("styles.css", css);
ok(js.code && js.code.length < app.length * 0.8, "app.js shrinks by at least a fifth: " + js.note);
new vm.Script(js.code);
ok(sheet.code && sheet.code.length < css.length * 0.95, "styles.css shrinks: " + sheet.note);
// Text people read is data to the minifier: every string survives.
for (const text of ["Couldn", "Mingstreet", "risk-free rate"]) if (app.includes(text)) ok(js.code.includes(text), `"${text}" is still in app.js`);
// Older phones: no syntax newer than the named browsers understand.
ok(MINIFY_TARGETS.includes("ios15") && !/@media[^{]*\(\s*(?:width|height)\s*[<>]/.test(sheet.code), "no range media queries, which need Safari 16.4");

// The page points at the copy's own address, so on and off both reach people.
let html = pointPageAt(page, "app.js", js.code);
ok(html.includes(`app.js?v=${contentAssetVersion(js.code)}`) && !html.includes(`app.js?v=${contentAssetVersion(app)}`), "the page asks for the smaller app.js");
html = pointPageAt(html, "styles.css", sheet.code);
ok(html.includes(`styles.css?v=${contentAssetVersion(sheet.code)}`), "and the smaller styles.css");
ok(html.length === page.length, "nothing else on the page changes");
ok(pointPageAt("<p>no address here</p>", "app.js", js.code) === null, "a page without the address keeps the readable file");

// Every problem ships the readable file instead of failing the deploy.
const src = "(function(){ var total = 1; function add(value){ return value + total; } window.add = add; })();";
const give = (code, warnings = []) => ({ transform: async () => ({ code, warnings }) });
for (const [name, asset, source, how] of [
  ["the minifier throws", "app.js", src, { transform: async () => { throw new Error("no binary for this machine"); } }],
  ["the output does not parse", "app.js", src, give("(function(){ var total = 1; function add(value){ return value + ")],
  ["the output is far too small", "app.js", src, give("1")],
  ["the output is not smaller", "app.js", src, give(src)],
  ["the stylesheet has a syntax error", "styles.css", ".a{color:red}", give(".a{color:red}", [{ id: "css-syntax-error", text: "Unexpected }" }])],
]) {
  const r = await minifyAsset(asset, source, how);
  ok(r.code === null && r.note, `${name}: readable file ships (${r.note})`);
}
ok((await minifyAsset("app.js", "(function(){ var = ;")).code === null, "source that does not parse ships as is");

// The switch.
ok(minifyOn({}) === true && minifyOn({ MINIFY_ASSETS: "0" }) === false, "MINIFY_ASSETS=0 turns it off");

// The staged site itself, both ways (public/ is not committed).
for (const off of [false, true]) {
  execFileSync(process.execPath, ["scripts/prepare-vercel.mjs"], { cwd: fileURLToPath(root), env: { ...process.env, MINIFY_ASSETS: off ? "0" : "1" }, stdio: "pipe" });
  const [a, c, h] = ["app.js", "styles.css", "index.html"].map((f) => read("public/" + f));
  ok(off ? a === app && c === css && h === page : a === js.code && c === sheet.code, off ? "off: the committed files ship byte for byte" : "on: the smaller copies ship");
  ok(h.includes(`app.js?v=${contentAssetVersion(a)}`) && h.includes(`styles.css?v=${contentAssetVersion(c)}`), "each address names the bytes it serves");
}
ok(readdirSync(new URL("public/", root)).length >= 8, "the other assets are staged too");
console.log(`Deploy assets: ${checks} checks passed (app.js ${js.note}, styles.css ${sheet.note}).`);
