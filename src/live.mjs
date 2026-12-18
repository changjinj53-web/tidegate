#!/usr/bin/env node
/**
 * Live demo: fetch the current HyperCore HYPE book (Hyperliquid Info API mirror of
 * EL1Read) and a CoinGecko quote, then run the guard.
 *
 *   npm run live
 *   npm run live -- --side buy --size 5000
 *
 * Optional: EL1READ_ADDRESS + ELYSIUM_RPC_URL let the keeper call the provisional
 * EL1Read precompile directly once its address is published.
 */

import { fetchCoinGeckoQuote } from './adapters/coingecko.mjs';
import { fetchHyperliquidBook, fetchHyperliquidContext, HYPE_ASSET_INDEX } from './adapters/hypercore.mjs';
import { evaluateGuard } from './guard.mjs';
import { round } from './math.mjs';

/**
 * @param {{side?: 'buy'|'sell', sizeUsd?: number, nowMs?: number, fetchImpl?: typeof fetch}} [opts]
 */
export async function liveState(opts = {}) {
  const { side = 'sell', sizeUsd = 25_000, nowMs = Date.now(), fetchImpl = globalThis.fetch } = opts;

  const [book, cg] = await Promise.all([
    fetchHyperliquidBook('HYPE', { fetchImpl }),
    fetchCoinGeckoQuote({ fetchImpl, nowMs }),
  ]);

  let context = null;
  try {
    context = await fetchHyperliquidContext('HYPE', { fetchImpl });
  } catch {
    // display-only; ignore failures
  }

  const decision = evaluateGuard({ book, cg, side, sizeUsd, nowMs });
  return {
    mode: 'live',
    generatedAtMs: nowMs,
    assetIndex: HYPE_ASSET_INDEX,
    book: {
      coin: book.coin,
      timeMs: book.timeMs,
      bids: book.bids.slice(0, 8),
      asks: book.asks.slice(0, 8),
      bidLevels: book.bids.length,
      askLevels: book.asks.length,
    },
    cg,
    context,
    decision,
  };
}

function fmt(n, d = 2) {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : round(n, d).toFixed(d);
}
function usd(n) {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : '$' + Math.round(n).toLocaleString('en-US');
}

function parseArgs(argv) {
  const out = { side: 'sell', sizeUsd: 25_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--side') out.side = argv[++i];
    else if (a === '--size') out.sizeUsd = Number(argv[++i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const state = await liveState(args);
  const d = state.decision;
  console.log('Tidegate — LIVE guard evaluation (Hyperliquid Info API + CoinGecko)');
  console.log(`generated ${new Date(state.generatedAtMs).toISOString()}`);
  console.log('='.repeat(96));
  console.log(`HYPE book: ${state.book.bids.length + state.book.asks.length} top levels, time ${new Date(state.book.timeMs).toISOString()}`);
  console.log(`  best bid/ask: ${state.book.bids[0]?.px} / ${state.book.asks[0]?.px}`);
  console.log(`  CoinGecko : $${fmt(state.cg.priceUsd, 4)} | 24h vol ${usd(state.cg.volume24hUsd)} | updated ${state.cg.lastUpdated}`);
  if (state.context) {
    console.log(`  HyperCore ctx: mark ${state.context.markPx} oracle ${state.context.oraclePx} assetIndex ${state.context.assetIndex}`);
  }
  console.log('-'.repeat(96));
  console.log(`request: ${args.side} ${usd(d.requestedSizeUsd)} → ${d.action} (${d.reason})`);
  console.log(`approved: ${usd(d.approvedSizeUsd)} | divergence ${fmt(d.divergenceBps)} bps | slippage ${fmt(d.slippageBps)} bps`);
  console.log(`depth ${usd(d.depthUsd)} | cap ${usd(d.capSizeUsd)} | spread ${fmt(d.spreadBps)} bps`);
  console.log(`ages: el1read ${fmt(d.el1AgeSeconds, 1)}s | coingecko ${fmt(d.cgAgeSeconds, 1)}s`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('live demo failed:', err.message);
    process.exitCode = 1;
  });
}
