// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractReactive} from "reactive-lib/base/AbstractReactive.sol";
import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";
import {ProbeCallback} from "./ProbeCallback.sol";

/// @title ProbeReactive
/// @notice Phase 0 probe RC (Reactive Lasna). Subscribes to `ProbeOrigin.Ping` and, from a single `react()`,
///         requests one callback per configured target (Unichain + Base) to answer: "does one react support
///         multiple callbacks?"
/// @dev Uses only the Omni API (`requestCallbackV_1_0`, `onlySystem`). Fund with lREACT at deploy time.
contract ProbeReactive is AbstractReactive, Ownable {
    /// @notice topic0 of `Ping(uint256,uint64)`.
    uint256 public constant PING_TOPIC0 = uint256(keccak256("Ping(uint256,uint64)"));

    /// @notice A callback destination.
    struct Target {
        uint256 chainId;
        address recipient;
    }

    /// @notice Origin chain id the RC is subscribed to.
    uint256 public immutable originChainId;
    /// @notice `ProbeOrigin` address on the origin chain.
    address public immutable origin;

    /// @notice Gas limit forwarded with each callback request.
    uint64 public callbackGasLimit = 300_000;

    Target[] internal _targets;

    /// @notice Thrown when a required address is zero.
    error ZeroAddress();

    /// @notice Emitted from `react()` before the callbacks are requested (Lasna-side timing point t1).
    event PingSeen(uint256 indexed id, uint256 originChainId, uint256 originBlock, uint64 at, uint256 callbacks);
    /// @notice Emitted when a target is added.
    event TargetAdded(uint256 indexed chainId, address indexed recipient);
    /// @notice Emitted when all targets are cleared.
    event TargetsCleared();
    /// @notice Emitted when the callback gas limit changes.
    event CallbackGasLimitSet(uint64 gasLimit);

    /// @param originChainId_ Chain id of the origin chain (84532 for Base Sepolia).
    /// @param origin_ `ProbeOrigin` address.
    constructor(uint256 originChainId_, address origin_) payable Ownable(msg.sender) {
        if (origin_ == address(0)) revert ZeroAddress();
        originChainId = originChainId_;
        origin = origin_;
        SYSTEM.subscribe(originChainId_, origin_, PING_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @notice Entry point called by the system contract for every matching `Ping` log.
    /// @param log_ The intercepted origin log.
    function react(LogRecord calldata log_) external onlySystem {
        if (log_.topic0 != PING_TOPIC0) return;
        if (log_.chainId != originChainId || log_.contractAddress != origin) return;

        uint256 id = log_.topic1;
        uint64 at = abi.decode(log_.data, (uint64));

        uint256 n = _targets.length;
        emit PingSeen(id, log_.chainId, log_.blockNumber, at, n);
        // First argument is reserved: the callback proxy replaces address(0) with this RC's address.
        bytes memory payload = abi.encodeWithSelector(ProbeCallback.pong.selector, address(0), id, at);
        // forge-lint: disable-start(calls-loop)
        // SYSTEM is the trusted Reactive system contract; one callback request per target is the point of this probe.
        for (uint256 i; i < n; ++i) {
            Target memory t = _targets[i];
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: t.chainId, recipient: t.recipient, gasLimit: callbackGasLimit, payload: payload
                })
            );
        }
        // forge-lint: disable-end(calls-loop)
    }

    /// @notice Adds a callback destination.
    function addTarget(uint256 chainId, address recipient) external onlyOwner {
        _targets.push(Target(chainId, recipient));
        emit TargetAdded(chainId, recipient);
    }

    /// @notice Removes all callback destinations (e.g. to fall back to a single callback per react).
    function clearTargets() external onlyOwner {
        delete _targets;
        emit TargetsCleared();
    }

    /// @notice Returns all configured targets.
    function targets() external view returns (Target[] memory) {
        return _targets;
    }

    /// @notice Sets the gas limit forwarded with each callback.
    function setCallbackGasLimit(uint64 gasLimit) external onlyOwner {
        callbackGasLimit = gasLimit;
        emit CallbackGasLimitSet(gasLimit);
    }

    /// @notice Pays any outstanding debt to the system contract from this contract's balance.
    function coverDebt() external onlyOwner {
        _coverDebt();
    }

    /// @notice Withdraws leftover lREACT.
    function withdrawNative(address payable to, uint256 amount) external onlyOwner {
        _pay(to, amount);
    }
}
