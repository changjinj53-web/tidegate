/**
 * Tidegate — pure market math.
 *
 * Every number here is deliberately plain (floating point) so the same formulas can be
 * audited in one file. The Solidity twin lives in contracts/src/GuardMath.sol and uses
 * 18-decimal fixed point; both operate on the same inputs (a HyperCore level-2 book and
 * a CoinGecko quote) and produce the same decision.
 *
 * Units
 *   prices      USD per unit of the asset (e.g. 62.964)
 *   sizes       base units of the asset (e.g. 138.15 HYPE)
 *   notional    USD (price * size)
 *   bps         1/100 of a percent (10_000 bps = 100%)
 */

export const BPS = 10_000;
export const EPS = 1e-9;

/**
 * Coerce a value to a finite number or throw with a useful name.
 * @param {unknown} value
 * @param {string} [name]
 * @returns {number}
 */
export function num(value, name = 'value') {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError(`${name} is not a finite number: ${String(value)}`);
  }
  return n;
}

/**
 * Normalize a HyperCore book into:
 *   { coin, timeMs, bids:[{px, sz}], asks:[{px, sz}], source? }
 *
 * Accepts either the Hyperliquid Info API `l2Book` shape
 *   { coin, time, levels: [ [bid levels], [ask levels] ] }
 * or an already normalized book.
 *
 * @param {any} raw
 * @returns {{coin: string, timeMs: number, bids: {px: number, sz: number}[], asks: {px: number, sz: number}[], source?: string}}
 */
export function normalizeBook(raw) {
  if (!raw || typeof raw !== 'object') throw new TypeError('book is missing');
  let bids;
  let asks;
  if (Array.isArray(raw.levels)) {
    const [b, a] = raw.levels;
    bids = (b ?? []).map((l) => ({ px: num(l.px, 'bid.px'), sz: num(l.sz, 'bid.sz') }));
    asks = (a ?? []).map((l) => ({ px: num(l.px, 'ask.px'), sz: num(l.sz, 'ask.sz') }));
  } else {
    bids = (raw.bids ?? []).map((l) => ({ px: num(l.px, 'bid.px'), sz: num(l.sz, 'bid.sz') }));
    asks = (raw.asks ?? []).map((l) => ({ px: num(l.px, 'ask.px'), sz: num(l.sz, 'ask.sz') }));
  }

  // HyperCore sends bids high→low and asks low→high. Enforce it: a guard must never
  // rely on the upstream ordering of a book.
  bids.sort((x, y) => y.px - x.px);
  asks.sort((x, y) => x.px - y.px);

  const timeMs = num(
    raw.timeMs ?? raw.time ?? raw.timestampMs ?? Date.now(),
    'book.time',
  );

  return {
    coin: String(raw.coin ?? raw.asset ?? 'UNKNOWN'),
    timeMs,
    bids,
    asks,
    ...(raw.source ? { source: raw.source } : {}),
  };
}

/**
 * Mid price of the top of book.
 * @param {{bids:{px:number}[], asks:{px:number}[]}} book
 * @returns {number}
 */
export function midPrice(book) {
  if (!book?.bids?.length || !book?.asks?.length) {
    throw new Error('book has no top of book');
  }
  return (book.bids[0].px + book.asks[0].px) / 2;
}

/**
 * Top-of-book metrics plus resting liquidity inside a band around the mid.
 *
 * "depth within ±band bps of mid" is the number of dollars a trader can sweep before
 * moving the price by `band` bps — the same aggregate the EL1Read precompile is
 * documented to serve, computed here directly from the book for the off-chain path.
 *
 * @param {ReturnType<typeof normalizeBook>} book
 * @param {{depthBandBps?: number}} [opts]
 */
