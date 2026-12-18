/**
 * Recorded fixtures + deterministic scenarios for the demo, the dashboard and tests.
 *
 * Fixtures were captured on 2026-12-18 01:21 UTC from the public Hyperliquid Info API
 * (`l2Book`, HYPE, top 20 levels per side) and CoinGecko (`/simple/price`,
 * `/coins/hyperliquid`). They are a slice of the same HyperCore state EL1Read serves
 * on-chain; the precompile returns the full book depth.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.join(HERE, '..', 'fixtures');

/**
 * Load the recorded fixtures and build the baseline quote at the book's timestamp.
 */
export function loadFixtures(dir = FIXTURES_DIR) {
  const rawBook = JSON.parse(readFileSync(path.join(dir, 'hypercore_hype_l2book.json'), 'utf8'));
  const cgCoin = JSON.parse(readFileSync(path.join(dir, 'coingecko_hype_coin.json'), 'utf8'));
  const cgSimple = JSON.parse(readFileSync(path.join(dir, 'coingecko_hype_simple_price.json'), 'utf8'));

  const md = cgCoin.market_data;
  const cgPrice = cgSimple.hyperliquid.usd ?? md.current_price.usd;
  const observedAtMs = Date.parse(cgCoin.last_updated);

  return {
    rawBook,
    cgCoin,
    cgSimple,
    baselineCg: {
      coinId: 'hyperliquid',
      priceUsd: cgPrice,
      volume24hUsd: md.total_volume.usd,
      marketCapUsd: md.market_cap.usd,
      change24hPct: md.price_change_percentage_24h,
      lastUpdated: cgCoin.last_updated,
      observedAtMs,
      source: 'coingecko-fixture',
    },
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Scenario table. `mutate` receives fresh clones of the raw book and the CoinGecko
 * quote; `nowMs` is resolved from the (possibly mutated) book time so every scenario
 * evaluates deterministically regardless of when it runs.
 *
 * @param {ReturnType<typeof loadFixtures>} fixtures
 */
export function buildScenarios(fixtures) {
  const baseTime = fixtures.rawBook.time;
  const mk = (id, title, description, expect, sizeUsd, side, mutate = () => {}) => {
    const rawBook = clone(fixtures.rawBook);
    const cg = clone(fixtures.baselineCg);
    const out = mutate({ rawBook, cg, baseTime }) ?? {};
    const nowMs = out.nowMs ?? rawBook.time + 5_000;
    return {
      id,
      title,
      description,
      expect,
      sizeUsd: out.sizeUsd ?? sizeUsd,
      side: out.side ?? side,
      book: rawBook,
      cg,
      nowMs,
    };
  };

  return [
    mk(
      'baseline',
      'Baseline — sell $25,000 HYPE',
      'A healthy $143.7k bid depth, CoinGecko agrees within ~2 bps, slippage 0.3 bps → ALLOW',
      'ALLOW',
      25_000,
      'sell',
    ),
    mk(
      'buy-small',
      'Baseline — buy $5,000 HYPE',
      'The ask side is thinner ($36.0k within ±50 bps); a $5k buy fits its 25% depth cap → ALLOW',
      'ALLOW',
      5_000,
      'buy',
    ),
    mk(
      'shock-cg',
      'CoinGecko shock +2%',
      'Independent price jumps 2% away from the HyperCore mark (188 bps > 100 bps) → PAUSE (DIVERGENCE)',
      'PAUSE',
      25_000,
      'sell',
      ({ cg }) => {
        cg.priceUsd = Number((cg.priceUsd * 1.02).toFixed(6));
      },
    ),
    mk(
      'thin-book',
      'Book liquidity dries up (10%)',
      'Bid depth falls to ~$14.4k; the 25% depth cap right-sizes the rebalance → REDUCE',
      'REDUCE',
      25_000,
      'sell',
      ({ rawBook }) => {
        for (const side of rawBook.levels) for (const lv of side) lv.sz = String(Number(lv.sz) * 0.1);
      },
    ),
    mk(
      'oversized',
      'Oversized request ($200,000)',
      'The request is larger than 25% of resting bid depth; approved size is capped at ~$35.9k → REDUCE',
      'REDUCE',
      200_000,
      'sell',
    ),
    mk(
      'stale-el1',
      'Stale EL1Read feed (120 s old)',
      'The HyperCore snapshot is older than the 60 s freshness bound → PAUSE (STALE_EL1READ)',
      'PAUSE',
      25_000,
      'sell',
      ({ rawBook, baseTime: t }) => {
        rawBook.time = t - 120_000;
        return { nowMs: t + 5_000 };
      },
    ),
    mk(
      'stale-cg',
      'Stale CoinGecko quote (400 s old)',
      'The independent quote is older than the 300 s bound → PAUSE (STALE_COINGECKO)',
      'PAUSE',
      25_000,
      'sell',
      ({ cg, baseTime: t }) => {
        cg.observedAtMs = t + 5_000 - 400_000;
      },
    ),
    mk(
      'low-volume',
      'CoinGecko volume dries up',
      '24h volume falls to $1M, below the $10M liquidity floor → PAUSE (LOW_VOLUME)',
      'PAUSE',
      25_000,
      'sell',
      ({ cg }) => {
        cg.volume24hUsd = 1_000_000;
      },
    ),
    mk(
      'wide-spread',
      'Book gap: asks 0.8% above bids',
      'The spread itself eats the 30 bps slippage budget → PAUSE (SLIPPAGE)',
      'PAUSE',
      25_000,
      'buy',
      ({ rawBook }) => {
        for (const lv of rawBook.levels[1]) lv.px = String(Number(lv.px) * 1.008);
      },
    ),
    mk(
      'zero-size',
      'Zero-size request',
      'A guard must reject a meaningless request → PAUSE (INVALID_INPUT)',
      'PAUSE',
      0,
      'sell',
    ),
  ];
}

/**
 * @param {string} id
 * @param {ReturnType<typeof loadFixtures>} fixtures
 */
export function getScenario(id, fixtures = loadFixtures()) {
  const hit = buildScenarios(fixtures).find((s) => s.id === id);
  if (!hit) throw new Error(`unknown scenario: ${id}`);
  return hit;
}
