import test from 'node:test';
import assert from 'node:assert/strict';

import { Action, DEFAULT_POLICY, Reason, evaluateGuard } from '../src/guard.mjs';
import { buildScenarios, loadFixtures } from '../src/scenarios.mjs';

const fixtures = loadFixtures();
const scenarios = buildScenarios(fixtures);
const scenario = (id) => scenarios.find((s) => s.id === id);

function evalScenario(id, overrides = {}) {
  const s = scenario(id);
  return evaluateGuard({
    book: s.book,
    cg: s.cg,
    side: s.side,
    sizeUsd: s.sizeUsd,
    nowMs: s.nowMs,
    ...overrides,
  });
}

test('every recorded scenario lands on its expected action', () => {
  for (const s of scenarios) {
    const d = evalScenario(s.id);
    assert.equal(d.action, s.expect, `${s.id}: expected ${s.expect}, got ${d.action} (${d.reason})`);
  }
});

test('baseline: $25k sell is ALLOWED with the expected evidence', () => {
  const d = evalScenario('baseline');
  assert.equal(d.action, Action.ALLOW);
  assert.equal(d.reason, Reason.OK);
  assert.equal(d.approvedSizeUsd, 25_000);
  assert.equal(d.requestedSizeUsd, 25_000);
  assert.ok(Math.abs(d.markPrice - 62.9645) < 1e-9);
  assert.ok(Math.abs(d.cgPrice - 62.95) < 1e-9);
  assert.ok(Math.abs(d.divergenceBps - 2.3029) < 0.01);
  assert.ok(Math.abs(d.slippageBps - 0.3097) < 0.01);
  assert.ok(Math.abs(d.depthUsd - 143668.49) < 0.5);
  assert.ok(Math.abs(d.capSizeUsd - 35917.12) < 0.5);
  assert.equal(d.el1AgeSeconds, 5);
  assert.ok(Math.abs(d.cgAgeSeconds - 82.1) < 0.1);
  assert.equal(d.policy.maxDivergenceBps, DEFAULT_POLICY.maxDivergenceBps);
});

test('shock: a 2% CoinGecko divergence PAUSEs on DIVERGENCE', () => {
  const d = evalScenario('shock-cg');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.DIVERGENCE);
  assert.equal(d.approvedSizeUsd, 0);
  assert.ok(d.divergenceBps > 100);
});

test('thin book: right-sizes the rebalance to 25% of resting depth', () => {
  const d = evalScenario('thin-book');
  assert.equal(d.action, Action.REDUCE);
  assert.ok(Math.abs(d.approvedSizeUsd - 3591.71) < 0.5);
  assert.ok(d.approvedSizeUsd < d.requestedSizeUsd);
  assert.ok(d.slippageBps < 1);
});

test('oversized request: capped at maxBookShareBps of bid depth', () => {
  const d = evalScenario('oversized');
  assert.equal(d.action, Action.REDUCE);
  assert.ok(Math.abs(d.approvedSizeUsd - 35917.12) < 0.5);
  assert.equal(d.requestedSizeUsd, 200_000);
  assert.equal(d.reason, Reason.OK);
});

test('stale EL1Read snapshot (120 s) PAUSEs on STALE_EL1READ', () => {
  const d = evalScenario('stale-el1');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.STALE_EL1READ);
  assert.ok(d.el1AgeSeconds > 60);
});

test('stale CoinGecko quote (400 s) PAUSEs on STALE_COINGECKO', () => {
  const d = evalScenario('stale-cg');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.STALE_COINGECKO);
  assert.equal(d.cgAgeSeconds, 400);
});

test('low CoinGecko volume PAUSEs on LOW_VOLUME', () => {
  const d = evalScenario('low-volume');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.LOW_VOLUME);
});

test('wide spread PAUSEs on SLIPPAGE', () => {
  const d = evalScenario('wide-spread');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.SLIPPAGE);
  assert.ok(d.slippageBps > 30);
});

test('zero-size request PAUSEs on INVALID_INPUT', () => {
  const d = evalScenario('zero-size');
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.INVALID_INPUT);
});

test('missing or malformed inputs fail closed', () => {
  const base = scenario('baseline');
  const d1 = evaluateGuard({ book: null, cg: base.cg, side: 'sell', sizeUsd: 1000, nowMs: base.nowMs });
  assert.equal(d1.action, Action.PAUSE);
  assert.equal(d1.reason, Reason.MISSING_DATA);

  const d2 = evaluateGuard({ book: base.book, cg: null, side: 'sell', sizeUsd: 1000, nowMs: base.nowMs });
  assert.equal(d2.action, Action.PAUSE);
  assert.equal(d2.reason, Reason.MISSING_DATA);

  const d3 = evaluateGuard({ book: base.book, cg: base.cg, side: 'hold', sizeUsd: 1000, nowMs: base.nowMs });
  assert.equal(d3.action, Action.PAUSE);
  assert.equal(d3.reason, Reason.INVALID_INPUT);

  const d4 = evaluateGuard({ book: base.book, cg: base.cg, side: 'sell', sizeUsd: -5, nowMs: base.nowMs });
  assert.equal(d4.reason, Reason.INVALID_INPUT);
});

test('policy overrides are honoured (tighter divergence blocks the baseline)', () => {
  const d = evalScenario('baseline', { policy: { maxDivergenceBps: 1 } });
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.DIVERGENCE);
});

test('policy can tighten the slippage budget', () => {
  const d = evalScenario('baseline', { policy: { maxSlippageBps: 0.1 } });
  assert.equal(d.action, Action.PAUSE);
  assert.equal(d.reason, Reason.SLIPPAGE);
});

test('freshness boundary: exactly maxEl1AgeSeconds is still allowed, one second more is not', () => {
  const s = scenario('baseline');
  const dAllow = evaluateGuard({
    book: s.book,
    cg: s.cg,
    side: 'sell',
    sizeUsd: 25_000,
    nowMs: s.book.time + 60_000,
  });
  assert.equal(dAllow.el1AgeSeconds, 60);
  assert.equal(dAllow.action, Action.ALLOW);

  const dPause = evaluateGuard({
    book: s.book,
    cg: s.cg,
    side: 'sell',
    sizeUsd: 25_000,
    nowMs: s.book.time + 60_001,
  });
  assert.equal(dPause.action, Action.PAUSE);
  assert.equal(dPause.reason, Reason.STALE_EL1READ);
});

test('evaluation does not mutate the input book or quote', () => {
  const s = scenario('baseline');
  const bookCopy = JSON.parse(JSON.stringify(s.book));
  const cgCopy = JSON.parse(JSON.stringify(s.cg));
  evaluateGuard({ book: s.book, cg: s.cg, side: 'sell', sizeUsd: 25_000, nowMs: s.nowMs });
  assert.deepEqual(s.book, bookCopy);
  assert.deepEqual(s.cg, cgCopy);
});

test('unguarded counterfactual is reported (what the full request would have paid)', () => {
  const base = evalScenario('baseline');
  assert.equal(base.naiveFillable, true);
  assert.ok(Math.abs(base.naiveSlippageBps - 0.3097) < 0.01);

  const wide = evalScenario('wide-spread');
  assert.equal(wide.naiveFillable, true);
  assert.ok(wide.naiveSlippageBps > 30);

  const oversize = evalScenario('oversized');
  assert.equal(oversize.naiveFillable, false);
  assert.equal(oversize.naiveSlippageBps, null);

  const thin = evalScenario('thin-book');
  assert.equal(thin.naiveFillable, false); // $25k cannot be filled by a ~$14k visible book
});
