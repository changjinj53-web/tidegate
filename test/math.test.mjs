import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BPS,
  bookMetrics,
  divergenceBps,
  expectedSlippageBps,
  midPrice,
  normalizeBook,
  sizeCapUsd,
} from '../src/math.mjs';

const rawBook = JSON.parse(
  readFileSync(new URL('../fixtures/hypercore_hype_l2book.json', import.meta.url), 'utf8'),
);

test('normalizeBook turns Hyperliquid l2Book into sorted numeric levels', () => {
  const book = normalizeBook(rawBook);
  assert.equal(book.coin, 'HYPE');
  assert.equal(book.timeMs, rawBook.time);
  assert.equal(book.bids.length, 20);
  assert.equal(book.asks.length, 20);
  // bids high → low, asks low → high
  for (let i = 1; i < book.bids.length; i += 1) assert.ok(book.bids[i - 1].px >= book.bids[i].px);
  for (let i = 1; i < book.asks.length; i += 1) assert.ok(book.asks[i - 1].px <= book.asks[i].px);
  assert.equal(typeof book.bids[0].px, 'number');
  assert.equal(typeof book.bids[0].sz, 'number');
});

test('normalizeBook re-sorts a mis-ordered book', () => {
  const book = normalizeBook({
    coin: 'X',
    timeMs: 1,
    bids: [{ px: 1, sz: 1 }, { px: 3, sz: 1 }, { px: 2, sz: 1 }],
    asks: [{ px: 5, sz: 1 }, { px: 4, sz: 1 }],
  });
  assert.deepEqual(book.bids.map((b) => b.px), [3, 2, 1]);
  assert.deepEqual(book.asks.map((a) => a.px), [4, 5]);
});

test('midPrice is the average of the top of book', () => {
  const book = normalizeBook(rawBook);
  assert.equal(midPrice(book), (62.964 + 62.965) / 2);
});

test('bookMetrics computes mid, spread and ±50 bps resting depth from the fixture', () => {
  const m = bookMetrics(normalizeBook(rawBook), { depthBandBps: 50 });
  assert.equal(m.mid, 62.9645);
  assert.ok(Math.abs(m.spreadBps - 0.1588) < 1e-3);
  assert.ok(Math.abs(m.bidDepthUsd - 143668.49) < 0.5, `bidDepth ${m.bidDepthUsd}`);
  assert.ok(Math.abs(m.askDepthUsd - 35967.16) < 0.5, `askDepth ${m.askDepthUsd}`);
  assert.equal(m.bidLevels, 20);
  assert.equal(m.askLevels, 20);
});

test('bookMetrics respects a narrower depth band', () => {
  const book = normalizeBook(rawBook);
  const wide = bookMetrics(book, { depthBandBps: 50 });
  const narrow = bookMetrics(book, { depthBandBps: 3 });
  assert.ok(narrow.askDepthUsd < wide.askDepthUsd);
  assert.ok(narrow.bidDepthUsd < wide.bidDepthUsd);
});

test('expectedSlippageBps walks the ask side for buys', () => {
  const book = normalizeBook(rawBook);
  const small = expectedSlippageBps(book, 'buy', 10_000);
  assert.equal(small.sufficient, true);
  assert.ok(Math.abs(small.slippageBps - 0.6175) < 0.01, `slip ${small.slippageBps}`);
  assert.ok(small.avgPrice > small.mid);
});

test('expectedSlippageBps walks the bid side for sells', () => {
  const book = normalizeBook(rawBook);
  const sell = expectedSlippageBps(book, 'sell', 100_000);
  assert.equal(sell.sufficient, true);
  assert.ok(Math.abs(sell.slippageBps - 2.168) < 0.01, `slip ${sell.slippageBps}`);
  assert.ok(sell.avgPrice < sell.mid);
});

test('expectedSlippageBps reports insufficient when the visible book runs out', () => {
  const book = normalizeBook(rawBook);
  const tooBig = expectedSlippageBps(book, 'buy', 50_000); // asks total ≈ $35.97k
  assert.equal(tooBig.sufficient, false);
  assert.equal(tooBig.slippageBps, null);
  assert.ok(tooBig.filledUsd < 50_000);
});

test('divergenceBps measures both directions against the reference', () => {
  assert.equal(divergenceBps(100, 100), 0);
  assert.equal(divergenceBps(100, 102), 200);
  assert.equal(divergenceBps(100, 98), 200);
  assert.ok(Math.abs(divergenceBps(62.9645, 62.95) - 2.3029) < 0.001);
  assert.throws(() => divergenceBps(0, 1));
});

test('sizeCapUsd is a share of resting depth', () => {
  assert.equal(sizeCapUsd(143_668, 2500), 35_917);
  assert.equal(sizeCapUsd(100, BPS), 100);
  assert.equal(sizeCapUsd(100, 0), 0);
});

test('book helpers fail loudly on empty or invalid books', () => {
  assert.throws(() => midPrice({ bids: [], asks: [] }));
  assert.throws(() => bookMetrics({ bids: [], asks: [] }));
  assert.throws(() => expectedSlippageBps(normalizeBook(rawBook), 'buy', 0));
});
