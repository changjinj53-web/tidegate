# Tidegate — Demo video script (≤ 3:00)

**Requirement:** a video no longer than three minutes, linked from the submission, showing the
project working. Screen recording + voice-over is enough; **no person on camera is required**
("No live presentation is required." — hackathon guide).

**Setup before recording (2 terminals, 1280×800 browser window, dark or light theme):**
```bash
# terminal 1
cd tidegate && npm run serve         # http://127.0.0.1:3000
# terminal 2 (optional b-roll)
cd tidegate && npm run demo
```

---

### 0:00 – 0:20 · Hook (dashboard on "Baseline — sell $25,000 HYPE", ALLOW state)

> "A vault rebalancing HYPE on Elysium trades against HyperCore's order books. Two things
> quietly drain it: a stale price, and liquidity that isn't there. Meet **Tidegate** — a
> rebalance guard that reads the live HyperCore book through Elysium's **EL1Read** precompile
> and cross-checks it with **CoinGecko**, before a single dollar moves."

### 0:20 – 0:45 · Problem → the guard (highlight the decision panel + metrics)

> "Here's a $25,000 sell. Tidegate reads the mark and the resting depth within 50 basis
> points straight from HyperCore, and an independent CoinGecko quote. Freshness, agreement,
> liquidity and slippage all fit the policy — so it says ALLOW at 0.3 basis points of
> expected slippage."

### 0:45 – 1:15 · Architecture (cut to a slide or `docs/ARCHITECTURE.md` / repo tree)

> "The whole guard is one contract. `evaluate()` pulls an `EL1Read` snapshot — mark,
> best bid and ask, depth inside ±50 bps, expected slippage for the size, and the HyperCore
> block timestamp that proves freshness. It compares that with a keeper-posted CoinGecko
> quote, enforces a 100-bps divergence limit, a $10M volume floor, a 25% depth cap and a
> 30-bps slippage budget — then allows, right-sizes, or pauses with a reason code. Every
> decision is emitted on-chain as `DecisionLogged`."

### 1:15 – 2:15 · Live dashboard scenarios (pick each from the dropdown, press *Evaluate*)

- **CoinGecko shock +2%** → badge red: `PAUSE · DIVERGENCE` (197.7 bps > 100 bps).
  > "Independent price jumps two percent away from the mark: paused. One venue alone could
  > be wrong — two agreeing is the gate."
- **Book liquidity dries up (10%)** → `REDUCE` to $3,592.
  > "Bid depth collapses to fourteen thousand dollars. Tidegate doesn't reject blindly — it
  > right-sizes the rebalance to a quarter of the resting depth and re-reads slippage at
  > that size."
- **Oversized request ($200,000)** → `REDUCE` to $35,917; next to it the **Unguarded full size**
  tile shows the book cannot fill the request at all (slippage if sent: "book cannot fill").
- (Build window) **Chaos Button run** — one click plays ALLOW → thin-depth REDUCE → divergence
  PAUSE → recovery ALLOW in ~90 seconds and ends on the `DecisionLogged` receipt with
  "estimated slippage saved vs unguarded: $X".
- **Stale EL1Read feed (120 s old)** → `PAUSE · STALE_EL1READ`; **Stale CoinGecko quote** →
  `PAUSE · STALE_COINGECKO`.
  > "Anything older than the freshness bound is treated as unknown — fail closed."

### 2:15 – 2:40 · Code & tests (cut to terminal)

```bash
npm test                       # 45 node tests, 45 pass
cd contracts && forge test     # 36 Foundry tests, 36 pass
```
> "Thirty-six Foundry tests and forty-four node tests cover the math, the allow, reduce and
> pause paths, and every fail-closed case — a reverting precompile, a failed re-read, a
> replayed quote."

### 2:40 – 3:00 · Close + build-window roadmap

> "CoinGecko gives the independent price and liquidity check; EL1Read gives the same-block
> book with provenance — together they make a rebalance that cannot leak value to stale
> prices or thin books. Next, in the build window: plug in the official EL1Read ABI, deploy
> to Elysium testnet, and show a live `snapshot` read next to this dashboard. Tidegate —
> gate the rebalance, not the user."

---

## Capture checklist

- [ ] Resolution ≥ 720p; total runtime **strictly under 3:00** (aim 2:45–2:55).
- [ ] Show the ALLOW → PAUSE(DIVERGENCE) → REDUCE(thin-book) sequence in one continuous take if possible.
- [ ] Include a visible `npm test` / `forge test` summary line.
- [ ] Upload to YouTube (public or unlisted) and paste the link into `SUBMISSION.md`.
- [ ] Do not show emails, keys, or TAIKAI login details.
- [ ] After the testnet deployment: add a 10-second clip of the `snapshot(...)` call output and a tx hash.
