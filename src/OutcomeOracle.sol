// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ILastCallMarket, KIND_SUSPEND, KIND_RESOLVE, OUTCOME_INVALID} from "./interfaces/ILastCallMarket.sol";

/// @title OutcomeOracle
/// @notice Canonical source of truth for market outcomes on a home chain. A report closes the local market in the
///         same transaction (stale window 0) and emits `Reported`, which the LastCall reactive contract relays to
///         every mirror chain.
/// @dev Mock oracle with a single trusted reporter; swappable for UMA / Chainlink in production.
contract OutcomeOracle is Ownable {
    /// @notice Last report stored per (market, kind) for the rebroadcast retry path.
    struct Report {
        uint8 outcome;
        uint64 at;
    }

    /// @notice Emitted for every report. topic1 = marketId, topic2 = kind, data = abi.encode(outcome, at).
    event Reported(bytes32 indexed marketId, uint8 indexed kind, uint8 outcome, uint64 at);
    /// @notice Emitted once when the local market is wired.
    event MarketSet(address indexed market);
    /// @notice Emitted when the reporter changes.
    event ReporterSet(address indexed reporter);

    error NotReporter(address caller);
    error MarketAlreadySet();
    error MarketNotSet();
    error ZeroAddress();
    error InvalidOutcome(uint8 outcome);
    error AlreadyReported(bytes32 marketId, uint8 kind);
    error NoReport(bytes32 marketId, uint8 kind);

    /// @notice The local LastCallMarket (set exactly once).
    ILastCallMarket public market;
    /// @notice Address allowed to report.
    address public reporter;
    /// @notice reports[marketId][kind].
    mapping(bytes32 => mapping(uint8 => Report)) public reports;

    modifier onlyReporter() {
        if (msg.sender != reporter) revert NotReporter(msg.sender);
        _;
    }

    /// @param reporter_ Initial reporter.
    constructor(address reporter_) Ownable(msg.sender) {
        if (reporter_ == address(0)) revert ZeroAddress();
        reporter = reporter_;
        emit ReporterSet(reporter_);
    }

    /// @notice Wires the local market. Can only be called once.
    function setMarket(address market_) external onlyOwner {
        if (address(market) != address(0)) revert MarketAlreadySet();
        if (market_ == address(0)) revert ZeroAddress();
        market = ILastCallMarket(market_);
        emit MarketSet(market_);
    }

    /// @notice Changes the reporter.
    function setReporter(address reporter_) external onlyOwner {
        if (reporter_ == address(0)) revert ZeroAddress();
        reporter = reporter_;
        emit ReporterSet(reporter_);
    }

    /// @notice Suspends a market (e.g. the final whistle) on every chain.
    function suspend(bytes32 marketId) external onlyReporter {
        _report(marketId, KIND_SUSPEND, 0);
    }

    /// @notice Resolves a market with `outcome` on every chain.
    function resolve(bytes32 marketId, uint8 outcome) external onlyReporter {
        if (outcome > OUTCOME_INVALID) revert InvalidOutcome(outcome);
        _report(marketId, KIND_RESOLVE, outcome);
    }

    /// @notice Re-emits the stored report with its original `at` (retry path if a relay was missed).
    /// @dev Does not touch the local market again; mirrors treat duplicates idempotently.
    function rebroadcast(bytes32 marketId, uint8 kind) external onlyOwner {
        Report memory r = reports[marketId][kind];
        if (r.at == 0) revert NoReport(marketId, kind);
        emit Reported(marketId, kind, r.outcome, r.at);
    }

    function _report(bytes32 marketId, uint8 kind, uint8 outcome) internal {
        if (address(market) == address(0)) revert MarketNotSet();
        if (reports[marketId][kind].at != 0) revert AlreadyReported(marketId, kind);
        // casting to uint64 is safe: timestamps fit in uint64 for ~584 billion years
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 at = uint64(block.timestamp);
        reports[marketId][kind] = Report(outcome, at);
        emit Reported(marketId, kind, outcome, at);
        // Closes the local market atomically: the home-chain stale window is zero.
        market.applyLocal(marketId, kind, outcome, at);
    }
}
