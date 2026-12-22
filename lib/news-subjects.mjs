// What a news item is about (2026-12-22, news read build; docs/news-pipeline.md
// "Better inputs, superseded facts and storylines"). One small set of subject
// tags, read from the words of a headline, a filing title, a call-brief line
// or an event's detail, so the superseded-facts check (lib/news-facts.mjs)
// and the storylines (lib/news-storylines.mjs) group the same things the same
// way. Rules only: no AI, no network, no file access.

export const SUBJECTS = Object.freeze({
  leadership: { label: "CEO and leadership", serious: true },
  probe: { label: "Investigations", serious: true },
  accounting: { label: "Filings and accounting", serious: true },
  export: { label: "Export rules and China", serious: true },
  tariff: { label: "Tariffs", serious: false },
  legal: { label: "Lawsuits and courts", serious: true },
  regulatory: { label: "Regulators", serious: true },
  deal: { label: "Deals", serious: true },
  guidance: { label: "Guidance", serious: true },
  results: { label: "Results", serious: false },
  contract: { label: "Contracts and customers", serious: false },
  product: { label: "Products and outages", serious: false },
  capital: { label: "Debt, buybacks and share sales", serious: false },
  labor: { label: "Jobs and strikes", serious: false },
});
export const SUBJECT_IDS = Object.freeze(Object.keys(SUBJECTS));
export const subjectLabel = (id) => SUBJECTS[id]?.label || id;
export const isSeriousSubject = (id) => !!SUBJECTS[id]?.serious;

