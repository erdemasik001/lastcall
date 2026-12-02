// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title ProbeOrigin
/// @notice Phase 0 probe: origin-chain contract (Base Sepolia) that emits `Ping` for the probe reactive contract.
/// @dev `at` is carried in the event data because Reactive's `LogRecord` has no block timestamp.
contract ProbeOrigin is Ownable {
    /// @notice Emitted on every ping.
    /// @param id Caller-chosen probe id (indexed → topic1).
    /// @param at `block.timestamp` of the origin block.
    event Ping(uint256 indexed id, uint64 at);

    constructor() Ownable(msg.sender) {}

    /// @notice Emits a `Ping` event that the probe RC subscribes to.
    /// @param id Probe id used to correlate the origin event with the callbacks.
    function ping(uint256 id) external onlyOwner {
        // casting to uint64 is safe: timestamps fit in uint64 for ~584 billion years
        // forge-lint: disable-next-line(unsafe-typecast)
        emit Ping(id, uint64(block.timestamp));
    }
}
