// The automatic Stop (2027-01-13; the owner's pick on the "Limits for the
// whole book" card of 2026-12-23; docs/owner-controls.md "The automatic
// Stop"). It presses Stop new trades by itself on a day that looks broken.
// Any one of these, counted for one New York day, presses it:
//   trades   30 new trades (engines and Top Picks). The core engines are left
//            out: they buy only at their monthly rebalance.
//   refused  5 different orders refused by Webull. Repeat tries of one order
//            count once.
//   loss     the account down 2% since its last reading of the day before.
// Sales keep going. New trades wait, on every side the Owner's own Stop holds
// (Top Picks, every engine, the Webull paper account), until the Owner presses
// Resume; the counts then start again from that moment, so what the Owner has
// already seen can't press it twice. A buy already taken in with no order
// working at Webull is dropped (lib/owner-controls.mjs mirrorOpenGate
// `waiting`); one that is working goes on.
//
// The Webull mirror runs it, before each run takes in new trades and again
// after its orders (lib/webull-mirror.mjs): it holds both records, every order
// and the account value. With the site down nothing runs it, and nothing
// reaches Webull either. Replayed on the saved days (Oct 21 to Dec 22, 2026)
// it would never have pressed: the busiest day had 13 new trades, the most
// different refused orders in a day was one, and the worst day of closed
// trades lost $3,603. Pure: the clock and the records are passed in.
import { etClock, addSessions, sessionForDate } from "./us-equity-calendar.mjs";

export const AUTO_STOP = Object.freeze({ newTrades: 30, refused: 5, downPct: 2 });
export const AUTO_STOP_KINDS = Object.freeze(["trades", "refused", "loss"]);
export const AUTO_STOP_BY = "the automatic Stop";

const OFF_RE = /^(?:0|false|off|no)$/i;
// The off switch (Owner Settings OWNER_AUTO_HALT, on unless off). At request
// time a value in the Vercel environment wins, else the saved setting.
export function autoStopOn(values = {}, env = process.env) {
  const pinned = env.OWNER_AUTO_HALT;
  if (pinned != null && String(pinned).trim() !== "") return !OFF_RE.test(String(pinned).trim());
  return values?.OWNER_AUTO_HALT !== false;
}

const num = (v) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) ? n : null; };
const dateOf = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };

// When the Owner last lifted a Stop today (Resume, or Undo of a Stop), in ms,
// or null. Any Stop counts: whoever pressed it, the Owner has looked since.
export function lastResumeMs(doc, nowMs = Date.now()) {
  const today = etClock(nowMs).date;
  const log = Array.isArray(doc?.log) ? doc.log : [];
  const stops = new Set(log.filter((l) => l?.act === "stop" || l?.act === "autostop").map((l) => l.id));
  const at = [
    ...(Array.isArray(doc?.past) ? doc.past : []).filter((p) => p?.kind === "stop").map((p) => p.ended),
    ...log.filter((l) => l?.act === "undo" && stops.has(l.of)).map((l) => l.at),
  ].filter((iso) => dateOf(iso) === today).map((iso) => Date.parse(iso));
  return at.length ? Math.max(...at) : null;
}

// New trades opened today on the records (Top Picks' and the engines', open
// and closed), after `sinceMs`. A trade two records carry counts once.
export function newTradesToday(records, { nowMs = Date.now(), sinceMs = null, isCore = () => false } = {}) {
  const today = etClock(nowMs).date, ids = new Set();
  for (const rec of Array.isArray(records) ? records : []) for (const e of [...(Array.isArray(rec?.open) ? rec.open : []), ...(Array.isArray(rec?.closed) ? rec.closed : [])]) {
    const ms = Date.parse(e?.entryDate);
    if (!e?.symbol || !Number.isFinite(ms) || etClock(ms).date !== today || (sinceMs != null && ms <= sinceMs)) continue;
    if (e.engine && isCore(String(e.engine))) continue;
    ids.add(e.engine && e.tradeId ? String(e.tradeId) : [e.engine || "picks", e.symbol, e.side || "", e.entryDate].join("|"));
  }
  return ids.size;
}

// Different orders Webull refused today. One order is one trade's buy, sale
// or resting stop, however often it was tried; one already refused before
// `sinceMs` is not new. An order sent while the market was shut, or never
// sent at all, is not a refusal. A resting stop counts only when its day-only
// form was refused too: a refused good-till-cancelled stop is re-sent as a
// day order by design.
const REFUSED = new Set(["REJECTED", "FAILED"]);
export function refusedToday(ledger, { nowMs = Date.now(), sinceMs = null } = {}) {
  const today = etClock(nowMs).date;
  let n = 0;
  for (const t of Object.values(ledger?.trades || {})) for (const [phase, list] of [["entry", t?.entryAttempts], ["exit", t?.exitAttempts], ["stop", t?.stopAttempts]]) {
    const at = (Array.isArray(list) ? list : []).filter((a) => a && REFUSED.has(a.status) && !a.marketClosed && !a.notSent && dateOf(a.sentIso) === today && (phase !== "stop" || a.tif === "DAY")).map((a) => Date.parse(a.sentIso));
    if (at.length && (sinceMs == null || Math.min(...at) > sinceMs)) n++;
  }
  return n;
}

