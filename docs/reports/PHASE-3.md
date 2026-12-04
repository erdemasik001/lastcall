# PHASE 3 Raporu — 2026-12-04 23:00 (İstanbul)

## Durum
TAMAMLANDI

## Kabul kriterleri
- [x] **`results/latency.csv`: 50 tur (hedef 50), 100 loop, 0 başarısız tur, callback'i gelmeyen loop yok.** `results/sniper-M0.csv`, `sniper-M1.csv`, `sniper-M2.csv`: 10'ar tur, 30/30 başarılı.
- [x] **`results/RESULTS.md` oluşturuldu** (`npx tsx scripts/report.ts`): latency tabloları, 250 ms'lik histogram (mermaid), ablation tablosu, örnek tx üçlüleri.
- [x] **M2'de sniper'ın net P&L'si ≤ 0:** 10 turun 10'unda sniper'ın geç bet'i void edildi ve tamamı iade edildi. Sniper P&L **0**, Alice P&L **+2.000** (adil sonuç).
- [x] **RC ve market'lerin borcu sıfır, `health.ts` yeşil.** RC ablation sonrası yeniden aktif (`rc not paused` PASS).

Planın kesme kuralı ("4 Ara 22:00'de Faz 3 bitmemişse 20 tur, sadece M0 ve M2") uygulanmadı. Deneyler 22:50 civarında tam kapsamla bitti: 50 tur ve M1 dahil. Toplam süre ~17 dk.

## Ölçümler

### Latency (Base `Reported` → Unichain mirror kapandı, Alchemy RPC, poll 150 ms)
| Loop | n | wall-clock p50 / p95 / max | chain-side p50 / p95 / max | exposed blocks p50 / p95 / max |
|---|---|---|---|---|
| SUSPEND | 50 | **1985 / 2740 / 2788 ms** | 2 / 3 / 3 s | 2 / 3 / 3 |
| RESOLVE | 50 | **2081 / 2588 / 2844 ms** | 2 / 2 / 3 s | 2 / 2 / 3 |

- leg1 (Base → Lasna) p50 −1 / 0 s: Reactive aynı saniyede react ediyor. −1, bağımsız 1 s çözünürlüklü saatlerden kaynaklanıyor.
- leg2 (Lasna → Unichain) p50 3 s.
- Faz 2'deki public RPC ölçümü (3.3–4.5 s), Alchemy ile ~2.0 s'ye indi. Fark, Reactive'in değil bizim gözlem tarafımızın (stale node'lar) gecikmesiydi.
- Dağılım (250 ms bucket, 100 loop): 1.00–1.25 s: 5 · 1.25: 8 · 1.50: 8 · 1.75: 20 · **2.00: 34** · 2.25: 12 · 2.50: 9 · 2.75: 4.

### Sniper ablation (10 tur/mod)
| Mod | Kurulum | Sniper bet'i girdi | Void | Ort. sniper P&L | Ort. Alice P&L | p50 pencere |
|---|---|---|---|---|---|---|
| M0 | RC pause, keeper 15 s sonra `adminClose`, void yok | 10/10 | 0/10 | **+1.250** | +750 | 15.625 ms |
| M1 | Reactive callback, void yok | 10/10 | 0/10 | **+1.250** | +750 | 2.182 ms |
| M2 | Reactive callback + void (delta 1 s) | 10/10 | **10/10** | **0** | **+2.000** | 1.677 ms |

**Ana bulgu: hız tek başına yetmiyor.**
- **M1:** Reactive mirror'ı ~2 s'de kapatıyor, ama sonucu gören bir sniper bet'ini 1 s'lik Unichain block'larından birine yine de sokuyor. Bu, 10 turun 10'unda oldu.
- **M2:** Bet yine giriyor, ama origin timestamp'iyle (`at`) karşılaştırılıp settle'da void ediliyor.
- LastCall'ın iki katmanı birlikte gerekli. Callback pencereyi daraltıyor, void kalan pencereyi kapatıyor.

