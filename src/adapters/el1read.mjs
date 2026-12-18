/**
 * EL1Read adapter (Elysium's chain-native HyperCore market-data precompile).
 *
 * STATUS: PROVISIONAL (2026-12-18).
 * Kinetiq's docs describe EL1Read (see
 * https://elysium.kinetiq.xyz/docs/hypercore-market-data) but the official quickstart
 * that fixes its address, exact ABI and gas limits (linked as /docs/el1read) is not
 * published yet; it is expected with the ArbOS upgrade / hackathon build window
 * (2027-01-21). Tidegate therefore pins only the minimal read surface the guard needs:
 *
 *   snapshot(uint32 assetIndex, bool isBuy, uint256 sizeUsd18, uint32 depthBandBps)
 *     returns (uint256 markPrice18, uint256 bestBid18, uint256 bestAsk18,
 *              uint256 bidDepthUsd18, uint256 askDepthUsd18, uint256 slippageBps18,
 *              uint64 coreTimestamp, uint64 coreHeight)
 *
 * The selector here (`0x4e71ede5`) belongs to that provisional signature. In the build
 * window only contracts/src/interfaces/IEL1Read.sol and this encoder change when the
 * real ABI lands; TideGuard.sol and all guard math stay untouched.
 *
 * The live demo uses the Hyperliquid Info API mirror (src/adapters/hypercore.mjs) —
 * the same HyperCore book the precompile serves on-chain.
 */

export const EL1READ_SELECTOR = '0x4e71ede5';
export const EL1READ_STATUS = 'provisional-abi';

export const PROVISIONAL_NOTE =
  'EL1Read ABI is provisional until Kinetiq publishes /docs/el1read; ' +
  'swap the ABI/address here and in contracts/src/interfaces/IEL1Read.sol at build time.';

const U32_MAX = 0xffffffff;

function toUint256Hex(value) {
  const v = BigInt(value);
  if (v < 0n) throw new RangeError('negative value');
  if (v >= 1n << 256n) throw new RangeError('value exceeds uint256');
  return v.toString(16).padStart(64, '0');
}

/**
 * ABI-encode `snapshot(uint32,bool,uint256,uint32)`.
 * @param {{assetIndex:number, isBuy:boolean, sizeUsd18:bigint|string, depthBandBps:number}} args
 * @returns {string} 0x-prefixed calldata
 */
export function encodeSnapshotCall({ assetIndex, isBuy, sizeUsd18, depthBandBps }) {
  if (!Number.isInteger(assetIndex) || assetIndex < 0 || assetIndex > U32_MAX) {
    throw new RangeError(`assetIndex out of range: ${assetIndex}`);
  }
  if (!Number.isInteger(depthBandBps) || depthBandBps < 0 || depthBandBps > U32_MAX) {
    throw new RangeError(`depthBandBps out of range: ${depthBandBps}`);
  }
  return (
    EL1READ_SELECTOR +
    toUint256Hex(assetIndex) +
    toUint256Hex(isBuy ? 1n : 0n) +
    toUint256Hex(sizeUsd18) +
    toUint256Hex(depthBandBps)
  );
}

/**
 * Decode the eight return words of `snapshot(...)`.
 * @param {string} hexData
 */
export function decodeSnapshotResult(hexData) {
  const body = String(hexData).replace(/^0x/, '');
  if (body.length < 64 * 8) {
    throw new Error(`EL1Read result too short: ${body.length} hex chars (expected >= 512)`);
  }
  const word = (i) => BigInt('0x' + body.slice(i * 64, i * 64 + 64));
  const markPrice18 = word(0);
  const bestBid18 = word(1);
  const bestAsk18 = word(2);
  const bidDepthUsd18 = word(3);
  const askDepthUsd18 = word(4);
  const slippageBps18 = word(5);
  const coreTimestamp = Number(word(6));
  const coreHeight = Number(word(7));
  return {
    markPrice18,
    bestBid18,
    bestAsk18,
    bidDepthUsd18,
    askDepthUsd18,
    slippageBps18,
    coreTimestamp,
    coreHeight,
    // Convenience decimal views (18-decimal fixed point → float)
    markPrice: Number(markPrice18) / 1e18,
    bestBid: Number(bestBid18) / 1e18,
    bestAsk: Number(bestAsk18) / 1e18,
    bidDepthUsd: Number(bidDepthUsd18) / 1e18,
    askDepthUsd: Number(askDepthUsd18) / 1e18,
    slippageBps: Number(slippageBps18) / 1e18,
  };
}

/**
 * Read a snapshot from an Elysium RPC via eth_call (only when EL1READ_ADDRESS is set).
 *
 * @param {Object} args
 * @param {string} args.rpcUrl
 * @param {string} args.precompileAddress
 * @param {number} args.assetIndex
 * @param {boolean} args.isBuy
 * @param {number} args.sizeUsd
 * @param {number} [args.depthBandBps]
 * @param {typeof fetch} [args.fetchImpl]
 */
export async function readEl1Snapshot({
  rpcUrl,
  precompileAddress,
  assetIndex,
  isBuy,
  sizeUsd,
  depthBandBps = 50,
  fetchImpl = globalThis.fetch,
}) {
  // USD with 18 decimals; round to 6 decimals of a dollar before scaling.
  const sizeUsd18 = BigInt(Math.round(Number(sizeUsd) * 1e6)) * 10n ** 12n;
  const data = encodeSnapshotCall({ assetIndex, isBuy, sizeUsd18, depthBandBps });
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: precompileAddress, data }, 'latest'],
    }),
  });
  if (!res.ok) throw new Error(`Elysium RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`EL1Read eth_call failed: ${json.error.message ?? JSON.stringify(json.error)}`);
  if (!json.result || json.result === '0x') {
    throw new Error('EL1Read returned empty data (precompile not deployed at this address?)');
  }
  return decodeSnapshotResult(json.result);
}
