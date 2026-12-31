// Money raised and handed back, one entry per deal.
//
// The news scan (scripts/build.mjs, "Capital raises tracker") keeps one row per
// headline. One deal makes many headlines: "plans to raise", "drew $58 billion
// in orders", "prices", "is the stock a buy after its bond sale?". Adding the
// rows up counted the same money again and again, took order books for money
// raised, and booked one company's sale under another that the headline also
// named (audit 2026-12-29: debt $187.5B against $57.5B really sold since Oct 5).
//
// This module reads each row for what it says, drops the ones that are not this
// company's own deal, and folds the rest into deals. Pure: rows in, deals out,
// rebuilt from the rows on every build, so a better rule also heals old rows.
//
//   state "sold"       a headline says it was priced, issued, closed or raised
//         "announced"  planned, launched or proposed; no headline says it sold
//         "talks"      only weighed, explored or rumored
//         "authorized" a buyback the board allowed (not shares bought)
//         "stopped"    withdrawn, paused or halted

const DAY = 86400000;
export const RAISE_DEAL_RULES = {
  version: 2,              // 2 (2026-12-31): buybacks done or left over make no deal
  sameDealDays: 14,        // rows this close together are one deal
  closeDays: 60,           // "completes" or the same amount, up to this long after
  talkDays: 30,            // from the first talk of a deal to its launch
  buybackDays: 200,        // the same buyback amount named again
  newPlanDays: 30,         // unless it is announced afresh after this long
  maxReports: 6,           // stories kept per deal
};

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const UNIT = { trillion: 1e12, tn: 1e12, billion: 1e9, bln: 1e9, bn: 1e9, b: 1e9, million: 1e6, mln: 1e6, mm: 1e6, mn: 1e6, m: 1e6 };

// Every US-dollar amount in a text, with what stands around it. C$, A$, HK$,
// S$ and NT$ amounts are other money and are left out.
export function dollarAmounts(text) {
  const t = String(text || "");
  const out = [];
  const re = /(^|[^A-Za-z$])((?:US|USD\s?)?\$)\s?(\d[\d,]*(?:\.\d+)?)[\s-]*(trillion|tn|billion|bln|bn|b|million|mln|mm|mn|m)\b/gi;
  let m;
  while ((m = re.exec(t))) {
    const digits = m[3].replace(/,/g, "");
    const at = m.index + m[1].length;
    const unit = UNIT[m[4].toLowerCase()];
    const places = (digits.split(".")[1] || "").length;
    out.push({ usd: Number(digits) * unit, step: unit / 10 ** places, at, end: m.index + m[0].length });
  }
  return out;
}

// "$35 billion" and "$35.16 billion" are one number told two ways; $36 billion
// is not: they agree when the finer one rounds to the coarser one.
export function sameAmount(a, b) {
  if (!a || !b || num(a.usd) == null || num(b.usd) == null) return false;
  const step = Math.max(num(a.step) || 0, num(b.step) || 0);
  if (!step) return a.usd === b.usd;
  return Math.round(a.usd / step) === Math.round(b.usd / step);
}

// The words that name the deal itself, per kind.
const NOUN = {
  convertible: /\bconvertible\b[^.;]{0,40}?\b(?:notes?|bonds?|debt|offering|securities)\b/i,
  debt: /\b(?:bonds?|notes?|debt|debenture)\s+(?:sale|offering|issuance|deal)s?\b|\bseries of notes\b|\b(?:senior |unsecured |subordinated |junior |high-grade |investment-grade )+(?:notes?|bonds?|debt)\b|\b(?:in|of|worth of) (?:new )?(?:debt|bonds|notes)\b|\b(?:sterling|euro|dollar|yen)[- ]denominated bonds?\b|\b(?:offering of|of) (?:[\w-]+ ){0,4}notes\b/i,
  equity: /\b(?:common stock|preferred stock|preferred|depositary share|stock|share|equity|secondary|public|follow[- ]on|registered direct|at[- ]the[- ]market|atm)\s+(?:equity\s+)?(?:offering|sale|issuance|raise|program)s?\b|\bshare offering\b/i,
  buyback: /\b(?:buybacks?|(?:share|stock)\s+repurchases?|repurchases?\s+(?:program(?:me)?|plan|authori[sz]ation|target)|buying back)\b/i,
};