Sniper dürüst: sonucu Base'de 100 ms poll ile görüyor ve önceden imzalanmış tx'i aynı milisaniyede yayınlıyor (`sniper_send_after_ms` = 0). Ek bir RPC beklemesi yok. Bunun için `waitForLog`'a `onFound` hook'u eklendi.

## On-chain kanıt

### Örnek full-loop üçlüleri (medyana en yakın turlar)
| Loop | Base `Reported` | Lasna `Relayed` | Unichain mirror | wall | chain |
|---|---|---|---|---|---|
| SUSPEND (tur 13) | [0x1f63d62e…](https://sepolia.basescan.org/tx/0x1f63d62ef4379a2e9325ce183af4d6f4952c7b5817f4dbd6733421551dd22b45) | [0xcfb251e2…](https://lasna.reactscan.net/tx/0xcfb251e2a40f9a04184c1ab4ea8a55848813265ccd60a3220dfcb6ea667dfaf3) | [0xd766eadd…](https://sepolia.uniscan.xyz/tx/0xd766eadd816af4139fa6e7dab847c498527e1215eb71c24394a3d7b429a0fd25) | 1990 ms | 2 s |
| RESOLVE (tur 5) | [0x57d91eea…](https://sepolia.basescan.org/tx/0x57d91eeaf4dae4289b47c448f4987c1e7d7f2d49d6047fd79d6a8310631693bb) | [0x410e40d5…](https://lasna.reactscan.net/tx/0x410e40d5d967ccad17a2c0e178825dfbb7653e5be36c25cb4941749e43b35cc6) | [0xcfcfc3cc…](https://sepolia.uniscan.xyz/tx/0xcfcfc3cc1e45fe246bb3fccef1931142d42b5383fd97be93194490373022e1a9) | 2082 ms | 2 s |

### Ablation örnekleri (her modun 1. turu)
| Mod | Base resolve | Sniper bet'i (Unichain) | Mirror'ı kapatan tx |
|---|---|---|---|
| M0 | [0x41a372d2…](https://sepolia.basescan.org/tx/0x41a372d2ce2087289feb2762d83b0e759c13e75e7e106da105a1d4acc2502ce2) | [0xcf75f4ff…](https://sepolia.uniscan.xyz/tx/0xcf75f4ffe96ab746201bfa204f64a60131a81910dced927db9670a986b9c69cc) | [0x1b8fb2fc…](https://sepolia.uniscan.xyz/tx/0x1b8fb2fc54ce641d577bfd154df96897d7bd0e285174ba6f9fc80b120d10d448) keeper `adminClose` |
| M1 | [0x57813093…](https://sepolia.basescan.org/tx/0x5781309384609fe079d27fbe3f36d84d317a4058b9e3e0b1e48c753dab4b34e8) | [0xe7e2d0ab…](https://sepolia.uniscan.xyz/tx/0xe7e2d0ab2cd40ac80f68a4bccba7bc86e1086d572ffe20d3804cb73bd3a7de58) | [0xcc41513a…](https://sepolia.uniscan.xyz/tx/0xcc41513aa4c11a45d585670fb5062468691f5ee64cf8afe097d3819c59aec16d) Reactive callback |
| M2 | [0x71539d5e…](https://sepolia.basescan.org/tx/0x71539d5eeecf167f565097f564013533285f6073d90cf225a6572f3153509d13) | [0xdf333194…](https://sepolia.uniscan.xyz/tx/0xdf3331947df0a87f999e8726959d63be5e8a68c0e1961a6e70e88c49bcd1a8e1) (sonra void) | [0x4daac6e5…](https://sepolia.uniscan.xyz/tx/0x4daac6e5a377827051d266701c19a5cce6e343ccbfb50eea50c4f39b6e4643b9) Reactive callback |

RC pause/unpause (M0 için): `setPaused(true)` tx `0xf5f207…339b`, M1 başında `setPaused(false)` tx `0xfec2fc…bb4b`. İkisi de [RC'nin Lasna sayfasında](https://lasna.reactscan.net/address/0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5).

### Maliyet
- RC: 4.915 → 3.028 lREACT. ~140 react için 1.89 lREACT, yani ~0.0135 / react. Kalan bakiye ~220 react'e yeter; video ve ek turlar için yeterli.
- Unichain market'i callback ücreti olarak 0.000022 ETH ödedi.
- Bettor'lar tur başına ihmal edilebilir gas harcadı. Hepsinde hâlâ ~0.003 ETH var.

## Yazılan script'ler
- `scripts/latency.ts`: plan 9.3. `--rounds`, `--append`. Başarısız tur atlanır, CSV her turdan sonra yeniden yazılır. Kararlaştırılan `ts0_ms` kolonu eklendi (Base ms timestamp).
- `scripts/sniper.ts`: plan 9.4. `--modes`, `--rounds`, `--append`. Sniper önceden imzalı tx'i nonceManager dışında imzalıyor. RC'yi `finally` içinde her durumda yeniden açıyor. Ek kolonlar: `bob_pnl`, `window_chain_s`, `sniper_send_after_ms`, tx hash'leri.
- `scripts/report.ts`: plan 9.5 → `results/RESULTS.md`.
- `scripts/lib/market.ts` (ortak market adımları, percentile), `scripts/lib/csv.ts`.
- npm script'leri: `latency`, `sniper`, `report`.

## Sorunlar ve yapılan çözümler
- **Alchemy'nin Unichain RPC'si de yük dengeleyici arkasında.** `createMarket` receipt'inden hemen sonraki `bet`'in gas tahmini, market'i henüz görmeyen bir node'a gidip `MarketNotOpen` döndü.
  - Kök neden: viem gas tahminini, nonceManager'dan nonce aldıktan sonra yapıyor. Tahmin başarısız olursa nonce boşa harcanıyor ve sonraki tx takılabiliyor.
  - Çözüm: `tx.ts`'de gas ayrı tahmin ediliyor, revert'te 400 ms aralıkla en fazla 10 retry yapılıyor (gerçek revert ~4 s sonra yine hata veriyor). Gas, `writeContract`'a açıkça veriliyor. Bu düzeltmeden sonra 84 turun (latency 52, sniper 32) hiçbirinde hata olmadı.
- **Sniper'ın yapay gecikmesi:** `waitForLog` event'i bulduktan sonra block zamanını almak için bir RPC isteği daha yapıyordu. Sniper bu isteği bekleseydi yapay olarak yavaşlamış olacaktı. Çözüm: `onFound` hook'u, tx event'in görüldüğü anda yayınlanıyor.

## Karar gerektiren konular
1. **Alchemy API key ekran görüntüsünde ve chat'te açık göründü.** Testnet ve ücretsiz plan olduğu için risk düşük. Yine de repo public olmadan önce Alchemy'de key'i yenilemeni öneririm. Yeni key'i `.env`'ye aynı `sed` komutuyla yazabilirsin. Key hiçbir commit'te yok.
2. **README ve video anlatısı:** M1 sonucu ("Reactive hızlı ama tek başına yetmez, void şart") projenin en güçlü argümanı. Faz 4'teki README'de ve videonun 1:40–2:20 bölümünde bunu öne çıkarmayı öneriyorum.

## Sıradaki faz (Faz 4: README + verify + temizlik) için hazırlık
- [İNSAN] **Etherscan API key** → `.env`'deki `ETHERSCAN_API_KEY=` satırına (contract verify için; V2 key'i Base Sepolia ve Unichain Sepolia'da geçerli)
- [İNSAN] İsteğe bağlı: Alchemy key yenileme (yukarıdaki 1. madde)
- [İNSAN] Faz 4'e geçiş onayı
