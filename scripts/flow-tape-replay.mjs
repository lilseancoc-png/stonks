#!/usr/bin/env node
// What changes when option flow is read from every trade (build 53)? Replays
// the saved flags and saved builds with the site's own code, the last trade's
// side against every trade's, and prints totals only (never a stock name).
//
//   node scripts/flow-tape-replay.mjs FLAGDIR [ARCHIVE] [OUTFILE]
//
// FLAGDIR   <day>.json.gz files of { day, trades: { OCC: [[ms, price, size,
//           label, exchange], ...] } }: Alpaca's trades of each flagged
//           contract, kept on the owner's Mac only (personal use, never here)
// ARCHIVE   the Mac copy of the dated archive (default ~/Mingstreet-archive)
//
// Reads local files only: no network, no key, no AI, nothing written but
// OUTFILE. Offline tool; no build runs it.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { eligiblePrint, countablePrint, etDate, flagKey, printSide, signedFlowBySymbol, signedFlowVote, tapeSide } from "../lib/flow-direction.mjs";
import { tapeCounts, tradeKind, updateFlowTape } from "../lib/flow-tape.mjs";
import { archiveKey, unpackArchive } from "../lib/data-archive.mjs";
import { buildEngineViews } from "../lib/engines/index.mjs";
import { evalFlow, flowScore } from "../lib/engines/signals.mjs";
import { engineSpecs, REVIEW } from "../lib/engines/config.mjs";
import { PICKS_MIN_CONVICTION, PICKS_PILLAR_CLAMP, PICKS_TIER_STRONG } from "../lib/top-picks-config.mjs";

const [flagDir, archiveDir = join(homedir(), "Mingstreet-archive"), outFile = null] = process.argv.slice(2);
if (!flagDir) { console.error("usage: node scripts/flow-tape-replay.mjs FLAGDIR [ARCHIVE] [OUTFILE]"); process.exit(2); }

const DAY = 86400000;
// The funds #1155 leaves without a short interest vote.
const FUNDS = new Set("SPY QQQ IWM SMH UVXY TLT USO GLD SLV KWEB EWY HYG DRAM".split(" "));
const lines = [];
const say = (...parts) => {
  const s = parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ");
  console.log(s); lines.push(s);
};
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : "n/a");
const times = (a, b) => (b ? `${(a / b).toFixed(2)}x` : "n/a");
const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v) => Math.max(-PICKS_PILLAR_CLAMP, Math.min(PICKS_PILLAR_CLAMP, v));

// ---- The archive -------------------------------------------------------------
const cache = new Map();
function loadDay(kind, date) {
  const id = `${kind}/${date}`;
  if (!cache.has(id)) {
    let day = null;
    try { day = unpackArchive(readFileSync(join(archiveDir, "raw", archiveKey(kind, date)))); } catch { /* not kept */ }
    cache.set(id, day);
    if (cache.size > 14) cache.delete(cache.keys().next().value);
  }
  return cache.get(id);
}
// One file as it was that day (a file unchanged since points to an older day).
function fileOf(kind, date, key) {
  const day = loadDay(kind, date);
  if (day?.files && Object.hasOwn(day.files, key)) return day.files[key];
  const ref = day?.same?.[key];
  return ref ? loadDay(kind, ref)?.files?.[key] ?? null : null;
}

