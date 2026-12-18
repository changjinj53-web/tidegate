# Tidegate — Architecture & design notes

## 1. Components

| Layer | File | Role |
|---|---|---|
| On-chain policy & decision | `contracts/src/TideGuard.sol` | Stores policy, CoinGecko quote, roles; `evaluate()` = decision table; `checkAndLog()` = permissionless trace; `rebalance()` = executor-only, executes approved size via `ISwapAdapter` |
| On-chain math | `contracts/src/GuardMath.sol` | `divergenceBps`, `sizeCapUsd`, `isStale`, `absDiff`, `min` — pure, 18-decimal fixed point |
| EL1Read seam | `contracts/src/interfaces/IEL1Read.sol` | Provisional minimal `snapshot(assetIndex, isBuy, sizeUsd18, depthBandBps) → Snapshot` (8 fields incl. `coreTimestamp`, `coreHeight`) |
| Execution seam | `contracts/src/interfaces/ISwapAdapter.sol` | `execute(isBuy, approvedSizeUsd18) → outAmount18`; guard never custodies funds |
| Mocks | `contracts/src/mocks/*` | `MockEL1Read` (fixed or linear price-impact slippage, fault injection), `MockSwapAdapter` (records approved size) |
| Off-chain mirror | `src/math.mjs`, `src/guard.mjs` | Same decision table in JS for the keeper, dashboard, demo |
| Adapters | `src/adapters/hypercore.mjs`, `coingecko.mjs`, `el1read.mjs` | Hyperliquid Info API book mirror; CoinGecko REST (+on-chain helpers); provisional EL1Read ABI encode/decode/eth_call |
| Surfaces | `src/demo.mjs`, `src/live.mjs`, `src/server.mjs`, `web/index.html` | Offline scenarios, live evaluation, zero-dependency dashboard |

## 2. Decision algorithm (exact order)

```
evaluate(isBuy, sizeUsd18, nowTs):
  if sizeUsd18 == 0                              → PAUSE INVALID_INPUT
  snap = try el1Read.snapshot(assetIndex, isBuy, sizeUsd18, depthBandBps)
         catch                                   → PAUSE MISSING_DATA
  if snap.markPrice18 == 0                       → PAUSE MISSING_DATA
  if |nowTs − snap.coreTimestamp| > maxEl1Age      → PAUSE STALE_EL1READ
  if !cgQuote.set                                → PAUSE MISSING_DATA
  if |nowTs − cgQuote.observedAt| > maxCgAge       → PAUSE STALE_COINGECKO
  d.divergence = |cgPrice − mark| * 10000 / mark
  if d.divergence > maxDivergenceBps             → PAUSE DIVERGENCE
  if cgQuote.volume24hUsd < minCgVolumeUsd       → PAUSE LOW_VOLUME
  depth = isBuy ? snap.askDepthUsd18 : snap.bidDepthUsd18
  cap   = depth * maxBookShareBps / 10000
  if depth == 0 || cap == 0                      → PAUSE NO_DEPTH
  approved = min(sizeUsd18, cap)
  slip = (approved == sizeUsd18) ? snap.slippageBps18
                                 : try el1Read.snapshot(..., approved, ...).slippageBps18  (catch → PAUSE MISSING_DATA)
  if slip > maxSlippageBps * 1e18                → PAUSE SLIPPAGE
  d.approvedSizeUsd18 = approved
  d.action = approved < sizeUsd18 ? REDUCE : ALLOW    (reason OK)
```

The JS mirror (`src/guard.mjs`) performs the same checks in the same order; on a book it
computes depth within ±band by summing levels, and expected slippage by walking levels
(buy consumes asks, sell consumes bids) — the aggregate formulas EL1Read is documented
to serve.

## 3. Default policy

| Parameter | Default | Why |
|---|---|---|
| `depthBandBps` | 50 | 0.5% around mid is the band in which a rebalance is not materially worse than the mark |
| `maxDivergenceBps` | 100 | 1% between CoinGecko and HyperCore mark: above this one venue is stale/manipulated or in a fast move |
| `maxSlippageBps` | 30 | a rebalance paying >0.3% is worse than waiting |
| `maxBookShareBps` | 2500 | one rebalance takes at most 25% of resting depth on the consumed side |
| `maxEl1AgeSeconds` | 60 | precompile reads are ~150–350 ms fresh; 60 s is generous for inclusion delay only |
| `maxCgAgeSeconds` | 300 | CoinGecko public data updates minute-scale; 5 min ceiling |
| `minCgVolumeUsd` | 10,000,000 | asset must be liquid on an independent venue too |

HYPE asset index on HyperCore at recording time: **159** (verified from
`metaAndAssetCtxs` universe).

## 4. Roles, state, events

- `owner` — `setPolicy`, `setRoles`, `setSwapAdapter`.
- `keeper` — `postCoinGeckoQuote(price18, volume24hUsd18, observedAt)`; rejects zero price and
  any `observedAt` older than the stored quote (monotonic).
- `executor` — `rebalance(isBuy, sizeUsd18)`: evaluates at `block.timestamp`, reverts
  `PausedByGuard(reason)` if paused, otherwise calls `swapAdapter.execute(isBuy, approvedSizeUsd18)`.
