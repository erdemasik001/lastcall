# DoraHacks submission — kopyala-yapıştır

Son teslim: **5 Ara 2026, 20:00 UTC = 23:00 İstanbul**. İç hedef: **20:00 İstanbul**.

## Gönderim öncesi sıra (İNSAN)

1. [ ] **Alchemy key'ini yenile.** Alchemy dashboard → app → API key → rotate. Yeni key'i kopyala ve şunu çalıştır:
   ```bash
   cd /Users/erdemasik/Desktop/projects/LastCall && K=$(pbpaste) && sed -i '' -e "s#^BASE_SEPOLIA_RPC=.*#BASE_SEPOLIA_RPC=https://base-sepolia.g.alchemy.com/v2/$K#" -e "s#^UNICHAIN_SEPOLIA_RPC=.*#UNICHAIN_SEPOLIA_RPC=https://unichain-sepolia.g.alchemy.com/v2/$K#" .env && unset K && echo ok
   ```
2. [ ] Videoyu çek ve YouTube'a **unlisted** yükle ([VIDEO_SCRIPT.md](VIDEO_SCRIPT.md)).
3. [ ] Video linkini bana ver; README'ye ekleyip pushlayayım.
4. [ ] **Repoyu public yap:**
   ```bash
   gh repo edit erdemasik001/lastcall --visibility public --accept-visibility-change-consequences
   ```
5. [ ] Gizli bir tarayıcı penceresinde https://github.com/erdemasik001/lastcall aç. README'nin göründüğünü ve mermaid diyagramlarının render edildiğini kontrol et.
6. [ ] DoraHacks formunu aşağıdaki alanlarla doldur ve **Submit**'e bas.

---

## Form alanları

**BUIDL name**
```
LastCall
```

**Track**
```
Every Second Counts
```

**Vision / one-liner**
```
Past-posting protection for cross-chain prediction markets: a Reactive Omni contract closes every mirror market seconds after the oracle reports, and voids bets that slip through.
```

**Tags**
```
DeFi, Cross-chain, Base, Unichain, Reactive Network
```

**GitHub**
```
https://github.com/erdemasik001/lastcall
```

**Demo video**
```
<YouTube unlisted link>
```

**License:** MIT

### Description

```markdown
## The problem
The same prediction market is listed on several chains, with the oracle on one "home" chain. When the oracle reports, the home market closes — but the mirror markets on other chains keep taking bets. Anyone watching the home chain can bet on a result they already know (past-posting). In our derby example, a sniper's 5,000 late bet takes 62.5% of the honest winner's profit.

## How LastCall fixes it — two layers
1. **Speed (Reactive Omni):** `Reported` on Base → `react()` on Lasna → callback closes the Unichain mirror. No keeper, no second reporter key: the mirror accepts state changes only from our reactive contract via the callback proxy (`onlyServiceProvider` + `onlyCallbackSender`).
2. **Void (safety net):** the callback carries the oracle event's origin timestamp. At settlement, every mirror bet placed inside the stale window (`bet.ts + delta >= cutoff`) is refunded.

## Measured on testnet
- **Full loop Base → Lasna → Unichain:** p50 **2.0 s**, p95 **2.7 s** wall-clock; 2 s chain-side; 100/100 loops delivered over 50 rounds.
- **Sniper ablation (10 rounds each):** sniper profit per round **+1,250** with no protection, **+1,250** with Reactive speed alone, **0** with LastCall (10/10 late bets voided). Speed alone is not enough; the void layer removes the profit, and speed keeps the void window — and collateral damage to honest bets — small.
- 67 Foundry tests including fuzz, 100% line coverage. All contracts verified on Basescan / Uniscan / Sourcify.

Everything is reproducible: one-command deploy, `npm run latency`, `npm run sniper`, `npm run report`.
```

### Contract addresses

```
Base Sepolia (84532)
  OutcomeOracle     0x35a525da16F0f979953d0aa7acd43C0a4d7D3FFe
  LastCallMarket    0x72e0BF22cFA94fE2232e6e809ee07E32C8ee7904
  MockUSDC          0x4ff80044bB6601234bdE10b2db0DA0E094329141
Unichain Sepolia (1301)
  OutcomeOracle     0xC7D9AE7A6De5F178C19e8A2A9Fe708A5892a50D2
  LastCallMarket    0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5
  MockUSDC          0xb78513046E366b16c63C17432a1336C5aD251de8
Reactive Lasna (5318007)
  LastCallReactive  0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5
```

### Full-loop transaction triplets (origin → Reactive → destination)

```
SUSPEND (1990 ms wall-clock, 2 s chain-side)
  Base     Reported   https://sepolia.basescan.org/tx/0x1f63d62ef4379a2e9325ce183af4d6f4952c7b5817f4dbd6733421551dd22b45
  Lasna    Relayed    https://lasna.reactscan.net/tx/0xcfb251e2a40f9a04184c1ab4ea8a55848813265ccd60a3220dfcb6ea667dfaf3
  Unichain Suspended  https://sepolia.uniscan.xyz/tx/0xd766eadd816af4139fa6e7dab847c498527e1215eb71c24394a3d7b429a0fd25

RESOLVE (2082 ms wall-clock, 2 s chain-side)
  Base     Reported   https://sepolia.basescan.org/tx/0x57d91eeaf4dae4289b47c448f4987c1e7d7f2d49d6047fd79d6a8310631693bb
  Lasna    Relayed    https://lasna.reactscan.net/tx/0x410e40d5d967ccad17a2c0e178825dfbb7653e5be36c25cb4941749e43b35cc6
  Unichain Resolved   https://sepolia.uniscan.xyz/tx/0xcfcfc3cc1e45fe246bb3fccef1931142d42b5383fd97be93194490373022e1a9

Late bet voided (LastCall mode)
  Base     resolve         https://sepolia.basescan.org/tx/0x71539d5eeecf167f565097f564013533285f6073d90cf225a6572f3153509d13
  Unichain sniper bet     https://sepolia.uniscan.xyz/tx/0xdf3331947df0a87f999e8726959d63be5e8a68c0e1961a6e70e88c49bcd1a8e1
  Unichain Reactive close https://sepolia.uniscan.xyz/tx/0x4daac6e5a377827051d266701c19a5cce6e343ccbfb50eea50c4f39b6e4643b9
```

### Latency summary

```
Base → Lasna → Unichain, 50 rounds (100 loops), wall-clock stale window:
  SUSPEND  p50 1985 ms · p95 2740 ms · max 2788 ms
  RESOLVE  p50 2081 ms · p95 2588 ms · max 2844 ms
Chain-side: 2 s median, 3 s max · leg1 (Base → Lasna) ≈ 0 s · exposed Unichain blocks: 2 median
```
