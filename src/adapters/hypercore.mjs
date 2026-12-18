/**
 * HyperCore market-data adapter (off-chain mirror of Elysium's EL1Read precompile).
 *
 * Elysium's chain-native EL1Read precompile serves a contract the same HyperCore state
 * this module fetches from the public Hyperliquid Info API: the level-2 book, top of
 * book, and mark. Until the official EL1Read ABI is published (the hackathon build
 * window opens 2027-01-21), the live demo and the keeper use this mirror to show the
 * exact inputs the contract will read on-chain.
 *
 * Doc: https://elysium.kinetiq.xyz/docs/hypercore-market-data
 * API: POST https://api.hyperliquid.xyz/info   {"type":"l2Book","coin":"HYPE"}
 */

import { normalizeBook } from '../math.mjs';

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

/** HyperCore universe index of HYPE at the time of recording (universe[159].name === 'HYPE'). */
export const HYPE_ASSET_INDEX = 159;

/**
 * Fetch the live HyperCore level-2 book for an asset.
 *
 * @param {string} [coin]
 * @param {{fetchImpl?: typeof fetch, url?: string, timeoutMs?: number}} [opts]
 */
export async function fetchHyperliquidBook(coin = 'HYPE', opts = {}) {
  const {
    fetchImpl = globalThis.fetch,
    url = HYPERLIQUID_INFO_URL,
    timeoutMs = 10_000,
  } = opts;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Hyperliquid info HTTP ${res.status}`);
    const raw = await res.json();
    const book = normalizeBook(raw);
    return { ...book, source: 'hyperliquid-info', coin: book.coin || coin };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch the mark/oracle price and 24h notional volume for a coin from `metaAndAssetCtxs`.
 * Used only for display (the guard's reference price is the book mid).
 *
 * @param {string} [coin]
 * @param {{fetchImpl?: typeof fetch, url?: string}} [opts]
 */
export async function fetchHyperliquidContext(coin = 'HYPE', opts = {}) {
  const { fetchImpl = globalThis.fetch, url = HYPERLIQUID_INFO_URL } = opts;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
  });
  if (!res.ok) throw new Error(`Hyperliquid info HTTP ${res.status}`);
  const [meta, ctxs] = await res.json();
  const index = (meta?.universe ?? []).findIndex((u) => u.name === coin);
  if (index < 0) throw new Error(`${coin} is not in the HyperCore universe`);
  const ctx = ctxs[index] ?? {};
  return {
    coin,
    assetIndex: index,
    markPx: ctx.markPx ? Number(ctx.markPx) : null,
    oraclePx: ctx.oraclePx ? Number(ctx.oraclePx) : null,
    midPx: ctx.midPx ? Number(ctx.midPx) : null,
    funding: ctx.funding ?? null,
    dayNtlVlm: ctx.dayNtlVlm ? Number(ctx.dayNtlVlm) : null,
  };
}
