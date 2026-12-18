// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IEL1Read} from "../interfaces/IEL1Read.sol";

/// @title MockEL1Read
/// @notice Test double for the EL1Read precompile. Stores one Snapshot and can either
///         return its slippage as configured (`linear == false`) or compute a simple
///         linear price-impact model `slippageBps18 = sizeUsd18 * impactPerDepth / depthUsd`
///         so the "REDUCE then re-read at the capped size" path is exercised.
contract MockEL1Read is IEL1Read {
    Snapshot internal _snap;
    bool public linear;
    uint256 public impactPerDepthBps18; // slippage at size == depth, 18 decimals
    bool public revertOnCall;
    bool public revertOnSmaller; // revert only when size differs from `configuredSize`

    uint256 public configuredSize;
    bool public hasConfiguredSize;

    function setSnapshot(Snapshot calldata s) external {
        _snap = s;
    }

    function setLinear(bool on, uint256 impactBps18) external {
        linear = on;
        impactPerDepthBps18 = impactBps18;
    }

    function setRevert(bool on) external {
        revertOnCall = on;
    }

    /// @notice Make snapshot() revert when called with any size other than `size`.
    function setRevertOtherSize(uint256 size) external {
        configuredSize = size;
        hasConfiguredSize = true;
        revertOnSmaller = true;
    }

    function clearRevertOtherSize() external {
        revertOnSmaller = false;
        hasConfiguredSize = false;
    }

    function snapshot(uint32, bool isBuy, uint256 sizeUsd18, uint32)
        external
        view
        returns (Snapshot memory s)
    {
        if (revertOnCall) revert("EL1Read: unavailable");

        s = _snap;
        if (linear) {
            uint256 depth = isBuy ? s.askDepthUsd18 : s.bidDepthUsd18;
            s.slippageBps18 = depth == 0 ? type(uint256).max : (sizeUsd18 * impactPerDepthBps18) / depth;
        }
        if (revertOnSmaller && sizeUsd18 != configuredSize) revert("EL1Read: momentary failure");
    }
}
