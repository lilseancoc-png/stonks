// Company credit (2026-12-01, owner: "for each individual company in our
// universe are we able to get their credit rating, their spreads ... if a
// company's spread is rising fast and hard it means it could be under
// distress"). Spec: docs/company-credit.md.
//
// Three free sources, no AI:
//   1. Bond prices: the daily holdings files of two iShares corporate bond
//      funds (USIG, about 2,300 investment-grade issuers; HYG, about 560
//      high-yield issuers). Each row is one bond with its price, yield to
//      maturity, yield to worst and maturity date. A company's spread is the
//      median of its senior bonds' yield over the US Treasury par curve at the
//      same maturity (2 to 12 years first, all of them when it has none
//      there). Past dates come from the same file (`asOfDate`), so the 5, 20
//      and 60-session trend works from the first week.
//   2. Ratings: the "Expected Ratings" line of the company's own bond term
//      sheets filed with the SEC (form FWP), dated by the filing. It is the
//      rating at the last bond sale, so it is labeled with its age. A verified
//      entry in lib/issuer-credit-ratings.mjs wins when it is newer.
//   3. Rating buckets: the ICE BofA option-adjusted spreads by rating on FRED
//      (AAA to CCC), from the shared long-history cache. They give a
//      market-implied rating (where the company's spread sits among the
//      buckets) and the market-wide move to take out of a company's move.
//
// Single-name CDS is paid data (Markit, Bloomberg, ICE) and is never shown or
// guessed; the page says so. Pure functions here; the bake does the fetches.

export const COMPANY_CREDIT_KEY = "company-credit.json";
export const COMPANY_CREDIT_VERSION = 1;

export const CREDIT_FUNDS = Object.freeze([
  Object.freeze({ id: "USIG", portfolioId: 239460, kind: "ig", label: "iShares Broad USD Investment Grade Corporate Bond ETF" }),
  Object.freeze({ id: "HYG", portfolioId: 239565, kind: "hy", label: "iShares iBoxx $ High Yield Corporate Bond ETF" }),
]);

export const CDS_NOTE = "Single-name CDS spreads are paid data (Markit, Bloomberg, ICE); Mingstreet shows the company's bond spread over Treasuries instead, which usually moves with its CDS.";
export const SOURCE_LABEL = "Bond prices: iShares USIG and HYG holdings; Treasury par curve: US Treasury; ratings: the company's SEC bond term sheets (FWP)";

// The holdings file for one fund on one date (YYYYMMDD; the latest when
// omitted). Public CSV, no key.
export function holdingsUrl(portfolioId, ymd = null) {
  const d = ymd ? String(ymd).replace(/-/g, "") : "";
  return "https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId=" + portfolioId + "&userType=individual" + (d ? "&asOfDate=" + d : "") + "&component=holdings";
}

// Which covered company issued a bond, from the fund's issuer name. Names
// carry suffixes (" 144A", " MTN", "(FXD-FRN)"), stripped before matching.
// Only the companies' own debt counts; a subsidiary is listed when it is the
// company's usual bond issuer (TSMC Arizona, Dell International, Vistra
// Operations, Accenture Capital).
export const ISSUER_PATTERNS = Object.freeze({
  AAPL: [/^APPLE INC$/],
  MSFT: [/^MICROSOFT CORP(ORATION)?$/],
  AMZN: [/^AMAZON\.?COM INC$/],
  META: [/^META PLATFORMS INC$/],
  GOOGL: [/^ALPHABET INC$/],
  TSLA: [/^TESLA INC$/],
  NVDA: [/^NVIDIA CORP(ORATION)?$/],
  TSM: [/^TSMC ARIZONA CORP$/, /^TSMC GLOBAL LTD$/],
  AVGO: [/^BROADCOM INC$/, /^BROADCOM CORP\/BROADCOM CAYMAN FIN/],
  ORCL: [/^ORACLE CORP(ORATION)?$/],
  NFLX: [/^NETFLIX INC$/],
  JPM: [/^JPMORGAN CHASE & CO$/],
  V: [/^VISA INC$/],
  MA: [/^MASTERCARD INC(ORPORATED)?$/],
  LLY: [/^ELI LILLY (AND|&) CO(MPANY)?$/],
  MRNA: [/^MODERNA INC$/],
  MRK: [/^MERCK & CO INC$/],
  WMT: [/^WALMART INC$/],
  COST: [/^COSTCO WHOLESALE CORP(ORATION)?$/],
  CRWD: [/^CROWDSTRIKE HOLDINGS INC$/],
  ADBE: [/^ADOBE INC$/],
  SHOP: [/^SHOPIFY INC$/],
  BAC: [/^BANK OF AMERICA CORP$/],
  SCHW: [/^(THE )?CHARLES SCHWAB CORP(ORATION)?( \(THE\))?$/],
  BABA: [/^ALIBABA GROUP HOLDING LTD$/],
  MS: [/^MORGAN STANLEY$/],
  GS: [/^GOLDMAN SACHS GROUP INC(\/THE)?$/],
  HOOD: [/^ROBINHOOD MARKETS INC$/],
  AXP: [/^AMERICAN EXPRESS CO(MPANY)?$/],
  AMD: [/^ADVANCED MICRO DEVICES INC$/],
  C: [/^CITIGROUP INC$/],
  UNH: [/^UNITEDHEALTH GROUP INC$/],
  DELL: [/^DELL INTERNATIONAL LLC( \/ EMC CORP)?$/, /^DELL INC$/],
  ASML: [/^ASML HOLDING NV$/],
  VST: [/^VISTRA OPERATIONS CO(MPANY)? LLC$/, /^VISTRA CORP$/],
  NOW: [/^SERVICENOW INC$/],
  ACN: [/^ACCENTURE CAPITAL INC$/],
  OKTA: [/^OKTA INC$/],
  SNOW: [/^SNOWFLAKE INC$/],
  CRM: [/^SALESFORCE INC$/],
  FTNT: [/^FORTINET INC$/],
  INTU: [/^INTUIT INC$/],
  TEAM: [/^ATLASSIAN CORP(ORATION)?$/],
  NKE: [/^NIKE INC$/],
  PANW: [/^PALO ALTO NETWORKS INC$/],
  IBM: [/^INTERNATIONAL BUSINESS MACHINES CO(RP|RPORATION)?$/, /^IBM INTERNATIONAL CAPITAL PTE LTD$/],
  QCOM: [/^QUALCOMM INC(ORPORATED)?$/],
  HD: [/^HOME DEPOT INC$/],
  PLTR: [/^PALANTIR TECHNOLOGIES INC$/],
  SBUX: [/^STARBUCKS CORP(ORATION)?$/],
  ANET: [/^ARISTA NETWORKS INC$/],
  TXN: [/^TEXAS INSTRUMENTS INC(ORPORATED)?$/],
  INTC: [/^INTEL CORP(ORATION)?$/],
  NVO: [/^NOVO NORDISK FINANCE/],
  CRWV: [/^COREWEAVE INC$/],
  MRVL: [/^MARVELL TECHNOLOGY INC$/],
  AMAT: [/^APPLIED MATERIALS INC$/],
  MU: [/^MICRON TECHNOLOGY INC$/],
  BE: [/^BLOOM ENERGY CORP$/],
  SNDK: [/^SANDISK CORP$/],
  WDC: [/^WESTERN DIGITAL CORP(ORATION)?$/],
  SPCX: [/^SPACE EXPLORATION TECHNOLOGIES COR/],
  ARM: [/^ARM HOLDINGS PLC$/],
  VRT: [/^VERTIV GROUP CORP$/, /^VERTIV HOLDINGS CO$/],
  TGT: [/^TARGET CORP(ORATION)?$/],
  UBER: [/^UBER TECHNOLOGIES INC$/],
  DIS: [/^(THE )?WALT DISNEY CO(MPANY)?( \(THE\))?$/, /^TWDC ENTERPRISES 18 CORP$/],
  BA: [/^(THE )?BOEING CO(MPANY)?( \(THE\))?$/],
  ZS: [/^ZSCALER INC$/],
  CSCO: [/^CISCO SYSTEMS INC$/],
});

