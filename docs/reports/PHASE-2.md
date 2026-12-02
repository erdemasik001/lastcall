# PHASE 2 Raporu — 2026-12-02 04:05 (İstanbul)

## Durum
TAMAMLANDI

## Kabul kriterleri
- [x] **`deployments/testnet.json` dolu, `health.ts` yeşil.** 25/25 kontrol PASS, hem deploy sonrasında hem tur sonrasında.
- [x] **Suspend ve resolve için on-chain tx hash üçlüleri:** aşağıda.
- [x] **Mirror market'te bir bet void edilip refund edildi.** `delta = 5` ile açılan market'te sniper, suspend'den 3 s önce (ts 1796173440, cutoff 1796173443) Unichain mirror'a YES 5.000 bet attı. Bu bet `settle`'da void edildi ve 5.000 iade edildi.
- [x] **Settle ve claim'ler doğru:** Alice 3.000 → **5.000**, Bob 2.000 → 0, Sniper 5.000 → **5.000 (tamamı refund, P&L 0)**. Rakamlar `Claimed` event'lerinden alındı.

## On-chain kanıt

### Contract'lar
| Contract | Chain | Adres |
|---|---|---|
| MockUSDC | Base Sepolia | [0x4ff80044bB6601234bdE10b2db0DA0E094329141](https://sepolia.basescan.org/address/0x4ff80044bB6601234bdE10b2db0DA0E094329141) |
| OutcomeOracle | Base Sepolia | [0x35a525da16F0f979953d0aa7acd43C0a4d7D3FFe](https://sepolia.basescan.org/address/0x35a525da16F0f979953d0aa7acd43C0a4d7D3FFe) |
| LastCallMarket | Base Sepolia | [0x72e0BF22cFA94fE2232e6e809ee07E32C8ee7904](https://sepolia.basescan.org/address/0x72e0BF22cFA94fE2232e6e809ee07E32C8ee7904) |
| MockUSDC | Unichain Sepolia | [0xb78513046E366b16c63C17432a1336C5aD251de8](https://sepolia.uniscan.xyz/address/0xb78513046E366b16c63C17432a1336C5aD251de8) |
| OutcomeOracle | Unichain Sepolia | [0xC7D9AE7A6De5F178C19e8A2A9Fe708A5892a50D2](https://sepolia.uniscan.xyz/address/0xC7D9AE7A6De5F178C19e8A2A9Fe708A5892a50D2) |
| LastCallMarket | Unichain Sepolia | [0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5](https://sepolia.uniscan.xyz/address/0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5) |
| LastCallReactive | Lasna | [0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5](https://lasna.reactscan.net/address/0xde3E1b946b55E0712be03cE10DaCecEa4968b4A5) |

(Unichain market ile Lasna RC'nin adresi aynı çıktı: ikisi de deployer'ın kendi chain'indeki nonce 4'üyle deploy edildi.)

### Full-loop üçlüleri (market `0x306a43a2…59cd`, `results/round-1796173463.json`)
| Loop | Base origin `Reported` | Lasna `Relayed` | Unichain mirror (remote) | chain-side | wall-clock |
|---|---|---|---|---|---|
| SUSPEND | [0x7fde987a…bcbe](https://sepolia.basescan.org/tx/0x7fde987a7c55e41fa9063cbad01c4f939c5eed6d8c7d5a8424ca3864a3bcbcbe) | [0x359c76db…0d33](https://lasna.reactscan.net/tx/0x359c76dbea5d6f8f5de858518cffcd3295a9a1f0668fdf0ba92a2a79a2330d33) | [0x67d6cba9…f29b](https://sepolia.uniscan.xyz/tx/0x67d6cba9734e48e42666a9b1c530225299e2f620dceb911591e6ee5ec6f0f29b) `Suspended` | 2 s | 3282 ms |
| RESOLVE | [0xc0870efc…594b](https://sepolia.basescan.org/tx/0xc0870efc3f86d717125e22130b5730a5ccd037b34dee020d6e6846d637bb594b) | [0xc9917ef2…8548](https://lasna.reactscan.net/tx/0xc9917ef216798daadcce8a912b2a5347dec77b45f55da0590ce673a94c068548) | [0x8c2ff162…eeba](https://sepolia.uniscan.xyz/tx/0x8c2ff162fb467f79321d41f95eabd61a26fb7e04cf26c1f4bb7f51b7a2f6eeba) `Resolved` | 3 s | 3707 ms |

### Void ve claim kanıtı
| Ne | Tx |
|---|---|
| Sniper'ın geç bet'i (YES 5.000) | [0x82983a82…2929](https://sepolia.uniscan.xyz/tx/0x82983a82c617a344c461e66ebee61d76b9cb1b09c27db04a107da45e0b882929) |
| `settle` → `BetVoided` + `Settled(1, 5000)` | [0x0447497c…77f9](https://sepolia.uniscan.xyz/tx/0x0447497c5ebaf5a4235e78de8321ba30d08edd37443dc5e148065aa789b977f9) |
| Alice claim: 5.000 | [0x4079c892…6497](https://sepolia.uniscan.xyz/tx/0x4079c892f50d1689a668a234ef04eb860859f89aa98bee182d1965b53fe26497) |
| Bob claim: 0 | [0x6b1a9fdb…c836](https://sepolia.uniscan.xyz/tx/0x6b1a9fdba0bcdc47a529f6794027d5e45e48b47102960c666e8f563e2f5dc836) |
| Sniper claim: 5.000 refund | [0x46d1e70c…681d](https://sepolia.uniscan.xyz/tx/0x46d1e70c5b420b7b1ff17fe2d1f7d8fd14d5e424caf0524cb064d9e980f6681d) |

## Ölçümler (testnet'teki 3 turdan 6 loop, public RPC)
| Loop | chain-side | wall | leg1 | leg2 | exposed blocks |
|---|---|---|---|---|---|
| SUSPEND / RESOLVE (tur 1) | 3 s / 2 s | 3597 / 2708 ms | 0 / −1 | 3 / 3 | 3 / 2 |
| SUSPEND / RESOLVE (tur 2) | 3 s / 2 s | 3872 / 3573 ms | 0 / −1 | 3 / 3 | 3 / 2 |
| SUSPEND / RESOLVE (tur 3) | 2 s / 3 s | 3282 / 3707 ms | −1 / 0 | 3 / 3 | 2 / 3 |

Faz 0 ile tutarlı: Reactive aynı saniyede react ediyor (leg1 ≈ 0). Unichain'e teslim ~3 s. Callback'ler her turda sırayla geldi (önce SUSPEND, sonra RESOLVE). Faz 1'deki "callback sırası" sınırlaması pratikte görülmedi.

Maliyet: RC 6 react'te 0.085 lREACT harcadı (~0.014 / react). Unichain market'i callback ücreti olarak ~0.000001 ETH ödedi, Base market'ine hiç callback gitmediği için ödemesi 0. Borçlar sıfır.

## Yazılan script'ler
- `script/deploy.sh`: Bölüm 7'deki sıra. Idempotent (JSON'da adresi olan adımı atlıyor, wiring öncesi on-chain durumu kontrol ediyor). Bir adım başarısız olursa duruyor. `nonce too low` hatasında güvenli retry. Sonda `health.ts`.
- `scripts/health.ts`: 25 kontrol (bakiyeler, borçlar, tüm wiring eşleşmeleri, chain id'ler). Hata varsa exit 1.
- `scripts/fund-wallets.ts`: bettor'lara 0.003 ETH (karar gereği 0.01 yerine), mUSDC mint, market approve. Idempotent.
- `scripts/round.ts`: video için tek tur ve renkli timeline. `--delta`, `--late-bet`, `--no-void`, `--no-suspend`. Sonuçlar `results/round-<unix>.json`.
- `scripts/lib/loop.ts`: ölçüm çekirdeği (`measureLoop`, `printLoop`). Faz 3'teki `latency.ts` ve `sniper.ts` de bunu kullanacak.
- `scripts/lib/{deployments,tx}.ts`, `wallets.ts`'e viem `nonceManager` eklendi.

## Sorunlar ve yapılan çözümler
- **`deploy.sh` ilk denemede yarım kaldı.** Unichain public RPC'si eski nonce döndürdü (`nonce too low`). Daha kötüsü, `$(...)` içindeki hata `set -e`'yi tetiklemediği için script boş adreslerle devam etti. Hiçbir hatalı tx gönderilmedi (boş adresler parse aşamasında düştü), kayıp yok.
  - Çözüm: `step`/`send` hatada `return 1`, adres regex doğrulaması, sadece `nonce too low` için retry (bu hata tx'in yayınlanmadığını gösterdiği için güvenli).
- **Public Unichain RPC yük dengeleyicisi tutarsız node'lara gidiyor.**
  - Bir tx'in receipt'i geldikten hemen sonra aynı block başka node'da "bulunamadı" dönebiliyor.
  - Bir turda ekrana basılan settle ve payout rakamları eski bir node'dan okunmuş ve yanlıştı. Zincirdeki durum doğruydu; `BetVoided` event'i ve claim'ler kontrol edildi.
  - Çözüm: `round.ts` settle ve claim sonuçlarını artık doğrudan receipt'teki event'lerden alıyor. `getBlockTimes` retry ediyor. Hatalı JSON kaydı silindi.
- **Yerel provada `delta = 5` iken dürüst bet'ler de void edildi**, çünkü whistle'a 5 s'den yakındılar. Contract davranışı doğru. `round.ts` dürüst bet'lerden sonra `delta + 2` s bekliyor.
- Yarım kalan iki deneme market'i (`0xd14e…`, `0xef69…`) testnet'te açık/settle edilmemiş kaldı. Sadece mock mUSDC içeriyorlar, zararsız.

## Karar gerektiren konular
1. **Alchemy RPC artık "önerilen" değil "gerekli".** Faz 3'te 50 tur + ablation sırasında public Unichain RPC'nin stale node sorunu hem ölçümleri (wall-clock'a ~1 s ekliyor) hem de script akışını bozabilir. Faz 3'ten önce `.env`'ye `BASE_SEPOLIA_RPC` ve `UNICHAIN_SEPOLIA_RPC` için Alchemy URL'leri girilmeli.
2. Kalan bütçe: deployer Base 0.036 ETH, Unichain 0.036 ETH, Lasna 15.7 lREACT. RC'de 4.9 lREACT (~350 react'e yeter). Faz 3 için yeterli.

## Sıradaki faz (Faz 3: deneyler) için hazırlık
- [İNSAN] **Alchemy RPC URL'leri `.env`'ye** (yukarıdaki 1. madde)
- [İNSAN] Faz 3'e geçiş onayı
