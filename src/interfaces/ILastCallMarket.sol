// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @dev Report kinds (shared by OutcomeOracle, LastCallMarket and LastCallReactive).
uint8 constant KIND_SUSPEND = 1;
uint8 constant KIND_RESOLVE = 2;

/// @dev Outcomes.
uint8 constant OUTCOME_NO = 0;
uint8 constant OUTCOME_YES = 1;
uint8 constant OUTCOME_INVALID = 2;

/// @title ILastCallMarket
/// @notice Entry points used by the home-chain oracle (`applyLocal`) and by the Reactive callback proxy
///         (`applyRemote`) to close a market.
interface ILastCallMarket {
    /// @notice Applies a report on the market's home chain. Only callable by the local OutcomeOracle.
    /// @param marketId Market id.
    /// @param kind `KIND_SUSPEND` or `KIND_RESOLVE`.
    /// @param outcome Outcome (ignored for suspend).
    /// @param at Origin block timestamp of the report.
    function applyLocal(bytes32 marketId, uint8 kind, uint8 outcome, uint64 at) external;

    /// @notice Applies a report relayed by the LastCall reactive contract on a mirror chain.
    /// @param rc Injected by the callback proxy (reserved as `address(0)` in the payload).
    /// @param originChainId Chain id the `Reported` event was emitted on.
    /// @param marketId Market id.
    /// @param kind `KIND_SUSPEND` or `KIND_RESOLVE`.
    /// @param outcome Outcome (ignored for suspend).
    /// @param at Origin block timestamp of the report.
    function applyRemote(address rc, uint256 originChainId, bytes32 marketId, uint8 kind, uint8 outcome, uint64 at)
        external;
}
