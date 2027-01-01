// Probability ranges, kept score (2026-12-11, plan Phase 2). The hourly props
// scan freezes, for every player stat of today's games not started yet, the
// curve our model showed and the curve the market showed (from the line
// history it just wrote, the model and the Kalshi / Polymarket ladders), in
// <sport>/distributions.json; each scan replaces a game's copy until the game
// starts, so the last copy before it is what gets graded. The data job grades
// finished games into <sport>/distribution-record.json: Brier score and log
// loss at every posted line (PrizePicks standard, Goblin, Demon, each book),
// the ranked probability score of the whole curve, and how often the
// 25th-75th, 10th-90th and 5th-95th ranges held against the chance each curve
// gave them, for the model, the market (its fitted width when it has one) and
// the market at the league width, split by stat, by near and far lines and by
// how swingy the player has been. The width check (fitted vs league width on
// the same rows) is the one thing read back: the page uses a stat's fitted
// width only once it wins there. No new request, no AI; nothing reads it into
// a pick. Switch SPORTS_DISTRIBUTIONS=0 stops both.
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { loadLineHistory } from './line-history.mjs';
import { gridFromSeries, bookSeenOf } from './book-grid-view.mjs';
import { laddersFor, venuePropsOn } from './venue-props.mjs';
import { MODEL_SPECS, varianceOf, nbSizeOf, calibrate, RANGE_LEVELS, widthAt } from './models.mjs';
import { normCdf, invNorm } from './normal.mjs';
import { statValue } from './schema.mjs';
import { storedGames, settledStat } from './late-stats.mjs';
import { localDate } from './time.mjs';
import { marketCurve, postedLines, distributionsOn, DISTRIBUTION_VERSION, spreadStats } from './distribution.mjs';

