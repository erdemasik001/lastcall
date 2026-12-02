# PHASE 0 Raporu — 2026-12-02 03:50 (İstanbul)

## Durum
TAMAMLANDI

## Kabul kriterleri
- [x] **En az bir full loop tx hash üçlüsü** (Base `Ping` → Lasna react → Unichain `Pong`): 5/5 ping'in hepsinde üçlü tamamlandı (aşağıdaki tablo, `results/probe-loop.csv`).
- [x] **Tek react'ten iki callback (Unichain + Base): EVET.** 5/5 ping'de tek `react()` içinde istenen iki `requestCallbackV_1_0` callback'inin ikisi de geldi.
- [x] **İlk latency rakamları:** aşağıda. Base → Unichain chain-side 2–3 s, wall-clock p50 4.2 s (public RPC). Base → Base chain-side 0.8–1.6 s.
- [x] **Block timestamp çözünürlüğü raporu:** `results/probe-blocktime.md` (özet aşağıda).
- [x] **`evm_version` gerekli mi?: HAYIR.** `ProbeReactive`, solc 0.8.29'un varsayılan evm_version'ıyla Lasna'ya `forge create --broadcast` ile sorunsuz deploy edildi.

Ek olarak:
- [x] Repo iskeleti, `forge install` (forge-std v1.17.0, openzeppelin v5.7.0, reactive-lib-omni v0.1.0, `foundry.lock`)
- [x] reactive-lib-omni API'si Bölüm 4 ile birebir doğrulandı. Legacy isim yok.
- [x] Probe testleri 14/14 yeşil, `forge fmt --check` temiz, `forge lint` uyarısı yok, `tsc --noEmit` temiz
- [x] `deploy-probe.sh` idempotent. Önce yerel anvil'de, sonra testnet'te çalıştı.
- [x] Lasna `PingSeen` event'i normal `eth_getLogs` ile görünüyor. Yani RC event'leri (ileride `Relayed`) public RPC'den izlenebilir.

## On-chain kanıt

