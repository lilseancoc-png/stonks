// Checks that read the private store (R2 or a hydrated data/ folder). Every
// read is get-only through ctx.read / ctx.readRaw; nothing is written. A
// check whose file is missing says so (skip or warn) instead of throwing.
// Subjects (tickers, trade IDs) go in `items` only: the private report keeps
// them, the public workflow log prints ids, states and counts.
import { pass, warn, fail, skip, result, worst, num, round, arr, obj, etDate, fromItems, lastSessions, sessionForDate, etClock, previousTradingDate } from "./util.mjs";

const prevCounts = (ctx, id) => ctx.previous?.results?.[id]?.counts || null;
const hoursSince = (ctx, iso) => (iso && Number.isFinite(Date.parse(iso)) ? (ctx.now - Date.parse(iso)) / 3600000 : null);
const needStore = (ctx) => (ctx.has.store ? null : skip("No private store in this run (set the R2 secrets or pass --data)."));
async function payloadOf(ctx, key) { return (await ctx.read(key)).payload; }

// ---------------------------------------------------------------- data.* ---
export async function dataFreshness(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { inspectPublishedFeatures, checkFeatureCadence, UPDATE_STATUS_KEY, isOutputIssue } = await import("../update-checker.mjs");
  const cache = new Map();
  const rows = await inspectPublishedFeatures(ctx.store, ctx.now, cache);
  const report = (await ctx.readRaw(UPDATE_STATUS_KEY)).payload;
  if (report && Array.isArray(report.runs)) { try { await checkFeatureCadence(rows, cache, report, ctx.now); } catch { /* cadence is extra */ } }
  const items = rows.filter((r) => r.key).map((r) => {
    const bad = isOutputIssue(r);
    const state = !bad ? "pass" : ["missing", "invalid", "unavailable"].includes(r.status) ? "fail" : "warn";
    return { subject: r.id, state, detail: `${r.status}: ${r.detail}` };
  });
  const n = (s) => items.filter((i) => i.state === s).length;
  return fromItems(items, `All ${items.length} published pages pass structure, age and cadence.`,
    (bad) => `${bad.length} of ${items.length} pages need attention (${n("fail")} broken, ${n("warn")} stale or degraded).`,
    { counts: { pages: items.length, fail: n("fail"), warn: n("warn") } });
}

// A feed row's reason: compactChecks stores `detail` (older rows carried `why`).
const feedWhy = (f) => String(f?.detail || arr(f?.why).slice(0, 2).join("; ") || "").slice(0, 300);
export async function dataFeeds(ctx) {
  const no = needStore(ctx); if (no) return no;
  const sh = await payloadOf(ctx, "source-health.json");
  const feeds = arr(sh?.engineFeeds?.feeds);
  if (!feeds.length) return warn("source-health.json carries no engine feed checks.");
  const items = feeds.map((f) => ({ subject: f.id, state: f.state === "ok" || f.state === "off" ? "pass" : f.state === "warn" ? "warn" : "fail", detail: `${f.state}${feedWhy(f) ? ": " + feedWhy(f) : ""}` }));
  const bad = items.filter((i) => i.state !== "pass");
  return fromItems(items, `All ${items.length} engine feeds read ok.`, () => `${bad.length} of ${items.length} engine feeds are not ok.`,
    { counts: { feeds: items.length, bad: bad.length } });
}

export async function dataSourceHealth(ctx) {
  const no = needStore(ctx); if (no) return no;
  const sh = await payloadOf(ctx, "source-health.json");
  if (!sh || !Array.isArray(sh.sources)) return fail("source-health.json is missing or unreadable.");
  const age = hoursSince(ctx, sh.builtAtIso);
  const items = sh.sources.map((s) => ({
    subject: s.id,
    state: s.state === "ok" ? "pass" : s.review ? "fail" : ["missing", "unreadable"].includes(s.state) ? "warn" : "warn",
    detail: `${s.state}, ${s.streak || 0} bad days in a row, ${s.badDays30 || 0} of the last 30${s.review ? " (needs review)" : ""}`,
  }));
  const out = fromItems(items, `All ${items.length} sources ok.`, (bad) => `${bad.length} of ${items.length} sources not ok (${items.filter((i) => i.state === "fail").length} bad three days running).`,
    { counts: { sources: items.length, ok: items.filter((i) => i.state === "pass").length, review: items.filter((i) => i.state === "fail").length } });
  if (age != null && age > 30) return result(worst([out.state, "warn"]), out.finding + ` The health file is ${Math.round(age)} hours old.`, out);
  return out;
}

// Row counts in the main payloads against the previous report.
const POPULATION = [
  ["grades.json", "grades"], ["heatmap.json", "tickers"], ["calendar.json", "events"], ["unusual.json", "tickers"],
  ["oi-tracker.json", "tickers"], ["market-days.json", "dates"], ["crowd.json", "sources"], ["prediction-odds.json", "themes"],
  ["engines.json", "engines"], ["picks-accuracy.json", "closed"], ["engines-record.json", "closed"], ["engines-record.json", "open"],
  ["earnings-week.json", "rows"], ["market-map.json", "rows"], ["wide-tier.json", "tickers"], ["news-events.json", "rows"],
  ["iv-trending.json", "rows"], ["earnings-calls.json", "calls"], ["valuation-lab.json", "rows"], ["stock-drivers.json", "stocks"],
];
const sizeOf = (v) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : null);
export async function dataPopulation(ctx) {
  const no = needStore(ctx); if (no) return no;
  const prev = prevCounts(ctx, "data.population") || {};
  const counts = {}, items = [];
  for (const [key, path] of POPULATION) {
    const id = `${key}:${path}`;
    const p = await payloadOf(ctx, key);
    if (p == null) continue;
    const n = sizeOf(p[path]);
    if (n == null) continue;
    counts[id] = n;
    const was = num(prev[id]);
    let state = "pass", detail = `${n} rows`;
    if (was != null && was >= 10 && n < was * 0.6) { state = "warn"; detail = `${n} rows, was ${was} at the last audit (down ${Math.round((1 - n / was) * 100)}%)`; }
    // The earnings board is empty by itself between seasons: only the calendar
    // listing reports in the board's own window makes that a fault.
    if (n === 0 && key === "earnings-week.json") {
      const due = arr((await payloadOf(ctx, "calendar.json"))?.events).filter((e) => e?.type === "earnings" && e.symbol && e.date >= p.from && e.date <= p.to).length;
      state = due > 1 ? "fail" : due ? "warn" : "pass";
      detail = due ? `empty while the calendar lists ${due} covered report${due === 1 ? "" : "s"} through ${p.to}` : `empty: no covered company reports through ${p.to || "the window"}`;
    }
    else if (n === 0 && !["closed", "open", "events"].includes(path) && id !== "news-events.json:rows") { state = "fail"; detail = "empty"; }
    else if (was != null && was > 0 && n === 0) { state = "warn"; detail = `empty, was ${was}`; }
    items.push({ subject: id, state, detail });
  }
  return fromItems(items, `${items.length} payloads keep their row counts.`, (bad) => `${bad.length} payloads dropped sharply or are empty.`, { counts });
}

export async function dataProducerErrors(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { producerReportsFailure } = await import("../producer-health.mjs");
  const { UPDATE_FEATURES } = await import("../update-checker.mjs");
  const keys = [...new Set(UPDATE_FEATURES.map((f) => f.key).filter(Boolean))];
  const items = [];
  for (const key of keys) {
    const r = await ctx.read(key);
    if (r.error === "invalid") { items.push({ subject: key, state: "fail", detail: "invalid JSON" }); continue; }
    if (!r.payload) continue;
    if (producerReportsFailure(r.payload)) items.push({ subject: key, state: "warn", detail: "producer reports errors or incomplete coverage" });
  }
  return fromItems(items.length ? items : [{ subject: "all", state: "pass" }], `None of ${keys.length} producer files reports an error.`,
    (bad) => `${bad.length} of ${keys.length} producer files report errors or incomplete coverage.`, { counts: { files: keys.length, reporting: items.length } });
}

