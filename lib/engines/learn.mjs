// Strategy engines: self-enforcement and learning. Each engine keeps its own
// compact outcome log (real trades and "shadow" trades: setups it saw but
// did not take) and adjusts itself from it, inside fixed bounds:
//   - a losing-streak brake that pauses new trades (the engine keeps
//     shadow-trading, and resumes when the pause ends),
//   - a mute for a setup whose whole record is clearly losing (40+ results),
//     lifted only when 40+ shadow trades opened after the mute clearly win,
//   - a stand-down in a market type that keeps losing, lifted the same way,
//   - an entry bar that moves up when trades just over the bar lose and
//     higher-scoring trades did better, and down when setups just under it
//     would have won.
// A mute, a stand-down and a bar move each need a result that is unlikely to
// be luck (an average 1.5 to 2.5 standard errors from zero, by rule), because
// option results are noisy and a rule that reacts to every bad week just
// trades less at the wrong times (the first history test showed exactly that).
//
// A setup marked `probation` in the registry starts muted: it is tracked on
// shadow from day one and earns its way in by the same lift rule.
//
// Every change bumps the engine's rules version, is written to its change
// log, and is stamped on new trades so the record can be split by it.
// Learning can only restrict an engine or move its bar inside [min, max]:
// it never adds slots, size, setups or data, and never touches Top Picks.
//
// Share trades (2026-11-17) move far less than options: a 3% stock move is a
// 15-30% option move. Their results count LEARN.sharesScale times in the
// rules above, so the same thresholds mean about the same thing for both;
// the page shows them in their own % (learnView splits them out).
//
// The same code runs in the history test (learning on vs off).
// Pure. No network, no AI.

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const DAY = 86400000;

export const LEARN = Object.freeze({
  kept: 500,                    // outcomes kept per engine
  brakeLosses: 5,               // this many real losses in a row pauses the engine ...
  brakeAvgN: 8, brakeAvg: -20,  // ... or the last 8 real trades averaging -20% or worse
  pauseSessions: 5,
  look: 40,                     // results judged for a market-type stand-down
  minN: 20,                     // fewest results before it can fire
  loseAvg: -10,                 // average at or under this ...
  loseT: -2,                    // ... and at least 2 standard errors under zero
  holdSessions: 20,             // a mute or stand-down lasts at least this long
  setupN: 40, setupAvg: -8, setupT: -2.5, // a setup is muted on its whole record: 40+ results, clearly losing
  liftN: 20, liftAvg: 0,        // a stand-down lifts when the shadow trades opened since break even
  // A setup that started on shadow needs real proof: 40+ shadow trades
  // averaging +5% or better, at least 1.5 standard errors above zero.
  probationLiftN: 40, probationLiftAvg: 5, probationLiftT: 1.5,
  barEvery: 10, barLook: 40, barBand: 8, barN: 10, barLose: -8, barWin: 5, barT: 1.5, barBetter: 5,
  logKept: 60,
  sharesScale: 5,               // a share result counts 5x in the rules (about the leverage of the engines' 0.5-0.7 delta options)
});

export function addWeekdays(date, n) {
  let ms = Date.parse(date + "T12:00:00Z"), left = n;
  while (left > 0) { ms += DAY; const d = new Date(ms).getUTCDay(); if (d !== 0 && d !== 6) left--; }
  return new Date(ms).toISOString().slice(0, 10);
}

function weekdaysApart(from, to) {
  const a = Date.parse(String(from).slice(0, 10) + "T12:00:00Z"), b = Date.parse(String(to).slice(0, 10) + "T12:00:00Z");
  if (!fin(a) || !fin(b) || b <= a) return 0;
  let n = 0;
  for (let ms = a + DAY; ms <= b; ms += DAY) { const d = new Date(ms).getUTCDay(); if (d !== 0 && d !== 6) n++; }
  return n;
}

