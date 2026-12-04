// Job: Webull daily closes log (R3 learned data checks, 2026-12-04). After
// the close: Webull's stock snapshot for every covered name, 100 symbols a
// call (GET /market-data/stocks/snapshots/list, category US_STOCK, funds
// US_ETF; a name missing from one category is asked once more in the
// other). Each name's regular close and previous close are upserted by date
// into the Owner key webull-closes.json, which the bake's price checks read
// to cross-check Yahoo's daily bars. About two calls a day. Switch
// WEBULL_CLOSES_LOG.
import { STOCK_SNAPSHOT_PATH, STOCK_BATCH, chunk, rowsOf } from "../options.mjs";
import { CLOSES_KEY, closeRow, mergeCloses, emptyClosesFile } from "../closes.mjs";
import { isRefusal, refusalReason, readKey, writeKey, planOnce, count } from "./w3-shared.mjs";
import { etClock } from "../../us-equity-calendar.mjs";

export default {
  id: "webull-closes",
  switchKey: "WEBULL_CLOSES_LOG",
  group: "stock-snapshot",
  plan(state, ctx) {
    // Only a same-day read after the close (the runner's "close" phase for a
    // session it reads on its own date): a next-morning read of the prior
    // session is skipped, see lib/webull-data/closes.mjs.
    if (!ctx?.date || etClock(ctx.nowMs || Date.now()).date !== ctx.date) return [];
    if (!planOnce(state, ctx)) return [];
    const tickers = (Array.isArray(ctx?.tickers) ? ctx.tickers : []).map((s) => String(s).toUpperCase());
    const funds = new Set(Array.isArray(ctx?.funds) ? ctx.funds : []);
    return [
      ...chunk(tickers.filter((s) => !funds.has(s)), STOCK_BATCH).map((symbols) => ({ category: "US_STOCK", symbols })),
      ...chunk(tickers.filter((s) => funds.has(s)), STOCK_BATCH).map((symbols) => ({ category: "US_ETF", symbols })),
    ];
  },
  async run(item, client, ctx) {
    try {
      const rows = rowsOf(await client.get(STOCK_SNAPSHOT_PATH, { category: item.category, symbols: item.symbols.join(",") }));
      const got = new Set(rows.map((r) => String(r?.symbol || "").toUpperCase()));
      const missing = item.symbols.filter((s) => !got.has(s));
      const more = !item.retry && missing.length
        ? [{ ...item, symbols: missing, category: item.category === "US_STOCK" ? "US_ETF" : "US_STOCK", retry: true, attempts: 0 }] : [];
      return { records: [{ kind: "rows", date: ctx?.date, rows, missing: item.retry ? missing.length : 0 }], more };
    } catch (err) {
      if (isRefusal(err)) return [{ kind: "miss", reason: refusalReason(err), n: item.symbols.length }];
      throw err;
    }
  },
  async save(records, store, ctx) {
    if (!records?.length) return;
    const nowIso = new Date(ctx?.nowMs || Date.now()).toISOString();
    const add = {};
    let skipped = 0, misses = 0;
    for (const r of records) {
      if (r?.kind === "miss") { misses += r.n || 1; continue; }
      if (r?.kind !== "rows") continue;
      misses += r.missing || 0;
      for (const x of r.rows || []) {
        const sym = String(x?.symbol || "").toUpperCase();
        const row = sym ? closeRow(x, r.date) : null;
        if (row) add[sym] = row; else skipped += 1;
      }
    }
    if (!Object.keys(add).length) { if (skipped) count(ctx, "closes-skipped", skipped); if (misses) count(ctx, "closes-misses", misses); return; }
    const file = await readKey(store, CLOSES_KEY, emptyClosesFile);
    mergeCloses(file, add, { nowIso });
    await writeKey(store, CLOSES_KEY, file);
    count(ctx, "closes-names", Object.keys(add).length);
    if (skipped) count(ctx, "closes-skipped", skipped);
    if (misses) count(ctx, "closes-misses", misses);
  },
};