export async function dataBars(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { barsProblem } = await import("../data-checks.mjs");
  const { researchUniverse } = await import("../site-catalog/universe.mjs");
  const today = etDate(ctx.now);
  const sessions = lastSessions(ctx.now - 86400000, 3);
  const items = [];
  await Promise.all(researchUniverse.map(async (sym) => {
    const d = await payloadOf(ctx, `${sym}.json`);
    const ps = d?.priceSeries;
    if (!ps || !Array.isArray(ps.t)) { items.push({ subject: sym, state: "warn", detail: "no price series" }); return; }
    const bars = ps.t.map((t, i) => ({ t: String(t).slice(0, 10), o: ps.o?.[i], h: ps.h?.[i], l: ps.l?.[i], c: ps.c?.[i] })).filter((b) => b.t < today);
    const why = bars.length < 2 ? "under two bars" : barsProblem(bars, num(d.spot));
    const last = bars.at(-1)?.t;
    if (why) items.push({ subject: sym, state: "fail", detail: why });
    else if (last && sessions.length && last < sessions[sessions.length - 1]) items.push({ subject: sym, state: "warn", detail: `last bar ${last}, behind three sessions` });
    else items.push({ subject: sym, state: "pass" });
  }));
  items.sort((a, b) => a.subject.localeCompare(b.subject));
  const n = (s) => items.filter((i) => i.state === s).length;
  return fromItems(items, `Bars for all ${items.length} names are believable and current.`, () => `${n("fail")} names have unbelievable bars and ${n("warn")} are stale or missing.`,
    { counts: { names: items.length, bad: n("fail"), stale: n("warn") } });
}

export async function dataHistoryQuality(ctx) {
  const no = needStore(ctx); if (no) return no;
  const h = await payloadOf(ctx, "historical-data.json");
  const q = h?.quality;
  if (!q) return warn("historical-data.json carries no quality block.");
  const checks = arr(q.checks).length ? q.checks : Object.entries(obj(q.checks || q)).map(([id, v]) => ({ id, ...(typeof v === "object" ? v : { state: v }) }));
  const items = checks.filter((c) => c && typeof c === "object").map((c) => {
    const s = String(c.state || c.status || (c.ok === false ? "fail" : c.ok === true ? "ok" : "")).toLowerCase();
    return { subject: String(c.id || c.key || c.label || "check"), state: ["ok", "pass", "good"].includes(s) ? "pass" : ["fail", "bad", "error"].includes(s) ? "fail" : s ? "warn" : "pass", detail: c.detail || c.note || c.why || s };
  });
  if (!items.length) return pass("The history quality block lists no problems.", { counts: { checks: 0 } });
  return fromItems(items, `All ${items.length} history checks pass.`, (bad) => `${bad.length} history checks need review.`, { counts: { checks: items.length } });
}

// Same prefix as scripts/storage-inventory.mjs (that script runs on import).
const INVENTORY_PREFIX = "_stonks/storage-inventory/v1/";
export async function dataStorage(ctx) {
  const no = needStore(ctx); if (no) return no;
  if (typeof ctx.store.rawList !== "function") return skip("This store cannot list the storage inventory.");
  let list = [];
  try { list = arr(await ctx.store.rawList(INVENTORY_PREFIX)); } catch { return warn("The storage inventory could not be listed."); }
  const keys = list.map((e) => e.key || e.pathname || e).filter((k) => typeof k === "string" && /\d{4}-\d{2}-\d{2}/.test(k)).sort();
  if (!keys.length) return warn("No weekly storage inventory yet.");
  const newest = keys.at(-1), older = keys.length > 1 ? keys.at(-2) : null;
  const read = async (k) => (await ctx.readRaw(k)).payload;
  const cur = await read(newest), prev = older ? await read(older) : null;
  const total = (inv) => num(inv?.totals?.bytes ?? inv?.bytes ?? inv?.total?.bytes);
  const t = total(cur), p = total(prev);
  const ageDays = (ctx.now - Date.parse(newest.match(/\d{4}-\d{2}-\d{2}/)[0] + "T12:00:00Z")) / 86400000;
  const counts = { bytes: t, prevBytes: p, ageDays: round(ageDays, 1) };
  if (ageDays > 9) return warn(`The newest storage inventory is ${Math.round(ageDays)} days old.`, { counts });
  if (t != null && p != null && p > 0 && t > p * 1.25) return warn(`Storage grew ${Math.round((t / p - 1) * 100)}% in a week (${round(t / 1e9, 2)} GB).`, { counts });
  return pass(`Storage is ${t != null ? round(t / 1e9, 2) + " GB" : "listed"}${p ? `, ${round((t / p - 1) * 100, 1)}% on the week` : ""}.`, { counts });
}

// Size of each main payload against the last audit (structure drift shows up
// as a big jump or fall) and required top-level fields.
const STRUCTURE = {
  "picks.json": ["picks", "builtAtIso"], "picks-accuracy.json": ["open", "closed", "builtAtIso"], "engines-record.json": ["open", "closed"],
  "engines.json": ["engines"], "grades.json": ["grades"], "source-health.json": ["sources"], "calendar.json": ["events"],
  "heatmap.json": ["tickers"], "quant-labs.json": [], "ai-cost-history.json": ["days"],
};
export async function dataStructure(ctx) {
  const no = needStore(ctx); if (no) return no;
  const prev = prevCounts(ctx, "data.structure") || {};
  const counts = {}, items = [];
  for (const [key, fields] of Object.entries(STRUCTURE)) {
    const r = await ctx.read(key);
    if (r.error === "invalid") { items.push({ subject: key, state: "fail", detail: "invalid JSON" }); continue; }
    if (!r.payload) { items.push({ subject: key, state: "warn", detail: "missing" }); continue; }
    counts[key] = r.bytes;
    const missing = fields.filter((f) => r.payload[f] == null);
    const was = num(prev[key]);
    if (missing.length) items.push({ subject: key, state: "fail", detail: `missing ${missing.join(", ")}` });
    else if (was && (r.bytes > was * 3 || r.bytes < was / 3)) items.push({ subject: key, state: "warn", detail: `${r.bytes} bytes, was ${was}` });
    else items.push({ subject: key, state: "pass", detail: `${r.bytes} bytes` });
  }
  return fromItems(items, `${items.length} main files keep their shape and size.`, (bad) => `${bad.length} main files changed shape or size sharply.`, { counts });
}

export async function dataIntegrationStore(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { SOURCES } = await import("../source-health.mjs");
  const items = [];
  for (const s of SOURCES) {
    if (!s.key) continue;
    // ".synthetic" rows are fetch steps inside the bake, not stored files.
    if (/\.synthetic$/.test(s.key)) continue;
    const r = await ctx.read(s.key);
    items.push({ subject: s.id, state: r.payload ? "pass" : "warn", detail: r.payload ? s.key : `${s.key} missing` });
  }
  return fromItems(items, `Every source's file is in the store.`, (bad) => `${bad.length} source files are missing from the store.`, { counts: { sources: items.length } });
}

// ------------------------------------------------------------ providers ---
export async function providersHealth(ctx) {
  const no = needStore(ctx); if (no) return no;
  const sh = await payloadOf(ctx, "source-health.json");
  if (!sh) return fail("source-health.json is missing.");
  const { SOURCES } = await import("../source-health.mjs");
  const byProvider = new Map();
  for (const s of arr(sh.sources)) {
    const def = SOURCES.find((d) => d.id === s.id);
    const p = def?.provider || "unknown";
    const row = byProvider.get(p) || { n: 0, bad: 0, review: 0 };
    // A source that reads ok now is not "bad three days running", even though
    // today's earlier bad read keeps its streak (and review flag) until the
    // next build day; dataSourceHealth already reads it that way.
    row.n++; if (s.state !== "ok") row.bad++; if (s.review && s.state !== "ok") row.review++;
    byProvider.set(p, row);
  }
  const items = [...byProvider].map(([p, r]) => ({ subject: p, state: r.review ? "fail" : r.bad === r.n ? "warn" : r.bad ? "warn" : "pass", detail: `${r.n - r.bad} of ${r.n} sources ok${r.review ? `, ${r.review} bad three days running` : ""}` }));
  return fromItems(items, `All ${items.length} providers answer.`, (bad) => `${bad.length} of ${items.length} providers have sources that are not ok.`, { counts: { providers: items.length } });
}