// ---- 1. The reads --------------------------------------------------------------
const days = readdirSync(flagDir).map((f) => f.match(/^(\d{4}-\d{2}-\d{2})\.json\.gz$/)?.[1]).filter(Boolean).sort();
const trades = {}, labels = {}, entries = [];
for (const d of days) {
  const saved = JSON.parse(gunzipSync(readFileSync(join(flagDir, `${d}.json.gz`))));
  for (const [occ, list] of Object.entries(saved.trades || {})) {
    trades[`${d}|${occ}`] = list.slice().sort((a, b) => a[0] - b[0]);
    for (const t of list) inc(labels, String(t[3]).trim() || "(none)", t[2]);
  }
  entries.push(...(loadDay("flow", d)?.entries || []));
}
// Answers like Alpaca's trade history, from the saved trades.
const client = {
  ok: true, stats: { calls: 0 },
  async data(_path, q) {
    this.stats.calls++;
    const end = Date.parse(q.end), from = Number(q.page_token) || 0;
    const all = (trades[`${q.start.slice(0, 10)}|${q.symbols}`] || []).filter((t) => t[0] <= end).reverse();
    return { status: 200, body: {
      trades: { [q.symbols]: all.slice(from, from + q.limit).map((t) => ({ p: t[1], s: t[2], c: t[3] })) },
      next_page_token: from + q.limit < all.length ? String(from + q.limit) : null,
    } };
  },
};
const tape = await updateFlowTape({ entries, client, maxMs: Infinity });
const readOf = (e) => tape.reads[flagKey(e)];
const countable = entries.filter(countablePrint), before = countable.filter(eligiblePrint), after = countable.filter((e) => tapeSide(readOf(e)));
const { read, thin, failed, left } = tape.health;
say("days", days, "| flags", entries.length, "| reads", { read, thin, failed, left });
say("flags that can count", countable.length, "| with a side today", before.length, "| with a side from every trade", after.length, times(after.length, before.length),
  "| of those with one today, still have one", before.filter((e) => tapeSide(readOf(e))).length,
  "and the same one", before.filter((e) => tapeSide(readOf(e)) === (printSide(e.tape) === "buy" ? 1 : -1)).length);
const volume = Object.values(labels).reduce((a, b) => a + b, 0), kinds = {};
for (const [c, n] of Object.entries(labels)) inc(kinds, tradeKind(c === "(none)" ? "" : c), n);
const shares = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, pct(n, volume)]));
say("contracts by kind", shares(kinds), "| by label", shares(labels), "| labels on neither list", Object.keys(labels).filter((c) => c !== "(none)" && tradeKind(c) === "other"));

// ---- 2. Votes and grade lines at every saved build -------------------------------
// (a first count: the vote's points on the saved total, without the overlay's
// limits; section 3 works the whole grade out)
// Flags up to the build; next-morning open interest only for earlier days.
function votesAt(t) {
  const today = etDate(new Date(t).toISOString());
  const seen = entries.filter((e) => Date.parse(e.scannedAt) <= t).map((e) => (etDate(e.scannedAt) >= today ? { ...e, oiRead: null } : e));
  const last = signedFlowBySymbol(seen, t), every = signedFlowBySymbol(seen, t, { tape });
  return { seen, last, every, voteLast: (s) => signedFlowVote(last[s] || null).vote, everyRead: (s) => signedFlowVote(every[s] || null) };
}
const fullWeek = (d) => days.filter((x) => x <= d && Date.parse(d) - Date.parse(x) <= 7 * DAY).length >= 6;
const LINES = [PICKS_MIN_CONVICTION, 5, PICKS_TIER_STRONG, 8];
const emptyLines = () => Object.fromEntries(LINES.map((k) => [k, { reach: 0, lose: 0 }]));
function crossings(out, a, b) {
  for (const k of LINES) {
    const x = Math.abs(a) >= k ? Math.sign(a) : 0, y = Math.abs(b) >= k ? Math.sign(b) : 0;
    if (x !== y) { if (x) out[k].lose++; if (y) out[k].reach++; }
  }
}
const newest = (d) => d === days.at(-1), anyDay = () => true;
const spans = [["days with the whole week of flags", fullWeek], ["all days, the first ones with part of the week", anyDay], ["the newest saved day (its open trades are what a first run would meet)", newest]];
for (const [label, keep] of spans) {
  const st = { builds: 0, stocks: 0, voteChanged: 0, up: 0, down: 0, flipped: 0 }, table = {}, lineMoves = emptyLines();
  for (const d of days.filter(keep)) for (const run of loadDay("grades", d)?.runs || []) {
    const v = votesAt(Date.parse(run.at)); st.builds++;
    for (const row of run.rows) {
      const [sym, total] = row, mech = row[6] ?? 0;
      if (total == null) continue;
      const x = v.voteLast(sym), y = v.everyRead(sym).vote;
      st.stocks++; inc(table, `${x} to ${y}`);
      if (x === y) continue;
      st.voteChanged++; if (y > x) st.up++; else st.down++;
      if (x * y < 0) st.flipped++;
      let next = r1(total + clamp(mech + y - x) - mech);
      if (total && next * total < 0) next = 0;
      crossings(lineMoves, total, next);
    }
  }
  say(`\nEVERY BUILD, ${label}:`, st, "| vote today to new", table, "| stocks that reach or lose each grade line", lineMoves);
}

