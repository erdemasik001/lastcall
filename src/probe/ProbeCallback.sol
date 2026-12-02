// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";

/// @title ProbeCallback
/// @notice Phase 0 probe: destination contract (Base Sepolia + Unichain Sepolia) receiving callbacks from `ProbeReactive`.
/// @dev Fund with native ETH at deploy time; the callback proxy charges this contract for each delivered callback.
contract ProbeCallback is AbstractCallback, Ownable {
    /// @notice Emitted when a callback arrives.
    /// @param id Probe id from the origin `Ping`.
    /// @param at Origin block timestamp carried through the RC.
    /// @param arrivedAt `block.timestamp` of the destination block.
    event Pong(uint256 indexed id, uint64 at, uint64 arrivedAt);

    /// @param callbackProxy The chain's Reactive callback proxy.
    /// @param rc Address of `ProbeReactive` on Lasna (the only allowed callback sender).
    constructor(IPayable callbackProxy, address rc) payable AbstractCallback(callbackProxy, rc) Ownable(msg.sender) {}

    /// @notice Callback entry point. The proxy overwrites `rc` with the real RC address.
    /// @param rc Injected by the callback proxy (payload reserves it as `address(0)`).
    /// @param id Probe id.
    /// @param at Origin block timestamp.
    function pong(address rc, uint256 id, uint64 at) external onlyServiceProvider onlyCallbackSender(rc) {
        // casting to uint64 is safe: timestamps fit in uint64 for ~584 billion years
        // forge-lint: disable-next-line(unsafe-typecast)
        emit Pong(id, at, uint64(block.timestamp));
    }

    /// @notice Pays any outstanding debt to the callback proxy from this contract's balance.
    function coverDebt() external onlyOwner {
        _coverDebt();
    }

    /// @notice Withdraws leftover native balance.
    /// @param to Recipient.
    /// @param amount Amount in wei.
    function withdrawNative(address payable to, uint256 amount) external onlyOwner {
        _pay(to, amount);
    }
}
