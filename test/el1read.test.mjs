import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EL1READ_SELECTOR,
  decodeSnapshotResult,
  encodeSnapshotCall,
  readEl1Snapshot,
} from '../src/adapters/el1read.mjs';

const word = (hex) => hex.replace(/^0x/, '').padStart(64, '0');

function snapshotHex({
  markPrice18 = 62_9645n * 10n ** 14n,
  bestBid18 = 62_963n * 10n ** 15n,
  bestAsk18 = 62_966n * 10n ** 15n,
  bidDepthUsd18 = 143_668n * 10n ** 18n,
  askDepthUsd18 = 35_967n * 10n ** 18n,
  slippageBps18 = 3n * 10n ** 17n,
  coreTimestamp = 1_800_000_000n,
  coreHeight = 123_456_789n,
} = {}) {
  return (
    '0x' +
    [markPrice18, bestBid18, bestAsk18, bidDepthUsd18, askDepthUsd18, slippageBps18, coreTimestamp, coreHeight]
      .map((v) => BigInt(v).toString(16).padStart(64, '0'))
      .join('')
  );
}

test('encodeSnapshotCall builds selector + four 32-byte words', () => {
  const sizeUsd18 = 25_000n * 10n ** 18n;
  const data = encodeSnapshotCall({ assetIndex: 159, isBuy: true, sizeUsd18, depthBandBps: 50 });
  assert.ok(data.startsWith(EL1READ_SELECTOR));
  assert.equal(data.length, 2 + 8 + 64 * 4);
  const body = data.slice(10);
  assert.equal(BigInt('0x' + body.slice(0, 64)), 159n);
  assert.equal(BigInt('0x' + body.slice(64, 128)), 1n);
  assert.equal(BigInt('0x' + body.slice(128, 192)), sizeUsd18);
  assert.equal(BigInt('0x' + body.slice(192, 256)), 50n);
});

test('encodeSnapshotCall encodes isBuy=false as 0 and rejects out-of-range inputs', () => {
  const data = encodeSnapshotCall({ assetIndex: 0, isBuy: false, sizeUsd18: 1n, depthBandBps: 0 });
  assert.equal(BigInt('0x' + data.slice(10 + 64, 10 + 128)), 0n);
  assert.throws(() => encodeSnapshotCall({ assetIndex: -1, isBuy: true, sizeUsd18: 1n, depthBandBps: 1 }));
  assert.throws(() => encodeSnapshotCall({ assetIndex: 1, isBuy: true, sizeUsd18: 1n, depthBandBps: 2 ** 33 }));
  assert.throws(() => encodeSnapshotCall({ assetIndex: 1, isBuy: true, sizeUsd18: -1n, depthBandBps: 1 }));
});

test('decodeSnapshotResult reads the eight words and their 18-decimal views', () => {
  const s = decodeSnapshotResult(snapshotHex());
  assert.equal(s.markPrice18, 62_9645n * 10n ** 14n);
  assert.ok(Math.abs(s.markPrice - 62.9645) < 1e-12);
  assert.ok(Math.abs(s.bidDepthUsd - 143_668) < 1e-9);
  assert.ok(Math.abs(s.askDepthUsd - 35_967) < 1e-9);
  assert.ok(Math.abs(s.slippageBps - 0.3) < 1e-12);
  assert.equal(s.coreTimestamp, 1_800_000_000);
  assert.equal(s.coreHeight, 123_456_789);
});

test('decodeSnapshotResult rejects short data', () => {
  assert.throws(() => decodeSnapshotResult('0x1234'), /too short/);
});

test('readEl1Snapshot sends eth_call to the precompile and decodes the answer', async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: snapshotHex() }), { status: 200 });
  };
  const snap = await readEl1Snapshot({
    rpcUrl: 'https://testnet-rpc.elysium.kinetiq.xyz',
    precompileAddress: '0x0000000000000000000000000000000000000e11',
    assetIndex: 159,
    isBuy: false,
    sizeUsd: 25_000,
    depthBandBps: 50,
    fetchImpl,
  });
  assert.equal(captured.url, 'https://testnet-rpc.elysium.kinetiq.xyz');
  assert.equal(captured.body.method, 'eth_call');
  assert.equal(captured.body.params[0].to, '0x0000000000000000000000000000000000000e11');
  assert.equal(captured.body.params[0].data, encodeSnapshotCall({
    assetIndex: 159,
    isBuy: false,
    sizeUsd18: 25_000n * 10n ** 18n,
    depthBandBps: 50,
  }));
  assert.equal(captured.body.params[1], 'latest');
  assert.equal(snap.markPrice, 62.9645);
  assert.equal(snap.coreTimestamp, 1_800_000_000);
});

test('readEl1Snapshot fails loudly on RPC errors and empty results', async () => {
  const errFetch = async () =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'execution reverted' } }), {
      status: 200,
    });
  await assert.rejects(
    () =>
      readEl1Snapshot({
        rpcUrl: 'https://rpc',
        precompileAddress: '0x0000000000000000000000000000000000000e11',
        assetIndex: 159,
        isBuy: true,
        sizeUsd: 1000,
        fetchImpl: errFetch,
      }),
    /eth_call failed/,
  );

  const emptyFetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), { status: 200 });
  await assert.rejects(
    () =>
      readEl1Snapshot({
        rpcUrl: 'https://rpc',
        precompileAddress: '0x0000000000000000000000000000000000000e11',
        assetIndex: 159,
        isBuy: true,
        sizeUsd: 1000,
        fetchImpl: emptyFetch,
      }),
    /empty data/,
  );
});
