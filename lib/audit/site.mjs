// Checks that read the public site over HTTP (no cookie, so only what any
// visitor sees). One Playwright pass over every public page at desktop and
// phone width feeds bugs.console, labels.text, labels.units, ui.sorting,
// ui.qol and ui.cross-platform. Owner pages are left to the mingstreet-audit
// skill, which runs PAGE_PROBE_JS in the built-in browser while signed in.
import { pass, warn, fail, skip, result, fromItems, pool, arr } from "./util.mjs";
import { memo } from "./context.mjs";

// One in-page probe, a plain function source so the skill can paste it.
// Returns counts and short examples only (no page data beyond 80 characters).
export const PAGE_PROBE_JS = String.raw`(function probePage(){
  var out = { junk: [], units: [], overflow: false, wide: [], unnamed: 0, unnamedEx: [], small: 0, smallEx: [], noAlt: 0, headings: 0, title: '', tables: 0, sortable: 0, sortBad: [], textLen: 0 };
  var visible = function(el){ if (!el) return false; var cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[hidden]')) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  var pane = document.querySelector('.page-pane:not([hidden]) , main') || document.body;
  out.textLen = (pane.innerText || '').replace(/\s+/g, ' ').trim().length;
  out.title = (document.querySelector('.wf-title, .page-pane:not([hidden]) h1, .page-pane:not([hidden]) h2, h1') || {}).textContent || '';
  out.title = out.title.trim().slice(0, 60);
  var junk = /(^|[^A-Za-z])(undefined|NaN|\[object Object\]|Infinity|null%|NaN%)([^A-Za-z]|$)/;
  var units = /(\$\s*-\s*\$|%%|\$\$\d|\+-\d|-\+\d|\$-?NaN|\d\s*%\s*%|\(\s*\)\s*%|—%|-\$-)/;
  var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), n;
  while ((n = w.nextNode())) {
    var v = n.nodeValue; if (!v || !v.trim()) continue;
    var el = n.parentElement; if (!el || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|CODE|PRE|TEXTAREA)$/.test(el.tagName) || !visible(el)) continue;
    if (junk.test(v) && out.junk.length < 6) out.junk.push((el.id ? '#' + el.id : el.tagName.toLowerCase()) + ': ' + v.trim().slice(0, 80));
    if (units.test(v) && out.units.length < 6) out.units.push((el.id ? '#' + el.id : el.tagName.toLowerCase()) + ': ' + v.trim().slice(0, 80));
  }
  out.overflow = document.documentElement.scrollWidth > innerWidth + 1;
  var scrolls = function(el){ for (var p = el.parentElement; p; p = p.parentElement){ var o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true; } return false; };
  document.querySelectorAll('body *').forEach(function(el){
    if (out.wide.length >= 5 || /^(SCRIPT|STYLE|TEMPLATE|svg|path|g)$/i.test(el.tagName)) return;
    var r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
    if (r.right > innerWidth + 2 && r.left >= 0 && !scrolls(el) && getComputedStyle(el).position !== 'fixed') out.wide.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/)[0] : '')) + ' right=' + Math.round(r.right));
  });
  document.querySelectorAll('button, a[href], [role=button], input:not([type=hidden]), select').forEach(function(el){
    if (!visible(el)) return;
    var name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.getAttribute('placeholder') || el.value || '').trim();
    if (!name && !el.querySelector('img[alt]:not([alt=""]), svg title') && !(el.labels && el.labels.length)) { out.unnamed++; if (out.unnamedEx.length < 4) out.unnamedEx.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/)[0] : '')); }
    // Links are exempt (inline text); SVG chart links report a lower-case
    // tagName, so compare case-blind. A labelled input's target is its label.
    // Cells of a dense data grid (heatmap treemap tiles sized by market cap,
    // the index year grid with one cell per trading day) are sized by what
    // they show, so a 24 px floor would change the picture; they stay exempt.
    if (innerWidth <= 480 && String(el.tagName).toUpperCase() !== 'A' && !el.closest('.heatmap-tile, .idx-yr-cell')) { var r = el.getBoundingClientRect(); var lab = el.labels && el.labels[0] && el.labels[0].contains(el) ? el.labels[0].getBoundingClientRect() : null; if (lab) r = { width: Math.max(r.width, lab.width), height: Math.max(r.height, lab.height) }; if (r.width < 24 || r.height < 24) { out.small++; if (out.smallEx.length < 4) out.smallEx.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); } }
  });
  document.querySelectorAll('img').forEach(function(img){ if (visible(img) && !img.hasAttribute('alt')) out.noAlt++; });
  out.headings = document.querySelectorAll('.page-pane:not([hidden]) h2, .page-pane:not([hidden]) h3').length;
  // Sorting: a sorted column of a clickable table must read in order.
  var numOf = function(t){ var s = String(t || '').replace(/[,$%+−]/g, function(c){ return c === '−' ? '-' : ''; }).trim(); var m = /^-?\d+(\.\d+)?/.exec(s); return m ? Number(m[0]) : null; };
  document.querySelectorAll('table').forEach(function(t){
    if (!visible(t)) return; out.tables++;
    if (t.hasAttribute('data-nosort')) return;
    var th = t.querySelector('th[aria-sort=ascending], th[aria-sort=descending]');
    if (!th) return; out.sortable++;
    var idx = Array.prototype.indexOf.call(th.parentElement.children, th), dir = th.getAttribute('aria-sort') === 'ascending' ? 1 : -1;
    var vals = []; t.querySelectorAll('tbody tr').forEach(function(tr){ if (tr.hidden || tr.classList.contains('vt-detail')) return; var c = tr.children[idx]; var v = c ? numOf(c.getAttribute('data-sort') || c.textContent) : null; if (v != null) vals.push(v); });
    for (var i = 1; i < vals.length; i++) if ((vals[i] - vals[i - 1]) * dir < -1e-9) { if (out.sortBad.length < 4) out.sortBad.push((t.id || th.textContent.trim().slice(0, 30)) + ' row ' + (i + 1)); break; }
  });
  return out;
})()`;