export const DIST_RECORD = Object.freeze({ frozenDays: 5, keepDays: 120, maxRows: 20000, verdictLines: 300, widthGames: 20, waitDays: 3 });
// Graded row fields (arrays keep the file small).
export const RECORD_FIELDS = Object.freeze(['date', 'game_id', 'player_id', 'stat', 'actual', 'model_mean', 'model_variance', 'cal_a', 'cal_b',
  'market_center', 'market_sd', 'market_source', 'league_sd', 'lines [[line, kind]] (kind: pp, goblin, demon or the book)', 'width_ratio (his last-50 sd / the model sd, 20+ games, else null)',
  'player_width ([factor, sides] his own width in the model when frozen, sports-model-12, else null)']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r6 = (v) => (isNum(v) ? Math.round(v * 1e6) / 1e6 : null);
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
const DAY = 86400000;

// ---- Freeze (props scan) ---------------------------------------------------
// One series' frozen curves: the model's mean (the scan's own forecast, `md`),
// its variance and recalibration at that mean, the market's center / width /
// source, the league width, and every posted line. null with nothing to grade.
export function frozenSeries({ s, sport, stat, model, ladders = [], playerId = null, seen = null }) {
  const md = lastOf(s?.md), mu = isNum(md?.[1]) && md[1] > 0 ? md[1] : null;
  const grid = gridFromSeries({ s, sport, stat, model, seen });
  // The candidate width (ladder or books' fit) is what gets graded against
  // the league width kept beside it.
  const market = marketCurve({ grid, ladders, trustWidth: true });
  const lines = postedLines(grid).map((p) => [p.line, p.kind === 'prizepicks' ? 'pp' : p.kind === 'book' ? p.book : p.kind]);
  const spread = model?.context?.spread?.[stat];
  const modeled = mu != null && MODEL_SPECS[sport]?.[stat] && spread;
  if (!lines.length || (!modeled && !market)) return null;
  const cal = model?.context?.calibration?.[stat];
  // His own width (sports-model-12) as the model holds it, switch or not, so
  // the record keeps checking it at the far lines.
  const pwe = modeled && playerId != null ? model?.context?.player_width?.[stat]?.players?.[String(playerId)] : null;
  const sides = model?.context?.player_width?.[stat]?.sides;
  const pw = Array.isArray(pwe) && pwe[0] > 0 && pwe[0] !== 1 && Array.isArray(sides) && sides.length ? [pwe[0], sides.join('+')] : null;
  return [modeled ? r2(mu) : null, modeled ? r4(varianceOf(spread, mu)) : null, modeled && cal ? cal.a : 0, modeled && cal ? cal.b : 1,
    market ? market.center : null, market ? market.sd : null, market ? market.source : null, isNum(grid?.sd) ? r4(grid.sd) : null, lines, ...(pw ? [pw] : [])];
}

// Fold one scan into the frozen file (mutates nothing given; returns a new
// record and how many games changed). `games`: the day's stored games.
export function foldDistributions(prior, { sport, date, now, file, games, model, venue = null, names = new Map() }) {
  const rec = prior && typeof prior === 'object' && prior.days && typeof prior.days === 'object' ? JSON.parse(JSON.stringify(prior)) : { version: DISTRIBUTION_VERSION, sport, days: {} };
  const day = rec.days[date] || (rec.days[date] = {});
  const starts = new Map(games.map((g) => [String(g.game_id), Date.parse(g.start_utc)]));
  const byGame = new Map();
  for (const [k, s] of Object.entries(file?.series || {})) {
    const [gid, pid, stat] = k.split('|');
    const start = starts.get(gid);
    if (!(start > now)) continue; // started (or unknown): keep the last copy before it
    const ladders = venue ? laddersFor(venue, { gameId: gid, name: names.get(pid) || null, stat }) : [];
    const row = frozenSeries({ s, sport, stat, model, ladders: names.get(pid) ? ladders : [], playerId: pid, seen: bookSeenOf(file) });
    if (!row) continue;
    if (!byGame.has(gid)) byGame.set(gid, {});
    byGame.get(gid)[pid + '|' + stat] = row;
  }
  let changed = 0;
  const at = new Date(now).toISOString().slice(0, 16) + 'Z';
  for (const [gid, series] of byGame) {
    const was = day[gid];
    if (was && JSON.stringify(was.series) === JSON.stringify(series)) continue;
    day[gid] = { start_utc: new Date(starts.get(gid)).toISOString(), at, series };
    changed++;
  }
  const cut = new Date(now - DIST_RECORD.frozenDays * DAY).toISOString().slice(0, 10);
  for (const d of Object.keys(rec.days)) if (d < cut) delete rec.days[d];
  rec.version = DISTRIBUTION_VERSION; rec.sport = sport;
  if (changed) rec.updated_utc = new Date(now).toISOString();
  return { rec, changed, games: byGame.size };
}

export async function freezeDistributions({ store, load, sport, now = Date.now(), env = process.env }) {
  if (!distributionsOn(env)) return { state: 'off' };
  if (store?.backend !== 'r2' || typeof store.withLease !== 'function') return { state: 'skipped' };
  try {
    const date = localDate(now, 'America/New_York');
    const file = await loadLineHistory(store, sport, date).catch(() => null);
    if (!file || !Object.keys(file.series || {}).length) return { state: 'no_lines' };
    const y = Number(date.slice(0, 4));
    const seasons = [...new Set([y - 1, y, y + 1, ...((await load('status', { sport }).catch(() => null))?.seasons || [])])].filter(Number.isInteger);
    const games = [];
    for (const season of seasons) for (const g of (await load('games', { sport, season }).catch(() => null))?.games || []) {
      if (g.local_date === date || localDate(Date.parse(g.start_utc), 'America/New_York') === date) games.push(g);
    }
    const [model, venue, people] = await Promise.all([load('model', { sport }).catch(() => null), venuePropsOn(env) ? load('venue-props', { sport }).catch(() => null) : null,
      load('players', { sport }).catch(() => null)]);
    const names = new Map((people?.players || []).map((p) => [p.player_id, p.name]));
    const key = sportsKey('distributions', { sport });
    let result = { state: 'ok', changed: 0, games: 0 };
    const leased = await store.withLease('sports-distributions-' + sport, async (guard) => {
      const prior = await readSportsJson(store, key).catch(() => null);
      const { rec, changed, games: n } = foldDistributions(prior, { sport, date, now, file, games, model, venue, names });
      result = { state: 'ok', changed, games: n };
      if (!changed) return; // nothing new: no write
      guard();
      await writeSportsJson(store, key, { schema_version: 1, ...rec });
    });
    if (leased?.busy) return { state: 'busy' };
    return result;
  } catch (err) {
    return { state: 'unavailable', error: String(err?.message || 'error').slice(0, 80) };
  }
}

// ---- The curves at grading -------------------------------------------------
// The model's at-or-below chance for k = 0..K in one pass (its frozen mean,
// variance and recalibration; the variance stands in for the spread rule).
export function modelCdfs({ dist, mu, v, cal, K }) {
  const spread = { a: v, b: 0 }, out = new Array(K + 1).fill(1);
  const rec = (c) => (cal && !(cal.a === 0 && cal.b === 1) ? 1 - calibrate(cal, 1 - c) : c);
  if (dist === 'normal') {
    const sd = Math.sqrt(varianceOf(spread, mu));
    for (let k = 0; k <= K; k++) out[k] = mu > 0 ? rec(normCdf((k + 0.5 - mu) / sd)) : 1;
    return out;
  }
  if (!(mu > 0)) return out;
  const r = nbSizeOf(spread, mu), poisson = !Number.isFinite(r);
  const lq = poisson ? 0 : Math.log(mu / (r + mu));
  let logp = poisson ? -mu : r * Math.log(r / (r + mu)), cdf = 0, done = false;
  for (let k = 0; k <= K; k++) {
    if (!done) { cdf += Math.exp(logp); if (cdf >= 1 - 1e-12) done = true; }
    out[k] = rec(done ? 1 : Math.min(1, cdf));
    logp += poisson ? Math.log(mu / (k + 1)) : Math.log((k + r) / (k + 1)) + lq;
  }
  return out;
}
const marketCdf = (c, sd, k) => normCdf((k + 0.5 - c) / sd);
// Ranked probability score over whole numbers 0..K: the sum of squared gaps
// between the curve's at-or-below chance and the result's step. Lower is better.
function rps(cdfAt, x, K) {
  let s = 0;
  for (let k = 0; k <= K; k++) s += (cdfAt(k) - (x <= k ? 1 : 0)) ** 2;
  return s;
}
const clip = (p) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logLossOf = (p, y) => -(y ? Math.log(clip(p)) : Math.log(1 - clip(p)));

// Score one graded row: every posted line (pushes on whole lines left out),
// the whole curve and each range, for the model, the market and the market at
// the league width.
export function scoreRow(e, sport) {
  const [, , , stat, x, mu, v, ca, cb, c, msd, , lsd, lines, , pwe] = e;
  const dist = MODEL_SPECS[sport]?.[stat]?.dist || 'nb';
  const hasModel = isNum(mu) && isNum(v), hasMarket = isNum(c) && isNum(msd) && msd > 0, hasLeague = isNum(c) && isNum(lsd) && lsd > 0;
  const K = Math.ceil(Math.max(x, (hasModel ? mu + 8 * Math.sqrt(v) : 0), (hasMarket ? c + 8 * msd : 0), (hasLeague ? c + 8 * lsd : 0))) + 1;
  const cal = { a: isNum(ca) ? ca : 0, b: isNum(cb) ? cb : 1 };
  const F = hasModel ? modelCdfs({ dist, mu, v, cal, K }) : null;
  const pw = Array.isArray(pwe) && pwe[0] > 0 ? { factor: pwe[0], sides: String(pwe[1] || '').split('+').filter(Boolean) } : null;
  const out = { lines: [], model: null, market: null, league: null };
  for (const [line, kind] of lines || []) {
    if (x === line) continue;
    const y = x > line ? 1 : 0;
    const k = Math.floor(line);
    const row = { line, kind, y };
    if (F) { row.model = 1 - F[Math.max(0, Math.min(K, k))]; if (k < 0) row.model = 1; }
    // With his own width where the model had it (sports-model-12): the
    // chance the site showed at a line away from his projection.
    if (F && pw && k >= 0) {
      const m = widthAt(pw, mu, Math.sqrt(v), line);
      if (m !== 1) row.model_width = 1 - modelCdfs({ dist, mu, v: v * m * m, cal, K: Math.max(0, Math.min(K, k)) })[Math.max(0, Math.min(K, k))];
    }
    if (hasMarket) row.market = 1 - normCdf((line - c) / msd);
    if (hasLeague) row.league = 1 - normCdf((line - c) / lsd);
    if (hasModel) row.far = Math.abs(line - mu) >= Math.sqrt(v);
    out.lines.push(row);
  }
  // Each range: whether the result landed inside, and the curve's own chance
  // of a whole number inside it (a low count's ranges carry more than their
  // name), so coverage is read against what the curve said.
  const curve = (q, cdfAt) => {
    const ranges = {}, said = {};
    for (const [key, [lo, hi]] of Object.entries(RANGE_LEVELS)) {
      const a = q(lo), b = q(hi), wa = Math.ceil(a - 1e-9), wb = Math.floor(b + 1e-9);
      ranges[key] = a <= x && x <= b ? 1 : 0;
      said[key] = wb < Math.max(0, wa) ? 0 : Math.max(0, (wb >= K ? 1 : cdfAt(wb)) - (wa > 0 ? cdfAt(wa - 1) : 0));
    }
    return { rps: rps(cdfAt, x, K), ranges, said };
  };
  if (F) {
    const qOf = (p) => { for (let k = 0; k <= K; k++) if (F[k] >= p) return k; return K; };
    out.model = curve(qOf, (k) => F[Math.max(0, Math.min(K, k))]);
  }
  if (hasMarket) out.market = curve((p) => c + msd * invNorm(p), (k) => marketCdf(c, msd, k));
  if (hasLeague) out.league = curve((p) => c + lsd * invNorm(p), (k) => marketCdf(c, lsd, k));
  return out;
}

// ---- Grade (data job) ------------------------------------------------------
// rows: the stored player-game rows (current seasons); games: stored games.
export function gradeDistributions({ frozen, prior = null, sport, games = [], rows = [], now = Date.now() }) {
  const byGame = new Map(games.map((g) => [String(g.game_id), g]));
  const rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r])), stored = storedGames(rows);
  const teamRows = new Set(rows.map((r) => r.game_id + '|' + r.team));
  const byPlayer = new Map();
  for (const r of rows) { if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []); byPlayer.get(r.player_id).push(r); }
  for (const list of byPlayer.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  const entries = Array.isArray(prior?.rows) ? prior.rows.slice() : [];
  const seen = new Set(Array.isArray(prior?.graded) ? prior.graded : []);
  const today = localDate(now, 'America/New_York');
  let added = 0, voided = 0, waiting = 0;
  const before = seen.size;
  for (const [date, day] of Object.entries(frozen?.days || {})) {
    for (const [gid, copy] of Object.entries(day || {})) {
      const id = date + '|' + gid;
      if (seen.has(id)) continue;
      const game = byGame.get(gid);
      const old = Date.parse(today + 'T12:00:00Z') - Date.parse(date + 'T12:00:00Z') > DIST_RECORD.waitDays * DAY;
      if (!game || game.status !== 'final') {
        if (game && ['canceled', 'postponed'].includes(game.status)) seen.add(id);
        else if (old) seen.add(id); // never finished in time: dropped
        else waiting++;
        continue;
      }
      // A game with no stored box rows yet waits (the stat file runs behind).
      const boxed = [game.home_team, game.away_team].some((t) => teamRows.has(gid + '|' + t));
      if (!boxed && !old) { waiting++; continue; }
      // NFL stats and snap counts can land hours apart: the game waits until every player in it can be read (late-stats.mjs).
      const results = new Map(Object.keys(copy.series || {}).map((k) => { const [pid, stat] = k.split('|'); return [k, settledStat({ sport, game, row: rowIndex.get(gid + '|' + pid), stat, stored, now })]; }));
      if (!old && [...results.values()].some((r) => r.state === 'wait')) { waiting++; continue; }
      for (const [k, f] of Object.entries(copy.series || {})) {
        const [pid, stat] = k.split('|');
        const x = results.get(k).state === 'ok' ? results.get(k).value : null;
        if (!isNum(x)) { voided++; continue; } // did not play
        const past = (byPlayer.get(pid) || []).filter((r) => r.date < date && r.played !== false).map((r) => statValue(r, stat)).filter(isNum).slice(0, 50);
        const sp = past.length >= DIST_RECORD.widthGames ? spreadStats(past) : null;
        const w = sp && isNum(f[1]) && f[1] > 0 && isNum(sp.sd) ? r2(sp.sd / Math.sqrt(f[1])) : null;
        entries.push([date, gid, pid, stat, x, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], w, Array.isArray(f[9]) ? f[9] : null]);
        added++;
      }
      seen.add(id);
    }
  }
  const keepFrom = new Date(now - DIST_RECORD.keepDays * DAY).toISOString().slice(0, 10);
  const kept = entries.filter((e) => e[0] >= keepFrom).slice(-DIST_RECORD.maxRows);
  const record = { version: DISTRIBUTION_VERSION, sport, generated_utc: new Date(now).toISOString(), fields: RECORD_FIELDS,
    graded: [...seen].filter((s) => s.slice(0, 10) >= keepFrom).sort(), rows: kept };
  record.summary = distributionSummary(kept, sport);
  return { record, added, voided, waiting, changed: seen.size - before };
}

