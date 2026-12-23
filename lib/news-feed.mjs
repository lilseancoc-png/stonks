// Compact, deterministic stock-news aggregation for data/news-feed.json.
//
// This module deliberately keeps two concepts separate:
//   - impact: how likely the event class is to matter to the stock
//   - direction: what the headline wording implies (if anything)
//
// The score is only a ranking device. The browser exposes the broad tier and
// the reasons, never a fake probability. No article bodies or premium Brief
// prose are shipped in the feed.

import { headlineDirection, publisherKind } from "./news-policy.mjs";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 7;
const DEFAULT_MAX_ITEMS = 500;
// Lowest impact score for an SEC 8-K by event class (lib/sec-filing-news.mjs).
const SEC_IMPACT_FLOOR = Object.freeze({
  bankruptcy: 75, restatement: 75, control: 75, cybersecurity: 72, "late-filing": 72,
  earnings: 55, acquisition: 55, agreement: 50, impairment: 55, restructuring: 55, leadership: 50,
});

const CATEGORY_RULES = [
  {
    id: "inflation",
    label: "Inflation",
    base: 58,
    macro: true,
    why: "Inflation prints can reprice the Fed path, Treasury yields, and valuation multiples.",
    re: /\b(cpi\b|consumer price(?:s| index)?|inflation|deflation|ppi\b|producer price(?:s| index)?|pce\b|personal consumption expenditures|price pressures?)\b/i,
  },
  {
    id: "central-banks",
    label: "Fed & rates",
    base: 58,
    macro: true,
    why: "Fed decisions and rate signals can move yields, the dollar, and risk-asset valuations.",
    re: /\b(fed(?:eral reserve)?\b|fomc|powell|fed funds?|interest rates?|rate (?:cut|hike|decision|path|pause)|monetary policy|central bank|treasury yields?|bond yields?|10-year|2-year)\b/i,
  },
  {
    id: "labor",
    label: "Labor",
    base: 55,
    macro: true,
    why: "Labor data changes the growth, wage, and policy outlook watched by the whole market.",
    re: /\b(nonfarm|non-farm|payrolls?|jobs report|employment situation|unemployment|jobless claims?|jolts|job openings|labor market|wage growth)\b/i,
  },
  {
    id: "growth",
    label: "Growth",
    base: 49,
    macro: true,
    why: "Growth data can shift recession odds and the relative outlook for cyclicals and defensives.",
    re: /\b(gdp\b|gross domestic product|retail sales|consumer spending|consumer confidence|pmi\b|ism\b|durable goods|industrial production|housing starts?|building permits?|home sales|economic growth|recession)\b/i,
  },
  {
    id: "policy-trade",
    label: "Policy & trade",
    base: 50,
    macro: true,
    why: "Fiscal and trade policy can change inflation, demand, margins, and cross-border risk.",
    re: /\b(tariffs?|trade (?:war|deal|talks|agreement|truce)|sanctions?|debt ceiling|government shutdown|fiscal policy|budget deficit|stimulus|executive order)\b/i,
  },
  {
    id: "energy-geopolitics",
    label: "Energy & geopolitics",
    base: 47,
    macro: true,
    why: "Energy and geopolitical shocks can move inflation expectations, commodities, and risk appetite.",
    re: /\b(opec|oil prices?|crude|brent|wti|natural.gas|gas storage|geopolit|war\b|cease-?fire|air ?strike|strait of hormuz|nato|nuclear (?:deal|talks|program))\b/i,
  },
  {
    id: "earnings",
    label: "Earnings",
    base: 54,
    why: "Earnings and guidance can reset near-term estimates.",
    // Results are often written without the word "earnings" ("beats
    // estimates", "third-quarter profit", "reports record revenue").
    // A bare "outlook" or "forecast" matched market-size reports ("Forecast to
    // 2030"), analyst roundups and opinion pieces (2026-11-22); it now needs a
    // guidance verb or a company-results word beside it.
    re: /\b(earnings|quarterly results?|eps\b|revenue (?:beat|miss)|profit (?:beat|miss|warning)|guidance|(?:raise[sd]?|rais(?:es|ing)|lift(?:s|ed)?|boost(?:s|ed)?|cut(?:s|ting)?|lower(?:s|ed)?|trim(?:s|med)?|reaffirm(?:s|ed)?|maintain(?:s|ed)?|withdraw(?:s|n)?|tepid|weak|soft|strong|upbeat|downbeat|bleak|rosy|holiday|annual|full[- ]year|quarterly|revenue|profit|sales|earnings) (?:\w+ ){0,2}(?:outlook|forecasts?)|(?:outlook|forecast) (?:raised|cut|lowered|resets?|trimmed|boosted|beats?|misses?)|preannounc|same-store sales|(?:beat|beats|top|tops|miss|misses|exceed|exceeds) (?:\w+ ){0,3}(?:estimates|expectations|forecasts|consensus)|(?:q[1-4]|first[- ]quarter|second[- ]quarter|third[- ]quarter|fourth[- ]quarter|full[- ]year) (?:results|profit|revenue|sales|earnings|loss)|reports? (?:record |higher |lower )?(?:quarterly |q[1-4] )?(?:revenue|profit|sales|results|loss))\b/i,
  },
  {
    id: "ma",
    label: "M&A",
    base: 54,
    why: "A takeover or asset sale can reprice the company quickly.",
    re: /\b(acquir(?:e|es|ed|ing|er)|acquisition|merger|takeover|buyout|strategic alternatives|sale process|agrees? to buy|bid for|go-private)\b/i,
  },
  {
    id: "regulatory",
    label: "Regulatory",
    base: 50,
    why: "Regulatory and court decisions can change the earnings path.",
    re: /\b(fda\b|sec\b|doj\b|ftc\b|antitrust|regulator|regulatory|approval|approved|reject(?:s|ed|ion)|investigation|probe|subpoena|ban(?:s|ned)?|sanction|court|lawsuit|settlement|patent ruling)\b/i,
  },
  {
    id: "capital",
    label: "Capital",
    base: 47,
    why: "Financing and capital returns change dilution, leverage, or per-share value.",
    re: /\b(share offering|stock offering|secondary offering|public offering|convertible notes?|debt offering|bond offering|capital raise|buyback|repurchase|dividend (?:hike|increase|cut|suspend)|stock split)\b/i,
  },
  {
    id: "legal-risk",
    label: "Company risk",
    base: 48,
    why: "A recall, breach, default, or accounting issue can create abrupt downside risk.",
    re: /\b(recall|data breach|cyberattack|hack(?:ed)?|bankrupt(?:cy)?|default|restatement|accounting irregularit|fraud|whistleblower|delist(?:ing)?)\b/i,
  },
  {
    id: "contract",
    label: "Contract",
    base: 43,
    why: "A material order or customer win can change expected revenue.",
    re: /\b(wins? (?:an? )?(?:[\w$%-]+ ){0,5}(?:contract|order)|awarded? (?:an? )?(?:[\w$%-]+ ){0,5}(?:contract|deal)|contract (?:win|award)|order worth|supply agreement|customer agreement|strategic partnership|lands? (?:an? )?(?:[\w$%-]+ ){0,5}(?:deal|contract))\b/i,
  },
  {
    id: "clinical",
    label: "Clinical",
    base: 50,
    why: "Trial and drug decisions are binary catalysts for healthcare names.",
    re: /\b(clinical trial|phase (?:1|2|3|i|ii|iii)\b|trial results?|primary endpoint|drug approval|therapy approval)\b/i,
  },
  {
    id: "leadership",
    label: "Leadership",
    base: 42,
    why: "An abrupt senior-leadership change can shift strategy and confidence.",
    re: /\b(ceo|cfo|chief executive|chief financial officer|chair(?:man|woman)?|founder)\b.*\b(resign|retir|steps? down|depart|appoint|named|oust)/i,
  },
  {
    id: "product",
    label: "Product",
    base: 36,
    why: "A meaningful launch or product issue can change demand expectations.",
    re: /\b(launch(?:es|ed|ing)?|unveil(?:s|ed)?|release(?:s|d)?|new product|product delay|production delay|shipment|deliveries)\b/i,
  },
  {
    id: "analyst",
    label: "Analyst",
    base: 29,
    why: "A rating or target change can move positioning, but usually matters less than hard results.",
    re: /\b(upgrade[sd]?|downgrade[sd]?|price target|initiates? (?:coverage|at)|rating (?:raised|cut)|outperform|underperform|overweight|underweight)\b/i,
  },
  {
    id: "workforce",
    label: "Restructuring",
    base: 35,
    why: "Layoffs or restructuring can change costs and signal demand stress.",
    re: /\b(layoffs?|job cuts?|restructur(?:e|es|ed|ing)|workforce reduction|plant clos(?:e|es|ed|ure))\b/i,
  },
  {
    id: "market",
    label: "Market",
    base: 34,
    why: "Macro news can move the whole tape and the stock's sector with it.",
    re: /\b(fed\b|fomc|interest rates?|rate cut|rate hike|inflation|cpi\b|ppi\b|payrolls?|jobs report|tariffs?|trade war|oil prices?|treasury yields?|recession|geopolit|war\b)\b/i,
  },
];

