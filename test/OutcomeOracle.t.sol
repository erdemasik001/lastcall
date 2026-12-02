// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {OutcomeOracle} from "../src/OutcomeOracle.sol";
import {LastCallMarket} from "../src/LastCallMarket.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {KIND_SUSPEND, KIND_RESOLVE, OUTCOME_YES, OUTCOME_NO} from "../src/interfaces/ILastCallMarket.sol";

contract OutcomeOracleTest is Test {
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    bytes32 constant ID = keccak256("derby: GS wins?");

    address reporter = makeAddr("reporter");
    address proxy = makeAddr("callbackProxy");
    address rc = makeAddr("lastCallReactive");

    OutcomeOracle oracle;
    LastCallMarket mkt;
    MockUSDC usdc;

    event Reported(bytes32 indexed marketId, uint8 indexed kind, uint8 outcome, uint64 at);
    event Suspended(bytes32 indexed id, uint64 at, bool remote);
    event Resolved(bytes32 indexed id, uint8 outcome, uint64 at, bool remote);

    function setUp() public {
        vm.chainId(BASE);
        vm.warp(1_000);
        usdc = new MockUSDC();
        oracle = new OutcomeOracle(reporter);
        mkt = new LastCallMarket(IPayable(payable(proxy)), rc, address(oracle), IERC20(address(usdc)));
        oracle.setMarket(address(mkt));
        mkt.createMarket(ID, BASE, 1, true);
    }

    function test_Report_AppliesLocalAndEmits() public {
        vm.expectEmit(true, true, false, true, address(oracle));
        emit Reported(ID, KIND_SUSPEND, 0, 1_000);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Suspended(ID, 1_000, false);
        vm.prank(reporter);
        oracle.suspend(ID);
        assertEq(uint8(mkt.getMarket(ID).state), uint8(LastCallMarket.State.Suspended));

        vm.warp(1_090);
        vm.expectEmit(true, true, false, true, address(oracle));
        emit Reported(ID, KIND_RESOLVE, OUTCOME_YES, 1_090);
        vm.expectEmit(true, false, false, true, address(mkt));
        emit Resolved(ID, OUTCOME_YES, 1_090, false);
        vm.prank(reporter);
        oracle.resolve(ID, OUTCOME_YES);

        LastCallMarket.Market memory m = mkt.getMarket(ID);
        assertEq(uint8(m.state), uint8(LastCallMarket.State.Resolved));
        assertEq(m.suspendAt, 1_000);
        assertEq(m.resolveAt, 1_090);
        (uint8 outcome, uint64 at) = oracle.reports(ID, KIND_RESOLVE);
        assertEq(outcome, OUTCOME_YES);
        assertEq(at, 1_090);
    }

    function test_SetMarket_OnlyOnce() public {
        vm.expectRevert(OutcomeOracle.MarketAlreadySet.selector);
        oracle.setMarket(address(0xBEEF));

        OutcomeOracle fresh = new OutcomeOracle(reporter);
        vm.expectRevert(OutcomeOracle.ZeroAddress.selector);
        fresh.setMarket(address(0));
        vm.prank(reporter);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, reporter));
        fresh.setMarket(address(mkt));
    }

    function test_Rebroadcast_SameAt() public {
        vm.prank(reporter);
        oracle.resolve(ID, OUTCOME_NO);
        vm.warp(5_000);

        vm.expectEmit(true, true, false, true, address(oracle));
        emit Reported(ID, KIND_RESOLVE, OUTCOME_NO, 1_000);
        oracle.rebroadcast(ID, KIND_RESOLVE);
        assertEq(mkt.getMarket(ID).resolveAt, 1_000); // local market untouched

        vm.expectRevert(abi.encodeWithSelector(OutcomeOracle.NoReport.selector, ID, KIND_SUSPEND));
        oracle.rebroadcast(ID, KIND_SUSPEND);
        vm.prank(reporter);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, reporter));
        oracle.rebroadcast(ID, KIND_RESOLVE);
    }

    // ------------------------------------------------------------ extra coverage

    function test_OnlyReporter() public {
        vm.expectRevert(abi.encodeWithSelector(OutcomeOracle.NotReporter.selector, address(this)));
        oracle.suspend(ID);
        vm.expectRevert(abi.encodeWithSelector(OutcomeOracle.NotReporter.selector, address(this)));
        oracle.resolve(ID, OUTCOME_YES);
    }

    function test_Resolve_InvalidOutcome() public {
        vm.prank(reporter);
        vm.expectRevert(abi.encodeWithSelector(OutcomeOracle.InvalidOutcome.selector, 3));
        oracle.resolve(ID, 3);
    }

    function test_AlreadyReported() public {
        vm.startPrank(reporter);
        oracle.resolve(ID, OUTCOME_YES);
        vm.expectRevert(abi.encodeWithSelector(OutcomeOracle.AlreadyReported.selector, ID, KIND_RESOLVE));
        oracle.resolve(ID, OUTCOME_NO);
        vm.stopPrank();
    }

    function test_MarketNotSet() public {
        OutcomeOracle fresh = new OutcomeOracle(reporter);
        vm.prank(reporter);
        vm.expectRevert(OutcomeOracle.MarketNotSet.selector);
        fresh.suspend(ID);
    }

    function test_Report_RevertsOnMirrorChain() public {
        // Misconfiguration guard: an oracle may only close a market whose home is this chain.
        vm.chainId(UNI);
        vm.prank(reporter);
        vm.expectRevert(abi.encodeWithSelector(LastCallMarket.NotHomeChain.selector, ID));
        oracle.suspend(ID);
    }

    function test_SetReporter() public {
        address next = makeAddr("next");
        oracle.setReporter(next);
        assertEq(oracle.reporter(), next);
        vm.prank(next);
        oracle.suspend(ID);
        vm.expectRevert(OutcomeOracle.ZeroAddress.selector);
        oracle.setReporter(address(0));
        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, next));
        oracle.setReporter(next);
    }

    function test_Constructor_RejectsZeroReporter() public {
        vm.expectRevert(OutcomeOracle.ZeroAddress.selector);
        new OutcomeOracle(address(0));
    }
}