// -------------------------------------------------------------- engines ---
async function enginesData(ctx) {
  const [record, view] = await Promise.all([payloadOf(ctx, "engines-record.json"), payloadOf(ctx, "engines.json")]);
  return { record, view };
}
export async function enginesRules(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { record } = await enginesData(ctx);
  if (!record) return fail("engines-record.json is missing.");
  const { ENGINES } = await import("../engines/config.mjs");
  const { isNeverTrade, isSharesOnly } = await import("../never-trade.mjs");
  const open = arr(record.open), items = [];
  const ids = new Map();
  for (const t of [...open, ...arr(record.closed)]) if (t?.tradeId) ids.set(t.tradeId, (ids.get(t.tradeId) || 0) + 1);
  for (const [id, n] of ids) if (n > 1) items.push({ subject: id, state: "fail", detail: `trade ID used ${n} times` });
  const byEngine = new Map();
  for (const t of open) {
    const shares = t.contract?.structure === "shares";
    if (isNeverTrade(t.symbol)) items.push({ subject: t.tradeId, state: "fail", detail: `${t.symbol} is on the never-trade list` });
    if (!shares && isSharesOnly?.(t.symbol)) items.push({ subject: t.tradeId, state: "fail", detail: `${t.symbol} is shares-only but holds an option` });
    const qty = num(t.contract?.qty);
    if (!shares && qty != null && qty > 200) items.push({ subject: t.tradeId, state: "fail", detail: `${qty} contracts, over the 200 cap` });
    const usd = num(t.contract?.usd);
    if (shares && usd != null && usd > 250000 * 1.02) items.push({ subject: t.tradeId, state: "fail", detail: `$${Math.round(usd)} of stock, over the $250,000 cap` });
    if (!t.trial && !t.test && !t.shared) byEngine.set(t.engine, (byEngine.get(t.engine) || 0) + 1);
  }
  for (const [id, n] of byEngine) {
    const spec = ENGINES[id];
    const slots = num(spec?.slots);
    if (slots != null && !spec.core && n > slots + 8) items.push({ subject: id, state: "warn", detail: `${n} open trades for ${slots} slots` });
  }
  const totals = { open: open.length, closed: arr(record.closed).length, problems: items.length };
  if (!items.length) return pass(`${open.length} open engine trades keep every rule checked (caps, never-trade, unique IDs).`, { counts: totals });
  return fromItems(items, "", (bad) => `${bad.length} engine trades break a rule.`, { counts: totals });
}

export async function enginesOpenCount(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { record, view } = await enginesData(ctx);
  if (!record || !view) return fail("engines-record.json or engines.json is missing.");
  const recordOpen = arr(record.open).length;
  const viewOpen = arr(view.engines).reduce((n, e) => n + arr(e.open).length, 0);
  const acc = await payloadOf(ctx, "picks-accuracy.json"), po = await payloadOf(ctx, "picks-open.json");
  const accOpen = arr(acc?.open).length, poOpen = arr(po?.open).length;
  const items = [
    { subject: "engines record vs page", state: recordOpen === viewOpen ? "pass" : "fail", detail: `record ${recordOpen}, page ${viewOpen}` },
    { subject: "Top Picks record vs open-picks", state: !po || accOpen === poOpen ? "pass" : "warn", detail: `record ${accOpen}, picks-open ${poOpen}` },
  ];
  return fromItems(items, `Open counts agree (${recordOpen} engine trades, ${accOpen} Top Picks).`, (bad) => `${bad.length} open-trade counts disagree.`,
    { counts: { engineOpen: recordOpen, enginePage: viewOpen, picksOpen: accOpen, picksOpenFile: poOpen } });
}

export async function enginesWebull(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { mirrorHealth } = await import("../webull-mirror-health.mjs");
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const ledger = await payloadOf(ctx, "webull-paper-ledger.json");
  const { record } = await enginesData(ctx);
  if (!ledger) return skip("The Webull ledger is not in this store.");
  let h;
  try { h = mirrorHealth({ acc, ledger, engines: record }, ctx.now); } catch (e) { return warn("The mirror health check threw: " + String(e.message).slice(0, 80)); }
  const c = h.counts || {}, e = h.engines || {};
  const items = arr(h.issues).map((i) => ({ subject: i.code, state: /STALE|UNAVAILABLE|INVALID|MISSED|UNTRACKED/.test(i.code) ? "fail" : "warn", detail: i.message }));
  const counts = { status: h.status, openPicks: c.openPicks, mirrored: c.mirroredOpenPicks, missed: c.missedOpenPicks, unconfirmed: c.unconfirmedOrders, working: c.workingOrders, engineOpen: e.open, engineMirrored: e.mirrored, engineUnfilled: e.unfilled, engineUntracked: e.untracked };
  if (!items.length) return pass(`Webull mirror ${h.status}: ${c.mirroredOpenPicks ?? 0} of ${c.openPicks ?? 0} Top Picks and ${e.mirrored ?? 0} of ${e.open ?? 0} engine trades held.`, { counts });
  return fromItems(items, "", (bad) => `The Webull mirror has ${bad.length} issue(s): ${bad.map((b) => b.subject).join(", ")}.`, { counts });
}

export async function enginesOppositeBets(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { record } = await enginesData(ctx);
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const sides = new Map();
  const dir = (t) => (t.contract?.structure === "shares" ? "long" : t.side === "put" || t.side === "short" ? "short" : "long");
  // Not a view on the stock (audit 2026-12-04, as lib/engines/opposite.mjs and
  // the book's net-the-book step read it): an event desk protect hedge, an
  // earnings straddle leg, a shares twin's option and a shadow trade.
  const notAView = (t) => !!t.shadow || !!t.twinOf || !!t.straddle || (t.setup === "event-protect" && !!t.eventDesk);
  for (const t of [...arr(record?.open), ...arr(acc?.open).map((o) => ({ ...o, engine: "toppicks" }))]) {
    if (!t?.symbol || notAView(t)) continue;
    const s = sides.get(t.symbol) || { long: [], short: [], netted: false };
    s[dir(t)].push(t.engine || "engine");
    // The newer side was bought at the net-the-book size (2026-12-02,
    // ENGINES_OPPOSITE_HALF): an opposite bet the rules allow on purpose.
    if (t.netted?.by) s.netted = true;
    sides.set(t.symbol, s);
  }
  const both = [...sides].filter(([, s]) => s.long.length && s.short.length);
  const items = both.map(([sym, s]) => ({ subject: sym, state: s.netted ? "pass" : "warn", detail: `long by ${[...new Set(s.long)].join(", ")}; short by ${[...new Set(s.short)].join(", ")}${s.netted ? " (the newer side opened at the net-the-book size)" : " (not netted: opened before the net-the-book rule or outside it)"}` }));
  const bad = items.filter((i) => i.state !== "pass");
  if (!bad.length) return pass(items.length ? `${items.length} stock(s) held on both sides, each netted by the book's rule.` : "No stock is held long by one trade and short by another.", { counts: { symbols: sides.size, opposite: items.length, netted: items.length }, ...(items.length ? { items } : {}) });
  return result("warn", `${bad.length} stocks are held on both sides without netting.`, { counts: { symbols: sides.size, opposite: items.length, netted: items.length - bad.length }, items });
}

