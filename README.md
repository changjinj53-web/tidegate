# Tidegate

**A non-custodial rebalance guard for HYPE liquidity on [Elysium](https://elysium.kinetiq.xyz) — reads live HyperCore state through the chain-native `EL1Read` precompile and cross-checks it with CoinGecko before a vault rebalance may move a single dollar.**

Built for the **Elysium Precompiles Hackathon** (Kinetiq · TAIKAI) — Main track + CoinGecko bounty.

| | |
|---|---|
| Hackathon | [Elysium Precompiles Hackathon](https://taikai.network/en/kinetiq/hackathons/ElysiumPrecompilesHackathon) |
| Main-track prize | **$100,000** — 1st $50,000 · 2nd $30,000 · 3rd $20,000 (each 50% cash / 50% KNTQ) |
| Bounty | CoinGecko — *Best DeFi Protocol Powered by the CoinGecko API* (top 3: 1-year Analyst plan) |
| Registration | 15 Dec 2026 15:00 UTC → **21 Jan 2027 05:00 UTC** |
| Build window | **21 Jan 2027 05:00 UTC → 4 Feb 2027 23:59 ET (5 Feb 04:59 UTC)** |
| Format | Online, global, 18+, free, teams 1–5 (solo allowed) |
| Presentation | **None required** ("No live presentation is required." — hackathon guide) |
| Status | **Pre-hackathon foundation, 2026-12-18** (see [Status & build-window plan](#status--build-window-plan)) |

---

## The problem

A vault or prop-AMM rebalancing HYPE on Elysium trades against HyperCore's deep books. Two things can quietly drain it:

1. **Stale or pushed data.** An oracle feed lags, a keeper quote is replayed, and the vault trades at a price nobody is honouring any more.
2. **Liquidity that isn't there.** The mark looks fine, but the book within a few bps cannot absorb the size — the rebalance pays 40–80 bps of slippage in a single clip.

Tidegate sits between the rebalance request and the swap. It reads the **live HyperCore book** (mark, resting depth within ±50 bps, expected slippage for the size, and the HyperCore block timestamp that proves freshness) through Elysium's **EL1Read precompile**, then compares it against an **independent CoinGecko quote** (spot price + 24h volume). Only when both agree inside policy does a rebalance go through — otherwise it is right-sized or paused with a reason code, and every decision is logged on-chain.

## How it works

```
                    ┌──────────────────────────── Elysium L2 ────────────────────────────┐
  vault wants to    │                                                                    │
  rebalance ───────▶│  TideGuard.evaluate(isBuy, sizeUsd)  ──▶  EL1Read precompile        │
                    │        │                                 (HyperCore book: mark,       │
                    │        │                                  depth ±50 bps, slippage,     │
                    │        │                                  coreTimestamp, coreHeight)   │
                    │        ▼                                                           │
                    │  compare with CoinGeckoQuote (keeper) ── price + 24h volume        │
                    │        │                                                           │
                    │        ├── fresh?  (≤60 s EL1Read · ≤300 s CoinGecko)              │
                    │        ├── agree?  (|CoinGecko − mark| / mark ≤ 100 bps)           │
                    │        ├── liquid? (24h volume ≥ $10M · depth cap = 25% of depth)  │
                    │        └── slippage ≤ 30 bps on the approved size                  │
                    │        ▼                                                           │
                    │  ALLOW │ REDUCE (right-sized) │ PAUSE (reason)  + DecisionLogged   │
                    └────────────────────────────────────────────────────────────────────┘
  off-chain: keeper posts CoinGecko quote · dashboard runs the same math in JS (src/guard.mjs)
```

### Decision table

Checked in this order; the first failure stops the evaluation (fail-closed):

| # | Check | Pause reason |
|---|---|---|
| 0 | `sizeUsd > 0`, side ∈ {buy, sell} | `INVALID_INPUT` |
| 1 | EL1Read snapshot present + mark > 0 | `MISSING_DATA` |
| 2 | `|now − coreTimestamp| ≤ maxEl1AgeSeconds` (60 s) | `STALE_EL1READ` |
| 3 | CoinGecko quote present, `|now − observedAt| ≤ maxCgAgeSeconds` (300 s) | `MISSING_DATA` / `STALE_COINGECKO` |
| 4 | `|CoinGecko − mark| / mark ≤ maxDivergenceBps` (100 bps) | `DIVERGENCE` |
| 5 | CoinGecko 24h volume ≥ `minCgVolumeUsd` ($10M) | `LOW_VOLUME` |
| 6 | Resting depth on the consumed side > 0 and cap > 0 | `NO_DEPTH` |
| 7 | approved = min(requested, cap) where `cap = depth × maxBookShareBps` (25%) | — |
| 8 | Expected slippage for `approved` ≤ `maxSlippageBps` (30 bps) | `SLIPPAGE` |

Then: `ALLOW` if the full request fits, `REDUCE` to the cap if it was right-sized.

### What each integration contributes

- **EL1Read (Elysium precompile)** — the *authoritative, same-block* view of HyperCore: mark price, resting depth within a band, expected slippage, and the HyperCore block height/timestamp. No oracle pushes, no relay hops: the guard reads the book inside the same transaction it gates. (Docs: <https://elysium.kinetiq.xyz/docs/hypercore-market-data>)
- **CoinGecko API** — the *independent* cross-venue check: `/simple/price` spot price, `/coins/hyperliquid` 24h volume + market data, and (with the hackathon Analyst plan) `/onchain/networks` + `/onchain/networks/{network}/pools` for Elysium pool/token data. A single venue can be wrong or manipulated; two independent sources rarely agree by accident.
- **Hyperliquid Info API** — the off-chain mirror of the same HyperCore book used by the live demo and the keeper while the official EL1Read ABI is pending (recorded fixtures included).

## Repository layout

```
contracts/                     Foundry project (solc 0.8.28, zero external dependencies)
  src/GuardMath.sol            pure math: divergence bps, size cap, freshness
  src/TideGuard.sol            on-chain guard: policy, quote, evaluate(), checkAndLog(), rebalance()
  src/interfaces/IEL1Read.sol  PROVISIONAL minimal EL1Read surface (see below)
  src/interfaces/ISwapAdapter.sol
  src/mocks/MockEL1Read.sol    test double (fixed or linear price-impact slippage)
  src/mocks/MockSwapAdapter.sol
  test/GuardMath.t.sol         8 tests
  test/TideGuard.t.sol         28 tests (allow / reduce / pause / fail-closed / auth / governance)
src/
  math.mjs                     pure math, identical formulas to GuardMath.sol
  guard.mjs                    the decision engine (mirror of TideGuard.evaluate)
  scenarios.mjs                recorded fixtures + 10 deterministic scenarios
  adapters/hypercore.mjs       Hyperliquid Info API → normalized book (EL1Read mirror)
  adapters/coingecko.mjs       CoinGecko price / market / on-chain pools
  adapters/el1read.mjs         provisional ABI encoder + eth_call reader
  demo.mjs                     offline scenario run (npm run demo)
  live.mjs                     live run (npm run live)
  server.mjs + web/index.html  zero-dependency dashboard (npm run serve)
fixtures/                      recorded 2026-12-18 01:21 UTC: HYPE l2Book, CoinGecko quote
test/                          45 node:test unit + integration tests
docs/ARCHITECTURE.md           design rationale, trust model, failure modes
docs/DEMO_SCRIPT.md            ≤3-minute video script (incl. Chaos run)
docs/MUSE_REVIEW.md            muse.ai critique and how Tidegate responds
SUBMISSION.md                  English submission draft (main track + CoinGecko bounty)
```

## Quick start

Requires **Node.js ≥ 20** (no npm install needed — zero dependencies) and, for contract tests, **Foundry** (`forge`).

```bash
npm test                  # 45 node:test tests, offline (fixtures included)
npm run demo              # 10 deterministic scenarios over recorded data → 10/10 expected actions
npm run live              # live: Hyperliquid Info API book + CoinGecko quote → decision
npm run serve             # dashboard on http://127.0.0.1:3000

cd contracts && forge test -vv    # 36 Foundry tests (solc 0.8.28 downloaded by forge)
```

Optional environment variables: `COINGECKO_API_KEY` + `COINGECKO_PLAN=demo|pro|analyst`
(adds `x-cg-*-api-key` header and enables the on-chain network/pool helpers),
`PORT` for the dashboard.

### Scenario results (recorded 2026-12-18 fixtures)

| Scenario | Request | Expected | Result |
|---|---|---|---|
| baseline | sell $25,000 | ALLOW | ALLOW · 0.31 bps slippage · depth $143,668 · cap $35,917 |
| buy-small | buy $5,000 | ALLOW | ALLOW · 0.47 bps slippage · ask cap $8,992 |
| shock-cg | sell $25,000, CoinGecko +2% | PAUSE | PAUSE `DIVERGENCE` (197.7 bps) |
| thin-book | sell $25,000, book ×0.1 | REDUCE | REDUCE → $3,592 (25% of $14,367) |
| oversized | sell $200,000 | REDUCE | REDUCE → $35,917 (25% of bid depth) |
| stale-el1 | book 120 s old | PAUSE | PAUSE `STALE_EL1READ` |
| stale-cg | CoinGecko 400 s old | PAUSE | PAUSE `STALE_COINGECKO` |
| low-volume | CoinGecko 24h vol $1M | PAUSE | PAUSE `LOW_VOLUME` |
| wide-spread | asks 0.8% above bids | PAUSE | PAUSE `SLIPPAGE` (40.4 bps) |
| zero-size | $0 | PAUSE | PAUSE `INVALID_INPUT` |

### Test evidence

```
$ npm test
# tests 45  # pass 45  # fail 0

$ cd contracts && forge test -vv
# Ran 8 tests ... GuardMathTest: 8 passed; 0 failed
# Ran 28 tests ... TideGuardTest: 28 passed; 0 failed
# 36 tests passed, 0 failed, 0 skipped
```

## Provisional EL1Read interface (important)

As of **2026-12-18**, Kinetiq documents EL1Read's *capabilities* (<https://elysium.kinetiq.xyz/docs/hypercore-market-data>:
orderbooks, prices, computed aggregates, freshness stamps; the precompile ships with
an ArbOS upgrade "about four weeks after mainnet"), but the official quickstart that
fixes the **address, exact ABI and gas limits** (linked as `/docs/el1read`) is not
published yet. [The path returns the docs landing page today.]

Tidegate therefore pins only the minimal read surface the guard needs:

```solidity
function snapshot(uint32 assetIndex, bool isBuy, uint256 sizeUsd18, uint32 depthBandBps)
    external view returns (IEL1Read.Snapshot memory);
// Snapshot { markPrice18, bestBid18, bestAsk18, bidDepthUsd18, askDepthUsd18,
//            slippageBps18, coreTimestamp, coreHeight }
```

- This is **our provisional interface**, not a claim about the official ABI. It is isolated in
  `contracts/src/interfaces/IEL1Read.sol` and `src/adapters/el1read.mjs` (selector `0x4e71ede5`,
  encoder/decoder + `eth_call` reader).
- When the official quickstart lands, only those two files change; `TideGuard.sol` and all
  guard math stay untouched.
- The live demo/dashboard therefore run on the **Hyperliquid Info API mirror** of the same
  HyperCore book (clearly labelled `source: hyperliquid-info`), and on **recorded fixtures**
  for the deterministic scenarios. No output claims to be a precompile read until one is.

## Security / trust model

- **Fail-closed.** Reverting or empty precompile reads (`try/catch`), missing or stale quotes,
  failed second reads, zero depth, unexpected sizes → `PAUSE`, never an unguarded swap.
- **Monotonic quotes.** `postCoinGeckoQuote` rejects an `observedAt` older than the stored one,
  so a replay cannot make a stale price look fresh. Only the `keeper` may post.
- **Role separation.** `owner` (policy/roles/adapter), `keeper` (CoinGecko quotes),
  `executor` (may call `rebalance`). `checkAndLog` is permissionless and moves no funds.
- **The guard never custodies funds.** It only approves a size; the vault's `ISwapAdapter`
  executes. `rebalance` executes the *approved* size, not the requested one.
- **Nonced audit trail.** Every `rebalance` / `checkAndLog` emits `DecisionLogged` with the
  requested & approved size, mark, CoinGecko price, divergence, slippage, core timestamp and reason.
- **Not audited.** Prototype code; do not put real funds behind it.

## Status & build-window plan

Done (pre-hackathon foundation, 2026-12-18):

- [x] Product design, decision policy, trust model
- [x] Solidity guard + math + mocks, 36 Foundry tests passing
- [x] JS mirror engine, adapters, recorded fixtures, 45 node tests passing
- [x] Scenario demo + live demo + zero-dependency dashboard
- [x] Provisional EL1Read interface + ABI encoder/reader (isolated seam)
- [x] English submission draft (`SUBMISSION.md`) and 3-minute video script

Remaining — to be done in the **build window (21 Jan – 4 Feb 2027)** so that the repo shows
build-window commits and submits before **4 Feb 23:59 ET**:

- [ ] **Swap in the official EL1Read ABI/address** from Kinetiq's quickstart; verify one
      read on Elysium testnet (`cast call`); record the address in `docs/DEPLOYMENT.md`
- [ ] **Deploy to Elysium testnet** (chain ID `99801`, RPC `https://testnet-rpc.elysium.kinetiq.xyz`,
      HYPE gas from the public faucet): `TideGuard` + a thin `ISwapAdapter` (vault/router);
      record deployment links + one example transaction
- [ ] **Wire the CoinGecko Analyst plan / MCP server** (via `COINGECKO_API_KEY`) and optionally
      enable Elysium on-chain pool data if CoinGecko indexes the network
- [ ] **Record the ≤3-minute demo video** (screen recording per `docs/DEMO_SCRIPT.md`; no person
      on camera required)
- [ ] **Register on TAIKAI** (registration closes 21 Jan 2027 05:00 UTC), submit the team-lead
      form, then submit the project: main track + **CoinGecko bounty**, linking the repo,
      deployment, example tx, demo video, and CoinGecko endpoint list
- [ ] Keep `README`/`SUBMISSION` accurate after each step

## References

- Elysium docs — HyperCore market data: <https://elysium.kinetiq.xyz/docs/hypercore-market-data>
- Elysium docs — Building on Elysium: <https://elysium.kinetiq.xyz/docs/building-on-elysium>
- Elysium docs — Connecting (chain IDs/RPC): <https://elysium.kinetiq.xyz/docs/connecting-to-elysium>
- Elysium docs — Contract addresses: <https://elysium.kinetiq.xyz/docs/contract-addresses>
- Hackathon page: <https://taikai.network/en/kinetiq/hackathons/ElysiumPrecompilesHackathon>
- Hackathon guide (hackathon.md): <https://storage.googleapis.com/taikai-storage/others/87e27e20-f955-11f1-b8a5-e33cb9dba678hackathon.md>
- CoinGecko API docs: <https://docs.coingecko.com/>

## Disclosures

- Fixtures are real API responses recorded 2026-12-18 01:21 UTC (HYPE `l2Book` top 20 levels
  per side; CoinGecko `/simple/price` + `/coins/hyperliquid`); the HyperCore orderbook is deep
  far beyond the top 20 levels, so fixture depth figures are a *slice* of the real book.
- Everything committed before the build window is a **pre-hackathon foundation**; per the
  hackathon guide this is disclosed and separated from build-window work.
- No registration, deployment, wallet, payment card, or external submission was performed
  in creating this repository.

## License

MIT © 2026 Changjin Jung. See [LICENSE](LICENSE).