async function loadPlaywright(ctx) {
  const spec = ctx.playwright || "playwright";
  try { const m = await import(spec); return m.chromium ? m : m.default; } catch { return null; }
}
async function publicPages() {
  const { siteCatalog } = await import("../site-catalog/site-catalog.mjs");
  const { OWNER_PAGE_IDS, SPORTS_PAGE_IDS } = await import("../owner-access-policy.mjs");
  const owner = new Set([...(OWNER_PAGE_IDS || []), ...(SPORTS_PAGE_IDS || [])]);
  const skipIds = new Set(["contact", "update-checker", "owner-settings", "my-trades"]);
  return siteCatalog.map((p) => p.id).filter((id) => !owner.has(id) && !skipIds.has(id));
}

// Files a visitor reads are the same on every page load of a run, so each is
// read from the live site once and handed to the later loads (2026-12-24: a
// full pass opens 110 pages of 7 or more server calls each, about half a
// minute of the free plan's server time). Only a 200 the site itself marks as
// shareable is kept; errors, refusals and the sign-in check go to the site
// every time, so each page is still judged on its own answers.
export const REUSED_READ = /^\/(?:data\/|api\/(?!auth\/))|^\/api\/auth\/me\?data=/;
export async function reuseReads(context, origin, kept = new Map()) {
  await context.route((url) => url.origin === origin && REUSED_READ.test(url.pathname + url.search), async (route) => {
    const req = route.request(), key = req.url();
    if (req.method() !== "GET") return route.continue();
    try {
      let hit = kept.get(key) ? await kept.get(key) : null;
      if (!hit) {
        const read = route.fetch({ timeout: 30000 }).then(async (r) => ({ status: r.status(), headers: r.headers(), body: await r.body() }));
        kept.set(key, read);
        hit = await read;
        if (hit.status !== 200 || !/\bpublic\b/.test(hit.headers["cache-control"] || "")) kept.delete(key);
      }
      const { "content-encoding": _e, "content-length": _l, ...headers } = hit.headers;
      return await route.fulfill({ status: hit.status, headers, body: hit.body });
    } catch {
      kept.delete(key);
      return route.continue().catch(() => {});
    }
  });
  return kept;
}

