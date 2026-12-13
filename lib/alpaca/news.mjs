// Alpaca news: every headline on a covered stock, with its full text, kept
// day by day (2026-12-10, owner: "pull it once and archive every new
// headline daily into our data archive").
//
// Source: Alpaca's /v1beta1/news on the free plan. Since 2026 the feed is
// fiscal.ai (short written summaries, about 480 characters of text each),
// and the archive starts 2026-04-29: every earlier date is empty (research
// runs 48641464840 and 48642305646). Volume on the 83 covered stocks: about
// 90-250 stories a trading day, one stock per story; ETFs get none, and
// Alphabet is tagged GOOG (probe run 48653450263), so GOOG reads as GOOGL.
//
// Storage: one Owner-only file per ET day, alpaca-news-<YYYY-MM-DD>.json
// (flat key so a signed-in Owner can open it at /data/...; bake-owned, never
// delete-staled). The bake reopens the last NEWS_HYDRATE_DAYS days'
// files (lib/data-hydration.mjs), adds what is new and writes back only the
// days it touched. Older days are written once by the backfill, which walks
// back a few days a bake until it reaches NEWS_ARCHIVE_START, and are never
// rewritten unless a gap is found (redo). The dated archive and the weekly
// Mac copy keep every day file (lib/data-archive-site.mjs WRITE_ONCE).
//
// Pure helpers plus fetchNewsRange (network through the client only).
import { etClock } from "../us-equity-calendar.mjs";
import { ALPACA_NEWS_HYDRATE_DAYS, isAlpacaNewsDayKey } from "../data-ownership.mjs";

export const NEWS_ARCHIVE_START = "2026-04-29";
export const NEWS_DAY_VERSION = 1;
export const NEWS_DAY_PREFIX = "alpaca-news-";
export const NEWS_HYDRATE_DAYS = ALPACA_NEWS_HYDRATE_DAYS;
export const NEWS_BODY_MAX = 4000;
export const NEWS_SUMMARY_MAX = 600;
export const NEWS_PAGE_LIMIT = 50;
export const NEWS_LIVE_MAX_PAGES = 30;
export const NEWS_DAY_MAX_PAGES = 40;
export const NEWS_OVERLAP_MS = 15 * 60000;
// Alpaca's tag -> our ticker. Alphabet's stories carry GOOG only.
export const NEWS_SYMBOL_ALIASES = Object.freeze({ GOOG: "GOOGL" });

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;

export const newsDayKey = (date) => `${NEWS_DAY_PREFIX}${date}.json`;
export const isNewsDayKey = isAlpacaNewsDayKey;
export function newsDayOfKey(key) {
  const m = /^alpaca-news-(\d{4}-\d{2}-\d{2})\.json$/.exec(String(key || ""));
  return m ? m[1] : null;
}

export const etDateOf = (ms) => etClock(ms).date;
export function addDays(date, n) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}
// The UTC instant of 00:00 ET on `date` (DST aware).
export function etMidnightMs(date) {
  if (!DATE.test(String(date || ""))) return NaN;
  const base = Date.parse(`${date}T00:00:00Z`);
  for (const h of [5, 4]) {
    const ms = base + h * 3600000;
    const c = etClock(ms);
    if (c.date === date && c.minute === 0) return ms;
  }
  return base + 5 * 3600000;
}
export function etDayBounds(date) {
  return { startMs: etMidnightMs(date), endMs: etMidnightMs(addDays(date, 1)) - 1000 };
}