// Which kind of deal a headline names, if any.
export function raiseKindOf(text) {
  const t = String(text || "");
  if (/\bpreferred\b/i.test(t) && NOUN.equity.test(t)) return "equity";
  if (/\bcapped calls?\b/i.test(t) && NOUN.debt.test(t)) return "convertible";
  for (const kind of ["convertible", "buyback", "debt", "equity"]) if (NOUN[kind].test(t)) return kind;
  return null;
}

const NOT_RAISED_AFTER = /^\s*(?:in|of|worth of)?\s*(?:investor\s+|total\s+|peak\s+)?(?:orders?|demand|bids?|interest|order book|stake|investment|acquisition|revenue|market (?:cap|value)|takeover|merger|program in \d{4})\b/i;
const NOT_RAISED_BEFORE = /\b(?:drew|draws?|drawing|attract(?:s|ed|ing)?|orders? (?:of|top|hit|reach\w*)|demand (?:of|tops?|hits?)|another|stake of|acquir\w+ (?:a|an)|revenue of)\s*(?:an?\s+|about\s+|over\s+|more than\s+|nearly\s+|some\s+)?$/i;
const TOTAL_BEFORE = /\b(?:raise[sd]?|increase[sd]?|boost(?:s|ed)?|lift(?:s|ed)?|expand(?:s|ed)?|bring(?:s|ing)?)\b[^$]{0,60}\bto\s*$/i;

// The amount the headline gives for this deal: the dollar figure nearest to the
// words that name it, never an order book, a stake or a later program.
export function dealAmount(kind, text) {
  const t = String(text || "");
  const list = dollarAmounts(t).filter((a) => !NOT_RAISED_AFTER.test(t.slice(a.end)) && !NOT_RAISED_BEFORE.test(t.slice(0, a.at)) && !(kind === "buyback" && isOldMoney(t, a)));
  if (!list.length) return null;
  const noun = NOUN[kind]?.exec(t);
  const gap = (a) => (!noun ? a.at : a.end <= noun.index ? noun.index - a.end : a.at >= noun.index + noun[0].length ? a.at - (noun.index + noun[0].length) : 0);
  const best = list.slice().sort((a, b) => gap(a) - gap(b) || a.at - b.at)[0];
  return { usd: best.usd, step: best.step, total: kind === "buyback" && TOTAL_BEFORE.test(t.slice(0, best.at)) };
}