// The one site pass, shared by every site check in a run.
export function sitePass(ctx) {
  return memo(ctx, "site-pass", async () => {
    if (!ctx.has.site) return { skipped: "Site checks are switched off in this run." };
    const pw = await loadPlaywright(ctx);
    if (!pw) return { skipped: "Playwright is not installed here." };
    // Reachability first: one HEAD-ish request.
    try { const r = await ctx.fetchSite("/", { timeoutMs: 15000 }); if (!r.ok && r.status !== 304) return { skipped: `The site answered HTTP ${r.status}.` }; }
    catch { return { skipped: "The site cannot be reached from here." }; }
    const pages = ctx.quick ? (await publicPages()).slice(0, 8) : await publicPages();
    const engines = [["chromium", 1440], ["chromium", 390]];
    if (!ctx.quick && pw.webkit) engines.push(["webkit", 390]);
    const runs = [], kept = new Map();
    for (const [kind, width] of engines) {
      let browser;
      try { browser = await pw[kind].launch({ headless: true, ...(kind === "chromium" && process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) }); }
      catch { runs.push({ kind, width, skipped: true }); continue; }
      const list = kind === "webkit" ? pages.slice(0, 20) : pages;
      const rows = await pool(list, 3, async (id) => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
        await reuseReads(context, ctx.origin, kept);
        const page = await context.newPage();
        const errors = [], consoleErrors = [], badRequests = [], ownerAsks = [];
        page.on("pageerror", (e) => errors.push(String(e.message).split("\n")[0].slice(0, 160)));
        page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR/.test(m.text())) consoleErrors.push(m.text().split("\n")[0].slice(0, 160)); });
        page.on("response", (r) => {
          const u = new URL(r.url());
          if (u.origin !== ctx.origin) return;
          if (r.status() >= 500) badRequests.push(`${r.status()} ${u.pathname}`);
          if (/^\/(api\/)?data\//.test(u.pathname) && (r.status() === 401 || r.status() === 403)) ownerAsks.push(u.pathname.replace(/^\/(api\/)?data\//, ""));
        });
        let probe = null, loadError = null, ms = null;
        const started = Date.now();
        try {
          await page.goto(`${ctx.origin}/?tab=${encodeURIComponent(id)}`, { waitUntil: "load", timeout: 45000 });
          ms = Date.now() - started;
          await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
          await page.waitForTimeout(800);
          probe = await page.evaluate(PAGE_PROBE_JS);
        } catch (e) { loadError = String(e.message).split("\n")[0].slice(0, 160); }
        await context.close().catch(() => {});
        return { id, kind, width, ms, errors, consoleErrors, badRequests, ownerAsks: [...new Set(ownerAsks)], probe, loadError };
      });
      runs.push({ kind, width, rows });
      await browser.close().catch(() => {});
    }
    return { runs, pages: pages.length };
  });
}

const flat = (pass) => arr(pass.runs).flatMap((r) => arr(r.rows));
const tag = (row) => `${row.id} @${row.kind === "webkit" ? "Safari " : ""}${row.width}`;
async function fromPass(ctx, fn, okText, badText) {
  const p = await sitePass(ctx);
  if (p.skipped) return skip(p.skipped);
  const items = [];
  for (const row of flat(p)) { if (!row.loadError) ctx.touch?.("page", row.id); const it = fn(row); if (it) items.push({ subject: tag(row), ...it }); }
  const counts = { loads: flat(p).length, pages: p.pages };
  if (!items.length) return pass(okText(counts), { counts });
  return fromItems(items, "", (bad) => badText(bad, counts), { counts: { ...counts, problems: items.length } });
}