### Contract'lar
| Ne | Chain | Adres |
|---|---|---|
| ProbeOrigin | Base Sepolia | [0x16684E36Ef87FF1BE025BA666931035c2608CB60](https://sepolia.basescan.org/address/0x16684E36Ef87FF1BE025BA666931035c2608CB60) |
| ProbeReactive | Lasna | [0x16684E36Ef87FF1BE025BA666931035c2608CB60](https://lasna.reactscan.net/address/0x16684E36Ef87FF1BE025BA666931035c2608CB60) |
| ProbeCallback | Base Sepolia | [0xF100DBba523E3FBbB2057D954f29790d0fB438B1](https://sepolia.basescan.org/address/0xF100DBba523E3FBbB2057D954f29790d0fB438B1) |
| ProbeCallback | Unichain Sepolia | [0x16684E36Ef87FF1BE025BA666931035c2608CB60](https://sepolia.uniscan.xyz/address/0x16684E36Ef87FF1BE025BA666931035c2608CB60) |

(Üç chain'de aynı adres çıkması normal: deployer'ın her chain'deki ilk tx'i nonce 0 ile yapıldı.)

### Full loop üçlüsü (ping #1)
| Adım | Chain | Tx |
|---|---|---|
| Origin `Ping` | Base Sepolia | [0x32f550c2…e67d](https://sepolia.basescan.org/tx/0x32f550c25b552f4ec6e37c93643f5d000532f250c2979a6a1716d5f8f613e67d) |
| `react()` → `PingSeen` | Lasna | [0xaeaa0ce1…3786](https://lasna.reactscan.net/tx/0xaeaa0ce19aeac842ef90efe11d3154bbfcbd5af0810ec369942a251e1e613786) |
| Callback `Pong` | Unichain Sepolia | [0xb22d635f…c177](https://sepolia.uniscan.xyz/tx/0xb22d635f91d27a3b2e9d1d5e7bc631837a7549975fa5089ec8963e640347c177) |
| Callback `Pong` (aynı react'ten 2.) | Base Sepolia | [0xda24ade5…076f](https://sepolia.basescan.org/tx/0xda24ade5d23d6715451dad4574781f81c8b0de61193f4261bf275dff394b076f) |

Geri kalan 4 ping'in üçlüleri `results/probe-loop.csv` içinde.

## Ölçümler

### Probe loop (N = 5, `POLL_MS = 150`, public RPC'ler)
| Metrik | Değerler (ping 1–5) | p50 | max |
|---|---|---|---|
| Base → Unichain `window_wall_ms` | 4490, 4222, 3307, 3583, 4477 | **4222 ms** | 4490 ms |
| Base → Unichain `window_chain_s` (ts_uni − ts0) | 3, 3, 2, 2, 3 | **3 s** | 3 s |
| Base → Base `window_wall_ms` | 1798, 1532, 900, 1510, 1808 | 1532 ms | 1808 ms |
| Base → Base chain-side, `timestampMs` ile | 1600, 1600, 800, 1400, 1600 | **1600 ms** | 1600 ms |
| leg1 = ts1 − ts0 (Base → Lasna, saniye) | 0, 0, −1, 0, 0 | 0 s | 0 s |
| leg2 = ts_uni − ts1 (Lasna → Unichain, saniye) | 3, 3, 3, 2, 3 | 3 s | 3 s |

Yorum:
- **Reactive tarafı hızlı.** Lasna, origin event'iyle aynı saniyede react ediyor (leg1 ≈ 0; −1 sequencer saatleri arasındaki saniye yuvarlamasından).
- **Darboğaz destination teslimi.** Unichain'e callback 2–3 s sürüyor, Base'e 0.8–1.6 s. Unichain'in 1 s block süresi ve relayer gecikmesi etkili olabilir.
- Unichain'de wall (4.2 s) ile chain-side (3 s) arasındaki ~1.2 s fark, public Unichain RPC'sinin head gecikmesinden geliyor (blocktime probe'unda ~2.4 s ölçülmüştü). **Alchemy RPC wall-clock rakamını iyileştirir.**
- Plandaki "stale pencere ~1–3 s" hedefi chain-side ölçümde tutuyor.

### Maliyet (5 ping, her biri 1 react + 2 callback)
| Kalem | Toplam | Birim başına |
|---|---|---|
| RC (Lasna) | 0.07547 lREACT | **~0.015 lREACT / react** (2 callback isteğiyle). Tek react tx'i 110.577 gas @ 100 gwei |
| Base callback contract'ı | 0.0000028 ETH | ~5.6e-7 ETH / callback |
| Unichain callback contract'ı | 0.0000007 ETH | ~1.4e-7 ETH / callback |

Bütçeye etkisi:
- Faz 3'te ~200 react ≈ 3 lREACT. Elde 21 lREACT var, rahat.
- Callback ücretleri ihmal edilebilir. Market contract'ına 0.02 ETH fazlasıyla yeter.
- L2'lerde 0.05 ETH, plandaki tüm fonlamaları karşılıyor.

### Block timestamp probe
| Chain | `block.timestamp` birimi | Δts min/med/max | Aynı ts'i paylaşan block (29 aralıktan) | RPC head gecikmesi | Canlı head güncellemesi |
|---|---|---|---|---|---|
| Base Sepolia | **saniye** | 0 / 0 / 1 s | **24** | ~1.8 s | ~240 ms/block |
| Unichain Sepolia | saniye | 1 / 1 / 1 s | 0 | ~2.4 s | ~1.0–1.3 s |
| Lasna | saniye | 1 / 1 / 2 s | 0 | ~2.5–3.1 s | ~4 sn'lik patlamalar |

1. **Base Sepolia'da block süresi 200 ms**, ama `block.timestamp` saniye çözünürlüklü (bir saniyedeki ~5 block aynı ts'i paylaşıyor). Kural 8 doğrulandı. `delta = 1 s` uygun.
2. **Base RPC standart dışı `timestampMs` alanı döndürüyor** ve bu alan her block'ta tam +200 ms artıyor. EVM'de yok, ama ölçüm için ms hassasiyetli chain-side zaman veriyor (yukarıdaki Base → Base satırı bununla hesaplandı).
3. Lasna public RPC'si head'i ~4 sn'lik patlamalarla güncelliyor. Lasna için wall-clock (`w1`) yerine block ts (`ts1`) kullanılmalı.

## Sorunlar ve yapılan çözümler
- `forge create --json` çıktısı çok satırlı, lint metni stderr'de → `deploy()` sadece stdout'u `jq` ile parse ediyor.
- Unquoted mnemonic bash `source` ile kırılıyor → `source` kullanmayan bir `load_env` yazıldı.
- `script/lib.sh` zsh'de `bad substitution` veriyordu → bash olmayan shell'de net bir hata mesajıyla duruyor. zsh'den `bash -c '…'` ile çağrılmalı.
- Alchemy Sepolia faucet'i mainnet bakiyesi istiyor → Google Cloud + PoW faucet kullanıldı.
- Base ve Unichain ETH'si resmî OP Stack `L1StandardBridge.depositETH` ile Sepolia'dan bridge edildi (~5 dk). Adresler: Unichain için superchain-registry, Base için docs.base.org. İkisinin de Sepolia'da kodu doğrulandı.
  - Base: [0x0f997c8a…4db4](https://sepolia.etherscan.io/tx/0x0f997c8a1fe24aca63081f7be22c26ea637b83fd75cd5a6bd299d2fc98b14db4)
  - Unichain: [0x1067dcbd…0e4c](https://sepolia.etherscan.io/tx/0x1067dcbd93b76efbf70ded9450437b1aa2425ef170b0324be54acf3489940e4c)
  - lREACT faucet: [0xecf8e888…a36a](https://sepolia.etherscan.io/tx/0xecf8e888b5be605e98fc3eea2eb1415279cd3b6b2c6d87d1f6de43a8aadaa36a)

## Karar gerektiren konular
1. **`LASTCALL_PLAN.md` repoya girsin mi?** Repo public olacak. Önerim `.gitignore`'a eklemek. Şu an commit dışında.
2. **`latency.csv`'ye Base ms kolonu:** `ts0_ms` (ve ters yönde `ts2_ms`) eklensin mi? Mevcut kolonlar aynı kalır. Önerim: evet.
3. **Alchemy RPC:** Unichain wall-clock ölçümünde public RPC ~1.2 s ekliyor. Faz 3'ten önce `.env`'ye Alchemy URL'leri girilmeli.
4. **Fonlama miktarları:** Callback ücretleri ihmal edilebilir. Market contract'ına 0.02 ETH yerine 0.005 ETH yeterli. Bettor cüzdanlarına 0.01 yerine 0.003. Önerim: L2 bakiyesini korumak için düşür.

## Bakiyeler (Faz 0 sonu)
Deployer: Base ~0.045 ETH · Unichain ~0.045 ETH · Lasna ~18.8 lREACT · Sepolia ~0.0125 ETH.
Probe contract'larında: RC 1.92 lREACT, callback'lerde 0.005'er ETH. İstenirse `withdrawNative` ile geri çekilebilir.

## Sıradaki faz (Faz 1: contract'lar + testler) için hazırlık
- [İNSAN] Faz 1'e geçiş onayı
- [İNSAN] (Faz 3'ten önce) Alchemy RPC URL'leri `.env`'ye
- [İNSAN] (opsiyonel, teşhis için) `claude mcp add --transport http reactive-mcp https://mcp.rnk.dev/mcp`