// The account value the engines size from (the Owner's own trades taken out
// when NAV_WITHOUT_OWNER is on), with its time. Taking them out needs their
// prices at the same moment. `stale`: it was done with an earlier run's
// prices or at cost (lib/webull-mirror.mjs engineNavFields, ownerPnlFrom).
// `unpriced`: that many of the Owner's open trades had no Webull price and sit
// at cost in it.
function valueOf(account) {
  const nav = num(account?.engineNav) ?? num(account?.nav);
  if (!(nav > 0) || !dateOf(account.asOf)) return null;
  const lessOwner = account.navLessOwner === true, unpriced = lessOwner ? num(account.ownerUnpriced) || 0 : 0;
  return { nav, asOf: account.asOf, lessOwner, ...(unpriced ? { unpriced } : {}), ...(lessOwner && account.ownerPnlFrom !== "marks" ? { stale: true } : {}) };
}
// Two values may be compared only when the Owner's trades are out of both in
// the same way. Otherwise a move in a hand trade reads as the engines' own:
// a put $250,000 down whose price goes missing would look like a 2.5% loss.
const comparable = (a, b) => !!a && !!b && !a.stale && !b.stale && (a.lessOwner === true) === (b.lessOwner === true) && (a.unpriced || 0) === (b.unpriced || 0);
// The last trading day on or before `date`.
function lastSession(date) {
  let d = date;
  for (let i = 0; i < 10 && sessionForDate(d)?.open === false; i++) d = new Date(Date.parse(d + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
  return d;
}
// The value today is measured from: today's saved one; else the last reading
// before today, when no whole trading day lies between (never across an
// outage); else this first reading. A Resume, the Owner's trades being
// switched in or out of the value, or a price found for one that had none,
// starts it again at this reading. A stale value never starts a day.
export function dayBase(saved, before, now, { nowMs = Date.now(), sinceMs = null } = {}) {
  const today = etClock(nowMs).date, mine = saved?.date === today ? saved.base || null : null;
  if (!now) return mine;
  const same = (b) => !!b && !b.stale && (b.lessOwner === true) === now.lessOwner && (now.stale || (b.unpriced || 0) <= (now.unpriced || 0));
  const start = now.stale ? null : now;
  if (mine) return same(mine) && (sinceMs == null || Date.parse(mine.asOf) > sinceMs) ? mine : start;
  if (sinceMs == null && same(before)) {
    const d = dateOf(before.asOf), next = d < today ? addSessions(lastSession(d), 1) : null;
    if (next && next >= lastSession(today)) return before;
  }
  return start;
}

const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");
// Why it pressed, in the Owner's words.
export function autoStopText(hits) {
  return (hits || []).map((h) => (h.kind === "trades" ? `${h.n} new trades today (the limit is ${AUTO_STOP.newTrades})`
    : h.kind === "refused" ? `${h.n} different orders refused by Webull today (the limit is ${AUTO_STOP.refused})`
    : `the account is down ${h.pct.toFixed(1)}% today, about ${usd(h.usd)} (the limit is ${AUTO_STOP.downPct}%)`)).join("; ");
}

// The day so far: { day, hits, unjudged, maybeLoss }. `day` is saved on the
// Webull ledger (`autoStop`: the date, the value the day started from, the
// three counts) and shown on the controls; `hits` lists the limits reached,
// worst first. `unjudged`: the value was read, but the Owner's own trades are
// not out of it the way they are out of the starting value, so the loss is not
// judged and the saved numbers stay; `maybeLoss`: it would be 2% or more.
//   saved    the ledger's last `autoStop`
//   before   the ledger's account reading before this run's
//   account  this run's reading, or null when it could not be read (the loss is
//            then not judged; the saved numbers stay)
export function autoStopDay({ saved = null, before = null, account = null, ledger = null, records = [], isCore = () => false, nowMs = Date.now(), sinceMs = null } = {}) {
  const today = etClock(nowMs).date, now = valueOf(account);
  const base = dayBase(saved, valueOf(before), now, { nowMs, sinceMs });
  const judged = comparable(now, base), unjudged = !!now && !judged;
  const fall = now && base ? base.nav - now.nav : null, maybeLoss = unjudged && fall != null && (fall / base.nav) * 100 >= AUTO_STOP.downPct;
  const down = judged ? fall : null, pct = down == null ? null : (down / base.nav) * 100;
  const trades = newTradesToday(records, { nowMs, sinceMs, isCore }), refused = refusedToday(ledger, { nowMs, sinceMs });
  const hits = [];
  if (pct != null && pct >= AUTO_STOP.downPct) hits.push({ kind: "loss", pct, usd: down });
  if (refused >= AUTO_STOP.refused) hits.push({ kind: "refused", n: refused });
  if (trades >= AUTO_STOP.newTrades) hits.push({ kind: "trades", n: trades });
  const kept = saved?.date === today ? saved : null;
  return {
    hits, unjudged, maybeLoss,
    day: { date: today, checkedIso: new Date(nowMs).toISOString(), sinceIso: sinceMs == null ? null : new Date(sinceMs).toISOString(), base: base || null, trades, refused,
      downPct: pct == null ? kept?.downPct ?? null : Math.round(pct * 100) / 100, valueIso: judged ? now.asOf : kept?.valueIso ?? null },
  };
}
