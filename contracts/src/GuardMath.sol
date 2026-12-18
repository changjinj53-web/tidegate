// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title GuardMath
/// @notice Pure math shared by TideGuard. Mirrors src/math.mjs in the off-chain demo.
///         All prices/sizes are 18-decimal fixed point (1e18 = 1.0); bps are plain
///         integers unless the variable name ends in `18`.
library GuardMath {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant WAD = 1e18;

    function absDiff(uint256 a, uint256 b) internal pure returns (uint256) {
        unchecked {
            return a >= b ? a - b : b - a;
        }
    }

    function min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    /// @notice |observed − reference| / reference, in bps (rounded down).
    /// @dev    Matches divergenceBps() in src/math.mjs.
    function divergenceBps(uint256 referencePrice18, uint256 observedPrice18)
        internal
        pure
        returns (uint256)
    {
        require(referencePrice18 > 0, "GuardMath: reference price is 0");
        return (absDiff(referencePrice18, observedPrice18) * BPS) / referencePrice18;
    }

    /// @notice Largest notional allowed against `depthUsd18`, as maxBookShareBps of it.
    function sizeCapUsd(uint256 depthUsd18, uint256 maxBookShareBps) internal pure returns (uint256) {
        return (depthUsd18 * maxBookShareBps) / BPS;
    }

    /// @notice True when |now − stamp| exceeds maxAgeSeconds (both directions: a stamp
    ///         from the future is as untrustworthy as one from the past).
    function isStale(uint256 nowTs, uint256 stamp, uint256 maxAgeSeconds) internal pure returns (bool) {
        return absDiff(nowTs, stamp) > maxAgeSeconds;
    }
}
