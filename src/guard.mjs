/**
 * Tidegate — the rebalance guard decision engine.
 *
 * One job: given the live HyperCore book (the data EL1Read serves on-chain) and an
 * independent CoinGecko quote, decide whether a proposed HYPE rebalance may go through
 * and, if not, why. The same decision table is implemented on-chain in
 * contracts/src/TideGuard.sol using contracts/src/GuardMath.sol.
 */

import {
  bookMetrics,
  divergenceBps,
  expectedSlippageBps,
  midPrice,
  normalizeBook,
  num,
  sizeCapUsd,
} from './math.mjs';

export const Action = Object.freeze({
  ALLOW: 'ALLOW',
  REDUCE: 'REDUCE',
  PAUSE: 'PAUSE',
});

export const Reason = Object.freeze({
  OK: 'OK',
  INVALID_INPUT: 'INVALID_INPUT',
  MISSING_DATA: 'MISSING_DATA',
  STALE_EL1READ: 'STALE_EL1READ',
  STALE_COINGECKO: 'STALE_COINGECKO',
  DIVERGENCE: 'DIVERGENCE',
  LOW_VOLUME: 'LOW_VOLUME',
  NO_DEPTH: 'NO_DEPTH',
  SLIPPAGE: 'SLIPPAGE',
});

/**
 * Default risk policy. These are the numbers TideGuard.sol is constructed with.
 *   depthBandBps        ± band around mid counted as resting depth (50 bps)
 *   maxDivergenceBps    max |CoinGecko − HyperCore mark| / mark (100 bps = 1%)
 *   maxSlippageBps      max expected slippage on the approved notional (30 bps)
 *   maxBookShareBps     max share of resting depth one rebalance may consume (25%)
 *   maxEl1AgeSeconds    max age of the EL1Read snapshot (60 s)
 *   maxCgAgeSeconds     max age of the CoinGecko quote (300 s)
 *   minCgVolumeUsd      minimum CoinGecko 24h volume for the asset (10M USD)
 */
export const DEFAULT_POLICY = Object.freeze({
  depthBandBps: 50,
  maxDivergenceBps: 100,
  maxSlippageBps: 30,
  maxBookShareBps: 2500,
  maxEl1AgeSeconds: 60,
  maxCgAgeSeconds: 300,
  minCgVolumeUsd: 10_000_000,
});

/**
 * @typedef {Object} CoinGeckoQuote
 * @property {number} priceUsd        independent spot price
 * @property {number} volume24hUsd    CoinGecko 24h volume
 * @property {number} observedAtMs    when the quote was observed (ms epoch)
 * @property {number} [marketCapUsd]
 * @property {string} [lastUpdated]   CoinGecko's own last_updated stamp
 */

/**
 * Evaluate a proposed rebalance.
 *
 * @param {Object} args
 * @param {any} args.book            HyperCore book (Hyperliquid l2Book shape or normalized)
 * @param {CoinGeckoQuote} args.cg   CoinGecko quote
 * @param {'buy'|'sell'} [args.side] buy = spend USDC for HYPE; sell = HYPE for USDC
 * @param {number} args.sizeUsd      requested notional in USD
 * @param {number} [args.nowMs]      "now" (ms epoch); defaults to Date.now()
 * @param {Partial<typeof DEFAULT_POLICY>} [args.policy]
 */