// ---- 3. Picks and open trades at the day's last build ------------------------------
const PILLARS = ["fundamentals", "technicals", "mechanicals", "narrative"];
// The market overlay on a new pre-overlay grade, from what the saved grade kept
// of it (computeRegimeOverlay in scripts/build.mjs). `was` is the side it was
// saved on: a name with the main scenario on one side is against it on the
// other. `cut`: in a strong market that keeps going, a name against the main
// scenario loses at least half a point (see strongMarket).
function overlay(pre, side, o, was = side, cut = false) {
  if (!o || o.bias == null) return pre;
  const conviction = Math.abs(pre), against = o.alignment === (side === was ? "against-primary" : "with-primary");
  let move = side * o.bias - (against ? 0.5 : 0);
  if (against && cut) move = Math.min(move, -0.5);
  if (move > 0 && conviction < PICKS_MIN_CONVICTION) move = 0;
  if (move > 0 && conviction < PICKS_TIER_STRONG) move = Math.min(move, Math.max(0, PICKS_TIER_STRONG - 0.1 - conviction));
  return r1((pre < 0 ? -1 : 1) * Math.max(0, conviction + move));
}
const near = (a, b) => Math.abs(a - b) <= 0.051;
const baseOf = (g) => PILLARS.reduce((a, k) => a + g.pillars[k].score, 0);
// Whether that build ran in such a market: not saved, but only then do the
// saved grades of names against the main scenario need the extra cut.
function strongMarket(grades) {
  let need = 0, refuse = 0;
  for (const g of Object.values(grades)) {
    const o = g?.regimeOverlay;
    if (!g?.pillars || o?.alignment !== "against-primary" || !Number.isFinite(g.preRegimeTotal)) continue;
    const side = baseOf(g) >= 0 ? 1 : -1, plain = near(overlay(g.preRegimeTotal, side, o), g.total), cut = near(overlay(g.preRegimeTotal, side, o, side, true), g.total);
    if (cut && !plain) need++; else if (plain && !cut) refuse++;
  }
  return need > refuse;
}
// A saved grade with some votes replaced. The IV cost and what else sits between
// the pillars and the saved pre-overlay grade (rounding, macro points) are
// carried as they were, the IV cost on the grade's new side if it turned.
function regrade(g, votes, cut = false) {
  const was = baseOf(g); let base = 0; const drivers = [];
  for (const k of PILLARS) {
    const p = g.pillars[k], now = p.signals.map((s) => ({ key: s.key, score: votes[s.key] ?? s.score ?? 0 }));
    const rawWas = p.signals.reduce((a, s) => a + (s.score || 0), 0), rawNow = now.reduce((a, s) => a + s.score, 0);
    base += Math.abs(clamp(rawWas) - p.score) < 0.051 ? clamp(rawNow) : clamp(p.score + rawNow - rawWas);
    drivers.push(...now.filter((s) => s.score));
  }
  drivers.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  const side = base >= 0 ? 1 : -1, old = was >= 0 ? 1 : -1, iv = g.pillars.ivCost?.score || 0;
  const rest = g.preRegimeTotal && side === old ? g.preRegimeTotal - (was + iv) : 0;
  let pre = r1(base + iv * (side === old ? 1 : -1) + rest);
  if (pre * side < 0) pre = 0;
  const total = overlay(pre, side, g.regimeOverlay, old, cut);
  return { total: total * side < 0 ? 0 : total, drivers: drivers.slice(0, 6), rest };
}
// The build's closing check on an open trade: the grade turned to the other
// side, or none of its entry reasons is still there.
function closes(grade, keys, sign) {
  const live = new Set(grade.drivers.filter((x) => Math.sign(x.score) === sign).map((x) => x.key));
  const flip = grade.total * sign <= -PICKS_MIN_CONVICTION;
  return { flip, closed: flip || (keys.length > 0 && !keys.some((k) => live.has(k))), under: grade.total * sign < PICKS_MIN_CONVICTION };
}
const same = { same: 0, differ: 0 }, rebuilt = { grades: 0, exact: 0, carriedOver: 0, strongMarketDays: 0, off: {} };
for (const [label, keep] of spans) for (const stacked of [false, true]) {
  const out = { days: 0, stocks: 0, gradeChanged: 0, lines: emptyLines(), picks: { onLists: 0, fallUnderStrong: 0, otherStocksReachStrong: 0 },
    open: { days: 0, open: 0, noGrade: 0, noReasons: 0, checks: 0, flowIsAReason: 0, closeEitherWay: 0, newlyClosed: 0, newlyKept: 0, sideFlipDiffers: 0, crosses4: 0 } };
  for (const d of days.filter(keep)) {
    const saved = fileOf("site", d, "grades.json");
    if (!saved?.grades) continue;
    const v = votesAt(Date.parse(saved.builtAtIso)), now = {}, cut = strongMarket(saved.grades); out.days++;
    const checking = keep === anyDay && !stacked;
    if (checking && cut) rebuilt.strongMarketDays++;
    for (const [sym, g] of Object.entries(saved.grades)) {
      if (!g?.pillars) continue;
      const x = v.voteLast(sym), y = v.everyRead(sym), other = stacked ? { social: 0, ...(FUNDS.has(sym) ? { shortInterest: 0 } : {}) } : {};
      const a = regrade(g, { ...other, unusualFlow: x }, cut), b = regrade(g, { ...other, unusualFlow: y.vote }, cut);
      now[sym] = { a, b, other, unread: !y.ok && (v.every[sym]?.unread || 0) > 0 };
      out.stocks++; if (a.total !== b.total) out.gradeChanged++;
      crossings(out.lines, a.total, b.total);
      if (checking) {
        // the first days miss flags from before the saved ones
        if (fullWeek(d)) { const kept = g.pillars.mechanicals.signals.find((s) => s.key === "unusualFlow")?.score || 0; if (kept === x) same.same++; else same.differ++; }
        const z = regrade(g, {}, cut); rebuilt.grades++;
        if (Math.abs(z.rest) > 0.11) rebuilt.carriedOver++;
        if (near(z.total, g.total)) rebuilt.exact++; else inc(rebuilt.off, `${d} ${g.regimeOverlay?.alignment || "no overlay"} by ${r1(z.total - g.total)}`);
      }
    }
    const strong = (z) => Math.abs(z.total) >= PICKS_TIER_STRONG, onList = new Set((fileOf("site", d, "picks.json")?.picks || []).map((p) => p.symbol));
    for (const [sym, n] of Object.entries(now)) {
      if (onList.has(sym)) { out.picks.onLists++; if (strong(n.a) && !strong(n.b)) out.picks.fallUnderStrong++; }
      else if (!strong(n.a) && strong(n.b)) out.picks.otherStocksReachStrong++;
    }
    const record = loadDay("backups", d)?.files?.["picks-accuracy.json"];
    if (record) out.open.days++;
    for (const e of record?.open || []) {
      const n = now[e.symbol], keys = e.thesis?.driverKeys;
      out.open.open++;
      if (!n) { out.open.noGrade++; continue; }
      if (!Array.isArray(keys)) { out.open.noReasons++; continue; }
      const sign = String(e.side).toLowerCase() === "put" ? -1 : 1, scored = keys.filter((k) => !(k in n.other));
      const a = closes(n.a, scored, sign), b = closes(n.b, scored.filter((k) => !(n.unread && k === "unusualFlow")), sign);
      out.open.checks++; if (keys.includes("unusualFlow")) out.open.flowIsAReason++;
      if (a.closed && b.closed) out.open.closeEitherWay++;
      if (!a.closed && b.closed) out.open.newlyClosed++;
      if (a.closed && !b.closed) out.open.newlyKept++;
      if (a.flip !== b.flip) out.open.sideFlipDiffers++;
      if (a.under !== b.under) out.open.crosses4++;
    }
  }
  say(`\nDAY'S LAST BUILD, ${label}${stacked ? ", with #1155 and #1157 applied" : ""}:`, out);
}
say("check: today's vote worked out here against the saved one", same, "\n  saved grades worked out again from their own votes", rebuilt);

