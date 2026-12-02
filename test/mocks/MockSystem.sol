// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";

/// @title MockSystem
/// @notice Test double for the Reactive system contract at 0x8888…8888.
/// @dev Install with `vm.etch(SYSTEM_ADDR, address(new MockSystem()).code)`. Etch copies runtime code only, so this
///      contract must not rely on constructor-initialised state. Records `subscribe` and `requestCallbackV_1_0` calls.
contract MockSystem {
    struct Subscription {
        address subscriber;
        uint256 chainId;
        address contractAddr;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
    }

    struct CallbackRequest {
        address requester;
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    Subscription[] internal _subs;
    CallbackRequest[] internal _callbacks;

    receive() external payable {}

    function subscribe(uint256 chainId_, address contract_, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        _subs.push(Subscription(msg.sender, chainId_, contract_, t0, t1, t2, t3));
    }

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external pure {}

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config_) external {
        _callbacks.push(
            CallbackRequest(msg.sender, config_.chainId, config_.recipient, config_.gasLimit, config_.payload)
        );
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    // --- assertions helpers ---

    function subscriptionCount() external view returns (uint256) {
        return _subs.length;
    }

    function subscription(uint256 i) external view returns (Subscription memory) {
        return _subs[i];
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 i) external view returns (CallbackRequest memory) {
        return _callbacks[i];
    }

    function reset() external {
        delete _subs;
        delete _callbacks;
    }
}