// Article HTML (Benzinga-era stories carry <p>, fiscal.ai plain text) to
// plain text, entities decoded for the common few.
export function htmlToText(html) {
  return String(html || "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, "\"").replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n) || 32))
    .replace(/[ \t\f\v\r]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
const clip = (s, max) => { const t = String(s || "").trim(); return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t; };
const isoOf = (v) => { const ms = Date.parse(v || ""); return Number.isFinite(ms) ? new Date(ms).toISOString().replace(".000Z", "Z") : null; };

// Covered banks and brokers the feed tags on stories where the firm is only
// the analyst, a holder filing a stake notice, or a deal adviser for another
// company (2026-12-13 check: many of a bank's stories were its
// price targets on other stocks). The story stays tagged (the archive still
// finds it under the firm), but `role` marks it and the news counts skip it,
// so a run of research notes does not read as news about the firm.
export const NEWS_FIRM_NAMES = Object.freeze({
  GS: ["Goldman Sachs"],
  MS: ["Morgan Stanley"],
  JPM: ["JPMorgan", "J.P. Morgan", "JP Morgan"],
  BAC: ["Bank of America", "BofA"],
  C: ["Citigroup", "Citi"],
  SCHW: ["Charles Schwab", "Schwab"],
});
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The firm's name at the very start of the headline, with the usual tails
// ("Group, Inc.", "& Co. LLC", "Securities", "Research", "Analyst(s)").
const FIRM_LEAD = Object.fromEntries(Object.entries(NEWS_FIRM_NAMES).map(([sym, names]) => [sym,
  new RegExp(`^(?:The\\s+)?(?:${names.map(reEsc).join("|")})(?![A-Za-z])(?:[\\s,]+(?:Group|Groups|Inc\\.?|&|Co\\.?|LLC|Chase|Securities|Global|Research|Asset Management|Private Bank|Bank|Analysts?|Strategists?)(?![A-Za-z]))*[,\\s]+`)]));
// The role patterns are tied to the verb that opens the rest of the headline
// (after the firm's name), so the firm's own deals ("Raises $10 Billion to
// Buy", "Starts Talks to Sell") never read as research.
const RATING = String.raw`(?:Buy|Sell|Hold|Neutral|Overweight|Underweight|Equal[- ]?Weight|Market Perform|Sector Perform|Peer Perform|Outperform|Underperform|Conviction Buy|Strong Buy|Reduce|Accumulate)`;
const TARGET = String.raw`(?:Price Target|PT|Target Price)`;
const ANALYST_RES = [
  // "Adjusts Price Target on X", "Lowers Price Target for X"
  new RegExp(String.raw`^(?:Adjusts|Raises|Lifts|Boosts|Lowers|Cuts|Trims|Reduces|Updates|Revises|Sets|Maintains|Reiterates|Keeps)\s+(?:(?:Its|the)\s+)?${TARGET}\s+(?:on|for|of)\s+\S`, "i"),
  // "Adjusts Adobe Price Target to $180", "Adjusts Salesforce Price Target"
  new RegExp(String.raw`^(?:Adjusts|Raises|Lifts|Boosts|Lowers|Cuts|Trims|Updates|Revises)\s+[^$]{1,60}?\s${TARGET}\b`, "i"),
  // "Upgrades Clorox to Neutral", "Downgrades Target Corporation to Sell"
  new RegExp(String.raw`^(?:Upgrades|Downgrades)\s+.{1,60}?\s(?:to|at)\s+(?:an?\s+)?${RATING}\b`, "i"),
  // "Initiates Coverage of X With Buy", "Initiates X at Overweight", "Resumes Coverage on X"
  new RegExp(String.raw`^(?:(?:Initiates|Assumes|Reinstates)\s+(?:Coverage\s+(?:on|of)\s+)?|(?:Starts|Resumes|Begins)\s+Coverage\s+(?:on|of)\s+).{1,60}?\s(?:to|at|with|as)\s+(?:an?\s+)?${RATING}\b`, "i"),
  // "Maintains Neutral Rating on X", "Reiterates Buy on X"
  new RegExp(String.raw`^(?:Maintains|Reiterates|Reaffirms|Keeps)\s+(?:(?:an?|Its)\s+)?${RATING}(?:\s+Rating)?\s+(?:on|for)\s+\S`, "i"),
];
// Stake notices only (a filing term), not the firm's own purchases or sales.
const HOLDER_RE = /^(?:Discloses|Files|Reports|Notifies|Issues|Submits|Publishes)\b.*\b(?:Voting Rights|Major Holdings?|Holding\(s\)|Transparency (?:Declarations?|Notifications?)|Schedule 13[DG]|Form 13[DG]|Short Positions?)\b/i;
const ADVISER_WORDS = /^(?:Acts?|Serves?|Served)\s+as\s+(?:(?:Lead|Sole|Exclusive|Joint|Financial|Legal|Strategic)\s+)*Advis[eo]rs?\b/i;

// "analyst" | "holder" | "adviser" when the headline opens with the firm in
// that role on someone else, else null. A headline that names the firm again
// after the lead (a rating on the firm itself) is not marked.
export function newsFirmRole(sym, headline) {
  const lead = FIRM_LEAD[sym];
  const h = String(headline || "").trim();
  const m = lead && h.match(lead);
  if (!m) return null;
  const rest = h.slice(m[0].length);
  if (NEWS_FIRM_NAMES[sym].some((n) => new RegExp(`(?:^|[^A-Za-z])${reEsc(n)}(?![A-Za-z])`).test(rest))) return null;
  if (ANALYST_RES.some((re) => re.test(rest))) return "analyst";
  if (HOLDER_RE.test(rest)) return "holder";
  if (ADVISER_WORDS.test(rest)) return "adviser";
  return null;
}

// The covered tickers a stored story is about: its tags less the firms in an
// analyst, holder or adviser role. Read from the headline each time (cheap),
// so a later change to the patterns applies to stories already saved; the
// stored `role` is used only for a row with no headline.
export function newsSubjects(a) {
  const tags = Array.isArray(a?.sym) ? a.sym : [];
  const has = typeof a?.h === "string" && a.h.trim();
  return tags.filter((s) => !(has ? newsFirmRole(s, a.h) : a?.role && typeof a.role === "object" && a.role[s]));
}

// One API article -> the stored row, or null when it is unusable.
//   id, t (created, ISO), u (updated, only when later), h, s, body, src,
//   url, sym (covered tickers, aliases applied), oth (other tags, at most 8),
//   role ({ SYM: "analyst" | "holder" | "adviser" } for a tagged firm that is
//   not the story's subject; see newsFirmRole)
export function normalizeArticle(raw, covered = null) {
  if (!raw || typeof raw !== "object") return null;
  const id = Number(raw.id);
  const t = isoOf(raw.created_at);
  const h = clip(htmlToText(raw.headline), 300);
  if (!Number.isFinite(id) || !t || !h) return null;
  const u = isoOf(raw.updated_at);
  const want = covered ? new Set(covered) : null;
  const sym = [], oth = [];
  for (const s0 of Array.isArray(raw.symbols) ? raw.symbols : []) {
    const s = NEWS_SYMBOL_ALIASES[String(s0).toUpperCase()] || String(s0).toUpperCase();
    if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(s)) continue;
    if (!want || want.has(s)) { if (!sym.includes(s)) sym.push(s); }
    else if (!oth.includes(s) && oth.length < 8) oth.push(s);
  }
  const body = clip(htmlToText(raw.content), NEWS_BODY_MAX);
  const s = clip(htmlToText(raw.summary), NEWS_SUMMARY_MAX);
  const row = { id, t, h };
  if (u && u > t) row.u = u;
  if (s && s !== body.slice(0, s.length)) row.s = s;
  if (body) row.body = body;
  row.src = String(raw.source || "").slice(0, 40) || null;
  if (/^https?:\/\//i.test(String(raw.url || ""))) row.url = String(raw.url).slice(0, 500);
  row.sym = sym;
  const role = {};
  for (const t of sym) { const r = newsFirmRole(t, h); if (r) role[t] = r; }
  if (Object.keys(role).length) row.role = role;
  if (oth.length) row.oth = oth;
  return row;
}

// Merge rows by id; a later update wins. Sorted oldest first.
export function mergeArticles(...lists) {
  const by = new Map();
  for (const list of lists) for (const a of Array.isArray(list) ? list : []) {
    if (!a || !Number.isFinite(a.id)) continue;
    const old = by.get(a.id);
    if (!old || String(a.u || a.t) >= String(old.u || old.t)) by.set(a.id, a);
  }
  return [...by.values()].sort((a, b) => a.t.localeCompare(b.t) || a.id - b.id);
}

// Group rows by the ET date they were published.
export function bucketByEtDate(rows) {
  const out = new Map();
  for (const a of rows || []) {
    const d = etDateOf(Date.parse(a.t));
    if (!out.has(d)) out.set(d, []);
    out.get(d).push(a);
  }
  return out;
}

export function cleanNewsDay(doc, date = null) {
  if (!doc || typeof doc !== "object" || doc.version !== NEWS_DAY_VERSION || !Array.isArray(doc.articles)) return null;
  if (date && doc.date !== date) return null;
  return doc;
}

// One day file. `complete`: the whole ET day was read in one pass (backfill,
// redo) or by unbroken live reads; a partial day says so.
export function newsDayDoc(date, articles, { complete = false, updatedAt = null, prior = null } = {}) {
  const p = cleanNewsDay(prior, date);
  const list = mergeArticles(p?.articles || [], articles || []);
  const bySym = {};
  for (const a of list) for (const s of a.sym || []) bySym[s] = (bySym[s] || 0) + 1;
  return {
    version: NEWS_DAY_VERSION, source: "alpaca", date,
    updatedAt: updatedAt || new Date().toISOString(),
    complete: !!(complete || p?.complete),
    count: list.length, bySymbol: bySym,
    feeds: [...new Set(list.map((a) => a.src).filter(Boolean))].sort(),
    articles: list,
  };
}

// The symbols to ask for: our tickers plus the tags that map to them.
export function querySymbols(symbols) {
  const out = new Set((symbols || []).map((s) => String(s).toUpperCase()));
  for (const [tag, ours] of Object.entries(NEWS_SYMBOL_ALIASES)) if (out.has(ours)) out.add(tag);
  return [...out].sort();
}

// Read every story on `symbols` published in [startMs, endMs], oldest first,
// following page tokens up to maxPages. done = no page left.
export async function fetchNewsRange(client, { symbols, startMs, endMs, maxPages = NEWS_LIVE_MAX_PAGES } = {}) {
  const out = { rows: [], raw: 0, pages: 0, done: false, error: null, lastT: null };
  if (!client?.ok) { out.error = "no Alpaca key"; return out; }
  const q = querySymbols(symbols);
  let token = null;
  do {
    const r = await client.data("/v1beta1/news", {
      symbols: q.join(","),
      start: new Date(startMs).toISOString().slice(0, 19) + "Z",
      end: new Date(endMs).toISOString().slice(0, 19) + "Z",
      limit: NEWS_PAGE_LIMIT, sort: "asc", include_content: "true", page_token: token,
    });
    if (r.error) { out.error = r.error; return out; }
    out.pages += 1;
    const list = Array.isArray(r.body?.news) ? r.body.news : [];
    out.raw += list.length;
    for (const raw of list) {
      const a = normalizeArticle(raw, symbols);
      if (a && a.sym.length) out.rows.push(a);
      if (a && (!out.lastT || a.t > out.lastT)) out.lastT = a.t;
    }
    token = r.body?.next_page_token || null;
  } while (token && out.pages < maxPages);
  out.done = !token;
  return out;
}

// A short newest-first list for the Owner views (no body).
export function recentHeadlines(rows, { max = 60, perSymbol = 4 } = {}) {
  const per = {};
  const out = [];
  for (const a of [...(rows || [])].sort((x, y) => y.t.localeCompare(x.t) || y.id - x.id)) {
    const s = newsSubjects(a)[0];
    if (!s) continue;
    per[s] = (per[s] || 0) + 1;
    if (per[s] > perSymbol) continue;
    out.push({ id: a.id, t: a.t, sym: a.sym, h: a.h, src: a.src || null, url: a.url || null });
    if (out.length >= max) break;
  }
  return out;
}
