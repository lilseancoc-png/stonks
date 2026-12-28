// lib/mcp/valuation-tools.mjs — the Valuation lab on the Mingstreet MCP.
//
// value_stock (Owner): one stock's modeled value from the eight methods on
// valuation-lab.json (lib/valuation-lab.mjs), under a named environment
// (recession, tariffs, a party sweep, ...) and any inputs the caller
// overrides, with what today's price implies, the inputs that move the answer
// most, the range of outcomes, the then-vs-now / analysts story and the
// plain-English gap read. Same code as the page; read-only, zero AI calls, no
// live request. The whole answer can pass the size an AI app reads in one go
// (about 74 KB for a big stock, 2026-12-25), so fitResults shortens the long
// parts, least needed first, and says which; `sections` keeps a part whole.
import { valuationLabFactory, VALUATION_LAB_KEY } from "../valuation-lab.mjs";
import { valuationUmbrellaFactory } from "../valuation-umbrella.mjs";

const OWNER = "owner";
const r2 = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

// The long parts of a value_stock answer and how each one reads when it is
// shortened, in the order they are cut. The model's numbers (values, methods, inputs,
// implied growth, drivers, range) are never cut.
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x : []);
const short = (s, n) => (typeof s === "string" && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? null);
const mapVals = (o, f) => (isObj(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)])) : null);
const SHORTEN = {
  data_holes: (h) => ({ names: h.names, not_collected: list(h.not_collected).map((x) => short(x?.what, 80)) }),
  scenarios: (s) => list(s).map((x) => ({ id: x.id, label: x.label })),
  why_priced_here: (w) => ({
    summary: w.summary, attribution: w.attribution,
    lenses: mapVals(w.lenses, (L) => ({ label: L.label, stance: L.stance, factors: list(L.factors).map((x) => ({ label: x.label, pull: x.pull, reading: short(x.reading, 160) })), blind_spots: list(L.blind_spots).length })),
  }),
  umbrella: (u) => {
    const { bridge_from_clean: _b, ladder: _l, policy_ladder: _p, market_reads: _m, ...rest } = u;
    return { ...rest, factors: list(u.factors).map((f) => ({ key: f.key, label: f.label, counted: f.counted, odds_pct: f.odds_pct, move_if_worse: f.move_if_worse, move_if_lifted: f.move_if_lifted, price_implied_worse_pct: f.price_implied_worse_pct, note: short(f.note, 160) })) };
  },
  trends: (t) => ({
    market: mapVals(t.market, (m) => (isObj(m) ? Object.fromEntries(Object.entries(m).filter(([, v]) => v == null || typeof v !== "object").map(([k, v]) => [k, short(v, 200)])) : m)),
    stock: t.stock ? { ...t.stock, items: list(t.stock.items).map((it) => ({ key: it.key, label: it.label, direction: it.direction, early: it.early, effect_pct: it.effect_pct })) } : null,
  }),
  big_news: (n) => list(n).map((x) => ({ label: x.label, surprise: x.surprise, impact: x.impact, needs_review: x.needs_review, title: x.title, at: x.at, priced_in: isObj(x.priced_in) ? x.priced_in.state ?? null : x.priced_in, scenario: x.scenario, model_move_pct: x.model_move_pct })),
  story: (s) => { const { stats: _s, ...rest } = s; return rest; },
};
export const VALUE_SECTIONS = Object.freeze(Object.keys(SHORTEN));

// Shortens the long parts one at a time until the answer fits `maxBytes`,
// leaving the parts the caller asked for to the end. { results, cut }.
export function fitResults(results, { maxBytes, keep = [] } = {}) {
  const size = (x) => Buffer.byteLength(JSON.stringify(x) ?? "", "utf8");
  const out = { ...results }, cut = [];
  let left = size(out);
  for (const k of [...VALUE_SECTIONS.filter((x) => !keep.includes(x)), ...VALUE_SECTIONS.filter((x) => keep.includes(x))]) {
    if (!(maxBytes > 0) || left <= maxBytes) break;
    if (out[k] == null || (Array.isArray(out[k]) && !out[k].length)) continue;
    const before = size(out[k]), next = SHORTEN[k](out[k]), after = size(next);
    if (after >= before) continue;
    out[k] = next; left += after - before; cut.push(k);
  }
  return { results: out, cut };
}

