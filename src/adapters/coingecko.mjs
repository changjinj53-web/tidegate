/**
 * CoinGecko adapter — the independent price / liquidity sanity check.
 *
 * Tidegate never trusts one venue. Even if the HyperCore book is pushed or the
 * EL1Read feed is stale, a rebalance only passes when CoinGecko's independent spot
 * price and 24h liquidity agree with the on-chain mark inside policy.
 *
 * Endpoints used (all GET):
 *   /simple/price?ids=<coin>&vs_currencies=usd            → independent spot price
 *   /coins/<coin>?market_data=true                        → 24h volume, market cap, last_updated
 *   /onchain/networks                                      (Analyst plan; Elysium discovery)
 *   /onchain/networks/<network>/pools?page=1               (Analyst plan; Elysium pool data)
 *
 * Public API needs no key but is rate-limited (~30 calls/min). Set COINGECKO_API_KEY
 * (and COINGECKO_PLAN=demo|pro|analyst) to use a key; the hackathon Analyst plan or
 * the CoinGecko MCP server can be used instead — both speak these endpoints.
 */

export const COINGECKO_PUBLIC_BASE = 'https://api.coingecko.com/api/v3';
export const COINGECKO_PRO_BASE = 'https://pro-api.coingecko.com/api/v3';

/**
 * @param {{plan?: string, apiKey?: string}} [opts]
 */
export function coingeckoBaseUrl({ plan, apiKey } = {}) {
  const p = String(plan ?? (apiKey ? 'demo' : 'public')).toLowerCase();
  return p === 'pro' || p === 'analyst' ? COINGECKO_PRO_BASE : COINGECKO_PUBLIC_BASE;
}

/**
 * @param {{apiKey?: string, plan?: string}} [opts]
 */
function authHeaders({ apiKey, plan } = {}) {
  if (!apiKey) return {};
  const p = String(plan ?? 'demo').toLowerCase();
  return p === 'pro' || p === 'analyst'
    ? { 'x-cg-pro-api-key': apiKey }
    : { 'x-cg-demo-api-key': apiKey };
}

async function getJson(fetchImpl, url, headers, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`CoinGecko HTTP ${res.status} for ${url}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch an independent CoinGecko quote for a coin (default: HYPE).
 *
 * @param {Object} [opts]
 * @param {string} [opts.coinId]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.plan]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string} [opts.baseUrl]
 * @param {number} [opts.nowMs]   injectable clock (tests)
 */
export async function fetchCoinGeckoQuote(opts = {}) {
  const {
    coinId = 'hyperliquid',
    apiKey = process.env.COINGECKO_API_KEY,
    plan = process.env.COINGECKO_PLAN,
    fetchImpl = globalThis.fetch,
    baseUrl = coingeckoBaseUrl({ plan, apiKey }),
    nowMs = Date.now(),
  } = opts;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
  const headers = { accept: 'application/json', ...authHeaders({ apiKey, plan }) };

  const simpleUrl = `${baseUrl}/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=usd`;
  const coinUrl =
    `${baseUrl}/coins/${encodeURIComponent(coinId)}` +
    '?localization=false&tickers=false&market_data=true&community_data=false' +
    '&developer_data=false&sparkline=false';

  const [simple, coin] = await Promise.all([
    getJson(fetchImpl, simpleUrl, headers),
    getJson(fetchImpl, coinUrl, headers),
  ]);

  const md = coin?.market_data ?? {};
  const simplePrice = simple?.[coinId]?.usd;
  const marketPrice = md?.current_price?.usd;
  const priceUsd = Number(simplePrice ?? marketPrice);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error(`CoinGecko returned no USD price for ${coinId}`);
  }

  const lastUpdated = coin?.last_updated ?? null;
  const parsedUpdated = lastUpdated ? Date.parse(lastUpdated) : NaN;

  return {
    coinId,
    priceUsd,
    volume24hUsd: Number(md?.total_volume?.usd ?? NaN),
    marketCapUsd: Number(md?.market_cap?.usd ?? NaN),
    change24hPct: Number.isFinite(Number(md?.price_change_percentage_24h))
      ? Number(md.price_change_percentage_24h)
      : null,
    lastUpdated,
    // observedAtMs is when our keeper observed the quote; CoinGecko's own stamp is
    // kept beside it so a judge can compare both. We use `nowMs` here so a fixture
    // replayed later still evaluates the same way.
    observedAtMs: nowMs,
    source: 'coingecko',
    endpoints: {
      price: simpleUrl,
      market: coinUrl,
    },
  };
}

/**
 * Discover whether CoinGecko indexes Elysium as an on-chain network (Analyst plan).
 * Returns the matching network id (`{id, name}`) or null. Requires an on-chain-capable
 * key; without one the public endpoint answers 401.
 *
 * @param {{apiKey?: string, plan?: string, fetchImpl?: typeof fetch, baseUrl?: string, maxPages?: number}} [opts]
 */
export async function findElysiumOnchainNetwork(opts = {}) {
  const {
    apiKey = process.env.COINGECKO_API_KEY,
    plan = process.env.COINGECKO_PLAN,
    fetchImpl = globalThis.fetch,
    baseUrl = coingeckoBaseUrl({ plan, apiKey }),
    maxPages = 5,
  } = opts;
  const headers = { accept: 'application/json', ...authHeaders({ apiKey, plan }) };
  for (let page = 1; page <= maxPages; page += 1) {
    const data = await getJson(fetchImpl, `${baseUrl}/onchain/networks?page=${page}`, headers);
    const rows = data?.data ?? [];
    if (!rows.length) break;
    const hit = rows.find((r) => /elysium/i.test(`${r.id} ${r.attributes?.name ?? ''}`));
    if (hit) return { id: hit.id, name: hit.attributes?.name ?? hit.id };
    if (!data?.pagination?.has_next_page && rows.length < 50) break;
  }
  return null;
}

/**
 * CoinGecko on-chain pools for a network (Analyst plan).
 * @param {string} networkId
 * @param {{apiKey?: string, plan?: string, fetchImpl?: typeof fetch, baseUrl?: string, page?: number}} [opts]
 */
export async function fetchOnchainPools(networkId, opts = {}) {
  const {
    apiKey = process.env.COINGECKO_API_KEY,
    plan = process.env.COINGECKO_PLAN,
    fetchImpl = globalThis.fetch,
    baseUrl = coingeckoBaseUrl({ plan, apiKey }),
    page = 1,
  } = opts;
  const headers = { accept: 'application/json', ...authHeaders({ apiKey, plan }) };
  const data = await getJson(
    fetchImpl,
    `${baseUrl}/onchain/networks/${encodeURIComponent(networkId)}/pools?page=${page}`,
    headers,
  );
  return data?.data ?? [];
}