// Most specific first: subjectsOf returns the tags in this order, and the
// first one is the item's own subject.
const RULES = [
  ["accounting", /\b(?:restat(?:e|es|ed|ement|ements)|material weakness|accounting (?:error|irregularit(?:y|ies)|issue|probe|review)|auditor|(?:delay(?:s|ed)?|late|postpon(?:e|es|ed))\b[^.;]{0,30}\b(?:10-?[qk]|quarterly report|annual report|filing)|(?:10-?[qk]|quarterly report|annual report)\b[^.;]{0,30}\b(?:delay(?:s|ed)?|late)|delist(?:ed|ing)?|listing (?:rule|notice|deficiency)|non-?reliance)\b/i],
  ["probe", /\b(?:investigat(?:e|es|ed|ing|ion|ions|ors?)|prob(?:e|es|ed|ing)|subpoena(?:s|ed)?|indict(?:s|ed|ment|ments)?|grand jury|justice department|department of justice|doj|whistleblower|fraud|wells notice|sec (?:charges?|inquiry|enforcement)|inquiry|inquiries|raid(?:s|ed)?)\b/i],
  ["export", /\b(?:export (?:rules?|controls?|curbs?|limits?|licen[cs]es?|bans?|restrictions?|violations?|compliance)|entity list|bureau of industry and security|(?:commerce department|department of commerce)|chip (?:ban|curbs?|smuggling)|smuggl(?:e|ed|ing)|(?:china|chinese|beijing|hong kong)\b[^.;]{0,50}\b(?:sales?|shipments?|deliver(?:y|ies)|revenue|chips?|licen[cs]es?|ban(?:s|ned)?|customers?|orders?|suspend(?:s|ed)?|halt(?:s|ed)?)|(?:sales?|shipments?|deliver(?:y|ies)|revenue|chips?|licen[cs]es?|suspend(?:s|ed)?|halt(?:s|ed)?|ban(?:s|ned)?)\b[^.;]{0,50}\b(?:china|chinese|beijing|hong kong)|taiwan(?:ese)? deliver(?:y|ies))\b/i],
  ["leadership", /\b(?:ceo|cfo|coo|cto|chief (?:executive|financial|operating|technology|accounting) officer|chief executive|chairman|chairwoman|chairperson|board (?:seat|member|chair|of directors)|directors?|president)\b[^.;]{0,80}\b(?:resign(?:s|ed|ation|ing)?|step(?:s|ped|ping)? (?:down|aside|back)|depart(?:s|ed|ure|ing)?|leav(?:e|es|ing)|left|exit(?:s|ed)?|oust(?:s|ed|er)?|fir(?:ed|es|ing)|remov(?:e|es|ed|al)|replac(?:e|es|ed|ement|ing)|succe(?:ed|eds|eded|ssor|ssion)|appoint(?:s|ed|ment)?|nam(?:e|es|ed)|hir(?:e|es|ed)|interim|acting|reinstat(?:e|es|ed|ement|ing)|return(?:s|ed|ing)?|retir(?:e|es|ed|ement|ing)|compensation|pay)\b|\b(?:resign(?:s|ed|ation|ing)?|step(?:s|ped|ping)? (?:down|aside)|depart(?:s|ed|ure|ing)?|oust(?:s|ed|er)?|fir(?:ed|es)|replac(?:e|es|ed|ing)|appoint(?:s|ed|ment)?|nam(?:e|es|ed)|hir(?:e|es|ed)|interim|acting|new|former|reinstat(?:e|es|ed|ement|ing)|retir(?:e|es|ed|ement|ing)|elect(?:s|ed)?)\b[^.;]{0,60}\b(?:ceo|cfo|coo|cto|chief (?:executive|financial|operating|technology|accounting) officer|chief executive|chairman|chairwoman|chairperson|directors?|president)\b|\b(?:reinstate(?:s|d|ment)|leadership change|management change|succession plan|change in (?:directors|officers|leadership|management)|departure of directors)\b/i],
  ["deal", /\b(?:merg(?:e|es|ed|er|ers|ing)|acqui(?:re|res|red|ring|sition|sitions)|takeover|buyout|tender offer|spin-?(?:off|out)|divest(?:s|ed|iture|itures|ing)?|carve-?out|(?:buys?|bought|takes?|sells?|sold|raises?|builds?) (?:an? )?(?:\S+ ){0,3}(?:stake|unit|division|business)|stake in|joint venture|go(?:es|ing)? private|bid for|bidding war)\b/i],
  ["guidance", /\b(?:guid(?:ance|es|ed)|outlook|profit warning|preannounc\w*|(?:raises?|raised|cuts?|lowers?|lowered|withdraws?|withdrew|reaffirms?|reaffirmed|maintains?|reiterates?|trims?|boosts?|sees|expects)\b[^.;]{0,50}\b(?:forecast|full[- ]year|fy ?'?\d{2}|q[1-4]|quarterly?) ?(?:revenue|sales|profit|earnings|eps|forecast|view|target)?)\b/i],
  ["regulatory", /\b(?:fda|ftc|fcc|epa|nhtsa|faa|cfpb|fdic|occ|cma|european commission|eu commission|regulators?|regulatory|regulation|antitrust|anti-?competitive|fin(?:e|es|ed) (?:of|by|for|over)|penalt(?:y|ies)|ban(?:s|ned)?|licen[cs]e (?:revoked|suspended|denied)|(?:wins?|gets?|receives?|secures?|denied|rejects?|grants?) (?:\w+ ){0,3}(?:approval|clearance)|approval (?:for|of))\b/i],
  ["legal", /\b(?:lawsuits?|su(?:e|es|ed|ing)|litigation|class[- ]action|court|judges?|jury|verdict|ruling|ruled|trial|appeal(?:s|ed)?|settle(?:s|d|ment|ments)?|injunction|patent|damages|arbitration|legal (?:risk|case|fight|battle|challenge))\b/i],
  ["tariff", /\b(?:tariffs?|import dut(?:y|ies)|section 232|section 301|trade war)\b/i],
  ["results", /\b(?:earnings|eps|quarter(?:ly)? (?:results|profit|revenue|sales|loss)|q[1-4] (?:results|revenue|profit|sales|eps|earnings)|results|(?:beats?|miss(?:es|ed)?|tops?|topped) (?:\w+ ){0,3}(?:estimates|expectations|views|forecasts))\b/i],
  ["capital", /\b(?:offering|convertible|senior notes|bond sale|debt (?:sale|offering|raise)|credit facility|term loan|buybacks?|repurchas(?:e|es|ed|ing)|dividends?|stock split|dilut(?:ion|ive)|capital raise|raises? \$?\d[\d.,]* ?(?:billion|million|bn|mn|b|m))\b/i],
  ["labor", /\b(?:layoffs?|lay(?:s|ing)? off|laid off|job cuts?|cut(?:s|ting)? (?:[\w,]+ ){0,3}jobs|strikes?|union|walkout|workforce reduction|headcount)\b/i],
  ["contract", /\b(?:contracts?|awarded|award(?:s)? (?:\w+ ){0,3}(?:contract|order)|partnership|partners? with|teams? up|supply (?:deal|agreement)|purchase agreement|orders? (?:from|worth|for)|selected by|(?:wins?|won|signs?|signed|loses?|lost) (?:\S+ ){0,4}(?:contract|deal|order|customer|agreement))\b/i],
  ["product", /\b(?:launch(?:es|ed|ing)?|unveil(?:s|ed)?|recall(?:s|ed|ing)?|outage|breach|hack(?:s|ed)?|cyber-?attack|ransomware|vulnerabilit(?:y|ies)|delay(?:s|ed)?|defect(?:s|ive)?|phase [123]|clinical trial|trial (?:data|results)|rolls? out|new (?:chip|model|product|platform|drug))\b/i],
];
const TYPE_SUBJECT = Object.freeze({ management: "leadership", legal: "legal", regulatory: "regulatory", deal: "deal", guidance: "guidance", earnings: "results", contract: "contract", product: "product" });

// Every subject the text names, most specific first (at most `max`).
export function subjectsOf(text, { max = 3 } = {}) {
  const t = String(text || "").replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  if (!t.trim()) return [];
  const out = [];
  for (const [id, re] of RULES) { if (re.test(t)) { out.push(id); if (out.length >= max) break; } }
  return out;
}
// One event's subjects: from its title and detail, else from the type the
// read gave it. Analyst notes, industry stories and "other" have none unless
// their words name one.
export function eventSubjects(ev) {
  const own = subjectsOf(`${ev?.detail || ""}. ${ev?.src?.kind === "call" ? "" : ev?.title || ""}`);
  const byType = TYPE_SUBJECT[ev?.type] || null;
  if (!own.length) return byType ? [byType] : [];
  // The read's type breaks a tie: a management event whose detail also names
  // a probe is about the management change first.
  return byType && own.includes(byType) ? [byType, ...own.filter((x) => x !== byType)] : own;
}

const STOP = new Set(["the", "and", "for", "with", "from", "that", "this", "its", "has", "have", "had", "was", "were", "are", "will", "after", "over", "into", "about", "than", "said", "says", "company", "inc", "corp", "group", "new", "summary", "risk", "legal", "financial", "capital", "also", "last", "call", "earnings", "stock", "shares", "which", "their", "they", "been", "being", "amid", "year", "quarter", "his", "her"]);
const stem = (w) => w.replace(/'s$/, "").replace(/(?:ations?|ements?|ments?|ing|ed|es|s)$/, "").slice(0, 7);
// The words of a claim that carry its meaning, shortened so "resigned",
// "resigns" and "resignation" match.
export function claimWords(text) {
  const out = new Set();
  for (const w of String(text || "").toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9$%.' -]+/g, " ").split(/[\s-]+/)) {
    const v = w.replace(/^[.'$]+|[.']+$/g, "");
    if (v.length < 3 || STOP.has(v)) continue;
    const s = /^\d/.test(v) ? v : stem(v);
    if (s.length >= 3) out.add(s);
  }
  return out;
}
// Do two texts state the same claim? The share of the shorter one's words
// that the longer one holds, with at least `min` shared.
export function claimOverlap(a, b) {
  const x = a instanceof Set ? a : claimWords(a), y = b instanceof Set ? b : claimWords(b);
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  if (!small.size) return { shared: 0, share: 0 };
  let shared = 0;
  for (const w of small) if (big.has(w)) shared++;
  return { shared, share: shared / small.size };
}
export function sameClaim(a, b, { min = 2, share = 0.5 } = {}) {
  const o = claimOverlap(a, b);
  return o.shared >= min && o.share >= share;
}
