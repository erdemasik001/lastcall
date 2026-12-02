# PHASE 0 Raporu — 2026-12-02 03:20 (İstanbul) · ARA RAPOR

## Durum
KISMEN. Kod tarafı hazır ve yerelde doğrulandı. On-chain probe, `[İNSAN]` adımlarını (faucet, `.env`, Reactive MCP) bekliyor.

## Kabul kriterleri
- [ ] En az bir full loop tx hash üçlüsü (Base `Ping` → Lasna react → Unichain `Pong`): **fon bekleniyor.** Script'ler hazır (`script/deploy-probe.sh`, `scripts/probe-loop.ts`). Üç yerel anvil (chain id 84532 / 1301 / 5318007) ve sahte relayer ile uçtan uca 3/3 başarılı.
- [ ] Tek react'ten iki callback (Unichain + Base): **fon bekleniyor.** `ProbeReactive` tek `react()` içinde hedef başına bir `requestCallbackV_1_0` çağırıyor. Hedefler owner tarafından ayarlanabiliyor (`clearTargets` + `addTarget` ile tek callback'e düşülebilir).
- [ ] İlk latency rakamları (5 ping için `window_wall_ms`): **fon bekleniyor.**
- [x] Block timestamp çözünürlüğü raporu: `results/probe-blocktime.md` (aşağıda özet).
- [ ] `evm_version` gerekli mi?: **fon bekleniyor.** Lasna deploy'u varsayılan evm_version ile denenecek.

Ek olarak tamamlananlar:
- [x] Repo iskeleti (Bölüm 5), `git init`, `.gitignore`, `.env.example`, `foundry.toml`, `remappings.txt`
- [x] `forge install`: forge-std v1.17.0, openzeppelin-contracts v5.7.0, reactive-lib-omni v0.1.0 (`foundry.lock`)
- [x] reactive-lib-omni API'si Bölüm 4'teki kopya kağıdıyla birebir doğrulandı (`requestCallbackV_1_0`, `onlySystem`, `onlyServiceProvider`, `onlyCallbackSender`, `_coverDebt`, `REACTIVE_IGNORE`). Legacy isim kullanılmadı.
- [x] Probe contract'ları + `test/mocks/MockSystem.sol` + `test/probe/Probe.t.sol`: **14/14 test yeşil**, `forge fmt --check` temiz, `forge lint` uyarısı yok
- [x] TS altyapısı: `scripts/lib/{config,chains,contracts,wallets,watch,log}.ts`, `npx tsc --noEmit` temiz
- [x] RPC doğrulaması: chain id'ler doğru (84532 / 1301 / 5318007 / 11155111). Callback proxy'lerinde ve `0x8888…8888` system contract'ında kod var. Explorer'lar erişilebilir (Basescan otomatik isteklere Cloudflare 403 dönüyor, tarayıcıda normal).
- [x] `deploy-probe.sh` yerel anvil'de uçtan uca çalıştı ve idempotent (ikinci çalıştırmada 0 tx)

## On-chain kanıt
| Ne | Chain | Adres / Tx | Explorer linki |
|---|---|---|---|
| — | — | Fon gelince doldurulacak | — |

## Ölçümler: block timestamp probe (30 ardışık block + 12 sn canlı örnekleme, public RPC)
| Chain | `block.timestamp` birimi | Δts min/med/max | Aynı ts'i paylaşan block (29 aralıktan) | RPC head'inin yerel saate göre gecikmesi | Canlı head güncellemesi |
|---|---|---|---|---|---|
| Base Sepolia | **saniye** | 0 / 0 / 1 s | **24** | ~1.8 s | ~240 ms/block |
| Unichain Sepolia | saniye | 1 / 1 / 1 s | 0 | ~2.4 s | ~1.0–1.3 s |
| Lasna | saniye | 1 / 1 / 2 s | 0 | ~2.5–3.1 s | **~4 sn'lik patlamalar** (head 4 block birden ilerliyor) |

