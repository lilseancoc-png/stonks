#!/usr/bin/env node
// Browser test for the MCP Apps answer cards (lib/mcp/apps.mjs, 2026-12-22).
// A host page plays the chat app: it puts each card in a sandboxed iframe
// (srcdoc, allow-scripts only, as MCP Apps hosts do), answers ui/initialize,
// then sends a tool result and checks what the card drew. It also checks that
// the card makes no network request, writes data as text only (an HTML string
// in a field never becomes markup), follows the host's dark theme and
// reports its size.
//
// Run: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/mcp-apps-browser.mjs
import assert from "node:assert/strict";
import { APP_CARDS, cardHtml } from "../lib/mcp/apps.mjs";
import { POSITION, GAME_DAY } from "./fixtures/mcp-app-cards.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

const bars = [];
for (let i = 0; i < 260; i++) {
  const d = new Date(Date.UTC(2025, 11, 1) + i * 86400000).toISOString().slice(0, 10);
  const c = 180 + i * 0.1 + Math.sin(i / 9) * 6;
  bars.push({ t: d, o: c - 1, h: c + 2, l: c - 2, c: Math.round(c * 100) / 100, v: 1000 + i });
}
const XSS = '<img src=x onerror="window.top.__xss=1">';
const PRICE = { tool: "get_price_history", access: "public", as_of: "2026-12-22T21:00:00.000Z", warnings: [], results: { ticker: "NVDA" + XSS, interval: "daily", currency: "USD", bars } };

const CASES = [
  { card: "price-chart", result: PRICE, expect: [/NVDA/, /200-day average/, /Mingstreet research, not investment advice/] },
  { card: "position-check", result: POSITION, expect: [/TRIM/, /P\/L at the mid/, /P\/L by stock price and date/, /Exit plan: Target/, /For holding/] },
  { card: "game-day", result: GAME_DAY, expect: [/DEN @ KC/, /Spread KC -3\.5/, /Patrick Mahomes \(questionable\)/, /Weather: 28°F/] },
];

const host = (html, theme) => `<!DOCTYPE html><html><body style="margin:0">
<iframe id="card" sandbox="allow-scripts" style="width:640px;height:700px;border:0"></iframe>
<script>
  window.__msgs = []; window.__sizes = [];
  const f = document.getElementById("card");
  window.addEventListener("message", (ev) => {
    if (ev.source !== f.contentWindow) return;
    const m = ev.data; window.__msgs.push(m && m.method);
    if (m.method === "ui/initialize") f.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "test-host", version: "1" }, hostCapabilities: {}, hostContext: { theme: ${JSON.stringify(theme)}, styles: { variables: { "--color-background-primary": ${JSON.stringify(theme === "dark" ? "#101010" : "#ffffff")} } } } } }, "*");
    if (m.method === "ui/notifications/initialized") {
      window.__ready = true;
      f.contentWindow.postMessage({ jsonrpc: "2.0", id: 99, method: "ping", params: {} }, "*");
    }
    if (m.id === 99 && m.result) window.__pong = true;
    if (m.method === "ui/notifications/size-changed") window.__sizes.push(m.params);
  });
  window.sendResult = (r) => f.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "{}" }], structuredContent: r } }, "*");
  f.srcdoc = ${JSON.stringify(html).replace(/</g, "\\u003c")};
</script></body></html>`;

const browser = await chromium.launch();
let failures = 0;
try {
  for (const theme of ["light", "dark"]) {
    for (const c of CASES) {
      const card = APP_CARDS.find((x) => x.name === c.card);
      const page = await browser.newPage({ viewport: { width: 700, height: 800 } });
      const requests = [], errors = [];
      page.on("request", (r) => { if (!/^(about|data):/.test(r.url())) requests.push(r.url()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await page.setContent(host(cardHtml(card), theme));
      await page.waitForFunction(() => window.__ready === true, null, { timeout: 5000 });
      await page.waitForFunction(() => window.__pong === true, null, { timeout: 5000 });
      await page.evaluate((r) => window.sendResult(r), c.result);
      const frame = page.frameLocator("#card");
      await frame.locator("h1").first().waitFor({ timeout: 5000 });
      const text = await frame.locator("main").innerText();
      try {
        for (const re of c.expect) assert.match(text, re, `${c.card} (${theme}) shows ${re}`);
        assert.equal(await page.evaluate(() => window.__xss), undefined, "markup in a field never runs");
        assert.equal(await frame.locator("main img").count(), 0, "markup in a field stays text");
        assert.deepEqual(requests, [], `${c.card} makes no network request`);
        assert.deepEqual(errors, [], `${c.card} has no script errors`);
        const sizes = await page.evaluate(() => window.__sizes);
        assert.ok(sizes.length && sizes[sizes.length - 1].height > 80, `${c.card} reports its height`);
        assert.equal(await frame.locator("html").getAttribute("data-theme"), theme, "follows the host theme");
        const bg = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
        assert.equal(bg, theme === "dark" ? "rgb(16, 16, 16)" : "rgb(255, 255, 255)", "uses the host's colors");
        if (c.card === "price-chart") assert.equal(await frame.locator("svg.chart path").count(), 2, "close line and the average");
        if (c.card === "position-check") assert.ok((await frame.locator("table.grid tbody tr").count()) >= 2, "the P/L grid");
        console.log(`ok ${c.card} ${theme}`);
      } catch (e) {
        failures++;
        console.error(`FAIL ${c.card} ${theme}: ${e.message}`);
      }
      await page.close();
    }
  }
  // An error answer and a missing result draw a plain note, not a broken card.
  const page = await browser.newPage();
  await page.setContent(host(cardHtml(APP_CARDS[0]), "light"));
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 5000 });
  await page.evaluate(() => window.sendResult({ error: { code: "NOT_FOUND", message: "Unknown ticker" } }));
  const t = await page.frameLocator("#card").locator("main").innerText();
  try { assert.match(t, /error: Unknown ticker/); console.log("ok error answer"); } catch (e) { failures++; console.error("FAIL error answer: " + e.message); }
  await page.close();
} finally {
  await browser.close();
}
if (failures) { console.error(`mcp-apps-browser: ${failures} failed`); process.exit(1); }
console.log("mcp-apps-browser: ok");
