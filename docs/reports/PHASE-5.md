# PHASE 5 Raporu — 2026-12-05 00:50 (İstanbul)

## Durum
TAMAMLANDI (Claude tarafı). Kalan tek adım İNSAN'da: DoraHacks formunu [SUBMISSION.md](../SUBMISSION.md) ile doldurup submit etmek. Son teslim: 5 Ara 2026, 23:00 İstanbul.

## Kabul kriterleri
- [x] **Video < 3 dk, YouTube'da unlisted:** https://youtu.be/dYHb1saWhfg (2:08, 1080p). Ses yok; İngilizce altyazılar videoya gömülü ve ayrıca `.srt` olarak yüklendi.
- [x] **Repo public:** https://github.com/erdemasik001/lastcall. Public yapmadan önce git geçmişinin tamamında secret taraması yapıldı (mnemonic, Alchemy key, Etherscan key, `.env`, plan dosyası): 0 eşleşme. Anonim `git clone --recursive` çalışıyor.
- [x] **Video linki README'de** (üstte ve Links bölümünde) ve SUBMISSION.md'de.
- [ ] **DoraHacks submission** (İNSAN).

## Yapılanlar
- **`docs/VIDEO_SCRIPT.md`** ve **`docs/SUBMISSION.md`**: storyboard ve kopyala-yapıştır form metni.
- **Stretch S2, canlı monitör (`npm run ui`):** Kullanıcının onayıyla eklendi; arkify'ın tasarım dili kullanıldı, kod sıfırdan yazıldı.
  - Framework yok; esbuild ile bundle'lanıyor.
  - Yerel bir JSON-RPC proxy'si var; API key'ler `.env`'de kalıyor, tarayıcıya gitmiyor.
  - Base, Lasna ve Unichain'i aynı anda izliyor ve en yeni mirror market'i takip ediyor.
  - Stale-window sayacını canlı gösteriyor; her bacak explorer linkiyle listeleniyor.
  - Bet tablosu her bahsin whistle'dan önce mi sonra mı geldiğini ve void edilip edilmediğini gösteriyor; altında ölçüm ve ablation sonuçları var.
  - Doğrulama: UI saati harness ile aynı sonucu veriyor (M2: UI 2.398 s, harness 2400 ms).
- **Video, otomatik çekim:**
  - Headless Chrome'dan CDP screencast ile kare yakalandı. M0 ve M2 sniper turları canlı testnet'te koşturuldu; terminal çıktısı UI'nin yanında bir panelde gösterildi.
  - Altyazılar Swift/AVFoundation ile H.264 MP4'e gömüldü.
  - Zincir üstü kanıt sahneleri: Reactscan'de callback zinciri (REQUESTED → CONFIRMED), Blockscout'ta `Resolved(remote = true)`.
- **`fix(scripts)`:** Lasna yazma işlemlerine 1 gwei priority fee eklendi.

## Videodaki turlar (tx'ler zincirde)
| Mod | Sonuç |
|---|---|
| M0 (keeper, 15 s) | sniper dahil, P&L +1250 · Alice 750 · window 15680 ms |
| M2 (LastCall) | sniper void, P&L 0 · Alice 2000 · window 2400 ms |

Bu turlar `--no-save` ile koşturuldu. `results/*.csv` ve README'deki istatistikler değişmedi.

## Sorunlar ve yapılan çözümler
- **UI olayları saniyelerce geç görüyordu.** İki sebebi vardı:
  - viem'in `getBlockNumber` sonucunu varsayılan olarak 4 s önbelleğe alması. Çözüm: `cacheTime: 0`.
  - Gizli tarayıcı panelinde timer'ların yavaşlatılması. Çözüm: kayıt, throttling'i kapalı headless Chrome'da yapıldı.

  Bu iki sebep bulunana kadar suç yanlışlıkla public Base RPC'ye atılmıştı. Ölçünce RPC'lerin logları blok başına 45–170 ms içinde verdiği görüldü.
- **İlk kayıt denemesi Alchemy rate limit'ine takıldı.** İki UI sekmesi hızlı polling yapıyordu ve sniper da aynı limiti kullanıyordu. Çözüm: UI'nin Base okumaları public endpoint'e alındı, polling yavaşlatıldı.
- **Lasna RPC'si bazen 0 tip öneriyor**, `rc.setPaused(false)` bu yüzden bir kez reddedildi. RC, sonraki turun başında unpause edildi; kalıcı çözüm `scripts/lib/tx.ts` içinde.
- **Blockscout tx detay sayfasında kumar reklamı vardı.** Videoda onun yerine Logs sekmesi gösterildi; decode edilmiş event daha iyi bir kanıt.
- **M0'da UI kapanışı ~16.5 s gösterdi**, harness 15.7 s ölçtü. Chain-side değer 17 s. Bu yüzden altyazıda sayı verilmedi, "more than 15 seconds" yazıldı.

## Sıradaki adım (İNSAN)
1. Gizli pencerede repoyu aç; README'nin ve mermaid diyagramının render edildiğini kontrol et.
2. DoraHacks formunu [SUBMISSION.md](../SUBMISSION.md) ile doldur ve Submit'e bas.