Bulgular:
1. **Base Sepolia'da block süresi gerçekten 200 ms**, ama `block.timestamp` saniye çözünürlüklü. Bir saniyedeki ~5 block aynı timestamp'i paylaşıyor. Bölüm 0 / kural 8 doğrulandı: timer ve deadline için timestamp kullanmak doğru. `delta = 1 s` bu çözünürlüğü tolere ediyor.
2. **Base RPC standart dışı bir `timestampMs` alanı döndürüyor** ve bu alan her block'ta tam +200 ms artıyor. Bu değer EVM'de yok (contract göremez), ama ölçümde Base tarafı için ms hassasiyetli chain-side zaman veriyor. `watch.ts` bu alanı `blockTimestampMs` olarak topluyor.
3. **Lasna public RPC'si head'i ~4 saniyelik patlamalarla güncelliyor.** Bu yüzden Lasna'da wall-clock (`w1`) güvenilir değil. `leg1` / `leg2` için block ts (`ts1`) kullanılmalı. Ana metrik `window_wall_ms` = Base → Unichain olduğu için bundan etkilenmiyor.

## Sorunlar ve yapılan çözümler
- `forge create --json` çıktısı çok satırlı ve lint uyarıları stderr'e yazılıyor → `deploy()` sadece stdout'u `jq` ile parse ediyor.
- Unquoted mnemonic (boşluklu) bash `source` ile kırılıyor → `script/lib.sh` içinde `source` kullanmayan bir `load_env` yazıldı (tırnaklı, tırnaksız ve satır sonu yorumlu değerlerle test edildi).
- Foundry testinde `vm.prank` bir sonraki external view çağrısına harcanıyordu (2 test) → log struct'ı prank'ten önce kuruluyor.

## Karar gerektiren konular
1. **`LASTCALL_PLAN.md` repoya girsin mi?** Repo public olacak. Seçenekler: A) commit et (şeffaflık), B) `.gitignore`'a ekle. Önerim: B. Şu an commit dışında bırakıldı.
2. **Base `timestampMs` metriği:** `latency.csv`'ye Base tarafı için `ts0_ms` kolonu eklensin mi (plan şemasına ek, mevcut kolonlar aynı kalır)? Önerim: evet, özellikle S1 (ters yön) ve sniper deneyi için.
3. **Probe fonlama miktarları:** RC için `PROBE_RC_VALUE=2ether` (2 lREACT), callback contract'ları için `PROBE_CB_VALUE=0.005ether`. Ana deploy'dan önce probe'lar `withdrawNative` ile boşaltılabilir.

## Sıradaki adım için hazırlık: `[İNSAN]` checklist
1. **`.env` oluştur:** `cp .env.example .env`. `MNEMONIC` alanına **sadece bu hackathon için açılmış** bir test mnemonic'i yaz (tırnaklı ya da tırnaksız olabilir). Base ve Unichain için Alchemy RPC URL'lerini `BASE_SEPOLIA_RPC` ve `UNICHAIN_SEPOLIA_RPC` alanlarına koy (public RPC'ler de çalışıyor ama rate limit var).
2. **Adresleri ve bakiyeleri gör:** `npx tsx scripts/balances.ts` (index 0–3 adresleri ve 4 chain'deki bakiyeler).
3. **Faucet (deployer = index 0):**
   - Base Sepolia ≥ 0.15 ETH, Unichain Sepolia ≥ 0.15 ETH (Alchemy/QuickNode faucet'i ya da Sepolia'dan bridge)
   - Lasna ≥ 15 lREACT: Ethereum Sepolia'da `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` adresine SepETH gönder (1 SepETH = 100 lREACT, **tek tx'te en fazla 5 SepETH**). Örnek: 0.2 SepETH → 20 lREACT.
4. **Reactive MCP:** terminalde `claude mcp add --transport http reactive-mcp https://mcp.rnk.dev/mcp` çalıştır, sonra Claude Code oturumunu yeniden başlat.
5. Bunlar bitince Claude Code şunları çalıştıracak:
   `./script/deploy-probe.sh` → `npx tsx scripts/probe-loop.ts --pings 5` → bu raporun kalan kriterleri doldurulur.
