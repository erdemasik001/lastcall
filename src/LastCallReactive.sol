// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractReactive} from "reactive-lib/base/AbstractReactive.sol";
import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";
import {ILastCallMarket} from "./interfaces/ILastCallMarket.sol";

/// @title LastCallReactive
/// @notice Reactive contract on Lasna. Subscribes to `OutcomeOracle.Reported` on every configured chain and relays
///         each report (with its origin timestamp `at`) to the LastCallMarket on every OTHER chain.
/// @dev Omni API only. No dedupe here: markets are idempotent. No loop risk: only `Reported` is subscribed,
///      never the markets' own events.
contract LastCallReactive is AbstractReactive, Ownable {
    /// @notice topic0 of `Reported(bytes32,uint8,uint8,uint64)`.
    uint256 public constant REPORTED_TOPIC0 = uint256(keccak256("Reported(bytes32,uint8,uint8,uint64)"));

    /// @notice chainId → OutcomeOracle.
    mapping(uint256 => address) public oracleOf;
    /// @notice chainId → LastCallMarket.
    mapping(uint256 => address) public marketOf;
    /// @notice Configured chains, e.g. [84532, 1301].
    uint256[] public chains;
    /// @notice Gas limit forwarded with each callback.
    uint64 public callbackGasLimit = 300_000;
    /// @notice When true, `react()` relays nothing (M0 baseline).
    bool public paused;

    /// @notice Emitted once per callback request (Lasna-side timing point t1).
    event Relayed(
        bytes32 indexed marketId,
        uint8 indexed kind,
        uint256 originChainId,
        uint256 originBlock,
        uint256 targetChainId,
        uint64 at
    );
    event MarketSet(uint256 indexed chainId, address indexed market);
    event CallbackGasLimitSet(uint64 gasLimit);
    event PausedSet(bool paused);

    error ZeroAddress();
    error SameChain();
    error UnknownChain(uint256 chainId);

    /// @param chainA First chain id (e.g. 84532). @param oracleA Its OutcomeOracle.
    /// @param chainB Second chain id (e.g. 1301). @param oracleB Its OutcomeOracle.
    constructor(uint256 chainA, address oracleA, uint256 chainB, address oracleB) payable Ownable(msg.sender) {
        if (oracleA == address(0) || oracleB == address(0)) revert ZeroAddress();
        if (chainA == chainB) revert SameChain();
        _addChain(chainA, oracleA);
        _addChain(chainB, oracleB);
    }

    function _addChain(uint256 chainId, address oracle) internal {
        oracleOf[chainId] = oracle;
        chains.push(chainId);
        SYSTEM.subscribe(chainId, oracle, REPORTED_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @notice Entry point called by the system contract for every matching `Reported` log.
    /// @param log_ The intercepted origin log.
    function react(LogRecord calldata log_) external onlySystem {
        if (paused) return;
        if (log_.topic0 != REPORTED_TOPIC0) return;
        if (oracleOf[log_.chainId] != log_.contractAddress) return;

        bytes32 marketId = bytes32(log_.topic1);
        // topic2 is an ABI-encoded uint8 (`kind` is indexed), so the cast cannot truncate
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 kind = uint8(log_.topic2);
        (uint8 outcome, uint64 at) = abi.decode(log_.data, (uint8, uint64));

        // First argument is reserved: the callback proxy replaces address(0) with this RC's address.
        bytes memory payload = abi.encodeWithSelector(
            ILastCallMarket.applyRemote.selector, address(0), log_.chainId, marketId, kind, outcome, at
        );

        uint256 n = chains.length;
        uint256[] memory targets = new uint256[](n);
        uint256 count = 0;
        for (uint256 i; i < n; ++i) {
            uint256 target = chains[i];
            if (target == log_.chainId || marketOf[target] == address(0)) continue;
            targets[count++] = target;
            emit Relayed(marketId, kind, log_.chainId, log_.blockNumber, target, at);
        }
        // forge-lint: disable-start(calls-loop)
        for (uint256 i; i < count; ++i) {
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: targets[i], recipient: marketOf[targets[i]], gasLimit: callbackGasLimit, payload: payload
                })
            );
        }
        // forge-lint: disable-end(calls-loop)
    }

    /// @notice Sets the LastCallMarket for a configured chain.
    function setMarket(uint256 chainId, address market) external onlyOwner {
        if (oracleOf[chainId] == address(0)) revert UnknownChain(chainId);
        if (market == address(0)) revert ZeroAddress();
        marketOf[chainId] = market;
        emit MarketSet(chainId, market);
    }

    /// @notice Sets the gas limit forwarded with each callback.
    function setCallbackGasLimit(uint64 gasLimit) external onlyOwner {
        callbackGasLimit = gasLimit;
        emit CallbackGasLimitSet(gasLimit);
    }

    /// @notice Pauses / unpauses relaying (M0 baseline experiment).
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    /// @notice Pays any outstanding debt to the system contract from this contract's lREACT balance.
    function coverDebt() external onlyOwner {
        _coverDebt();
    }

    /// @notice Withdraws leftover lREACT.
    function withdrawNative(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        _pay(to, amount);
    }

    /// @notice Number of configured chains.
    function chainCount() external view returns (uint256) {
        return chains.length;
    }
}