// ---- Summary ---------------------------------------------------------------
function tally() { return { lines: 0, brier: 0, log_loss: 0 }; }
function addLine(t, p, y) { t.lines++; t.brier += (p - y) ** 2; t.log_loss += logLossOf(p, y); }
function done(t) { return t.lines ? { lines: t.lines, brier: r4(t.brier / t.lines), log_loss: r4(t.log_loss / t.lines) } : { lines: 0 }; }
function curveTally() { return { n: 0, rps: 0, r50: 0, r80: 0, r90: 0, s50: 0, s80: 0, s90: 0 }; }
function addCurve(t, s) { if (!s) return; t.n++; t.rps += s.rps; t.r50 += s.ranges.r50; t.r80 += s.ranges.r80; t.r90 += s.ranges.r90; t.s50 += s.said.r50; t.s80 += s.said.r80; t.s90 += s.said.r90; }
// r50 / r80 / r90: how often each range held; expected: the average chance
// the curve gave it (read the two together).
function curveDone(t) { return t.n ? { n: t.n, rps: r4(t.rps / t.n), r50: r4(t.r50 / t.n), r80: r4(t.r80 / t.n), r90: r4(t.r90 / t.n), expected: { r50: r4(t.s50 / t.n), r80: r4(t.s80 / t.n), r90: r4(t.s90 / t.n) } } : { n: 0 }; }

