// The shared loading / failed / empty message (scripts/render/state-box.mjs):
// what it prints, that its button runs the page's own loader, that a failed
// background refresh keeps the good copy, and that no page goes back to a
// dead-end message. Pure; no network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { renderStateBoxJs } from "./render/state-box.mjs";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
let click = null;
const doc = { addEventListener: (type, fn) => { if (type === "click") click = fn; } };
const { stateHtml, stateInto, loadFailed } = new Function("document", "escapeHtml", renderStateBoxJs() + "\nreturn { stateHtml: stateHtml, stateInto: stateInto, loadFailed: loadFailed };")(doc, esc);

const press = (html) => { const key = /data-state-retry="([^"]+)"/.exec(html)[1]; click({ target: { closest: () => ({ getAttribute: () => key }) } }); };
let ran = 0;
const failed = stateHtml("failed", { name: "IPOs & <credit>", detail: "HTTP 503", retry: () => { ran++; } });
ok(/class="state-box is-failed" role="status"/.test(failed) && failed.includes("<b>IPOs &amp; &lt;credit&gt;</b>") && failed.includes("This could not be loaded."), "failed: says what, escaped");
ok(failed.includes(">Try again</button>") && failed.includes("<p>HTTP 503</p>"), "failed: a detail line and a button");
press(failed); eq(ran, 1, "the button runs the loader");
stateHtml("failed", { name: "IPOs & <credit>", retry: () => { ran += 10; } });
press(failed); eq(ran, 11, "the newest loader for that name runs");
const loading = stateHtml("loading", { name: "News" });
ok(loading.includes('aria-busy="true"') && loading.includes("Loading…") && !loading.includes("<button"), "loading: busy, no button");
ok(!stateHtml("empty", { name: "News", retry: false }).includes("<button"), "empty: no button without a loader");
const el = { hidden: true, innerHTML: "" };
stateInto(el, "empty", { name: "News" }); ok(!el.hidden && el.innerHTML.includes("Nothing to show yet."), "stateInto shows the element");
stateInto(null, "empty", {}); n++;

const st = { data: { rows: [1] } };
loadFailed(st, { loadError: true }); eq(st.data, { rows: [1] }, "a failed refresh keeps the good copy");
st.data = null; loadFailed(st, { loadError: true }); eq(st.data, { loadError: true }, "a failed first load says so");
loadFailed(st, { loadError: true, again: 1 }); eq(st.data.again, 1, "and so does a second failure");

// No page tells the reader to reload or reopen something by hand.
const dir = new URL("./render/", import.meta.url);
for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
  const src = readFileSync(new URL(f, dir), "utf8");
  ok(!/re-open (this|the) tab to (try again|retry)|refresh the page to try again/i.test(src), `${f}: no "re-open this tab" message`);
}
console.log(`state-box-smoke: ${n} checks passed`);
