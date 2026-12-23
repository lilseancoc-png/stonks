// Memory turn watch (2026-12-22, docs/memory-turn.md).
//
// The RAM prices page already reads the wholesale DRAM spot table (TrendForce,
// DRAMeXchange as the fallback) and US retail kits once a week. This module
// adds three slower reads to the same Friday file, ram-prices.json, and one
// flag built from them:
//
//   - the DRAM CONTRACT price table (TrendForce, set twice a month), matched
//     to the spot table chip by chip (DDR4 16Gb 2Gx8 spot against DDR4 16Gb
//     2Gx8 contract). The spot premium over contract is the gap: buyers pay
//     well above contract while memory is short, and the premium shrinks or
//     turns negative when spot buyers stop paying up, often before contract
//     prices fall;
//   - Korea's chip exports from the Korea Customs Service's 10-day and 20-day
//     early reads and its month read (the same releases the news quotes, from
//     the KDI Economic Information and Education Center's copy, which keeps
//     the press-release text in the page);
//   - one memory-turn flag: three signs (spot falling, spot near contract,
//     Korean chip exports slowing; or the three up signs), a watch at two of
//     three. The rules were set on 2026-12-22 before any test on history, and
//     the flag is context: no grade, gate, size or engine reads it.
//
// The Top Picks AI grader gets one MEMORY CYCLE line for memory makers only
// (MEMORY_TURN_NAMES), behind Owner Settings PICKS_GRADER_MEMORY.
//
// Pure: the fetching lives in fetchMemoryTurnInputs with an injected fetcher,
// so the smoke test runs on fixed HTML. No AI, no key.

export const MEMORY_TURN_VERSION = 1;

// Memory makers whose AI grader call gets the MEMORY CYCLE line. Names that
// are not tracked are simply never graded.
export const MEMORY_TURN_NAMES = Object.freeze(["MU", "SNDK", "WDC", "DRAM"]);

// Fixed before any test on history (2026-12-22). Percent units.
export const MEMORY_TURN_RULES = Object.freeze({
  spotDown30: -5,      // median 30-day spot change at or below = a down sign
  spotUp30: 5,         // at or above = an up sign
  gapDown: 3,          // median spot premium over contract at or below = down
  gapUp: 10,           // at or above = up
  koreaWeak: 10,       // chip exports y/y at or below = down
  koreaHalf: 0.5,      // or at or below half the mean of the three readings before
  koreaHalfFloor: 20,  // (the half rule only when that mean was 20%+)
  koreaStrong: 20,     // y/y at or above, and not below the mean before = up
  lit: 2,              // signs needed for a watch
  contractMaxDays: 65, // contract older than the spot read by more = no gap
                       // (TrendForce's free table is a month behind: on
                       // 2026-12-22 it showed 2H Oct, the newest month being
                       // for paying members, so it runs up to ~62 days old)
  koreaMaxDays: 40,    // Korea reading older than the build by more = unknown
  graderMaxDays: 10,   // ram-prices.json older than this = no grader line
});

export const KDI_BASE = "https://eiec.kdi.re.kr";
export const KOREA_LIST_URLS = Object.freeze([
  `${KDI_BASE}/policy/materialList.do?pg=&pp=50&topic=O`,
  `${KDI_BASE}/policy/materialList.do?pg=&pp=50`,
]);
export const DRAM_CONTRACT_URL = "https://www.trendforce.com/price/dram/dram_contract";
export const DRAM_CONTRACT_FALLBACK_URL = "https://www.trendforce.com/price_dram.html";
const KOREA_HISTORY_KEEP = 36;
const CONTRACT_HISTORY_KEEP = 104;
const GAP_HISTORY_KEEP = 104;

