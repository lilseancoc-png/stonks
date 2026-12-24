#!/usr/bin/env node
// News log (lib/news-log.mjs, docs/news-log.md): a step of the evening job in
// daily.yml. Adds the newest finished session to the log: story counts and
// reactions from the saved Alpaca stories, outlets from one free Google News
// search a stock. The first run also reads the saved stories back to their
// start, so each sector group has a past to be compared with. The 09:00 ET run
// makes up a session the evening run missed. No AI, $0. Report only.
//
// Reads the day files and its own record straight from the private store and
// the closes from the hydrated data/<SYM>.json. Writes only its raw record.
//
// Flags: --dry-run (no write), --no-web (no Google News, no VIX). The log
// prints counts only.
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { store } from "../lib/datastore.mjs";
import { etClock } from "../lib/us-equity-calendar.mjs";
import { newsDayKey, NEWS_ARCHIVE_START } from "../lib/alpaca/news.mjs";
import { seriesFromChains } from "../lib/grade-research.mjs";
import { parseNewsRss } from "../lib/news-rss.mjs";
import {
  NEWS_LOG_KEY, LOG_RULES, newsLogOn, parseLog, lastSession, sessionsFrom, sessionsToRead, isLive, windowDates, sessionWindow, storyCounts, ownMoves, reactions,
  putStories, newsQuery, aboutStock, queryDays, coverageOf, parseVixCsv, putVix, judge, logLines,
} from "../lib/news-log.mjs";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const dryRun = process.argv.includes("--dry-run"), noWeb = process.argv.includes("--no-web");
const nowMs = Date.now();
const say = (line) => console.log(line);
function skip(why) {
  say(`news-log: skipped (${why})`);
  process.exit(0);
}
async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
async function text(url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/rss+xml, text/xml, text/csv, */*" }, signal: AbortSignal.timeout(10_000) });
    return res.ok ? await res.text() : null;
  } catch { return null; }
}

if (!newsLogOn()) skip("switched off in Owner Settings");
const session = lastSession(nowMs);
if (!session) skip("no finished session on the calendar");

// Throws when the record is there but will not read: the step fails and
// nothing is overwritten.
const raw = await store.rawGet(NEWS_LOG_KEY);
const log = parseLog(raw == null ? null : raw.toString("utf8"));
const firstRun = !log.start;
log.start ||= session;
const needsOutlets = !log.rows[session]?.s;
// The 09:00 ET run has nothing to do when the evening run logged the day.
if (!needsOutlets && log.rows[session]?.g && etClock(nowMs).date !== session) skip(`${session} is in`);

const build = await import("./build.mjs");
const groupOf = (s) => { const g = build.SECTORS[s] ? build.sectorGroupOf(s) : null; return g && g !== "ETF" ? g : null; };
const chains = {};
await mapLimit(Object.keys(build.SECTORS), 8, async (sym) => {
  const j = await readJson(resolve(DATA_DIR, `${sym}.json`));
  if (j?.priceSeries) chains[sym] = { priceSeries: j.priceSeries, fundamentals: { name: j.fundamentals?.name || null } };
});
const series = seriesFromChains(chains);
const stocks = Object.keys(chains).filter(groupOf).sort();

// --- the saved stories ---
const sessions = sessionsToRead(log, sessionsFrom(NEWS_ARCHIVE_START, session).slice(1));
const dates = [...new Set(sessions.flatMap(windowDates))].sort();
const days = new Map(), broken = new Set();
await mapLimit(dates, 8, async (d) => {
  const b = await store.get(newsDayKey(d));
  if (b == null) return;
  try { days.set(d, (JSON.parse(b.toString("utf8")).articles || []).map(({ id, t, h, sym, role }) => ({ id, t, h, sym, role }))); } catch { broken.add(d); }
});
let read = 0, missing = 0;
for (const d of sessions) {
  // Both trading days of the window must be saved, and no day in it unreadable,
  // or a gap would read as quiet. (A weekend day without a file had no story.)
  if (!days.has(d) || !days.has(sessionWindow(d).prev) || windowDates(d).some((x) => broken.has(x))) { missing++; continue; }
  const counts = storyCounts(windowDates(d).flatMap((x) => days.get(x) || []), d, groupOf);
  putStories(log, d, counts, reactions(counts.net, ownMoves(series, d, groupOf).own, groupOf), { live: isLive(log, d) });
  read++;
}
say(`news-log: read the saved stories of ${read} sessions${missing ? ` (${missing} with a day missing or unreadable)` : ""}${firstRun ? "; first run, every day before today is only the past to compare with" : ""}`);

// --- outlets, one search a stock ---
// Read on the night even when the day's stories are not saved yet: they can be
// read again later, the outlets can not.
log.rows[session] ||= { live: 1 };
if (needsOutlets && !noWeb) {
  const { aboutSymbol } = build.newsSubjectTests(chains);
  const back = queryDays(session, nowMs);
  const search = async (q) => {
    const xml = await text(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`);
    return xml && /<rss\b/i.test(xml) ? parseNewsRss(xml, LOG_RULES.feedMax) : null;
  };
  const cover = {};
  await mapLimit(stocks, 6, async (sym) => {
    let rows = await search(newsQuery(sym, chains[sym].fundamentals.name, back));
    // No answer or nothing found: once more with the site's plain search.
    if (!rows?.length) rows = (await search(`${sym} stock`)) ?? rows;
    if (rows) cover[sym] = coverageOf(rows, session, { about: (title) => aboutStock(sym, title, aboutSymbol) });
  });
  const row = log.rows[session], answered = Object.keys(cover).length;
  row.asked = stocks.length;
  row.answered = answered;
  if (answered >= Math.max(LOG_RULES.minStocks, LOG_RULES.minAnswered * stocks.length)) { row.s = Object.fromEntries(Object.keys(cover).sort().map((s) => [s, cover[s]])); row.at = new Date(nowMs).toISOString(); }
}
if (!noWeb) {
  const need = Object.values(log.rows).some((r) => r.live && r.vix == null);
  const from = Object.keys(log.rows).sort()[0];
  let vix = need ? parseVixCsv(await text(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS&cosd=${from}`)) : null;
  if (vix && !vix.size) vix = parseVixCsv(await text("https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"));
  if (vix) say(`news-log: VIX closes added to ${putVix(log, vix)} live days (${vix.size ? "source answered" : "no source answered"})`);
}

const tests = judge(log, { series, groupOf, today: etClock(nowMs).date });
for (const line of logLines(log, session, tests)) say(line);
log.updatedAt = new Date(nowMs).toISOString();
if (!dryRun) await store.rawPut(NEWS_LOG_KEY, Buffer.from(JSON.stringify(log)));