export const bugsConsole = (ctx) => fromPass(ctx, (r) => {
  const bits = [...(r.loadError ? ["did not load: " + r.loadError] : []), ...r.errors.map((e) => "page error: " + e), ...r.consoleErrors.map((e) => "console: " + e), ...r.badRequests.map((e) => "server error " + e)];
  return bits.length ? { state: r.loadError || r.errors.length || r.badRequests.length ? "fail" : "warn", detail: bits.slice(0, 4).join("; ") } : null;
}, (c) => `${c.loads} public page loads threw no error.`, (bad) => `${bad.length} public page loads threw errors.`);

export const labelsText = (ctx) => fromPass(ctx, (r) => r.probe?.junk?.length ? { state: "fail", detail: r.probe.junk.slice(0, 3).join(" | ") } : null,
  (c) => `No raw undefined / NaN / [object Object] on ${c.loads} public page loads.`, (bad) => `${bad.length} page loads show raw values.`);

export const labelsUnits = (ctx) => fromPass(ctx, (r) => r.probe?.units?.length ? { state: "warn", detail: r.probe.units.slice(0, 3).join(" | ") } : null,
  (c) => `No doubled or broken units on ${c.loads} page loads.`, (bad) => `${bad.length} page loads show doubled or broken units.`);

export const uiSorting = (ctx) => fromPass(ctx, (r) => r.probe?.sortBad?.length ? { state: "fail", detail: "sorted column out of order: " + r.probe.sortBad.join(", ") } : null,
  (c) => `Every sorted table reads in order on ${c.loads} page loads.`, (bad) => `${bad.length} page loads have a sorted column out of order.`);

export const uiQol = (ctx) => fromPass(ctx, (r) => {
  const p = r.probe; if (!p) return null;
  const bits = [];
  if (p.unnamed) bits.push(`${p.unnamed} controls with no name (${p.unnamedEx.join(", ")})`);
  if (p.noAlt) bits.push(`${p.noAlt} images with no alt text`);
  if (!p.title) bits.push("no page title");
  if (r.ms != null && r.ms > 10000) bits.push(`slow load (${Math.round(r.ms / 1000)} s to the load event)`);
  if (p.textLen < 80) bits.push("almost no text (empty state?)");
  return bits.length ? { state: "warn", detail: bits.join("; ") } : null;
}, (c) => `${c.loads} page loads have titles, named controls and alt text, and load in under 10 s.`, (bad) => `${bad.length} page loads have small usability gaps.`);

export const uiCrossPlatform = (ctx) => fromPass(ctx, (r) => {
  const p = r.probe; if (!p) return null;
  const bits = [];
  if (p.overflow) bits.push("sideways scroll");
  if (p.wide.length) bits.push("past the right edge: " + p.wide.slice(0, 2).join(", "));
  if (r.width <= 480 && p.small > 3) bits.push(`${p.small} tap targets under 24 px (${p.smallEx.join(", ")})`);
  return bits.length ? { state: p.overflow ? "fail" : "warn", detail: bits.join("; ") } : null;
}, (c) => `No sideways scroll or cut-off controls on ${c.loads} loads (desktop, phone${c.loads > c.pages * 2 ? ", Safari" : ""}).`, (bad) => `${bad.length} loads break at their width.`);