const num = (v) => {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const median = (xs) => {
  const s = (xs || []).filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const dayMs = 86400000;
const pad2 = (n) => String(n).padStart(2, "0");

function decodeEntities(s) {
  return String(s || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&rsquo;|&lsquo;/g, "'").replace(/&middot;/g, "·")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}
export function htmlText(html) {
  return decodeEntities(String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d|td|th)>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

// --- DRAM contract ------------------------------------------------------

// "DDR4 16Gb (2Gx8)3200" and "DDR4 16Gb 2Gx8" both read DDR4|16Gb|2Gx8.
// Modules (GB, SO-DIMM) have no chip key and are not matched, and neither
// are the spot table's "eTT" rows: effectively tested, lower-grade chips that
// trade at a fraction of a brand-name chip (live 2026-12-22: DDR4 16Gb eTT
// $10.31 against $66 for the 3200 part), so against a contract price they
// would read as a collapse that is not there.
export function dramPartKey(name) {
  if (/\beTT\b/i.test(String(name || ""))) return null;
  const m = String(name || "").match(/^(DDR\d)\s+(\d+)\s*Gb\s*\(?\s*(\d+\s*[GM]\s*x\s*\d+)\s*\)?/);
  if (!m) return null;
  return `${m[1]}|${m[2]}Gb|${m[3].replace(/\s+/g, "")}`;
}

// The TrendForce contract table (same page template as the spot table): each
// row is the item name, session high / low / average, the average change and
// the low change. Read cell by cell, so the parse does not depend on the
// cell classes. A fall is marked by an arrow or a fall-trend class, so an
// unsigned percent next to a fall mark reads negative.
export function parseTrendforceDramContract(html) {
  if (!html) return null;
  // The table title carries the period, "DRAM Contract Price (2H Oct)"; a
  // menu link with the same words has no period, so the table starts there.
  const titleM = html.match(/DRAM Contract Price\s*(?:<[^>]*>\s*)*\(\s*([^)<]{2,20})\)/i);
  const period = titleM ? titleM[1].trim() : null;
  const body = titleM ? html.slice(titleM.index) : html;
  const updatedAt = (body.match(/Last Update\s+([\d-]+\s+[\d:]+)\s*\(GMT\+8\)/) || [])[1] || null;
  const items = [];
  const seen = new Set();
  for (const rm of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...rm[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => ({ raw: c[1], text: htmlText(c[1]) }));
    if (cells.length < 4) continue;
    const tip = cells[0].raw.match(/data-toggle="tooltip"[^>]*>([^<]+)</);
    const name = (tip ? decodeEntities(tip[1]) : cells[0].text).replace(/\s+/g, " ").trim();
    if (!/^DDR\d/.test(name) || seen.has(name)) continue;
    const nums = [];
    const pcts = [];
    for (const c of cells.slice(1)) {
      const t = c.text;
      const pm = t.match(/([+\-−]?\s*[\d.]+)\s*%/);
      if (pm) {
        let v = num(pm[1].replace(/\s+/g, "").replace("−", "-"));
        if (v != null && v > 0 && (/[▼↓]/.test(t) || /fall|down/i.test(c.raw))) v = -v;
        pcts.push(v);
        continue;
      }
      const nm = t.match(/^\$?\s*([\d,]+(?:\.\d+)?)$/);
      if (nm) nums.push(num(nm[1]));
    }
    if (nums.length < 3 || !nums.slice(0, 3).every((v) => v != null && v > 0)) continue;
    // A contract row with a sixth price column would be the spot template
    // (daily high / low, session high / low / average): not this table.
    if (nums.length >= 5) continue;
    seen.add(name);
    items.push({ name, high: nums[0], low: nums[1], avg: nums[2], changePct: pcts.length ? r2(pcts[0]) : null, key: dramPartKey(name) });
    if (items.length >= 20) break;
  }
  if (!items.length) return null;
  return { sourceName: "TrendForce DRAM contract", sourceUrl: DRAM_CONTRACT_URL, period, updatedAt, items };
}

// GMT+8 "2026-12-16 18:10" to epoch ms.
export function gmt8Ms(s) {
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0) - 8, +(m[5] || 0));
}

