// Congress hearings tagged to covered stocks (2026-12-22, owner: "implement
// 1-8", fix 5 of the look-ahead review). A hearing is a dated event the
// market can see coming: the Commerce Secretary's testimony moved the chip
// stocks in December 2026, and nothing on the event desk said it was due.
//
// Two free sources, read once a day:
//   Senate  the Senate's own committee schedule file (no key)
//   House   the Library of Congress API, api.congress.gov, which needs a free
//           key (CONGRESS_API_KEY). It also carries the Senate, so with a key
//           the Senate file is only the stand-in when that read fails.
// The API's list has no dates, so each new or changed meeting needs one more
// read; what was read is remembered (`seen`) and at most HEARING_DETAILS_MAX
// details are read a day. Stored in policy-news.json `hearings` (Owner-only).
//
// A hearing is tagged by the same topic words and company names as the
// Federal Register documents (lib/policy-news/federal-register.mjs), from its
// title and its witnesses' organizations. No AI. CONGRESS_HEARINGS=0 reads
// nothing and keeps the stored list.
import { tagDoc, AGENCY_RULES } from "./policy-news/federal-register.mjs";

export const SENATE_HEARINGS_URL = "https://www.senate.gov/general/committee_schedules/hearings.xml";
export const CONGRESS_API = "https://api.congress.gov/v3";
export const HEARINGS_VERSION = 1;
export const HEARING_DETAILS_MAX = 60;
export const HEARINGS_AHEAD_DAYS = 45;
export const HEARING_TIMEOUT_MS = 12000;
const DAY = 86400000;
const UA = "stonks-app market-data pipeline (https://mingstreet.app)";

