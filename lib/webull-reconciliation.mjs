// Broker snapshots are parsed at the boundary; unknown shapes never mean flat.
import { resolveGroupLegs } from "./webull-position-groups.mjs";
export const contractKey = (symbol, leg) => `${symbol}|${leg.expiry}|${leg.type}|${Number(leg.strike)}`;
const number = (v) => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
function occ(symbol) {
  const m = String(symbol || "").replace(/\s/g, "").match(/^([A-Z.]+)(\d{6})([CP])(\d{8})$/);
  return m && { symbol: m[1], expiry: `20${m[2].slice(0, 2)}-${m[2].slice(2, 4)}-${m[2].slice(4)}`, type: m[3] === "C" ? "CALL" : "PUT", strike: Number(m[4]) / 1000 };
}
// Contract keys of a grouped row, or null when any leg is incompletely described.
function groupKeys(row) {
  const keys = row.legs.map(leg => {
    const parsed = occ(leg.symbol) || occ(row.symbol);
    const symbol = parsed?.symbol || leg.underlying_symbol || row.underlying_symbol || row.symbol;
    const d = { expiry: leg.option_expire_date || parsed?.expiry, type: leg.option_type || parsed?.type,
      strike: number(leg.option_exercise_price ?? leg.strike_price ?? parsed?.strike) };
    return symbol && /^\d{4}-\d{2}-\d{2}$/.test(d.expiry || "") && ["CALL", "PUT"].includes(d.type) && d.strike > 0 ? contractKey(symbol, d) : null;
  });
  return keys.every(Boolean) ? keys : null;
}

// Contract keys of every unbound broker group whose leg directions are not
// given (Webull's v3 groups): the mirror binds such a group only from its own
// order's read. "*" when a group's legs cannot be named.
export function unboundGroupKeys(response, bindings = []) {
  const body = response?.data ?? response;
  const rows = Array.isArray(body) ? body : body?.positions;
  const out = new Set();
  if (!Array.isArray(rows)) return out;
  const bound = new Set(bindings.map(b => b.positionId));
  for (const row of rows) {
    if (String(row?.instrument_type || "").toUpperCase() !== "OPTION" || !row.position_id || !row.legs?.length || bound.has(row.position_id)) continue;
    if (!row.legs.some(l => l.quantity == null || !l.side && !l.position_side)) continue;
    const keys = groupKeys(row);
    if (!keys) { out.add("*"); continue; }
    for (const k of keys) out.add(k);
  }
  return out;
}

// ownedKeys (optional): contracts the mirror holds or has orders for. An
// unbound group with unknown leg directions that touches none of them is held
// outside the mirror; its direction cannot change the mirror's own contracts,
// so it is listed in `external` instead of pausing the account. Any overlap,
// or an incompletely described leg, still fails closed.
// Webull's last price for every contract and stock in a positions reply
// (2026-12-07, the Owner's P/L kept out of the engines' account value,
// lib/owner-trades.mjs ownerPnlAtMarks): { options: { contractKey: price },
// equities: { symbol: price } }. Read only; it never throws, and a row it
// can't describe is skipped. Null when the reply has no positions list.
export function positionMarks(response) {
  try {
    const body = response?.data ?? response;
    const rows = Array.isArray(body) ? body : body?.positions;
    if (!Array.isArray(rows)) return null;
    const options = {}, equities = {};
    for (const row of rows) {
      const instrument = String(row?.instrument_type || "").toUpperCase();
      if (instrument === "EQUITY" || instrument === "STOCK") {
        const p = number(row.last_price);
        if (row.symbol && p != null && p > 0) equities[row.symbol] = p;
        continue;
      }
      if (instrument !== "OPTION") continue;
      const legs = Array.isArray(row.legs) && row.legs.length ? row.legs : [row];
      for (const leg of legs) {
        const parsed = occ(leg?.symbol) || (legs.length === 1 ? occ(row.symbol) : null);
        const symbol = parsed?.symbol || leg?.underlying_symbol || row.underlying_symbol || row.symbol;
        const d = { expiry: leg?.option_expire_date || parsed?.expiry, type: String(leg?.option_type || parsed?.type || "").toUpperCase(),
          strike: number(leg?.option_exercise_price ?? leg?.strike_price ?? parsed?.strike) };
        const p = number(leg?.last_price ?? (legs.length === 1 ? row.last_price : null));
        if (!symbol || !d.expiry || !["CALL", "PUT"].includes(d.type) || d.strike == null || p == null || p < 0) continue;
        options[contractKey(symbol, d)] = p;
      }
    }
    return { options, equities };
  } catch { return null; }
}