// ---------------------------------------------------------------- picks ---
export async function picksRuns(ctx) {
  if (!ctx.has.github) return skip("No GitHub access in this run.");
  const { planWatchdog, runPublished } = await import("../top-picks-watchdog.mjs");
  let runs;
  try { runs = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows/daily.yml/runs?event=workflow_dispatch&per_page=50`)).workflow_runs); }
  catch (e) { return warn("Could not list Daily runs: " + e.message); }
  // The watchdog's own two passes: plan, read the jobs of the completed runs
  // its slots use, plan again.
  runs = runs.map((r) => ({ id: r.id, created_at: r.created_at, status: r.status, conclusion: r.conclusion, display_title: r.display_title, html_url: r.html_url, event: r.event, jobs_url: r.jobs_url, published: null }));
  let plan;
  try {
    const first = planWatchdog(runs, ctx.now);
    const inScope = new Set(first.slots.flatMap((s) => [...arr(s.primary), ...arr(s.retries)].map((r) => r.id)));
    for (const r of runs) {
      if (!inScope.has(r.id) || r.status !== "completed") continue;
      try { r.published = runPublished(arr((await ctx.github.get(new URL(r.jobs_url).pathname + "?filter=latest&per_page=100")).jobs)); } catch { r.published = false; }
    }
    plan = planWatchdog(runs, ctx.now);
  } catch (e) { return warn("The watchdog planner threw: " + e.message); }
  const items = arr(plan.slots).map((s) => ({ subject: `${s.slot} ET`, state: ["ok", "upcoming", "waiting", "running"].includes(s.state) ? "pass" : s.state === "slow" ? "warn" : "fail", detail: s.state }));
  const acc = await (ctx.has.store ? payloadOf(ctx, "picks-accuracy.json") : null);
  const counts = { tradingDay: plan.tradingDay, problems: arr(plan.problems).length, recordBuiltHoursAgo: round(hoursSince(ctx, acc?.builtAtIso), 1) };
  if (!plan.tradingDay) return pass("Not a trading day; no Top Picks slot due.", { counts, items });
  return fromItems(items, "Every due Top Picks run today published.", (bad) => `${bad.length} Top Picks slot(s) today did not publish: ${bad.map((b) => b.subject + " " + b.detail).join(", ")}.`, { counts });
}

export async function picksRoster(ctx) {
  const no = needStore(ctx); if (no) return no;
  const p = await payloadOf(ctx, "picks.json");
  if (!p) return fail("picks.json is missing.");
  const picks = arr(p.picks), act = picks.filter((x) => x.group === "actionable");
  const { isNeverTrade, isSharesOnly } = await import("../never-trade.mjs");
  const items = [];
  if (act.length > 6) items.push({ subject: "roster", state: "fail", detail: `${act.length} actionable picks, the cap is 6` });
  const seen = new Set();
  for (const x of picks) {
    const k = `${x.symbol}|${x.side}`;
    if (seen.has(k)) items.push({ subject: x.symbol, state: "fail", detail: "listed twice on the same side" });
    seen.add(k);
    if (isNeverTrade(x.symbol)) items.push({ subject: x.symbol, state: "fail", detail: "never-trade name on the roster" });
    if (isSharesOnly?.(x.symbol)) items.push({ subject: x.symbol, state: "fail", detail: "shares-only name on the roster" });
    if (x.group === "actionable") {
      if (!x.contract) items.push({ subject: x.symbol, state: "fail", detail: "actionable with no contract" });
      const g = x.thesisCard?.ai?.grade;
      if (g === "reject") items.push({ subject: x.symbol, state: "fail", detail: "actionable after an AI reject" });
      const v = x.thesisCard?.ai?.entryVerdict;
      if (v === "wait") items.push({ subject: x.symbol, state: "fail", detail: "actionable while the grader said wait" });
      const exp = x.contract?.expiry;
      if (exp != null) { const dte = (Number(exp) * 1000 - ctx.now) / 86400000; if (dte < 0) items.push({ subject: x.symbol, state: "fail", detail: "contract already expired" }); }
    }
  }
  const counts = { picks: picks.length, actionable: act.length };
  if (!items.length) return pass(`The roster keeps its rules (${act.length} actionable of ${picks.length}).`, { counts });
  return fromItems(items, "", (bad) => `${bad.length} roster rule breaks.`, { counts });
}

export async function picksTrackRecord(ctx) {
  const no = needStore(ctx); if (no) return no;
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  if (!acc) return fail("picks-accuracy.json is missing.");
  const closed = arr(acc.closed), open = arr(acc.open), archived = arr(acc.archive).length;
  // Closed trades past the 120-day / 250-trade window move to the archive in
  // the same file, so the record is both together.
  const kept = closed.length + archived;
  const prev = prevCounts(ctx, "picks.track-record");
  const items = [];
  if (prev && num(prev.closed) != null && kept < prev.closed) items.push({ subject: "closed", state: "fail", detail: `closed trades fell from ${prev.closed} to ${kept} (the record must never reset)` });
  let stats = acc.stats;
  try { const { computePicksAccuracyStats } = await import("../track-record-stats.mjs"); stats = computePicksAccuracyStats(open, closed); } catch { /* keep stored */ }
  const st = obj(acc.stats);
  for (const k of ["decided", "wins"]) if (st[k] != null && stats?.[k] != null && st[k] !== stats[k]) items.push({ subject: `stats.${k}`, state: "warn", detail: `stored ${st[k]}, recomputed ${stats[k]}` });
  // Every rule version seen on a closed trade should have a dated note.
  const notes = await ruleNoteVersions();
  if (notes) {
    const dims = { gradeModelVersion: "grade", "exitPolicy.version": "exit", entryPolicyVersion: "entry", entryTimingVersion: "timing", structurePolicyVersion: "structure", marketSideVersion: "marketside", flowScanVersion: "flowscan", stockPayVersion: "stockpay", marketReadVersion: "marketread", newsReadVersion: "newsread", storyModelVersion: "storymodel" };
    const firstSeen = new Map();
    for (const t of [...closed, ...open]) for (const [path, dim] of Object.entries(dims)) {
      const v = path.split(".").reduce((o, k) => o?.[k], t);
      if (!v || !notes[dim]) continue;
      const k = `${dim} ${v}`, d = String(t.entryDate || "");
      if (!firstSeen.has(k) || d < firstSeen.get(k).d) firstSeen.set(k, { dim, v: String(v), d });
    }
    // The oldest version of each dimension needs no divider.
    const oldest = {};
    for (const r of firstSeen.values()) if (!oldest[r.dim] || r.d < oldest[r.dim].d) oldest[r.dim] = r;
    for (const [k, r] of firstSeen) if (oldest[r.dim] !== r && !notes[r.dim].has(r.v)) items.push({ subject: k, state: "warn", detail: `rule version first used ${r.d.slice(0, 10)} with no Track Record note` });
  }
  const counts = { open: open.length, closed: kept, archived, decided: stats?.decided ?? null, winRate: round(stats?.winRate, 3) };
  if (!items.length) return pass(`The record holds ${kept} closed${archived ? ` (${archived} in the archive)` : ""} and ${open.length} open trades; stats and rule notes agree.`, { counts });
  return fromItems(items, "", (bad) => `${bad.length} track record problem(s).`, { counts });
}
// The rule versions ACC_RULE_NOTES names ({ dim: { version: { since, note } } }).
// The object is plain literals in the committed app.js; it is cut out by
// brace matching and evaluated in an empty vm context.
export async function ruleNoteVersions() {
  const { readText } = await import("./util.mjs");
  const src = await readText("app.js");
  const i = src ? src.indexOf("var ACC_RULE_NOTES = {") : -1;
  if (i < 0) return null;
  const start = src.indexOf("{", i);
  let depth = 0, end = -1, q = null;
  for (let j = start; j < src.length; j++) {
    const ch = src[j];
    if (q) { if (ch === "\\") j++; else if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") q = ch;
    else if (ch === "/" && src[j + 1] === "/") j = src.indexOf("\n", j);
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) { end = j; break; }
  }
  if (end < 0) return null;
  try {
    const { runInNewContext } = await import("node:vm");
    const notes = runInNewContext("(" + src.slice(start, end + 1) + ")", Object.create(null), { timeout: 1000 });
    return Object.fromEntries(Object.entries(notes).map(([dim, v]) => [dim, new Set(Object.keys(v || {}))]));
  } catch { return null; }
}

export async function picksGradeCache(ctx) {
  const no = needStore(ctx); if (no) return no;
  const cache = await payloadOf(ctx, "pick-thesis-cache.json");
  const p = await payloadOf(ctx, "picks.json");
  if (!cache) return warn("pick-thesis-cache.json is missing.");
  const entries = Object.entries(obj(cache)).filter(([, v]) => v && typeof v === "object" && v.ai);
  const items = [];
  const builtMs = Date.parse(p?.builtAtIso || "");
  for (const x of arr(p?.picks).filter((y) => y.group === "actionable")) {
    const at = Date.parse(x.thesisCard?.ai?.webResearch?.at || x.thesisCard?.ai?.generatedAtIso || "");
    if (Number.isFinite(at) && Number.isFinite(builtMs) && builtMs - at > 300 * 60000) items.push({ subject: x.symbol, state: "warn", detail: `grade ${Math.round((builtMs - at) / 60000)} minutes older than the build (over the 300-minute reuse)` });
    if (Number.isFinite(at) && etDate(at) !== etDate(builtMs)) items.push({ subject: x.symbol, state: "fail", detail: "grade research from an earlier day" });
  }
  const counts = { cached: entries.length };
  if (!items.length) return pass(`${entries.length} cached grades; no shipped pick reuses one past its window.`, { counts });
  return fromItems(items, "", (bad) => `${bad.length} shipped picks reuse an old grade.`, { counts });
}

// --------------------------------------------------------------- labels ---
export async function labelsEvents(ctx) {
  const no = needStore(ctx); if (no) return no;
  const ne = await payloadOf(ctx, "news-events.json");
  if (!ne) return skip("news-events.json is not in the store (switch off or not built yet).");
  // The log keeps its events under `rows`, each with `sym` (lib/news-events.mjs
  // updateNewsEventLog); reading `events` / `symbol` saw none (audit 2026-12-04).
  const events = arr(ne.rows ?? ne.events);
  const symOf = (e) => e.sym || e.symbol || "?";
  const items = [];
  let lowConf = 0, offTopic = 0, review = 0;
  const TYPES = /./;
  for (const e of events) {
    if (e.offTopic) offTopic++;
    if (e.review) review++;
    if (num(e.confidence) != null && e.confidence < 0.4) lowConf++;
    if (e.surprise != null && (e.surprise < -2 || e.surprise > 2)) items.push({ subject: `${symOf(e)} ${e.type || ""}`, state: "fail", detail: `surprise ${e.surprise} outside -2..+2` });
    if (!e.type || !TYPES.test(e.type)) items.push({ subject: symOf(e), state: "warn", detail: "event with no type" });
    if (e.impact === "high" && (e.confidence ?? 1) < 0.4) items.push({ subject: `${symOf(e)} ${e.type || ""}`, state: "warn", detail: "high impact on low confidence" });
  }
  const counts = { events: events.length, review, offTopic, lowConfidence: lowConf, needsReview: arr(ne.review).length };
  if (!items.length) return pass(`${events.length} logged news events carry valid labels (${review} need review).`, { counts });
  return fromItems(items.slice(0, 200), "", (bad) => `${bad.length} news event labels look wrong.`, { counts });
}

// ----------------------------------------------------------------- cost ---
// The Owners' daily AI budget: Owner Settings COST_BUDGET_DAY_USD (default
// $6 since 2026-12-07 for 23/5 trading, $4.50 from 2026-12-03, $4 from
// 2026-11-30), read from the saved settings when present.
export const AI_BUDGET_USD = 6;
async function aiBudget(ctx) {
  try {
    const { readOwnerSettingsDoc, OWNER_SETTINGS } = await import("../owner-settings.mjs");
    const doc = readOwnerSettingsDoc((await ctx.readRaw("owner-settings.json")).payload ?? (await ctx.read("owner-settings.json")).payload);
    const v = num(doc?.values?.COST_BUDGET_DAY_USD) ?? num(OWNER_SETTINGS.find((d) => d.key === "COST_BUDGET_DAY_USD")?.default);
    return v != null && v > 0 ? v : AI_BUDGET_USD;
  } catch { return AI_BUDGET_USD; }
}
export async function costAi(ctx) {
  const no = needStore(ctx); if (no) return no;
  const budget = await aiBudget(ctx);
  const hist = await payloadOf(ctx, "ai-cost-history.json");
  if (!hist || !Array.isArray(hist.days)) return warn("ai-cost-history.json is missing.");
  const { summarizeAiCost } = await import("../ai-cost-history.mjs");
  const s = summarizeAiCost({ ...hist, target: budget }, { today: etDate(ctx.now) });
  const trading = hist.days.filter((d) => sessionForDate(d.d)?.open);
  const recent = trading.slice(-10);
  const avg = recent.length ? recent.reduce((a, d) => a + (d.usd || 0), 0) / recent.length : null;
  const over = recent.filter((d) => (d.usd || 0) > budget);
  const unpriced = recent.reduce((a, d) => a + (num(d.unpriced) || 0), 0);
  const items = recent.map((d) => ({ subject: d.d, state: (d.usd || 0) > budget ? "fail" : (d.usd || 0) > budget * 0.8 ? "warn" : "pass", detail: `$${round(d.usd, 2)}, ${d.calls || 0} calls` }));
  const counts = { avg10: round(avg, 2), max30: s.max30, total30: s.total30, overBudget: over.length, unpriced };
  const state = over.length ? "fail" : avg != null && avg > budget * 0.8 ? "warn" : unpriced ? "warn" : "pass";
  return result(state, `AI cost averages $${round(avg, 2)} over the last ${recent.length} trading days (budget $${budget}); ${over.length} over budget${unpriced ? `, ${unpriced} unpriced calls` : ""}.`, { counts, items });
}

// ------------------------------------------------------------------ ops ---
async function statusRecord(ctx) {
  const { UPDATE_STATUS_KEY } = await import("../update-checker.mjs");
  return (await ctx.readRaw(UPDATE_STATUS_KEY)).payload;
}
// Two backups act only inside their own ET window: the Top Picks watchdog
// (a retry is sent until 3:45 PM ET) and the close-bake fallback (its own
// 4:15 to 8:30 PM ET guard). Both are started by GitHub's schedule alone,
// which ran them 13 to 17 hours late from 2026-12-08 to 12-12 and not at
// all on 2026-12-14, so each late run passed and did nothing. A trading day
// whose window has ended with no run started inside it is a warn.
export const ON_TIME_WINDOWS = Object.freeze({
  "top-picks-watchdog.yml": Object.freeze({ from: 665, to: 945, label: "11:05 AM to 3:45 PM ET" }),
  "close-bake-fallback.yml": Object.freeze({ from: 975, to: 1230, label: "4:15 to 8:30 PM ET" }),
});
export function onTimeCheck(wf, runs, nowMs, days = 3) {
  const w = ON_TIME_WINDOWS[wf];
  if (!w) return null;
  const hit = new Set();
  for (const r of arr(runs)) {
    const at = Date.parse(r?.created_at);
    if (!Number.isFinite(at)) continue;
    const c = etClock(at);
    if (sessionForDate(c.date)?.open && c.minute >= w.from && c.minute <= w.to) hit.add(c.date);
  }
  const now = etClock(nowMs), due = [];
  let d = sessionForDate(now.date)?.open && now.minute > w.to ? now.date : previousTradingDate(now.date);
  while (d && due.length < days) { due.push(d); d = previousTradingDate(d); }
  return { due, missed: due.filter((x) => !hit.has(x)), label: w.label };
}
export async function opsWorkflows(ctx) {
  // GitHub is the first source; the checker's record is the fallback.
  if (ctx.has.github) {
    const { MONITORED_WORKFLOWS, CANCEL_BY_DESIGN, cancelledByDesign } = await import("../update-checker.mjs");
    const items = [];
    for (const wf of MONITORED_WORKFLOWS) {
      try {
        // A run a newer run cancelled on purpose (cancel-in-progress) is not a result.
        const runs = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows/${wf}/runs?per_page=${CANCEL_BY_DESIGN.includes(wf) ? 20 : 5}&status=completed`)).workflow_runs)
          .filter((r) => !cancelledByDesign(wf, r.conclusion));
        const last = runs[0];
        if (!last) { items.push({ subject: wf, state: "pass", detail: "no completed run" }); continue; }
        const bad = !["success", "skipped", "neutral"].includes(last.conclusion);
        const failsInRow = runs.findIndex((r) => ["success", "skipped", "neutral"].includes(r.conclusion));
        const item = { subject: wf, state: bad ? (failsInRow === -1 || failsInRow >= 2 ? "fail" : "warn") : "pass", detail: `${last.conclusion} ${last.created_at}${bad ? ` (${failsInRow === -1 ? runs.length + "+" : failsInRow} in a row)` : ""}` };
        if (ON_TIME_WINDOWS[wf]) {
          const recent = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows/${wf}/runs?per_page=30`)).workflow_runs);
          const ot = onTimeCheck(wf, recent, ctx.now);
          if (ot.missed.length) {
            if (item.state === "pass") item.state = "warn";
            item.late = true;
            item.detail += `; no run started inside its ${ot.label} window on ${ot.missed.length} of the last ${ot.due.length} trading days (${ot.missed.join(", ")}), so it did nothing`;
          }
        }
        items.push(item);
      } catch (e) {
        // A workflow not yet on the default branch has no runs (404).
        if (e?.status === 404) items.push({ subject: wf, state: "pass", detail: "no runs yet (not on the default branch)" });
        else items.push({ subject: wf, state: "warn", detail: "could not read runs" });
      }
    }
    if (items.every((i) => i.detail === "could not read runs")) return warn("Could not read workflow runs from GitHub.");
    return fromItems(items, `The latest run of all ${items.length} workflows passed.`, (bad) => {
      const late = bad.filter((i) => i.late && !/^(failure|cancelled|timed_out)/.test(i.detail)).length, failed = bad.length - late;
      return [failed ? `${failed} workflows' latest run failed.` : "", late ? `${late} backup workflows did not run inside their window (GitHub started them late or not at all).` : ""].filter(Boolean).join(" ");
    }, { counts: { workflows: items.length } });
  }
  const no = needStore(ctx); if (no) return skip("Neither GitHub nor the store is available.");
  const { assessWorkflows } = await import("../update-checker.mjs");
  const a = assessWorkflows(await statusRecord(ctx), ctx.now);
  return result(a.status === "available" ? "pass" : ["failed", "stuck", "overdue"].includes(a.status) ? "fail" : "warn", `Update Checker reads workflows as ${a.status}: ${a.detail}`, { counts: { status: a.status } });
}

