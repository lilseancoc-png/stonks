// What an exchange price really costs, and which books a US bettor can use
// (2026-12-31). One table for every page that names a price.
//
// Novig and ProphetX reach us through PropLine without their trading fee. Both
// publish it as a share of price x (1 - price) a contract:
// - Novig: 0.03 since Dec 1, 2026 (novig.com, "Fee schedule").
// - ProphetX: 0.025, its Dec 9, 2026 schedule.
// So an even-money price (+100) is really about -103. The fee goes on the
// PRICE, never on a no-vig chance: on both sides it would pull every chance
// toward 50%. A new fee goes here only: All picks, Best bets, the outlier-book
// list and the payout comparison all read this table.
//
// Polymarket US is not in the table: its player prices get the fee from
// `afterFeeAmerican` (book-grid.mjs) and its stored game prices already carry
// it (prop-sources.mjs), so callers say which kind of row they hold.
import { afterFeeAmerican, impliedOf } from './book-grid.mjs';

export const EXCHANGE_FEES = Object.freeze({ novig: Object.freeze({ contract: 0.03 }), prophetx: Object.freeze({ contract: 0.025 }) });

// Books that take no bets in the US (read Jan 1, 2027: Unibet closed its US
// sportsbook, Pinnacle has none). Their prices still count in everyone's
// chance; neither is ever named as the place to bet.
export const NOT_IN_US = new Set(['pinnacle', 'unibet']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// What $1 returns at a book's shown price once its fee is paid (not rounded).
export function decimalAfterFee(book, american) {
  const fee = EXCHANGE_FEES[book]?.contract, p = impliedOf(american);
  if (!(p > 0 && p < 1)) return null;
  if (fee) { const cost = p + fee * p * (1 - p); return cost < 1 ? 1 / cost : null; }
  const q = impliedOf(afterFeeAmerican(book, american));
  return q > 0 && q < 1 ? 1 / q : null;
}

// The American price after the book's fee: { price, fee_added, shown }, with
// `shown` the price the app displays. `row` is 'player' (raw prices) or
// 'game' (Polymarket US already after its fee). A missing price stays null.
export function priceAfterFee(book, american, row = 'player') {
  const fee = EXCHANGE_FEES[book]?.contract, p = impliedOf(american);
  if (p == null) return { price: isNum(american) ? american : null, fee_added: false };
  let price = american;
  if (fee) {
    const cost = p + fee * p * (1 - p);
    price = cost > 0 && cost < 1 ? Math.round(cost >= 0.5 ? -100 * cost / (1 - cost) : 100 * (1 - cost) / cost) : null;
  } else if (row === 'player') price = afterFeeAmerican(book, american);
  return price === american ? { price, fee_added: false } : { price, fee_added: true, shown: american };
}

// The words for a price that carries a fee: ", after the fee; the app shows +100".
export const feeWords = (o) => (!o?.fee_added ? '' : `, after the fee${isNum(o.shown_price) ? `; the app shows ${o.shown_price > 0 ? '+' : ''}${o.shown_price}` : ''}`);