const ROUTINE = /\b(?:transactions?\s+(?:under|and completion of|in)\b.*\b(?:buyback|repurchase)|(?:weekly\s+)?share (?:buyback|repurchase) (?:transactions?|activity|update)|update on (?:the |its |ongoing )?(?:ongoing )?share repurchase|(?:continues?|ongoing) share repurchase|repurchase (?:programme|program) update|buyback of [\d,]+ shares|completes? share buyback program)\b/i;
const PAID_BACK = /\b(?:redeem(?:s|ed|ing)?|redemption|calls? (?:all|its|the)\b|issuer call|tender offer|pays? down|repay\w*|exchange offer)\b/i;
const NO_BUYBACK = /\b(?:cuts?|cut|suspend\w*|halt\w*|paus\w*|ends?|stopp?\w*)\b[^.;]{0,30}\b(?:buybacks?|repurchases?)\b|\b(?:hasn.t|has not|haven.t|didn.t|never|no) (?:repurchased|bought back|buybacks?)\b|\bfalling buybacks\b|\b(?:debt|bond|notes?|treasury)\s+(?:buyback|repurchase)/i;
// A dollar figure for buybacks done, or for what is left of an old program, is
// not a new program: "boosts buybacks to $1.5B" is a quarter's buying, and
// "$10.5 billion in buybacks" is the rest of one approved in August.
const GRANTED = /\b(?:(?:re)?authori[sz]\w*|approv\w*|oks|board|plans?|program(?:me)?s?|announc\w*|launch\w*|unveil\w*|enacts?|new|fresh|additional|adds?|added|commit(?:s|ted|ting)?|pledg\w+|earmark\w*|sets? aside|setting aside|targets?|promis\w+|to (?:spend|return|repurchase|buy back))\b/i;
// "Expands buybacks by $70 billion" is new money; "boosts buybacks to $1.5B" is
// the level they reached.
const GROWS_BY = /\b(?:boost|rais|increas|expand|lift|hik|grow|upsiz)\w*\b[^$.;]{0,60}\bby\s+(?:about\s+|up to\s+|another\s+|as much as\s+|over\s+|more than\s+|nearly\s+|an?\s+)*$/i;
const SPENT_BEFORE = /\b(?:spent|spends|repurchased|bought back|retired)\b[^$.;]{0,30}$/i;
const LEFT_AFTER = /^\s*(?:\w+\s+){0,2}(?:left|remain\w*|unused)\b/i;
const isOldMoney = (t, a) => LEFT_AFTER.test(t.slice(a.end)) || SPENT_BEFORE.test(t.slice(0, a.at));
function boughtOrLeft(t) {
  const list = dollarAmounts(t);
  if (!list.length) return false;
  if (list.every((a) => isOldMoney(t, a))) return true;
  return /\b(?:buybacks|repurchases)\b/i.test(t) && !GRANTED.test(t) && !list.some((a) => GROWS_BY.test(t.slice(0, a.at)));
}
const STOPPED = /\b(?:withdraw\w*|cancel\w*|halt\w*|postpone\w*|shelve\w*|scrap\w*|pull(?:s|ed) (?:its |the )?(?:offering|sale|deal)|(?:extends?|extended) pause|paus(?:es|ed|ing))\b/i;
const INSIDER = /\b(?:ceo|cfo|coo|cto|chairman|chairwoman|chair|president|director|officer|co-?founder|founder|insiders?|executives?|counsel|10% (?:share|stock)holder|form 144)\b[^;$]{0,80}(?:\bsells?\b|\bsold\b|\bsales?\b|\bfiles?\b|\bpurchases?\b|\bexecutes?\b|\breports?\b|\$)|\b(?:stock|shares?)\s+sales?\s+by\b/i;
const NOT_A_DEAL = /\b(?:tokeni[sz]ed|initial public offering|(?:ventures?|credit|lending|income) fund|employee (?:shares|stock)|minority interest|on-?chain|stock movers|credit derivatives|default swaps|objects? to|supplier|cfds?|orders? (?:stop|halt))\b/i;
const AGENT = /\b(?:acts? as|appointed|among banks|manag(?:es?|ing) |to manage|facilitat\w+|book-?runn\w+|underwrit\w+|placement agent|on behalf|participat\w+|supports?|mandated|structuring)\b/i;
const BUYER = /\b(?:buys|buying|to buy|could buy|invest(?:s|ing|ment|or)?|interest in|eyes? up to|stake|anchor|cornerstone|backs?)\b/i;
const TALK = /\b(?:could|might|may|would|should|potential\w*|hopes?|prediction|speculat\w*)\b/i;
// Words that say the deal is only being talked about.
const RUMOR = /\b(?:in (?:\w+ )?(?:talks|discussions)|weigh(?:s|ing)|consider(?:s|ing)|eyes|reportedly|market chatter|explor(?:es|ing)|potential|prepar(?:es|ing)|mandates|sources|holding meetings)\b/i;
// A sale in another money is its own deal, next to the one in dollars.
const MONEY = [["euro", /\beuros?\b|€/i], ["sterling", /\bsterling\b|£/i], ["canadian", /\bcanadian\b|\bC\$/i], ["australian", /\baustralian\b|\bA\$/i], ["asia", /\b(?:hong kong|hkd|sgd|singapore|yen|samurai|dim sum|yuan|panda)\b|¥/i], ["swiss", /\bswiss\b/i]];
const moneyOf = (t) => MONEY.find(([, re]) => re.test(t))?.[0] || null;
// "$20 billion in debt" is a sale only next to a word that sells it: a company
// also "has", "carries" or "refinances" debt.
const OWED = /^(?:in|of|worth of)\b/i;
const SELLS = /\b(?:sell\w*|sold|sale|rais\w+|issu\w+|pric(?:es?|ed|ing)|offer\w*|borrow\w*|launch\w*|tap\w*|seek\w*|secur\w+|plac\w+|clos\w+|complet\w+|bond market)\b/i;
// Talk about a deal that has happened: "after its latest stock offering".
const DONE = /\b(?:after|following|latest|recent)\b[^.;:]{0,60}$/i;
const FRESH = /\b(?:announc\w+|(?:re)?authori[sz]es|approves|new|additional|launches)\b/i;
const COMMENT = /\?|\b(?:why|how|what|here.s|undervalued|overvalued|fair value|explained|history|impact|warning|means?|bull case|catch|bargain|cheap|better buy|a buy|great sign|good news|major risk|trending|in focus|full potential|watch|analysts?|here is)\b|\bstock:/i;