export function cleanIssuerName(name) {
  return String(name || "").toUpperCase()
    .replace(/\s+144A\b/g, "")
    .replace(/\s+\((?:NC|FXD|FX|FIXED)[^)]*\)/g, "")
    .replace(/\s*\((?:FXD|FX)[- ][^)]*\)/g, "")
    .replace(/\s+(?:FXD-FLT|FXD-TO-FLT|FX-FRN|FXD-FRN)\b/g, "")
    .replace(/\s+MTN\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function issuerSymbolOf(name, patterns = ISSUER_PATTERNS) {
  const n = cleanIssuerName(name);
  if (!n) return null;
  for (const [sym, list] of Object.entries(patterns)) for (const re of list) if (re.test(n)) return sym;
  return null;
}

// ---------------------------------------------------------------------------
// Holdings CSV
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
export function parseFundDate(s) {
  const m = /^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/.exec(String(s || "").trim());
  if (!m) return null;
  const mo = MONTHS[m[1].toUpperCase()];
  if (!mo) return null;
  return `${m[3]}-${String(mo).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
}
function splitCsvLine(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
const numOf = (s) => {
  const t = String(s ?? "").replace(/,/g, "").trim();
  if (!t || t === "-") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};

// Parse one holdings file. Only fixed-income rows of covered issuers are
// kept (the files hold thousands of bonds; a covered issuer has a few to a
// few dozen). Returns { asOf, rows, issuers } or null when the text is not a
// holdings file (an empty body on a market holiday, an HTML error page).
export function parseHoldingsCsv(text, { patterns = ISSUER_PATTERNS } = {}) {
  const lines = String(text || "").split(/\r?\n/);
  let asOf = null, headerAt = -1;
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const l = lines[i];
    if (/^Fund Holdings as of,/i.test(l)) asOf = parseFundDate(splitCsvLine(l)[1]);
    if (/^Name,Sector,Asset Class,/i.test(l)) { headerAt = i; break; }
  }
  if (headerAt < 0 || !asOf) return null;
  const head = splitCsvLine(lines[headerAt]).map((h) => h.trim());
  const col = (name) => head.indexOf(name);
  const C = { name: col("Name"), cls: col("Asset Class"), mv: col("Market Value"), par: col("Par Value"), cusip: col("CUSIP"), price: col("Price"), ytm: col("YTM (%)"), ytw: col("Yield to Worst (%)"), mat: col("Maturity"), cpn: col("Coupon (%)"), dur: col("Duration") };
  if (C.name < 0 || C.ytm < 0 || C.mat < 0 || C.price < 0) return null;
  const rows = [];
  let bonds = 0;
  for (let i = headerAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l || l[0] !== '"') continue;
    const f = splitCsvLine(l);
    if (C.cls >= 0 && f[C.cls] !== "Fixed Income") continue;
    bonds++;
    const sym = issuerSymbolOf(f[C.name], patterns);
    if (!sym) continue;
    const maturity = parseFundDate(f[C.mat]);
    const price = numOf(f[C.price]), ytm = numOf(f[C.ytm]);
    if (!maturity || price == null || ytm == null) continue;
    rows.push({
      sym, name: f[C.name], cusip: C.cusip >= 0 ? f[C.cusip] : null, maturity, price, ytm,
      ytw: C.ytw >= 0 ? numOf(f[C.ytw]) : null, coupon: C.cpn >= 0 ? numOf(f[C.cpn]) : null,
      mv: C.mv >= 0 ? numOf(f[C.mv]) : null, par: C.par >= 0 ? numOf(f[C.par]) : null, dur: C.dur >= 0 ? numOf(f[C.dur]) : null,
    });
  }
  return { asOf, rows, bonds, issuers: [...new Set(rows.map((r) => r.sym))].sort() };
}

// ---------------------------------------------------------------------------
// Treasury par curve: [label, xml tag, years] as in TREASURY_TENORS.
export function treasuryYieldAt(curve, years, tenors) {
  if (!curve || !Number.isFinite(years)) return null;
  const pts = [];
  for (const [label, , y] of tenors) if (Number.isFinite(curve[label])) pts.push([y, curve[label]]);
  if (!pts.length) return null;
  pts.sort((a, b) => a[0] - b[0]);
  if (years <= pts[0][0]) return pts[0][1];
  if (years >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 1; i < pts.length; i++) {
    if (years <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return y0 + (y1 - y0) * (years - x0) / (x1 - x0);
    }
  }
  return null;
}
// The curve on a date, else the latest one before it (at most 5 days back).
export function curveOn(curveByDate, date) {
  if (!curveByDate || !date) return null;
  if (curveByDate.has(date)) return curveByDate.get(date);
  const t = Date.parse(date + "T00:00:00Z");
  for (let k = 1; k <= 5; k++) {
    const d = new Date(t - k * 86400000).toISOString().slice(0, 10);
    if (curveByDate.has(d)) return curveByDate.get(d);
  }
  return null;
}
export function curveMapOf(treasuryRows) {
  const m = new Map();
  for (const r of Array.isArray(treasuryRows) ? treasuryRows : []) if (r?.date && r.curve) m.set(r.date, r.curve);
  return m;
}

const median = (a) => {
  const v = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const yearsBetween = (from, to) => (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / (365.25 * 86400000);

// Each covered issuer's spread on one date from its bonds (both funds'
// rows together; a bond in both counts once, by CUSIP). Yield to worst when
// the file has it (a callable bond's yield to call), else yield to maturity.
export function issuerSpreads(rows, curve, asOf, tenors) {
  const by = new Map();
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    const key = r.cusip ? r.sym + ":" + r.cusip : null;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    const years = yearsBetween(asOf, r.maturity);
    if (!(years >= 0.75 && years <= 32)) continue;
    const y = Number.isFinite(r.ytw) ? r.ytw : r.ytm;
    const tsy = treasuryYieldAt(curve, years, tenors);
    if (!Number.isFinite(y) || !Number.isFinite(tsy)) continue;
    const bp = (y - tsy) * 100;
    // A yield under Treasuries by more than 50bp, or a 50-point+ spread,
    // is a bad row, not a company read.
    if (bp < -50 || bp > 5000) continue;
    if (!by.has(r.sym)) by.set(r.sym, []);
    by.get(r.sym).push({ ...r, years, yieldPct: y, tsyPct: tsy, bp });
  }
  const out = {};
  for (const [sym, list] of by) {
    const mid = list.filter((b) => b.years >= 2 && b.years <= 12);
    const use = mid.length ? mid : list;
    const bp = median(use.map((b) => b.bp));
    const rep = [...use].sort((a, b) => Math.abs(a.years - 7) - Math.abs(b.years - 7) || (b.mv || 0) - (a.mv || 0))[0];
    out[sym] = {
      bp: r1(bp), n: list.length, nMid: mid.length,
      ytw: r2(median(use.map((b) => b.yieldPct))),
      minBp: r1(Math.min(...use.map((b) => b.bp))), maxBp: r1(Math.max(...use.map((b) => b.bp))),
      rep: rep ? { cusip: rep.cusip || null, maturity: rep.maturity, coupon: rep.coupon, price: r2(rep.price), ytwPct: r2(rep.yieldPct), tsyPct: r2(rep.tsyPct), spreadBp: r1(rep.bp), years: r1(rep.years), name: rep.name } : null,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ratings scale. Notch 1 = AAA / Aaa ... 21 = C, 22 = D.
const SP_SCALE = ["AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB", "BBB-", "BB+", "BB", "BB-", "B+", "B", "B-", "CCC+", "CCC", "CCC-", "CC", "C", "D"];
const MOODYS_SCALE = ["Aaa", "Aa1", "Aa2", "Aa3", "A1", "A2", "A3", "Baa1", "Baa2", "Baa3", "Ba1", "Ba2", "Ba3", "B1", "B2", "B3", "Caa1", "Caa2", "Caa3", "Ca", "C"];
export function notchOf(rating) {
  const s = String(rating || "").trim();
  let i = MOODYS_SCALE.indexOf(s);
  if (i >= 0) return i + 1;
  i = SP_SCALE.indexOf(s.toUpperCase());
  return i >= 0 ? i + 1 : null;
}
export function spOfNotch(n) { return Number.isInteger(n) && n >= 1 && n <= SP_SCALE.length ? SP_SCALE[n - 1] : null; }
export function isInvestmentGrade(rating) { const n = notchOf(rating); return n != null ? n <= 10 : null; }

// Parse the ratings out of a bond term sheet's text: "Expected Ratings*:
// Moody's: Aa2 (Stable); S&P: AA+ (Stable)", "Ratings (Moody's / S&P)*: A1
// / AA-", "Aa2 (Moody's) / AA+ (S&P)" and the like. Returns { moodys, sp,
// fitch, outlook: { moodys, sp, fitch } } with only what was stated, or null.
const MOODYS_RE = /(?<![A-Za-z0-9])(Aaa|Aa[123]|Baa[123]|Ba[123]|Caa[123]|Ca|A[123]|B[123])(?![A-Za-z0-9+\-])/g;
const SP_RE = /(?<![A-Za-z0-9])(AAA|AA[+\-]?|BBB[+\-]?|BB[+\-]?|CCC[+\-]?|CC|A[+\-]|B[+\-]|A|B|C|D)(?![A-Za-z0-9])/g;
const OUTLOOK_RE = /\b(stable|positive|negative|developing|watch\s+(?:negative|positive)|review for (?:downgrade|upgrade))\b/i;
export function parseRatingsText(text) {
  const s = String(text || "").replace(/[‘’′]/g, "'").replace(/ /g, " ");
  const re = /(?:expected\s+)?(?:security\s+|credit\s+|issue\s+)?ratings?\b[^:\n]{0,60}:/gi;
  let m;
  while ((m = re.exec(s))) {
    const head = m[0];
    // Skip disclaimers ("A security rating is not a recommendation...").
    if (/not a recommendation/i.test(s.slice(m.index, m.index + 200))) continue;
    const win = (head + s.slice(m.index + head.length, m.index + head.length + 260)).replace(/\s+/g, " ");
    const out = ratingsInWindow(win) || ratingsInOrder(win);
    if (out) return out;
  }
  return null;
}
// No agency named ("Ratings*: Baa2 (stable) / BBB (stable), BBB (negative)"):
// term sheets list Moody's, S&P, Fitch in that order. Only taken when the
// first rating is on Moody's scale (so the order is plain) and the ratings
// sit right after the label. Marked `order: "listed"`.
const ORDER_RE = /^\s*\**\s*(Aaa|Aa[123]|A[123]|Baa[123]|Ba[123]|B[123]|Caa[123])(?:\s*\(\s*([a-z ]+?)\s*\))?\s*[\/,;]\s*(AAA|AA[+\-]?|A[+\-]?|BBB[+\-]?|BB[+\-]?|B[+\-]?|CCC[+\-]?)(?:\s*\(\s*([a-z ]+?)\s*\))?(?:\s*[\/,;]\s*(AAA|AA[+\-]?|A[+\-]?|BBB[+\-]?|BB[+\-]?|B[+\-]?|CCC[+\-]?)(?:\s*\(\s*([a-z ]+?)\s*\))?)?(?![A-Za-z0-9+\-])/i;
function ratingsInOrder(win) {
  // The label ends at the window's first colon (the label holds no other).
  const m = ORDER_RE.exec(win.slice(win.indexOf(":") + 1));
  if (!m) return null;
  const ol = (x) => { const o = x ? OUTLOOK_RE.exec(x) : null; return o ? o[1].toLowerCase().replace(/\s+/g, " ") : null; };
  const mood = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  const up = (x) => (x ? x.toUpperCase() : null);
  return { moodys: mood, sp: up(m[3]), fitch: up(m[5]) || null, outlook: { moodys: ol(m[2]), sp: ol(m[4]), fitch: m[5] ? ol(m[6]) : null }, order: "listed" };
}
function ratingsInWindow(win) {
  // Stop at the next field label (a run of words then a colon after a tab or
  // two spaces is the next row in these term-sheet tables).
  const agencies = [];
  const agRe = /(Moody'?s(?: Investors Service)?|S&P(?: Global(?: Ratings)?)?|Standard (?:&|and) Poor'?s|Fitch(?: Ratings)?)/gi;
  let a;
  while ((a = agRe.exec(win))) {
    const t = a[1].toLowerCase();
    agencies.push({ ag: t.startsWith("moody") ? "moodys" : t.startsWith("fitch") ? "fitch" : "sp", at: a.index, end: a.index + a[0].length });
  }
  if (!agencies.length) return null;
  const toks = [];
  const covered = (i) => agencies.some((g) => i >= g.at && i < g.end);
  let t;
  MOODYS_RE.lastIndex = 0;
  while ((t = MOODYS_RE.exec(win))) if (!covered(t.index)) toks.push({ v: t[1], at: t.index, scale: "m" });
  SP_RE.lastIndex = 0;
  while ((t = SP_RE.exec(win))) {
    if (covered(t.index)) continue;
    const v = t[1];
    // A bare A, B, C or D only next to an agency label ("S&P: A").
    if (/^[ABCD]$/.test(v)) {
      const near = agencies.some((g) => g.ag !== "moodys" && t.index - g.end >= 0 && t.index - g.end <= 4);
      if (!near) continue;
    }
    if (toks.some((x) => x.at === t.index)) continue;
    toks.push({ v, at: t.index, scale: "s" });
  }
  // Only ratings within 60 characters of an agency name count (a bank's
  // name further down the table is not a rating).
  const nearAg = (i) => agencies.some((g) => Math.abs(i - g.at) <= 60 || Math.abs(i - g.end) <= 60);
  for (let i = toks.length - 1; i >= 0; i--) if (!nearAg(toks[i].at)) toks.splice(i, 1);
  if (!toks.length) return null;
  toks.sort((x, y) => x.at - y.at);
  const out = { moodys: null, sp: null, fitch: null, outlook: { moodys: null, sp: null, fitch: null } };
  const mT = toks.filter((x) => x.scale === "m");
  if (mT.length && agencies.some((g) => g.ag === "moodys")) out.moodys = mT[0];
  const sT = toks.filter((x) => x.scale === "s");
  const sAg = [];
  for (const g of agencies) if (g.ag !== "moodys" && !sAg.some((x) => x.ag === g.ag)) sAg.push(g);
  if (sT.length && sAg.length) {
    if (sAg.length === 1) out[sAg[0].ag] = sT[0];
    else {
      // Each S&P-scale rating goes to the nearest agency label before it
      // ("S&P: AA+; Fitch: AA"); when every rating sits before the labels
      // ("AA+ / AA (S&P / Fitch)"), they pair in order.
      // A header that names every agency first ("(Moody's/S&P/Fitch): Baa2
      // / BBB / BBB+") pairs in order too.
      const before = (x) => sAg.filter((g) => g.end <= x.at).sort((p, q) => q.end - p.end)[0];
      const allLabelsFirst = Math.max(...agencies.map((g) => g.end)) <= Math.min(...toks.map((x) => x.at));
      if (!allLabelsFirst && sT.every((x) => before(x))) for (const x of sT) { const g = before(x); if (!out[g.ag]) out[g.ag] = x; }
      else sAg.forEach((g, i) => { if (sT[i] && !out[g.ag]) out[g.ag] = sT[i]; });
    }
  }
  for (const k of ["moodys", "sp", "fitch"]) {
    const x = out[k];
    if (!x) continue;
    const after = win.slice(x.at + x.v.length, x.at + x.v.length + 28);
    const o = OUTLOOK_RE.exec(after);
    out.outlook[k] = o ? o[1].toLowerCase().replace(/\s+/g, " ") : null;
    out[k] = x.v;
  }
  if (!out.moodys && !out.sp && !out.fitch) return null;
  return out;
}

// The headline rating: S&P, then Fitch, then Moody's (with its S&P-scale
// equivalent for comparisons).
export function headlineRating(r) {
  if (!r) return null;
  if (r.sp) return { rating: r.sp, agency: "S&P", outlook: r.outlook?.sp || null };
  if (r.fitch) return { rating: r.fitch, agency: "Fitch", outlook: r.outlook?.fitch || null };
  if (r.moodys) return { rating: r.moodys, agency: "Moody's", outlook: r.outlook?.moodys || null };
  return null;
}

// Rating actions in the stock's own headlines since the rating shown: an
// agency name beside an upgrade, a downgrade or an outlook word. Flagged for
// review, never turned into a new rating. "S&P" is also the stock index, so a
// headline whose only agency is S&P must read like a rating action: S&P doing
// it, "by S&P", or rating words with no index talk (2026-12-26: "S&P 500 cuts
// gains as Nvidia slips" used to count).
const AGENCY = "(?<![A-Za-z])(?:S&P(?!\\s*(?:100|400|500|600|1500|futures|index|indices|e-?mini|mid|small|sector))|Moody'?s|Fitch)(?![A-Za-z])";
const ACTION_RE = new RegExp(`${AGENCY}[^.]{0,60}\\b(?:downgrad\\w*|upgrad\\w*|cuts?|lowers|lowered|raises|raised|revis\\w+|outlook|watch|creditwatch|review)\\b|\\b(?:downgrad\\w*|upgrad\\w*|cut|lowered|raised)\\b[^.]{0,40}${AGENCY}|\\bratings?\\b[^.]{0,20}\\b(?:downgraded|upgraded|cut|lowered|raised)\\b[^.]{0,90}${AGENCY}`, "i");
const SP_ACTS_RE = /S&P(?: Global)?(?: Ratings)? (?:has )?(?:downgrad\w+|upgrad\w+|cuts?|lowers|lowered|raises|raised|revises|changes|puts|places) (?!(?:its |their |early |some )?(?:loss|gain|advance|decline|rall))|S&P(?: Global)?(?: Ratings)?'s (?:downgrade|upgrade|cut|rating|outlook)|\bby S&P\b/i;
const RATING_WORD_RE = /\b(?:credit|creditwatch|debt rating|bond rating|issuer rating|junk|investment grade|notch(?:es)?)\b/i;
const GRADE_RE = /(?:^|[\s'"(])(?:AAA|AA[+-]?|A[+-]|BBB[+-]?|BB[+-]?|B[+-]|CCC[+-]?)(?=$|[\s'").,;:])/;
const INDEX_TALK_RE = /\b(?:nasdaq|dow|stocks|futures|wall street|index|indexes|record highs?)\b/i;
const agenciesIn = (title) => [["S&P", /S&P/i], ["Moody's", /Moody'?s/i], ["Fitch", /\bFitch\b/i]].filter(([, re]) => re.test(title)).map(([a]) => a);
const plainTitle = (title) => String(title || "").replace(/[\u2018\u2019]/g, "'").replace(/&amp;/gi, "&");
export function isRatingAction(title) {
  const t = plainTitle(title);
  if (!ACTION_RE.test(t)) return false;
  if (agenciesIn(t).join() !== "S&P" || SP_ACTS_RE.test(t)) return true;
  return (RATING_WORD_RE.test(t) || GRADE_RE.test(t)) && !INDEX_TALK_RE.test(t);
}
// A verified rating is entered from the action itself, so more headlines about
// that same agency's action keep coming for days: not news against it.
export const RATING_NEWS_RULES = Object.freeze({ sameActionDays: 10, keepDays: 180 });
export function ratingNewsOf(headlines, sinceIso, { about = null, verified = null } = {}) {
  const since = sinceIso ? Date.parse(sinceIso) : 0;
  let best = null;
  for (const h of Array.isArray(headlines) ? headlines : []) {
    const title = String(h?.title || "");
    if (!isRatingAction(title) || (about && !about(title))) continue;
    const at = h?.publishedAt ? Date.parse(h.publishedAt) : NaN;
    if (Number.isFinite(at) && since && at < since) continue;
    if (verified?.agency && since) {
      const named = agenciesIn(plainTitle(title));
      if (named.length === 1 && named[0] === verified.agency && (!Number.isFinite(at) || at < since + RATING_NEWS_RULES.sameActionDays * 86400000)) continue;
    }
    const dir = /downgrad|\bcut|lowere?[sd]|negative/i.test(title) ? "down" : /upgrad|raise|positive/i.test(title) ? "up" : "other";
    const row = { title: title.slice(0, 200), date: Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null, dir, link: h?.link || null };
    if (!best || (row.date || "") > (best.date || "")) best = row;
  }
  return best;
}
// The news to show: today's headlines or the one remembered from an earlier
// build, whichever is newer. A headline leaves the feed within days, but the
// rating it questions stays on the page, so the news is kept until a rating
// dated on or after it arrives, or for 180 days.
export function keptRatingNews({ fresh = null, kept = null, ratingAsOf = null, today = null } = {}) {
  const live = kept?.title && kept.date
    && !(ratingAsOf && ratingAsOf >= kept.date)
    && !(today && daysBetween(kept.date, today) > RATING_NEWS_RULES.keepDays) ? kept : null;
  if (!live) return fresh;
  return fresh && (!fresh.date || fresh.date >= live.date) ? fresh : live;
}

// ---------------------------------------------------------------------------
// Rating buckets (ICE BofA OAS on FRED, percent).
export const BUCKET_SERIES = Object.freeze([
  ["AAA", "BAMLC0A1CAAA"], ["AA", "BAMLC0A2CAA"], ["A", "BAMLC0A3CA"], ["BBB", "BAMLC0A4CBBB"],
  ["BB", "BAMLH0A1HYBB"], ["B", "BAMLH0A2HYB"], ["CCC", "BAMLH0A3HYC"],
]);
// Each bucket's latest level and its level on a date (bp).
export function bucketReader(fredContext) {
  const series = {};
  for (const [label, id] of BUCKET_SERIES) {
    const rows = (fredContext?.[id]?.rows || []).filter((r) => r && typeof r.t === "string" && Number.isFinite(r.v));
    if (rows.length) series[label] = rows;
  }
  const at = (label, date) => {
    const rows = series[label];
    if (!rows) return null;
    let best = null;
    for (const r of rows) { if (r.t <= date) best = r; else break; }
    return best ? best.v * 100 : null;
  };
  const latest = (label) => { const rows = series[label]; return rows ? { date: rows[rows.length - 1].t, bp: rows[rows.length - 1].v * 100 } : null; };
  return { has: Object.keys(series).length > 0, labels: Object.keys(series), at, latest };
}
// Where a spread sits among the buckets (nearest on a log scale).
export function impliedBucket(bp, buckets) {
  if (!Number.isFinite(bp) || !buckets?.has) return null;
  let best = null;
  for (const [label] of BUCKET_SERIES) {
    const l = buckets.latest(label);
    if (!l || !(l.bp > 0)) continue;
    const d = Math.abs(Math.log(Math.max(bp, 5)) - Math.log(l.bp));
    if (!best || d < best.d) best = { label, d, bucketBp: Math.round(l.bp) };
  }
  return best ? { rating: best.label, bucketBp: best.bucketBp } : null;
}
// The bucket a company belongs to for the market-wide move: its agency
// rating's letter grade, else where its spread sits.
function letterOf(rating) {
  const n = notchOf(rating);
  if (n == null) return null;
  const sp = spOfNotch(n).replace(/[+\-]/g, "");
  return ["AAA", "AA", "A", "BBB", "BB", "B"].includes(sp) ? sp : "CCC";
}

// ---------------------------------------------------------------------------
// History, trend and the distress read.
export const HIST_MAX = 400;
export function addHistoryPoint(hist, date, bp) {
  const list = Array.isArray(hist) ? hist.filter((p) => Array.isArray(p) && p[0] !== date) : [];
  list.push([date, r1(bp)]);
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return list.slice(-HIST_MAX);
}
function pointOnOrBefore(hist, date) {
  let best = null;
  for (const p of hist || []) { if (p[0] <= date) best = p; else break; }
  return best;
}
const pctileOf = (vals, v) => {
  const a = vals.filter(Number.isFinite);
  if (a.length < 10 || !Number.isFinite(v)) return null;
  let below = 0, eq = 0;
  for (const x of a) { if (x < v) below++; else if (x === v) eq++; }
  return Math.round(((below + 0.5 * eq) / a.length) * 100);
};

// Thresholds (bp). A move counts against the spread it started from, so a
// 20bp rise is noise for a junk name at 600bp and a lot for one at 60bp.
export const CREDIT_RULES = Object.freeze({
  trend20: { minBp: 10, frac: 0.12 },
  fast5: { minBp: 25, frac: 0.2 },
  warn: { levelBp: 500, idio5: { minBp: 40, frac: 0.25 }, idio20: { minBp: 60, frac: 0.35 }, impliedGapNotches: 4 },
  distress: { levelBp: 1000, idio5: { minBp: 100, frac: 0.5 }, idio20: { minBp: 150, frac: 0.75 } },
  watch: { levelBp: 300 },
});
const over = (chg, base, rule) => Number.isFinite(chg) && chg >= Math.max(rule.minBp, rule.frac * Math.max(base || 0, 0));

// The full read for one company from its history (oldest first, [date, bp]),
// its rating and the buckets.
export function creditRead({ hist, rating = null, buckets = null, today = null } = {}) {
  const h = Array.isArray(hist) ? hist : [];
  if (!h.length) return null;
  const last = h[h.length - 1];
  const bp = last[1];
  const back = (n) => (h.length > n ? h[h.length - 1 - n] : null);
  const p5 = back(5), p20 = back(20), p60 = back(60);
  const chg = (p) => (p ? r1(bp - p[1]) : null);
  const chg5 = chg(p5), chg20 = chg(p20), chg60 = chg(p60);
  const d30 = new Date(Date.parse(last[0] + "T00:00:00Z") - 30 * 86400000).toISOString().slice(0, 10);
  const p30 = pointOnOrBefore(h, d30);
  const chg30d = p30 && p30[0] !== last[0] ? r1(bp - p30[1]) : null;
  const implied = impliedBucket(bp, buckets);
  const bucket = letterOf(rating?.rating) || implied?.rating || (bp >= 250 ? "BB" : "BBB");
  // The market-wide move over the same window (the company's bucket).
  const mkt = (p) => {
    if (!p || !buckets?.has) return null;
    const a = buckets.at(bucket, p[0]), b = buckets.at(bucket, last[0]);
    return Number.isFinite(a) && Number.isFinite(b) ? r1(b - a) : null;
  };
  const mkt5 = mkt(p5), mkt20 = mkt(p20);
  const idio5 = chg5 != null ? r1(chg5 - (mkt5 ?? 0)) : null;
  const idio20 = chg20 != null ? r1(chg20 - (mkt20 ?? 0)) : null;
  const R = CREDIT_RULES;
  let trend = null;
  if (chg20 != null) {
    const t = Math.max(R.trend20.minBp, R.trend20.frac * Math.max(p20[1], 0));
    trend = chg20 >= t ? "widening" : chg20 <= -t ? "tightening" : "flat";
  } else if (chg5 != null) {
    const t = Math.max(R.trend20.minBp, R.trend20.frac * Math.max(p5[1], 0));
    trend = chg5 >= t ? "widening" : chg5 <= -t ? "tightening" : "flat";
  }
  const fast = p5 ? over(chg5, p5[1], R.fast5) : false;
  const why = [];
  let level = "ok";
  const ratedNotch = notchOf(rating?.rating);
  const impliedNotch = implied ? notchOf(implied.rating) : null;
  // Letter buckets sit at the middle of their grade (A = A, BBB = BBB).
  const gap = ratedNotch != null && impliedNotch != null ? impliedNotch - ratedNotch : null;
  if (bp >= R.distress.levelBp) { level = "distress"; why.push(`spread ${Math.round(bp)}bp is at distressed levels (1,000bp+)`); }
  if (p5 && over(idio5, p5[1], R.distress.idio5)) { level = "distress"; why.push(`up ${Math.round(idio5)}bp in 5 sessions beyond the market`); }
  if (p20 && over(idio20, p20[1], R.distress.idio20)) { level = "distress"; why.push(`up ${Math.round(idio20)}bp in 20 sessions beyond the market`); }
  if (level !== "distress") {
    if (bp >= R.warn.levelBp) { level = "warn"; why.push(`spread ${Math.round(bp)}bp is deep in high yield`); }
    if (p5 && over(idio5, p5[1], R.warn.idio5)) { level = "warn"; why.push(`up ${Math.round(idio5)}bp in 5 sessions beyond the market`); }
    if (p20 && over(idio20, p20[1], R.warn.idio20)) { level = "warn"; why.push(`up ${Math.round(idio20)}bp in 20 sessions beyond the market`); }
    if (gap != null && gap >= R.warn.impliedGapNotches) { level = "warn"; why.push(`bonds trade like ${implied.rating}, ${gap} notches below its ${rating.rating} rating`); }
  }
  if (level === "ok") {
    if (trend === "widening") { level = "watch"; why.push(`widening: +${Math.round(chg20 ?? chg5)}bp over ${chg20 != null ? 20 : 5} sessions`); }
    else if (bp >= R.watch.levelBp) { level = "watch"; why.push(`spread ${Math.round(bp)}bp is above investment-grade levels`); }
  }
  const vals = h.map((p) => p[1]);
  return {
    spreadBp: r1(bp), asOf: last[0], points: h.length,
    chg5Bp: chg5, chg20Bp: chg20, chg60Bp: chg60, spreadChg30dBp: chg30d,
    mkt5Bp: mkt5, mkt20Bp: mkt20, idio5Bp: idio5, idio20Bp: idio20, bucket,
    spreadPctile: pctileOf(vals, bp),
    trend, fast, level, why,
    implied: implied ? { rating: implied.rating, bucketBp: implied.bucketBp, gapNotches: gap, vs: gap == null ? null : gap >= 3 ? "below" : gap <= -3 ? "above" : "in line" } : null,
    stale: today ? daysBetween(last[0], today) > 6 : false,
  };
}
function daysBetween(a, b) { return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000); }

export function ratingAgeLabel(asOf, today) {
  if (!asOf || !today) return null;
  const d = daysBetween(asOf.slice(0, 10), today);
  return d <= 365 ? "current" : d <= 730 ? "dated" : "stale";
}

// The per-stock block written onto the stock's research file (public) and
// read by the Valuation lab, the umbrella, the price explanation, the
// engines' credit gate, the Top Picks grader and the MCP.
export function creditBlock({ sym, spreads, hist, ratingInfo = null, verified = null, buckets = null, today, headlines = null, about = null, keptNews = null, fundHolds = null }) {
  const sp = spreads?.[sym] || null;
  const read = hist && hist.length ? creditRead({ hist, rating: null, buckets, today }) : null;
  // The rating: a verified hand entry when it is newer than the term sheet.
  let rating = null;
  const fromSec = ratingInfo?.ratings ? headlineRating(ratingInfo.ratings) : null;
  if (fromSec) rating = { ...fromSec, asOf: ratingInfo.filedAt || null, source: "SEC term sheet (FWP)", url: ratingInfo.url || null, all: ratingInfo.ratings };
  if (verified?.rating && (!rating || (verified.asOf || "") >= (rating.asOf || ""))) rating = { rating: verified.rating, agency: verified.agency || null, outlook: verified.outlook ? String(verified.outlook).toLowerCase() : null, asOf: verified.asOf || null, source: "verified rating action", url: verified.sourceUrl || null, all: null };
  const full = read ? creditRead({ hist, rating, buckets, today }) : null;
  const news = keptRatingNews({
    fresh: ratingNewsOf(headlines, rating?.asOf ? rating.asOf + "T00:00:00Z" : null, { about, verified: rating?.source === "verified rating action" ? rating : null }),
    kept: keptNews, ratingAsOf: rating?.asOf || null, today,
  });
  if (!full && !rating) {
    return { v: COMPANY_CREDIT_VERSION, status: "no-bonds", note: "No bonds of this company in the investment-grade or high-yield index sets, and no SEC-filed bond rating found. It may have no public debt, only convertible notes, or bonds too small for the indexes.", cds: null, cdsNote: CDS_NOTE, source: SOURCE_LABEL, ratingNews: news };
  }
  const spark = (hist || []).slice(-60).map((p) => [p[0], p[1]]);
  return {
    v: COMPANY_CREDIT_VERSION,
    status: full ? (full.stale ? "stale" : "ok") : "no-bonds",
    // Shape shared with the price explanation (lib/price-explain.mjs).
    rating: rating?.rating || null, outlook: rating?.outlook || null,
    spreadBp: full?.spreadBp ?? null, spreadChg30dBp: full?.spreadChg30dBp ?? null, spreadPctile: full?.spreadPctile ?? null,
    asOf: full?.asOf || rating?.asOf || null, source: SOURCE_LABEL,
    // Bonds.
    ...(full ? {
      chg5Bp: full.chg5Bp, chg20Bp: full.chg20Bp, chg60Bp: full.chg60Bp, idio5Bp: full.idio5Bp, idio20Bp: full.idio20Bp, mkt20Bp: full.mkt20Bp, bucket: full.bucket,
      trend: full.trend, fast: full.fast, level: full.level, why: full.why, implied: full.implied, points: full.points, spark,
      bonds: sp?.n ?? null, ytwPct: sp?.ytw ?? null, rangeBp: sp ? [sp.minBp, sp.maxBp] : null, rep: sp?.rep || null, funds: fundHolds || null,
    } : { level: null, note: "No bonds of this company in the investment-grade or high-yield index sets; the rating below is from its last SEC-filed bond sale." }),
    // Rating.
    ratingAgency: rating?.agency || null, ratingAsOf: rating?.asOf || null, ratingSource: rating?.source || null, ratingUrl: rating?.url || null,
    ratings: rating?.all || null, ratingAge: rating?.asOf ? ratingAgeLabel(rating.asOf, today) : null,
    ratingNews: news,
    cds: null, cdsNote: CDS_NOTE,
  };
}

// Compact read for the engines' credit gate and the Top Picks veto.
export function creditGateRead(block) {
  if (!block || block.status !== "ok" || !block.level) return null;
  return { level: block.level, spreadBp: block.spreadBp, chg5Bp: block.chg5Bp ?? null, chg20Bp: block.chg20Bp ?? null, idio20Bp: block.idio20Bp ?? null, trend: block.trend || null, asOf: block.asOf || null, why: (block.why || []).slice(0, 2) };
}

// One plain line for the AI grader and the Owner brief.
export function creditLine(sym, block) {
  if (!block) return null;
  const parts = [];
  if (block.rating) parts.push(`${block.rating}${block.ratingAgency ? ` (${block.ratingAgency}${block.ratingAsOf ? `, ${block.ratingAsOf}` : ""})` : ""}${block.outlook ? ` ${block.outlook} outlook` : ""}`);
  if (Number.isFinite(block.spreadBp)) {
    const ch = [block.chg5Bp != null ? `${block.chg5Bp >= 0 ? "+" : ""}${Math.round(block.chg5Bp)}bp 5d` : null, block.chg20Bp != null ? `${block.chg20Bp >= 0 ? "+" : ""}${Math.round(block.chg20Bp)}bp 20d` : null].filter(Boolean).join(", ");
    parts.push(`bond spread ${Math.round(block.spreadBp)}bp over Treasuries${ch ? ` (${ch})` : ""}, ${block.trend || "no trend yet"}`);
  }
  if (block.implied?.vs && block.implied.vs !== "in line") parts.push(`bonds trade like ${block.implied.rating}`);
  if (block.level && block.level !== "ok") parts.push(`credit ${block.level}${block.why?.length ? `: ${block.why[0]}` : ""}`);
  if (block.ratingNews) parts.push(`rating news: "${block.ratingNews.title}"`);
  return parts.length ? `${sym} credit: ${parts.join("; ")}.` : null;
}

export function companyCreditEnabled(env = process.env) {
  return !/^(0|off|false|no)$/i.test(String(env.COMPANY_CREDIT ?? "").trim());
}

// ---------------------------------------------------------------------------
// The bake's plan: which holdings dates to fetch this run. The latest file
// once per ET day (it is dated the prior business day), plus a backfill of
// past dates until 65 sessions are stored. Business days only.
export function businessDaysBack(today, n) {
  const out = [];
  let t = Date.parse(today + "T00:00:00Z");
  while (out.length < n) {
    t -= 86400000;
    const d = new Date(t);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
export function holdingsPlan(state, today, { backfillDays = 65, perRun = 6, latestDue = true } = {}) {
  const have = new Set(state?.dates || []);
  const tried = state?.tried || {};
  const want = businessDaysBack(today, backfillDays).filter((d) => !have.has(d) && !(tried[d] >= 2));
  return { latest: latestDue && state?.fetchedDay !== today, backfill: want.slice(0, perRun) };
}

// Ratings: each issuer is re-read once a week, a few per run.
export function ratingsDue(state, symbols, nowMs, { perRun = 8, everyDays = 7 } = {}) {
  const r = state?.ratings || {};
  const due = symbols.filter((s) => !r[s]?.checkedAt || nowMs - Date.parse(r[s].checkedAt) > everyDays * 86400000);
  due.sort((a, b) => (Date.parse(r[a]?.checkedAt || 0) || 0) - (Date.parse(r[b]?.checkedAt || 0) || 0));
  return due.slice(0, perRun);
}

// EDGAR full-text search for an issuer's bond term sheets.
export function fwpSearchUrl(cik, { phrase = "Expected Ratings", startdt = null, enddt = null } = {}) {
  const q = encodeURIComponent(`"${phrase}"`);
  const dr = startdt && enddt ? `&dateRange=custom&startdt=${startdt}&enddt=${enddt}` : "";
  return `https://efts.sec.gov/LATEST/search-index?q=${q}&forms=FWP&ciks=${String(cik).padStart(10, "0")}${dr}`;
}
export function fwpHits(json) {
  const hits = Array.isArray(json?.hits?.hits) ? json.hits.hits : [];
  return hits.map((h) => {
    const [adsh, file] = String(h?._id || "").split(":");
    const date = h?._source?.file_date || null;
    const cik = (h?._source?.ciks || [])[0] || null;
    if (!adsh || !file || !date || !cik) return null;
    return { adsh, file, date, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, "")}/${file}` };
  }).filter(Boolean).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
export function htmlToText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(td|th)>/gi, "\t").replace(/<\/(tr|p|div|br|li|h\d)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&#8217;|&rsquo;/gi, "'").replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"').replace(/&#\d+;/g, " ")
    .replace(/[ \t]+/g, " ");
}

// ---------------------------------------------------------------------------
// The bake's refresh. Fetchers are passed in (the bake's own, with its
// timeouts and SEC user agent), so tests run it on fixtures.
//   prior        the stored state (company-credit.json), or null
//   symbols      covered operating companies (no funds)
//   fetchText    (url) => text, throws on HTTP errors
//   fetchJson    (url) => parsed JSON (SEC search)
//   cikOf        (sym) => 10-digit CIK or null
//   backfill     false on the Top Picks runs (no past-date downloads)
export function emptyCreditState() {
  return { v: COMPANY_CREDIT_VERSION, dates: [], hist: {}, latest: null, fetchedDay: null, tried: {}, ratings: {}, ratingNews: {}, errors: [], calls: 0 };
}
export function normalizeCreditState(prior) {
  const s = prior && typeof prior === "object" && prior.v === COMPANY_CREDIT_VERSION ? prior : emptyCreditState();
  return { ...emptyCreditState(), ...s, dates: Array.isArray(s.dates) ? s.dates : [], hist: s.hist && typeof s.hist === "object" ? s.hist : {}, tried: s.tried && typeof s.tried === "object" ? s.tried : {}, ratings: s.ratings && typeof s.ratings === "object" ? s.ratings : {}, ratingNews: s.ratingNews && typeof s.ratingNews === "object" ? s.ratingNews : {}, errors: [], calls: 0 };
}
const MAX_CSV_CHARS = 16 * 1024 * 1024;

export async function refreshCompanyCredit({
  prior = null, symbols = [], today, nowMs = Date.now(), treasuryRows = [], tenors, fredContext = null,
  fetchText, fetchJson = null, cikOf = () => null, headlinesOf = () => null, aboutOf = () => null, verifiedOf = () => null,
  backfill = true, perRun = 6, ratingsPerRun = 8, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {},
  maxMs = Infinity, clock = Date.now,
} = {}) {
  const state = normalizeCreditState(prior);
  // A time budget for the whole step: once spent, no more past dates or
  // ratings this bake (the latest file is always tried first).
  const started = clock();
  const late = () => clock() - started > maxMs;
  const curves = curveMapOf(treasuryRows);
  const want = new Set(symbols);
  const patterns = Object.fromEntries(Object.entries(ISSUER_PATTERNS).filter(([s]) => want.has(s)));
  const dateSet = new Set(state.dates);
  const stats = { latest: null, backfilled: 0, holidays: 0, noCurve: 0, ratingsChecked: 0, ratingsFound: 0, issuers: 0, errors: state.errors, timedOut: false };

  // One date's files from both funds. ymd null = the latest file.
  async function readDate(ymd) {
    const byDate = new Map();
    let ok = 0, empty = 0;
    const holds = {};
    for (const f of CREDIT_FUNDS) {
      let text;
      try { state.calls++; text = await fetchText(holdingsUrl(f.portfolioId, ymd)); }
      catch (err) { state.errors.push(`${f.id} ${ymd || "latest"}: ${String(err?.message || err).slice(0, 120)}`); continue; }
      if (!text || !String(text).trim()) { empty++; continue; }
      if (String(text).length > MAX_CSV_CHARS) { state.errors.push(`${f.id} ${ymd || "latest"}: file too large`); continue; }
      const p = parseHoldingsCsv(text, { patterns });
      if (!p) { state.errors.push(`${f.id} ${ymd || "latest"}: not a holdings file`); continue; }
      if (ymd && p.asOf !== ymd) { empty++; continue; }
      ok++;
      if (!byDate.has(p.asOf)) byDate.set(p.asOf, []);
      byDate.get(p.asOf).push(...p.rows);
      for (const s of p.issuers) (holds[s] ||= []).push(f.id);
    }
    return { byDate, ok, empty, holds };
  }
  function store(date, rows) {
    const curve = curveOn(curves, date);
    if (!curve) return null;
    const spreads = issuerSpreads(rows, curve, date, tenors);
    for (const [sym, x] of Object.entries(spreads)) if (Number.isFinite(x.bp)) state.hist[sym] = addHistoryPoint(state.hist[sym], date, x.bp);
    if (!dateSet.has(date)) { dateSet.add(date); state.dates = [...dateSet].sort().slice(-HIST_MAX); }
    return spreads;
  }

  const plan = holdingsPlan(state, today, { perRun: backfill ? perRun : 0 });
  if (plan.latest) {
    const r = await readDate(null);
    let unpriced = 0;
    for (const [date, rows] of r.byDate) {
      const spreads = store(date, rows);
      // No Treasury curve for that date (audit 2026-12-04: the Treasury feed
      // was down from 2026-12-01): the file is read but nothing is stored.
      if (!spreads) { unpriced++; stats.noCurve++; continue; }
      if (!state.latest || date >= state.latest.date) state.latest = { date, spreads, holds: r.holds };
      stats.latest = date;
    }
    // Both funds read and priced: done for the day. A partial read, or a
    // file with no curve to price it against, tries again next bake.
    if (r.ok === CREDIT_FUNDS.length && !unpriced) state.fetchedDay = today;
  }
  for (const d of plan.backfill) {
    if (late()) { stats.timedOut = true; break; }
    if (!curveOn(curves, d)) { stats.noCurve++; continue; }
    const r = await readDate(d);
    if (!r.ok) { if (r.empty) { state.tried[d] = (state.tried[d] || 0) + 1; stats.holidays++; } continue; }
    for (const [date, rows] of r.byDate) if (store(date, rows)) stats.backfilled++;
  }
  // Keep tried marks for 120 days only.
  for (const d of Object.keys(state.tried)) if (daysBetween(d, today) > 120) delete state.tried[d];

  // Ratings from the SEC term sheets, a few issuers a run.
  if (fetchJson) {
    const due = ratingsDue(state, symbols, nowMs, { perRun: ratingsPerRun });
    for (const sym of due) {
      if (late()) { stats.timedOut = true; break; }
      const prev = state.ratings[sym] || null;
      const cik = cikOf(sym);
      const rec = { ...(prev || {}), checkedAt: new Date(nowMs).toISOString() };
      if (!cik) { rec.none = "no SEC company number"; state.ratings[sym] = rec; continue; }
      stats.ratingsChecked++;
      let found = null;
      const tried = new Set();
      try {
        for (const phrase of ["Expected Ratings", "Ratings"]) {
          state.calls++;
          const hits = fwpHits(await fetchJson(fwpSearchUrl(cik, { phrase })));
          await sleep(150);
          for (const h of hits.filter((x) => !tried.has(x.url)).slice(0, 2)) {
            tried.add(h.url);
            // Never step back to an older term sheet than the stored one.
            if (prev?.filedAt && h.date < prev.filedAt) continue;
            state.calls++;
            const text = htmlToText(await fetchText(h.url));
            await sleep(150);
            const ratings = parseRatingsText(text);
            if (ratings) { found = { ratings, filedAt: h.date, url: h.url }; break; }
          }
          if (found) break;
        }
      } catch (err) {
        state.errors.push(`ratings ${sym}: ${String(err?.message || err).slice(0, 120)}`);
      }
      if (found) { Object.assign(rec, found); delete rec.none; stats.ratingsFound++; }
      else if (!prev?.ratings) rec.none = "no SEC term sheet with a rating";
      state.ratings[sym] = rec;
    }
  }

  const buckets = bucketReader(fredContext);
  const blocks = {};
  for (const sym of symbols) {
    blocks[sym] = creditBlock({
      sym, spreads: state.latest?.spreads || {}, hist: state.hist[sym] || null, ratingInfo: state.ratings[sym] || null,
      verified: verifiedOf(sym), buckets, today, headlines: headlinesOf(sym), about: aboutOf(sym), keptNews: state.ratingNews[sym] || null, fundHolds: state.latest?.holds?.[sym] || null,
    });
    // Dated news only: an undated headline can never be outdated by a rating.
    if (blocks[sym].ratingNews?.date) state.ratingNews[sym] = blocks[sym].ratingNews;
    else delete state.ratingNews[sym];
    if (blocks[sym].status !== "no-bonds") stats.issuers++;
  }
  // The stored copy keeps only the latest spreads' summary rows.
  state.errors = state.errors.slice(-20);
  stats.calls = state.calls;
  stats.buckets = buckets.labels;
  return { state, blocks, stats };
}

// The engines' feed: each covered stock's gate read (null when no bonds).
// The two readers the bake hands refreshCompanyCredit: the SEC asks for a
// named User-Agent (SEC_USER_AGENT), the iShares site for a browser one.
// Each read has its own time limit (60 s for a holdings file, 20 s for a
// search) and throws on a non-200 answer.
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
export function creditFetchers({ secUserAgent, fetchImpl = globalThis.fetch } = {}) {
  const body = async (url, accept, timeoutMs) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const sec = /(^|\.)sec\.gov\//.test(url.replace(/^https?:\/\//, ""));
      const res = await fetchImpl(url, { headers: { "user-agent": sec && secUserAgent ? secUserAgent : BROWSER_UA, accept }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } finally { clearTimeout(t); }
  };
  return {
    fetchText: (url) => body(url, /sec\.gov\/Archives/.test(url) ? "text/html,*/*" : "text/csv,text/plain,*/*", 60000),
    fetchJson: async (url) => JSON.parse(await body(url, "application/json", 20000)),
  };
}

export function creditFeed(blocks) {
  const out = {};
  for (const [sym, b] of Object.entries(blocks || {})) { const g = creditGateRead(b); if (g) out[sym] = g; }
  return out;
}