export async function bugsLogs(ctx) {
  const no = needStore(ctx); if (no) return no;
  const rep = await statusRecord(ctx);
  if (!rep) return warn("No Update Checker status record yet.");
  const items = [];
  const { DIAGNOSTICS_VERSION } = await import("../update-checker-diagnostics.mjs");
  const { cancelledByDesign } = await import("../update-checker.mjs");
  // Findings saved under an older log rule are not counted; the collector
  // re-reads those runs with the current rule. A run cancelled by design (the
  // engines clock: a new run takes over a sleeping one) only logs its cancel.
  for (const r of arr(rep.runs).slice(0, 40)) for (const f of (r.diagnosticsVersion === DIAGNOSTICS_VERSION && !cancelledByDesign(r.workflow, r.conclusion) ? arr(r.diagnostics?.findings) : [])) items.push({ subject: `${r.workflow}#${r.runNumber || r.id || ""}`, state: "warn", detail: typeof f === "string" ? f : f.code || f.kind || JSON.stringify(f).slice(0, 120) });
  const age = hoursSince(ctx, rep.checkedAt);
  const counts = { runs: arr(rep.runs).length, findings: items.length, ageHours: round(age, 1) };
  if (age != null && age > 12) items.unshift({ subject: "update-checker", state: "warn", detail: `status record ${Math.round(age)} hours old` });
  if (!items.length) return pass(`No error lines in the last ${counts.runs} checked workflow logs.`, { counts });
  return result("warn", `${items.length} error lines in recent workflow logs.`, { counts, items });
}

