// lib/mcp/storyline-tools.mjs — company storylines on the Mingstreet MCP
// (2026-12-22, lib/news-storylines.mjs, Owner only): one running story per
// company from the Owner news log and the stored Alpaca stories, with the
// facts newer news has overturned and any facts the news paragraph leaves
// out (lib/news-public-text.mjs, off by default). Reads news-storylines.json; no live call,
// no AI, no write.

import { STATUS_LABEL, SEVERITY_LABEL, statusWhy } from "../news-storylines.mjs";

const OWNER = "owner";
const day = (v) => { const t = Date.parse(String(v || "").length === 10 ? `${v}T12:00:00Z` : v || ""); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
const DIR = (d) => (d < 0 ? "bad news" : d > 0 ? "good news" : "neither");
const RANK = { escalating: 2, developing: 1, settled: 0 };

export function storylineTools({ fail, envelope, readKey, normSymbol }) {
  return [{
    name: "get_storylines",
    title: "Read company storylines",
    audience: OWNER,
    description: "One running story per company: its news events and stories joined across days by subject (CEO and leadership, investigations, export rules, guidance, deals and so on). Each has a status (escalating = getting worse or bigger, developing = open, settled), a severity (1 minor, 2 serious, 3 major), what the status rests on, the newest story's direction, its threads with their latest items, and, for the serious ones Sonnet has read, a short summary, the figures being argued over with who said them and the exact quote, and the next dates. Also lists older facts that newer news has overturned, and any facts kept out of the news paragraph because only stored Alpaca stories report them (usually none). Pass a symbol for one company in full; without one you get the open storylines, worst first. Status and severity are rules; no grade or Top Pick reads them. The engines open no new long on a major story that is getting worse and halve one on a serious story.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", maxLength: 12, pattern: "^\\$?[A-Za-z][A-Za-z0-9.^=-]{0,9}$", description: "Only this company, with every thread and item." },
        status: { type: "string", enum: ["open", "escalating", "developing", "settled", "all"], description: "Which storylines (default open: escalating and developing)." },
        min_severity: { type: "integer", minimum: 1, maximum: 3, description: "1 minor, 2 serious, 3 major (default 2 without a symbol, 1 with one)." },
        limit: { type: "integer", minimum: 1, maximum: 40, description: "Most storylines listed (default 15)." },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      const { payload } = await readKey(ctx, "news-storylines.json");
      const warnings = [];
      const sym = args.symbol ? normSymbol(String(args.symbol).replace(/^\$/, "")) : null;
      const lines = payload?.lines && typeof payload.lines === "object" ? payload.lines : {};
      const today = new Date(ctx.now()).toISOString().slice(0, 10);
      const want = args.status || (sym ? "all" : "open"), min = args.min_severity || (sym ? 1 : 2);
      const picked = Object.values(lines).filter((l) => l && (!sym || l.sym === sym) && l.severity >= min && (want === "all" || (want === "open" ? l.status !== "settled" : l.status === want)))
        .sort((a, b) => (b.status !== "settled") - (a.status !== "settled") || (b.severity * 2 + RANK[b.status]) - (a.severity * 2 + RANK[a.status]) || String(b.lastAt).localeCompare(String(a.lastAt)));
      const items = sym ? 6 : 2;
      const one = (l) => {
        const r = l.read || null;
        // The newest story can point the other way from the status (a court
        // win on a matter that had been getting worse), so both are given.
        const newest = ((l.threads || []).find((t) => t.subject === l.lead)?.items || [])[0] || null;
        return {
          symbol: l.sym, company: l.name || null, status: l.status, status_text: STATUS_LABEL[l.status] || l.status, severity: l.severity, severity_text: SEVERITY_LABEL[l.severity] || null,
          status_why: statusWhy(l), direction: l.dir < 0 ? "bad news" : l.dir > 0 ? "good news" : "mixed", subject: l.label, latest: l.title, latest_direction: newest ? DIR(newest.dir) : null, open_since: day(l.openedAt), last_item: day(l.lastAt), set_by: l.by === "read" ? "Sonnet's read, checked by code" : "rules",
          threads: (l.threads || []).slice(0, sym ? 5 : 3).map((t) => ({ subject: t.label, status: t.status, status_why: t.why || null, severity: t.severity, open_since: day(t.openedAt), items: t.count, latest: (t.items || []).slice(0, items).map((x) => ({ date: day(x.at), title: x.title, direction: DIR(x.dir), source: x.src || null })) })),
          read: r ? { written: r.on, model: r.model || null, summary: r.summary || null, numbers: (r.numbers || []).map((n) => ({ figure: n.value, what: n.what, who: n.who, quote: n.quote, date: day(n.at), source: n.src })), next_dates: (r.next || []).filter((n) => n.date >= today).map((n) => ({ date: n.date, what: n.what, source: n.src })) } : null,
        };
      };
      const limit = args.limit || 15;
      if (payload?.updatedAt && ctx.now() - Date.parse(payload.updatedAt) > 36 * 3600000) warnings.push("STALE: the storylines were last built more than 36 hours ago.");
      if (picked.length > limit) warnings.push(`MORE: ${picked.length - limit} more storylines match; raise limit or min_severity.`);
      if (sym && !picked.length) warnings.push(`NONE: no storyline on ${sym} matches. That means nothing serious or repeated on one subject in the last 45 days, not that there is no news.`);
      const corrections = Object.values(payload?.corrections || {}).flat().filter((c) => c && (!sym || c.sym === sym)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, sym ? 10 : 8)
        .map((c) => ({ symbol: c.sym, old_fact: c.fact, now: c.now, because: c.by?.title || null, date: day(c.by?.at) }));
      const notes = Object.entries(payload?.notes || {}).filter(([s, n]) => n?.text && (!sym || s === sym)).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, sym ? 1 : 12)
        .map(([s, n]) => ({ symbol: s, note: n.text, read_at: n.at }));
      return envelope(ctx, {
        tool: "get_storylines",
        source: { files: ["news-storylines.json"], page: "/?tab=open-picks" },
        payload: payload?.updatedAt ? { builtAtIso: payload.updatedAt } : null,
        owner: true,
        warnings,
        limitations: [
          "Subjects, status and severity come from keyword and event rules, so an unusual headline can land on the wrong subject. Items cover the last 45 days.",
          "Numbers and dates are what the quoted story says, not checked against other sources.",
          "Context, not a trade signal: whether an escalating story predicts the next moves is still being measured (`record`).",
        ],
        results: { storylines: picked.slice(0, limit).map(one), overturned_facts: corrections, kept_out_of_paragraph: notes, record: payload?.measure || null },
      });
    },
  }];
}
