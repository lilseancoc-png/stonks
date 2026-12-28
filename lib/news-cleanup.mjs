// Two kinds of search results that are not news about a company (2026-12-28,
// owner-approved from the data gathering review; docs/news-pipeline.md
// "Option price pages and market report adverts").
//
// 1. Option price pages. Google News lists Yahoo's page for one option
//    contract as a story: "HYG270122P00071000 Interactive Stock Chart". From
//    Dec 4 to Dec 18 they were 361 of the 17,844 saved headline places, four
//    in five for HYG and UVXY. They are left out where the headlines are
//    fetched, before the newest are kept, so an older real story takes the
//    place.
// 2. Adverts for market research reports: "... Market Forecast to Grow from
//    $4.84 Billion (2026) to $15.37 Billion by 2032, Profiling IBM & 20 Other
//    Key Players". They name the company, so the stock news read ranked them
//    with its real news. They stay in the list and are ranked last
//    (relevanceOf in lib/news-read-inputs.mjs).
//
// NEWS_TITLE_CLEANUP=0 (Owner Settings) goes back to both as they were.
// Pure: no network, no AI, no file access.

export function newsCleanupOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_TITLE_CLEANUP ?? "1").trim()); }

// An option contract's code opens the title: ticker, expiry as YYMMDD, C or P,
// strike in eight digits.
const OPTION_PAGE_RE = /^[A-Z]{1,6}\d{6}[CP]\d{8}\b/;
export const isOptionPageTitle = (title) => OPTION_PAGE_RE.test(String(title || "").trim());

export function dropOptionPages(rows, { on = true } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  return on ? list.filter((r) => !isOptionPageTitle(r?.title)) : list;
}

// The wording report sellers use. "CAGR", "other key players", "market to reach
// $X" or a market outlook alone is not enough: companies and reporters say
// those too ("AMD sees AI chip market reaching $1 trillion by 2030", Boeing's
// yearly "Commercial Market Outlook to 2045"). So a title needs a phrase only
// sellers use, or a report's name AND a seller's pitch. When in doubt it stays
// ranked as news: an advert too many costs one place, a lost story costs more.
const MARKET = "(?<!\\b(?:stock|bond|credit|housing|labor|jobs?|oil|crypto) )\\bmarket\\b";
const YEAR = "20[2-4]\\d", SPAN = `${YEAR}\\s?[-–]\\s?${YEAR}`, END = "(?:\\s*(?:[-–—|].*)?$)";
const MONEY = "(?:US|[A-Z]{3} )?\\$?[\\d.,]+\\+? ?(?:(?:m|b|tr)illion|[bt]n|[mbt])\\b";
const PITCH = [
  "[-–—:|;]\\s*(?:capitalize on|capture|track|benchmarks? leading)\\b",
  "\\bfeaturing\\b", ",\\s*profiling\\b", "\\bprofiles of\\b", "\\b(?:battle|compete) for share\\b",
  `\\|[^|]*\\b(?:dominate|reshape the industry)${END}`, `[:|]\\s*[\\w ]*\\bmarket research${END}`, "\\bmarketsandmarkets\\b",
].join("|");
const ADVERT_RE = new RegExp([
  // Phrases only sellers use.
  `,\\s*profiling\\b.*\\bother key players${END}`,
  "\\bglobal strategic business report\\b",
  `${MARKET} (?:size, share\\b|strategic (?:research )?report\\b|(?:\\w+ )?report,? ${SPAN})`,
  `${MARKET} forecast to grow from ${MONEY} \\(${YEAR}\\) to ${MONEY} by ${YEAR}\\b`,
  `[-–—:|]\\s*(?:capitalize on|capture|secure share of) (?:an? |the )?(?:${MONEY}|[\\d.]+% cagr\\b).*\\b(?:market(?: opportunity)? by ${YEAR}|${YEAR} market)\\b`,
  // A report's name, then a pitch.
  `${MARKET} (?:forecast )?to (?:reach|hit) ${MONEY}.*\\bby ${YEAR}\\b.*(?:${PITCH})`,
  `${MARKET}[^|]*\\b(?:report|outlook|forecast|strategies),? (?:to )?${YEAR}\\b.*(?:${PITCH})`,
  `${MARKET}[^|]{0,60}${SPAN}\\b.*(?:${PITCH})`,
  `${MONEY} (?:global )?market opportunity by ${YEAR}\\b.*(?:${PITCH})`,
].join("|"), "i");
export const isResearchAdvert = (title) => ADVERT_RE.test(String(title || ""));
