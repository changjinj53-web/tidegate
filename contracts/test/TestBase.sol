// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Minimal cheatcode surface so the test suite has no external dependencies
///      (no forge-std needed; `forge test` works on a fresh clone).
interface Vm {
    function prank(address) external;
    function warp(uint256) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertTrue(bool cond, string memory err) internal pure {
        require(cond, err);
    }

    function assertFalse(bool cond, string memory err) internal pure {
        require(!cond, err);
    }

    function assertEq(uint256 a, uint256 b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertEq(address a, address b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertEq(bool a, bool b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertEq(bytes32 a, bytes32 b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertApprox(uint256 a, uint256 b, uint256 maxDelta, string memory err) internal pure {
        uint256 diff = a >= b ? a - b : b - a;
        require(diff <= maxDelta, err);
    }
}