// Per stat (and all stats): each curve's line scores and whole-curve scores,
// near lines (within one model spread of its mean) and far lines apart, and
// the players in thirds by how swingy they have been. A verdict only from
// DIST_RECORD.verdictLines scored lines a stat.
export function distributionSummary(rows, sport) {
  const groups = new Map();
  const g = (key) => groups.get(key) || groups.set(key, { rows: 0, model: tally(), market: tally(), league: tally(), near: { model: tally(), market: tally() }, far: { model: tally(), market: tally() },
    by_kind: {}, curve: { model: curveTally(), market: curveTally(), league: curveTally() }, fitted: { market: curveTally(), league: curveTally() }, sources: {}, widths: [],
    pw: { lines: 0, b0: 0, b1: 0, l0: 0, l1: 0, days: new Map() } }).get(key);
  for (const e of rows) {
    const sc = scoreRow(e, sport);
    for (const key of ['all', e[3]]) {
      const G = g(key);
      G.rows++;
      G.sources[e[11] || 'none'] = (G.sources[e[11] || 'none'] || 0) + 1;
      // Lines scored by every curve that priced them (the same lines for a fair
      // compare). Two books at the same number count once in the totals (the
      // chances are the same); each still counts in its own kind.
      const once = new Set();
      for (const l of sc.lines) {
        if (isNum(l.model) && isNum(l.market)) {
          if (!once.has(l.line)) {
            addLine(G.model, l.model, l.y); addLine(G.market, l.market, l.y);
            const side = l.far ? G.far : G.near;
            addLine(side.model, l.model, l.y); addLine(side.market, l.market, l.y);
          }
          const kind = ['pp', 'goblin', 'demon'].includes(l.kind) ? l.kind : 'book';
          const K = G.by_kind[kind] || (G.by_kind[kind] = { model: tally(), market: tally() });
          addLine(K.model, l.model, l.y); addLine(K.market, l.market, l.y);
        }
        if (isNum(l.league) && isNum(l.market) && isNum(l.model) && !once.has(l.line)) addLine(G.league, l.league, l.y);
        // His own width against the league width at the same far line.
        if (isNum(l.model_width) && isNum(l.model) && !once.has(l.line)) {
          const W = G.pw, d = (l.model - l.y) ** 2 - (l.model_width - l.y) ** 2;
          W.lines++; W.b0 += (l.model - l.y) ** 2; W.b1 += (l.model_width - l.y) ** 2; W.l0 += logLossOf(l.model, l.y); W.l1 += logLossOf(l.model_width, l.y);
          W.days.set(e[0], (W.days.get(e[0]) || 0) + d);
        }
        once.add(l.line);
      }
      addCurve(G.curve.model, sc.model); addCurve(G.curve.market, sc.market); addCurve(G.curve.league, sc.league);
      // Rows whose market width came from a ladder or the books' fit: that
      // width and the league's on the same rows (the width check).
      if (sc.market && sc.league && e[11] && e[11] !== 'league') { addCurve(G.fitted.market, sc.market); addCurve(G.fitted.league, sc.league); }
      if (isNum(e[14]) && sc.model) G.widths.push([e[14], sc]);
    }
  }
  const out = {};
  for (const [key, G] of groups) {
    const model = done(G.model), market = done(G.market);
    // Players in thirds by width ratio (his past spread / the model's).
    const ws = G.widths.slice().sort((a, b) => a[0] - b[0]);
    const thirds = ws.length >= 30 ? [0, 1, 2].map((i) => {
      const part = ws.slice(Math.floor((i * ws.length) / 3), Math.floor(((i + 1) * ws.length) / 3));
      const m = tally(), k = tally(), cm = curveTally();
      for (const [, sc] of part) {
        const once = new Set();
        for (const l of sc.lines) if (isNum(l.model) && isNum(l.market) && !once.has(l.line)) { once.add(l.line); addLine(m, l.model, l.y); addLine(k, l.market, l.y); }
        addCurve(cm, sc.model);
      }
      return { third: ['steady', 'middle', 'swingy'][i], rows: part.length, width_ratio: [r2(part[0][0]), r2(part[part.length - 1][0])], model: done(m), market: done(k), model_ranges: curveDone(cm) };
    }) : null;
    const enough = model.lines >= DIST_RECORD.verdictLines;
    out[key] = {
      rows: G.rows, market_sources: G.sources,
      lines: { model, market, market_at_league_width: done(G.league), near: { model: done(G.near.model), market: done(G.near.market) }, far: { model: done(G.far.model), market: done(G.far.market) },
        by_kind: Object.fromEntries(Object.entries(G.by_kind).map(([k, v]) => [k, { model: done(v.model), market: done(v.market) }])) },
      curve: { model: curveDone(G.curve.model), market: curveDone(G.curve.market), market_at_league_width: curveDone(G.curve.league) },
      width_check: widthCheck(G.fitted),
      player_width_check: playerWidthLive(G.pw),
      ...(thirds ? { by_width: thirds } : {}),
      verdict: !enough ? `Too few graded lines (${model.lines} of ${DIST_RECORD.verdictLines}) to compare the curves yet.`
        : model.brier < market.brier ? `At ${model.lines} posted lines our model's curve scored better than the market's (Brier ${model.brier} vs ${market.brier}).`
        : `At ${model.lines} posted lines the market's curve scored better than our model's (Brier ${market.brier} vs ${model.brier}).`,
    };
  }
  return out;
}