export function parsePositions(response, bindings = [], { ownedKeys = null } = {}) {
  const body = response?.data ?? response;
  const rows = Array.isArray(body) ? body : body?.positions;
  if (!Array.isArray(rows) || response?.pagination_key || body?.pagination_key) throw new Error("incomplete broker positions snapshot");
  const options = {}, equities = {}, unsigned = {}, groups = {}, external = [];
  for (const row of rows) {
    const instrument = String(row.instrument_type || "").toUpperCase();
    if (instrument === "EQUITY" || instrument === "STOCK") {
      let qty = number(row.quantity);
      if (qty == null || !row.symbol) throw new Error("invalid equity position");
      if (["SHORT", "SELL"].includes(String(row.position_side || row.side || "").toUpperCase())) qty = -Math.abs(qty);
      equities[row.symbol] = (equities[row.symbol] || 0) + qty;
      continue;
    }
    if (instrument !== "OPTION") throw new Error("unsupported broker position type");
    const matchingBindings = bindings.filter(b => b.positionId === row.position_id);
    if (matchingBindings.length > 1) throw new Error("ambiguous broker group ownership");
    const binding = matchingBindings[0];
    const grouped = row.position_id && row.legs?.length;
    const needsProof = grouped && (binding || row.legs.some(l => l.quantity == null || !l.side && !l.position_side));
    if (needsProof && !binding && ownedKeys) {
      const keys = groupKeys(row);
      if (keys && !keys.some(k => ownedKeys.has(k))) { external.push({ positionId: row.position_id, keys }); continue; }
    }
    const legs = needsProof ? resolveGroupLegs(row, binding) : row.legs?.length ? row.legs : [row];
    const group = {};
    for (const leg of legs) {
      const parsed = occ(leg.symbol) || occ(row.symbol);
      const symbol = parsed?.symbol || leg.underlying_symbol || row.underlying_symbol || row.symbol;
      const descriptor = { expiry: leg.option_expire_date || parsed?.expiry, type: leg.option_type || parsed?.type,
        strike: number(leg.option_exercise_price ?? leg.strike_price ?? parsed?.strike) };
      let qty = number(leg.quantity ?? (legs.length === 1 ? row.quantity : null));
      if (qty == null || !Number.isInteger(qty) || !symbol || !descriptor.expiry || !["CALL", "PUT"].includes(descriptor.type) || descriptor.strike == null) throw new Error("invalid option position");
      if (number(leg.option_contract_multiplier ?? 100) !== 100 || number(leg.option_contract_deliverable ?? 100) !== 100) throw new Error("adjusted option needs manual review");
      const side = String(leg.side || leg.position_side || row.position_side || "").toUpperCase();
      if (["SHORT", "SELL"].includes(side)) qty = -Math.abs(qty);
      if (["LONG", "BUY"].includes(side)) qty = Math.abs(qty);
      const key = contractKey(symbol, descriptor);
      options[key] = (options[key] || 0) + qty;
      group[key] = (group[key] || 0) + qty;
      // Positive unsigned quantities cannot prove a short wing's direction.
      if (qty > 0 && !side) unsigned[key] = true;
    }
    if (grouped) {
      if (groups[row.position_id]) throw new Error("duplicate broker position group");
      groups[row.position_id] = { options: group, binding: binding || null };
    }
  }
  return { options, equities, unsigned, ...(Object.keys(groups).length ? { groups } : {}), ...(external.length ? { external } : {}) };
}

// Shares the mirror holds per symbol (engine share trades, 2026-11-19): the
// confirmed open quantity of every share trade that is not skipped or missed.
export function expectedEquities(ledger) {
  const out = {};
  for (const t of Object.values(ledger?.trades || {})) {
    if (t?.structure !== "shares" || t.state === "skipped" || t.state === "missed") continue;
    out[t.symbol] = (out[t.symbol] || 0) + (Number(t.openQty) || 0);
  }
  return out;
}

