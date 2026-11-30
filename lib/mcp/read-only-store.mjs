// lib/mcp/read-only-store.mjs — the only store handles the MCP ever holds.
//
// The MCP is read-only by construction, not by convention: every tool gets a
// store that exposes `get` and nothing else. Any attempt to write, delete,
// list, publish or take a lease throws READ_ONLY before it reaches R2.
//
// `dryRunStore` exists for shared site code that computes a view and also
// records request-time state (approvedTopPicks saves its market holds in
// top-picks-approval.json, which the Webull mirror reads). It lets that code
// run unchanged against an in-memory overlay: reads see its own pending
// writes, the overlay is thrown away when the call ends, and nothing reaches
// the real store.

const WRITE_METHODS = ["put", "del", "list", "withLease", "publishGeneration", "gcGenerations", "rawPut", "rawDel", "rawList"];

export class ReadOnlyStoreError extends Error {
  constructor(method) {
    super(`The MCP store is read-only (blocked ${method})`);
    this.code = "READ_ONLY";
  }
}

export function readOnlyStore(store) {
  if (!store || typeof store.get !== "function") throw new TypeError("readOnlyStore needs a store with get()");
  if (store.__mcpReadOnly) return store;
  const ro = { backend: store.backend || "unknown", __mcpReadOnly: true, get: (key) => store.get(key) };
  for (const m of WRITE_METHODS) ro[m] = async () => { throw new ReadOnlyStoreError(m); };
  return Object.freeze(ro);
}