export function bookMetrics(book, { depthBandBps = 50 } = {}) {
  if (!book?.bids?.length || !book?.asks?.length) {
    throw new Error('book has no top of book');
  }
  const bestBid = book.bids[0].px;
  const bestAsk = book.asks[0].px;
  const mid = (bestBid + bestAsk) / 2;
  if (!(mid > 0)) throw new Error('book mid is not positive');

  const lower = mid * (1 - depthBandBps / BPS);
  const upper = mid * (1 + depthBandBps / BPS);

  let bidDepthUsd = 0;
  for (const level of book.bids) {
    if (level.px < lower) break;
    bidDepthUsd += level.px * level.sz;
  }
  let askDepthUsd = 0;
  for (const level of book.asks) {
    if (level.px > upper) break;
    askDepthUsd += level.px * level.sz;
  }

  return {
    bestBid,
    bestAsk,
    mid,
    spreadBps: ((bestAsk - bestBid) / mid) * BPS,
    depthBandBps,
    bidDepthUsd,
    askDepthUsd,
    bidLevels: book.bids.length,
    askLevels: book.asks.length,
  };
}

/**
 * Walk the book for a market order of `sizeUsd` and return its volume-weighted average
 * price and slippage versus the mid.
 *
 * @param {ReturnType<typeof normalizeBook>} book
 * @param {'buy'|'sell'} side  buy consumes asks; sell consumes bids
 * @param {number} sizeUsd     notional to execute, in USD
 */
export function expectedSlippageBps(book, side, sizeUsd) {
  const size = num(sizeUsd, 'sizeUsd');
  if (size <= 0) throw new RangeError('sizeUsd must be > 0');
  if (side !== 'buy' && side !== 'sell') throw new Error(`unknown side: ${side}`);

  const levels = side === 'buy' ? book.asks : book.bids;
  if (!levels?.length) throw new Error('book side is empty');
  const mid = midPrice(book);

  let remaining = size;
  let baseQty = 0;
  let levelsConsumed = 0;

  for (const level of levels) {
    const levelUsd = level.px * level.sz;
    const takeUsd = Math.min(remaining, levelUsd);
    baseQty += takeUsd / level.px;
    remaining -= takeUsd;
    levelsConsumed += 1;
    if (remaining <= EPS) break;
  }

  if (remaining > Math.max(EPS, size * 1e-9)) {
    // The visible book cannot fill the order.
    const filledUsd = size - remaining;
    return {
      sufficient: false,
      sizeUsd: size,
      filledUsd,
      avgPrice: baseQty > 0 ? filledUsd / baseQty : null,
      slippageBps: null,
      levelsConsumed: levels.length,
      mid,
    };
  }

  const avgPrice = size / baseQty;
  const rawSlippage = side === 'buy' ? (avgPrice - mid) / mid : (mid - avgPrice) / mid;
  return {
    sufficient: true,
    sizeUsd: size,
    filledUsd: size,
    avgPrice,
    slippageBps: Math.max(0, rawSlippage * BPS),
    levelsConsumed,
    mid,
  };
}

/**
 * Difference between two prices in bps, measured against the reference price.
 * @param {number} referencePrice
 * @param {number} observedPrice
 * @returns {number} non-negative bps
 */
export function divergenceBps(referencePrice, observedPrice) {
  const ref = num(referencePrice, 'referencePrice');
  const obs = num(observedPrice, 'observedPrice');
  if (!(ref > 0)) throw new RangeError('referencePrice must be > 0');
  return (Math.abs(obs - ref) / ref) * BPS;
}

/**
 * Largest notional the guard will let through into a book of `depthUsd`, as a share of
 * that resting depth (maxBookShareBps).
 * @param {number} depthUsd
 * @param {number} maxBookShareBps
 */
export function sizeCapUsd(depthUsd, maxBookShareBps) {
  return Math.max(0, num(depthUsd, 'depthUsd')) * (num(maxBookShareBps, 'maxBookShareBps') / BPS);
}

/**
 * Round a number for display without changing its value in calculations.
 * @param {number} value
 * @param {number} [digits]
 */
export function round(value, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
