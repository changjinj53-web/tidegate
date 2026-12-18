import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  coingeckoBaseUrl,
  fetchCoinGeckoQuote,
  fetchOnchainPools,
  findElysiumOnchainNetwork,
} from '../src/adapters/coingecko.mjs';
import {
  fetchHyperliquidBook,
  fetchHyperliquidContext,
  HYPE_ASSET_INDEX,
} from '../src/adapters/hypercore.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const rawBook = fixture('hypercore_hype_l2book.json');
const cgCoin = fixture('coingecko_hype_coin.json');
const cgSimple = fixture('coingecko_hype_simple_price.json');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('fetchHyperliquidBook posts an l2Book request and returns a normalized book', async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) };
    return jsonResponse(rawBook);
  };
  const book = await fetchHyperliquidBook('HYPE', { fetchImpl });
  assert.equal(captured.url, 'https://api.hyperliquid.xyz/info');
  assert.deepEqual(captured.body, { type: 'l2Book', coin: 'HYPE' });
  assert.equal(book.coin, 'HYPE');
  assert.equal(book.timeMs, rawBook.time);
  assert.equal(book.bids[0].px, 62.964);
  assert.equal(book.source, 'hyperliquid-info');
});

test('fetchHyperliquidBook throws on HTTP errors', async () => {
  const fetchImpl = async () => jsonResponse({ error: 'x' }, 500);
  await assert.rejects(() => fetchHyperliquidBook('HYPE', { fetchImpl }), /HTTP 500/);
});

test('fetchHyperliquidContext finds the coin in the universe and reads markPx', async () => {
  const fetchImpl = async () =>
    jsonResponse([
      { universe: [{ name: 'BTC' }, { name: 'HYPE' }] },
      [{ markPx: '45000' }, { markPx: '62.96', oraclePx: '62.95', midPx: '62.955', dayNtlVlm: '123' }],
    ]);
  const ctx = await fetchHyperliquidContext('HYPE', { fetchImpl });
  assert.equal(ctx.assetIndex, 1);
  assert.equal(ctx.markPx, 62.96);
  assert.equal(ctx.oraclePx, 62.95);
  assert.equal(HYPE_ASSET_INDEX, 159);
});

test('fetchCoinGeckoQuote combines /simple/price and /coins/<id>', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers });
    if (url.includes('/simple/price')) return jsonResponse(cgSimple);
    if (url.includes('/coins/hyperliquid')) return jsonResponse(cgCoin);
    throw new Error(`unexpected url ${url}`);
  };
  const nowMs = 1_800_000_000_000;
  const q = await fetchCoinGeckoQuote({ fetchImpl, nowMs, apiKey: undefined, plan: undefined });
  assert.equal(seen.length, 2);
  assert.equal(q.priceUsd, 62.95);
  assert.equal(q.volume24hUsd, cgCoin.market_data.total_volume.usd);
  assert.equal(q.marketCapUsd, cgCoin.market_data.market_cap.usd);
  assert.equal(q.lastUpdated, cgCoin.last_updated);
  assert.equal(q.observedAtMs, nowMs);
  assert.equal(q.source, 'coingecko');
  assert.match(q.endpoints.price, /\/simple\/price\?ids=hyperliquid&vs_currencies=usd$/);
  assert.match(q.endpoints.market, /\/coins\/hyperliquid\?/);
  // no API key → no auth header
  assert.equal(seen[0].headers['x-cg-demo-api-key'], undefined);
});

test('fetchCoinGeckoQuote sends the key under the right header for demo vs pro', async () => {
  const headers = [];
  const fetchImpl = async (url, init) => {
    headers.push(init.headers);
    return url.includes('/simple/price') ? jsonResponse(cgSimple) : jsonResponse(cgCoin);
  };
  await fetchCoinGeckoQuote({ fetchImpl, apiKey: 'CG-demo-key', plan: 'demo' });
  assert.equal(headers[0]['x-cg-demo-api-key'], 'CG-demo-key');

  await fetchCoinGeckoQuote({ fetchImpl, apiKey: 'CG-pro-key', plan: 'pro' });
  assert.equal(headers[2]['x-cg-pro-api-key'], 'CG-pro-key');
  assert.equal(coingeckoBaseUrl({ plan: 'pro', apiKey: 'k' }), 'https://pro-api.coingecko.com/api/v3');
  assert.equal(coingeckoBaseUrl({ plan: 'analyst', apiKey: 'k' }), 'https://pro-api.coingecko.com/api/v3');
  assert.equal(coingeckoBaseUrl({ plan: 'demo', apiKey: 'k' }), 'https://api.coingecko.com/api/v3');
});

test('fetchCoinGeckoQuote surfaces HTTP errors', async () => {
  const fetchImpl = async () => jsonResponse({ error: 'rate limited' }, 429);
  await assert.rejects(() => fetchCoinGeckoQuote({ fetchImpl }), /HTTP 429/);
});

test('findElysiumOnchainNetwork locates Elysium among indexed networks', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/onchain/networks?page=1')) {
      return jsonResponse({
        data: [
          { id: 'eth', attributes: { name: 'Ethereum' } },
          { id: 'elysium', attributes: { name: 'Elysium' } },
        ],
        pagination: { has_next_page: false },
      });
    }
    throw new Error('unexpected ' + url);
  };
  const hit = await findElysiumOnchainNetwork({ fetchImpl, apiKey: 'k', plan: 'analyst' });
  assert.deepEqual(hit, { id: 'elysium', name: 'Elysium' });
});

test('findElysiumOnchainNetwork returns null when Elysium is not indexed', async () => {
  const fetchImpl = async () =>
    jsonResponse({ data: [{ id: 'eth', attributes: { name: 'Ethereum' } }], pagination: { has_next_page: false } });
  const hit = await findElysiumOnchainNetwork({ fetchImpl, maxPages: 2 });
  assert.equal(hit, null);
});

test('fetchOnchainPools returns the data array', async () => {
  const fetchImpl = async (url) => {
    assert.match(url, /\/onchain\/networks\/elysium\/pools\?page=1$/);
    return jsonResponse({ data: [{ id: 'pool-1' }] });
  };
  const pools = await fetchOnchainPools('elysium', { fetchImpl, apiKey: 'k', plan: 'analyst' });
  assert.deepEqual(pools, [{ id: 'pool-1' }]);
});