// The market's fitted width (a Kalshi / Polymarket ladder or a fit across
// books' lines) against the league width on the same graded rows: the page
// and the MCP use the fitted width for a stat only once it scores better
// (lower ranked probability score) on DIST_RECORD.verdictLines+ rows.
function widthCheck(f) {
  const fit = curveDone(f.market), league = curveDone(f.league);
  const trusted = fit.n >= DIST_RECORD.verdictLines && fit.rps < league.rps;
  return { rows: fit.n, fitted: fit, league, trusted,
    verdict: fit.n < DIST_RECORD.verdictLines ? `Too few graded rows with a fitted width (${fit.n} of ${DIST_RECORD.verdictLines}); the league width is used.`
      : trusted ? `The fitted width scored better than the league width on ${fit.n} rows (${fit.rps} vs ${league.rps}); it is used.` : `The league width scored better than the fitted width on ${fit.n} rows (${league.rps} vs ${fit.rps}); the league width is used.` };
}
// His own width (sports-model-12) against the league width at the graded far
// lines where the model used it: Brier, log loss and the Brier gain per line
// with its standard error (lines on one date counted together). `losing`
// once DIST_RECORD.verdictLines lines show it worse by more than the noise:
// the data job then refits the model without it for that stat.
function playerWidthLive(W) {
  if (!W.lines) return { lines: 0, losing: false, verdict: 'No graded line used his own width yet.' };
  const n = W.lines, gain = (W.b0 - W.b1) / n, se = Math.sqrt([...W.days.values()].reduce((a, v) => a + v * v, 0)) / n;
  const losing = n >= DIST_RECORD.verdictLines && gain < -se;
  return { lines: n, without: { brier: r4(W.b0 / n), log_loss: r4(W.l0 / n) }, with: { brier: r4(W.b1 / n), log_loss: r4(W.l1 / n) }, gain: { brier: r6(gain), se: r6(se) }, losing,
    verdict: n < DIST_RECORD.verdictLines ? `Too few graded lines with his own width (${n} of ${DIST_RECORD.verdictLines}) to judge it live yet.`
      : losing ? `His own width scored worse than the league width on ${n} graded lines (Brier ${r4(W.b1 / n)} vs ${r4(W.b0 / n)}); the model stops using it for this stat.`
      : `His own width held up on ${n} graded lines (Brier ${r4(W.b1 / n)} vs ${r4(W.b0 / n)} with the league width).` };
}
// The stats where the live record says to stop using his own width, with
// why (the data job passes this to buildModel as playerWidthBlocked).
export const playerWidthLosing = (summary) => Object.fromEntries(Object.entries(summary || {}).filter(([k, v]) => k !== 'all' && v?.player_width_check?.losing)
  .map(([k, v]) => [k, `the live record scored it worse than the league width on ${v.player_width_check.lines} far lines`]));