const CLOSED = /\b(?:clos(?:es|ed|ing of)|complet(?:es|ed|ion)|finali[sz]e[sd]?|settle[sd]?|issue[sd]?\s+(?:\$|first|notes|bonds|senior))/i;
const PRICED = /\bpric(?:es|ed|ing)\b(?!\s+target)|\b(?:raises|raised|sells|sold|secures|secured|borrows|borrowed|is borrowing|borrowing)\s+(?:about\s+|approximately\s+|roughly\s+|another\s+)?[$€£¥]|\ballocat(?:es|ed)\b|\bpaid [\d.]+% to borrow\b/i;
const NOT_SOLD_YET = /\b(?:plans?|aims?|seeks?|seeking|hopes?|weighs?|considers?|proposed|to raise|to price|up to|in talks|eyes|launch(?:es|ed)?|commences?)\b/i;
const COMBINED = /\b(?:stock|equity|shares?)\s+(?:and|&)\s+(?:bond|debt|note|senior|convertible)|\b(?:bond|debt|notes?)\s+(?:and|&)\s+(?:stock|equity|share)/i;
const PARTIAL = /\b(?:offering|notes?|stock)\s+(?:and|&)\s+(?:depositary|preferred|warrants)/i;
const BANKS = new Set(["GS", "MS", "JPM", "C", "BAC", "WFC", "UBS"]);
const BANK_OK = /^(?:[\s,.$\d%()&:'’-]|and|co|inc|group|corp|corporation|the|its|a|an|new|in|of|to|just|authori[sz]ed|billion|million|bn|b|m|prices?|priced|pricing|announces?|announced|authori[sz]es?|approves?|increases?|increased|dividends?|quarterly|raises?|raised|issues?|issued|launches?|plans?|completes?|closes?|sells?|senior|unsecured|subordinated|high|grade|investment|bonds?|notes?|debt|share|stock|common|preferred|after|bank|wealth|units?|lift|profits?|reports?|results|boosts?|worth)*$/i;

// What one headline says about this company's own deal.
// `ctx`: name (company name), matches(row) the scan's own issuer check,
// nameAt(ticker, text) where the company is first named (-1 if not), and
// others(ticker, text) the places where another covered company is named.
export function readRaiseRow(row, ctx = {}) {
  const t = String(row?.headline || "").replace(/\s+/g, " ").trim();
  const kind = row?.kind;
  const out = (why) => ({ own: false, why });
  if (row?.checked) return { own: true, step: row.step, amount: { usd: row.usd, step: 0, total: false }, combined: null, partial: false, comment: false, checked: true, money: null };
  if (!t || !NOUN[kind]) return out("not a deal");
  if (kind === "buyback" && ROUTINE.test(t)) return out("routine notice");
  if (NOT_A_DEAL.test(t)) return out("not a deal");
  if (kind === "equity" && INSIDER.test(t)) return out("insider sale");
  if (kind !== "buyback" && PAID_BACK.test(t)) return out("debt paid back");
  if (kind === "buyback" && NO_BUYBACK.test(t)) return out("no buyback");
  // "Debt to fund capped calls" is a convertible sale in other words.
  const noun = NOUN[kind].exec(t) || (kind === "convertible" && raiseKindOf(t) === kind ? NOUN.debt.exec(t) : null);
  if (!noun) return out("not a deal");
  if (kind === "debt" && OWED.test(noun[0]) && !SELLS.test(t)) return out("not a deal");
  if (ctx.matches && !ctx.matches(row)) return out("another company");
  const at = ctx.nameAt ? ctx.nameAt(row.ticker, t) : 0;
  if (at >= 0) {
    const nounEnd = noun.index + noun[0].length;
    if (at >= nounEnd) return out("another company");
    const between = t.slice(at, noun.index);
    if (BUYER.test(between) || AGENT.test(between)) return out("another company");
    const others = (ctx.others ? ctx.others(row.ticker, t) : []).filter((i) => i > at && i < noun.index);
    if (others.length) return out("another company");
    if (BANKS.has(row.ticker)) {
      const name = String(ctx.name || "").replace(/^the\s+/i, "").split(/\s+/)[0] || row.ticker;
      const rest = between.replace(new RegExp(`^${name.replace(/[^A-Za-z0-9]/g, ".")}\\w*(?:\\s+(?:sachs|stanley|chase|of america))*`, "i"), "");
      if (!BANK_OK.test(rest) || /^\s+for\s+[A-Z]/.test(t.slice(nounEnd))) return out("another company");
    }
  }
  const amount = dealAmount(kind, t);
  const combined = kind !== "buyback" && COMBINED.test(t);
  if (STOPPED.test(t)) return { own: true, step: "stopped", amount: null, comment: false, money: moneyOf(t) };
  const comment = COMMENT.test(t) || TALK.test(t);
  let step = "plan";
  if (kind === "buyback") step = "authorized";
  else if (CLOSED.test(t) && !NOT_SOLD_YET.test(t)) step = "closed";
  else if (PRICED.test(t) && !NOT_SOLD_YET.test(t.replace(/\bup to\b/gi, ""))) step = "priced";
  return { own: true, step, amount: combined ? null : amount, combined: combined ? amount : null, partial: PARTIAL.test(t), comment, talk: TALK.test(t), rumor: step === "plan" && RUMOR.test(t), money: kind === "buyback" ? null : moneyOf(t), spent: kind === "buyback" && boughtOrLeft(t), fresh: !comment && FRESH.test(t), done: DONE.test(t.slice(0, noun.index)) && !RUMOR.test(t) };
}

const STEP_RANK = { closed: 3, priced: 2, authorized: 1, plan: 1, stopped: 0 };

function settle(deal) {
  const rows = deal.rows;
  const withAmt = rows.filter((r) => r.amount);
  const best = (xs) => xs.slice().sort((a, b) => (b.checked ? 1 : 0) - (a.checked ? 1 : 0) || STEP_RANK[b.step] - STEP_RANK[a.step] || (a.amount.total ? 1 : 0) - (b.amount.total ? 1 : 0) || (a.rumor ? 1 : 0) - (b.rumor ? 1 : 0) || (a.comment ? 1 : 0) - (b.comment ? 1 : 0) || b.day.localeCompare(a.day) || b.amount.usd - a.amount.usd)[0];
  const sold = rows.filter((r) => r.step === "closed" || r.step === "priced");
  const stopped = rows.filter((r) => r.step === "stopped").pop();
  let pick = null;
  if (deal.kind === "buyback") {
    // The newest money first allowed: "$33 billion added" beats "raised to $35 billion".
    pick = withAmt.slice().sort((a, b) => (a.amount.total ? 1 : 0) - (b.amount.total ? 1 : 0) || (a.comment ? 1 : 0) - (b.comment ? 1 : 0) || a.at - b.at)[0] || null;
  } else if (withAmt.length) {
    pick = best(withAmt);
    // "Prices $25 billion common stock and depositary shares" sizes one half.
    if (pick.partial) { const more = withAmt.filter((r) => !r.partial && r.day <= pick.day).sort((a, b) => b.amount.usd - a.amount.usd)[0]; if (more && more.amount.usd > pick.amount.usd) pick = more; }
    // Rows of one step on one day: the larger one has the extra shares or notes in it.
    const same = pick.checked ? null : withAmt.filter((r) => r.step === pick.step && r.day === pick.day && !r.partial).sort((a, b) => b.amount.usd - a.amount.usd)[0];
    if (same && same.amount.usd > pick.amount.usd) pick = same;
  }
  const firstSold = sold[0] || null;
  const state = stopped && !sold.some((r) => r.at > stopped.at) ? "stopped" : deal.kind === "buyback" ? "authorized" : sold.length ? "sold" : rows.every((r) => r.rumor || (r.comment && !r.amount)) && rows.some((r) => r.rumor) ? "talks" : "announced";
  const lead = pick || firstSold || rows.find((r) => !r.comment) || rows[0];
  const day = state === "sold" ? firstSold.day : rows[0].day;
  const uniq = [];
  for (const r of rows) if (!uniq.some((u) => u.headline === r.headline)) uniq.push(r);
  return {
    id: `${deal.ticker}|${deal.kind}|${rows[0].day}`,
    ticker: deal.ticker, kind: deal.kind, day, firstDay: rows[0].day, state,
    amountUsd: pick ? pick.amount.usd : null,
    ...(!pick && rows.some((r) => r.combined) ? { combinedUsd: rows.find((r) => r.combined).combined.usd } : {}),
    headline: lead.headline, publishedAt: lead.publishedAt, link: lead.link || null, publisher: lead.publisher || null,
    stories: uniq.filter((r) => !r.checked).length,
    reports: uniq.slice(-RAISE_DEAL_RULES.maxReports).map((r) => ({ day: r.day, headline: r.headline, step: r.step, amountUsd: r.amount ? r.amount.usd : null, link: r.link || null })),
  };
}

// Deals whose size or sale the scan's headlines never gave, looked up by hand on
// the company's own page or in its SEC filing (2026-12-29). A checked row joins
// the deal like any other row, and its amount wins.
export const CHECKED_DEALS = [
  { ticker: "MSFT", kind: "debt", step: "priced", usd: 25e9, publishedAt: "2026-10-29T23:00:00Z", headline: "Microsoft priced $25 billion of notes in ten parts", publisher: "SEC prospectus", link: "https://www.sec.gov/Archives/edgar/data/0000789019/000119312526442618/d150456d424b2.htm" },
  { ticker: "META", kind: "equity", step: "priced", usd: 37.5e9, publishedAt: "2026-10-27T05:25:00Z", headline: "Meta Platforms priced $25 billion of Class A stock (forward sale) and $12.5 billion of convertible preferred depositary shares", publisher: "SEC term sheet", link: "https://www.sec.gov/Archives/edgar/data/0001326801/000119312526432549/d382225dfwp.htm" },
  { ticker: "META", kind: "debt", step: "priced", usd: 15e9, publishedAt: "2026-11-03T23:00:00Z", headline: "Meta Platforms priced $15 billion of dollar bonds in five parts", publisher: "SEC term sheet", link: "https://www.sec.gov/Archives/edgar/data/0001326801/000119312526445646/d186765dfwp.htm" },
  { ticker: "ORCL", kind: "equity", step: "priced", usd: 10e9, publishedAt: "2026-11-02T23:00:00Z", headline: "Oracle priced $10 billion of common stock at $116 a share", publisher: "Oracle", link: "https://investor.oracle.com/investor-news/news-details/2026/Oracle-Announces-Pricing-of-20-Billion-of-Common-Stock-and-Senior-Notes/default.aspx" },
  { ticker: "CRWV", kind: "equity", step: "priced", usd: 3e9, publishedAt: "2026-12-07T22:00:00Z", headline: "CoreWeave priced $3 billion of Class A stock and warrants at $60 a share", publisher: "CoreWeave", link: "https://investors.coreweave.com/news/news-details/2026/CoreWeave-Announces-the-Pricing-of-a-3-0-Billion-Equity-Offering/default.aspx" },
  { ticker: "ORCL", kind: "debt", step: "priced", usd: 10e9, publishedAt: "2026-11-02T23:00:00Z", headline: "Oracle priced $10 billion of senior notes", publisher: "Oracle", link: "https://investor.oracle.com/investor-news/news-details/2026/Oracle-Announces-Pricing-of-20-Billion-of-Common-Stock-and-Senior-Notes/default.aspx" },
].map((d) => ({ ...d, checked: true }));

// Rows in (the scan's stored headlines), deals out, newest first.
export function raiseDeals(rows, ctx = {}) {
  const R = RAISE_DEAL_RULES;
  const left = {};
  const seen = new Set();
  const own = [];
  for (const raw of rows || []) {
    const at = Date.parse(raw?.publishedAt || "");
    if (!raw?.ticker || !Number.isFinite(at)) continue;
    const headline = String(raw.headline || "").replace(/\s+/g, " ").trim();
    const key = `${raw.ticker}|${raw.kind}|${headline.toLowerCase()}|${new Date(at).toISOString().slice(0, 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const read = readRaiseRow({ ...raw, headline }, { ...ctx, name: ctx.nameOf ? ctx.nameOf(raw.ticker) : raw.name });
    if (!read.own) { left[read.why] = (left[read.why] || 0) + 1; continue; }
    own.push({ ticker: raw.ticker, kind: raw.kind, headline, publishedAt: raw.publishedAt, at, day: new Date(at).toISOString().slice(0, 10), link: raw.link || null, publisher: raw.publisher || null, ...read });
  }
  own.sort((a, b) => a.at - b.at || STEP_RANK[b.step] - STEP_RANK[a.step]);
  const deals = [];
  const fits = (d, r) => {
    if (d.ticker !== r.ticker) return false;
    const sameKind = d.kind === r.kind;
    // "Notes" and "convertible notes" of one size in one fortnight are one deal.
    const cousin = !sameKind && [d.kind, r.kind].every((k) => k === "debt" || k === "convertible");
    if (!sameKind && !cousin) return false;
    const first = d.rows[0].at, last = d.rows[d.rows.length - 1].at;
    const wait = d.rows.every((x) => x.rumor) ? R.talkDays : R.sameDealDays;
    const near = r.at >= first - R.sameDealDays * DAY && r.at <= last + wait * DAY;
    const equal = r.amount && d.rows.some((x) => sameAmount(x.amount, r.amount));
    const monies = new Set(d.rows.map((x) => x.money || "dollar"));
    if (r.kind !== "buyback" && !equal && !(r.comment && !r.money) && !monies.has(r.money || "dollar")) return false;
    if (cousin) return near && equal;
    if (r.kind === "buyback") {
      // Money already spent, or left over, only joins the program of that size.
      if (r.spent && !equal) return false;
      // "Announces a $5 billion plan" months after the last $5 billion plan is a new one.
      if (equal) return Math.abs(r.at - first) <= R.buybackDays * DAY && !(r.fresh && r.at - last > R.newPlanDays * DAY);
      if (!r.amount) return r.at >= first - R.sameDealDays * DAY && r.at <= first + R.buybackDays * DAY;
      return near && r.at - first <= R.sameDealDays * DAY;
    }
    if (near && (r.at - first <= 2 * R.sameDealDays * DAY)) {
      // A deal already sold at one size and a later, different sale are two deals.
      const soldAlready = d.rows.some((x) => x.step === "closed" || x.step === "priced");
      if (soldAlready && r.amount && !equal && r.step !== "closed" && r.at - last > 3 * DAY) return false;
      return true;
    }
    return (equal || (r.step === "closed" && !r.amount)) && r.at >= first && r.at - first <= R.closeDays * DAY;
  };
  const put = (r, create) => {
    const hit = deals.filter((d) => fits(d, r)).sort((a, b) => {
      const eq = (d) => (r.amount && d.rows.some((x) => sameAmount(x.amount, r.amount)) ? 0 : 1);
      return eq(a) - eq(b) || Math.abs(r.at - a.rows[a.rows.length - 1].at) - Math.abs(r.at - b.rows[b.rows.length - 1].at);
    })[0];
    if (hit) {
      hit.rows.push(r); hit.rows.sort((a, b) => a.at - b.at);
      if (r.kind === "convertible") hit.kind = "convertible";
      return true;
    }
    if (create) deals.push({ ticker: r.ticker, kind: r.kind, rows: [r] });
    return create;
  };
  // Reports of a deal first; talk about one only joins a deal it can belong to,
  // and makes one of its own only when it states a size without a "could".
  const makes = (x) => x.step !== "stopped" && !x.spent && (!x.comment || (x.amount && !x.talk) || (x.done && !x.talk));
  const later = [];
  for (const r of own.filter((x) => x.step !== "stopped" && (x.amount || makes(x)))) if (!put(r, makes(r))) later.push(r);
  for (const r of [...later, ...own.filter((x) => x.step !== "stopped" && !x.amount && !makes(x))]) if (!put(r, false)) { const why = r.spent ? "bought already or left over" : "commentary"; left[why] = (left[why] || 0) + 1; }
  for (const r of own.filter((x) => x.step === "stopped")) if (!put(r, false)) left.stopped = (left.stopped || 0) + 1;
  const out = deals.map(settle).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.ticker.localeCompare(b.ticker)));
  // Two sales in one day (dollars and euros) keep separate ids.
  const used = {};
  for (const d of out) { const n = used[d.id] = (used[d.id] || 0) + 1; if (n > 1) d.id += `|${n}`; }
  return { version: R.version, deals: out, leftOut: left, rows: seen.size };
}

// Totals by kind over a set of deals: money sold, money only announced, and
// buybacks allowed. Stopped deals count nowhere.
export function raiseTotals(deals) {
  const t = { sold: {}, announced: {}, authorized: 0, count: 0 };
  for (const d of deals || []) {
    if (d.state === "stopped") continue;
    t.count++;
    if (num(d.amountUsd) == null) continue;
    if (d.kind === "buyback") t.authorized += d.amountUsd;
    else if (d.state === "sold" || d.state === "announced") t[d.state][d.kind] = (t[d.state][d.kind] || 0) + d.amountUsd;
  }
  return t;
}