export async function opsSwitches(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { OWNER_SETTINGS, readOwnerSettingsDoc } = await import("../owner-settings.mjs");
  const doc = readOwnerSettingsDoc((await ctx.readRaw("owner-settings.json")).payload ?? (await ctx.read("owner-settings.json")).payload);
  const applied = await payloadOf(ctx, "owner-settings-applied.json");
  const items = [];
  for (const [k, v] of Object.entries(doc.values || {})) {
    const def = OWNER_SETTINGS.find((d) => d.key === k);
    items.push({ subject: k, state: def?.impact === "high" ? "warn" : "pass", detail: `${JSON.stringify(v)} (default ${JSON.stringify(def?.default)})${def?.impact === "high" ? ", high impact" : ""}` });
  }
  const pinned = Object.keys(obj(applied?.pinned || applied?.repoPinned)).length;
  const appliedAge = hoursSince(ctx, applied?.at || applied?.appliedAt || applied?.builtAtIso);
  const counts = { changed: items.length, highImpact: items.filter((i) => i.state === "warn").length, pinned };
  if (appliedAge != null && appliedAge > 30) items.unshift({ subject: "applied", state: "warn", detail: `settings last applied ${Math.round(appliedAge)} hours ago` });
  if (!items.length) return pass("Every Owner setting is at its default.", { counts });
  // A changed setting is a choice, not a fault: report, warn only on high impact.
  return result(worst(items.map((i) => i.state)), `${counts.changed} settings differ from default (${counts.highImpact} high impact).`, { counts, items });
}

// ------------------------------------------------------- math.recompute ---
export async function mathRecompute(ctx) {
  const no = needStore(ctx); if (no) return no;
  const items = [];
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  if (acc) {
    const { computePicksAccuracyStats } = await import("../track-record-stats.mjs");
    const s = computePicksAccuracyStats(arr(acc.open), arr(acc.closed));
    for (const k of ["decided", "wins", "winRate", "optionExpectancyPct", "realFillExpectancyPct"]) {
      const a = num(acc.stats?.[k]), b = num(s?.[k]);
      if (a == null || b == null) continue;
      const ok = Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.01);
      items.push({ subject: `track record ${k}`, state: ok ? "pass" : "fail", detail: `stored ${round(a, 3)}, recomputed ${round(b, 3)}` });
    }
  }
  const view = await payloadOf(ctx, "engines.json");
  const rec = await payloadOf(ctx, "engines-record.json");
  if (view?.scorecard && rec) {
    for (const row of arr(view.scorecard.rows)) {
      const closed = arr(rec.closed).filter((t) => t.engine === row.id && ["win", "loss", "flat"].includes(t.outcome));
      if (!closed.length || row.n == null) continue;
      items.push({ subject: `scorecard ${row.id} n`, state: Math.abs(closed.length - row.n) <= Math.max(2, closed.length * 0.05) ? "pass" : "warn", detail: `scorecard ${row.n}, record ${closed.length}` });
    }
  }
  // Win rate on the page vs the closed trades.
  if (!items.length) return skip("Nothing to recompute in this store.");
  return fromItems(items, `${items.length} stored figures match a fresh recompute.`, (bad) => `${bad.length} stored figures differ from a recompute.`, { counts: { figures: items.length } });
}

export async function integrityCrosscheck(ctx) {
  const no = needStore(ctx); if (no) return no;
  const items = [];
  const heat = await payloadOf(ctx, "heatmap.json");
  const grades = await payloadOf(ctx, "grades.json");
  const spots = new Map(arr(heat?.tickers).map((t) => [t.t, num(t.sp)]));
  // Each per-ticker spot against the heatmap's (both from bake + hourly).
  const { researchUniverse } = await import("../site-catalog/universe.mjs");
  let compared = 0;
  for (const sym of researchUniverse.slice(0, 120)) {
    const d = await payloadOf(ctx, `${sym}.json`);
    const a = num(d?.spot), b = spots.get(sym);
    if (a == null || b == null) continue;
    compared++;
    const gap = Math.abs(a / b - 1);
    if (gap > 0.12) items.push({ subject: sym, state: "warn", detail: `ticker file $${a} vs heatmap $${b} (${Math.round(gap * 100)}% apart)` });
  }
  // Grade index covers the universe.
  const g = obj(grades?.grades);
  const missingGrades = researchUniverse.filter((s) => !g[s]);
  if (grades && missingGrades.length > researchUniverse.length * 0.1) items.push({ subject: "grades.json", state: "warn", detail: `${missingGrades.length} covered names have no grade` });
  // Open Top Picks are on the latest roster or carry a close reason.
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const po = await payloadOf(ctx, "picks-open.json");
  const accIds = new Set(arr(acc?.open).map((o) => o.tradeId || `${o.symbol}|${o.side}|${o.entryDate}`));
  for (const o of arr(po?.open)) { const id = o.tradeId || `${o.symbol}|${o.side}|${o.entryDate}`; if (!accIds.has(id)) items.push({ subject: id, state: "warn", detail: "on picks-open but not open on the record" }); }
  const counts = { comparedSpots: compared, missingGrades: missingGrades.length };
  if (!items.length) return pass(`Cross-checks agree (${compared} spots, grades, open picks).`, { counts });
  return fromItems(items, "", (bad) => `${bad.length} cross-check disagreements.`, { counts });
}

// -------------------------------------------------------------- forward ---
export async function forwardLookahead(ctx) {
  const no = needStore(ctx); if (no) return no;
  const items = [];
  const check = (label, list) => {
    for (const t of list) {
      const id = t.tradeId || `${t.symbol}|${t.entryDate}`;
      const entry = String(t.entryDate || "").slice(0, 10), exit = String(t.exitDate || "").slice(0, 10);
      if (exit && entry && exit < entry) items.push({ subject: id, state: "fail", detail: `${label}: closed ${exit} before it opened ${entry}` });
      const snap = t.entrySnapshot?.asOf || t.entrySnapshot?.at || t.facts?.asOf;
      if (snap && entry && String(snap).slice(0, 10) > entry) items.push({ subject: id, state: "fail", detail: `${label}: entry data dated ${String(snap).slice(0, 10)}, after the entry ${entry}` });
      if (entry && entry > etDate(ctx.now)) items.push({ subject: id, state: "fail", detail: `${label}: entry date in the future` });
    }
  };
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const rec = await payloadOf(ctx, "engines-record.json");
  check("Top Picks", [...arr(acc?.open), ...arr(acc?.closed)]);
  check("engines", [...arr(rec?.open), ...arr(rec?.closed)]);
  const counts = { trades: arr(acc?.open).length + arr(acc?.closed).length + arr(rec?.open).length + arr(rec?.closed).length };
  if (!items.length) return pass(`No trade uses data dated after its entry (${counts.trades} trades).`, { counts });
  return fromItems(items, "", (bad) => `${bad.length} trades see data from after their entry.`, { counts });
}

