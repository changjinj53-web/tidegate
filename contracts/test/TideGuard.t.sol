// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TideGuard} from "../src/TideGuard.sol";
import {IEL1Read} from "../src/interfaces/IEL1Read.sol";
import {MockEL1Read} from "../src/mocks/MockEL1Read.sol";
import {MockSwapAdapter} from "../src/mocks/MockSwapAdapter.sol";
import {TestBase} from "./TestBase.sol";

contract TideGuardTest is TestBase {
    uint256 internal constant MARK = 62_9645e14; // 62.9645e18
    uint256 internal constant CG_OK = 62_95e16; // 62.95e18
    uint256 internal constant BID_DEPTH = 143_668e18;
    uint256 internal constant ASK_DEPTH = 35_967e18;
    uint256 internal constant SLIP_OK = 3e17; // 0.3 bps, 18 decimals
    uint256 internal constant VOL = 853_000_000e18;
    uint64 internal constant TS = 1_800_000_000;

    address internal constant OWNER = address(0xA11CE);
    address internal constant KEEPER = address(0xB0B);
    address internal constant EXECUTOR = address(0xE7EC);
    address internal constant RANDO = address(0x1234);

    MockEL1Read internal el1;
    TideGuard internal guard;
    MockSwapAdapter internal adapter;

    function setUp() public {
        el1 = new MockEL1Read();
        adapter = new MockSwapAdapter();
        guard = _newGuard(address(el1));
        vm.prank(OWNER);
        guard.setSwapAdapter(address(adapter));
        vm.warp(TS);
        _setSnapshot(MARK, BID_DEPTH, ASK_DEPTH, SLIP_OK, TS);
        _postQuote(CG_OK, VOL, TS);
    }

    // ---------------------------------------------------------------- helpers

    function _policy() internal pure returns (TideGuard.Policy memory) {
        return TideGuard.Policy({
            depthBandBps: 50,
            maxDivergenceBps: 100,
            maxSlippageBps: 30,
            maxBookShareBps: 2500,
            maxEl1AgeSeconds: 60,
            maxCgAgeSeconds: 300,
            minCgVolumeUsd18: 10_000_000e18
        });
    }

    function _newGuard(address el1Read_) internal returns (TideGuard) {
        return new TideGuard(el1Read_, 159, _policy(), OWNER, KEEPER, EXECUTOR);
    }

    function _snap(uint256 mark, uint256 bidDepth, uint256 askDepth, uint256 slipBps18, uint64 ts)
        internal
        pure
        returns (IEL1Read.Snapshot memory)
    {
        return IEL1Read.Snapshot({
            markPrice18: mark,
            bestBid18: mark - 1e14,
            bestAsk18: mark + 1e14,
            bidDepthUsd18: bidDepth,
            askDepthUsd18: askDepth,
            slippageBps18: slipBps18,
            coreTimestamp: ts,
            coreHeight: 123_456_789
        });
    }

    function _setSnapshot(uint256 mark, uint256 bidDepth, uint256 askDepth, uint256 slipBps18, uint64 ts)
        internal
    {
        el1.setSnapshot(_snap(mark, bidDepth, askDepth, slipBps18, ts));
    }

    function _postQuote(uint256 price18, uint256 volumeUsd18, uint64 observedAt) internal {
        vm.prank(KEEPER);
        guard.postCoinGeckoQuote(price18, volumeUsd18, observedAt);
    }

    function _isAction(TideGuard.Decision memory d, TideGuard.Action a) internal pure returns (bool) {
        return uint256(d.action) == uint256(a);
    }

    function _isReason(TideGuard.Decision memory d, TideGuard.Reason r) internal pure returns (bool) {
        return uint256(d.reason) == uint256(r);
    }

    // ------------------------------------------------------------ happy paths

    function testBaselineAllowSell() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.ALLOW), "baseline sell must ALLOW");
        assertTrue(_isReason(d, TideGuard.Reason.OK), "reason OK");
        assertEq(d.approvedSizeUsd18, 25_000e18, "approved full size");
        assertEq(d.depthUsd18, BID_DEPTH, "bid depth");
        assertEq(d.capSizeUsd18, 35_917e18, "25% of bid depth");
        assertTrue(d.divergenceBps <= 3, "CoinGecko within a few bps of mark");
        assertEq(d.slippageBps, 0, "0.3 bps floors to 0");
        assertEq(uint256(d.coreTimestamp), uint256(TS), "stamp carried through");
    }

    function testBaselineAllowBuy() public view {
        TideGuard.Decision memory d = guard.evaluate(true, 5_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.ALLOW), "small buy must ALLOW");
        assertEq(d.approvedSizeUsd18, 5_000e18, "approved");
        assertEq(d.depthUsd18, ASK_DEPTH, "ask depth used for buys");
    }

    function testBuyAboveAskCapReduces() public view {
        // ask depth $35,967 → cap $8,991.75; a $25k buy is right-sized
        TideGuard.Decision memory d = guard.evaluate(true, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.REDUCE), "buy above cap is REDUCE");
        assertEq(d.approvedSizeUsd18, 35_967e18 / 4, "25% of ask depth");
    }

    // --------------------------------------------------------------- pausing

    function testDivergencePauses() public {
        _postQuote((MARK * 102) / 100, VOL, TS); // +2% vs mark
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "divergence must PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.DIVERGENCE), "reason DIVERGENCE");
        assertEq(d.approvedSizeUsd18, 0, "nothing approved");
        assertTrue(d.divergenceBps > 100, "divergence above 100 bps");
    }

    function testStaleEl1ReadPausesAt61Seconds() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, uint256(TS) + 61);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "61 s old snapshot must PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.STALE_EL1READ), "reason STALE_EL1READ");
    }

    function testEl1ReadBoundary60SecondsAllows() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, uint256(TS) + 60);
        assertTrue(_isAction(d, TideGuard.Action.ALLOW), "exactly 60 s is within bound");
    }

    function testFutureStampedEl1ReadPauses() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, uint256(TS) - 61);
        assertTrue(_isReason(d, TideGuard.Reason.STALE_EL1READ), "future stamp beyond skew is stale");
    }

    function testStaleCoinGeckoPauses() public {
        _setSnapshot(MARK, BID_DEPTH, ASK_DEPTH, SLIP_OK, uint64(uint256(TS) + 301));
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, uint256(TS) + 301);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "stale CoinGecko must PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.STALE_COINGECKO), "reason STALE_COINGECKO");
    }

    function testLowCoinGeckoVolumePauses() public {
        _postQuote(CG_OK, 1_000_000e18, TS);
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isReason(d, TideGuard.Reason.LOW_VOLUME), "reason LOW_VOLUME");
    }

    function testNoDepthPauses() public {
        _setSnapshot(MARK, 0, ASK_DEPTH, SLIP_OK, TS);
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isReason(d, TideGuard.Reason.NO_DEPTH), "reason NO_DEPTH");
    }

    function testZeroSizePauses() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 0, TS);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "zero size PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.INVALID_INPUT), "reason INVALID_INPUT");
    }

    function testMissingQuotePauses() public {
        TideGuard fresh = _newGuard(address(el1));
        TideGuard.Decision memory d = fresh.evaluate(false, 25_000e18, TS);
        assertTrue(_isReason(d, TideGuard.Reason.MISSING_DATA), "no CoinGecko quote = MISSING_DATA");
    }

    function testPrecompileRevertFailsClosed() public {
        el1.setRevert(true);
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "reverting precompile must PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.MISSING_DATA), "reason MISSING_DATA");
    }

    function testSecondReadFailureFailsClosed() public {
        _setSnapshot(MARK, 14_367e18, 3_597e18, SLIP_OK, TS);
        el1.setRevertOtherSize(25_000e18); // first read (25k) succeeds, re-read at cap fails
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "failed second read must PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.MISSING_DATA), "reason MISSING_DATA");
    }

    // ----------------------------------------------------------- reduce paths

    function testThinBookReducesToCap() public {
        _setSnapshot(MARK, 14_367e18, 3_597e18, 0, TS);
        el1.setLinear(true, 2e18); // 2 bps at size == depth
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.REDUCE), "thin book REDUCE");
        assertEq(d.approvedSizeUsd18, 14_367e18 / 4, "approved = 25% of thin bid depth");
        assertEq(d.capSizeUsd18, 14_367e18 / 4, "cap reported");
        // slippage at the capped size = 2 bps * (cap/depth) = 0.5 bps → floor 0
        assertTrue(d.slippageBps <= 1, "re-read at capped size keeps slippage tiny");
    }

    function testOversizedReducesToCap() public view {
        TideGuard.Decision memory d = guard.evaluate(false, 200_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.REDUCE), "oversized REDUCE");
        assertEq(d.approvedSizeUsd18, 35_917e18, "approved = 25% of bid depth");
        assertEq(d.requestedSizeUsd18, 200_000e18, "requested kept for the trace");
    }

    function testSlippageOverBudgetPauses() public {
        _setSnapshot(MARK, BID_DEPTH, ASK_DEPTH, 40e18, TS); // 40 bps > 30 bps
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isAction(d, TideGuard.Action.PAUSE), "slippage over budget PAUSE");
        assertTrue(_isReason(d, TideGuard.Reason.SLIPPAGE), "reason SLIPPAGE");
        assertEq(d.slippageBps, 40, "measured slippage in decision");
    }

    function testCapSlippageStillTooHighPauses() public {
        _setSnapshot(MARK, 14_367e18, 3_597e18, 0, TS);
        el1.setLinear(true, 200e18); // 200 bps at size == depth → 50 bps at 25% cap
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isReason(d, TideGuard.Reason.SLIPPAGE), "reduced size still over slippage budget");
    }

    // ------------------------------------------------------------- quote auth

    function testOnlyKeeperCanPostQuote() public {
        vm.prank(RANDO);
        (bool ok,) = address(guard)
            .call(abi.encodeWithSignature("postCoinGeckoQuote(uint256,uint256,uint64)", CG_OK, VOL, TS));
        assertFalse(ok, "non-keeper must revert");
    }

    function testQuoteMustBeMonotonic() public {
        vm.prank(KEEPER);
        (bool ok,) = address(guard)
            .call(
                abi.encodeWithSignature(
                    "postCoinGeckoQuote(uint256,uint256,uint64)", CG_OK, VOL, uint64(TS - 1)
                )
            );
        assertFalse(ok, "older observation must revert");
    }

    function testZeroPriceQuoteReverts() public {
        vm.prank(KEEPER);
        (bool ok,) = address(guard)
            .call(abi.encodeWithSignature("postCoinGeckoQuote(uint256,uint256,uint64)", uint256(0), VOL, TS));
        assertFalse(ok, "zero price quote must revert");
    }

    // -------------------------------------------------------------- execution

    function testRebalanceExecutesApprovedSize() public {
        vm.prank(EXECUTOR);
        uint256 out = guard.rebalance(false, 200_000e18);
        assertEq(adapter.calls(), 1, "adapter called once");
        assertEq(adapter.lastSizeUsd18(), 35_917e18, "adapter received the approved size, not the request");
        assertEq(adapter.lastIsBuy(), false, "sell direction forwarded");
        assertEq(out, 1e18, "out amount returned");
    }

    function testRebalancePausedReverts() public {
        _postQuote((MARK * 102) / 100, VOL, TS);
        vm.prank(EXECUTOR);
        (bool ok,) =
            address(guard).call(abi.encodeWithSignature("rebalance(bool,uint256)", false, uint256(25_000e18)));
        assertFalse(ok, "paused rebalance must revert");
        assertEq(adapter.calls(), 0, "adapter never called");
    }

    function testRebalanceOnlyExecutor() public {
        vm.prank(RANDO);
        (bool ok,) =
            address(guard).call(abi.encodeWithSignature("rebalance(bool,uint256)", false, uint256(25_000e18)));
        assertFalse(ok, "non-executor must revert");
    }

    function testCheckAndLogIsCallableByAnyone() public {
        vm.prank(RANDO);
        TideGuard.Decision memory d = guard.checkAndLog(false, 25_000e18);
        assertTrue(_isAction(d, TideGuard.Action.ALLOW), "checkAndLog returns the decision");
    }

    // ------------------------------------------------------------- governance

    function testSetPolicyOnlyOwner() public {
        vm.prank(RANDO);
        (bool ok,) = address(guard).call(abi.encodeWithSelector(TideGuard.setPolicy.selector, _policy()));
        assertFalse(ok, "non-owner must revert");
    }

    function testSetPolicyRejectsShareAbove100Percent() public {
        TideGuard.Policy memory bad = _policy();
        bad.maxBookShareBps = 10_001;
        vm.prank(OWNER);
        (bool ok,) = address(guard).call(abi.encodeWithSelector(TideGuard.setPolicy.selector, bad));
        assertFalse(ok, "maxBookShareBps > 100% must revert");
    }

    function testOwnerCanTightenPolicy() public {
        TideGuard.Policy memory p = _policy();
        p.maxDivergenceBps = 1; // tighter than the ~2 bps fixture divergence
        vm.prank(OWNER);
        guard.setPolicy(p);
        TideGuard.Decision memory d = guard.evaluate(false, 25_000e18, TS);
        assertTrue(_isReason(d, TideGuard.Reason.DIVERGENCE), "tighter policy takes effect");
    }
}