export function newEngineState(spec) {
  const setups = {};
  for (const [key, s] of Object.entries(spec.setups || {})) if (s.probation) setups[key] = { muted: true, since: null, probation: true };
  return { bar: spec.bar.base, v: 1, rules: spec.rules?.n || 1, rulesKey: spec.rules?.key ?? null, paused: null, setups, cells: {}, outcomes: [], log: [], seen: {}, cooldown: {}, shadow: { open: [], closed: [] }, realSinceBar: 0 };
}
// A hand-made rule change (the registry's `rules: { n, note }`) reaches an
// engine that is already running: the rules version goes up by one and the
// note is written to the change log, exactly like a change the engine makes
// itself, so the record can be split at that point. An engine more than one
// rules step behind gets every skipped note (`rules.before`) in that one
// change, oldest first. A rules `key` that changes at the same rules number
// (an Owner Settings fix switched off or back on) is a change too, logged
// with `rules.switchNote`; a state written before keys existed just takes
// the key. The change's date and version are kept on `rulesFrom` too, so the
// live-against-test table can still split the record there after the change
// has dropped off the 60-entry log. Returns the change made.
const markRules = (es) => { es.rulesFrom = { date: es.log[0].date, v: es.log[0].v }; };
export function adoptRules(es, spec, today) {
  const r = spec.rules || null, want = r?.n || 1, have = es.rules || 1, key = r?.key ?? null;
  if (have < want) {
    const notes = [];
    for (let x = r; x && (x.n || 1) > have; x = x.before) notes.unshift(x.note || "Rules changed.");
    const text = notes.join(" ");
    es.rules = want; es.rulesKey = key;
    change(es, spec, today, "rules", text); markRules(es);
    return { kind: "rules", text };
  }
  if (key == null || es.rulesKey === key) return null;
  if (es.rulesKey == null) { es.rulesKey = key; return null; }
  es.rulesKey = key;
  const text = r.switchNote || "Rules changed.";
  change(es, spec, today, "rules", text); markRules(es);
  return { kind: "rules", text };
}
export const rulesVersion = (spec, es) => `${spec.tag}-${es?.v || 1}`;

