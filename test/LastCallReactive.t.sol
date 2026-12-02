// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {AbstractPayer} from "reactive-lib/base/AbstractPayer.sol";
import {LastCallReactive} from "../src/LastCallReactive.sol";
import {ILastCallMarket, KIND_SUSPEND, KIND_RESOLVE, OUTCOME_YES} from "../src/interfaces/ILastCallMarket.sol";
import {MockSystem} from "./mocks/MockSystem.sol";

contract LastCallReactiveTest is Test {
    address constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    bytes32 constant ID = keccak256("derby: GS wins?");

    address oracleBase = makeAddr("oracleBase");
    address oracleUni = makeAddr("oracleUni");
    address marketBase = makeAddr("marketBase");
    address marketUni = makeAddr("marketUni");

    MockSystem sys;
    LastCallReactive rc;

    event Reported(bytes32 indexed marketId, uint8 indexed kind, uint8 outcome, uint64 at);
    event Relayed(
        bytes32 indexed marketId,
        uint8 indexed kind,
        uint256 originChainId,
        uint256 originBlock,
        uint256 targetChainId,
        uint64 at
    );

    function setUp() public {
        vm.etch(SYSTEM_ADDR, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM_ADDR));
        rc = new LastCallReactive(BASE, oracleBase, UNI, oracleUni);
        rc.setMarket(BASE, marketBase);
        rc.setMarket(UNI, marketUni);
    }

    function _log(uint256 chainId, address emitter, uint8 kind, uint8 outcome, uint64 at)
        internal
        view
        returns (IReactive.LogRecord memory log)
    {
        log.chainId = chainId;
        log.contractAddress = emitter;
        log.topic0 = rc.REPORTED_TOPIC0();
        log.topic1 = uint256(ID);
        log.topic2 = kind;
        log.data = abi.encode(outcome, at);
        log.blockNumber = 777;
    }

    function _react(IReactive.LogRecord memory log) internal {
        vm.prank(SYSTEM_ADDR);
        rc.react(log);
    }

    // ------------------------------------------------------------ Section 8 tests

    function test_Constructor_SubscribesTwoOracles() public view {
        assertEq(rc.REPORTED_TOPIC0(), uint256(Reported.selector));
        assertEq(sys.subscriptionCount(), 2);
        MockSystem.Subscription memory a = sys.subscription(0);
        MockSystem.Subscription memory b = sys.subscription(1);
        assertEq(a.subscriber, address(rc));
        assertEq(a.chainId, BASE);
        assertEq(a.contractAddr, oracleBase);
        assertEq(a.topic0, rc.REPORTED_TOPIC0());
        assertEq(a.topic1, REACTIVE_IGNORE);
        assertEq(a.topic2, REACTIVE_IGNORE);
        assertEq(a.topic3, REACTIVE_IGNORE);
        assertEq(b.chainId, UNI);
        assertEq(b.contractAddr, oracleUni);
        assertEq(rc.chainCount(), 2);
        assertEq(rc.oracleOf(BASE), oracleBase);
    }

    function test_React_OnlySystem() public {
        IReactive.LogRecord memory log = _log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM_ADDR));
        rc.react(log);
    }

    function test_React_IgnoresWrongTopic() public {
        IReactive.LogRecord memory log = _log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000);
        log.topic0 = 0x1234;
        _react(log);
        assertEq(sys.callbackCount(), 0);
    }

    function test_React_IgnoresUnknownOracle() public {
        _react(_log(BASE, makeAddr("fakeOracle"), KIND_RESOLVE, OUTCOME_YES, 1_000));
        _react(_log(BASE, oracleUni, KIND_RESOLVE, OUTCOME_YES, 1_000)); // right oracle, wrong chain
        _react(_log(999, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000)); // unknown chain
        assertEq(sys.callbackCount(), 0);
    }

    function test_React_RequestsCallbackToOtherChainOnly() public {
        // Base origin → only Unichain.
        vm.expectEmit(true, true, false, true, address(rc));
        emit Relayed(ID, KIND_RESOLVE, BASE, 777, UNI, 1_000);
        _react(_log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000));
        assertEq(sys.callbackCount(), 1);
        MockSystem.CallbackRequest memory c = sys.callbackAt(0);
        assertEq(c.requester, address(rc));
        assertEq(c.chainId, UNI);
        assertEq(c.recipient, marketUni);
        assertEq(c.gasLimit, 300_000);

        // Unichain origin → only Base.
        _react(_log(UNI, oracleUni, KIND_SUSPEND, 0, 2_000));
        assertEq(sys.callbackCount(), 2);
        c = sys.callbackAt(1);
        assertEq(c.chainId, BASE);
        assertEq(c.recipient, marketBase);
    }

    function test_React_PayloadFirstArgIsZeroAddress() public {
        _react(_log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_234));
        bytes memory payload = sys.callbackAt(0).payload;
        assertEq(
            payload,
            abi.encodeWithSelector(
                ILastCallMarket.applyRemote.selector, address(0), BASE, ID, KIND_RESOLVE, OUTCOME_YES, uint64(1_234)
            )
        );
        address first;
        assembly {
            first := mload(add(payload, 36))
        }
        assertEq(first, address(0));
    }

    function test_React_Paused_NoCallback() public {
        rc.setPaused(true);
        _react(_log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000));
        assertEq(sys.callbackCount(), 0);
        rc.setPaused(false);
        _react(_log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000));
        assertEq(sys.callbackCount(), 1);
    }

    // ------------------------------------------------------------ extra coverage

    function test_React_SkipsChainWithoutMarket() public {
        LastCallReactive fresh = new LastCallReactive(BASE, oracleBase, UNI, oracleUni);
        IReactive.LogRecord memory log = _log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000);
        log.topic0 = fresh.REPORTED_TOPIC0();
        vm.prank(SYSTEM_ADDR);
        fresh.react(log);
        assertEq(sys.callbackCount(), 0);
    }

    function test_SetCallbackGasLimit() public {
        rc.setCallbackGasLimit(450_000);
        _react(_log(BASE, oracleBase, KIND_RESOLVE, OUTCOME_YES, 1_000));
        assertEq(sys.callbackAt(0).gasLimit, 450_000);
    }

    function test_Admin_Guards() public {
        vm.expectRevert(abi.encodeWithSelector(LastCallReactive.UnknownChain.selector, 1));
        rc.setMarket(1, marketUni);
        vm.expectRevert(LastCallReactive.ZeroAddress.selector);
        rc.setMarket(UNI, address(0));

        address stranger = makeAddr("stranger");
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger);
        vm.startPrank(stranger);
        vm.expectRevert(unauthorized);
        rc.setMarket(UNI, marketUni);
        vm.expectRevert(unauthorized);
        rc.setPaused(true);
        vm.expectRevert(unauthorized);
        rc.setCallbackGasLimit(1);
        vm.expectRevert(unauthorized);
        rc.coverDebt();
        vm.expectRevert(unauthorized);
        rc.withdrawNative(payable(stranger), 1);
        vm.stopPrank();
    }

    function test_Constructor_Guards() public {
        vm.expectRevert(LastCallReactive.ZeroAddress.selector);
        new LastCallReactive(BASE, address(0), UNI, oracleUni);
        vm.expectRevert(LastCallReactive.SameChain.selector);
        new LastCallReactive(BASE, oracleBase, BASE, oracleUni);
    }

    function test_Native_CoverDebtAndWithdraw() public {
        vm.deal(address(rc), 5 ether);
        rc.coverDebt(); // MockSystem.debt() == 0
        address payable to = payable(makeAddr("treasury"));
        rc.withdrawNative(to, 1 ether);
        assertEq(to.balance, 1 ether);
        vm.expectRevert(LastCallReactive.ZeroAddress.selector);
        rc.withdrawNative(payable(address(0)), 1);
    }
}
