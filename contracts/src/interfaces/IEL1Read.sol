// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IEL1Read
/// @notice Minimal read surface Tidegate needs from Elysium's chain-native HyperCore
///         market-data precompile ("EL1Read").
///
/// @dev    PROVISIONAL (2026-12-18). Kinetiq's docs describe EL1Read
///         (https://elysium.kinetiq.xyz/docs/hypercore-market-data) — live HyperCore
///         orderbooks, prices and computed aggregates such as depth within ±bps of
///         mid and expected slippage for a size, every response stamped with the
///         HyperCore block height and timestamp — but the official quickstart with
///         the address, exact ABI and gas limits (linked as /docs/el1read) is not
///         published yet. It is expected with the ArbOS upgrade that ships the
///         precompile (about four weeks after mainnet) and the hackathon build window
///         (opens 2027-01-21).
///
///         Tidegate isolates that uncertainty in this interface and in the JS
///         encoder (src/adapters/el1read.mjs): when the official ABI lands, only
///         those two change. TideGuard and GuardMath stay untouched.
interface IEL1Read {
    struct Snapshot {
        uint256 markPrice18; // USD per unit, 18 decimals (HyperCore mark)
        uint256 bestBid18;
        uint256 bestAsk18;
        uint256 bidDepthUsd18; // resting bid notional within `depthBandBps` of mid
        uint256 askDepthUsd18; // resting ask notional within `depthBandBps` of mid
        uint256 slippageBps18; // expected slippage (bps, 18 decimals) for `sizeUsd18`
        uint64 coreTimestamp; // HyperCore timestamp the read was derived from
        uint64 coreHeight; // HyperCore block height the read was derived from
    }

    /// @param assetIndex    HyperCore universe index (HYPE = 159 at recording time)
    /// @param isBuy         true = consume asks (buy base), false = consume bids
    /// @param sizeUsd18     notional of the proposed order in USD (18 decimals)
    /// @param depthBandBps  band around mid counted as resting depth (e.g. 50)
    function snapshot(uint32 assetIndex, bool isBuy, uint256 sizeUsd18, uint32 depthBandBps)
        external
        view
        returns (Snapshot memory);
}
