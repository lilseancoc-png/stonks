// The text of a company's own press release, for the per-stock news read
// (2026-12-22, owner: item 2 of the news assessment review).
//
// Until now the read saw an 8-K only as its item list ("files an 8-K: Results
// of operations (Item 2.02)"), so it had to take the numbers and the outlook
// from somebody else's headline. The release itself is attached to most of
// these filings as exhibit 99.1. This file finds it in the filing's index on
// SEC EDGAR, turns it into plain lines, trims it to the lead and the outlook,
// and hangs it on the filing row as `text`; eventInputsBlock prints it under
// that filing's line. A filing with no usable exhibit gives its own item text
// (a leadership change is often described only there).
//
// What it never does: it is not part of the read's cache key (eventInputsKey),
// so a slow or failed download never causes a second read of the same filing;
// it never holds the read up for long (waitMs, deadlineMs); and it never
// invents text (no text = the filing line alone, as before).
//
// Kept texts ride the read's own cache entry (ticker-judgment-cache.json,
// Owner-only) by accession number, so a filing is downloaded once.
//
// Switch (Owner Settings, build): NEWS_FILING_TEXT=0. No AI call of its own:
// the cost is the extra input of a read that happens anyway.

import { archiveUrl, htmlToLines } from "./labs/filing-text.mjs";
import { parseFilingIndex } from "./corporate-structure/proxy.mjs";

// The 8-K items whose release or item text says what happened. Debt, share
// sales, auditor and charter items keep their label only.
export const RELEASE_ITEMS = Object.freeze(["2.02", "1.01", "2.05", "5.02", "7.01", "8.01"]);
export const RELEASE_LIMITS = Object.freeze({
  perRead: 2,            // newest filings with text per stock
  results: 3600,         // characters kept of a results release (about 900 tokens)
  other: 2000,           // characters kept of any other release or item text
  outlook: 1400,         // of those, kept for the outlook of a results release
  minChars: 200,         // less than this is a cover page or a picture of a slide
  maxBytes: 6_000_000,   // one document
  gapMs: 250,            // between requests, beside the SEC pass (limit 10 a second)
  timeoutMs: 12_000,     // one request
  waitMs: 40_000,        // one filing holds its read at most this long
  deadlineMs: 150_000,   // the whole pass
});
export function filingTextEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_FILING_TEXT ?? "1").trim()); }

export const wantsReleaseText = (f) => Array.isArray(f?.items) && f.items.some((x) => RELEASE_ITEMS.includes(x)) && !!f.accession && /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d+\/[^/]+$/.test(String(f.link || ""));

const cap = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s);

// --- picking the document ---------------------------------------------------

// The exhibits that can hold the release, best first: 99.1, then the other
// 99s. Web pages and plain text only.
export function releaseDocs(rows) {
  const rank = (t) => (/^EX-99(?:\.0*1)?$/i.test(t) ? 0 : 1);
  return (rows || [])
    .filter((r) => /^EX-99\b/i.test(r.type) && /\.(?:html?|txt)$/i.test(r.file))
    .sort((a, b) => rank(a.type) - rank(b.type) || String(a.type).localeCompare(String(b.type)));
}

// --- trimming ---------------------------------------------------------------

// Where the story ends and the small print starts.
const TAIL_RE = /^(?:cautionary (?:note|statement|language)|(?:note (?:on|regarding)|disclosure regarding)?\s*forward[- ]looking (?:statements?|information)|safe harbor|about [A-Z][\w.,&' -]{1,60}$|(?:use of |explanation of |note on )?non-gaap (?:financial )?(?:measures|information)|(?:unaudited )?(?:condensed )?consolidated (?:statements?|balance)|reconciliation of|# ?# ?#$|signatures?$)/i;
// A contact block closes most releases, but some open with one (leadIn below).
const CONTACT_RE = /^(?:(?:investor|media|press)(?: and \w+)?(?: relations)? contacts?\b|contacts?:?$)/i;
// The legal paragraph, and the lines about when to dial in.
const LEGAL_RE = /private securities litigation reform act/i;
const CALL_RE = /\b(?:webcast|conference call|teleconference|dial[- ]in)\b/i;
const CONTACT_HEAD_RE = /^(?:[\w.&]+ )?(?:(?:investor|media|press)(?: relations)? )?contacts?\b/i;
const CONTACT_BITS_RE = /@|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/;
const JUNK_RE = /^(?:exhibit\s*99(?:\.?\d+)?|(?:earnings|news|press) release(?: of .{1,40}, dated .{1,30})?|ex-?99(?:\.\d+)?\b.*|document|\d{1,3}|table of contents|(?:for )?immediate release:?|news release|press release|page \d+.*|\S+\.html?|[^\p{L}\p{N}]*)$/iu;
const OUTLOOK_RE = /\b(?:outlook|guidance|financial targets?)\b/i;
const EXPECTS_RE = /\b(?:expects?|expected|forecast(?:s|ing)?|raises?|raising|lowers?|lowering|reaffirms?|reaffirming|withdraw(?:s|ing)?|updates?|updating|continues? to expect)\b/i;
const FIGURE_RE = /[$€£]\s?\d|\d\s?%|\d\s?(?:percent|billion|million|basis points)/i;

// A row of a financial table rather than a sentence.
export function isTableRow(line) {
  const digits = (line.match(/\d/g) || []).length, letters = (line.match(/\p{L}/gu) || []).length;
  return line.length > 24 && digits > 5 && digits > letters * 0.6;
}
// Cut at the first heading of the small print that leaves a real story above
// it; a release can name "non-GAAP" in its first lines.
function storyLines(lines) {
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length <= 120 && ((chars >= RELEASE_LIMITS.minChars && TAIL_RE.test(lines[i])) || (chars >= 1500 && CONTACT_RE.test(lines[i])))) return lines.slice(0, i);
    if (chars >= RELEASE_LIMITS.minChars && LEGAL_RE.test(lines[i])) return lines.slice(0, i);
    chars += lines[i].length;
  }
  return lines;
}
function take(lines, n) {
  const out = [];
  let left = n;
  for (const l of lines) {
    if (left < 40) break;
    const s = cap(l, left);
    out.push(s);
    left -= s.length + 1;
  }
  return out;
}

