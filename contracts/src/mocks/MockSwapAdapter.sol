// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

/// @notice Test double for the vault's swap adapter: records the approved notional the
///         guard allowed through.
contract MockSwapAdapter is ISwapAdapter {
    uint256 public calls;
    bool public lastIsBuy;
    uint256 public lastSizeUsd18;
    uint256 public outAmount18 = 1e18;

    function setOutAmount(uint256 v) external {
        outAmount18 = v;
    }

    function execute(bool isBuy, uint256 sizeUsd18) external returns (uint256) {
        calls += 1;
        lastIsBuy = isBuy;
        lastSizeUsd18 = sizeUsd18;
        return outAmount18;
    }
}
