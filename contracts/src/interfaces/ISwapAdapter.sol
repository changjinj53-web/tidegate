// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ISwapAdapter
/// @notice The only thing TideGuard needs from whatever actually moves the funds: a
///         swap of the approved notional on Elysium. In the demo this is a mock; in
///         production it is the vault's rebalance router / pool adapter.
interface ISwapAdapter {
    /// @param isBuy     true = spend USD for HYPE; false = sell HYPE for USD
    /// @param sizeUsd18 approved notional in USD (18 decimals)
    /// @return outAmount18 received amount (18 decimals) reported by the adapter
    function execute(bool isBuy, uint256 sizeUsd18) external returns (uint256 outAmount18);
}
