// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {AbstractPayer} from "reactive-lib/base/AbstractPayer.sol";
import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {LastCallMarket} from "../src/LastCallMarket.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {
    KIND_SUSPEND,
    KIND_RESOLVE,
    OUTCOME_NO,
    OUTCOME_YES,
    OUTCOME_INVALID
} from "../src/interfaces/ILastCallMarket.sol";
import {MockSystem} from "./mocks/MockSystem.sol";

contract LastCallMarketTest is Test {
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    uint256 constant U = 1e6; // 1 mUSDC
    bytes32 constant ID = keccak256("derby: GS wins?");

    address proxy = makeAddr("callbackProxy");
    address rc = makeAddr("lastCallReactive");
    address oracle = makeAddr("oracle");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address sniper = makeAddr("sniper");
    address carol = makeAddr("carol");
    address dave = makeAddr("dave");

    MockUSDC usdc;
    LastCallMarket mkt;

    event Suspended(bytes32 indexed id, uint64 at, bool remote);
    event Resolved(bytes32 indexed id, uint8 outcome, uint64 at, bool remote);
    event Ignored(bytes32 indexed id, uint8 reasonCode);
    event BetPlaced(bytes32 indexed id, address indexed bettor, uint8 side, uint256 amount, uint256 index, uint64 ts);
    event Settled(bytes32 indexed id, uint32 voidedCount, uint256 voidedAmount);

    function setUp() public {
        vm.etch(proxy, address(new MockSystem()).code); // provides debt() for coverDebt
        usdc = new MockUSDC();
        mkt = new LastCallMarket(IPayable(payable(proxy)), rc, oracle, IERC20(address(usdc)));
        address[5] memory users = [alice, bob, sniper, carol, dave];
        for (uint256 i; i < users.length; ++i) {
            usdc.mint(users[i], 1_000_000 * U);
            vm.prank(users[i]);
            usdc.approve(address(mkt), type(uint256).max);
        }
        vm.warp(1_000);
    }

    // ------------------------------------------------------------ helpers

    function _mirror(uint64 delta, bool voidEnabled) internal {
        vm.chainId(UNI);
        mkt.createMarket(ID, BASE, delta, voidEnabled);
    }

    function _home() internal {
        vm.chainId(BASE);
        mkt.createMarket(ID, BASE, 1, true);
    }

    function _bet(address who, uint8 side, uint256 amount) internal {
        vm.prank(who);
        mkt.bet(ID, side, amount);
    }

    function _remote(uint8 kind, uint8 outcome, uint64 at) internal {
        vm.prank(proxy);
        mkt.applyRemote(rc, BASE, ID, kind, outcome, at);
    }

    function _claim(address who) internal returns (uint256) {
        vm.prank(who);
        return mkt.claim(ID);
    }

    function _state() internal view returns (LastCallMarket.State) {
        return mkt.getMarket(ID).state;
    }

    // ------------------------------------------------------------ Section 8 tests

    function test_Bet_RecordsAndTransfers() public {
        _mirror(1, true);
        vm.expectEmit(true, true, false, true, address(mkt));
        emit BetPlaced(ID, alice, OUTCOME_YES, 3_000 * U, 0, 1_000);
        _bet(alice, OUTCOME_YES, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);

        assertEq(usdc.balanceOf(address(mkt)), 5_000 * U);
        assertEq(mkt.betCount(ID), 2);
        LastCallMarket.Bet memory b = mkt.getBet(ID, 0);
        assertEq(b.bettor, alice);
        assertEq(b.side, OUTCOME_YES);
        assertEq(b.amount, 3_000 * U);
        assertEq(b.ts, 1_000);
        assertFalse(b.voided);
        (uint256 no, uint256 yes) = mkt.stakeOf(ID, alice);
        assertEq(no, 0);
        assertEq(yes, 3_000 * U);
        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertEq(m.totalYes, 3_000 * U);
        assertEq(m.totalNo, 2_000 * U);
    }

    function test_ApplyLocal_OnlyOracle_OnlyHome() public {
        _home();
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.NotOracle.selector, address(this)));
        mkt.applyLocal(ID, KIND_SUSPEND, 0, 1_000);

        // Same market seen from a mirror chain: the local oracle may not close it.
        vm.chainId(UNI);
        vm.prank(oracle);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.NotHomeChain.selector, ID));
        mkt.applyLocal(ID, KIND_SUSPEND, 0, 1_000);

        vm.chainId(BASE);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Suspended(ID, 1_000, false);
        vm.prank(oracle);
        mkt.applyLocal(ID, KIND_SUSPEND, 0, 1_000);
        assertEq(uint8(_state()), uint8(LastCallMarket.State.Suspended));
    }

    function test_ApplyRemote_RevertsIfNotProxy() public {
        _mirror(1, true);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), proxy));
        mkt.applyRemote(rc, BASE, ID, KIND_RESOLVE, OUTCOME_YES, 1_000);
    }

    function test_ApplyRemote_RevertsIfWrongRC() public {
        _mirror(1, true);
        address evil = makeAddr("evilRc");
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, evil, rc));
        mkt.applyRemote(evil, BASE, ID, KIND_RESOLVE, OUTCOME_YES, 1_000);
    }

    function test_ApplyRemote_WrongOrigin_Ignored() public {
        _mirror(1, true);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, mkt.IGNORED_WRONG_ORIGIN());
        vm.prank(proxy);
        mkt.applyRemote(rc, 999, ID, KIND_RESOLVE, OUTCOME_YES, 1_000);
        assertEq(uint8(_state()), uint8(LastCallMarket.State.Open));
    }

    function test_ApplyRemote_Duplicate_Ignored() public {
        _mirror(1, true);
        _remote(KIND_RESOLVE, OUTCOME_YES, 1_000);
        uint8 dup = mkt.IGNORED_DUPLICATE();

        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, dup);
        _remote(KIND_RESOLVE, OUTCOME_NO, 1_005); // must not flip the outcome

        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, dup);
        _remote(KIND_SUSPEND, 0, 999); // suspend after resolve is ignored

        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertEq(m.outcome, OUTCOME_YES);
        assertEq(m.resolveAt, 1_000);
        assertEq(m.suspendAt, 0);
    }

    function test_BetAfterSuspend_Reverts() public {
        _mirror(1, true);
        _remote(KIND_SUSPEND, 0, 1_000);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.MarketNotOpen.selector, ID));
        _bet(alice, OUTCOME_YES, 1 * U);
    }

    function test_Void_SuffixOnly() public {
        _mirror(2, true);
        _bet(alice, OUTCOME_YES, 100 * U); // ts 1000 → valid
        vm.warp(1_007);
        _bet(bob, OUTCOME_NO, 100 * U); // 1007 + 2 = 1009 < 1010 → valid (boundary)
        vm.warp(1_008);
        _bet(sniper, OUTCOME_YES, 100 * U); // 1008 + 2 = 1010 >= 1010 → void (boundary)
        vm.warp(1_009);
        _bet(carol, OUTCOME_YES, 100 * U); // void
        vm.warp(1_012);
        _remote(KIND_RESOLVE, OUTCOME_YES, 1_010);

        vm.expectEmit(true, false, false, true, address(mkt));
        emit Settled(ID, 2, 200 * U);
        mkt.settle(ID, 100);

        assertFalse(mkt.getBet(ID, 0).voided);
        assertFalse(mkt.getBet(ID, 1).voided);
        assertTrue(mkt.getBet(ID, 2).voided);
        assertTrue(mkt.getBet(ID, 3).voided);
        assertEq(mkt.refund(ID, sniper), 100 * U);
        assertEq(mkt.refund(ID, carol), 100 * U);
        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertEq(m.totalYes, 100 * U);
        assertEq(m.totalNo, 100 * U);
        assertTrue(m.settled);
    }

    function test_Void_UsesMinOfSuspendAndResolve() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 100 * U); // ts 1000 → valid
        vm.warp(1_499);
        _bet(sniper, OUTCOME_YES, 100 * U); // 1499 + 1 >= 1500 (suspendAt) → void; would be valid vs resolveAt
        vm.warp(1_502);
        _remote(KIND_SUSPEND, 0, 1_500);
        vm.warp(2_002);
        _remote(KIND_RESOLVE, OUTCOME_YES, 2_000);

        mkt.settle(ID, 100);
        assertFalse(mkt.getBet(ID, 0).voided);
        assertTrue(mkt.getBet(ID, 1).voided);
        assertEq(mkt.getMarket(ID).suspendAt, 1_500);
    }

    function test_Settle_Paginated() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 100 * U); // valid
        vm.warp(2_000);
        _bet(bob, OUTCOME_NO, 10 * U); // three late bets
        _bet(sniper, OUTCOME_YES, 20 * U);
        _bet(carol, OUTCOME_YES, 30 * U);
        vm.warp(2_003);
        _remote(KIND_RESOLVE, OUTCOME_YES, 2_000);

        mkt.settle(ID, 1);
        assertFalse(mkt.getMarket(ID).settled);
        assertEq(mkt.getMarket(ID).cursor, 1);
        mkt.settle(ID, 1);
        assertFalse(mkt.getMarket(ID).settled);
        mkt.settle(ID, 1); // voids the 3rd late bet; next one is valid → settled
        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertTrue(m.settled);
        assertEq(m.voidedCount, 3);
        assertEq(m.voidedAmount, 60 * U);
        assertFalse(mkt.getBet(ID, 0).voided);

        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.AlreadySettled.selector, ID));
        mkt.settle(ID, 1);
    }

    /// @notice Section 1 example with LastCall: sniper refunded, Alice gets the full 5,000.
    function test_Claim_DerbyNumbers_WithVoid() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);
        // t=2000: oracle on Base reports YES (at = 2000). Mirror still open → sniper bets at 2001.
        vm.warp(2_001);
        _bet(sniper, OUTCOME_YES, 5_000 * U);
        vm.warp(2_003);
        _remote(KIND_RESOLVE, OUTCOME_YES, 2_000);
        mkt.settle(ID, type(uint256).max);

        assertEq(mkt.previewPayout(ID, alice), 5_000 * U);
        assertEq(_claim(alice), 5_000 * U);
        assertEq(_claim(bob), 0);
        assertEq(_claim(sniper), 5_000 * U); // refund only → PnL 0
        assertEq(usdc.balanceOf(address(mkt)), 0);
    }

    /// @notice Section 1 example without protection: sniper takes 62.5% of Alice's profit.
    function test_Claim_DerbyNumbers_WithoutVoid() public {
        _mirror(1, false);
        _bet(alice, OUTCOME_YES, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);
        vm.warp(2_001);
        _bet(sniper, OUTCOME_YES, 5_000 * U);
        vm.warp(2_003);
        _remote(KIND_RESOLVE, OUTCOME_YES, 2_000);
        mkt.settle(ID, type(uint256).max);

        assertEq(_claim(alice), 3_750 * U);
        assertEq(_claim(bob), 0);
        assertEq(_claim(sniper), 6_250 * U); // +1,250
    }

    function test_Claim_Invalid_RefundsAll() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);
        vm.warp(2_001);
        _bet(sniper, OUTCOME_YES, 5_000 * U); // will be voided
        vm.warp(2_003);
        _remote(KIND_RESOLVE, OUTCOME_INVALID, 2_000);
        mkt.settle(ID, type(uint256).max);
        assertEq(_claim(alice), 3_000 * U);
        assertEq(_claim(bob), 2_000 * U);
        assertEq(_claim(sniper), 5_000 * U);
    }

    function test_Claim_NoWinners_RefundsAll() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_NO, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);
        vm.warp(2_003);
        _remote(KIND_RESOLVE, OUTCOME_YES, 2_000);
        mkt.settle(ID, type(uint256).max);
        assertEq(_claim(alice), 3_000 * U);
        assertEq(_claim(bob), 2_000 * U);
    }

    // ------------------------------------------------------------ extra coverage

    function test_Constructor_RejectsZero() public {
        IERC20 t = IERC20(address(usdc));
        IPayable p = IPayable(payable(proxy));
        vm.expectRevert(LastCallMarket.ZeroAddress.selector);
        new LastCallMarket(IPayable(payable(address(0))), rc, oracle, t);
        vm.expectRevert(LastCallMarket.ZeroAddress.selector);
        new LastCallMarket(p, address(0), oracle, t);
        vm.expectRevert(LastCallMarket.ZeroAddress.selector);
        new LastCallMarket(p, rc, address(0), t);
        vm.expectRevert(LastCallMarket.ZeroAddress.selector);
        new LastCallMarket(p, rc, oracle, IERC20(address(0)));
    }

    function test_CreateMarket_Guards() public {
        _mirror(1, true);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.MarketExists.selector, ID));
        mkt.createMarket(ID, BASE, 1, true);
        vm.expectRevert(LastCallMarket.InvalidHomeChain.selector);
        mkt.createMarket(keccak256("x"), 0, 1, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        mkt.createMarket(keccak256("y"), BASE, 1, true);
    }

    function test_Bet_Guards() public {
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.MarketNotOpen.selector, ID));
        _bet(alice, OUTCOME_YES, 1 * U);
        _mirror(1, true);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.InvalidSide.selector, 2));
        _bet(alice, 2, 1 * U);
        vm.expectRevert(LastCallMarket.InvalidAmount.selector);
        _bet(alice, OUTCOME_YES, 0);
        vm.expectRevert(LastCallMarket.InvalidAmount.selector);
        _bet(alice, OUTCOME_YES, uint256(type(uint128).max) + 1);
    }

    function test_ApplyRemote_UnknownMarket_Ignored() public {
        vm.chainId(UNI);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, mkt.IGNORED_UNKNOWN_MARKET());
        _remote(KIND_RESOLVE, OUTCOME_YES, 1_000);
    }

    function test_ApplyRemote_OnHomeChain_Ignored() public {
        _home();
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, mkt.IGNORED_NOT_MIRROR());
        vm.prank(proxy);
        mkt.applyRemote(rc, BASE, ID, KIND_RESOLVE, OUTCOME_YES, 1_000);
        assertEq(uint8(_state()), uint8(LastCallMarket.State.Open));
    }

    function test_ApplyRemote_BadKindAndOutcome_Ignored() public {
        _mirror(1, true);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, mkt.IGNORED_BAD_KIND());
        _remote(7, OUTCOME_YES, 1_000);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Ignored(ID, mkt.IGNORED_BAD_OUTCOME());
        _remote(KIND_RESOLVE, 3, 1_000);
        assertEq(uint8(_state()), uint8(LastCallMarket.State.Open));
    }

    function test_ApplyRemote_SuspendThenResolve_EmitsRemote() public {
        _mirror(1, true);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Suspended(ID, 1_000, true);
        _remote(KIND_SUSPEND, 0, 1_000);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Resolved(ID, OUTCOME_NO, 1_010, true);
        _remote(KIND_RESOLVE, OUTCOME_NO, 1_010);
    }

    function test_AdminClose_ExperimentOnly() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 3_000 * U);
        _bet(bob, OUTCOME_NO, 2_000 * U);
        vm.warp(1_015);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        mkt.adminClose(ID, OUTCOME_YES);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.InvalidOutcome.selector, 3));
        mkt.adminClose(ID, 3);

        mkt.adminClose(ID, OUTCOME_YES);
        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertEq(uint8(m.state), uint8(LastCallMarket.State.Resolved));
        assertEq(m.resolveAt, 1_015);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.MarketNotOpen.selector, ID));
        mkt.adminClose(ID, OUTCOME_NO);
    }

    function test_Settle_HomeChain_NoVoid() public {
        _home();
        _bet(alice, OUTCOME_YES, 100 * U);
        vm.prank(oracle);
        mkt.applyLocal(ID, KIND_RESOLVE, OUTCOME_YES, 1_000); // bet ts 1000 would be "late" but home has no window
        mkt.settle(ID, 0);
        assertTrue(mkt.getMarket(ID).settled);
        assertFalse(mkt.getBet(ID, 0).voided);
    }

    function test_Settle_Guards() public {
        _mirror(1, true);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.NotResolved.selector, ID));
        mkt.settle(ID, 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.NotSettled.selector, ID));
        mkt.claim(ID);
    }

    function test_Settle_NoBets() public {
        _mirror(1, true);
        _remote(KIND_RESOLVE, OUTCOME_YES, 1_000);
        mkt.settle(ID, 10);
        assertTrue(mkt.getMarket(ID).settled);
    }

    function test_Claim_Twice_Reverts_And_PreviewZero() public {
        _mirror(1, true);
        _bet(alice, OUTCOME_YES, 100 * U);
        vm.warp(1_010);
        _remote(KIND_RESOLVE, OUTCOME_YES, 1_005);
        mkt.settle(ID, 10);
        assertEq(_claim(alice), 100 * U);
        assertEq(mkt.previewPayout(ID, alice), 0);
        assertTrue(mkt.claimed(ID, alice));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.AlreadyClaimed.selector, ID, alice));
        mkt.claim(ID);
    }

    function test_Native_CoverDebtAndWithdraw() public {
        vm.deal(address(mkt), 1 ether);
        mkt.coverDebt(); // MockSystem.debt() == 0 → no-op
        address payable to = payable(makeAddr("treasury"));
        mkt.withdrawNative(to, 0.25 ether);
        assertEq(to.balance, 0.25 ether);
        vm.expectRevert(LastCallMarket.ZeroAddress.selector);
        mkt.withdrawNative(payable(address(0)), 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        mkt.withdrawNative(to, 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        mkt.coverDebt();
    }

    function test_MockUSDC_Metadata() public view {
        assertEq(usdc.decimals(), 6);
        assertEq(usdc.symbol(), "mUSDC");
    }

    function test_ReceivesNative() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(mkt).call{value: 0.1 ether}("");
        assertTrue(ok);
        assertEq(address(mkt).balance, 0.1 ether);
    }

    // ------------------------------------------------------------ fuzz

    struct FuzzIn {
        uint256 seed;
        uint8 nBets;
        uint64 delta;
        uint64 cutoffOffset;
        uint64 suspendOffset;
        uint8 outcome;
        bool voidEnabled;
        bool withSuspend;
    }

    function _users() internal view returns (address[5] memory) {
        return [alice, bob, sniper, carol, dave];
    }

    function _placeRandomBets(uint256 seed, uint256 n) internal returns (uint256 t, uint256 deposited) {
        address[5] memory users = _users();
        t = 1_000;
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            t += (r >> 200) % 3;
            vm.warp(t);
            uint256 amt = ((r >> 16) % 10_000 + 1) * U / 7; // odd amounts → rounding dust
            _bet(users[r % 5], uint8((r >> 8) % 2), amt);
            deposited += amt;
        }
    }

    function _claimAll() internal returns (uint256 paid) {
        address[5] memory users = _users();
        for (uint256 i; i < users.length; ++i) {
            uint256 preview = mkt.previewPayout(ID, users[i]);
            uint256 got = _claim(users[i]);
            assertEq(got, preview, "preview == claim");
            paid += got;
        }
    }

    /// @notice Conservation (Section 6.2.2): sum(payout) <= deposited and deposited - sum(payout) < #bettors,
    ///         and a bet is voided iff ts + delta >= cutoff.
    function testFuzz_Conservation(FuzzIn memory f) public {
        uint256 n = bound(f.nBets, 1, 40);
        uint64 delta = uint64(bound(f.delta, 0, 5));
        uint8 outcome = uint8(bound(f.outcome, 0, 2));
        _mirror(delta, f.voidEnabled);

        (uint256 t, uint256 deposited) = _placeRandomBets(f.seed, n);

        uint64 resolveAt = uint64(1_000 + bound(f.cutoffOffset, 0, t - 1_000 + 6));
        vm.warp(t + 10);
        uint64 suspendAt;
        if (f.withSuspend) {
            suspendAt = uint64(1_000 + bound(f.suspendOffset, 0, resolveAt - 1_000));
            _remote(KIND_SUSPEND, 0, suspendAt);
        }
        _remote(KIND_RESOLVE, outcome, resolveAt);
        mkt.settle(ID, type(uint256).max);

        uint256 cutoff = (suspendAt != 0 && suspendAt < resolveAt) ? suspendAt : resolveAt;
        for (uint256 i; i < n; ++i) {
            LastCallMarket.Bet memory b = mkt.getBet(ID, i);
            assertEq(b.voided, f.voidEnabled && uint256(b.ts) + delta >= cutoff, "void rule");
        }

        uint256 paid = _claimAll();
        assertLe(paid, deposited, "no inflation");
        assertLt(deposited - paid, 5, "dust < #bettors");
        assertEq(usdc.balanceOf(address(mkt)), deposited - paid, "balance == dust");
    }
}
