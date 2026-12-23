// Largest customers (2026-12-22, owner: "implement 1-4", look-through
// revenue). Companies that sell 10% or more of their revenue to one customer
// must say so, and tag it in the same SEC filing data the segment donuts
// already read. This reads those tags: which customers, what share of
// revenue, for which period. No new download, no AI. Customers are usually
// unnamed ("Customer A"); the label is kept as filed.
//
// Shown on the stock page and the Valuation lab, and returned by the MCP.
// Nothing scores it.

export const CONCENTRATION_VERSION = 1;
// How many already-parsed companies one build may read again to add this
// block, so the first builds after a change stay short.
export const CONCENTRATION_REREADS = 20;

const local = (m) => String(m || "").split(":").pop().replace(/Member$/, "");
// A member that stands for several customers at once ("Top three customers").
// It is not one customer's share.
const GROUP = /(Customers|Distributors|Resellers|Partners|Retailers|Licensees|Wholesalers|Clients|OEMs)$|^(Top|Largest|Other|All|Remaining)(?=[A-Z]|$)|(Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten)Largest|Combined|Aggregate/;

const days = (c) => (c?.periodStart && c?.periodEnd ? (Date.parse(c.periodEnd) - Date.parse(c.periodStart)) / 86400000 : null);

// Every customer-share fact in one filing: { member, share, segment, periodEnd, days }.
export function concentrationFacts(xml, contexts) {
  const out = [];
  const re = /<us-gaap:(ConcentrationRiskPercentage1?)\b([^>]*)>([^<]+)<\/us-gaap:\1>/g;
  let m;
  while ((m = re.exec(String(xml || ""))) !== null) {
    const id = (m[2].match(/contextRef="([^"]+)"/) || [])[1];
    const ctx = id ? contexts?.get(id) : null;
    if (!ctx) continue;
    const dim = (re2) => (ctx.dims || []).find((d) => re2.test(d.axis))?.member || null;
    const benchmark = local(dim(/ConcentrationRiskByBenchmarkAxis$/));
    const type = local(dim(/ConcentrationRiskByTypeAxis$/));
    const customer = dim(/MajorCustomersAxis$/);
    if (!customer || !/Revenue|Sales/.test(benchmark) || /Receivable/.test(benchmark)) continue;
    if (type && !/Customer/.test(type)) continue;
    const d = days(ctx);
    if (d == null || d < 80) continue;
    let share = Number(String(m[3]).trim());
    if (!Number.isFinite(share) || share <= 0) continue;
    if (share > 1 && share <= 100) share /= 100;
    if (share > 1 || share < 0.05) continue;
    const seg = dim(/BusinessSegmentsAxis$/);
    out.push({ member: customer, share, segment: seg ? local(seg) : null, periodEnd: ctx.periodEnd, days: Math.round(d) });
  }
  return out;
}

// The newest period in the newest filing that says anything, one row a
// customer. `filings` is newest first: [{ filed, form, facts }].
export function pickConcentration(filings, { label = (x) => local(x) } = {}) {
  for (const f of filings || []) {
    const rows = f.facts || [];
    if (!rows.length) continue;
    const end = rows.map((r) => r.periodEnd).sort().pop();
    const at = rows.filter((r) => r.periodEnd === end);
    // The quarter when a quarterly report gives both the quarter and the
    // year so far.
    const span = Math.min(...at.map((r) => r.days));
    const by = new Map();
    for (const r of at.filter((x) => Math.abs(x.days - span) <= 10)) {
      // A share filed with no segment is of the whole company; one filed
      // under a segment may only say where that customer buys, so the segment
      // is kept beside it and the plain figure wins when both are there.
      const had = by.get(r.member);
      if (!had || (had.segment && !r.segment) || (!!had.segment === !!r.segment && r.share > had.share)) by.set(r.member, r);
    }
    const all = [...by.values()].map((r) => ({ name: label(r.member), share: Math.round(r.share * 1000) / 1000, ...(r.segment ? { segment: label(r.segment) } : {}), group: GROUP.test(local(r.member)) })).sort((a, b) => b.share - a.share);
    const customers = all.filter((x) => !x.group).slice(0, 6).map(({ group, ...x }) => x);
    const groups = all.filter((x) => x.group).slice(0, 2).map(({ group, ...x }) => x);
    if (!customers.length && !groups.length) continue;
    const sum = customers.reduce((n, x) => n + x.share, 0);
    return {
      periodEnd: end, basis: span >= 340 ? "annual" : span <= 100 ? "quarter" : "year to date", form: f.form || null, filed: f.filed || null,
      customers, groups,
      top: customers.length ? customers[0].share : null,
      // Shares that add up to more than all of revenue overlap: no sum.
      topSum: customers.length && sum <= 1 ? Math.round(sum * 1000) / 1000 : null,
    };
  }
  return null;
}