// ---- 4. The Flow engine ------------------------------------------------------------
// Its main set-up's flow lines at every scan, then its real code at the day's
// last build. Webull's big-order read is not in this copy, so the flow score
// here has one input fewer than live.
const flowLines = (read) => {
  const t = read?.today, usd = t ? t.bullUsd + t.bearUsd : 0;
  if (!t || t.nBull + t.nBear < 5 || !(usd > 0)) return false;
  const share = t.bullUsd / usd, side = share >= 0.7 ? 1 : share <= 0.3 ? -1 : 0;
  return !!side && (side > 0 ? t.bullPrem : t.bearPrem) >= 250000 && read.balance * side > -0.2;
};
const setups = engineSpecs().flow.setups, passes = { last: new Set(), every: new Set() };
const fires = { last: {}, every: {} }, overlap = {}, score = { last: { read: 0, atBar: 0 }, every: { read: 0, atBar: 0 } };
let viewsRead = 0;
for (const d of days) {
  for (const at of new Set(entries.filter((e) => etDate(e.scannedAt) === d).map((e) => e.scannedAt))) {
    const v = votesAt(Date.parse(at) + 1000);
    for (const which of ["last", "every"]) for (const [sym, r] of Object.entries(v[which])) if (flowLines(r)) passes[which].add(`${d}|${sym}`);
  }
  const stocks = loadDay("stocks", d), builtAt = Date.parse(fileOf("site", d, "grades.json")?.builtAtIso);
  if (!stocks || !Number.isFinite(builtAt)) continue;
  const v = votesAt(builtAt), chains = {}, bars = {}, found = {};
  for (const key of Object.keys(stocks.sha || {})) {
    const sym = key.match(/^([A-Z][A-Z0-9.]{0,9})\.json$/)?.[1], f = sym ? fileOf("stocks", d, key) : null, p = f?.priceSeries;
    if (!(f?.spot > 0) || !Array.isArray(p?.t)) continue;
    chains[sym] = f; bars[sym] = p.t.map((t, i) => ({ t, o: p.o[i], h: p.h[i], l: p.l[i], c: p.c[i], v: p.v[i] }));
  }
  for (const which of ["last", "every"]) {
    const withFlow = Object.fromEntries(Object.entries(chains).map(([sym, f]) => {
      const r = v[which][sym] || null;
      return [sym, { ...f, signedFlow: r, flowPersist: r?.n ? { balance: r.balance, signed: true } : null }];
    }));
    const { views } = buildEngineViews({
      today: d, nowMs: builtAt, chains: withFlow, tickers: Object.keys(withFlow), isEtf: (s) => FUNDS.has(s), barsOf: (s) => bars[s] || [],
      unusual: fileOf("site", d, "unusual.json"), crowdRollup: fileOf("site", d, "crowd.json")?.rollup || null,
      flowReads: which === "every" ? tapeCounts(tape, v.seen) : null,
    });
    for (const [sym, view] of Object.entries(views)) {
      if (which === "last") viewsRead++;
      for (const c of evalFlow(view, { setups })) { inc(fires[which], `${c.setup} ${c.side}`); (found[`${sym}|${c.setup}|${c.side}`] ||= new Set()).add(which); }
      const fs = flowScore(view);
      if (fs) { score[which].read++; if (fs.score >= REVIEW.flowScore.bar) score[which].atBar++; }
    }
  }
  for (const [k, by] of Object.entries(found)) {
    const o = (overlap[k.split("|")[1]] ||= { onlyToday: 0, both: 0, onlyNew: 0 });
    o[by.size === 2 ? "both" : by.has("last") ? "onlyToday" : "onlyNew"]++;
  }
}
say("\nFLOW ENGINE, main set-up's flow lines at any scan, stock-days: today", passes.last.size, "| new", passes.every.size, times(passes.every.size, passes.last.size), "| both", [...passes.last].filter((x) => passes.every.has(x)).length);
say("its code at each day's last build,", viewsRead, "stock-days: set-ups today", fires.last, "| new", fires.every, "| overlap", overlap);
say(`flow score at ${REVIEW.flowScore.bar} or more (no Webull read here)`, score);
if (outFile) writeFileSync(outFile, lines.join("\n") + "\n");