const NOISE = (l) => (l.length <= 60 && CONTACT_BITS_RE.test(l)) || (CALL_RE.test(l) && !OUTLOOK_RE.test(l));
// Drop a contact block that comes before the headline: everything up to the
// first line that reads like one.
const HEADLINE_RE = /\b(?:reports?|announces?|delivers?|results|declares?|appoints?|names|completes?|acquires?)\b/i;
function leadIn(lines) {
  const at = lines.slice(0, 4).findIndex((l) => l.length <= 80 && CONTACT_HEAD_RE.test(l));
  if (at < 0) return lines;
  const next = lines.findIndex((l, i) => i > at && i <= at + 20 && !CONTACT_BITS_RE.test(l) && !/\b(?:relations|president|communications|officer|director)\b/i.test(l) && (l.length >= 40 || HEADLINE_RE.test(l)));
  return next < 0 ? lines : [...lines.slice(0, at), ...lines.slice(next)];
}
// Where a results release gives its outlook: the section's own heading with
// figures under it, else the first sentence that states one. The headline and
// the bullets under it (the first 600 characters) are the lead either way.
function outlookAt(story) {
  let chars = 0, sentence = -1;
  for (let i = 0; i < story.length; i++) {
    const l = story[i];
    if (chars >= 600 && OUTLOOK_RE.test(l) && !/forward[- ]looking/i.test(l)) {
      const heading = l.length <= 90 && /^[\p{Lu}\d]/u.test(l) && !/[.;,”"]$/.test(l) && !/\b(?:exceed|above|ahead of|high end|beat)/i.test(l);
      if (heading && story.slice(i + 1, i + 9).some((x) => FIGURE_RE.test(x) || EXPECTS_RE.test(x))) return i;
      if (sentence < 0 && EXPECTS_RE.test(l) && (FIGURE_RE.test(l) || /\b(?:reaffirm|withdraw|rais|lower)/i.test(l)) && !/\bexceed/i.test(l)) sentence = i;
    }
    chars += l.length;
  }
  return sentence;
}

// The release: its lead, plus the outlook when a results release has one.
// Table rows are dropped from the lead and kept in the outlook, where a row is
// the guidance itself.
export function trimRelease(lines, { results = false } = {}) {
  const story = storyLines(leadIn((lines || []).filter((l) => !JUNK_RE.test(l))));
  const plain = (xs) => xs.filter((l) => !isTableRow(l) && !NOISE(l));
  const max = results ? RELEASE_LIMITS.results : RELEASE_LIMITS.other;
  const at = results ? outlookAt(story) : -1;
  if (at < 0) return take(plain(story), max).join("\n");
  const outlook = take(story.slice(at).filter((l) => !NOISE(l)), RELEASE_LIMITS.outlook);
  const before = plain(story.slice(0, at));
  const lead = take(before, max - outlook.join("\n").length - 7);
  return [...lead, ...(lead.length < before.length || lead.at(-1)?.endsWith("…") ? ["[...]"] : []), ...outlook].join("\n");
}

// The 8-K's own words: from the first item heading to the signature, without
// the exhibit list (9.01).
export function trimItemText(lines) {
  const heads = [];
  lines.forEach((l, i) => { const m = /^item\s*(\d\.\d\d)\b/i.exec(l); if (m) heads.push({ i, item: m[1] }); });
  if (!heads.length) return "";
  const end = lines.findIndex((l, i) => i > heads[0].i && /^signatures?$/i.test(l));
  const out = [];
  heads.forEach((h, k) => {
    if (h.item === "9.01") return;
    const stop = heads[k + 1]?.i ?? (end > 0 ? end : lines.length);
    out.push(...lines.slice(h.i, stop));
  });
  return trimRelease(out);
}

// --- reading from EDGAR -----------------------------------------------------

const partsOf = (link) => { const m = /\/data\/(\d+)\/\d+\/([^/]+)$/.exec(String(link || "")); return m ? { cik: m[1], file: decodeURIComponent(m[2]) } : null; };

export function createReleaseReader({ fetchImpl = globalThis.fetch, userAgent = "filing-reader/1.0", limits = {}, clock = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const L = { ...RELEASE_LIMITS, ...limits };
  const stats = { wanted: 0, kept: 0, read: 0, release: 0, item: 0, empty: 0, failed: 0, late: 0, requests: 0, chars: 0, error: null };
  let startedAt = null, stopped = null, queue = Promise.resolve();

  async function get(url) {
    const res = await fetchImpl(url, { headers: { "user-agent": userAgent, accept: "text/html,text/plain,*/*" }, signal: AbortSignal.timeout(L.timeoutMs) });
    if (res.url && new URL(res.url).hostname !== "www.sec.gov") throw new Error("Unexpected redirect host");
    if (!res.ok) throw Object.assign(new Error(`SEC HTTP ${res.status}`), { stop: res.status === 429 || res.status === 403 });
    if (Number(res.headers?.get?.("content-length")) > L.maxBytes) throw new Error("document too large");
    const body = await res.text();
    if (body.length > L.maxBytes) throw new Error("document too large");
    if (/Request Rate Threshold Exceeded|Undeclared Automated Tool/i.test(body.slice(0, 4000))) throw Object.assign(new Error("SEC rate page"), { stop: true });
    return body;
  }
  // One request at a time, gapMs apart, for the whole pass.
  function ask(url) {
    const run = queue.then(async () => {
      if (stopped) throw new Error(stopped);
      startedAt ??= clock();
      if (clock() - startedAt > L.deadlineMs) throw new Error("out of time");
      await sleep(L.gapMs);
      stats.requests++;
      try { return await get(url); } catch (err) { if (err?.stop) stopped = String(err.message); throw err; }
    });
    queue = run.catch(() => {});
    return run;
  }
  async function readOne(f) {
    const p = partsOf(f.link);
    if (!p) return { text: "", kind: "none" };
    const docs = releaseDocs(parseFilingIndex(await ask(archiveUrl(p.cik, f.accession, `${f.accession}-index.htm`))));
    for (const d of docs.slice(0, 2)) {
      const text = trimRelease(htmlToLines(await ask(archiveUrl(p.cik, f.accession, d.file))), { results: f.items.includes("2.02") });
      if (text.length >= L.minChars) return { text, kind: "release" };
    }
    const text = trimItemText(htmlToLines(await ask(archiveUrl(p.cik, f.accession, p.file))));
    return text.length >= L.minChars ? { text, kind: "item" } : { text: "", kind: "none" };
  }

  // The rows with `text` and `textKind` on the newest perRead that have one,
  // and `kept` (accession -> { text, kind }) for the next build. Never throws.
  // An empty kept entry means "read, nothing usable": not asked for again.
  async function attach(filings, kept = null) {
    const next = {};
    const rows = [];
    let n = 0;
    for (const f of filings || []) {
      if (n >= L.perRead || !wantsReleaseText(f)) { rows.push(f); continue; }
      n++;
      stats.wanted++;
      let got = kept?.[f.accession];
      if (got && typeof got.text === "string") stats.kept++;
      else {
        try {
          let timer;
          const late = new Promise((r) => { timer = setTimeout(() => r(null), L.waitMs); });
          got = await Promise.race([readOne(f), late]).finally(() => clearTimeout(timer));
          if (!got) stats.late++;
          else { stats.read++; stats[got.kind === "none" ? "empty" : got.kind]++; stats.chars += got.text.length; }
        } catch (err) {
          got = null; stats.failed++; stats.error ??= String(err?.message || err).split("\n")[0].slice(0, 120);
        }
      }
      if (got) next[f.accession] = { text: got.text, kind: got.kind };
      rows.push(got?.text ? { ...f, text: got.text, textKind: got.kind } : f);
    }
    return { filings: rows, kept: next };
  }
  return { attach, stats };
}

export function releaseStatsLine(s) {
  return `Filing text for the news read: ${s.wanted} filing(s), ${s.kept} kept from an earlier build, ${s.read} read (${s.release} press release, ${s.item} filing text, ${s.empty} with nothing usable), ${s.failed + s.late} missed${s.error ? ` (${s.error})` : ""}; ${s.requests} SEC request(s), about ${Math.round(s.chars / 4)} new tokens.`;
}