- anyone — `checkAndLog(isBuy, sizeUsd18)` (view-like trace, no funds move).

Events: `DecisionLogged(assetIndex, isBuy, action, reason, requestedSizeUsd18, approvedSizeUsd18,
markPrice18, cgPrice18, divergenceBps, slippageBps, coreTimestamp)`, `CoinGeckoQuotePosted`,
`PolicyUpdated`, `RolesUpdated`, `SwapAdapterUpdated`, `RebalanceExecuted`.

## 5. Failure modes (fail-closed)

| Situation | Result |
|---|---|
| EL1Read precompile reverts / not deployed | `PAUSE MISSING_DATA` (try/catch) |
| EL1Read returns empty data | `PAUSE MISSING_DATA` (JS adapter throws; Solidity decode fails → catch) |
| Precompile read fails only on the right-sized re-read | `PAUSE MISSING_DATA` |
| EL1Read snapshot older than 60 s, or stamped >60 s in the future | `PAUSE STALE_EL1READ` |
| CoinGecko quote missing (keeper hasn't posted) | `PAUSE MISSING_DATA` |
| CoinGecko quote older than 300 s | `PAUSE STALE_COINGECKO` |
| CoinGecko withdrawn / 5xx during keeper cycle | keeper does not post; guard pauses on stale quote |
| Mark vs CoinGecko disagree > 100 bps | `PAUSE DIVERGENCE` |
| Asset 24h volume < $10M | `PAUSE LOW_VOLUME` |
| Zero depth / zero cap | `PAUSE NO_DEPTH` |
| Spread/slippage eats > 30 bps even at the 25% cap | `PAUSE SLIPPAGE` |

## 6. Threat model & limitations

- **Sequencer attestation, not proof.** Elysium's docs note HyperCore reads are attested by the
  sequencer (HyperCore does not publish state proofs). Tidegate's extra CoinGecko cross-check
  and freshness bounds narrow — but do not eliminate — sequencer-trust risk.
- **Keeper trust for the CoinGecko quote.** The quote is keeper-posted; only the keeper role can
  post, timestamps are monotonic, and the guard enforces age + divergence. A compromised keeper
  can withhold (→ pause) but cannot push an arbitrary price past the divergence/volume checks
  without also posting an on-chain quote that is visible in `CoinGeckoQuotePosted`.
- **Top-20 fixture slice.** Recorded fixtures contain the top 20 levels per side; the on-chain
  EL1Read returns full book depth. Fixture depth numbers ($143.7k bid / $36.0k ask) are therefore
  a conservative slice, not the whole book.
- **Flash liquidity / spoofed depth.** One ±50 bps snapshot can be transient. Build-window
  extension: require depth to persist across two snapshots (consecutive blocks / ≥N ms).
- **Provisional EL1Read ABI.** See README §"Provisional EL1Read interface".
- **Not audited.** Prototype only; no real funds.

## 7. Test strategy

- **Foundry (36 tests)** — `GuardMathTest` (8): divergence, size cap, staleness boundaries,
  abs/min, zero-reference revert. `TideGuardTest` (28): baseline allow (sell/buy), buy above ask
  cap reduce, divergence pause, stale EL1Read at 61 s vs boundary 60 s, future stamp, stale
  CoinGecko, low volume, no depth, zero size, missing quote, precompile revert fail-closed,
  second-read failure fail-closed, thin-book reduce + re-read slippage, oversized reduce,
  slippage pause, cap slippage still too high, keeper-only / monotonic / zero-price quote,
  execute approved size not request, paused rebalance revert, executor-only, permissionless
  checkAndLog, owner-only policy, share > 100% rejected, tighter policy takes effect.
- **node:test (45 tests)** — math vs. recorded fixture, all 10 scenarios' expected actions,
  boundary & fail-closed cases, policy overrides, immutability, adapters with injected fetch
  (Hyperliquid book/context, CoinGecko price/volume/headers/on-chain helpers), EL1Read ABI
  encode/decode + `eth_call` round-trip, live flow with fake fetch.

## 8. Build-window deployment plan (21 Jan – 4 Feb 2027)

1. Read Kinetiq's official EL1Read quickstart (expected at `/docs/el1read`; linked from the
   HyperCore market-data page). Replace `IEL1Read.sol` + `src/adapters/el1read.mjs` fields/
   selector/address; re-run tests; add a fork/testnet read test.
2. Elysium testnet (chain ID `99801`, RPC `https://testnet-rpc.elysium.kinetiq.xyz`, faucet
   `https://elysium.kinetiq.xyz/testnet-faucet`): deploy `TideGuard` (assetIndex 159, policy
   defaults) and a thin testnet `ISwapAdapter`; keep the deployer key outside the repo.
3. Post a CoinGecko quote from the keeper (price18, volume24hUsd18, observedAt), call
   `checkAndLog` (and one `rebalance` in ALLOW, one paused case), capture tx hashes.
4. Optional: with the hackathon Analyst key, `findElysiumOnchainNetwork` → pools; record what
   CoinGecko indexes for Elysium (or that it does not).
5. Record the ≤3-min video per `docs/DEMO_SCRIPT.md`, push build-window commits, submit.
