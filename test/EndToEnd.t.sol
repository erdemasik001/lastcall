// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {LastCallReactive} from "../src/LastCallReactive.sol";
import {LastCallMarket} from "../src/LastCallMarket.sol";
import {OutcomeOracle} from "../src/OutcomeOracle.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {OUTCOME_NO, OUTCOME_YES} from "../src/interfaces/ILastCallMarket.sol";
import {MockSystem} from "./mocks/MockSystem.sol";

/// @notice Full derby scenario in one EVM (chain id switching): Base oracle reports → Lasna RC relays →
///         callback proxy delivers to the Unichain mirror → the sniper's late bet is voided.
contract EndToEndTest is Test {
    address constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    uint256 constant U = 1e6;
    bytes32 constant ID = keccak256("derby: GS wins?");

    address proxyBase = makeAddr("proxyBase");
    address proxyUni = makeAddr("proxyUni");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address sniper = makeAddr("sniper");

    MockSystem sys;
    MockUSDC usdc;
    OutcomeOracle oBase;
    OutcomeOracle oUni;
    LastCallReactive rc;
    LastCallMarket mBase;
    LastCallMarket mUni;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM_ADDR));
        usdc = new MockUSDC();
        oBase = new OutcomeOracle(address(this));
        oUni = new OutcomeOracle(address(this));
        rc = new LastCallReactive(BASE, address(oBase), UNI, address(oUni));
        mBase = new LastCallMarket(IPayable(payable(proxyBase)), address(rc), address(oBase), IERC20(address(usdc)));
        mUni = new LastCallMarket(IPayable(payable(proxyUni)), address(rc), address(oUni), IERC20(address(usdc)));
        oBase.setMarket(address(mBase));
        oUni.setMarket(address(mUni));
        rc.setMarket(BASE, address(mBase));
        rc.setMarket(UNI, address(mUni));

        address[3] memory users = [alice, bob, sniper];
        for (uint256 i; i < 3; ++i) {
            usdc.mint(users[i], 10_000 * U);
            vm.prank(users[i]);
            usdc.approve(address(mUni), type(uint256).max);
        }
    }

    function _toRecord(Vm.Log[] memory logs) internal view returns (IReactive.LogRecord memory rec) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(oBase)) {
                rec.chainId = BASE;
                rec.contractAddress = logs[i].emitter;
                rec.topic0 = uint256(logs[i].topics[0]);
                rec.topic1 = uint256(logs[i].topics[1]);
                rec.topic2 = uint256(logs[i].topics[2]);
                rec.data = logs[i].data;
                rec.blockNumber = block.number;
            }
        }
    }

    /// @dev Emulates the callback proxy: injects the RC address into the reserved first argument and calls.
    function _deliver(uint256 index) internal {
        MockSystem.CallbackRequest memory c = sys.callbackAt(index);
        assertEq(c.chainId, UNI);
        assertEq(c.recipient, address(mUni));
        bytes memory payload = c.payload;
        address injected = address(rc);
        assembly {
            mstore(add(payload, 36), injected)
        }
        vm.prank(proxyUni);
        (bool ok,) = c.recipient.call(payload);
        assertTrue(ok);
    }

    function test_EndToEnd_DerbyWithVoid() public {
        // Both chains list the market; home = Base. Honest bets on the Unichain mirror.
        vm.warp(1_000);
        vm.chainId(BASE);
        mBase.createMarket(ID, BASE, 1, true);
        vm.chainId(UNI);
        mUni.createMarket(ID, BASE, 1, true);
        vm.prank(alice);
        mUni.bet(ID, OUTCOME_YES, 3_000 * U);
        vm.prank(bob);
        mUni.bet(ID, OUTCOME_NO, 2_000 * U);

        // t=2000 on Base: oracle resolves YES; the Base market closes in the same tx.
        vm.warp(2_000);
        vm.chainId(BASE);
        vm.recordLogs();
        oBase.resolve(ID, OUTCOME_YES);
        IReactive.LogRecord memory rec = _toRecord(vm.getRecordedLogs());
        assertEq(uint8(mBase.getMarket(ID).state), uint8(LastCallMarket.State.Resolved));

        // t=2001: the sniper bets on the still-open Unichain mirror.
        vm.warp(2_001);
        vm.chainId(UNI);
        vm.prank(sniper);
        mUni.bet(ID, OUTCOME_YES, 5_000 * U);

        // Lasna: react() requests exactly one callback, to Unichain.
        vm.prank(SYSTEM_ADDR);
        rc.react(rec);
        assertEq(sys.callbackCount(), 1);

        // t=2003 on Unichain: callback lands, carrying the ORIGIN timestamp.
        vm.warp(2_003);
        _deliver(0);
        LastCallMarket.Market memory m = mUni.getMarket(ID);
        assertEq(uint8(m.state), uint8(LastCallMarket.State.Resolved));
        assertEq(m.resolveAt, 2_000);

        mUni.settle(ID, 10);
        vm.prank(alice);
        assertEq(mUni.claim(ID), 5_000 * U);
        vm.prank(sniper);
        assertEq(mUni.claim(ID), 5_000 * U); // refund only: PnL 0
        vm.prank(bob);
        assertEq(mUni.claim(ID), 0);
    }
}