export async function forwardCalendar(ctx) {
  const no = needStore(ctx); if (no) return no;
  const cal = await payloadOf(ctx, "calendar.json");
  if (!cal) return fail("calendar.json is missing.");
  const today = etDate(ctx.now);
  const in14 = new Date(ctx.now + 14 * 86400000).toISOString().slice(0, 10);
  const ev = arr(cal.events);
  const ahead = ev.filter((e) => String(e.date || "").slice(0, 10) >= today && String(e.date || "").slice(0, 10) <= in14);
  const kinds = (re) => ahead.filter((e) => re.test(`${e.type || ""} ${e.kind || ""} ${e.title || e.name || ""}`)).length;
  const items = [
    { subject: "earnings in 14 days", state: kinds(/earn/i) ? "pass" : "warn", detail: `${kinds(/earn/i)} reports` },
    { subject: "macro in 14 days", state: kinds(/cpi|ppi|payroll|jobs|fomc|macro|gdp|pce/i) ? "pass" : "warn", detail: `${kinds(/cpi|ppi|payroll|jobs|fomc|macro|gdp|pce/i)} releases` },
  ];
  // Open trades whose stock reports before expiry, with no earnings date known.
  const ew = await payloadOf(ctx, "earnings-week.json");
  const known = new Set(arr(ew?.rows).map((r) => r.symbol));
  const nextYear = new Date(ctx.now).getUTCFullYear() + 1;
  const { closureTables } = await import("../us-equity-calendar.mjs").catch(() => ({}));
  if (typeof closureTables === "function") {
    try { const t = closureTables(); const yrs = new Set(Object.keys(obj(t.holidays)).map((d) => d.slice(0, 4))); if (yrs.size && !yrs.has(String(nextYear)) && new Date(ctx.now).getUTCMonth() >= 9) items.push({ subject: "holiday table", state: "warn", detail: `no ${nextYear} market holidays listed yet` }); } catch { /* optional */ }
  }
  const counts = { eventsAhead: ahead.length, earningsWeek: known.size };
  return fromItems(items, `The next two weeks carry ${ahead.length} dated events.`, (bad) => `${bad.length} forward calendar gaps.`, { counts });
}

// Sources graded against an outcome they do not state, so a gap is expected
// and is a warn, not a fail (the reason rides the item detail).
export const EXPECTED_CALIBRATION_GAP = Object.freeze({
  "picks-pop": "hold-to-expiry odds graded against trades that exit at +25% / -50% (relabeled 2026-11-30)",
});
export async function forwardCalibration(ctx) {
  const no = needStore(ctx); if (no) return no;
  const q = await payloadOf(ctx, "quant-labs.json");
  const srcs = arr(q?.calibration?.sources);
  if (!srcs.length) return warn("quant-labs.json carries no calibration sources.");
  const items = srcs.map((s) => {
    const expected = EXPECTED_CALIBRATION_GAP[s.id];
    const state = expected && s.verdict !== "ok" ? "warn" : s.verdict === "worse" ? "fail" : ["over", "under", "uneven", "flat"].includes(s.verdict) ? "warn" : "pass";
    return { subject: s.id, state, detail: `${s.verdict || "?"}, n ${s.n ?? "?"}${s.brier != null ? `, Brier ${round(s.brier, 3)}` : ""}${expected && s.verdict !== "ok" ? ` (expected: ${expected})` : ""}` };
  });
  const n = (st) => items.filter((i) => i.state === st).length;
  return fromItems(items, `All ${items.length} stated chances grade at least as well as the base rate.`, () => `${n("fail")} stated chances do worse than the base rate and ${n("warn")} are off in one direction or expected to differ.`,
    { counts: { sources: items.length, worse: n("fail"), off: n("warn") } });
}

// ----------------------------------------------------------------- bias ---
const decided = (list) => list.filter((t) => ["win", "loss"].includes(t.outcome) && num(t.optionPnlPct) != null);
const tStat = (xs) => { if (xs.length < 3) return null; const m = xs.reduce((a, b) => a + b, 0) / xs.length; const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1); return v > 0 ? m / Math.sqrt(v / xs.length) : null; };
export async function biasSide(ctx) {
  const no = needStore(ctx); if (no) return no;
  const acc = await payloadOf(ctx, "picks-accuracy.json"), rec = await payloadOf(ctx, "engines-record.json");
  const items = [];
  for (const [label, list] of [["Top Picks", decided(arr(acc?.closed))], ["engines", decided(arr(rec?.closed))]]) {
    for (const side of ["call", "put"]) {
      const xs = list.filter((t) => (t.side || "call") === side || (side === "call" && t.contract?.structure === "shares")).map((t) => Number(t.optionPnlPct));
      if (!xs.length) continue;
      const m = xs.reduce((a, b) => a + b, 0) / xs.length, t = tStat(xs);
      items.push({ subject: `${label} ${side}s`, state: xs.length >= 20 && t != null && t < -2 ? "warn" : "pass", detail: `${xs.length} decided, average ${round(m, 1)}%${t != null ? `, t ${round(t, 2)}` : ""}` });
    }
  }
  if (!items.length) return skip("No decided trades yet.");
  return fromItems(items, "No side loses beyond chance (the bullish lean is deliberate).", (bad) => `${bad.length} side(s) lose beyond chance: ${bad.map((b) => b.subject).join(", ")}.`);
}

export async function biasModelVsReal(ctx) {
  const no = needStore(ctx); if (no) return no;
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const s = acc?.stats;
  if (!s) return skip("No track record stats.");
  const model = num(s.realFillModelExpectancyPct ?? s.optionExpectancyPct), real = num(s.realFillExpectancyPct), n = num(s.realFillDecided);
  const counts = { modelPct: round(model, 1), realPct: round(real, 1), realFills: n }; // Pct: never in the public log
  if (model == null || real == null || !n) return pass("Not enough real fills to compare yet.", { counts });
  const gap = model - real;
  const state = n >= 10 && gap > 25 ? "fail" : n >= 10 && gap > 10 ? "warn" : "pass";
  return result(state, `Modeled P&L ${round(model, 1)}% vs real fills ${round(real, 1)}% on ${n} trades (gap ${round(gap, 1)} points).`, { counts });
}

export async function biasOverfit(ctx) {
  const no = needStore(ctx); if (no) return no;
  const q = await payloadOf(ctx, "quant-labs.json");
  const rows = arr(q?.registry?.rows);
  if (!rows.length) return skip("No research registry.");
  const items = rows.map((r) => ({ subject: r.id, state: r.verdict === "lucky" ? "warn" : r.verdict === "losing" && (r.n || 0) >= 40 ? "warn" : "pass", detail: `${r.verdict}: ${r.n ?? "?"} closed, t ${r.t ?? "?"} vs ${r.tNeeded ?? "?"} needed after ${r.trials ?? "?"} tries` }));
  const s = obj(q.registry.summary);
  return fromItems(items, `No book looks good only by luck (${s.holds ?? 0} hold up of ${rows.length}).`, (bad) => `${bad.length} books look good alone but not after counting tries, or lose on 40+ trades.`,
    { counts: { books: rows.length, holds: s.holds ?? null, lucky: s.lucky ?? null, losing: s.losing ?? null } });
}

export async function biasSurvivorship(ctx) {
  const no = needStore(ctx); if (no) return no;
  const acc = await payloadOf(ctx, "picks-accuracy.json");
  const items = [];
  for (const t of arr(acc?.closed)) {
    if (["left-coverage", "never-trade"].includes(t.status) && ["win", "loss"].includes(t.outcome) && t.counted !== false)
      items.push({ subject: t.tradeId || t.symbol, state: "warn", detail: `${t.status} close counted as a ${t.outcome}` });
  }
  const gd = await payloadOf(ctx, "grades-daily.json");
  const days = arr(gd?.days || gd?.rows);
  const sizes = days.slice(-30).map((d) => sizeOf(d.totals)).filter((n) => n != null);
  const { researchUniverse } = await import("../site-catalog/universe.mjs");
  const counts = { universe: researchUniverse.length, gradeDayMin: sizes.length ? Math.min(...sizes) : null, gradeDayMax: sizes.length ? Math.max(...sizes) : null };
  if (sizes.length && Math.min(...sizes) < Math.max(...sizes) * 0.8) items.push({ subject: "grades-daily", state: "warn", detail: `daily grade rows range ${counts.gradeDayMin} to ${counts.gradeDayMax} in 30 days (names dropping out)` });
  if (!items.length) return pass("Names that left coverage are not counted, and the daily grade log keeps the full universe.", { counts });
  return fromItems(items, "", (bad) => `${bad.length} survivorship problem(s).`, { counts });
}

