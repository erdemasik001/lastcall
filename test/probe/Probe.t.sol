// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {AbstractPayer} from "reactive-lib/base/AbstractPayer.sol";
import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {ProbeOrigin} from "../../src/probe/ProbeOrigin.sol";
import {ProbeReactive} from "../../src/probe/ProbeReactive.sol";
import {ProbeCallback} from "../../src/probe/ProbeCallback.sol";
import {MockSystem} from "../mocks/MockSystem.sol";

contract ProbeTest is Test {
    address constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;

    address proxyBase = makeAddr("proxyBase");
    address proxyUni = makeAddr("proxyUni");

    MockSystem sys;
    ProbeOrigin origin;
    ProbeReactive rc;
    ProbeCallback cbBase;
    ProbeCallback cbUni;

    event Ping(uint256 indexed id, uint64 at);
    event Pong(uint256 indexed id, uint64 at, uint64 arrivedAt);
    event PingSeen(uint256 indexed id, uint256 originChainId, uint256 originBlock, uint64 at, uint256 callbacks);

    function setUp() public {
        vm.etch(SYSTEM_ADDR, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM_ADDR));

        origin = new ProbeOrigin();
        rc = new ProbeReactive(BASE, address(origin));
        cbBase = new ProbeCallback(IPayable(payable(proxyBase)), address(rc));
        cbUni = new ProbeCallback(IPayable(payable(proxyUni)), address(rc));
        rc.addTarget(UNI, address(cbUni));
        rc.addTarget(BASE, address(cbBase));
    }

    function _pingLog(uint256 id, uint64 at) internal view returns (IReactive.LogRecord memory log) {
        log.chainId = BASE;
        log.contractAddress = address(origin);
        log.topic0 = rc.PING_TOPIC0();
        log.topic1 = id;
        log.data = abi.encode(at);
        log.blockNumber = 123;
    }

    /// @dev Emulates the callback proxy: replaces the reserved first argument with the RC address.
    function _injectSender(bytes memory payload, address sender) internal pure returns (bytes memory) {
        assembly {
            mstore(add(payload, 36), sender) // 32 (length) + 4 (selector)
        }
        return payload;
    }

    function test_PingTopicMatchesEvent() public view {
        assertEq(rc.PING_TOPIC0(), uint256(Ping.selector));
    }

    function test_Origin_EmitsPingWithTimestamp() public {
        vm.warp(1_800_000_000);
        vm.expectEmit(true, false, false, true, address(origin));
        emit Ping(7, 1_800_000_000);
        origin.ping(7);
    }

    function test_Origin_OnlyOwner() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        origin.ping(1);
    }

    function test_Constructor_Subscribes() public view {
        assertEq(sys.subscriptionCount(), 1);
        MockSystem.Subscription memory s = sys.subscription(0);
        assertEq(s.subscriber, address(rc));
        assertEq(s.chainId, BASE);
        assertEq(s.contractAddr, address(origin));
        assertEq(s.topic0, rc.PING_TOPIC0());
        assertEq(s.topic1, REACTIVE_IGNORE);
        assertEq(s.topic2, REACTIVE_IGNORE);
        assertEq(s.topic3, REACTIVE_IGNORE);
    }

    function test_React_OnlySystem() public {
        IReactive.LogRecord memory log = _pingLog(1, 100);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM_ADDR));
        rc.react(log);
    }

    function test_React_TwoCallbacksFromOneReact() public {
        IReactive.LogRecord memory log = _pingLog(42, 1_800_000_123);
        vm.expectEmit(true, false, false, true, address(rc));
        emit PingSeen(42, BASE, 123, 1_800_000_123, 2);
        vm.prank(SYSTEM_ADDR);
        rc.react(log);

        assertEq(sys.callbackCount(), 2);
        MockSystem.CallbackRequest memory c0 = sys.callbackAt(0);
        MockSystem.CallbackRequest memory c1 = sys.callbackAt(1);
        assertEq(c0.chainId, UNI);
        assertEq(c0.recipient, address(cbUni));
        assertEq(c0.gasLimit, 300_000);
        assertEq(c1.chainId, BASE);
        assertEq(c1.recipient, address(cbBase));
        assertEq(
            c0.payload,
            abi.encodeWithSelector(ProbeCallback.pong.selector, address(0), uint256(42), uint64(1_800_000_123))
        );
    }

    function test_React_IgnoresWrongTopicOrOrigin() public {
        IReactive.LogRecord memory log = _pingLog(1, 100);
        log.topic0 = 1;
        vm.prank(SYSTEM_ADDR);
        rc.react(log);

        log = _pingLog(1, 100);
        log.contractAddress = address(0xBEEF);
        vm.prank(SYSTEM_ADDR);
        rc.react(log);

        log = _pingLog(1, 100);
        log.chainId = UNI;
        vm.prank(SYSTEM_ADDR);
        rc.react(log);

        assertEq(sys.callbackCount(), 0);
    }

    function test_ClearTargets_NoCallbacks() public {
        rc.clearTargets();
        IReactive.LogRecord memory log = _pingLog(1, 100);
        vm.prank(SYSTEM_ADDR);
        rc.react(log);
        assertEq(sys.callbackCount(), 0);
        assertEq(rc.targets().length, 0);
    }

    function test_SetCallbackGasLimit() public {
        rc.setCallbackGasLimit(500_000);
        IReactive.LogRecord memory log = _pingLog(1, 100);
        vm.prank(SYSTEM_ADDR);
        rc.react(log);
        assertEq(sys.callbackAt(0).gasLimit, 500_000);
    }

    function test_Admin_OnlyOwner() public {
        vm.startPrank(makeAddr("stranger"));
        vm.expectRevert();
        rc.addTarget(1, address(1));
        vm.expectRevert();
        rc.clearTargets();
        vm.expectRevert();
        rc.setCallbackGasLimit(1);
        vm.expectRevert();
        cbUni.coverDebt();
        vm.stopPrank();
    }

    function test_Callback_RevertsIfNotProxy() public {
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), proxyUni));
        cbUni.pong(address(rc), 1, 100);
    }

    function test_Callback_RevertsIfWrongRC() public {
        address wrong = makeAddr("wrongRc");
        vm.prank(proxyUni);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, wrong, address(rc)));
        cbUni.pong(wrong, 1, 100);
    }

    /// @notice Full simulated loop: origin ping → react → proxy delivers payload with injected RC address.
    function test_FullLoop_Simulated() public {
        vm.warp(1_800_000_000);
        vm.recordLogs();
        origin.ping(99);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);

        IReactive.LogRecord memory log;
        log.chainId = BASE;
        log.contractAddress = logs[0].emitter;
        log.topic0 = uint256(logs[0].topics[0]);
        log.topic1 = uint256(logs[0].topics[1]);
        log.data = logs[0].data;

        vm.prank(SYSTEM_ADDR);
        rc.react(log);
        assertEq(sys.callbackCount(), 2);

        vm.warp(1_800_000_002);
        for (uint256 i; i < 2; ++i) {
            MockSystem.CallbackRequest memory c = sys.callbackAt(i);
            address proxy = c.chainId == UNI ? proxyUni : proxyBase;
            vm.expectEmit(true, false, false, true, c.recipient);
            emit Pong(99, 1_800_000_000, 1_800_000_002);
            vm.prank(proxy);
            (bool ok,) = c.recipient.call(_injectSender(c.payload, address(rc)));
            assertTrue(ok);
        }
    }

    function test_WithdrawNative() public {
        vm.deal(address(cbUni), 1 ether);
        address payable to = payable(makeAddr("to"));
        cbUni.withdrawNative(to, 0.4 ether);
        assertEq(to.balance, 0.4 ether);
        assertEq(address(cbUni).balance, 0.6 ether);
    }
}
