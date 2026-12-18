// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardMath} from "../src/GuardMath.sol";
import {TestBase} from "./TestBase.sol";

contract GuardMathTest is TestBase {
    uint256 internal constant MARK = 62_9645e14; // 62.9645e18
    uint256 internal constant ONE_CENT_LOWER = 62_95e16; // 62.95e18

    function testDivergenceEqualIsZero() public pure {
        assertEq(GuardMath.divergenceBps(MARK, MARK), 0, "equal prices must give 0 bps");
    }

    function testDivergenceOneCentFloorsToOneBps() public pure {
        // 0.0145 / 62.9645 * 10000 = 2.30 → floor 2
        assertEq(GuardMath.divergenceBps(MARK, ONE_CENT_LOWER), 2, "expected 2 bps");
    }

    function testDivergenceTwoPercentUp() public pure {
        assertEq(GuardMath.divergenceBps(100e18, 102e18), 200, "2% up = 200 bps");
    }

    function testDivergenceTwoPercentDown() public pure {
        assertEq(GuardMath.divergenceBps(100e18, 98e18), 200, "2% down = 200 bps");
    }

    function callDivergence(uint256 referencePrice18, uint256 observedPrice18)
        external
        pure
        returns (uint256)
    {
        return GuardMath.divergenceBps(referencePrice18, observedPrice18);
    }

    function testDivergenceRejectsZeroReference() public {
        (bool ok,) = address(this)
            .call(abi.encodeWithSelector(this.callDivergence.selector, uint256(0), uint256(1e18)));
        assertFalse(ok, "zero reference must revert");
    }

    function testSizeCapIsShareOfDepth() public pure {
        assertEq(GuardMath.sizeCapUsd(143_668e18, 2500), 35_917e18, "25% of 143,668");
        assertEq(GuardMath.sizeCapUsd(100e18, 10_000), 100e18, "100% = full depth");
        assertEq(GuardMath.sizeCapUsd(100e18, 0), 0, "0% = zero");
    }

    function testIsStaleBothDirections() public pure {
        assertFalse(GuardMath.isStale(1_000, 1_000, 60), "same second not stale");
        assertFalse(GuardMath.isStale(1_000, 940, 60), "exactly 60 s not stale (boundary inclusive)");
        assertTrue(GuardMath.isStale(1_000, 939, 60), "61 s stale");
        assertTrue(GuardMath.isStale(1_000, 1_061, 60), "future stamp beyond bound is stale");
        assertFalse(GuardMath.isStale(1_000, 1_060, 60), "future stamp within bound tolerated");
    }

    function testAbsDiffAndMin() public pure {
        assertEq(GuardMath.absDiff(10, 3), 7, "absDiff high");
        assertEq(GuardMath.absDiff(3, 10), 7, "absDiff low");
        assertEq(GuardMath.min(4, 9), 4, "min a");
        assertEq(GuardMath.min(9, 4), 4, "min b");
    }
}