// Spot against contract, chip by chip. gapPct = spot average over contract
// average, in percent. Null when nothing matches or the contract is too old.
export function spotContractGap(spot, contract, { rules = MEMORY_TURN_RULES } = {}) {
  if (!spot?.items?.length || !contract?.items?.length) return null;
  const spotMs = gmt8Ms(spot.updatedAt);
  const contractMs = gmt8Ms(contract.updatedAt);
  if (spotMs != null && contractMs != null && (spotMs - contractMs) / dayMs > rules.contractMaxDays) {
    return { medianPct: null, pairs: [], tooOld: true, contractDate: contract.updatedAt, spotDate: spot.updatedAt };
  }
  const byKey = new Map();
  for (const c of contract.items) {
    const k = c.key || dramPartKey(c.name);
    if (k && c.avg > 0 && !byKey.has(k)) byKey.set(k, c);
  }
  const pairs = [];
  for (const s of spot.items) {
    const k = dramPartKey(s.name);
    const c = k ? byKey.get(k) : null;
    const sa = num(s.sessionAvg);
    if (!c || !(sa > 0)) continue;
    pairs.push({ key: k, spot: s.name, contract: c.name, spotAvg: sa, contractAvg: c.avg, gapUsd: r2(sa - c.avg), gapPct: r1((sa / c.avg - 1) * 100) });
  }
  if (!pairs.length) return null;
  // Which chip kinds the premium reads (on 2026-12-22 only DDR4: the free
  // contract table lists no DDR5 chip), so no reader takes it for all DRAM.
  const kinds = [...new Set(pairs.map((p) => p.key.split("|")[0]))].sort();
  return { medianPct: r1(median(pairs.map((p) => p.gapPct))), pairs, kinds, contractDate: contract.updatedAt || null, spotDate: spot.updatedAt || null, period: contract.period || null };
}

// --- Korea chip exports -----------------------------------------------

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// "2026년 12월 1일 ~ 12월 20일 수출입 현황" (the 10- and 20-day reads) and
// "2026년 11월 수출입 현황" (the month read; "동향" is the trade ministry's
// separate report and is not read).
export function koreaPeriodOf(title) {
  const t = String(title || "").replace(/\s+/g, " ");
  let m = t.match(/(\d{4})년\s*(\d{1,2})월\s*1일\s*[~∼～-]\s*(?:(\d{1,2})월\s*)?(\d{1,2})일\s*수출입\s*현황/);
  if (m) {
    const y = +m[1], mo = +m[2], endMo = m[3] ? +m[3] : mo, endD = +m[4];
    if (endMo !== mo || endD < 1 || endD > 31) return null;
    return { kind: "days", year: y, month: mo, endDay: endD, start: `${y}-${pad2(mo)}-01`, end: `${y}-${pad2(mo)}-${pad2(endD)}`, label: `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][mo - 1]} 1-${endD}` };
  }
  m = t.match(/(\d{4})년\s*(\d{1,2})월\s*수출입\s*현황/);
  if (m) {
    const y = +m[1], mo = +m[2];
    if (mo < 1 || mo > 12) return null;
    const endD = daysInMonth(y, mo);
    return { kind: "month", year: y, month: mo, endDay: endD, start: `${y}-${pad2(mo)}-01`, end: `${y}-${pad2(mo)}-${pad2(endD)}`, label: `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][mo - 1]} (month)` };
  }
  return null;
}

