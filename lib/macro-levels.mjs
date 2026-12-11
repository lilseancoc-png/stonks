// Daily macro levels for macro-history.json (2026-11-08).
//
// The site used to keep only five closes per day (2Y, 10Y, 30Y, DXY, VIX) for
// 90 days, and the market tape's inputs were recomputed every build and lost.
// These helpers add the LEVELS the regime reads, one small row per ET day,
// so a later study can ask "what did the tape look like on the day of each
// pick?" without rebuilding it: the VIX curve (9-day, 30-day, 3-month, VVIX),
// crude, gold, MOVE, the high-yield spread, the universe put/call ratios,
// Fear & Greed, and the regime's own verdict. Pure; no fetch.

export const MACRO_HISTORY_KEEP = 260;
// The VIX percentile shown on Market Analysis keeps reading the trailing 90
// sessions even though the file now holds a year.
export const VIX_RANK_WINDOW = 90;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const leg = (l) => num(l?.value);

// Fields known at the first (pre-fetch) upsert: everything on macroBackdrop.
export const MACRO_LEVEL_LEG_KEYS = ["twoY", "tenY", "thirtyY", "dxy", "vix"];
export function macroLevelsFromBackdrop(macroBackdrop) {
  const m = macroBackdrop || {};
  const out = {};
  const vt = m.vixTerm || null;
  if (num(vt?.short) != null) out.vix9d = r2(vt.short);
  if (num(vt?.mid) != null) out.vix3m = r2(vt.mid);
  if (num(vt?.ratio) != null) out.vixRatio = Math.round(vt.ratio * 1000) / 1000;
  if (leg(m.crude) != null) out.crude = r2(leg(m.crude));
  if (leg(m.gold) != null) out.gold = r2(leg(m.gold));
  if (leg(m.move) != null) out.move = r2(leg(m.move));
  if (leg(m.credit) != null) out.hy = r2(leg(m.credit));
  return out;
}

// Fields known only after the chains and the tape are in: VVIX (overnight
// sweep), put/call, Fear & Greed and the regime verdict.
export function macroLevelsLate({ globalMarkets = null, putCall = null, fearGreed = null, macroRegime = null } = {}) {
  const out = {};
  const bars = globalMarkets?.["^VVIX"]?.bars;
  if (Array.isArray(bars) && bars.length) {
    const last = [...bars].reverse().find((b) => num(b?.c) != null);
    if (last) out.vvix = r2(last.c);
  }
  if (num(putCall?.oiRatio) != null) out.pcOi = r2(putCall.oiRatio);
  if (num(putCall?.volRatio) != null) out.pcVol = r2(putCall.volRatio);
  const fg = num(fearGreed?.score ?? fearGreed?.value ?? fearGreed?.now?.value);
  if (fg != null) out.fg = Math.round(fg);
  if (typeof macroRegime?.state === "string") out.regime = macroRegime.state;
  if (num(macroRegime?.stress) != null) out.stress = r2(macroRegime.stress);
  return out;
}

// Merge `levels` into today's entry without clobbering a value an earlier
// same-day build already recorded (a later flaked leg must not blank it).
export function mergeMacroLevels(history, today, levels) {
  if (!history || !Array.isArray(history.entries) || !today || !levels) return history;
  const entries = history.entries.slice();
  let idx = entries.findIndex((e) => e && e.date === today);
  if (idx < 0) { entries.push({ date: today }); idx = entries.length - 1; }
  const next = { ...entries[idx] };
  for (const [k, v] of Object.entries(levels)) {
    if (v == null) continue;
    next[k] = v;
  }
  entries[idx] = next;
  entries.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { ...history, entries: entries.slice(-MACRO_HISTORY_KEEP) };
}

