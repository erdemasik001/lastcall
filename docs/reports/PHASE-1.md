# PHASE 1 Raporu — 2026-12-02 (İstanbul)

## Durum
TAMAMLANDI

## Kabul kriterleri
- [x] **`forge test` tamamen yeşil (fuzz dahil):** 67/67 test (5 suite). `testFuzz_Conservation` 256 turda yeşil, ayrıca 5.000 turla da denendi ve yeşil.
- [x] **Coverage `src/` için ≥ %90:** `forge coverage --no-match-coverage 'probe|test|lib'` sonucu **%100 line (224/224)**, %99.2 statement, %96.7 branch, %100 function.
- [x] **`forge fmt --check` temiz.** `forge build` ve `forge lint src` uyarı vermiyor.
- [x] **Derbi testleri birebir doğru rakamları veriyor:**
  - `test_Claim_DerbyNumbers_WithVoid`: Alice **5.000**, Bob 0, Sniper **5.000** (sadece refund, P&L 0)
  - `test_Claim_DerbyNumbers_WithoutVoid`: Alice **3.750**, Bob 0, Sniper **6.250** (+1.250)

## Yazılan contract'lar
| Dosya | Özet |
|---|---|
| `src/interfaces/ILastCallMarket.sol` | `applyLocal` / `applyRemote` + file-level sabitler (`KIND_*`, `OUTCOME_*`) |
| `src/OutcomeOracle.sol` | Reporter rolü. `_report` local market'i aynı tx'te kapatıyor ve `Reported` emit ediyor. `setMarket` tek seferlik. `rebroadcast` aynı `at` ile yeniden emit ediyor. |
| `src/LastCallMarket.sol` | Parimutuel YES/NO market. `AbstractCallback` + `Ownable`. `applyRemote` iki modifier'la korunuyor ve hatalı input'ta revert etmek yerine `Ignored(id, reason)` emit ediyor. Void taraması `settle()`'da, paginated. |
| `src/LastCallReactive.sol` | İki oracle'ın `Reported` event'ine subscribe oluyor. `react()` her raporu diğer chain'lerin market'ine `requestCallbackV_1_0` ile iletiyor ve `Relayed` emit ediyor. `setPaused` (M0), `setCallbackGasLimit`, `coverDebt`. |
| `src/MockUSDC.sol` | 6 decimal, public mint (sadece testnet) |

Sadece Omni API kullanıldı. Legacy isimler (`vm`, `service`, `rvmIdOnly`, `emit Callback` vb.) hiçbir yerde yok.

## Testler
| Suite | Test | Neyi kapsıyor |
|---|---|---|
| `LastCallMarket.t.sol` | 30 | Bölüm 8'in 14 maddesinin hepsi + guard'lar, `Ignored` reason kodları, `adminClose`, home-chain settle, native fon, fuzz |
| `LastCallReactive.t.sol` | 12 | Bölüm 8'in 6 maddesinin hepsi (MockSystem `vm.etch` ile) + market'i olmayan chain'i atlama, gas limit, admin guard'ları |
| `OutcomeOracle.t.sol` | 10 | Bölüm 8'in 3 maddesi + reporter/owner guard'ları, `AlreadyReported`, mirror chain'de revert |
| `EndToEnd.t.sol` | 1 | Tek EVM'de chain id değiştirerek tam derbi senaryosu: Base oracle → RC `react` → proxy (RC adresi enjekte) → Unichain mirror → sniper void, Alice 5.000 |
| `probe/Probe.t.sol` | 14 | Faz 0 probe'ları |

`testFuzz_Conservation` neyi doğruluyor: 1–40 rastgele bet, 0–5 s `delta`, rastgele suspend/resolve zamanları, `voidEnabled` açık/kapalı, rastgele outcome.
- Bir bet ancak ve ancak `voidEnabled && ts + delta ≥ cutoff` ise void ediliyor.
- `previewPayout == claim`
- `Σ payout ≤ yatırılan` ve `yatırılan − Σ payout < bettor sayısı`
- Contract bakiyesi = rounding dust

## Gas (forge gas report)
| Fonksiyon | median | max |
|---|---|---|
| `applyRemote` (callback) | 38.5k | **55.6k** (300k gas limitinin çok altında) |
| `bet` | 107k | 175k |
| `settle` | 44k | 740k (40 bet void, paginated) |
| `claim` | 75k | 77k |
| `LastCallReactive.react` | 39k | 291k |

## Spesifikasyondan bilinçli küçük sapmalar
1. **`Market.cursor` anlamı:** Spec'te "kalan bet sayısı" olarak geçiyor. Burada "sondan taranmış bet sayısı" olarak tutuldu. İlk çağrıda `bets.length` ile başlatmak için ek bir bayrak gerekmiyor, sonuç aynı.
2. **`OutcomeOracle` aynı kind'ı ikinci kez raporlamayı reddediyor (`AlreadyReported`).** Sonucun sonradan değiştirilmesini engelliyor. Retry yolu `rebroadcast`.
3. **Ek event'ler:** `MarketCreated`, `BetVoided`, `AdminClosed`. Harness ve video için. `Ignored` reason kodları public sabit.
4. **Ek view'lar:** `getMarket`, `getBet`, `betCount`, `stakeOf`, `chainCount`. TS script'leri için.
5. **`LastCallReactive.react` önce bütün `Relayed` event'lerini, sonra callback isteklerini yapıyor.** Lint'in reentrancy-events uyarısı için. Davranış aynı.

## Bilinen sınırlamalar (README'ye girecek)
- **Callback sırası:** RESOLVE callback'i SUSPEND'den önce gelirse, sonradan gelen SUSPEND `Ignored` olur ve cutoff `resolveAt` kalır. Bu durumda suspend ile resolve arasındaki bet'ler void edilmez. Aynı RC'den aynı chain'e giden callback'lerin sıralı geldiği varsayılıyor. Faz 2'de testnet'te gözlemlenecek.
- `adminClose` sadece M0 deneyi için ve `resolveAt` olarak local zamanı kullanıyor.

## Karar gerektiren konular
- Yok. Faz 0'daki kararlar uygulandı: `LASTCALL_PLAN.md` `.gitignore`'da. Fonlama miktarları Faz 2'de düşürülecek. Base ms kolonu Faz 3'te eklenecek.

## Sıradaki faz (Faz 2: deploy + manuel uçtan uca test) için hazırlık
- Bakiyeler yeterli: Base ~0.045, Unichain ~0.045 ETH, Lasna ~18.8 lREACT. Plan: RC'ye 5 lREACT, market'lere 0.005 ETH, bettor'lara 0.003 ETH.
- [İNSAN] Faz 2'ye geçiş onayı
- [İNSAN] (Faz 3'ten önce) Alchemy RPC URL'leri `.env`'ye
