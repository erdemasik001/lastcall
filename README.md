# LastCall

**Past-posting protection for cross-chain prediction markets.** A Reactive Omni contract closes every mirror market about 2 seconds after the home-chain oracle reports. Late bets that still slip through are voided at settlement.

Built for the Reactive Omni Buildathon, track **Every Second Counts**. It runs live on Base Sepolia, Unichain Sepolia and Reactive Lasna.

▶ **[Demo video (2 min)](https://youtu.be/dYHb1saWhfg)**: a sniper beats the keeper, then LastCall voids the same snipe, live on testnet.

▶ **[Live monitor](https://lastcall-ten.vercel.app)**: replays the latest recorded LastCall round from chain logs and shows the three chains' heads live.

| | |
|---|---|
| Full loop (Base oracle → Lasna → Unichain mirror closed) | **p50 2.0 s · p95 2.7 s** wall-clock, 2 s chain-side, 100/100 loops delivered |
| Sniper profit, no protection / Reactive only / LastCall | **+1,250 / +1,250 / 0** mUSDC per round, 10/10 rounds each |
| Tests | 67 Foundry tests including fuzz; 100% line coverage of `src/` |

---

## The problem: the whistle has blown, but the other chain is still taking bets

The same prediction market is listed on two chains. The oracle lives on the **home** chain (Base). When it reports, the home market closes in the same transaction. The **mirror** market on Unichain cannot know this, so it keeps accepting bets. Anyone watching Base can bet on the known result on Unichain. This is *past-posting*, also called late-bet sniping.

**Example: "Will Galatasaray win the derby?"** The mirror market is on Unichain.

- Alice bets YES 3,000 mUSDC. Bob bets NO 2,000.
- The oracle reports **YES** on Base.
- **Without protection:** a sniper bets YES 5,000 on the mirror after the result. The pool is 10,000 with 8,000 on YES.
  - The sniper takes 5,000/8,000 × 10,000 = **6,250**, a profit of +1,250.
  - Alice gets 3,750 instead of 5,000. **62.5%** of the honest winner's profit goes to the sniper.
- **With LastCall:** Reactive closes the mirror within seconds. The sniper's bet, which landed inside the stale window, is **voided**.
  - The sniper gets the 5,000 back (P&L 0).
  - Alice gets her fair 5,000.

These exact numbers are a unit test ([`test/LastCallMarket.t.sol`](test/LastCallMarket.t.sol)) and a live testnet experiment ([below](#sniper-ablation-m0--m1--m2)).

## The solution: two layers

1. **Speed (Reactive Omni).** `Reported` on Base → `react()` on Lasna → callback into the Unichain mirror, which closes. No keeper, no second reporter key. The mirror closes because the canonical oracle event happened.
2. **Void (deterministic safety net).** The callback carries the origin timestamp `at` of the oracle event. At settlement, any mirror bet with `bet.ts + delta >= cutoff` is refunded. Here `cutoff = min(suspendAt, resolveAt)`. A bet that beat the callback still loses its edge.

**Why Reactive?** The mirror cannot learn `at` by itself. Without Reactive you need a trusted keeper or a second signing key on every chain. With Reactive, the only trust anchor is the home oracle's event log, and the mirror accepts state changes only from our reactive contract (RC), via the callback proxy.

**Why Omni?** Legacy Reactive had ~7 s blocks. Omni has ~1 s blocks and instant finality: `react()` runs in the same second as the origin event (leg1 ≈ 0 s in our data). A short window means a small `delta`, which means fewer honest bets voided near the whistle, fewer disputes and faster payouts.

## Architecture

```mermaid
flowchart LR
  subgraph Base["Base Sepolia (home)"]
    R[Reporter] -->|suspend / resolve| O1[OutcomeOracle]
    O1 -->|applyLocal, same tx| M1["LastCallMarket<br/>home"]
    O1 -. "Reported(marketId, kind, outcome, at)" .-> L
  end
  subgraph Lasna["Reactive Lasna"]
    L["LastCallReactive<br/>react()"] -->|"Relayed + requestCallbackV_1_0"| CB
  end
  subgraph Uni["Unichain Sepolia (mirror)"]
    CB[Callback proxy] -->|"applyRemote(rc, origin, id, kind, outcome, at)"| M2["LastCallMarket<br/>mirror"]
    U[Bettors] -->|bet| M2
  end
```

The setup is symmetric. Both chains have an oracle and a market, and the RC subscribes to both oracles. A market whose home is Unichain is mirrored to Base the same way.

## Reactive integration

All code uses the **Omni API** (`reactive-lib-omni`), not the legacy API.

- **Subscription.** In its constructor, [`LastCallReactive`](src/LastCallReactive.sol) calls `SYSTEM.subscribe(chainId, oracle, REPORTED_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE)` for each chain.
  - `REPORTED_TOPIC0 = keccak256("Reported(bytes32,uint8,uint8,uint64)")`.
- **`react(LogRecord)`** (`onlySystem`):
  1. Checks `paused`, topic0 and that the emitter is the configured oracle of `log.chainId`.
  2. Decodes `marketId` from `topic1`, `kind` from `topic2`, and `(outcome, at)` from the data. `LogRecord` has no timestamp, so `at` travels in the event.
  3. Emits `Relayed(...)` for every *other* chain that has a market. This is our measurable Lasna-side point.
  4. Calls `SYSTEM.requestCallbackV_1_0({chainId, recipient, gasLimit, payload})`.
  - The payload's first argument is `address(0)`. The callback proxy replaces it with the RC address.
- **Callback auth.** On the mirror, `applyRemote(rc, originChainId, id, kind, outcome, at)` is `onlyServiceProvider` (msg.sender must be the chain's callback proxy) **and** `onlyCallbackSender(rc)` (the injected RC address must be ours).
  - The market also checks that the market exists, is a mirror, and that `originChainId` is its home chain.
  - Bad input emits `Ignored(id, reason)` instead of reverting, so an unexpected callback is visible on-chain but never fails.
- **Gas-light callbacks.** `applyRemote` only flips state and stores `at`, at most 55.6k gas against a 300k limit. The voiding work happens later in a separate, paginated `settle(id, maxSteps)` that anyone can call. It scans the bet list from the end and stops at the first bet older than the cutoff.
- **Funding.** The RC pays for reacts in lREACT and each market pays its callbacks in ETH. Both expose `coverDebt()`. Measured cost is ~0.0135 lREACT per react and ~1.6e-7 ETH per callback.

## Live deployment

All seven contracts are source-verified: on Basescan / Uniscan (Etherscan) for Base and Unichain, and on Sourcify for all of them, including the Lasna RC (exact match).

| Contract | Chain | Address |
|---|---|---|
| OutcomeOracle | Base Sepolia | [`0x35a525da16F0f979953d0aa7acd43C0a4d7D3FFe`](https://sepolia.basescan.org/address/0x35a525da16F0f979953d0aa7acd43C0a4d7D3FFe) |
| LastCallMarket | Base Sepolia | [`0x72e0BF22cFA94fE2232e6e809ee07E32C8ee7904`](https://sepolia.basescan.org/address/0x72e0BF22cFA94fE2232e6e809ee07E32C8ee7904) |
| MockUSDC | Base Sepolia | [`0x4ff80044bB6601234bdE10b2db0DA0E094329141`](https://sepolia.basescan.org/address/0x4ff80044bB6601234bdE10b2db0DA0E094329141) |
| OutcomeOracle | Unichain Sepolia | [`0xC7D9AE7A6De5F178C19e8A2A9Fe708A5892a50D2`](https://sepolia.uniscan.xyz/address/0xC7D9AE7A6De5F178C19e8A2A9Fe708A5892a50D2) |
| LastCallMarket | Unichain Sepolia | [`0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5`](https://sepolia.uniscan.xyz/address/0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5) |
| MockUSDC | Unichain Sepolia | [`0xb78513046E366b16c63C17432a1336C5aD251de8`](https://sepolia.uniscan.xyz/address/0xb78513046E366b16c63C17432a1336C5aD251de8) |
| LastCallReactive | Reactive Lasna | [`0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5`](https://lasna.reactscan.net/address/0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5) |

The source of truth is [`deployments/testnet.json`](deployments/testnet.json). The Unichain market and the Lasna RC share an address because the deployer used the same nonce on both chains.

## Full-loop proof

Origin → Lasna → destination, picked as the runs closest to the median:

| Loop | Base `Reported` | Lasna `Relayed` | Unichain mirror | wall | chain |
|---|---|---|---|---|---|
| SUSPEND | [0x1f63d62e…](https://sepolia.basescan.org/tx/0x1f63d62ef4379a2e9325ce183af4d6f4952c7b5817f4dbd6733421551dd22b45) | [0xcfb251e2…](https://lasna.reactscan.net/tx/0xcfb251e2a40f9a04184c1ab4ea8a55848813265ccd60a3220dfcb6ea667dfaf3) | [0xd766eadd…](https://sepolia.uniscan.xyz/tx/0xd766eadd816af4139fa6e7dab847c498527e1215eb71c24394a3d7b429a0fd25) `Suspended` | 1990 ms | 2 s |
| RESOLVE | [0x57d91eea…](https://sepolia.basescan.org/tx/0x57d91eeaf4dae4289b47c448f4987c1e7d7f2d49d6047fd79d6a8310631693bb) | [0x410e40d5…](https://lasna.reactscan.net/tx/0x410e40d5d967ccad17a2c0e178825dfbb7653e5be36c25cb4941749e43b35cc6) | [0xcfcfc3cc…](https://sepolia.uniscan.xyz/tx/0xcfcfc3cc1e45fe246bb3fccef1931142d42b5383fd97be93194490373022e1a9) `Resolved` | 2082 ms | 2 s |

**A late bet voided on-chain** (M2 round 1):

1. The oracle resolves on Base: [0x71539d5e…](https://sepolia.basescan.org/tx/0x71539d5eeecf167f565097f564013533285f6073d90cf225a6572f3153509d13)
2. The sniper's YES 5,000 bet lands on Unichain before the callback: [0xdf333194…](https://sepolia.uniscan.xyz/tx/0xdf3331947df0a87f999e8726959d63be5e8a68c0e1961a6e70e88c49bcd1a8e1)
3. The Reactive callback closes the mirror: [0x4daac6e5…](https://sepolia.uniscan.xyz/tx/0x4daac6e5a377827051d266701c19a5cce6e343ccbfb50eea50c4f39b6e4643b9)
4. `settle` voids the bet and the sniper's claim is a full refund.

The per-round hashes are in [`results/sniper-M2.csv`](results/sniper-M2.csv) and [`results/latency.csv`](results/latency.csv).

## Latency results

50 rounds, each with one SUSPEND and one RESOLVE loop: 100 loops, 0 failures. Full tables are in [`results/RESULTS.md`](results/RESULTS.md).

| Loop | Stale window, wall-clock p50 / p95 / max | Chain-side p50 / p95 / max | Exposed Unichain blocks p50 / max |
|---|---|---|---|
| SUSPEND | **1985 / 2740 / 2788 ms** | 2 / 3 / 3 s | 2 / 3 |
| RESOLVE | **2081 / 2588 / 2844 ms** | 2 / 2 / 3 s | 2 / 3 |

```mermaid
xychart-beta
  title "Stale window, wall-clock (s, 250 ms buckets, 100 loops)"
  x-axis ["1.00", "1.25", "1.50", "1.75", "2.00", "2.25", "2.50", "2.75"]
  y-axis "loops" 0 --> 35
  bar [5, 8, 8, 20, 34, 12, 9, 4]
```

**How we measure.** All three watchers are armed *before* the origin tx is sent, starting from the current block. Each records:
- the block number and timestamp of its event;
- `wallMs`, the local clock when our poller (`eth_getLogs` every 150 ms) first saw it.

The metrics are:
- `window_wall_ms = w(Unichain close) − w(Base report)`, accurate to ± the poll interval;
- `window_chain_s = ts2 − ts0`, at 1 s block-timestamp resolution;
- `leg1` (Base → Lasna) ≈ 0 s, `leg2` (Lasna → Unichain) ≈ 3 s;
- `exposed_blocks`, the Unichain blocks produced between the report and the close.

Base Sepolia has 200 ms blocks, so everything is timestamp-based rather than block-count-based. Harness: [`scripts/lib/loop.ts`](scripts/lib/loop.ts).

## Sniper ablation (M0 / M1 / M2)

Each round: Alice YES 3,000 and Bob NO 2,000 on the Unichain mirror, then the oracle resolves YES on Base. The sniper polls Base every 100 ms and broadcasts a **pre-signed** YES 5,000 bet on the mirror in the same millisecond it sees the result. The sniper is not slowed down artificially.

| Mode | Setup | Sniper bet included | Voided | Mean sniper P&L | Mean Alice P&L | p50 window |
|---|---|---|---|---|---|---|
| **M0** baseline | RC paused, keeper closes 15 s later, no void | 10/10 | 0/10 | **+1,250** | +750 | 15.6 s |
| **M1** speed only | Reactive callback, no void | 10/10 | 0/10 | **+1,250** | +750 | 2.2 s |
| **M2** LastCall | Reactive callback + void (`delta` = 1 s) | 10/10 | **10/10** | **0** | **+2,000** | 1.7 s |

**Speed alone is not enough.** Even a ~2 s window spans one or two 1-second Unichain blocks, and a bot that sees the result first gets in every time. The void layer is what takes the profit away. Speed is what keeps `delta`, and therefore the collateral damage to honest late bets, small.

## Run it yourself

Requirements: [Foundry](https://book.getfoundry.sh/getting-started/installation), Node.js ≥ 20, `jq`, bash.

```bash
git clone --recursive https://github.com/erdemasik001/lastcall.git
cd lastcall
npm ci
forge build && forge test
cp .env.example .env
```

In `.env`, set `MNEMONIC` (a fresh testnet-only mnemonic: index 0 is the deployer, reporter and owner; 1–3 are Alice, Bob and Sniper) and the RPC URLs. Use dedicated RPCs (e.g. Alchemy) for Base Sepolia and Unichain Sepolia: public endpoints are load-balanced and return stale state.

**Funding** (deployer, index 0):
- About 0.05 ETH each on Base Sepolia and Unichain Sepolia.
- About 10 lREACT on Lasna. To get it, send Sepolia ETH to the Reactive faucet contract `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` on Ethereum Sepolia (1 ETH → 100 lREACT, max 5 ETH per tx).

```bash
./script/deploy.sh             # Base + Unichain + Lasna, wires everything, runs health.ts
npm run fund-wallets           # gas + mUSDC + approvals for Alice / Bob / Sniper
npm run round -- --late-bet --delta 5   # one narrated round with a late bet that gets voided
npm run latency                # ROUNDS (default 50) → results/latency.csv
npm run sniper                 # M0 / M1 / M2 × SNIPER_ROUNDS → results/sniper-M*.csv
npm run report                 # → results/RESULTS.md
npm run health                 # 25 checks: wiring, balances, callback debts
```

`deploy.sh` is idempotent: steps whose address is already in `deployments/testnet.json` are skipped. Lasna deploys use `forge create --broadcast`.

### Live monitor

```bash
npm run ui                     # → http://localhost:5173
```

A small web UI (no framework, bundled with esbuild) that polls Base, Lasna and Unichain through a local JSON-RPC proxy, so API keys stay in `.env` and never reach the browser. It follows the newest mirror market (or `?id=0x…`) and shows:

- the stale-window clock, counting live from the Base report until the mirror closes, and whether Reactive or a keeper closed it;
- each leg of the loop (Base `Reported` → Lasna `Relayed` → Unichain `Suspended`/`Resolved`) with explorer links;
- every bet on the mirror, placed before or after the whistle, and whether it was voided;
- the measured latency and ablation results from `results/*.csv`.

Open it, then run `npm run round` or `npm run sniper` in another terminal.

A static build is hosted at **https://lastcall-ten.vercel.app**. It reads the chains through public RPC endpoints and, when no market is live, replays the latest recorded M2 round from chain logs. Build it yourself with `npm run ui:build` (output in `ui-site/`).

## Tests

```bash
forge test                     # 67 tests: unit, end-to-end derby scenario, fuzz (conservation of funds)
forge coverage --no-match-coverage "probe|test|script"
```

| File | Lines | Statements | Branches | Functions |
|---|---|---|---|---|
| LastCallMarket.sol | 100% | 99.4% | 97.6% | 100% |
| LastCallReactive.sol | 100% | 98.2% | 88.9% | 100% |
| OutcomeOracle.sol | 100% | 100% | 100% | 100% |

The Reactive system contract and callback proxy are mocked with `vm.etch` ([`test/mocks/MockSystem.sol`](test/mocks/MockSystem.sol)). The fuzz test checks, for random bets, timings, `delta` and outcomes, that exactly the bets with `ts + delta >= cutoff` are voided, that payouts plus refunds never exceed deposits, and that the market keeps only rounding dust.

## Security and limitations

- **The oracle is a mock.** `OutcomeOracle` has one reporter key. In production it would wrap UMA, Chainlink or a sports-data feed. LastCall only needs a canonical `Reported` event with a timestamp.
- **Sequencer clocks.** Void compares the mirror's `block.timestamp` with the home chain's `at`. Clock skew between sequencers is absorbed by `delta`, chosen per market. Bets within `delta` seconds *before* the whistle are also refunded, by design. That cost shrinks as the Reactive window shrinks.
- **Callback ordering.** If a RESOLVE callback were delivered before its SUSPEND, the cutoff would fall back to `resolveAt`. We never observed this in 55 live rounds that sent both reports; the callbacks always arrived in order.
- **`adminClose`** is an owner-only escape hatch used by the M0 keeper baseline. It is not part of the protected flow.
- **Testnet only.** Mock USDC, testnet keys, no audits.

## FAQ

**If void catches late bets anyway, why does speed matter?**
- Void trusts two different sequencer clocks. The shorter the window, the smaller `delta` can be, and the fewer honest bets are refunded by mistake.
- For in-play suspensions (a goal, a red card), a short window means fewer voids and fewer disputes.
- Winners on every chain are paid within seconds, not after a keeper's schedule.
- M1 shows what speed alone buys: a 2 s window instead of 15 s, but not zero.

**Why doesn't the reporter just write to both chains?**
There is one canonical source of truth. The mirror does not trust an extra key, and a stuck transaction on one chain can't leave that market open. Adding a chain means adding a subscription, not another signer.

**How is this different from Reactive's `automated-prediction-market` demo?**
That demo distributes payouts for a market resolved on the same chain. LastCall is about the *cross-chain* gap: closing mirror markets from a home-chain oracle event, voiding bets placed in the stale window, and measuring that window end to end.

## Repository layout

```
src/            LastCallMarket, OutcomeOracle, LastCallReactive, MockUSDC (+ probe/ from phase 0)
test/           Foundry tests and the Reactive system mock
script/         deploy.sh, deploy-probe.sh (bash + forge create + cast)
scripts/        TypeScript harness (viem): round, latency, sniper, report, health, fund-wallets, ui
ui/             live monitor (index.html, style.css, src/main.ts)
deployments/    testnet.json (all addresses)
results/        latency.csv, sniper-M*.csv, RESULTS.md, phase 0 probe data
docs/reports/   phase reports with on-chain evidence
```

## Links

- Demo video (2 min, English subtitles): https://youtu.be/dYHb1saWhfg
- Live monitor: https://lastcall-ten.vercel.app
- Team: [erdemasik001](https://github.com/erdemasik001), YTÜ Blockchain Club
- License: [MIT](LICENSE)