// Past rows hold the CLOSE (2026-12-11 data check). Each row used to keep the
// last build's reading of the day: the 16:10 ET bake reads the VIX family
// before Cboe's 16:15 settlement (2026-11-20: VIX 40.03 kept, close 35.89),
// and while the Treasury feed was down the 2Y fallback (FRED, a business
// day late) was stamped as today, so 2026-12-01..07 lagged 1-2 sessions.
// Weekend and holiday builds also wrote copies of the prior session.
// repairMacroHistory, run every build, sets each PAST row's 2Y from the
// Treasury par curve and its VIX, VIX 9-day, VIX 3-month and VVIX from the
// daily closes the build already holds, drops rows for days the market was
// closed, and adds a session the builds missed when its closes are all
// there. Today's row is left as the latest reading. `closes` maps a field
// to { "YYYY-MM-DD": value }; `isSession(date)` says whether NYSE traded.
// Pure; no fetch.
export const MACRO_REPAIR_FIELDS = ["twoY", "tenY", "thirtyY", "dxy", "vix", "vix9d", "vix3m", "vvix"];
// Only these overwrite a stored value; 10Y / 30Y / DXY sit within a couple
// of basis points of their closes already and come from other feeds, so
// they are used only to fill a missing session.
const MACRO_REPAIR_OVERWRITE = new Set(["twoY", "vix", "vix9d", "vix3m", "vvix"]);
const RATE_FIELDS = new Set(["twoY", "tenY", "thirtyY"]);
// Fields a missed session must have before it is added back.
const MACRO_FILL_NEEDS = ["twoY", "tenY", "vix"];

export function closesByDate(rows, { date = "t", value = "c" } = {}) {
  const out = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const d = String(r?.[date] ?? "").slice(0, 10), v = Number(r?.[value]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(v)) out[d] = v;
  }
  return out;
}

export function repairMacroHistory(history, { today, isSession = null, closes = {} } = {}) {
  if (!history || !Array.isArray(history.entries) || !today) return { history, changed: 0, dropped: 0, added: 0 };
  const open = (d) => (typeof isSession === "function" ? isSession(d) !== false : true);
  const val = (field, d) => {
    const v = closes?.[field]?.[d];
    if (!Number.isFinite(v)) return null;
    return RATE_FIELDS.has(field) ? Math.round(v * 1000) / 1000 : r2(v);
  };
  let changed = 0, dropped = 0, added = 0;
  const kept = [];
  for (const e of history.entries) {
    if (!e || typeof e.date !== "string") continue;
    if (!open(e.date)) { dropped++; continue; }
    if (e.date >= today) { kept.push(e); continue; }
    let next = e;
    for (const field of MACRO_REPAIR_OVERWRITE) {
      const v = val(field, e.date);
      if (v == null || e[field] === v) continue;
      if (next === e) next = { ...e };
      next[field] = v;
    }
    if (next !== e) {
      if (num(next.vix) != null && num(next.vix3m) > 0) next.vixRatio = Math.round((next.vix / next.vix3m) * 1000) / 1000;
      changed++;
    }
    kept.push(next);
  }
  // Missed sessions inside the file's span, added back from their closes.
  const have = new Set(kept.map((e) => e.date));
  const first = kept.length ? kept[0].date : null;
  if (first) {
    const dates = new Set();
    for (const field of MACRO_FILL_NEEDS) for (const d of Object.keys(closes?.[field] || {})) dates.add(d);
    for (const d of dates) {
      if (d <= first || d >= today || have.has(d) || !open(d)) continue;
      if (!MACRO_FILL_NEEDS.every((f) => val(f, d) != null)) continue;
      const row = { date: d };
      for (const field of MACRO_REPAIR_FIELDS) { const v = val(field, d); if (v != null) row[field] = v; }
      if (num(row.vix3m) > 0) row.vixRatio = Math.round((row.vix / row.vix3m) * 1000) / 1000;
      kept.push(row);
      have.add(d);
      added++;
    }
  }
  kept.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!changed && !dropped && !added) return { history, changed, dropped, added };
  return { history: { ...history, entries: kept.slice(-MACRO_HISTORY_KEEP) }, changed, dropped, added };
}

// The most recent row strictly before `today` (the previous session's close).
export function previousMacroClose(history, today) {
  return (history?.entries || []).filter((e) => e && e.date < today).pop() || null;
}
