// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {
    ILastCallMarket,
    KIND_SUSPEND,
    KIND_RESOLVE,
    OUTCOME_NO,
    OUTCOME_YES,
    OUTCOME_INVALID
} from "./interfaces/ILastCallMarket.sol";

/// @title LastCallMarket
/// @notice Parimutuel YES/NO market deployed on every chain. On its home chain it is closed atomically by the local
///         OutcomeOracle; on mirror chains it is closed only by the LastCall reactive contract via the Reactive
///         callback proxy. Bets that slipped into the stale window (origin timestamp `at` vs. bet timestamp, with a
///         `delta` tolerance) are voided and refunded at settlement.
/// @dev Callbacks stay gas-light: `_apply` only flips state; the void scan happens in `settle()`.
contract LastCallMarket is ILastCallMarket, AbstractCallback, Ownable {
    using SafeERC20 for IERC20;

    enum State {
        None,
        Open,
        Suspended,
        Resolved
    }

    struct Market {
        State state;
        uint256 homeChainId; // chain of the canonical oracle
        uint64 delta; // void tolerance in seconds, fixed at creation
        bool voidEnabled; // ablation switch (false in M0/M1)
        uint64 suspendAt; // 0 = never suspended
        uint64 resolveAt;
        uint8 outcome;
        bool settled;
        uint256 cursor; // number of bets already scanned from the end by settle()
        uint256 totalYes; // valid (non-voided) stake
        uint256 totalNo;
        uint256 voidedAmount;
        uint32 voidedCount;
    }

    struct Bet {
        address bettor;
        uint8 side;
        uint128 amount;
        uint64 ts;
        bool voided;
    }

    /// @dev Reason codes for `Ignored`.
    uint8 public constant IGNORED_UNKNOWN_MARKET = 1;
    uint8 public constant IGNORED_WRONG_ORIGIN = 2;
    uint8 public constant IGNORED_NOT_MIRROR = 3;
    uint8 public constant IGNORED_DUPLICATE = 4;
    uint8 public constant IGNORED_BAD_KIND = 5;
    uint8 public constant IGNORED_BAD_OUTCOME = 6;

    /// @notice The local OutcomeOracle (only caller of `applyLocal`).
    address public immutable oracle;
    /// @notice Betting token.
    IERC20 public immutable usdc;

    mapping(bytes32 => Market) internal _markets;
    mapping(bytes32 => Bet[]) internal _bets;
    /// @notice stake[id][user][side], valid stake only.
    mapping(bytes32 => mapping(address => uint256[2])) internal _stake;
    /// @notice refund[id][user] from voided bets.
    mapping(bytes32 => mapping(address => uint256)) public refund;
    /// @notice claimed[id][user].
    mapping(bytes32 => mapping(address => bool)) public claimed;

    event MarketCreated(bytes32 indexed id, uint256 homeChainId, uint64 delta, bool voidEnabled);
    event BetPlaced(bytes32 indexed id, address indexed bettor, uint8 side, uint256 amount, uint256 index, uint64 ts);
    event Suspended(bytes32 indexed id, uint64 at, bool remote);
    event Resolved(bytes32 indexed id, uint8 outcome, uint64 at, bool remote);
    event AdminClosed(bytes32 indexed id, uint8 outcome, uint64 at);
    event Ignored(bytes32 indexed id, uint8 reasonCode);
    event BetVoided(bytes32 indexed id, uint256 indexed index, address indexed bettor, uint256 amount);
    event Settled(bytes32 indexed id, uint32 voidedCount, uint256 voidedAmount);
    event Claimed(bytes32 indexed id, address indexed user, uint256 payout, uint256 refund);

    error ZeroAddress();
    error MarketExists(bytes32 id);
    error MarketNotOpen(bytes32 id);
    error NotResolved(bytes32 id);
    error AlreadySettled(bytes32 id);
    error NotSettled(bytes32 id);
    error AlreadyClaimed(bytes32 id, address user);
    error InvalidSide(uint8 side);
    error InvalidAmount();
    error InvalidOutcome(uint8 outcome);
    error InvalidHomeChain();
    error NotOracle(address caller);
    error NotHomeChain(bytes32 id);

    /// @param callbackProxy Reactive callback proxy of this chain.
    /// @param rc LastCallReactive address on Lasna (the only accepted callback sender).
    /// @param oracle_ Local OutcomeOracle.
    /// @param usdc_ Betting token.
    constructor(IPayable callbackProxy, address rc, address oracle_, IERC20 usdc_)
        payable
        AbstractCallback(callbackProxy, rc)
        Ownable(msg.sender)
    {
        if (address(callbackProxy) == address(0) || rc == address(0) || oracle_ == address(0)) {
            revert ZeroAddress();
        }
        if (address(usdc_) == address(0)) revert ZeroAddress();
        oracle = oracle_;
        usdc = usdc_;
    }

    // ---------------------------------------------------------------- admin

    /// @notice Opens a market. `homeChainId` is where the canonical oracle lives.
    function createMarket(bytes32 id, uint256 homeChainId, uint64 delta, bool voidEnabled) external onlyOwner {
        if (_markets[id].state != State.None) revert MarketExists(id);
        if (homeChainId == 0) revert InvalidHomeChain();
        Market storage m = _markets[id];
        m.state = State.Open;
        m.homeChainId = homeChainId;
        m.delta = delta;
        m.voidEnabled = voidEnabled;
        emit MarketCreated(id, homeChainId, delta, voidEnabled);
    }

    /// @notice EXPERIMENT-ONLY (M0 baseline): a keeper closes the market without Reactive. Uses the local
    ///         block time as `resolveAt`, i.e. no origin timestamp and no meaningful void.
    function adminClose(bytes32 id, uint8 outcome) external onlyOwner {
        Market storage m = _markets[id];
        if (m.state != State.Open && m.state != State.Suspended) revert MarketNotOpen(id);
        if (outcome > OUTCOME_INVALID) revert InvalidOutcome(outcome);
        uint64 at = _now();
        m.state = State.Resolved;
        m.resolveAt = at;
        m.outcome = outcome;
        emit AdminClosed(id, outcome, at);
        emit Resolved(id, outcome, at, false);
    }

    /// @notice Pays any outstanding callback debt from this contract's native balance.
    function coverDebt() external onlyOwner {
        _coverDebt();
    }

    /// @notice Withdraws native balance (callback funding).
    function withdrawNative(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        _pay(to, amount);
    }

    // ---------------------------------------------------------------- betting

    /// @notice Places a bet. Requires prior `approve` of `amount` mUSDC.
    /// @param side `OUTCOME_NO` (0) or `OUTCOME_YES` (1).
    function bet(bytes32 id, uint8 side, uint256 amount) external {
        Market storage m = _markets[id];
        if (m.state != State.Open) revert MarketNotOpen(id);
        if (side > OUTCOME_YES) revert InvalidSide(side);
        if (amount == 0 || amount > type(uint128).max) revert InvalidAmount();

        uint64 ts = _now();
        uint256 index = _bets[id].length;
        // forge-lint: disable-next-line(unsafe-typecast)
        _bets[id].push(Bet({bettor: msg.sender, side: side, amount: uint128(amount), ts: ts, voided: false}));
        _stake[id][msg.sender][side] += amount;
        if (side == OUTCOME_YES) m.totalYes += amount;
        else m.totalNo += amount;

        emit BetPlaced(id, msg.sender, side, amount, index, ts);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
    }

    // ---------------------------------------------------------------- closing

    /// @inheritdoc ILastCallMarket
    function applyLocal(bytes32 id, uint8 kind, uint8 outcome, uint64 at) external {
        if (msg.sender != oracle) revert NotOracle(msg.sender);
        if (_markets[id].homeChainId != block.chainid) revert NotHomeChain(id);
        _apply(id, kind, outcome, at, false);
    }

    /// @inheritdoc ILastCallMarket
    /// @dev Never reverts on bad input: a reverting callback is still charged, so it emits `Ignored` instead.
    function applyRemote(address rc, uint256 originChainId, bytes32 id, uint8 kind, uint8 outcome, uint64 at)
        external
        onlyServiceProvider
        onlyCallbackSender(rc)
    {
        Market storage m = _markets[id];
        if (m.state == State.None) {
            _ignore(id, IGNORED_UNKNOWN_MARKET);
            return;
        }
        if (m.homeChainId == block.chainid) {
            _ignore(id, IGNORED_NOT_MIRROR);
            return;
        }
        if (originChainId != m.homeChainId) {
            _ignore(id, IGNORED_WRONG_ORIGIN);
            return;
        }
        _apply(id, kind, outcome, at, true);
    }

    function _apply(bytes32 id, uint8 kind, uint8 outcome, uint64 at, bool remote) internal {
        Market storage m = _markets[id];
        if (kind == KIND_SUSPEND) {
            if (m.state != State.Open) {
                _ignore(id, IGNORED_DUPLICATE);
                return;
            }
            m.state = State.Suspended;
            m.suspendAt = at;
            emit Suspended(id, at, remote);
        } else if (kind == KIND_RESOLVE) {
            if (outcome > OUTCOME_INVALID) {
                _ignore(id, IGNORED_BAD_OUTCOME);
                return;
            }
            if (m.state != State.Open && m.state != State.Suspended) {
                _ignore(id, IGNORED_DUPLICATE);
                return;
            }
            m.state = State.Resolved;
            m.resolveAt = at;
            m.outcome = outcome;
            emit Resolved(id, outcome, at, remote);
        } else {
            _ignore(id, IGNORED_BAD_KIND);
        }
    }

    function _ignore(bytes32 id, uint8 reason) internal {
        emit Ignored(id, reason);
    }

    // ---------------------------------------------------------------- settlement

    /// @notice Voids late bets (suffix scan from the newest bet) and marks the market settled. Paginated.
    /// @dev A bet is void iff `bet.ts + delta >= cutoff`, cutoff = min(suspendAt, resolveAt) (suspendAt if set).
    ///      Bets are chronological, so late bets always form a suffix and the scan stops at the first valid one.
    /// @param maxSteps Maximum number of bets to void in this call.
    function settle(bytes32 id, uint256 maxSteps) external {
        Market storage m = _markets[id];
        if (m.state != State.Resolved) revert NotResolved(id);
        if (m.settled) revert AlreadySettled(id);

        if (!m.voidEnabled || m.homeChainId == block.chainid) {
            m.settled = true;
            emit Settled(id, 0, 0);
            return;
        }

        uint256 cutoff = (m.suspendAt != 0 && m.suspendAt < m.resolveAt) ? m.suspendAt : m.resolveAt;
        Bet[] storage bs = _bets[id];
        uint256 i = bs.length - m.cursor;
        uint256 steps = 0;
        while (i > 0 && steps < maxSteps) {
            Bet storage b = bs[i - 1];
            if (uint256(b.ts) + m.delta < cutoff) break;
            _void(id, m, b, i - 1);
            unchecked {
                --i;
                ++steps;
            }
        }
        m.cursor = bs.length - i;

        if (i == 0 || uint256(bs[i - 1].ts) + m.delta < cutoff) {
            m.settled = true;
            emit Settled(id, m.voidedCount, m.voidedAmount);
        }
    }

    function _void(bytes32 id, Market storage m, Bet storage b, uint256 index) internal {
        uint256 amt = b.amount;
        b.voided = true;
        _stake[id][b.bettor][b.side] -= amt;
        refund[id][b.bettor] += amt;
        if (b.side == OUTCOME_YES) m.totalYes -= amt;
        else m.totalNo -= amt;
        m.voidedAmount += amt;
        m.voidedCount += 1;
        emit BetVoided(id, index, b.bettor, amt);
    }

    /// @notice Claims winnings plus refunds of voided bets.
    function claim(bytes32 id) external returns (uint256 payout) {
        Market storage m = _markets[id];
        if (!m.settled) revert NotSettled(id);
        if (claimed[id][msg.sender]) revert AlreadyClaimed(id, msg.sender);
        payout = _payout(id, m, msg.sender);
        claimed[id][msg.sender] = true;
        emit Claimed(id, msg.sender, payout, refund[id][msg.sender]);
        if (payout > 0) usdc.safeTransfer(msg.sender, payout);
    }

    /// @notice What `claim` would pay `user` right now (0 if already claimed).
    function previewPayout(bytes32 id, address user) external view returns (uint256) {
        if (claimed[id][user]) return 0;
        return _payout(id, _markets[id], user);
    }

    function _payout(bytes32 id, Market storage m, address user) internal view returns (uint256) {
        uint256[2] storage s = _stake[id][user];
        uint256 totalValid = m.totalYes + m.totalNo;
        uint256 winTotal = m.outcome == OUTCOME_YES ? m.totalYes : (m.outcome == OUTCOME_NO ? m.totalNo : 0);
        if (m.outcome == OUTCOME_INVALID || winTotal == 0) {
            return refund[id][user] + s[0] + s[1];
        }
        return refund[id][user] + (s[m.outcome] * totalValid) / winTotal;
    }

    // ---------------------------------------------------------------- views

    function getMarket(bytes32 id) external view returns (Market memory) {
        return _markets[id];
    }

    function betCount(bytes32 id) external view returns (uint256) {
        return _bets[id].length;
    }

    function getBet(bytes32 id, uint256 index) external view returns (Bet memory) {
        return _bets[id][index];
    }

    function stakeOf(bytes32 id, address user) external view returns (uint256 no, uint256 yes) {
        uint256[2] storage s = _stake[id][user];
        return (s[0], s[1]);
    }

    function _now() internal view returns (uint64) {
        // casting to uint64 is safe: timestamps fit in uint64 for ~584 billion years
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp);
    }
}