// The stats whose fitted market width earned its place (ingest copies this
// into status.integrity.distributions so a page read costs no extra file).
export const trustedWidthStats = (summary) => Object.entries(summary || {}).filter(([k, v]) => k !== 'all' && v?.width_check?.trusted).map(([k]) => k);

export async function updateDistributionRecord({ store, sport, games, rows, now = Date.now() }) {
  const frozen = await readSportsJson(store, sportsKey('distributions', { sport })).catch(() => null);
  const prior = await readSportsJson(store, sportsKey('distribution-record', { sport })).catch(() => null);
  if (!frozen) return { record: prior, added: 0, state: 'nothing_frozen' };
  const { record, added, voided, waiting, changed } = gradeDistributions({ frozen, prior, sport, games, rows, now });
  return { record: { schema_version: 1, ...record }, added, voided, waiting, changed, state: 'ok' };
}

export const loadDistributionRecord = (store, sport) => readSportsJson(store, sportsKey('distribution-record', { sport })).catch(() => null);

// The record read for the route and the MCP: the summary (one stat or all),
// with the newest graded rows when asked.
export function recordView(record, { stat = null, limit = 0 } = {}) {
  if (!record) return { state: 'empty', note: 'No graded curves yet: the hourly scan freezes them before each game and the data job grades them after.' };
  const S = record.summary || {};
  const rows = limit ? (record.rows || []).filter((e) => !stat || e[3] === stat).slice(-limit).reverse().map((e) => Object.fromEntries(['date', 'game_id', 'player_id', 'stat', 'actual', 'model_mean', 'model_variance', 'cal_a', 'cal_b', 'market_center', 'market_sd', 'market_source', 'league_sd', 'lines', 'width_ratio'].map((k, i) => [k, e[i]]))) : [];
  return { state: 'ok', version: record.version, generated_utc: record.generated_utc, rows_graded: (record.rows || []).length,
    summary: stat ? { [stat]: S[stat] || null, all: S.all || null } : S, ...(rows.length ? { recent: rows } : {}),
    note: 'Lines: Brier score and log loss at every posted line both curves priced (lower is better). Curve: ranked probability score of the whole curve and how often its 25-75th / 10-90th / 5-95th ranges held (r50 / r80 / r90), against the chance the curve itself gave them (expected). market_at_league_width: the same center with the league width, to show what the fitted width adds.' };
}