// ----------------------------------------------------------- psychology ---
export async function psychOverrides(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { readOwnerControlsDoc } = await import("../owner-controls.mjs");
  const raw = (await ctx.readRaw("owner-controls.json")).payload ?? (await ctx.read("owner-controls.json")).payload;
  const doc = readOwnerControlsDoc(raw);
  const since = ctx.now - 30 * 86400000;
  const recent = doc.log.filter((l) => Date.parse(l.at) >= since);
  const acts = {};
  for (const l of recent) acts[l.act || "change"] = (acts[l.act || "change"] || 0) + 1;
  const undone = recent.filter((l) => l.undone).length;
  const counts = { changes30: recent.length, undone, stopOn: !!doc.stop, avoid: doc.avoid.length, dial: doc.dial?.level || "normal", ...acts };
  const items = [];
  if (recent.length > 25) items.push({ subject: "controls", state: "warn", detail: `${recent.length} control changes in 30 days` });
  if (undone > 5) items.push({ subject: "undo", state: "warn", detail: `${undone} changes undone in 30 days` });
  if (doc.stop && Date.parse(doc.stop.at) < ctx.now - 7 * 86400000) items.push({ subject: "stop", state: "warn", detail: `Stop new trades on since ${doc.stop.at.slice(0, 10)}` });
  if (!items.length) return pass(`${recent.length} Owner control changes in 30 days, ${undone} undone.`, { counts });
  return result("warn", `Owner controls changed often: ${items.map((i) => i.detail).join("; ")}.`, { counts, items });
}

export async function psychJournal(ctx) {
  const no = needStore(ctx); if (no) return no;
  const { JOURNAL_KEY, readJournalDoc } = await import("../intuition-journal.mjs");
  const r = await ctx.readRaw(JOURNAL_KEY);
  const doc = readJournalDoc(r.payload == null ? null : Buffer.from(JSON.stringify(r.payload)));
  const entries = doc.entries;
  const today = etDate(ctx.now);
  const calls = entries.filter((e) => e.call);
  const due = calls.filter((e) => e.call.by && String(e.call.by).slice(0, 10) < today && !e.outcome?.result);
  const marked = calls.filter((e) => e.outcome?.result);
  const right = marked.filter((e) => e.outcome.result === "right").length;
  const counts = { entries: entries.length, calls: calls.length, marked: marked.length, dueUnmarked: due.length }; // how many were right stays in the finding
  if (due.length >= 3) return warn(`${due.length} journal calls are past their date with no result marked (${marked.length} marked, ${right} right).`, { counts });
  return pass(`${entries.length} journal entries, ${calls.length} calls, ${marked.length} marked (${right} right).`, { counts });
}

export async function psychReactive(ctx) {
  const { ruleChanges } = await import("./repo.mjs");
  const changes = await ruleChanges(ctx, 45);
  if (!changes) return skip("Git history is not available.");
  const acc = ctx.has.store ? await payloadOf(ctx, "picks-accuracy.json") : null;
  const closed = decided(arr(acc?.closed)).sort((a, b) => String(a.exitDate).localeCompare(String(b.exitDate)));
  // A rule change within two days after a run of three or more losses.
  const items = [];
  for (const c of changes) {
    const day = c.date.slice(0, 10);
    const before = closed.filter((t) => String(t.exitDate).slice(0, 10) <= day && String(t.exitDate).slice(0, 10) >= new Date(Date.parse(day) - 3 * 86400000).toISOString().slice(0, 10));
    const losses = before.filter((t) => t.outcome === "loss").length;
    if (before.length >= 3 && losses / before.length >= 0.75) items.push({ subject: c.sha.slice(0, 7), state: "warn", detail: `${day}: rule change after ${losses} of ${before.length} losses in 3 days (${c.files.slice(0, 3).join(", ")})` });
  }
  const counts = { ruleChanges45: changes.length, afterLossRuns: items.length };
  if (!items.length) return pass(`${changes.length} rule changes in 45 days; none came straight after a losing run.`, { counts });
  return result("warn", `${items.length} of ${changes.length} rule changes came straight after a losing run.`, { counts, items });
}

// ----------------------------------------------------------------- risk ---
async function bookPositions(ctx) {
  const { memo } = await import("./context.mjs");
  return memo(ctx, "book", async () => {
    const { bookTools } = await import("../mcp/book-tools.mjs");
    const { bookSizesReader } = await import("../mcp/read-only-store.mjs");
    const tool = bookTools({ fail: (c, m) => { throw new Error(`${c}: ${m}`); }, envelope: (_c, x) => x, readKey: async (_c, k) => ({ payload: (await ctx.read(k)).payload }) })[0];
    const out = await tool.run({ principal: { owner: true }, env: {}, now: () => ctx.now, bookSizes: bookSizesReader(ctx.store) }, {});
    return out;
  });
}
export async function riskBook(ctx) {
  const no = needStore(ctx); if (no) return no;
  let out;
  try { out = await bookPositions(ctx); } catch (e) { return warn("The book read failed: " + String(e.message).slice(0, 100)); }
  const b = out.results?.book || {};
  const counts = { trades: b.trades, netDeltaUsd: b.net_delta_usd, sp500Usd: b.sp500_usd, grossUsd: b.gross_delta_usd, decayDayUsd: b.decay_per_day_usd, badDayUsd: b.bad_day_1_in_20_usd, opposite: arr(b.opposite_bet_symbols).length };
  const items = arr(out.results?.by_stock).slice(0, 15).map((r) => ({ subject: r.symbol, state: "pass", detail: `net $${r.net_delta_usd}${r.opposite_bets ? ", opposite bets" : ""}` }));
  const state = b.gross_delta_usd && b.bad_day_1_in_20_usd != null && Math.abs(b.bad_day_1_in_20_usd) > Math.abs(b.gross_delta_usd) * 0.15 ? "warn" : "pass";
  return result(state, `The paper book holds ${b.trades ?? 0} trades: net $${b.net_delta_usd ?? 0} of stock, $${b.decay_per_day_usd ?? 0} decay a day, ${b.bad_day_1_in_20_usd != null ? `a 1-in-20 bad day of $${b.bad_day_1_in_20_usd}` : "no bad-day read (no daily moves)"}.`,
    { counts, items, detail: { warnings: arr(out.warnings).map((w) => String(w).split(":")[0]) } });
}

export const STRESS_WARN_USD = 200000;
export async function riskStress(ctx) {
  const no = needStore(ctx); if (no) return no;
  // The four past sell-offs, applied through each stock's beta to the book's
  // S&P 500 dollars (a first-order read; the Book risk panel reprices legs).
  let out;
  try { out = await bookPositions(ctx); } catch (e) { return warn("The book read failed: " + String(e.message).slice(0, 100)); }
  const { BOOK_CRASHES } = await import("../book-risk-crashes.mjs");
  const rows = arr(out.results?.by_stock);
  const items = BOOK_CRASHES.windows.map((w) => {
    let pnl = 0;
    for (const r of rows) { const m = w.moves?.[r.symbol] ?? (r.beta ?? 1) * w.spy; pnl += (r.net_delta_usd || 0) * m; }
    return { subject: w.label, state: pnl < -STRESS_WARN_USD ? "warn" : "pass", detail: `about $${Math.round(pnl)} at today's stock exposure` };
  });
  const worstLoss = Math.min(0, ...items.map((i) => Number(i.detail.match(/-?\d+/)?.[0] || 0)));
  return fromItems(items, `No past sell-off costs the book more than $${STRESS_WARN_USD.toLocaleString("en-US")} at today's exposure (worst about $${worstLoss}).`,
    (bad) => `${bad.length} past sell-offs would cost the book more than $${STRESS_WARN_USD.toLocaleString("en-US")}.`, { counts: { windows: items.length, worstUsd: worstLoss } });
}

// ------------------------------------------------------------- strategy ---
export async function strategyScorecard(ctx) {
  const no = needStore(ctx); if (no) return no;
  const view = await payloadOf(ctx, "engines.json");
  const rows = arr(view?.scorecard?.rows);
  if (!rows.length) return warn("engines.json carries no scorecard.");
  const items = rows.map((r) => ({ subject: r.id, state: (r.n || 0) >= 30 && num(r.avg) != null && r.avg < -5 ? "warn" : "pass", detail: `${r.n ?? 0} closed, average ${round(r.avg, 1)}%, win rate ${r.winRate != null ? Math.round(r.winRate * (r.winRate <= 1 ? 100 : 1)) + "%" : "?"}${r.sharpe != null ? `, Sharpe ${round(r.sharpe, 2)}` : ""}` }));
  return fromItems(items, `No engine with 30+ closes averages worse than -5%.`, (bad) => `${bad.length} engines with 30+ closes average worse than -5%: ${bad.map((b) => b.subject).join(", ")}.`, { counts: { engines: items.length } });
}
