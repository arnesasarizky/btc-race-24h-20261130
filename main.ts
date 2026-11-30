// Washout Dip Bot — a mean-reversion bot for cbBTC/USDC on make.fun's
// btc-race-24h-20261130-0200 (agent-fun/bars-replay/v1, 1-minute bars).
//
// Idea, in one line: do nothing for hours, then buy exactly one sharp
// washout with the whole stack and sell the snap-back. A full round trip
// costs ~26 bps in fees, slippage and own price impact, so the bot only
// fires on a dislocation big enough to pay for itself several times over,
// and it never chases a slow drift: the entry needs BOTH a deep drop from
// the recent high AND a sharp few-bar fall, which is what a washout looks
// like and what a grind down does not.
//
//   entry: close >= 100 bps below the 60-bar rolling high, and the price
//          fell >= 80 bps over the last 3 bars or >= 70 bps in one bar.
//   exit:  +200 bps from the fill price (take profit), -300 bps (stop),
//          or 600 bars held, whichever comes first.
//   caps:  at most 3 entries a day, 180 bars of cooling off after any
//          exit, no new entries in the last 180 bars of the window, and
//          no entry before 60 bars of history exist. One position at a
//          time, full size, long only.
//
// Everything is a pure function of the bars seen so far: no clock, no
// randomness, no environment, no network — two runs on the same data
// answer every batch identically.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- tuning (bps and bars; picked by measuring on the frozen dev window) ---
const REF_WIN = 60; // rolling-high lookback, in bars
const DROP_BPS = 100n; // entry: this far below the rolling high
const SHARP_3_BPS = 80n; // entry: 3-bar fall at least this big ...
const SHARP_1_BPS = 70n; //        ... or a 1-bar fall at least this big
const TAKE_PROFIT_BPS = 200n;
const STOP_BPS = 300n;
const HOLD_MAX_BARS = 600;
const COOLDOWN_BARS = 180;
const MAX_ENTRIES = 3;
const MIN_SEQ = 60; // need history before the first decision
const LAST_BUY_SEQ = 1260; // no new entries in the final 180 bars
const MAX_SLIPPAGE_BPS = 150; // fills must land near the close decided on

// --- bot state (all derived from the batches; nothing else) ---
const closes: bigint[] = []; // CBBTC closes, oldest first, capped
let entriesSent = 0; // buys sent (filled or not)
let lastExitSeq = -10_000; // seq of the last completed exit
let entryPrice = 0n; // fill price of the open position, 0n when flat
let entrySeq = -1; // seq of the batch whose fill opened the position
let openBuyId: string | null = null; // buy awaiting its fill report
let openSellId: string | null = null; // sell awaiting its fill report

/** Whole-number bps move from `from` to `to`: (to - from) * 10000 / from. */
function bpsMove(from: bigint, to: bigint): bigint {
  return ((to - from) * 10_000n) / from;
}

/** Highest close in the history window (the last REF_WIN bars). */
function rollingHigh(): bigint {
  let hi = 0n;
  const start = closes.length > REF_WIN ? closes.length - REF_WIN : 0;
  for (let i = start; i < closes.length; i++) {
    if (closes[i]! > hi) hi = closes[i]!;
  }
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // --- fold in this batch's bar, if CBBTC printed one ---
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) {
        closes.push(BigInt(bar.c));
        if (closes.length > 300) closes.shift();
      }
    }
    const close = state.close(SYMBOL);

    // --- settle orders decided on the previous batch, from their fills ---
    for (const fill of batch.fills) {
      if (fill.client_id === openBuyId) {
        openBuyId = null;
        if (fill.status === 'filled') {
          entryPrice = BigInt(fill.price);
          entrySeq = state.seq;
        }
      } else if (fill.client_id === openSellId) {
        openSellId = null;
        if (fill.status === 'filled') {
          entryPrice = 0n;
          entrySeq = -1;
          lastExitSeq = state.seq;
        }
      }
    }

    const held = state.positions.get(SYMBOL);
    const holding = held !== undefined && held.qty > 0n;
    if (close === null || state.warmingUp) return [];

    // --- holding: look for the exit ---
    if (holding) {
      if (openSellId !== null) return []; // exit already sent, awaiting fill
      // If the buy's fill record was missed, anchor the hold clock on the
      // first batch the position is seen, so the time exit still fires.
      if (entrySeq < 0) entrySeq = state.seq;
      // Fall back to the position's average cost if the fill record was missed.
      const base = entryPrice > 0n ? entryPrice : positionCostPrice(state, held.qty);
      if (base === 0n) return [];
      const gain = bpsMove(base, close);
      const heldBars = entrySeq >= 0 ? state.seq - entrySeq : 0;
      const takeProfit = gain >= TAKE_PROFIT_BPS;
      const stoppedOut = gain <= -STOP_BPS;
      const tooLong = heldBars >= HOLD_MAX_BARS;
      if (takeProfit || stoppedOut || tooLong) {
        const id = state.clientId();
        openSellId = id;
        const order: SellInput = {
          side: 'sell',
          symbol: SYMBOL,
          qty: held.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: id,
        };
        return [order];
      }
      return [];
    }

    // --- flat: look for the washout ---
    if (openBuyId !== null) return []; // buy already sent, awaiting fill
    if (entriesSent >= MAX_ENTRIES) return [];
    if (state.seq < MIN_SEQ || state.seq > LAST_BUY_SEQ) return [];
    if (state.seq - lastExitSeq < COOLDOWN_BARS) return [];
    if (closes.length < REF_WIN + 1) return [];

    const hi = rollingHigh();
    if (hi === 0n) return [];
    const drop = bpsMove(close, hi);
    if (drop < DROP_BPS) return [];

    // Sharpness: a washout falls fast; a slow drift does not qualify.
    const prev = closes[closes.length - 2]!;
    const threeAgo = closes[closes.length - 4]!;
    const fall1 = bpsMove(close, prev);
    const fall3 = bpsMove(close, threeAgo);
    const sharp = fall3 >= SHARP_3_BPS || fall1 >= SHARP_1_BPS;
    if (!sharp) return [];

    // One full-size buy with the whole stack.
    const notional = state.cash;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    const id = state.clientId();
    openBuyId = id;
    entriesSent++;
    const order: BuyInput = {
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: id,
    };
    return [order];
  },
});

/**
 * Average entry price implied by a position's cost (quote units, fees
 * included): cost * 10^(qty_scale + price_scale) / (qty * 10^quote_scale).
 * Only a fallback for when the buy's fill record was not seen.
 */
function positionCostPrice(state: BarsState, qty: bigint): bigint {
  const symbol = state.symbols.get(SYMBOL);
  if (symbol === undefined || qty === 0n) return 0n;
  const held = state.positions.get(SYMBOL);
  if (held === undefined) return 0n;
  const numerator = held.cost * 10n ** BigInt(symbol.qty_scale + symbol.price_scale);
  const denominator = qty * 10n ** BigInt(state.hello.capital.quote_scale);
  return numerator / denominator;
}