// Every customs trade-read link on a KDI list page, newest period first.
export function parseKoreaTradeList(html) {
  if (!html) return [];
  const out = [];
  const seen = new Set();
  const add = (numStr, title) => {
    const period = koreaPeriodOf(title);
    if (!period || seen.has(numStr)) return;
    seen.add(numStr);
    out.push({ num: numStr, title: title.replace(/\s+/g, " ").trim(), url: `${KDI_BASE}/policy/materialView.do?num=${numStr}`, period });
  };
  for (const m of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"']*materialView\.do\?[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const nm = decodeEntities(m[1]).match(/[?&]num=(\d+)/);
    if (nm) add(nm[1], htmlText(m[2]));
  }
  if (!out.length) {
    // Links drawn by script: take the nearest num before each title.
    const text = String(html);
    for (const m of text.matchAll(/\d{4}년\s*\d{1,2}월[^<]{0,40}수출입\s*현황/g)) {
      const before = text.slice(Math.max(0, m.index - 800), m.index);
      const nums = [...before.matchAll(/num=(\d{4,})|\(\s*['"]?(\d{5,})['"]?\s*\)/g)];
      const last = nums.length ? (nums[nums.length - 1][1] || nums[nums.length - 1][2]) : null;
      if (last) add(last, m[0]);
    }
  }
  out.sort((a, b) => (b.period.end.localeCompare(a.period.end)) || (a.period.kind === "month" ? -1 : 1));
  return out;
}

const signedPct = (s) => {
  const t = String(s || "").replace(/\s+/g, "");
  const neg = /^[△▽−-]/.test(t);
  const v = num(t.replace(/^[△▽+−-]/, ""));
  return v == null ? null : (neg ? -v : v);
};

// The view page's press text: total exports ($100M units, 억 달러) and their
// change, the chip export value when given and the chips' change.
export function parseKoreaTradeView(html) {
  if (!html) return null;
  const text = htmlText(html);
  // The page <title> names the release; the body can also list other
  // releases in a "most viewed" box, so it is only the fallback.
  const pageTitle = (String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const titleM = (pageTitle ? htmlText(pageTitle) : "").match(/\d{4}년\s*\d{1,2}월(?:\s*1일\s*[~∼～-]\s*(?:\d{1,2}월\s*)?\d{1,2}일)?\s*수출입\s*현황/)
    || text.match(/\d{4}년\s*\d{1,2}월(?:\s*1일\s*[~∼～-]\s*(?:\d{1,2}월\s*)?\d{1,2}일)?\s*수출입\s*현황/);
  const period = titleM ? koreaPeriodOf(titleM[0]) : null;
  const flat = text.replace(/\n+/g, " ");
  const sentences = flat.split(/(?<=[다함음임])\.\s+|(?<=\.)\s+(?=[가-힣A-Z(])/);
  let chipYoyPct = null;
  for (const s of sentences) {
    const at = s.indexOf("반도체");
    if (at < 0) continue;
    const prefix = s.slice(0, at);
    if (!/수출/.test(prefix) || /수입/.test(prefix)) continue;
    const m = s.slice(at).match(/^반도체\s*\(\s*([△▽+−-]?\s*[\d.]+)\s*%\s*\)/);
    if (!m) continue;
    let v = signedPct(m[1]);
    if (v != null && v > 0 && !/^[+]/.test(m[1].trim())) {
      const after = s.slice(at + m[0].length);
      const up = after.search(/증가|상승|늘/);
      const down = after.search(/감소|하락|줄/);
      if (down >= 0 && (up < 0 || down < up)) v = -v;
    }
    chipYoyPct = v;
    break;
  }
  const usdM = flat.match(/반도체\s*\(\s*([\d,.]+)\s*억\s*달러\s*\)/) || flat.match(/반도체\s*수출(?:액)?은?\s*([\d,.]+)\s*억\s*달러/);
  const chipUsdB = usdM ? r1(num(usdM[1]) / 10) : null;
  const totM = flat.match(/수출(?:액)?은\s*([\d,.]+)\s*억\s*달러로?\s*(?:전년\s*동기\s*대비|전년\s*동월\s*대비|전년동기대비|전년동월대비)?\s*([△▽+−-]?\s*[\d.]+)\s*%\s*(증가|감소)?/);
  let totalUsdB = null, totalYoyPct = null;
  if (totM) {
    totalUsdB = r1(num(totM[1]) / 10);
    totalYoyPct = signedPct(totM[2]);
    if (totalYoyPct != null && totalYoyPct > 0 && totM[3] === "감소") totalYoyPct = -totalYoyPct;
  }
  // Sanity bounds: a parse outside them is a misread, not a reading.
  if (chipYoyPct != null && (chipYoyPct < -95 || chipYoyPct > 2000)) chipYoyPct = null;
  const okUsd = (v, hi) => (v != null && v > 0.1 && v < hi ? v : null);
  if (chipYoyPct == null && chipUsdB == null) return null;
  return { period, chipYoyPct: r1(chipYoyPct), chipUsdB: okUsd(chipUsdB, 300), totalUsdB: okUsd(totalUsdB, 2000), totalYoyPct: r1(totalYoyPct) };
}

// Upsert a reading into the kept history (newest last).
export function koreaHistoryWith(history, reading) {
  const rows = (Array.isArray(history) ? history : []).filter((r) => r && r.end && !(r.start === reading?.start && r.end === reading?.end));
  if (reading?.end) rows.push({ start: reading.start, end: reading.end, kind: reading.kind, label: reading.label, chipYoyPct: reading.chipYoyPct, chipUsdB: reading.chipUsdB, totalYoyPct: reading.totalYoyPct });
  rows.sort((a, b) => a.end.localeCompare(b.end) || (a.kind === "month" ? 1 : -1));
  return rows.slice(-KOREA_HISTORY_KEEP);
}

// --- the turn flag ----------------------------------------------------

// Median 30-day spot change across chips (modules too, like the page).
export function spotMedian30(spot) {
  return r1(median((spot?.items || []).map((it) => num(it.m1Pct))));
}

export function memoryTurn({ spot = null, gap = null, korea = null, builtAtIso = null, rules = MEMORY_TURN_RULES } = {}) {
  const signs = [];
  const s30 = spot?.stale ? null : spotMedian30(spot);
  signs.push({
    key: "spot", label: "DRAM spot, 30 days", value: s30, unit: "%",
    down: s30 != null && s30 <= rules.spotDown30, up: s30 != null && s30 >= rules.spotUp30,
    known: s30 != null,
    rule: `down at ${rules.spotDown30}% or lower, up at +${rules.spotUp30}% or higher (median of the spot table)`,
  });
  const g = gap && !gap.tooOld ? gap.medianPct : null;
  signs.push({
    key: "gap", label: "Spot premium over contract", value: g, unit: "%",
    down: g != null && g <= rules.gapDown, up: g != null && g >= rules.gapUp,
    known: g != null,
    rule: `down at ${rules.gapDown}% or lower, up at ${rules.gapUp}% or higher (median of matched chips)`,
  });
  const builtMs = Date.parse(builtAtIso);
  const kEnd = korea?.end ? Date.parse(`${korea.end}T00:00:00Z`) : null;
  const kFresh = korea && !korea.stale && korea.chipYoyPct != null && (!Number.isFinite(builtMs) || kEnd == null || (builtMs - kEnd) / dayMs <= rules.koreaMaxDays);
  const k = kFresh ? korea.chipYoyPct : null;
  const before = (korea?.history || []).filter((r) => r.end !== korea?.end && r.chipYoyPct != null).slice(-3).map((r) => r.chipYoyPct);
  const beforeMean = before.length ? before.reduce((a, b) => a + b, 0) / before.length : null;
  const kDown = k != null && (k <= rules.koreaWeak || (beforeMean != null && beforeMean >= rules.koreaHalfFloor && k <= beforeMean * rules.koreaHalf));
  const kUp = k != null && !kDown && k >= rules.koreaStrong && (beforeMean == null || k >= beforeMean);
  signs.push({
    key: "korea", label: "Korea chip exports, y/y", value: k, unit: "%",
    down: kDown, up: kUp, known: k != null, before: beforeMean == null ? null : r1(beforeMean),
    period: korea?.label || null,
    rule: `down at +${rules.koreaWeak}% or lower, or at half the mean of the three readings before; up at +${rules.koreaStrong}% or higher and not below that mean`,
  });
  const known = signs.filter((x) => x.known).length;
  const downN = signs.filter((x) => x.down).length;
  const upN = signs.filter((x) => x.up).length;
  let flag = "none";
  if (downN >= rules.lit) flag = "down";
  else if (upN >= rules.lit) flag = "up";
  else if (known < rules.lit) flag = "unknown";
  const label = flag === "down" ? "Turn-down watch" : flag === "up" ? "Upturn watch" : flag === "unknown" ? "Not enough data" : "No turn signal";
  return {
    version: MEMORY_TURN_VERSION, flag, label,
    lit: flag === "up" ? upN : downN, of: signs.length, known,
    signs, rulesSet: "2026-12-22",
    note: "A watch built from three fixed rules, not a forecast; not tested on history. Nothing on the site trades it.",
  };
}

// Builds the four memory blocks of ram-prices.json from this read and the
// prior file (each carried, marked stale, when its read failed).
export function buildMemoryBlocks({ spot = null, contract = null, korea = null, prior = null, builtAtIso, rules = MEMORY_TURN_RULES } = {}) {
  const etDate = new Date(Number.isFinite(Date.parse(builtAtIso)) ? Date.parse(builtAtIso) : Date.now()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  let contractBlock = null;
  if (contract?.items?.length) {
    const prevHist = prior?.contract?.history && typeof prior.contract.history === "object" ? prior.contract.history : {};
    const history = {};
    const stamp = contract.updatedAt ? contract.updatedAt.slice(0, 10) : etDate;
    for (const it of contract.items) {
      const prev = Array.isArray(prevHist[it.name]) ? prevHist[it.name].filter((p) => p && p.d && p.d !== stamp) : [];
      prev.push({ d: stamp, avg: it.avg });
      history[it.name] = prev.sort((a, b) => a.d.localeCompare(b.d)).slice(-CONTRACT_HISTORY_KEEP);
    }
    for (const [n, h] of Object.entries(prevHist)) if (!history[n] && Array.isArray(h)) history[n] = h.slice(-CONTRACT_HISTORY_KEEP);
    contractBlock = { ...contract, history, stale: false };
  } else if (prior?.contract) {
    contractBlock = { ...prior.contract, stale: true };
  }
  const spotForGap = spot?.items?.length ? spot : (prior?.spot || null);
  let gap = spotContractGap(spotForGap, contractBlock, { rules });
  if (gap) {
    const prevRows = Array.isArray(prior?.gap?.history) ? prior.gap.history.filter((p) => p && p.d && p.d !== etDate) : [];
    const rows = gap.medianPct != null ? [...prevRows, { d: etDate, pct: gap.medianPct }] : prevRows;
    const last = prevRows.length ? prevRows[prevRows.length - 1] : null;
    gap = { ...gap, prevPct: last ? last.pct : null, prevDate: last ? last.d : null, history: rows.slice(-GAP_HISTORY_KEEP), stale: !!(contractBlock?.stale || spotForGap?.stale || spotForGap !== spot) };
  } else if (prior?.gap) {
    gap = { ...prior.gap, stale: true };
  }
  let koreaBlock = null;
  if (korea && (korea.chipYoyPct != null || korea.chipUsdB != null) && korea.period) {
    const reading = { ...korea.period, chipYoyPct: korea.chipYoyPct, chipUsdB: korea.chipUsdB, totalUsdB: korea.totalUsdB, totalYoyPct: korea.totalYoyPct };
    koreaBlock = {
      sourceName: "Korea Customs Service, early trade read (KDI copy)",
      sourceUrl: korea.url || null,
      title: korea.title || null,
      start: reading.start, end: reading.end, kind: reading.kind, label: reading.label,
      chipYoyPct: reading.chipYoyPct, chipUsdB: reading.chipUsdB, totalUsdB: reading.totalUsdB, totalYoyPct: reading.totalYoyPct,
      history: koreaHistoryWith(prior?.korea?.history, reading),
      stale: false,
    };
  } else if (prior?.korea) {
    koreaBlock = { ...prior.korea, stale: true };
  }
  const turn = memoryTurn({ spot: spotForGap, gap, korea: koreaBlock, builtAtIso, rules });
  return { contract: contractBlock, gap, korea: koreaBlock, turn };
}

// --- fetching (injected) ----------------------------------------------

// fetchHtml(url) -> string | null. Never throws; each part fails alone.
export async function fetchMemoryTurnInputs({ fetchHtml, enabled = true } = {}) {
  if (!enabled || typeof fetchHtml !== "function") return { contract: null, korea: null, skipped: !enabled };
  const safe = async (url) => { try { return await fetchHtml(url); } catch { return null; } };
  let contract = parseTrendforceDramContract(await safe(DRAM_CONTRACT_URL));
  if (!contract) {
    const c2 = parseTrendforceDramContract(await safe(DRAM_CONTRACT_FALLBACK_URL));
    if (c2) contract = { ...c2, sourceUrl: DRAM_CONTRACT_FALLBACK_URL };
  }
  let korea = null;
  const seen = new Set();
  const candidates = [];
  for (const url of KOREA_LIST_URLS) {
    for (const row of parseKoreaTradeList(await safe(url))) {
      if (!seen.has(row.num)) { seen.add(row.num); candidates.push(row); }
    }
    if (candidates.length) break;
  }
  candidates.sort((a, b) => (b.period.end.localeCompare(a.period.end)) || (a.period.kind === "month" ? -1 : 1));
  for (const row of candidates.slice(0, 3)) {
    const view = parseKoreaTradeView(await safe(row.url));
    if (!view) continue;
    // The view's own title must name the same period as the list's.
    if (view.period && (view.period.start !== row.period.start || view.period.end !== row.period.end)) continue;
    korea = { ...view, period: row.period, url: row.url, title: row.title };
    break;
  }
  return { contract, korea };
}

// --- the AI grader line ------------------------------------------------

const signed = (v, d = 1) => (v == null ? "n/a" : `${v >= 0 ? "+" : ""}${Number(v).toFixed(d)}%`);

// One MEMORY CYCLE line for a memory maker, from the prior ram-prices.json.
// Nothing for other names, an unknown flag or a file over 10 days old.
export function memoryGraderLines(ram, sym, side, { nowIso = null, rules = MEMORY_TURN_RULES } = {}) {
  if (!MEMORY_TURN_NAMES.includes(String(sym || "").toUpperCase())) return [];
  const turn = ram?.turn;
  if (!turn || turn.flag === "unknown" || !Array.isArray(turn.signs)) return [];
  const builtMs = Date.parse(ram.builtAtIso);
  const nowMs = Date.parse(nowIso) || Date.now();
  if (!Number.isFinite(builtMs) || (nowMs - builtMs) / dayMs > rules.graderMaxDays) return [];
  const by = Object.fromEntries(turn.signs.map((x) => [x.key, x]));
  const bits = [];
  if (by.spot?.known) bits.push(`DRAM spot ${signed(by.spot.value)} over 30 days`);
  const kinds = Array.isArray(ram.gap?.kinds) && ram.gap.kinds.length ? `${ram.gap.kinds.join(" and ")} ` : "";
  if (by.gap?.known) bits.push(`${kinds}spot ${by.gap.value >= 0 ? `${Number(by.gap.value).toFixed(1)}% above` : `${Math.abs(by.gap.value).toFixed(1)}% below`} contract${ram.contract?.period ? ` (${ram.contract.period} contract)` : ""}`);
  if (by.korea?.known) bits.push(`Korea chip exports ${signed(by.korea.value)} y/y (${by.korea.period || "latest customs read"})`);
  if (!bits.length) return [];
  const downN = turn.signs.filter((x) => x.down).length;
  const upN = turn.signs.filter((x) => x.up).length;
  const lit = turn.flag === "none" ? `no turn signal (${downN} of ${turn.of} down signs lit, ${upN} up; a watch needs ${rules.lit})` : `${turn.label}, ${turn.lit} of ${turn.of} signs lit`;
  return [`MEMORY CYCLE (weekly read of DRAM prices and Korea's chip exports, not this name's own numbers): ${lit}; ${bits.join("; ")}. Fixed rules set ${turn.rulesSet}, not tested on history: context for a ${side === "put" ? "put" : "call"}'s 1-2 week hold, not a signal.`];
}
