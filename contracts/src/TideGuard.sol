// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardMath} from "./GuardMath.sol";
import {IEL1Read} from "./interfaces/IEL1Read.sol";
import {ISwapAdapter} from "./interfaces/ISwapAdapter.sol";

/// @title TideGuard
/// @notice Non-custodial rebalance guard for HYPE liquidity on Elysium.
///
///         Before a vault rebalance can move funds, TideGuard reads the live HyperCore
///         book through Elysium's chain-native EL1Read precompile (mark, resting depth
///         within ±`depthBandBps` of mid, expected slippage for the size, freshness
///         stamp) and compares it with an independent CoinGecko quote posted by the
///         keeper. It either ALLOWs the requested size, REDUCEs it to the largest size
///         the book supports inside policy, or PAUSEs with a reason code. Every
///         evaluation is a Decision struct; executed rebalances emit DecisionLogged as
///         an on-chain audit trace.
///
///         Fail-closed: a reverting/unavailable precompile, missing or stale quote,
///         or failed second read all result in PAUSE, never in an unguarded swap.
contract TideGuard {
    using GuardMath for uint256;

    // ------------------------------------------------------------------ types

    enum Action {
        PAUSE,
        REDUCE,
        ALLOW
    }

    enum Reason {
        OK,
        INVALID_INPUT,
        STALE_EL1READ,
        STALE_COINGECKO,
        DIVERGENCE,
        LOW_VOLUME,
        NO_DEPTH,
        SLIPPAGE,
        MISSING_DATA
    }

    struct Policy {
        uint32 depthBandBps; // ± band around mid counted as resting depth (50)
        uint256 maxDivergenceBps; // max |CoinGecko − HyperCore mark| / mark (100 = 1%)
        uint256 maxSlippageBps; // max expected slippage on the approved notional (30)
        uint256 maxBookShareBps; // max share of resting depth one rebalance may take (2500 = 25%)
        uint32 maxEl1AgeSeconds; // max age of the EL1Read snapshot (60)
        uint32 maxCgAgeSeconds; // max age of the CoinGecko quote (300)
        uint256 minCgVolumeUsd18; // min CoinGecko 24h volume (10_000_000e18)
    }

    struct CoinGeckoQuote {
        uint256 price18;
        uint256 volume24hUsd18;
        uint64 observedAt;
        bool set;
    }

    struct Decision {
        Action action;
        Reason reason;
        bool isBuy;
        uint256 requestedSizeUsd18;
        uint256 approvedSizeUsd18;
        uint256 markPrice18;
        uint256 cgPrice18;
        uint256 divergenceBps;
        uint256 slippageBps; // plain bps (18-decimal source divided by 1e18)
        uint256 depthUsd18;
        uint256 capSizeUsd18;
        uint64 coreTimestamp;
        uint64 coreHeight;
    }

    // ----------------------------------------------------------------- errors

    error NotOwner();
    error NotKeeper();
    error NotExecutor();
    error PausedByGuard(Reason reason);
    error BadQuote();
    error ZeroAddress();
    error BadPolicy();

    // ----------------------------------------------------------------- events

    event DecisionLogged(
        uint32 indexed assetIndex,
        bool isBuy,
        Action action,
        Reason reason,
        uint256 requestedSizeUsd18,
        uint256 approvedSizeUsd18,
        uint256 markPrice18,
        uint256 cgPrice18,
        uint256 divergenceBps,
        uint256 slippageBps,
        uint64 coreTimestamp
    );
    event CoinGeckoQuotePosted(
        uint256 price18, uint256 volume24hUsd18, uint64 observedAt, address indexed keeper
    );
    event PolicyUpdated(Policy policy);
    event RolesUpdated(address keeper, address executor);
    event SwapAdapterUpdated(address adapter);
    event RebalanceExecuted(bool isBuy, uint256 sizeUsd18, uint256 outAmount18, Action action);

    // ------------------------------------------------------------------ state

    address public owner;
    address public keeper;
    address public executor;

    /// @notice HyperCore universe index of the asset the guard protects (HYPE = 159).
    uint32 public immutable assetIndex;
    /// @notice Elysium's EL1Read precompile (or its adapter/mock).
    IEL1Read public immutable el1Read;

    ISwapAdapter public swapAdapter;
    Policy public policy;
    CoinGeckoQuote public cgQuote;

    // ------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper();
        _;
    }

    modifier onlyExecutor() {
        if (msg.sender != executor) revert NotExecutor();
        _;
    }

    // ----------------------------------------------------------- constructor

    constructor(
        address el1Read_,
        uint32 assetIndex_,
        Policy memory policy_,
        address owner_,
        address keeper_,
        address executor_
    ) {
        if (el1Read_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        if (policy_.maxBookShareBps > GuardMath.BPS) revert BadPolicy();

        el1Read = IEL1Read(el1Read_);
        assetIndex = assetIndex_;
        policy = policy_;
        owner = owner_;
        keeper = keeper_;
        executor = executor_;

        emit PolicyUpdated(policy_);
        emit RolesUpdated(keeper_, executor_);
    }

    // ------------------------------------------------------------- governance

    function setPolicy(Policy calldata next) external onlyOwner {
        if (next.maxBookShareBps > GuardMath.BPS) revert BadPolicy();
        policy = next;
        emit PolicyUpdated(next);
    }

    function setRoles(address keeper_, address executor_) external onlyOwner {
        keeper = keeper_;
        executor = executor_;
        emit RolesUpdated(keeper_, executor_);
    }

    function setSwapAdapter(address adapter) external onlyOwner {
        swapAdapter = ISwapAdapter(adapter);
        emit SwapAdapterUpdated(adapter);
    }

    // --------------------------------------------------------- keeper oracles

    /// @notice Post a fresh independent CoinGecko quote.
    /// @dev    Monotonic: an observation older than the stored one is rejected so a
    ///         replay cannot make a stale price look fresh.
    function postCoinGeckoQuote(uint256 price18, uint256 volume24hUsd18, uint64 observedAt)
        external
        onlyKeeper
    {
        if (price18 == 0) revert BadQuote();
        if (cgQuote.set && observedAt < cgQuote.observedAt) revert BadQuote();
        cgQuote = CoinGeckoQuote({
            price18: price18, volume24hUsd18: volume24hUsd18, observedAt: observedAt, set: true
        });
        emit CoinGeckoQuotePosted(price18, volume24hUsd18, observedAt, msg.sender);
    }

    // ------------------------------------------------------------ evaluation

    /// @notice Decide what to do with a proposed rebalance of `sizeUsd18`, as of `nowTs`.
    /// @return d Decision (action, reason, approved size, evidence fields)
    function evaluate(bool isBuy, uint256 sizeUsd18, uint256 nowTs) public view returns (Decision memory d) {
        d.isBuy = isBuy;
        d.requestedSizeUsd18 = sizeUsd18;

        if (sizeUsd18 == 0) {
            d.reason = Reason.INVALID_INPUT;
            return d;
        }

        // 1. Live HyperCore state through EL1Read. Fail closed if it reverts.
        IEL1Read.Snapshot memory snap;
        try el1Read.snapshot(assetIndex, isBuy, sizeUsd18, policy.depthBandBps) returns (
            IEL1Read.Snapshot memory s
        ) {
            snap = s;
        } catch {
            d.reason = Reason.MISSING_DATA;
            return d;
        }

        d.markPrice18 = snap.markPrice18;
        d.coreTimestamp = snap.coreTimestamp;
        d.coreHeight = snap.coreHeight;
        if (snap.markPrice18 == 0) {
            d.reason = Reason.MISSING_DATA;
            return d;
        }

        // 2. Freshness — every EL1Read response is stamped with its HyperCore time.
        if (GuardMath.isStale(nowTs, snap.coreTimestamp, policy.maxEl1AgeSeconds)) {
            d.reason = Reason.STALE_EL1READ;
            return d;
        }

        // 3. Independent CoinGecko quote: present and fresh.
        if (!cgQuote.set) {
            d.reason = Reason.MISSING_DATA;
            return d;
        }
        d.cgPrice18 = cgQuote.price18;
        if (GuardMath.isStale(nowTs, cgQuote.observedAt, policy.maxCgAgeSeconds)) {
            d.reason = Reason.STALE_COINGECKO;
            return d;
        }

        // 4. Independent price check.
        d.divergenceBps = GuardMath.divergenceBps(snap.markPrice18, cgQuote.price18);
        if (d.divergenceBps > policy.maxDivergenceBps) {
            d.reason = Reason.DIVERGENCE;
            return d;
        }

        // 5. CoinGecko liquidity sanity check.
        if (cgQuote.volume24hUsd18 < policy.minCgVolumeUsd18) {
            d.reason = Reason.LOW_VOLUME;
            return d;
        }

        // 6. Resting depth on the side the trade consumes.
        uint256 depth = isBuy ? snap.askDepthUsd18 : snap.bidDepthUsd18;
        d.depthUsd18 = depth;
        uint256 cap = GuardMath.sizeCapUsd(depth, policy.maxBookShareBps);
        d.capSizeUsd18 = cap;
        if (depth == 0 || cap == 0) {
            d.reason = Reason.NO_DEPTH;
            return d;
        }

        // 7. Size the trade: requested, or right-sized to the depth cap.
        uint256 approved = GuardMath.min(sizeUsd18, cap);
        uint256 slippageBps18 = snap.slippageBps18;
        if (approved < sizeUsd18) {
            try el1Read.snapshot(assetIndex, isBuy, approved, policy.depthBandBps) returns (
                IEL1Read.Snapshot memory s2
            ) {
                slippageBps18 = s2.slippageBps18;
            } catch {
                d.reason = Reason.MISSING_DATA;
                return d;
            }
        }

        // 8. The slippage the book actually gives us must fit the policy budget.
        d.slippageBps = slippageBps18 / GuardMath.WAD;
        if (slippageBps18 > policy.maxSlippageBps * GuardMath.WAD) {
            d.reason = Reason.SLIPPAGE;
            return d;
        }

        d.approvedSizeUsd18 = approved;
        d.action = approved < sizeUsd18 ? Action.REDUCE : Action.ALLOW;
        d.reason = Reason.OK;
        return d;
    }

    /// @notice Evaluate at the current block time and emit the DecisionLogged trace.
    ///         Callable by anyone (e.g. a keeper or the dashboard) without moving funds.
    function checkAndLog(bool isBuy, uint256 sizeUsd18) external returns (Decision memory d) {
        d = evaluate(isBuy, sizeUsd18, block.timestamp);
        _emit(d);
        return d;
    }

    /// @notice Execute a rebalance through the swap adapter, but only at the size the
    ///         guard approves at the current block time.
    function rebalance(bool isBuy, uint256 sizeUsd18) external onlyExecutor returns (uint256 outAmount18) {
        Decision memory d = evaluate(isBuy, sizeUsd18, block.timestamp);
        if (d.action == Action.PAUSE) revert PausedByGuard(d.reason);
        if (address(swapAdapter) == address(0)) revert ZeroAddress();

        outAmount18 = swapAdapter.execute(isBuy, d.approvedSizeUsd18);

        _emit(d);
        emit RebalanceExecuted(isBuy, d.approvedSizeUsd18, outAmount18, d.action);
    }

    // --------------------------------------------------------------- internal

    function _emit(Decision memory d) private {
        emit DecisionLogged(
            assetIndex,
            d.isBuy,
            d.action,
            d.reason,
            d.requestedSizeUsd18,
            d.approvedSizeUsd18,
            d.markPrice18,
            d.cgPrice18,
            d.divergenceBps,
            d.slippageBps,
            d.coreTimestamp
        );
    }
}