export function evaluateGuard({ book, cg, side = 'sell', sizeUsd, nowMs, policy = {} }) {
  const p = { ...DEFAULT_POLICY, ...policy };
  const now = nowMs ?? Date.now();

  /** @type {any} */
  const result = {
    action: Action.PAUSE,
    reason: Reason.OK,
    side,
    requestedSizeUsd: null,
    approvedSizeUsd: 0,
    markPrice: null,
    cgPrice: null,
    divergenceBps: null,
    slippageBps: null,
    spreadBps: null,
    depthUsd: null,
    capSizeUsd: null,
    bidDepthUsd: null,
    askDepthUsd: null,
    el1AgeSeconds: null,
    cgAgeSeconds: null,
    naiveSlippageBps: null,
    naiveFillable: false,
    policy: p,
    evaluatedAtMs: now,
  };

  const pause = (reason) => {
    result.action = Action.PAUSE;
    result.reason = reason;
    return result;
  };

  // 0. Input sanity ---------------------------------------------------------
  let size = Number(sizeUsd);
  if (!Number.isFinite(size) || size <= 0) {
    return pause(Reason.INVALID_INPUT);
  }
  if (side !== 'buy' && side !== 'sell') {
    return pause(Reason.INVALID_INPUT);
  }
  result.requestedSizeUsd = size;

  if (!book || (!book.levels && (!book.bids || !book.asks))) {
    return pause(Reason.MISSING_DATA);
  }

  let norm;
  try {
    norm = normalizeBook(book);
  } catch {
    return pause(Reason.MISSING_DATA);
  }
  if (!norm.bids.length || !norm.asks.length) return pause(Reason.MISSING_DATA);

  let metrics;
  try {
    metrics = bookMetrics(norm, { depthBandBps: p.depthBandBps });
  } catch {
    return pause(Reason.MISSING_DATA);
  }
  result.markPrice = metrics.mid;
  result.spreadBps = metrics.spreadBps;
  result.bidDepthUsd = metrics.bidDepthUsd;
  result.askDepthUsd = metrics.askDepthUsd;

  // Unguarded counterfactual: what the full request would pay against this book
  // (shown next to the guard decision as the loss the guard avoided).
  try {
    const naive = expectedSlippageBps(norm, side, size);
    result.naiveFillable = naive.sufficient;
    result.naiveSlippageBps = naive.sufficient ? naive.slippageBps : null;
  } catch {
    result.naiveFillable = false;
    result.naiveSlippageBps = null;
  }

  // 1. Freshness of the HyperCore read (EL1Read stamps every response) -----
  const el1Age = (now - norm.timeMs) / 1000;
  result.el1AgeSeconds = el1Age;
  if (!Number.isFinite(el1Age) || el1Age > p.maxEl1AgeSeconds || el1Age < -p.maxEl1AgeSeconds) {
    return pause(Reason.STALE_EL1READ);
  }

  // 2. Freshness + presence of the independent CoinGecko quote --------------
  if (!cg || !Number.isFinite(Number(cg.priceUsd)) || !(Number(cg.priceUsd) > 0)) {
    return pause(Reason.MISSING_DATA);
  }
  if (!Number.isFinite(Number(cg.observedAtMs))) {
    return pause(Reason.STALE_COINGECKO);
  }
  const cgAge = (now - Number(cg.observedAtMs)) / 1000;
  result.cgAgeSeconds = cgAge;
  result.cgPrice = Number(cg.priceUsd);
  if (!Number.isFinite(cgAge) || cgAge > p.maxCgAgeSeconds || cgAge < -p.maxCgAgeSeconds) {
    return pause(Reason.STALE_COINGECKO);
  }

  // 3. Independent price check ---------------------------------------------
  const div = divergenceBps(metrics.mid, result.cgPrice);
  result.divergenceBps = div;
  if (div > p.maxDivergenceBps) {
    return pause(Reason.DIVERGENCE);
  }

  // 4. CoinGecko liquidity sanity check ------------------------------------
  const vol = Number(cg.volume24hUsd);
  if (!Number.isFinite(vol) || vol < p.minCgVolumeUsd) {
    return pause(Reason.LOW_VOLUME);
  }

  // 5. Resting depth on the side the trade consumes ------------------------
  const depthUsd = side === 'buy' ? metrics.askDepthUsd : metrics.bidDepthUsd;
  result.depthUsd = depthUsd;
  const cap = sizeCapUsd(depthUsd, p.maxBookShareBps);
  result.capSizeUsd = cap;
  if (!(depthUsd > 0) || !(cap > 0)) {
    return pause(Reason.NO_DEPTH);
  }

  // 6. Size the trade: requested, or the depth cap when the request is larger
  let approved = Math.min(size, cap);
  let slip;
  try {
    slip = expectedSlippageBps(norm, side, approved);
  } catch {
    return pause(Reason.NO_DEPTH);
  }
  if (!slip.sufficient) {
    result.slippageBps = null;
    return pause(Reason.NO_DEPTH);
  }
  result.slippageBps = slip.slippageBps;
  result.avgPrice = slip.avgPrice;

  // 7. The slippage the book really gives us must fit the policy budget ----
  if (slip.slippageBps > p.maxSlippageBps) {
    return pause(Reason.SLIPPAGE);
  }

  result.approvedSizeUsd = approved;
  if (approved < size - 1e-6) {
    result.action = Action.REDUCE;
    result.reason = Reason.OK;
  } else {
    result.action = Action.ALLOW;
    result.reason = Reason.OK;
  }
  return result;
}

/**
 * Convenience: the mark price a book implies (for display and sanity checks).
 * @param {any} book
 */
export function markOf(book) {
  return midPrice(normalizeBook(book));
}
