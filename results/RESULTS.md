# LastCall results

Generated 2026-12-04T19:51:29.484Z from `results/latency.csv` and `results/sniper-M*.csv`. Home chain Base Sepolia, mirror Unichain Sepolia, Reactive Lasna. Deployment commit `b45edb6`, delta 1 s, poll 150 ms.

## Latency: Base oracle report → Unichain mirror closed

### SUSPEND (n = 50)

| Metric | p50 | p95 | max |
|---|---|---|---|
| Stale window, wall-clock (ms) | 1985 | 2740 | 2788 |
| Stale window, chain time (s) | 2 | 3 | 3 |
| leg1 Base → Lasna (s) | -0.50 | 0 | 0 |
| leg2 Lasna → Unichain (s) | 3 | 3 | 3 |
| Exposed Unichain blocks | 2 | 3 | 3 |

### RESOLVE (n = 50)

| Metric | p50 | p95 | max |
|---|---|---|---|
| Stale window, wall-clock (ms) | 2081 | 2588 | 2844 |
| Stale window, chain time (s) | 2 | 2 | 3 |
| leg1 Base → Lasna (s) | -1 | 0 | 0 |
| leg2 Lasna → Unichain (s) | 3 | 3 | 3 |
| Exposed Unichain blocks | 2 | 2 | 3 |

- `window_wall_ms`: from the moment our poller first saw `Reported` on Base to the moment it saw the remote `Suspended`/`Resolved` on Unichain (± poll interval).
- `window_chain_s`: Unichain close block timestamp − Base report block timestamp (1 s resolution).
- `leg1` can be −1: Lasna and Base block timestamps are independent clocks with 1 s resolution; Reactive reacts in the same second.
- `exposed_blocks`: Unichain blocks produced after the report and before the close, i.e. blocks where a stale bet could land.

### Distribution of the wall-clock stale window (all 100 loops, 250 ms buckets)

```mermaid
xychart-beta
  title "Stale window (s, bucket start) vs loops"
  x-axis ["1.00", "1.25", "1.50", "1.75", "2.00", "2.25", "2.50", "2.75"]
  y-axis "loops" 0 --> 35
  bar [5, 8, 8, 20, 34, 12, 9, 4]
```

## Sniper ablation

Each round: Alice YES 3,000 and Bob NO 2,000 on the Unichain mirror. The oracle resolves YES on Base. A sniper polling Base every 100 ms fires a pre-signed YES 5,000 bet on the mirror the moment it sees the result.

| Mode | Setup | Rounds | Sniper bet included | Sniper bet voided | Mean sniper P&L | Mean Alice P&L | p50 window (ms) |
|---|---|---|---|---|---|---|---|
| **M0** | Baseline: no Reactive, keeper closes after 15 s, no void | 10 | 100% (10/10) | 0/10 | 1250 | 750 | 15625 |
| **M1** | Speed only: Reactive callback, no void | 10 | 100% (10/10) | 0/10 | 1250 | 750 | 2182 |
| **M2** | LastCall: Reactive callback + void | 10 | 100% (10/10) | 10/10 | 0 | 2000 | 1677 |

P&L in mUSDC per round, gas excluded. The fair result for Alice is +2,000. Every late 5,000 bet that stands takes +1,250 from her (she gets +750); a voided late bet is refunded in full (sniper P&L 0) and Alice keeps +2,000.

## Sample full-loop tx triplets

| Loop | Base `Reported` | Lasna `Relayed` | Unichain mirror | wall | chain |
|---|---|---|---|---|---|
| SUSPEND (round 13, median) | [0x1f63d62e…](https://sepolia.basescan.org/tx/0x1f63d62ef4379a2e9325ce183af4d6f4952c7b5817f4dbd6733421551dd22b45) | [0xcfb251e2…](https://lasna.reactscan.net/tx/0xcfb251e2a40f9a04184c1ab4ea8a55848813265ccd60a3220dfcb6ea667dfaf3) | [0xd766eadd…](https://sepolia.uniscan.xyz/tx/0xd766eadd816af4139fa6e7dab847c498527e1215eb71c24394a3d7b429a0fd25) | 1990 ms | 2 s |
| RESOLVE (round 5, median) | [0x57d91eea…](https://sepolia.basescan.org/tx/0x57d91eeaf4dae4289b47c448f4987c1e7d7f2d49d6047fd79d6a8310631693bb) | [0x410e40d5…](https://lasna.reactscan.net/tx/0x410e40d5d967ccad17a2c0e178825dfbb7653e5be36c25cb4941749e43b35cc6) | [0xcfcfc3cc…](https://sepolia.uniscan.xyz/tx/0xcfcfc3cc1e45fe246bb3fccef1931142d42b5383fd97be93194490373022e1a9) | 2082 ms | 2 s |