export function dryRunStore(store) {
  const base = readOnlyStore(store);
  const overlay = new Map();
  const dry = {
    backend: base.backend,
    __mcpReadOnly: true,
    async get(key) {
      if (overlay.has(key)) return overlay.get(key);
      return base.get(key);
    },
    async put(key, body) {
      overlay.set(key, Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
    },
    // A process-local "lease": the callback runs once with a no-op guard. No
    // lock object is written, so a real site request is never blocked by it.
    async withLease(_name, fn) {
      return { busy: false, result: await fn(() => {}) };
    },
  };
  for (const m of WRITE_METHODS) if (!(m in dry)) dry[m] = async () => { throw new ReadOnlyStoreError(m); };
  return Object.freeze(dry);
}

// The Owner Sports tools read raw records under the Sports prefix (games,
// players, player games, the model, league status, the issued-props record
// and the paper journal) and nothing else: not the captured-line records, not
// any other raw key, not the published data. No write of any kind.
// The issued-props record (frozen first picks with their lines) is readable;
// the Pick Builder's captured-line log (markets/observations.json) is not.
// lines/<date>.json: the props scan's archive (game spreads and totals for
// NBA forecasts); injuries.json: the official NFL injury report (2026-11-11);
// team-model.json: the team game model (sports_team_odds, 2026-11-12).
// kalshi-games.json and win-by-record/<season>.json: Kalshi's game prices and
// the live win-by record (sports_team_odds, 2026-11-15).
// nba/research/<season>/index.json: the NBA books'-chance research index
// (sports_get_prop_record's nba_research, 2026-11-28); the per-game research
// snapshots and their inputs stay unreadable.
const SPORTS_READABLE = /^_stonks\/sports\/v1\/(status\/(nba|nfl)\.json|(nba|nfl)\/(players|model|team-model|injuries|kalshi-games)\.json|(nba|nfl)\/(games|player-games|prop-record|win-by-record)\/\d{4}\.json|(nba|nfl)\/lines\/\d{4}-\d{2}-\d{2}\.json|nba\/research\/\d{4}\/index\.json|journal\/entries\.json)$/;
export function sportsReadOnlyStore(store) {
  if (!store || typeof store.rawGet !== "function") return null;
  const ro = {
    backend: store.backend || "unknown",
    __mcpReadOnly: true,
    async rawGet(key) {
      if (typeof key !== "string" || !SPORTS_READABLE.test(key)) throw new ReadOnlyStoreError("rawGet outside the Sports records");
      return store.rawGet(key);
    },
    get: async () => { throw new ReadOnlyStoreError("get"); },
  };
  for (const m of WRITE_METHODS) ro[m] = async () => { throw new ReadOnlyStoreError(m); };
  return Object.freeze(ro);
}

// The Owner journal tool (lib/mcp/journal-tools.mjs) reads the one journal
// record and nothing else: not the pictures, not any other raw key, not the
// published data. No write of any kind.
const JOURNAL_READABLE = "_stonks/journal/v1/entries.json";
export function journalReadOnlyStore(store) {
  if (!store || typeof store.rawGet !== "function") return null;
  const ro = {
    backend: store.backend || "unknown",
    __mcpReadOnly: true,
    async rawGet(key) {
      if (key !== JOURNAL_READABLE) throw new ReadOnlyStoreError("rawGet outside the journal record");
      return store.rawGet(key);
    },
    get: async () => { throw new ReadOnlyStoreError("get"); },
  };
  for (const m of WRITE_METHODS) ro[m] = async () => { throw new ReadOnlyStoreError(m); };
  return Object.freeze(ro);
}

// The Owner book-exposure tool (lib/mcp/book-tools.mjs, 2026-11-25) needs what
// the Webull paper account holds of each open trade. The ledger itself stays
// unreachable (DENIED_KEYS): this reader opens it on the server and hands the
// tool only the size fields of each trade, keyed by the record trade ID. No
// order ID, price, fee, fill time, decision, note or account field leaves
// here. Owner-approved narrow exception, 2026-11-25; Owner Settings switch
// MCP_BOOK_EXPOSURE turns the tool off.
export const BOOK_SIZE_FIELDS = Object.freeze(["state", "fillOutcome", "openQty", "filledQty", "closedQty", "requestedQty"]);
export function bookSizesReader(store) {
  if (!store || typeof store.get !== "function") return null;
  return Object.freeze({
    async heldSizes() {
      const mirror = await import("../webull-mirror.mjs");
      const { projectWebullLedger, parseReset, RESET_KEYS } = await import("../track-record-reset.mjs");
      const buf = await store.get(mirror.LEDGER_KEY);
      if (buf == null) return null;
      if (buf.length > 16 * 1024 * 1024) throw new Error("ledger too large to read");
      const raw = JSON.parse(buf.toString("utf8"));
      const ledger = mirror.scopeLedger(projectWebullLedger(raw, parseReset(await store.get(RESET_KEYS.webull))), "all");
      const out = {};
      for (const t of mirror.ledgerToTestTrades(ledger)) {
        if (!t || !t.tradeId) continue;
        const row = {};
        for (const k of BOOK_SIZE_FIELDS) row[k] = t[k] ?? null;
        out[t.tradeId] = row;
      }
      return out;
    },
    // The Owner's own open hand trades (lib/owner-trades.mjs, 2026-11-30),
    // for the separate `owner` block of get_book_exposure. Never mixed into
    // the engine book. Off with Owner Settings OWNER_TRADES. Only what the
    // block measures leaves here: no order ID, price, cash or fee.
    async ownerOpen() {
      if (["0", "off", "false", "no"].includes(String(process.env.OWNER_TRADES ?? "").trim().toLowerCase())) return null;
      const ot = await import("../owner-trades.mjs");
      const buf = typeof store.rawGet === "function" ? await store.rawGet(ot.OWNER_TRADES_KEY) : null;
      if (buf == null) return null;
      const open = ot.ownerPositions(ot.readOwnerRecord(buf)).open;
      return open.length ? open.map((r) => ({ id: r.id, symbol: r.symbol, instrument: r.instrument, what: r.what, units: r.units, label: r.label,
        legs: (r.legs || []).map((l) => ({ type: l.type, strike: l.strike, expiry: l.expiry, side: l.side })) })) : null;
    },
  });
}
