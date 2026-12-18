# Tidegate — Submission draft

**Event:** [Elysium Precompiles Hackathon](https://taikai.network/en/kinetiq/hackathons/ElysiumPrecompilesHackathon) (Kinetiq · TAIKAI)
**Tracks entered:** Main track + CoinGecko sponsor bounty — *Best DeFi Protocol Powered by the Coingecko API*
**Status:** DRAFT — fields marked `[TO FILL]` are completed during the build window (21 Jan – 4 Feb 2027).

---

## Team

| Field | Value |
|---|---|
| Project name | **Tidegate** |
| Team name | `[TO FILL — e.g. Tidegate]` |
| Team lead | Changjin Jung — TAIKAI profile `[TO FILL]` — GitHub [@changjinj53-web](https://github.com/changjinj53-web) |
| Team members | Solo (1 of allowed 1–5) `[confirm]` |
| Contact | [TO FILL in TAIKAI team-lead form] (keep private; team-lead form only) |

---

## One-liner

**Tidegate** is a non-custodial rebalance guard for HYPE liquidity on Elysium: it reads the live HyperCore book through the chain-native **EL1Read** precompile and cross-checks an independent **CoinGecko** quote, so a vault rebalance only goes through when the price is fresh, two independent venues agree, and the book can actually absorb the size.

## Problem

A vault or prop-AMM rebalancing HYPE on Elysium trades into HyperCore's books. Two failure modes drain value silently:

1. **Stale or single-source price data** — an oracle lags, a keeper quote is replayed, and the vault trades at a price no book is honouring.
2. **Liquidity that isn't there** — the mark looks fine but resting depth within a few bps cannot absorb the clip, so the rebalance pays 40–80 bps of slippage.

Existing guardrails are either push oracles (update cost, lag, one source) or off-chain checks the transaction cannot enforce. Elysium's EL1Read precompile makes the live HyperCore state readable *inside the same transaction*, for ordinary call gas, with a HyperCore block timestamp attached.

## What we built

- **`TideGuard` (Solidity)** — an on-chain guard with a small risk policy: max divergence between the HyperCore mark and CoinGecko (100 bps), max slippage (30 bps), max share of resting depth (25%), freshness bounds (60 s EL1Read / 300 s CoinGecko), and a $10M CoinGecko 24h-volume floor. `evaluate()` returns **ALLOW / REDUCE / PAUSE** plus the evidence and a reason code; `rebalance()` executes only the *approved* size and emits `DecisionLogged` as an on-chain audit trace. Fail-closed everywhere: a reverting precompile, missing quote, stale stamp, or failed second read → `PAUSE`.
- **Off-chain mirror + dashboard (`src/`, `web/`)** — the same decision table in JavaScript, offline scenarios over recorded market data, a live mode (Hyperliquid Info API mirror of the same HyperCore book + CoinGecko), and a zero-dependency dashboard that shows the book, both prices, depth, expected slippage, and the decision in one screen. A "simulate market shock / thin book / stale feed" selector shows the guard flipping from ALLOW to PAUSE/REDUCE.
- **Tests** — 36 Foundry tests (math, allow/reduce/pause paths, fail-closed behaviour, role auth, policy bounds) and 45 `node:test` unit/integration tests (math vs. fixture, decision matrix, adapters with injected fetches, EL1Read ABI round-trip, live flow).

## How it works

```
rebalance request (isBuy, sizeUsd)
        │
        ▼
TideGuard.evaluate()
  1. EL1Read.snapshot(assetIndex, isBuy, sizeUsd, depthBandBps)
       → mark, best bid/ask, bid/ask depth ±50 bps, slippage for size, coreTimestamp, coreHeight
  2. freshness   |now − coreTimestamp| ≤ 60 s            else STALE_EL1READ
  3. CoinGecko   quote present & ≤ 300 s old             else MISSING_DATA / STALE_COINGECKO
  4. agreement   |CoinGecko − mark| / mark ≤ 100 bps     else DIVERGENCE
  5. liquidity   CoinGecko 24h volume ≥ $10M             else LOW_VOLUME
  6. depth       cap = depth × 25%                       else NO_DEPTH
  7. right-size  approved = min(requested, cap); re-read slippage at approved size
  8. slippage    ≤ 30 bps                                else SLIPPAGE
        │
        ▼
  ALLOW (full size) · REDUCE (approved = cap) · PAUSE (reason)
        │
        ▼  DecisionLogged(...)   →  ISwapAdapter.execute(isBuy, approvedSizeUsd)
```

## Integration — what each source contributes

### Elysium EL1Read precompile (main track)

- **Feature it powers:** the guard's *authoritative* market view — `snapshot(assetIndex, isBuy, sizeUsd, depthBandBps)` returns the HyperCore mark, best bid/ask, resting depth within ±50 bps, expected slippage for the size, and the HyperCore block timestamp/height the read was derived from. `assetIndex = 159` for HYPE.
- **How it changes the app's behaviour:** without EL1Read the guard could only act on pushed prices with no book depth and no provenance. With it, the guard (a) measures the *actual slippage* the book gives the approved size and right-sizes or pauses accordingly, (b) rejects any snapshot whose HyperCore timestamp is older than 60 s, and (c) does both inside the same transaction as the rebalance — no oracle push, no relay hop, no off-chain trust.
- **Evidence to include in the build window:** deployment on Elysium testnet (chain `99801`), one example transaction, and a read of `snapshot(...)` for HYPE showing the returned fields.
- **Docs:** <https://elysium.kinetiq.xyz/docs/hypercore-market-data>

> **Disclosure — provisional interface.** As of 2026-12-18 Kinetiq's docs describe EL1Read's capabilities but its official quickstart (address, exact ABI, gas limits — `/docs/el1read`) is not yet published; the precompile ships with the ArbOS upgrade ~4 weeks after mainnet. Tidegate therefore pins the minimal read surface we need in `contracts/src/interfaces/IEL1Read.sol` and `src/adapters/el1read.mjs` (selector `0x4e71ede5`), and clearly labels the live demo's Hyperliquid Info API feed as the off-chain *mirror* of the same HyperCore book. When the official ABI lands we swap only those two files; `TideGuard.sol` and all guard math stay unchanged.

### CoinGecko API (CoinGecko bounty)

| Endpoint | What Tidegate uses it for | Decision / feature it powers |
|---|---|---|
| `GET /simple/price?ids=hyperliquid&vs_currencies=usd` | independent spot price | **divergence check** — `|CoinGecko − HyperCore mark| / mark ≤ 100 bps`, else `PAUSE DIVERGENCE`; also refreshed every keeper cycle |
| `GET /coins/hyperliquid?market_data=true` | 24h volume, market cap, 24h change, `last_updated` | **liquidity floor** — 24h volume ≥ $10M, else `PAUSE LOW_VOLUME`; displayed in the dashboard next to the HyperCore mark |
| `GET /onchain/networks` + `/onchain/networks/{network}/pools` *(Analyst plan)* | discover Elysium as an on-chain network and list its pools | optional enrichment for the depth/liquidity panel; `findElysiumOnchainNetwork()` returns null when Elysium is not indexed (no silent fallback) |

- **Why CoinGecko matters:** a single venue can be stale or pushed. Cross-checking the HyperCore mark against an independent aggregator is the guard's second, independent line of defence — and CoinGecko also supplies the liquidity floor that protects against thin/illiquid assets. The CoinGecko quote is posted on-chain by the keeper (monotonic, keeper-only), so the divergence and volume checks are enforced *on-chain* by `TideGuard`, not merely displayed.
- **Deep integration, not a ticker:** the CoinGecko price gate can pause a pending rebalance outright, and together with EL1Read sets the final approved notional.
- **Hackathon Analyst plan / MCP server:** the adapter accepts `COINGECKO_API_KEY` + `COINGECKO_PLAN` (demo/pro/analyst headers) and speaks the same REST endpoints the MCP server wraps.

## Design rationale (why this design)

- **Two independent prices, one on-chain decision.** EL1Read gives freshest book-level truth; CoinGecko gives venue-independent agreement and liquidity. Either alone is gameable.
- **Fail-closed by construction.** `try/catch` around every precompile read; missing data → `PAUSE` with `MISSING_DATA`. A guard that defaults open is not a guard.
- **Right-size instead of reject.** When the request is too large for the book, the guard approves the largest size that fits (25% of resting depth) and re-reads slippage at that size. Vaults keep rebalancing, just smaller.
- **Bounded trust in time.** Every EL1Read response carries `coreTimestamp`; age beyond 60 s (either direction) is `STALE_EL1READ`. CoinGecko observations are monotonic on-chain, so a replay cannot refresh a stale quote.
- **A thin adapter seam.** The only provisional piece is the EL1Read interface; everything else (policy, decision math, tests, dashboard) is stable when the official ABI lands.
- **No custody.** The guard only approves a notional; the vault's `ISwapAdapter` executes. Roles are split: `owner` (policy/roles/adapter), `keeper` (CoinGecko quotes), `executor` (rebalance).

## Usefulness & go-to-market

- **Users:** Elysium liquidity vaults, prop-AMMs and treasury managers (and any Elysium DeFi app that rebalances through HyperCore books).
- **Go-to-market:** Tidegate ships as a drop-in guard contract (`evaluate` is a view; `rebalance` is a one-line swap of the vault's rebalance call) plus a keeper script. Revenue model: a small share of rebalance volume / a per-vault subscription, or bundled into a vault's performance fee; the guard's decision log is also an audit artifact.
- **Why now:** Elysium's EL1Read precompile has no oracle cost and no lag — the guard can be stricter than any push-oracle design at near-zero marginal cost.

## Intuitiveness

- The dashboard shows one screen: order book, mark vs. CoinGecko, divergence, slippage, depth, cap, ages, and a single **ALLOW / REDUCE / PAUSE** badge with the reason code and the approved size. A "scenario" picker replays healthy / shock / thin / stale markets so a judge can see the guard flip in two clicks.

## Pre-existing work vs. build-window work (required disclosure)

Per the hackathon guide ("Separate pre-existing work from what you completed during the build window"):

- **Pre-hackathon foundation (2026-12-18, this repo's first commit):** decision policy, math, `TideGuard.sol`, mocks and tests, JS mirror + adapters + dashboard, recorded fixtures, provisional EL1Read interface.
- **Build-window work (21 Jan – 4 Feb 2027) — `[TO COMPLETE]`:** official EL1Read ABI swap + live testnet read, Elysium testnet deployment (guard + swap adapter) and example tx, CoinGecko Analyst-plan wiring / on-chain pool enrichment, demo video, final submission.

## Submission checklist (hackathon guide)

| Item | Value |
|---|---|
| One project, lead + TAIKAI profile, contributor roles | Tidegate · Changjin Jung `[TAIKAI profile TO FILL]` · solo |
| Main track entered? | Yes |
| Sponsor bounty listed | **Coingecko — Best DeFi Protocol Powered by the Coingecko API** |
| User problem / what built / integration contribution | above |
| Pre-existing vs build-window separated | above |
| Working demo link | `[TO FILL — deployed dashboard / testnet app]` |
| Video (≤ 3 min) | `[TO FILL — YouTube unlisted/public link, script in docs/DEMO_SCRIPT.md]` |
| Network & deployment | Elysium testnet **chain ID 99801** (or mainnet 99901) `[TO FILL — addresses]` |
| Example transaction | `[TO FILL — tx hash]` |
| Evidence of how the precompile changes behaviour | `snapshot(...)` call output + a rebalance tx that passed/failed the guard `[TO FILL]` |
| Source repo + build-window commits | `https://github.com/changjinj53-web/tidegate` `[TO CREATE + PUSH]` |
| Bounty evidence | endpoint list above; working demo, ≤3 min video, short write-up = this document |
| Links tested signed out | `[TO DO before submit]` |
| Deadline | 4 Feb 2027 23:59 ET = 5 Feb 04:59 UTC |

## Judging-criteria alignment

- **Delivery (40%)** — the problem, the guard, the dashboard and the 3-minute demo make one point: rebalances stop leaking value to stale prices and thin books.
- **Design rationale (25%)** — two independent sources; fail-closed; right-sizing via depth cap; time-bounded trust; thin adapter seam for the provisional EL1Read ABI.
- **Usefulness (25%)** — clear user (Elysium vaults / prop-AMMs), drop-in integration, revenue path, audit artifact.
- **Intuitiveness (10%)** — one-screen dashboard, one badge with a reason code, scenario picker.

## Links

- Repo: `[TO FILL — https://github.com/changjinj53-web/tidegate]`
- Demo: `[TO FILL]`
- Video: `[TO FILL]`
- Elysium docs: <https://elysium.kinetiq.xyz/docs/hypercore-market-data>
- Hackathon: <https://taikai.network/en/kinetiq/hackathons/ElysiumPrecompilesHackathon>