// No cookie: an Owner key must not answer 200, a public page must not ask for
// one, and public files must not carry legacy Owner fields.
export async function dataAccess(ctx) {
  if (!ctx.has.site) return skip("Site checks are switched off in this run.");
  const { PREMIUM_KEYS } = await import("../premium-keys.mjs").catch(() => ({}));
  const all = PREMIUM_KEYS instanceof Set ? [...PREMIUM_KEYS] : Array.isArray(PREMIUM_KEYS) ? PREMIUM_KEYS : Object.keys(PREMIUM_KEYS || {});
  const keys = all.filter((k) => typeof k === "string" && k.endsWith(".json") && !k.includes("*")).slice(0, 40);
  const items = [];
  let reached = false;
  for (const k of keys.length ? keys : ["picks.json", "picks-accuracy.json", "engines.json", "grades.json"]) {
    try {
      const r = await ctx.fetchSite(`/data/${k}`, { timeoutMs: 15000 });
      reached = true;
      if (r.status === 200) items.push({ subject: k, state: "fail", detail: "Owner key answered 200 with no session" });
      else items.push({ subject: k, state: "pass", detail: `HTTP ${r.status}` });
      const cc = r.headers.get("cache-control") || "";
      if (r.status === 200 && /public/.test(cc)) items.push({ subject: k, state: "fail", detail: "Owner key is publicly cacheable" });
    } catch { /* unreachable handled below */ }
  }
  if (!reached) return skip("The site cannot be reached from here.");
  // Public files must not leak Owner fields.
  for (const k of ["manifest-free.json", "manifest.json", "AAPL.json", "NVDA.json", "briefs.json", "market-map.json"]) {
    try {
      const r = await ctx.fetchSite(`/data/${k}`, { timeoutMs: 20000 });
      if (r.status !== 200) continue;
      const text = await r.text();
      if (/"autoPick"\s*:/.test(text)) items.push({ subject: k, state: "fail", detail: "public file carries autoPick" });
      if (/"(picksLean|topPicksLean|ownerOnly)"\s*:\s*[^n]/.test(text)) items.push({ subject: k, state: "warn", detail: "public file carries an Owner field name" });
    } catch { /* skip */ }
  }
  const p = await sitePass(ctx);
  for (const row of flat(p)) if (!row.loadError) ctx.touch?.("page", row.id);
  for (const row of flat(p)) if (row.ownerAsks?.length) items.push({ subject: tag(row), state: "fail", detail: "public page asked for Owner data: " + row.ownerAsks.slice(0, 3).join(", ") });
  const bad = items.filter((i) => i.state !== "pass");
  if (!bad.length) return pass(`${keys.length || 4} Owner keys refuse a visitor, public files carry no Owner fields, and no public page asks for Owner data.`, { counts: { ownerKeys: keys.length } });
  return result(bad.some((b) => b.state === "fail") ? "fail" : "warn", `${bad.length} access problem(s).`, { counts: { ownerKeys: keys.length, problems: bad.length }, items: bad });
}

export async function opsMcp(ctx) {
  if (!ctx.has.site) return skip("Site checks are switched off in this run.");
  const { probeEndpoints, downEndpoints } = await import("../update-checker-endpoints.mjs");
  let rep;
  try { rep = await probeEndpoints({ fetchImpl: (u, init) => fetch(u, { ...init, signal: AbortSignal.timeout(20000) }), origin: ctx.origin }); }
  catch { return skip("The site cannot be reached from here."); }
  if (arr(rep.rows).length && rep.unreachable === rep.rows.length) return skip("The site cannot be reached from here.");
  for (const r of arr(rep.rows)) if (r.status !== "unreachable" && r.path) ctx.touch?.(/^\/(api\/)?data\//.test(r.path) ? "data" : "endpoint", r.path);
  const items = arr(rep.rows).map((r) => ({ subject: r.label || r.path || r.id, state: r.status === "down" ? "fail" : r.status === "unreachable" ? "warn" : "pass", detail: r.detail }));
  const down = arr(downEndpoints(rep));
  if (items.every((i) => i.state === "pass") && !down.length) return pass(`${items.length} live endpoints answer (home, MCP card, MCP, sign-in metadata, Owner check, data reader).`, { counts: { endpoints: items.length } });
  return fromItems(items, "", (bad) => `${bad.length} live endpoints fail.`, { counts: { endpoints: items.length, down: down.length } });
}