const avg = (rows) => (rows.length ? rows.reduce((a, r) => a + r.p, 0) / rows.length : null);
const winRate = (rows) => (rows.length ? rows.filter((r) => r.p > 0).length / rows.length : null);
// The average in standard errors from zero.
export function tStat(rows) {
  const n = rows.length; if (n < 3) return null;
  const m = avg(rows), sd = Math.sqrt(rows.reduce((a, r) => a + (r.p - m) ** 2, 0) / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : null;
}
const losing = (rows) => rows.length >= LEARN.minN && avg(rows) <= LEARN.loseAvg && (tStat(rows) ?? 0) <= LEARN.loseT;
const sign = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`;
// Market types in plain words for the change log (the Regime Lab's labels).
const CELL_NAMES = { "up-calm": "trending-up, calm", "up-stressed": "trending-up, stressed", "down-calm": "trending-down, calm", "down-stressed": "trending-down, stressed", "chop-calm": "choppy, calm", "chop-stressed": "choppy, stressed" };
const cellName = (cell) => CELL_NAMES[cell] || `"${cell}"`;

function change(es, spec, date, kind, text) {
  es.v = (es.v || 1) + 1;
  es.log.unshift({ date, v: `${spec.tag}-${es.v}`, kind, text });
  if (es.log.length > LEARN.logKept) es.log.length = LEARN.logKept;
}

// Record one finished trade (real or shadow) on the engine's outcome log.
export function observe(es, trade, { shadow = false } = {}) {
  if (!fin(trade?.optionPnlPct)) return;
  es.outcomes.push({
    d: String(trade.exitDate || "").slice(0, 10), e: String(trade.entryDate || "").slice(0, 10), s: trade.setup, side: trade.side === "put" ? "p" : "c",
    sc: trade.score ?? null, p: Math.round(trade.optionPnlPct * 10) / 10, c: trade.regime?.cell || null,
    sh: shadow ? 1 : 0, why: shadow ? trade.shadowWhy || null : null,
    ...(trade.contract?.structure === "shares" ? { i: "s" } : {}),
    // A labeled test (the extreme-fear bounce, 2026-11-19) is kept on the
    // log but never moves the engine's own rules: it is there to gather its
    // record, not to pause, re-bar or mute the engine (adapt skips it).
    ...(trade.test ? { t: 1 } : {}),
  });
  if (es.outcomes.length > LEARN.kept) {
    const cut = es.outcomes.length - LEARN.kept;
    const cutReal = es.outcomes.slice(0, cut).filter((o) => !o.sh && !o.t).length;
    es.outcomes.splice(0, cut);
    // The brake's bookmark counts real outcomes, so it moves with the cut
    // (the measure-only copy's bookmark too).
    if (es.brakeAt) es.brakeAt = Math.max(0, es.brakeAt - cutReal);
    if (es.learnWould?.brakeAt) es.learnWould.brakeAt = Math.max(0, es.learnWould.brakeAt - cutReal);
  }
  if (!shadow && !trade.test) es.realSinceBar = (es.realSinceBar || 0) + 1;
}

// Apply the rules above. Returns the changes made this call.
// parts: which rules run (all by default; the history test switches them one
// at a time to see what each is worth).
export function adapt(es, spec, { today, parts = null } = {}) {
  const on = (k) => !parts || parts[k] !== false;
  const made = [];
  // Share results on the option scale (LEARN.sharesScale), for the rules only;
  // a change note that quotes an average says so.
  const scaled = es.outcomes.some((o) => o.i === "s");
  const note = (kind, raw) => { const text = scaled && /averaged/.test(raw) ? `${raw} (Share results count ${LEARN.sharesScale}x in these averages.)` : raw; change(es, spec, today, kind, text); made.push({ kind, text }); };
  const all = es.outcomes.filter((o) => !o.t).map((o) => (o.i === "s" ? { ...o, p: o.p * LEARN.sharesScale } : o)), real = all.filter((o) => !o.sh);

  // 1. Brake.
  if (!on("brake")) { /* off */ } else if (es.paused) {
    if (today >= es.paused.until) {
      const since = all.filter((o) => o.sh && o.d >= es.paused.since);
      const a = avg(since);
      es.paused = null;
      note("resume", a == null ? "Pause over: trading again." : `Pause over: trading again (shadow trades during the pause averaged ${sign(a)}).`);
      es.brakeAt = real.length;
    }
  } else {
    const fresh = real.slice(Math.min(es.brakeAt || 0, real.length));
    const lastN = fresh.slice(-LEARN.brakeLosses), lastAvg = fresh.slice(-LEARN.brakeAvgN);
    const streak = lastN.length === LEARN.brakeLosses && lastN.every((o) => o.p < 0);
    const deep = lastAvg.length === LEARN.brakeAvgN && avg(lastAvg) <= LEARN.brakeAvg;
    if (streak || deep) {
      es.paused = { since: today, until: addWeekdays(today, LEARN.pauseSessions), why: streak ? `${LEARN.brakeLosses} losses in a row` : `last ${LEARN.brakeAvgN} trades averaged ${avg(lastAvg).toFixed(1)}%` };
      note("pause", `Paused new trades for ${LEARN.pauseSessions} sessions: ${es.paused.why}. Setups are still tracked as shadow trades.`);
    }
  }

  // 2. Setups.
  for (const key of on("setups") ? Object.keys(spec.setups) : []) {
    const st = (es.setups[key] ||= { muted: false });
    const rows = all.filter((o) => o.s === key);
    if (!st.muted) {
      // A setup is judged on its whole kept record since its last lift, not
      // on its latest stretch: reacting to a bad month muted dip-buying right
      // before its best trades in the history test.
      const look = rows.filter((o) => !st.clearFrom || o.e >= st.clearFrom);
      if (look.length >= LEARN.setupN && avg(look) <= LEARN.setupAvg && (tStat(look) ?? 0) <= LEARN.setupT) {
        st.muted = true; st.since = today; st.probation = true;
        note("mute", `Stopped trading "${spec.setups[key].label}": its ${look.length} results averaged ${avg(look).toFixed(1)}% with ${Math.round(winRate(look) * 100)}% winners. It stays on shadow until it proves itself again.`);
      }
    } else {
      // Lifted only by shadow trades opened after the mute began, all of them
      // together (not the best recent stretch).
      const sh = rows.filter((o) => o.sh && (!st.since || o.e >= st.since));
      const held = !st.since || weekdaysApart(st.since, today) >= LEARN.holdSessions;
      if (held && sh.length >= LEARN.probationLiftN && avg(sh) >= LEARN.probationLiftAvg && (tStat(sh) ?? 0) >= LEARN.probationLiftT) {
        const was = !st.since;
        st.muted = false; st.since = null; st.probation = false; st.clearFrom = today;
        note("unmute", `${was ? "Started trading" : "Trading"} "${spec.setups[key].label}"${was ? "" : " again"}: its ${sh.length} shadow results since averaged ${sign(avg(sh))}.`);
      }
    }
  }

  // 3. Market types.
  const cells = on("cells") ? [...new Set(all.map((o) => o.c).filter(Boolean))] : [];
  for (const cell of cells) {
    const st = (es.cells[cell] ||= { off: false });
    const rows = all.filter((o) => o.c === cell);
    if (!st.off) {
      const look = rows.filter((o) => !st.clearFrom || o.e >= st.clearFrom).slice(-LEARN.look);
      if (losing(look)) {
        st.off = true; st.since = today;
        note("stand-down", `Standing down in ${cellName(cell)} markets: the last ${look.length} results there averaged ${avg(look).toFixed(1)}%. Setups there stay on shadow.`);
      }
    } else {
      const sh = rows.filter((o) => o.sh && o.e >= st.since);
      if (weekdaysApart(st.since, today) >= LEARN.holdSessions && sh.length >= LEARN.liftN && avg(sh) >= LEARN.liftAvg) {
        st.off = false; st.since = null; st.clearFrom = today;
        note("stand-up", `Trading in ${cellName(cell)} markets again: the ${sh.length} shadow results there since averaged ${sign(avg(sh))}.`);
      }
    }
  }

  // 4. The entry bar.
  // A standing engine (Fundamentals) enters by rank, so it has no bar to move.
  if (!spec.standing && on("bar") && (es.realSinceBar || 0) >= LEARN.barEvery) {
    es.realSinceBar = 0;
    const recent = real.slice(-LEARN.barLook).filter((o) => fin(o.sc));
    const justOver = recent.filter((o) => o.sc >= es.bar && o.sc < es.bar + LEARN.barBand);
    const higher = recent.filter((o) => o.sc >= es.bar + LEARN.barBand);
    const justUnder = all.slice(-LEARN.barLook * 2).filter((o) => o.sh && o.why === "below the bar" && fin(o.sc) && o.sc >= es.bar - LEARN.barBand && o.sc < es.bar);
    const overT = tStat(justOver), underT = tStat(justUnder);
    // Up: the lowest-scoring trades lose, and higher scores really did better
    // (otherwise a higher bar only means fewer trades).
    if (justOver.length >= LEARN.barN && avg(justOver) <= LEARN.barLose && overT != null && overT <= -LEARN.barT
      && higher.length >= 5 && avg(higher) >= avg(justOver) + LEARN.barBetter && es.bar < spec.bar.max) {
      const from = es.bar; es.bar = Math.min(spec.bar.max, es.bar + spec.bar.step);
      note("bar-up", `Entry bar ${from} to ${es.bar}: trades scoring ${from}-${from + LEARN.barBand - 1} averaged ${avg(justOver).toFixed(1)}%, higher scores ${sign(avg(higher))}.`);
    } else if (justUnder.length >= LEARN.barN && avg(justUnder) >= LEARN.barWin && underT != null && underT >= LEARN.barT && es.bar > spec.bar.min) {
      const from = es.bar; es.bar = Math.max(spec.bar.min, es.bar - spec.bar.step);
      note("bar-down", `Entry bar ${from} to ${es.bar}: shadow setups scoring ${es.bar}-${from - 1} averaged ${sign(avg(justUnder))}.`);
    }
  }
  return made;
}

// Measure-only (strategy review pack, 2026-12-02; ENGINES_LEARN_MEASURE).
// The rules above run on a copy of the engine's learning state
// (es.learnWould, seeded once from the live state) over the same outcome
// log, and only record what they would change. The live engine keeps its
// base entry bar, no pause, no market-type stand-down and no learned mute;
// a setup the registry starts on probation stays on shadow until the copy
// would lift it. On the 2007-2026 bench the layer cost the book about $78K
// (learning off made $835K against $757K on); the loser brake and the
// Allocator hold back losing setups with clearer rules.
// Returns the live change made (once, when it resets something) and the
// copy's changes marked `would`.
const clone = (o) => JSON.parse(JSON.stringify(o || {}));
export function adaptMeasure(es, spec, { today, parts = null } = {}) {
  if (!es.learnWould) {
    es.learnWould = { since: today, bar: es.bar ?? spec.bar.base, v: 1, paused: es.paused ? { ...es.paused } : null, setups: clone(es.setups), cells: clone(es.cells), brakeAt: es.brakeAt || 0, log: [] };
  }
  const w = es.learnWould;
  const proxy = { bar: w.bar, v: w.v, paused: w.paused, setups: w.setups, cells: w.cells, brakeAt: w.brakeAt, realSinceBar: es.realSinceBar || 0, outcomes: es.outcomes || [], log: w.log || [] };
  const would = adapt(proxy, spec, { today, parts });
  Object.assign(w, { bar: proxy.bar, v: proxy.v, paused: proxy.paused, setups: proxy.setups, cells: proxy.cells, brakeAt: proxy.brakeAt || 0, log: proxy.log });
  // The bar check's counter is the copy's now (the live bar does not move).
  es.realSinceBar = proxy.realSinceBar;
  const made = would.map((c) => ({ ...c, would: true, text: `Measure only, not applied: ${c.text}` }));
  // Put the live engine back to its base rules (once; later runs find
  // nothing to reset).
  const notes = [];
  if (es.bar !== spec.bar.base) { notes.push(`entry bar back to ${spec.bar.base} (was ${es.bar})`); es.bar = spec.bar.base; }
  if (es.paused) { notes.push("the pause is lifted"); es.paused = null; }
  for (const [cell, st] of Object.entries(es.cells || {})) if (st?.off) { notes.push(`trading in ${cellName(cell)} markets again`); st.off = false; st.since = null; }
  for (const [key, st] of Object.entries(es.setups || {})) {
    if (!st?.muted) continue;
    const reg = spec.setups?.[key];
    if (reg?.probation && w.setups?.[key]?.muted !== false) continue;
    notes.push(`"${reg?.label || key}" trading again`); st.muted = false; st.since = null; st.probation = false;
  }
  if (notes.length) {
    const text = `Learning is measure-only: ${notes.join(", ")}. The same rules still run on a copy and record what they would change.`;
    change(es, spec, today, "measure", text); made.unshift({ kind: "measure", text });
  }
  return made;
}

// A compact read of the engine's learning state for the page.
export function learnView(es, spec) {
  const rows = es.outcomes || [];
  // Options and shares apart, each in its own % (a setup can have both:
  // shares on its call side, puts on the other).
  const block = (list) => ({ n: list.length, avg: avg(list), win: winRate(list) });
  const bySetup = Object.keys(spec.setups).map((key) => {
    const r = rows.filter((o) => o.s === key && !o.sh), s = rows.filter((o) => o.s === key && o.sh);
    const st = es.setups?.[key] || {};
    const opt = (l) => l.filter((o) => o.i !== "s"), shr = (l) => l.filter((o) => o.i === "s");
    return { key, label: spec.setups[key].label, how: spec.setups[key].how, muted: !!st.muted, probation: !!st.probation, since: st.since || null,
      real: block(opt(r)), shadow: block(opt(s)), realShares: shr(r).length ? block(shr(r)) : null, shadowShares: shr(s).length ? block(shr(s)) : null };
  });
  return {
    bar: es.bar, barBase: spec.bar.base, barMin: spec.bar.min, barMax: spec.bar.max, rulesVersion: rulesVersion(spec, es),
    paused: es.paused, setups: bySetup,
    cells: Object.entries(es.cells || {}).filter(([, v]) => v.off).map(([cell, v]) => ({ cell, since: v.since })),
    log: (es.log || []).slice(0, 20), changes: Math.max(0, (es.v || 1) - 1),
    shadow: { open: es.shadow?.open?.length || 0, closed: es.shadow?.closed?.length || 0 },
    // Measure-only (2026-12-02): what the learning rules would have done.
    ...(es.learnWould ? { measureOnly: true, would: {
      since: es.learnWould.since || null, bar: es.learnWould.bar, paused: es.learnWould.paused || null,
      muted: Object.entries(es.learnWould.setups || {}).filter(([k, v]) => v?.muted && !spec.setups?.[k]?.retired).map(([k]) => spec.setups?.[k]?.label || k),
      cells: Object.entries(es.learnWould.cells || {}).filter(([, v]) => v?.off).map(([cell]) => cell),
      log: (es.learnWould.log || []).slice(0, 10),
    } } : {}),
  };
}