export function valuationTools({ fail, envelope, readKey, normSymbol, maxBytes = null }) {
  const lab = valuationLabFactory();
  const umb = valuationUmbrellaFactory(lab);
  const oddsProps = { type: "object", properties: { worse: { type: "number", minimum: 0, maximum: 95 }, lifted: { type: "number", minimum: 0, maximum: 95 } }, additionalProperties: false };
  const inputProps = Object.fromEntries(lab.INPUTS.map((i) => [i.key, { type: "number", minimum: i.min, maximum: i.max, description: `${i.label} (${i.unit}).` }]));
  return [{
    name: "value_stock",
    title: "Value a stock (Valuation lab)",
    audience: OWNER,
    description: "Mingstreet's Valuation lab for one covered stock: eight methods (DCF, earnings path, peer and own-history multiples, PEG, earnings power, book plus excess returns, street target) blended against the price. Returns what the price implies, the biggest drivers, a rate x growth grid, a range of outcomes, the story vs analysts, big news since the last report, the `umbrella` (seven factors with rule-set odds: clean, odds-weighted, lifted and stress values), `trends` (rates, credit, bond sales, hyperscaler capex, sector money and what another year of them does to the value), `why_priced_here` (the move split into market, peers and own, plus factors under four lenses with evidence and blind spots) and `data_holes`. Optional: `scenario`, `inputs` / `weights`, `umbrella_odds`, `sections` (long parts to keep whole). Owner only.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", maxLength: 12, description: "Covered stock ticker (ETFs are not valued)." },
        scenario: { type: "string", maxLength: 24, description: "Optional named environment applied before your inputs: base, bear, bull, outside (growth as past companies like it had it), rates-up, rates-down, recession, soft, stagflation, boom, deflation, cuts, higher, term, euphoria, bearmkt, credit, tariffs, tradedeal, taxcut, taxhike, dsweep, rsweep, dsplit, rsplit, oilspike, oilcrash, strongusd, weakusd. The result lists the ones this stock has." },
        inputs: { type: "object", properties: inputProps, additionalProperties: false, description: "Optional overrides of the default inputs." },
        weights: {
          type: "object",
          properties: Object.fromEntries(lab.WEIGHT_KEYS.map((k) => [k, { type: "number", minimum: 0, maximum: 100 }])),
          additionalProperties: false,
          description: "Optional method weights (dcf, earnings, peers, history, peg, power, book, street); a method you leave out keeps its default weight (set it to 0 to drop it); normalized over the methods that produce a value.",
        },
        umbrella_odds: {
          type: "object",
          properties: Object.fromEntries(umb.KEYS.map((k) => [k, oddsProps])),
          additionalProperties: false,
          description: "Optional umbrella odds in percent per factor (rates, financing, policy, legal, demand, geo, trends), each { worse, lifted }; a factor you leave out keeps the build's odds. geo has no lifted state. For trends, worse = trends go against the stock, lifted = trends go its way.",
        },
        sections: { type: "array", maxItems: VALUE_SECTIONS.length, items: { type: "string", enum: [...VALUE_SECTIONS] }, description: "Long parts to keep whole. A full answer is too long for one read, so the long parts come shortened (a TRIMMED warning names them); name one or two here to get them in full." },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      const sym = normSymbol(args.symbol);
      const { payload } = await readKey(ctx, VALUATION_LAB_KEY);
      const stored = payload?.rows?.[sym];
      // A backup street target from Webull stays on the Owner page only (not
      // through the MCP): the method reads "No analyst target" here instead.
      const row = stored?.street?.source === "webull-backup"
        ? { ...stored, street: { mean: null, low: null, high: null, n: null, rating: stored.street.rating ?? null } }
        : stored;
      if (!row) fail("NOT_FOUND", `${sym} has no valuation row (ETFs and names without fundamentals are left out).`);
      const def = lab.defaults(row);
      const scenarios = lab.scenarios(row);
      let start = def.inputs;
      let usedScenario = null;
      const warnings = [];
      if (args.scenario != null && args.scenario !== "") {
        const applied = lab.applyScenario(row, def.inputs, String(args.scenario));
        if (applied) { start = applied; usedScenario = String(args.scenario); }
        else warnings.push(`Unknown scenario "${String(args.scenario).slice(0, 24)}" for ${sym}; defaults used.`);
      }
      const plain = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
      const inputs = { ...start, ...plain(args.inputs), weights: { ...start.weights, ...plain(args.weights) } };
      const a = lab.analyze(row, inputs);
      // The umbrella at the same inputs (2026-11-30): the build's odds, or
      // the caller's per factor.
      let umbrella = null;
      if (row.umbrella && !row.umbrella.error) {
        const base = row.umbrella.odds || {};
        const asked = plain(args.umbrella_odds);
        const odds = {};
        for (const k of umb.KEYS) odds[k] = { ...(base[k] || {}), ...plain(asked[k]) };
        const ev = umb.evaluate(row, inputs, odds);
        const why = ev ? umb.whyPriced(row, ev, a.implied, a.result.inputs) : null;
        if (ev) umbrella = {
          clean_value: ev.clean, mingstreet_value: ev.today, lifted_value: ev.lifted, stress_value: ev.stress,
          gap_pct: ev.gapPct, clean_gap_pct: ev.cleanGapPct, umbrella_pct: ev.umbrellaPct,
          chance_above_price_pct: ev.chanceAbove, p10: ev.p10, median: ev.p50, p90: ev.p90,
          price_implies_each_worry_pct: ev.together?.pct ?? null, price_implies_note: ev.together?.note || null, our_average_worse_pct: ev.oursAvgWorse,
          factors: ev.factors.map((f) => ({
            key: f.key, label: f.label, counted: f.applies, odds_pct: f.applies ? f.odds : null, changed_by_caller: f.changed,
            states: f.states, move_if_worse: f.moveIfWorse, move_if_lifted: f.moveIfLifted,
            price_implied_worse_pct: f.implied?.pct ?? null, price_implied_note: f.implied?.note || null,
            inputs_if_worse: f.inputs?.worse ? umb.describe(f.inputs.worse, row) : null, inputs_if_lifted: f.inputs?.lifted ? umb.describe(f.inputs.lifted, row) : null,
            evidence: f.why, note: f.note, what_would_change_it: f.trigger,
          })),
          bridge_from_clean: ev.bridge,
          why_priced_this_way: why ? why.lines.map((l) => l.text) : [],
          where_we_sit: why?.verdict || null,
          ladder: why?.ladder || [],
          // How big tighter export rules could be, by who says so; values at
          // the build's own inputs and odds.
          ...(row.umbrella.exposure?.policy?.ladder ? { policy_ladder: row.umbrella.exposure.policy.ladder } : {}),
          three_month_check: payload?.umbrella?.check || null,
          market_reads: payload?.umbrella?.ctx || null,
        };
      }
      const rng = a.range;
      const res = a.result;
      const full = envelope(ctx, {
        tool: "value_stock",
        source: { key: VALUATION_LAB_KEY, page: `/?tab=valuation-lab&symbol=${sym}` },
        payload,
        owner: true,
        warnings,
        limitations: [
          "Umbrella odds are Mingstreet's estimates from written rules on the build's data, not market prices; the input changes for each state are rules of thumb shown in each factor.",
          "A model on reported numbers and analyst estimates; it leaves out anything not in them. Defaults are starting points, not a forecast.",
          "The 10-year yield and every other input are from the last build unless you override them.",
          "Party scenarios use the sector's past returns under each party since 2001: history, not a forecast or a cause.",
        ],
        results: {
          symbol: sym, name: row.name, market_price: row.spot,
          modeled_value: r2(res.value), gap_pct: r2(res.gapPct), before_macro: r2(res.beforeMacro), macro_adjust_pct: r2(res.macroPct),
          methods: Object.fromEntries(lab.METHODS.map((m) => [m.key, { label: m.label, value: r2(res.methods[m.key].value), weight_share: r2(res.weightShares[m.key] ?? 0), note: res.methods[m.key].reason || null }])),
          peer_parts: (res.methods.peers.parts || []).map((p) => ({ label: p.label, value: r2(p.value) })),
          rates: Object.fromEntries(Object.entries(res.rates).map(([k, v]) => [k + "_pct", r2(v)])),
          inputs: res.inputs, input_sources: def.sources,
          implied_by_price: Object.fromEntries(Object.entries(a.implied).map(([k, v]) => [k, r2(v)])),
          expectations_gap: row.gap ? { read: row.gap.lines, price_needs_growth_pct: row.gap.needs, analysts_next_year_growth_pct: row.gap.analysts, gap_pts: row.gap.gapPts, measured_on: row.gap.kind === "eps" ? "earnings" : "sales", verdict: row.gap.verdict, company_guide: row.gap.guide || null, options_low_case: row.gap.low || null, gpu_rent: row.gap.gpuRent || null } : null,
          option_implied_odds: row.odds ? { ...row.odds, note: payload?.oddsNote || null } : null,
          top_drivers: a.drivers.slice(0, 6).map((d) => ({ input: d.key, label: d.label, step: d.step, unit: d.unit, value_low: r2(d.low), value_high: r2(d.high) })),
          rate_growth_grid: { rate_shifts_bp: a.grid.shifts, rows: a.grid.rows.map((r) => ({ g1_pct: r2(r.g1), values: r.cells.map(r2) })) },
          measured_rate_response_pct: r2(res.measuredRatePct),
          macro_parts_pct: Object.fromEntries(Object.entries(res.macroParts).map(([k, v]) => [k, r2(v)])),
          policy_factors: Object.fromEntries(Object.entries(res.policy).map(([k, v]) => [k, typeof v === "number" ? r2(v) : v])),
          range_of_outcomes: rng ? { draws: rng.n, p10: r2(rng.p10), p25: r2(rng.p25), median: r2(rng.p50), p75: r2(rng.p75), p90: r2(rng.p90), mean: r2(rng.mean), chance_above_price_pct: r2(rng.aboveShare * 100), recession_odds_pct: rng.recessionOdds, recession_draws: rng.recessionDraws } : null,
          story: { views: a.story.views, analysts_may_be_missing: a.story.analystsMiss, model_may_be_missing: a.story.modelMiss, usual_surprise_pct: a.story.beat, stats: row.story || null },
          scenario: usedScenario,
          scenarios: scenarios.map((x) => ({ id: x.id, group: x.group, label: x.label, note: x.note })),
          options_range_1y: row.optionsRange || null,
          read: a.explain,
          peers: row.peers, street: row.street, context: row.context,
          // Company credit (2026-12-01): its own bond spread (the borrowing
          // spread input starts from it) and the read the umbrella's
          // financing odds use. Null for a company with no index bonds.
          company_bond: row.bond || null,
          // Reality checks (2026-12-22): how often companies growing this fast
          // delivered the growth the price needs (at your inputs), red flags
          // in its own SEC filings, and its largest customers.
          outside_view: a.outside ? {
            price_needs_5y_growth_pct: r2(a.outside.need5), price_needs_first_year_pct: r2(a.outside.need1), past_dial_top: !!a.outside.beyond,
            history_share_that_did_it_pct: r2(a.outside.shareNeed), rarity: a.outside.level, your_inputs_5y_growth_pct: r2(a.outside.mine5), history_share_at_your_inputs_pct: r2(a.outside.shareMine),
            history_middle_5y_pct: r2(a.outside.median5), started_growing_pct: r2(a.outside.start), compared_with: `S&P 500 companies that ${row.outside?.who || a.outside.label}`, past_cases: a.outside.n, scenario: "outside",
            read: a.outside.lines, caveat: row.outside?.caveat || null,
          } : null,
          filing_flags: row.filings || null,
          largest_customers: row.concentration || null,
          // Big news since the last report (labeling audit, 2026-11-29): each
          // high-impact event with its impact, needs-review flag, priced-in
          // check and, when the read stated a dollar size, the scenario id
          // (pass it as `scenario`) and the model's move with it.
          big_news: Array.isArray(row.news) ? row.news.map((n) => ({
            label: n.label, type: n.type, surprise: n.surprise, impact: n.impact, needs_review: !!n.review, why: n.why || [],
            title: n.title, detail: n.detail || null, at: n.at, horizon: n.horizon, amount_usd_m: n.amountUsdM ?? null, hits: n.hits || [],
            priced_in: n.priced || null, leadership_check: n.conflict || null, source: n.link || null,
            scenario: n.preset ? n.id : null, value_with_news: r2(n.valueWith), model_move_pct: r2(n.modelMovePct),
          })) : [],
          umbrella,
          // Trends (2026-12-01, lib/valuation-trends.mjs): the market's rate,
          // spread, bond-sale, capex and sector-flow trends, and this stock's
          // trends with the input moves of another year of each.
          trends: row.trends || payload?.trends ? {
            market: payload?.trends ? Object.fromEntries(["rates", "spreads", "issuance", "raising", "capex", "flows"].map((k) => [k, payload.trends[k] || null])) : null,
            stock: row.trends ? {
              priced: !!row.trends.applies, effect_if_they_keep_going_pct: row.trends.effectPct ?? null, helps: row.trends.applies ? row.trends.orient > 0 : null, keeps_going_pct: row.trends.keepGoingPct ?? null, turns_back_pct: row.trends.turnBackPct ?? null, odds_pct: row.trends.odds || null, note: row.trends.note || null,
              items: (row.trends.items || []).map((it) => ({ key: it.key, label: it.label, direction: it.dir, early: !!it.early, keeps_going_pct: it.persistence || null, never_reversed: !!it.noReverse, effect_pct: it.effectPct ?? null, inputs_a_year_more: it.moves && Object.keys(it.moves).length ? umb.describe({ add: it.moves, cash: 0 }, row) : null, reading: it.read, source: it.source })),
            } : null,
          } : null,
          // Why it trades here (2026-12-01): the build's breakdown at the
          // default inputs (not re-run with your overrides). The move split
          // into market / peer group / own, and four lenses of factors, each
          // with whether it holds the price up or down, the numbers behind it
          // and its source, plus what we could not see for this stock.
          why_priced_here: row.explain ? {
            summary: row.explain.summary,
            attribution: row.explain.attribution,
            lenses: Object.fromEntries(Object.entries(row.explain.lenses || {}).map(([k, L]) => [k, {
              label: L.label, stance: L.stance, coverage: L.coverage,
              factors: L.factors.map((x) => ({ label: x.label, pull: x.pull, reading: x.text, evidence: x.evidence, source: x.source })),
              blind_spots: L.blind,
            }])),
          } : null,
          data_holes: payload?.explainHoles ? { names: payload.explainHoles.names, missing_by_lens: payload.explainHoles.missing, not_collected: payload.explainHoles.notCollected } : null,
        },
      });
      // Room for the envelope around the results (about 2 KB).
      const fit = fitResults(full.results, { maxBytes: maxBytes ? maxBytes - 3_000 : null, keep: Array.isArray(args.sections) ? args.sections : [] });
      if (fit.cut.length) full.warnings.push(`TRIMMED: these long parts are shortened so the answer fits one read: ${fit.cut.join(", ")}. Every modeled value, input and range is complete. For a part in full, ask again with sections: ["${fit.cut.find((k) => k === "umbrella" || k === "why_priced_here") || fit.cut[0]}"].`);
      return { ...full, results: fit.results };
    },
  }];
}
