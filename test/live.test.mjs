import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { liveState } from '../src/live.mjs';
import { Action } from '../src/guard.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const rawBook = fixture('hypercore_hype_l2book.json');
const cgCoin = fixture('coingecko_hype_coin.json');
const cgSimple = fixture('coingecko_hype_simple_price.json');

function liveFetch(nowMs, { bookAgeMs = 1000, cgAgeMs = 60_000 } = {}) {
  const book = JSON.parse(JSON.stringify(rawBook));
  book.time = nowMs - bookAgeMs;
  const coin = JSON.parse(JSON.stringify(cgCoin));
  coin.last_updated = new Date(nowMs - cgAgeMs).toISOString();

  return async (url, init) => {
    if (url === 'https://api.hyperliquid.xyz/info') {
      const body = JSON.parse(init.body);
      if (body.type === 'l2Book') {
        return new Response(JSON.stringify(book), { status: 200 });
      }
      if (body.type === 'metaAndAssetCtxs') {
        return new Response(
          JSON.stringify([
            { universe: [{ name: 'HYPE' }] },
            [{ markPx: '62.96', oraclePx: '62.95', midPx: '62.955', dayNtlVlm: '853374622' }],
          ]),
          { status: 200 },
        );
      }
    }
    if (url.includes('/simple/price')) return new Response(JSON.stringify(cgSimple), { status: 200 });
    if (url.includes('/coins/hyperliquid')) return new Response(JSON.stringify(coin), { status: 200 });
    throw new Error('unexpected fetch ' + url);
  };
}

test('liveState evaluates a fresh book + CoinGecko quote end to end', async () => {
  const nowMs = Date.UTC(2026, 11, 18, 1, 30, 0);
  const state = await liveState({ side: 'sell', sizeUsd: 25_000, nowMs, fetchImpl: liveFetch(nowMs) });
  assert.equal(state.mode, 'live');
  assert.equal(state.assetIndex, 159);
  assert.equal(state.decision.action, Action.ALLOW);
  assert.equal(state.decision.approvedSizeUsd, 25_000);
  assert.equal(state.book.bids.length, 8); // compacted for the dashboard
  assert.equal(state.book.asks.length, 8);
  assert.equal(state.context.markPx, 62.96);
  assert.equal(state.cg.priceUsd, 62.95);
  assert.equal(state.decision.el1AgeSeconds, 1);
  assert.equal(state.decision.cgAgeSeconds, 0); // observedAtMs is when the keeper fetched it (nowMs)
});

test('liveState pauses when the book snapshot is older than 60 s', async () => {
  const nowMs = Date.UTC(2026, 11, 18, 1, 30, 0);
  const state = await liveState({
    side: 'sell',
    sizeUsd: 25_000,
    nowMs,
    fetchImpl: liveFetch(nowMs, { bookAgeMs: 120_000 }),
  });
  assert.equal(state.decision.action, Action.PAUSE);
  assert.equal(state.decision.reason, 'STALE_EL1READ');
});

test('liveState still works when the display-only context call fails', async () => {
  const nowMs = Date.UTC(2026, 11, 18, 1, 30, 0);
  const base = liveFetch(nowMs);
  const fetchImpl = async (url, init) => {
    if (url === 'https://api.hyperliquid.xyz/info' && JSON.parse(init.body).type === 'metaAndAssetCtxs') {
      return new Response('oops', { status: 500 });
    }
    return base(url, init);
  };
  const state = await liveState({ side: 'sell', sizeUsd: 25_000, nowMs, fetchImpl });
  assert.equal(state.context, null);
  assert.equal(state.decision.action, Action.ALLOW);
});