export const hearingsOn = (env = process.env) => !/^(?:0|false|off|no)$/i.test(String(env?.CONGRESS_HEARINGS ?? "1").trim());
export const congressOf = (dateIso) => Math.floor((Number(String(dateIso).slice(0, 4)) - 1789) / 2) + 1;

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === "#") { const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " "; }
  return ENT[e.toLowerCase()] ?? m;
});
const clean = (s, n = 400) => { const t = decode(s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const field = (xml, tag) => { const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(xml); return m ? m[1] : ""; };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// "10:00 AM" → "10:00"; anything else → null.
export function clockOf(s) {
  const m = /(\d{1,2}):(\d{2})\s*([ap])\.?m/i.exec(String(s || ""));
  if (!m) return null;
  const h = (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

// A zoned instant → { date, time } in ET. A date-only value, or midnight UTC
// (how the API writes "no time yet"), gives the date with no time.
export function etParts(iso) {
  const s = String(iso || "");
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(s)?.[1];
  if (!day) return null;
  const ms = Date.parse(s);
  if (!/T/.test(s) || /T00:00(:00)?(\.0+)?Z?$/.test(s) || !Number.isFinite(ms)) return { date: day, time: null };
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// The Senate schedule file → rows. An empty schedule is one placeholder
// meeting ("No committee hearings scheduled"), which gives [].
export function parseSenateHearings(xml) {
  const s = String(xml || "");
  if (!/<css_meetings_scheduled/i.test(s)) return null;
  const out = [];
  for (const m of s.matchAll(/<meeting(?:\s[^>]*)?>([\s\S]*?)<\/meeting>/gi)) {
    const x = m[1];
    const matter = clean(field(x, "matter"));
    if (!matter || /^no committee hearings scheduled/i.test(matter)) continue;
    const iso = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(clean(field(x, "date_iso_8601")));
    const dmy = /^(\d{1,2})-([A-Z]{3})-(\d{4})/i.exec(clean(field(x, "date")));
    const date = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : dmy && MONTHS.includes(dmy[2].toUpperCase()) ? `${dmy[3]}-${String(MONTHS.indexOf(dmy[2].toUpperCase()) + 1).padStart(2, "0")}-${dmy[1].padStart(2, "0")}` : null;
    if (!date) continue;
    const sub = clean(field(x, "sub_cmte"), 120);
    const committee = clean(field(x, "committee"), 120);
    out.push({
      id: `s-${date}-${clean(field(x, "cmte_code"), 12) || committee.slice(0, 12)}-${clean(field(x, "time"), 10).replace(/\W/g, "")}`.toLowerCase(),
      chamber: "Senate", date, time: clockOf(field(x, "time")), title: matter,
      committee: `Senate ${committee}${sub ? `, ${sub}` : ""}`.trim(), witnesses: [],
      url: "https://www.senate.gov/committees/hearings_meetings.htm",
    });
  }
  return out;
}

const listOf = (v) => (Array.isArray(v) ? v : Array.isArray(v?.item) ? v.item : []);
// One API meeting → a row, or null when it is not a dated live meeting.
export function normalizeMeeting(m) {
  if (!m || typeof m !== "object" || !m.eventId) return null;
  if (/cancel|postpon/i.test(String(m.meetingStatus || ""))) return null;
  const at = etParts(m.date);
  const title = clean(m.title);
  if (!at || !title) return null;
  const chamber = String(m.chamber || "").trim() || "House";
  const congress = Number(m.congress) || congressOf(at.date);
  return {
    id: `c-${String(m.eventId).replace(/\W/g, "")}`, chamber, date: at.date, time: at.time, title,
    committee: listOf(m.committees).map((c) => clean(c?.name, 120)).filter(Boolean).slice(0, 2).join("; ") || `${chamber} committee`,
    witnesses: listOf(m.witnesses).map((w) => ({ name: clean(w?.name, 60), org: clean([w?.position, w?.organization].filter(Boolean).join(", "), 140) })).filter((w) => w.name || w.org).slice(0, 8),
    url: `https://www.congress.gov/event/${congress}th-congress/${chamber.toLowerCase()}-event/${String(m.eventId).replace(/\W/g, "")}`,
  };
}

// A witness's employer is often written short ("Meta", "Apple"), which the
// Register's legal-name patterns skip on purpose. Matched only as the whole
// organization, never inside a sentence.
const ORG_NAMES = Object.freeze({
  apple: "AAPL", google: "GOOGL", alphabet: "GOOGL", meta: "META", amazon: "AMZN", tesla: "TSLA", uber: "UBER", intel: "INTC", oracle: "ORCL",
  visa: "V", ibm: "IBM", cisco: "CSCO", boeing: "BA", "the boeing company": "BA", dell: "DELL", target: "TGT", "arm": "ARM", "jpmorgan": "JPM", citi: "C",
  "micron": "MU", "goldman sachs": "GS", starbucks: "SBUX", nike: "NKE", "the home depot": "HD", "western digital": "WDC", tsmc: "TSM", "tsmc arizona": "TSM",
});
// The head of an agency testifying is about that agency's stocks, whatever the
// title says ("Oversight of the Department of Commerce"): export licences sit
// with Commerce, drug rules with the FDA, Medicare rates with CMS.
const HEADS = Object.freeze([
  { agency: "bis", re: /\b(department of commerce|secretary of commerce|bureau of industry and security)\b/i },
  { agency: "fda", re: /\bfood and drug administration\b/i },
  { agency: "cms", re: /\bcenters for medicare\b/i },
]);
const HEAD_TITLE = /\b(secretary|commissioner|administrator)\b/i;
const NOT_HEAD = /\b(deputy|assistant|associate|regional|former)\b/i;

// Tagged row or null: the topic words and names over the title and the
// witnesses' organizations, a witness's employer, and an agency head.
export function tagHearing(row, covered = null) {
  if (!row) return null;
  const witnesses = row.witnesses || [];
  const t = tagDoc({ type: "Notice", title: row.title, abstract: witnesses.map((w) => `${w.name}, ${w.org}`).join("; "), agencyText: "" }, covered);
  const why = { ...(t?.why || {}) };
  const add = (sym, w) => { if ((!covered || covered.has(sym)) && !(why[sym] || []).includes(w)) why[sym] = [...(why[sym] || []), w].sort(); };
  for (const w of witnesses) {
    const org = String(w.org || "").split(",").pop().replace(/\b(inc|corp|corporation|llc|co)\.?$/i, "").trim().toLowerCase();
    if (ORG_NAMES[org]) add(ORG_NAMES[org], "name");
  }
  for (const h of HEADS) {
    const heads = witnesses.some((w) => h.re.test(w.org) && HEAD_TITLE.test(w.org) && !NOT_HEAD.test(w.org));
    // A Senate row has no witness list: the title has to name the head, or be
    // the agency's oversight hearing.
    const titled = h.re.test(row.title) && (/\boversight\b/i.test(row.title) || (HEAD_TITLE.test(row.title) && !NOT_HEAD.test(row.title)));
    if (heads || titled) for (const s of AGENCY_RULES.find((a) => a.id === h.agency)?.tickers || []) add(s, `head:${h.agency}`);
  }
  const tickers = Object.keys(why).sort();
  return tickers.length ? { ...row, tickers, why } : null;
}

async function getText(url, { fetchImpl, timeoutMs, accept }) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": UA, accept } });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return text;
}

// One chamber from the API: the list (newest 250), then the details of the
// meetings not read before or changed since. `seen`: eventId → { u, row }.
async function readChamber(chamber, { key, congress, seen, budget, fetchImpl, timeoutMs, floor }) {
  const q = `api_key=${encodeURIComponent(key)}&format=json`;
  const list = JSON.parse(await getText(`${CONGRESS_API}/committee-meeting/${congress}/${chamber}?${q}&limit=250`, { fetchImpl, timeoutMs, accept: "application/json" }));
  const items = listOf(list?.committeeMeetings).filter((x) => x?.eventId).sort((a, b) => String(b.updateDate || "").localeCompare(String(a.updateDate || "")) || Number(b.eventId) - Number(a.eventId));
  let errors = 0, calls = 1;
  const due = items.filter((x) => !(seen[x.eventId] && seen[x.eventId].u === x.updateDate));
  // Meetings last changed over two months ago are past ones: skip the read.
  const live = due.filter((x) => !x.updateDate || String(x.updateDate).slice(0, 10) >= floor).slice(0, budget);
  for (let i = 0; i < live.length; i += 5) {
    await Promise.all(live.slice(i, i + 5).map(async (x) => {
      calls += 1;
      try {
        const d = JSON.parse(await getText(`${CONGRESS_API}/committee-meeting/${congress}/${chamber}/${encodeURIComponent(x.eventId)}?${q}`, { fetchImpl, timeoutMs, accept: "application/json" }));
        seen[x.eventId] = { u: x.updateDate || null, row: normalizeMeeting(d?.committeeMeeting) };
      } catch { errors += 1; }
    }));
    if (errors >= 5) throw new Error("the meeting details are failing");
  }
  return { calls, errors, left: due.length - live.length };
}

export const emptyHearings = () => ({ v: HEARINGS_VERSION, lastOkDate: null, stale: false, rows: [], seen: {}, health: null });

// The day's read. `prior` is the stored block. Never throws: a failed read
// keeps the prior rows and marks them stale. The key never reaches the file
// or an error line.
export async function updateHearings({ prior = null, nowMs = Date.now(), today, covered = null, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = HEARING_TIMEOUT_MS } = {}) {
  const state = prior?.v === HEARINGS_VERSION ? { ...emptyHearings(), ...prior, seen: { ...(prior.seen || {}) } } : emptyHearings();
  if (!hearingsOn(env)) return { state, ran: false, why: "off" };
  if (state.lastOkDate === today) return { state, ran: false, why: "already read today" };
  const key = String(env?.CONGRESS_API_KEY || "").trim();
  const errors = [];
  let calls = 0, senateFromApi = false, houseOk = false;
  const floor = new Date(nowMs - 60 * DAY).toISOString().slice(0, 10);
  const scrub = (e) => { const s = String(e?.message || e).split("\n")[0].slice(0, 120); return key ? s.split(key).join("…") : s; };
  if (key) {
    const congress = congressOf(today);
    for (const ch of ["house", "senate"]) {
      try {
        const r = await readChamber(ch, { key, congress, seen: state.seen, budget: HEARING_DETAILS_MAX / 2, fetchImpl, timeoutMs, floor });
        calls += r.calls;
        if (ch === "senate") senateFromApi = true; else houseOk = true;
        if (r.errors) errors.push(`${ch}: ${r.errors} meeting(s) not read`);
      } catch (err) { calls += 1; errors.push(`${ch}: ${scrub(err)}`); }
    }
  }
  let senate = null;
  if (!senateFromApi) {
    try {
      calls += 1;
      senate = parseSenateHearings(await getText(SENATE_HEARINGS_URL, { fetchImpl, timeoutMs, accept: "application/xml, text/xml" }));
      if (!senate) throw new Error("not a schedule file");
    } catch (err) { errors.push(`senate schedule: ${scrub(err)}`); }
  }
  const ok = senateFromApi || houseOk || !!senate;
  state.health = { at: new Date(nowMs).toISOString(), calls, house: houseOk ? "ok" : key ? "failed" : "no key", senate: senateFromApi || senate ? "ok" : "failed", errors: errors.slice(0, 4) };
  if (!ok) { state.stale = true; return { state, ran: true, ok: false }; }
  // Forget meetings long past; keep the null rows so they are not read again.
  const ids = Object.keys(state.seen);
  if (ids.length > 900) for (const id of ids.sort((a, b) => String(state.seen[a].u || "").localeCompare(String(state.seen[b].u || ""))).slice(0, ids.length - 900)) delete state.seen[id];
  const from = new Date(nowMs - 2 * DAY).toISOString().slice(0, 10), to = new Date(nowMs + HEARINGS_AHEAD_DAYS * DAY).toISOString().slice(0, 10);
  // A past meeting is remembered only as "read".
  for (const x of Object.values(state.seen)) if (x.row && x.row.date < from) x.row = null;
  const all = [...Object.values(state.seen).map((x) => x.row).filter(Boolean), ...(senate || [])];
  const byId = new Map();
  for (const r of all) {
    if (r.date < from || r.date > to) continue;
    // The same Senate meeting from both sources: keep the first.
    const dupe = r.chamber === "Senate" && [...byId.values()].some((x) => x.chamber === "Senate" && x.date === r.date && x.title.slice(0, 60).toLowerCase() === r.title.slice(0, 60).toLowerCase());
    if (!dupe) byId.set(r.id, tagHearing(r, covered));
  }
  state.rows = [...byId.values()].filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  state.health.scheduled = byId.size;
  state.health.tagged = state.rows.length;
  state.lastOkDate = today;
  state.stale = false;
  return { state, ran: true, ok: true };
}
