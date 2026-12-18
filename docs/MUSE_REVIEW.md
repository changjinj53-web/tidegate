# Muse.ai review — Tidegate (2026-12-18 10:33 KST)

Asked muse.ai (connected at changjinj53@gmail.com) for a short critique of the Tidegate
idea against the Elysium Precompiles Hackathon judging rubric (Delivery 40 · Design
rationale 25 · Usefulness 25 · Intuitiveness 10) and the CoinGecko bounty rubric
(integration depth 40 · product value 30 · Elysium onchain data 20 · execution/demo 10).

## What Muse said

1. **Biggest weakness: a "guard" where no real money moves.** A judge may see it as
   another risk dashboard. Show a closed loop — a test vault / keeper that receives
   `ALLOW / REDUCE / PAUSE` plus the max safe size and actually executes / right-sizes /
   stops the rebalance. Delivery (40%) hinges on this.
2. **Policy numbers may look arbitrary.** Justify 100 bps · 30 bps · 25% · 60 s / 300 s
   with a backtest or a sensitivity table ("why this threshold"). ±50 bps depth is
   exposed to spoofing / flash liquidity — a depth-persistence or consecutive-snapshot
   condition would raise the design score.
3. **CoinGecko as a mere comparison price is shallow for the bounty.** Turn price +
   24h volume into an asset-health grade that *dynamically adjusts* thresholds (e.g.
   volume collapse → automatically shrink allowed slippage). Make it so the product does
   not work without CoinGecko (integration depth 40%).
4. **Naming the trust boundary is a differentiator.** Say who puts the CoinGecko value
   on-chain and how signatures / timestamps / replay protection work. "Independent price
   freshness is part of the policy" is a strength.
5. **Wow feature: a "Chaos Button" demo.** ALLOW → cut depth → REDUCE with the reduced
   amount → inject CoinGecko divergence / staleness → PAUSE → recover → resume, in
   ~90 seconds. End on the `DecisionLogged` receipt and "estimated slippage saved
   versus always executing: $X" — remembered as a product that prevents losses.

## How Tidegate responds

| Advice | Status | Where |
|---|---|---|
| Closed loop with real funds movement | **Partial (build window)** — `TideGuard.rebalance()` already executes the *approved* size through `ISwapAdapter` (tested with `MockSwapAdapter`, 36 Foundry tests). Testnet deployment with a thin real adapter + one executed / one paused tx is the build-window item. | `contracts/src/TideGuard.sol`, `docs/ARCHITECTURE.md` §8 |
| Threshold justification | **Planned (build window)** — add a short sensitivity table over the recorded HYPE book (slippage vs size, divergence thresholds) and a note on how defaults were chosen; currently rationale is in `docs/ARCHITECTURE.md` §3. | `docs/ARCHITECTURE.md` §3 |
| Depth spoofing / flash liquidity | **Noted, planned** — add a consecutive-snapshot / depth-persistence rule (e.g. require the same depth across two blocks ≥ N ms apart) as a policy extension. Documented as a limitation today. | `docs/ARCHITECTURE.md` §6 |
| CoinGecko health grade → dynamic thresholds | **Planned** — today CoinGecko volume drives a hard `LOW_VOLUME` pause and divergence a `DIVERGENCE` pause; extend to grade-based tightening (volume collapse → reduce `maxSlippageBps`). | `SUBMISSION.md` CoinGecko section |
| Trust boundary spelled out | **Done** — keeper-only, monotonic `observedAt` (replay impossible), on-chain `CoinGeckoQuotePosted`, age bound; documented in `ARCHITECTURE.md` §4–§6 and `SUBMISSION.md`. | `contracts/src/TideGuard.sol`, `docs/ARCHITECTURE.md` §6 |
| "Chaos Button" + unguarded counterfactual | **Partly adopted now** — the dashboard already flips ALLOW → REDUCE → PAUSE across one-click scenarios; `evaluateGuard()` now also returns the **unguarded counterfactual** (`naiveSlippageBps`, `naiveFillable`) — what the full request would have paid against the same book — shown as a metric tile. A guided 90-second Chaos run + "$ saved vs unguarded" receipt line goes into `docs/DEMO_SCRIPT.md` for the build-window video. | `src/guard.mjs`, `web/index.html`, `docs/DEMO_SCRIPT.md` |