const RUMOR_RE = /\b(rumou?r|reportedly|explores?|weighs?|may (?:buy|sell|acquire)|could (?:buy|sell|acquire)|in talks?|considering)\b/i;
// Listicles, buy-or-sell questions and "why the stock moved" explainers.
// They borrow catalyst words ("earnings", "Fed") without being the catalyst,
// so they lose points and never reach the high tier whatever they mention.
const CLICKBAIT_RE = /\b(top \d+|\d+ (?:[\w-]+ ){0,2}stocks? to|stocks? to (?:buy|sell|watch|own|avoid|hold)\b|should you (?:buy|sell)|is .* a (?:buy|sell)\b(?!-)|time to (?:buy|sell)\b|why .* stock (?:is|was) (?:up|down)|prediction(?! markets?\b)|forecast for \d{4}|could make you rich|millionaire-maker|no-brainer)/i;
// Recaps, previews and opinion that mention earnings without being a result:
// "Up 2.2% Since Last Earnings Report", call transcripts, the week's earnings
// calendar, "beyond Nvidia earnings". They stay in the Earnings lane but lose
// points and never reach the high tier (2026-11-22: they filled the top 40).
const EARNINGS_CHATTER_RE = /\b(since (?:its |their )?last earnings report|earnings call transcript|transcript\b|earnings (?:calendar|preview|season preview|to watch|week)|week(?:'s|’s)? earnings|(?:thanksgiving|this|next) week(?:'s|’s)? earnings|earnings (?:are|is) (?:due|next|on|this|monday|tuesday|wednesday|thursday|friday)|ahead of (?:its |their )?earnings|before (?:its |their )?earnings|beyond [\w'’ ]{0,30}earnings|nothing to do with|forward earnings|times earnings|\d+(?:\.\d+)?x (?:forward )?earnings)\b/i;
// Roundups and question-headline formats the first list missed.
const ROUNDUP_RE = /\b(can it (?:continue|rebound|recover|keep)|room left to run|really that good|here are \d+|analyst forecasts|forecast to \d{4}|cagr\b|market report \d{4}|buy [\w'’.-]+ now|weekly review|stock movers|market hang)\b/i;
// A listicle, buy-or-sell question or market recap by its title alone
// (2026-12-22: the per-stock read puts these last, lib/news-read-inputs.mjs).
export function isRoundupTitle(title) { const t = String(title || ""); return CLICKBAIT_RE.test(t) || ROUNDUP_RE.test(t); }
const MATERIAL_NUMBER_RE = /(?:\$\s?\d|\b\d+(?:\.\d+)?\s?%|\b\d+(?:\.\d+)?\s?(?:million|billion|trillion|m|b)\b)/i;
const OFFICIAL_MACRO_SOURCE_RE = /\b(federal reserve|bureau of labor statistics|bls\b|bureau of economic analysis|bea\b|census|new york fed|ny fed|fred\b|ism\b)\b/i;
const MACRO_DESK_RE = /\b(cpi\b|inflation|deflation|ppi\b|pce\b|fed(?:eral reserve)?\b|fomc|powell|fed funds?|interest rates?|rate (?:cut|hike|decision|path)|monetary policy|central bank|treasury yields?|bond yields?|10-year|2-year|nonfarm|non-farm|payrolls?|jobs report|jobless claims?|unemployment|jolts|labor market|gdp\b|gross domestic product|retail sales|consumer spending|consumer confidence|pmi\b|ism\b|durable goods|industrial production|housing starts?|building permits?|home sales|recession|tariffs?|trade (?:war|deal|talks|agreement|truce)|opec|oil prices?|crude|brent|wti|debt ceiling|government shutdown|fiscal policy|budget deficit|stimulus|geopolit|war\b|iran|israel|gaza|russia|ukraine|taiwan|cease-?fire|air ?strike|strait of hormuz|nato|nuclear (?:deal|talks|program))\b/i;

function safeHttpUrl(value) {
  if (typeof value !== "string" || value.length > 1000) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function cleanText(value, max = 240) {
  const out = String(value || "").replace(/\s+/g, " ").trim();
  return out.length > max ? out.slice(0, max - 1).trim() + "…" : out;
}

export function normalizeNewsTitle(value) {
  return String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\s+-\s+(?:reuters|bloomberg|cnbc|marketwatch|yahoo finance|associated press|wsj|barron's?)\s*$/i, "")
    .replace(/[^a-z0-9$%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function categoryFor(text, scope) {
  // On a ticker story, a hard company event remains the primary category even
  // when the headline mentions the Fed or inflation as context.
  const rules = scope === "company"
    ? CATEGORY_RULES.filter((rule) => !rule.macro).concat(CATEGORY_RULES.filter((rule) => rule.macro))
    : CATEGORY_RULES;
  for (const rule of rules) {
    if (rule.re.test(text)) return rule;
  }
  if (scope === "market") return CATEGORY_RULES.find((r) => r.id === "market");
  return {
    id: "company",
    label: "Company",
    base: 18,
    why: "Company-specific coverage is useful context until a harder catalyst appears.",
  };
}

function deskFor(row, symbol) {
  if (symbol) return "company";
  if (row?.desk === "macro" || row?.desk === "market") return row.desk;
  const text = `${row?.publisher || row?.source || ""} ${row?.title || ""}`;
  return OFFICIAL_MACRO_SOURCE_RE.test(text) || MACRO_DESK_RE.test(text) ? "macro" : "market";
}

function directionFor(text) {
  return headlineDirection(text);
}

function strongestReaction(symbols, chains) {
  let best = null;
  for (const symbol of symbols) {
    const volume = chains?.[symbol]?.technicals?.volume || {};
    const movePct = Number(volume.priceMove1dPct);
    const rvol = Number(volume.rvol);
    if (!Number.isFinite(movePct) && !Number.isFinite(rvol)) continue;
    const strength = (Number.isFinite(movePct) ? Math.abs(movePct) : 0)
      + (Number.isFinite(rvol) ? Math.max(0, rvol - 1) * 2 : 0);
    if (!best || strength > best._strength) {
      best = {
        symbol,
        movePct: Number.isFinite(movePct) ? Math.round(movePct * 100) / 100 : null,
        rvol: Number.isFinite(rvol) ? Math.round(rvol * 100) / 100 : null,
        _strength: strength,
      };
    }
  }
  if (!best) return null;
  const active = Math.abs(best.movePct || 0) >= 2 || (best.rvol || 0) >= 1.5;
  const { _strength, ...out } = best;
  // SPY's own move, so a company story's tape bonus can read the stock's
  // move beyond the market's (classifyNewsHeadline).
  const spy = Number(chains?.SPY?.technicals?.volume?.priceMove1dPct);
  return { ...out, active, ...(Number.isFinite(spy) && best.symbol !== "SPY" ? { marketMovePct: Math.round(spy * 100) / 100 } : {}) };
}

// ---- Tagging and near-duplicates (2026-11-22) --------------------------------
// Yahoo's per-ticker news lists stories about other companies under a ticker
// (an Alibaba lawsuit under SPY, an AMD story under INTU). A fund tag stays
// only when the title names the fund's ticker; a stock tag stays when
// `aboutSymbol(title, symbol)` (the bake passes the shared company-name test)
// does not say no. An untagged story moves to the covered stocks the title
// names (`namedSymbols`), else to the market desk with the ticker kept as a
// related symbol. Official records (event ids, SEC filings) keep their tags.
function titleNamesTicker(title, symbol) {
  const esc = String(symbol || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!esc) return false;
  return new RegExp(`(?:\\$|\\(|\\b)${esc}\\b`).test(String(title || ""));
}
export function retagTickerRow(row, { sectors = {}, aboutSymbol = null, namedSymbols = null } = {}) {
  const symbol = String(row?.symbol || "").trim().toUpperCase();
  if (!symbol || row?.eventId || (row?.recordKind && row.recordKind !== "article")) return row;
  const fund = sectors[symbol] === "ETF";
  const verdict = fund ? titleNamesTicker(row.title, symbol) : typeof aboutSymbol === "function" ? aboutSymbol(row.title, symbol) : null;
  if (verdict !== false) return row;
  const named = typeof namedSymbols === "function" ? (namedSymbols(row.title) || []).filter((s) => s && s !== symbol) : [];
  if (named.length) return { ...row, symbol: named[0], relatedSymbols: named.slice(1), retaggedFrom: symbol };
  return { ...row, symbol: null, relatedSymbols: [symbol], retaggedFrom: symbol };
}

const DUP_STOP = new Set(["a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "as", "at", "by", "with", "is", "its", "it", "it's", "are", "after", "from", "this", "that", "be", "has", "have"]);
export function titleTokens(title) {
  return new Set(normalizeNewsTitle(title).split(" ").filter((w) => w && !DUP_STOP.has(w)));
}
// Two titles are one story when most words of the shorter one appear in the
// longer one (overlap coefficient 0.75+, 5+ words), they share a symbol (or
// both have none) and they were published within six hours of each other.
export function sameStory(a, b) {
  const ta = titleTokens(a.title), tb = titleTokens(b.title);
  const small = ta.size <= tb.size ? ta : tb, big = small === ta ? tb : ta;
  if (small.size < 5) return false;
  let inter = 0;
  for (const w of small) if (big.has(w)) inter++;
  if (inter / small.size < 0.75) return false;
  const sa = Array.from(a.symbols || []), sb = b.symbols || new Set();
  if (sa.length || sb.size) { if (!sa.some((s) => sb.has(s))) return false; }
  if (a.publishedMs && b.publishedMs && Math.abs(a.publishedMs - b.publishedMs) > 6 * 3600000) return false;
  return true;
}

// Source weight (2026-11-29, news pipeline): how much one source counts when
// the same story arrives from several. Official filings and the wires first,
// then edited publications and company releases, then analysis sites, then
// aggregators and unknown sites. Used to pick the origin of a merged story and
// shown to the per-stock read beside each headline.
export const SOURCE_TIERS = Object.freeze({ official: 1, wire: 1, release: 0.9, publication: 0.85, analysis: 0.5, aggregator: 0.4, unknown: 0.3 });
const WIRES = /^(?:reuters|associated press|ap|ap news|bloomberg|dow jones|dow jones newswires)$/i;
export function sourceTierOf(publisher, kind = null) {
  const k = kind || publisherKind(publisher);
  if (k === "official") return "official";
  if (k === "reporting") return WIRES.test(String(publisher || "").trim()) ? "wire" : "publication";
  if (k === "distributed-release") return "release";
  if (k === "analysis") return "analysis";
  if (k === "aggregator") return "aggregator";
  return "unknown";
}
export function sourceWeight(publisher, kind = null) { return SOURCE_TIERS[sourceTierOf(publisher, kind)] ?? 0.3; }

// One story from several sources becomes one row (the per-stock read used to
// see each copy as its own headline). Rows of one stock; titles compared with
// sameStory (most words shared, published within six hours). The row from the
// heaviest source stays the origin, the longest body is kept, and `alsoIn`
// lists the other sources. Order (newest first) is kept.
export function mergeSameStories(rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && r.title) : [];
  const groups = [];
  for (const row of list) {
    const probe = { title: row.title, symbols: [], publishedMs: Date.parse(row.publishedAt || "") || null };
    const g = groups.find((x) => sameStory(probe, { title: x.head.title, symbols: new Set(), publishedMs: x.ms }));
    if (g) g.rows.push(row);
    else groups.push({ head: row, ms: probe.publishedMs, rows: [row] });
  }
  return groups.map((g) => {
    if (g.rows.length === 1) return g.rows[0];
    const ranked = [...g.rows].sort((a, b) => sourceWeight(b.publisher, b.sourceKind) - sourceWeight(a.publisher, a.sourceKind) || (String(b.body || "").length - String(a.body || "").length));
    const origin = ranked[0];
    const rich = [...g.rows].sort((a, b) => String(b.body || "").length - String(a.body || "").length)[0];
    const alsoIn = g.rows.filter((r) => r !== origin).map((r) => r.publisher || "unknown").filter((v, i, a) => a.indexOf(v) === i);
    const merged = { ...origin, alsoIn };
    if (String(rich.body || "").length > String(origin.body || "").length) {
      merged.body = rich.body;
      merged.contentKind = rich.contentKind;
      merged.bodyPublisher = rich.bodyPublisher || rich.publisher || null;
      merged.bodyLink = rich.bodyLink || rich.link || null;
    }
    return merged;
  });
}

function sourceBoost(sources) {
  if (sources.some(s => publisherKind(s) === "official" || /^(?:reuters|associated press|ap news)$/i.test(s))) return 10;
  if (sources.some(s => publisherKind(s) === "reporting")) return 7;
  return 3;
}

export function classifyNewsHeadline(input, now = new Date()) {
  const title = cleanText(input?.title, 260);
  const scope = input?.scope === "market" ? "market" : "company";
  const category = categoryFor(title, scope);
  const publishedMs = Date.parse(input?.publishedAt || "");
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const ageHours = Number.isFinite(publishedMs) && Number.isFinite(nowMs)
    ? Math.max(0, (nowMs - publishedMs) / 3600000)
    : null;
  const sources = Array.isArray(input?.sources) ? input.sources.filter(Boolean) : [];
  const reaction = input?.reaction || null;
  const unconfirmed = RUMOR_RE.test(title);

  let score = category.base;
  if (ageHours == null) score -= 15;
  else if (ageHours <= 6) score += 20;
  else if (ageHours <= 24) score += 16;
  else if (ageHours <= 72) score += 10;
  else score += 4;
  score += sourceBoost(sources);
  // Publisher strings do not establish independent reporting. Syndication
  // never earns a corroboration bonus.
  if (MATERIAL_NUMBER_RE.test(title)) score += 5;
  if (unconfirmed) score -= 8;
  const clickbait = CLICKBAIT_RE.test(title) || ROUNDUP_RE.test(title);
  if (clickbait) score -= 20;
  const chatter = category.id === "earnings" && !clickbait && EARNINGS_CHATTER_RE.test(title);
  if (chatter) score -= 15;
  if (reaction && ageHours != null && ageHours <= 24) {
    // A company story earns the tape bonus only for the stock's move beyond
    // the market's (2026-11-22): on a broad sell-off every story on every
    // name got +8. Market stories read the index move itself.
    const market = Number(reaction.marketMovePct);
    const raw = Number(reaction.movePct) || 0;
    const move = Math.abs(scope === "company" && Number.isFinite(market) ? raw - market : raw);
    const rvol = Number(reaction.rvol) || 0;
    if (move >= 3 && rvol >= 1.5) score += 8;
    else if (move >= 3 || (rvol >= 1.5 && scope !== "company")) score += 4;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  // Undated items cannot claim the highest attention tier, however material
  // their wording looks; freshness is part of what makes news actionable.
  let impact = score >= 70 ? "high" : score >= 45 ? "notable" : "context";
  if ((ageHours == null || clickbait || chatter) && impact === "high") impact = "notable";
  return {
    category: category.id,
    categoryLabel: category.label,
    impact,
    impactScore: score,
    impactReason: category.why,
    direction: directionFor(title),
    unconfirmed,
    ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10,
  };
}

function addRawStory(map, row, nowMs, windowMs) {
  const title = cleanText(row?.title, 260);
  if (!title) return;
  const key = row?.eventId || normalizeNewsTitle(title);
  if (!key || key.length < 12) return;
  const publishedMs = Date.parse(row?.publishedAt || "");
  const firstSeenAt = row?.firstSeenAt || (row?.carried ? null : new Date(nowMs).toISOString());
  if (!Number.isFinite(publishedMs) && (!Number.isFinite(Date.parse(firstSeenAt)) || Date.parse(firstSeenAt) > nowMs + 15 * 60000 || nowMs - Date.parse(firstSeenAt) > windowMs)) return;
  // Reject wildly future-dated feed errors and expire old stories. Undated
  // items are allowed but rank as context/notable at most.
  if (Number.isFinite(publishedMs)) {
    if (publishedMs - nowMs > 6 * 3600000) return;
    if (nowMs - publishedMs > windowMs) return;
  }
  const symbol = cleanText(row?.symbol, 12).toUpperCase();
  const source = cleanText(row?.publisher || row?.source, 80);
  const link = safeHttpUrl(row?.link);
  const desk = deskFor(row, symbol);
  let story = map.get(key);
  if (!story) {
    story = {
      key,
      eventId: row?.eventId || null,
      firstSeenAt,
      sourceKind: row?.sourceKind || publisherKind(row?.publisher),
      recordKind: row?.recordKind || "article",
      contextOnly: row?.contextOnly === true,
      facts: row?.facts || null,
      title,
      publishedAt: Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : null,
      publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
      link,
      symbols: new Set(),
      sources: new Set(),
      scope: symbol ? "company" : "market",
      desk,
      fromBriefSlate: !!row?.fromBriefSlate,
      carried: !!row?.carried,
      economicRelease: !!row?.economicRelease,
      dateOnly: !!row?.dateOnly,
      macroRead: cleanText(row?.macroRead, 100) || null,
      surprise: ["above", "below", "inline"].includes(row?.surprise) ? row.surprise : null,
    };
    map.set(key, story);
  }
  if (symbol) story.symbols.add(symbol);
  for (const related of row?.relatedSymbols || []) story.symbols.add(related);
  if (source) story.sources.add(source);
  if (!story.link && link) story.link = link;
  if (Number.isFinite(publishedMs) && publishedMs > story.publishedMs) {
    story.publishedMs = publishedMs;
    story.publishedAt = new Date(publishedMs).toISOString();
  }
  if (symbol) {
    story.scope = "company";
    story.desk = "company";
  } else if (story.desk === "market" && desk === "macro") {
    story.desk = "macro";
  }
  story.fromBriefSlate = story.fromBriefSlate || !!row?.fromBriefSlate;
  story.economicRelease = story.economicRelease || !!row?.economicRelease;
  story.dateOnly = story.dateOnly || !!row?.dateOnly;
  if (!story.macroRead && row?.macroRead) story.macroRead = cleanText(row.macroRead, 100);
  if (!story.surprise && ["above", "below", "inline"].includes(row?.surprise)) story.surprise = row.surprise;
  // A fresh copy of the same story clears the carry-forward marker.
  story.carried = story.carried && !!row?.carried;
}

function priorRows(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.title) continue;
    const symbols = item.scope === "company" && Array.isArray(item.symbols) && item.symbols.length
      ? item.symbols
      : [null];
    for (const symbol of symbols) {
      out.push({
        symbol,
        relatedSymbols: item.scope === "market" ? item.symbols : undefined,
        title: item.title,
        eventId: item.eventId || null,
        firstSeenAt: item.firstSeenAt || null,
        sourceKind: item.sourceKind || null,
        recordKind: item.recordKind || "article",
        contextOnly: item.contextOnly === true,
        facts: item.facts || null,
        publisher: item.publisher || (Array.isArray(item.sources) ? item.sources[0] : null),
        publishedAt: item.publishedAt || null,
        link: item.link || null,
        carried: true,
        fromBriefSlate: !!item.fromBriefSlate,
        // Reclassify legacy v1 market rows from their title/source so the
        // first v2 bake still gets a Macro lane during a transient feed outage.
        desk: item.desk || null,
        economicRelease: !!item.economicRelease,
        dateOnly: !!item.dateOnly,
        macroRead: item.macroRead || null,
        surprise: item.surprise || null,
      });
    }
  }
  return out;
}

function macroReleaseRows(releases) {
  return (Array.isArray(releases) ? releases : []).filter((release) => release?.title).map((release) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(release?.date || ""))
      ? String(release.date)
      : null;
    const figures = [
      release?.actual != null ? `actual ${release.actual}` : null,
      release?.consensus != null ? `consensus ${release.consensus}` : null,
      release?.previous != null ? `prior ${release.previous}` : null,
    ].filter(Boolean).join(" · ");
    const title = `${cleanText(release?.title, 140)}${figures ? ` — ${figures}` : ""}`;
    return {
      title,
      publisher: cleanText(release?.source, 80) || "Economic calendar",
      // The calendar does not retain a reliable release time for every series.
      // Noon UTC is only a freshness/sort anchor; dateOnly keeps the browser
      // from presenting it as an exact timestamp.
      publishedAt: date ? `${date}T12:00:00.000Z` : null,
      desk: "macro",
      economicRelease: true,
      dateOnly: true,
      macroRead: release?.read || null,
      surprise: release?.surprise || null,
    };
  }).filter((row) => row.title);
}

export function buildNewsFeedPayload({
  tickerHeadlines = [],
  marketHeadlines = [],
  macroReleases = [],
  chains = {},
  sectors = {},
  priorItems = [],
  builtAtIso = null,
  now = new Date(),
  windowDays = DEFAULT_WINDOW_DAYS,
  maxItems = DEFAULT_MAX_ITEMS,
  aboutSymbol = null,
  namedSymbols = null,
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const safeWindowDays = Math.max(1, Math.min(14, Number(windowDays) || DEFAULT_WINDOW_DAYS));
  const windowMs = safeWindowDays * DAY_MS;
  const stories = new Map();

  // Fresh rows win links/source metadata; recent prior rows are only a
  // graceful carry-forward for a transient ticker or market-feed outage.
  for (const row of tickerHeadlines) addRawStory(stories, retagTickerRow(row, { sectors, aboutSymbol, namedSymbols }), safeNowMs, windowMs);
  for (const row of priorRows(priorItems)) addRawStory(stories, row, safeNowMs, windowMs);
  for (const row of macroReleaseRows(macroReleases)) addRawStory(stories, row, safeNowMs, windowMs);
  for (const h of marketHeadlines) {
    addRawStory(stories, {
      title: h?.title,
      publisher: h?.publisher || h?.source,
      publishedAt: h?.publishedAt || h?.at,
      link: h?.link,
      fromBriefSlate: true,
      desk: deskFor(h, ""),
    }, safeNowMs, windowMs);
  }

  // A wire or aggregator copy of a company press release carries the
  // release's exact title but no event id, so it keyed apart and the News page
  // listed the same announcement twice (AMD / World Labs, 2026-11-16). Fold
  // each such copy into the issuer's own row and keep the official link.
  const issuerByTitle = new Map();
  for (const story of stories.values()) {
    if (story.eventId) issuerByTitle.set(normalizeNewsTitle(story.title), story);
  }
  for (const [key, story] of stories) {
    if (story.eventId) continue;
    const owner = issuerByTitle.get(normalizeNewsTitle(story.title));
    if (!owner || owner === story) continue;
    if (owner.symbols.size && story.symbols.size && !Array.from(story.symbols).some((s) => owner.symbols.has(s))) continue;
    for (const sym of story.symbols) owner.symbols.add(sym);
    for (const src of story.sources) owner.sources.add(src);
    stories.delete(key);
  }

  // Near-duplicate copies of one article (the same piece syndicated under a
  // reworded title) fold into the better-sourced row; distinct articles about
  // one event stay apart. Official records never fold.
  const rank = (st) => (st.sourceKind === "official" ? 3 : st.sourceKind === "reporting" ? 2 : 1);
  const kept = [];
  for (const [key, story] of [...stories.entries()].sort((a, b) => rank(b[1]) - rank(a[1]) || b[1].publishedMs - a[1].publishedMs)) {
    if (story.eventId || story.recordKind !== "article" || story.economicRelease) { kept.push(story); continue; }
    const owner = kept.find((k) => !k.eventId && k.recordKind === "article" && !k.economicRelease && k.scope === story.scope && sameStory(k, story));
    if (!owner) { kept.push(story); continue; }
    for (const sym of story.symbols) owner.symbols.add(sym);
    for (const src of story.sources) owner.sources.add(src);
    if (!owner.link && story.link) owner.link = story.link;
    stories.delete(key);
  }

  const items = [];
  for (const story of stories.values()) {
    const symbols = Array.from(story.symbols).sort();
    // Broad-market headlines use SPY/QQQ only for the optional active-tape
    // readout; they stay market-scoped and do not become ticker stories.
    // A story moved off a ticker (retagTickerRow) keeps that ticker only as a
    // related symbol, so market stories always read the index tape.
    const reaction = strongestReaction(story.scope === "company" && symbols.length ? symbols : ["SPY", "QQQ"], chains);
    const sources = Array.from(story.sources).slice(0, 4);
    const classification = classifyNewsHeadline({
      title: story.title,
      scope: story.scope,
      sources,
      publishedAt: story.publishedAt,
      reaction,
    }, new Date(safeNowMs));
    // An economic surprise is evidence about the release, not a universal
    // bullish/bearish verdict for risk assets. Keep the normal direction chip
    // unresolved and show the factual surprise read separately.
    if (story.economicRelease) classification.direction = "unclear";
    // An 8-K's item numbers say what happened; headline keywords miss most of
    // them ("Past financial statements no longer reliable" scored as context).
    // Raise, never lower, the impact by the filing's event class.
    if (story.recordKind === "sec-filing") {
      const floor = SEC_IMPACT_FLOOR[story.facts?.eventClass] || 0;
      if (floor > classification.impactScore) {
        classification.impactScore = floor;
        classification.impact = floor >= 70 ? "high" : "notable";
      }
    }
    if(story.contextOnly) classification.impactReason = story.recordKind === "economic-release"
      ? "Official weekly inventory figures, compared with the previous week. No consensus surprise or stock direction is inferred; these figures do not add grading points."
      : story.recordKind === "sec-filing" && story.facts?.eventClass === "late-filing"
        ? "The company's own notice to the SEC that a report will be late (Form 12b-25). Collected as source evidence for review; it does not add grading points."
      : story.recordKind === "sec-filing"
        ? "The company's own SEC 8-K filing; the event type comes from the item numbers it lists. Collected as source evidence for review; it does not add grading points."
        : "A linked issuer or regulator announcement for a covered company. Collected as source evidence for review; it does not add grading points.";
    const sectorList = Array.from(new Set(symbols.map((s) => sectors[s]).filter(Boolean))).sort();
    items.push({
      id: story.key.slice(0, 96),
      eventId: story.eventId,
      firstSeenAt: story.firstSeenAt,
      sourceKind: story.sourceKind,
      recordKind: story.recordKind,
      contextOnly: story.contextOnly,
      facts: story.facts,
      title: story.title,
      link: story.link,
      publisher: sources[0] || null,
      sources,
      publishedAt: story.publishedAt,
      scope: story.scope,
      desk: story.desk,
      symbols,
      sectors: sectorList,
      fromBriefSlate: story.fromBriefSlate,
      carried: story.carried,
      economicRelease: story.economicRelease,
      dateOnly: story.dateOnly,
      macroRead: story.macroRead,
      surprise: story.surprise,
      reaction,
      ...classification,
    });
  }

  items.sort((a, b) =>
    (b.impactScore - a.impactScore)
    || (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0)
    || a.title.localeCompare(b.title));
  const capped = items.slice(0, Math.max(1, Number(maxItems) || DEFAULT_MAX_ITEMS));
  const counts = {
    total: capped.length,
    high: capped.filter((i) => i.impact === "high").length,
    notable: capped.filter((i) => i.impact === "notable").length,
    company: capped.filter((i) => i.scope === "company").length,
    market: capped.filter((i) => i.scope === "market").length,
    macro: capped.filter((i) => i.desk === "macro").length,
    marketPulse: capped.filter((i) => i.desk === "market").length,
    activeTape: capped.filter((i) => i.reaction?.active && i.impact !== "context").length,
  };
  return {
    version: 2,
    builtAtIso: builtAtIso || nowDate.toISOString(),
    generatedAtIso: nowDate.toISOString(),
    windowDays: safeWindowDays,
    counts,
    items: capped,
  };
}