// workingShares (optional, from the mirror): per symbol, the shares its
// still-working stock orders could fill before the positions read
// ({ up: entry shares left, down: exit shares left }). A stock difference
// inside that range is an order filling mid-run, not an outside change: only
// that symbol's share trades wait (the mirror refreshes them), and nothing
// else pauses. Anything outside the range stays an account-wide alert.
//
// workingOptions (optional, 2026-11-23): the same for option contracts, per
// contract key ({ up, down } contracts the mirror's still-working option
// orders could add or remove). When Webull's call limit leaves an order
// unread for a run, a fill it made shows up here first; inside that range it
// is an order filling, not a missing leg: no alert and nothing waits (every
// order is re-read before a new one replaces it), and the next run's read
// books the fill.
//
// owner (optional, 2026-11-29, lib/owner-trades.mjs ownerSleeve): what the
// Owner holds from their own hand-placed orders since the baseline, and what
// their still-working orders could add or remove. Those holdings are the
// Owner's, not an unexplained change: they are added to what each mirrored
// symbol and contract should hold, so an Owner trade never pauses the
// mirror. Only an Owner order that sold into the mirror's own shares (or
// traded against the mirror's side of a contract) holds the mirror trades
// on that one symbol or contract for review. Without `owner` nothing
// changes.
export function reconcilePositions(ledger, snapshot, nowIso, { workingShares = null, workingOptions = null, owner = null } = {}) {
  const expected = {}, symbols = new Set(), keys = new Set(), alerts = [], blocked = new Set();
  let inFlight = 0, optionsInFlight = 0, ownerHeld = 0;
  // Owner alerts hold only the trades they name; they never set the
  // account-wide "attention" status that holds every new entry.
  const ownerAlerts = [];
  const ownEq = (s) => Number(owner?.equities?.[s]) || 0, ownOpt = (k) => Number(owner?.options?.[k]) || 0;
  const within = (w, diff) => !!w && Number.isInteger(diff) && diff <= (Number(w.up) || 0) && diff >= -(Number(w.down) || 0);
  const filling = (key, diff) => {
    const w = workingOptions?.[key], o = owner?.working?.options?.[key];
    return within(w || o ? { up: (Number(w?.up) || 0) + (Number(o?.up) || 0), down: (Number(w?.down) || 0) + (Number(o?.down) || 0) } : null, diff);
  };
  const active = Object.values(ledger.trades || {}).filter((t) => t.legs?.length && t.state !== "skipped" && t.state !== "missed");
  // Share trades: their symbols are checked against baseline + held shares.
  const stockTrades = Object.values(ledger.trades || {}).filter((t) => t?.structure === "shares" && t.state !== "skipped" && t.state !== "missed");
  const expectedEq = expectedEquities(ledger);
  for (const t of stockTrades) symbols.add(t.symbol);
  for (const t of active) {
    symbols.add(t.symbol);
    for (const leg of t.legs) {
      const key = contractKey(t.symbol, leg); keys.add(key);
      expected[key] = (expected[key] || 0) + (leg.side === "BUY" ? 1 : -1) * (t.openQty || 0);
    }
  }
  const baseline = ledger.positionBaseline;
  // Existing ledgers can only be adopted when every owned contract agrees.
  // Preserve unrelated holdings; never classify those as ours to liquidate.
  if (!baseline) {
    for (const key of keys) if ((snapshot.options[key] || 0) !== (expected[key] || 0)) alerts.push("Initial broker holdings differ from the mirror; review before enabling entries.");
    // The baseline keeps only stock the mirror does not hold itself.
    if (!alerts.length) ledger.positionBaseline = { capturedAtIso: nowIso, options: Object.fromEntries(Object.entries(snapshot.options).map(([k, v]) => [k, v - (expected[k] || 0)])),
      equities: Object.fromEntries(Object.entries(snapshot.equities).map(([k, v]) => [k, v - (expectedEq[k] || 0)])) };
  }
  const base = ledger.positionBaseline;
  if (base) {
    // Approved external groups remain independent even when they share a
    // strike with an owned spread. Group identity and every leg still have
    // to match; an aggregate net quantity alone cannot prove ownership.
    for (const [id, external] of Object.entries(base.groups || {})) {
      const current = snapshot.groups?.[id]?.options || {};
      // A group held before the baseline that the Owner closed or resized by
      // hand: the change matches the Owner's own fills on every leg exactly.
      const ownerMoved = !!owner && Object.keys({ ...current, ...external.options }).every((k) => (current[k] || 0) - (external.options[k] || 0) === ownOpt(k));
      if (JSON.stringify(Object.entries(current).sort()) !== JSON.stringify(Object.entries(external.options).sort()) && !ownerMoved) alerts.push("An external broker position group changed; review before further orders.");
    }
    // Stock on a mirrored symbol must equal the baseline plus the shares the
    // mirror's own confirmed fills hold. Anything else (exercise, assignment,
    // a manual trade, an unrecorded fill) pauses the account for review.
    for (const symbol of symbols) {
      // An Owner sell larger than the Owner's own shares took shares the
      // mirror holds: only that symbol's share trades wait.
      // (Shares held before the baseline may be the Owner's to sell.)
      if (ownEq(symbol) + Math.max(0, base.equities[symbol] || 0) < 0 && (expectedEq[symbol] || 0) > 0) {
        ownerAlerts.push(`${symbol}: an Owner order sold shares the mirror holds; that symbol's share trades wait for review.`);
        for (const t of stockTrades) if (t.symbol === symbol) blocked.add(t.tradeId);
      }
      if (ownEq(symbol)) ownerHeld++;
      const diff = (snapshot.equities[symbol] || 0) - (base.equities[symbol] || 0) - (expectedEq[symbol] || 0) - ownEq(symbol);
      if (!diff) continue;
      const w = workingShares?.[symbol], ow = owner?.working?.shares?.[symbol];
      if (within(w || ow ? { up: (Number(w?.up) || 0) + (Number(ow?.up) || 0), down: (Number(w?.down) || 0) + (Number(ow?.down) || 0) } : null, diff)) {
        inFlight++;
        for (const t of stockTrades) if (t.symbol === symbol) blocked.add(t.tradeId);
        continue;
      }
      alerts.push(`${symbol}: stock holdings changed; possible exercise, assignment, or manual trade. Review in Webull.`);
    }
    // A contract the mirror has never ordered can sit in a group held outside
    // it (parsePositions `external`): the mirror holds none of it, so there is
    // nothing to compare, and place() skips a buy into it (2026-12-29: an
    // engine picking a contract held by hand paused every buy that day).
    const outside = new Set((snapshot.external || []).flatMap((g) => g.keys));
    for (const key of keys) {
      if (outside.has(key) && !expected[key]) continue;
      // An Owner order on the other side of a contract the mirror holds
      // (selling the mirror's long, buying back its short) waits for review.
      const ownNet = ownOpt(key) + (base.options[key] || 0);
      if (ownOpt(key) && ownNet && (expected[key] || 0) && Math.sign(ownNet) !== Math.sign(expected[key])) {
        ownerAlerts.push(`${key.split("|")[0]}: an Owner order traded against a contract the mirror holds; that trade waits for review.`);
        for (const t of active) if (t.legs.some((l) => contractKey(t.symbol, l) === key)) blocked.add(t.tradeId);
      }
      if (ownOpt(key)) ownerHeld++;
      const optDiff = (snapshot.options[key] || 0) - (base.options[key] || 0) - (expected[key] || 0) - ownOpt(key);
      if (optDiff && filling(key, optDiff)) optionsInFlight++;
      else if (optDiff) {
        alerts.push(`${key.split("|")[0]}: broker option holdings differ from confirmed fills; review missing or unbalanced legs.`);
        for (const t of active) if (t.legs.some((l) => contractKey(t.symbol, l) === key)) blocked.add(t.tradeId);
      }
      // Mixing unrelated positions in the same contract makes ownership ambiguous.
      const owners = active.filter(t => t.legs.some(l => contractKey(t.symbol, l) === key));
      const groupOwned = owners.length && owners.every(t => t.brokerPosition && (t.openQty === 0 || snapshot.groups?.[t.brokerPosition.positionId]));
      const groupedBaseline = Object.values(base.groups || {}).reduce((sum, g) => sum + (g.options[key] || 0), 0);
      if (base.options[key] && !(base.groups && groupOwned && groupedBaseline === base.options[key])) {
        alerts.push(`${key.split("|")[0]}: this contract overlaps a pre-existing holding; entries paused.`);
        for (const t of active) if (t.legs.some((l) => contractKey(t.symbol, l) === key)) blocked.add(t.tradeId);
      }
      if ((expected[key] || 0) < 0 && snapshot.unsigned[key]) alerts.push(`${key.split("|")[0]}: broker has not identified the short leg's direction; review required.`);
    }
    for (const t of active.filter(t => t.brokerPosition)) {
      const actual = snapshot.groups?.[t.brokerPosition.positionId]?.options || {};
      // The Owner's own contracts may sit in this group too (Webull can merge
      // one contract's positions), or in a group of their own: either reads
      // as matched.
      if (t.legs.some(l => { const k = contractKey(t.symbol, l), d = (actual[k] || 0) - (l.side === "BUY" ? 1 : -1) * (t.openQty || 0); return d && !filling(k, d) && !(ownOpt(k) && (d === ownOpt(k) || filling(k, d - ownOpt(k)))); })) {
        alerts.push(`${t.symbol}: owned broker position group differs from confirmed fills.`); blocked.add(t.tradeId);
      }
    }
  }
  if (!base) for (const t of [...active, ...stockTrades]) blocked.add(t.tradeId);
  if (alerts.some((s) => /stock holdings|short leg|external broker position/.test(s))) for (const t of [...active, ...stockTrades]) blocked.add(t.tradeId);
  return { checkedAtIso: nowIso, status: alerts.length ? "attention" : "matched", alerts: [...new Set(alerts)], blockedTradeIds: [...blocked],
    ...(snapshot.external?.length ? { externalGroups: snapshot.external.length } : {}), ...(ownerHeld ? { ownerHeld } : {}), ...(ownerAlerts.length ? { ownerAlerts: [...new Set(ownerAlerts)] } : {}), ...(inFlight ? { sharesFilling: inFlight } : {}), ...(optionsInFlight ? { optionsFilling: optionsInFlight } : {}) };
}
