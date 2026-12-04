# LastCall — demo video script (< 3:00)

Seslendirme metinleri İngilizce, yönergeler Türkçe. Toplam seslendirme ~370 kelime, normal hızda ~2:40.

## Çekimden önce (10 dk)

1. **Ekranda secret görünmemeli:**
   - Alchemy ve Etherscan dashboard sekmelerini kapat.
   - `.env`'yi hiçbir editörde açık bırakma.
   - Terminal geçmişinde key görünmesin. Temiz bir terminal sekmesi aç ve `clear` yap.
2. Terminal: büyük font (~18–20 pt), koyu tema, pencere ekranın sol yarısında. Tarayıcı sağ yarıda.
3. Repo klasöründe her şeyin sağlıklı olduğunu kontrol et:
   ```bash
   cd /Users/erdemasik/Desktop/projects/LastCall && npm run -s health | tail -1
   ```
   `HEALTHY` görmelisin.
4. Tarayıcıda önceden aç (sekme sırasıyla):
   - GitHub'da README (repo private olsa da sen giriş yaptığın için görünür). Mermaid diyagramı ve histogram burada render ediliyor.
   - `results/RESULTS.md` (GitHub)
5. Kayıt: `Cmd + Shift + 5` → "Tüm Ekranı Kaydet" veya bir pencere seç. Mikrofonu "Seçenekler"den aç.

Komut çıktıları gerçek zamanlı. M0 sahnesindeki ~30 saniyelik bekleme (keeper 15 s) kurguda hızlandırılabilir veya kesilebilir. Her komutu çekimden önce bir kez prova et: hepsi testnet'te, gerçek tx atıyor ve tur başına birkaç saniye sürüyor.

---

## 0:00–0:20 — Problem

**Ekran:** README'nin en üstü, sonra "The problem" bölümündeki derbi örneği.

> Prediction markets are going multi-chain. The same market — "Will Galatasaray win the derby?" — is open on Base and on Unichain. The oracle lives on Base. When the final whistle blows and the result is written on Base, the Base market closes instantly. But the Unichain copy has no idea. It is still taking bets. Anyone watching Base can bet on a result they already know.

## 0:20–0:50 — M0: no protection

**Ekran:** terminal. Komutu yaz, Enter'a bas:

```bash
npm run -s sniper -- --modes M0 --rounds 1 --no-save
```

Beklenen çıktı: `M0 #1  sniper in  P&L +1250  Alice 750  window ~15600ms`, altında 4 explorer linki.

**Sonra:** "Uni sniper claim" linkine tıkla (Uniscan). Sniper'ın 6.250 mUSDC aldığını göster.

> Here is the baseline. Reactive is switched off, and a keeper closes the Unichain market after fifteen seconds. Alice bet 3,000 on YES, Bob 2,000 on NO. The result is YES. Our sniper watches Base every 100 milliseconds and fires a pre-signed 5,000 bet on Unichain the moment it sees the result. It gets in, and walks away with 1,250 of profit — taken straight from Alice, the honest winner.

## 0:50–1:40 — LastCall: the full loop

**Ekran:** terminal.

```bash
npm run -s round
```

Beklenen çıktı: SUSPEND ve RESOLVE için üçer satırlık timeline:
- `[+0.000s] Base Reported`
- `[+~1.3s] Lasna Relayed`
- `[+~2.2s] Uni Suspended/Resolved (remote)`

Alttaki `stale window: … ms` satırını işaret et.

**Sonra:** RESOLVE bloğundaki üç linki sırayla aç:
1. Basescan'de `Reported` event'i
2. Reactscan'de `Relayed` ve callback
3. Uniscan'de `Resolved` (remote = true)

> Now LastCall. The oracle on Base emits a Reported event carrying the result and its timestamp. A Reactive contract on Lasna is subscribed to that event. It reacts in the same second and requests a callback to the Unichain market. The callback proxy delivers it, and the mirror closes — about two seconds after the whistle on Base. No keeper, no second key: the Unichain market only accepts this from our reactive contract, through the callback proxy. Here are the three transactions: origin on Base, react on Lasna, destination on Unichain.

## 1:40–2:20 — Results

**Ekran:** önce terminal (M2 canlı), sonra GitHub'da README'nin "Latency results" ve "Sniper ablation" bölümleri.

```bash
npm run -s sniper -- --modes M2 --rounds 1 --no-save
```

Beklenen çıktı: `M2 #1  sniper in → voided  P&L 0  Alice 2000`.

> Two seconds is fast — but is it enough? We ran the same sniper against three setups, ten rounds each. With no protection, the sniper wins 1,250 every time. With Reactive speed alone, it still wins every time: two seconds is still one or two Unichain blocks. That is why LastCall has a second layer. The callback carries the origin timestamp, and at settlement every bet placed inside the stale window is voided and refunded. Sniper profit: zero. Alice gets her fair 5,000. Across fifty measured rounds, the full loop took 2.0 seconds at the median and 2.7 at p95.

**Ekranda göster:** histogram ve ablation tablosu (M0 / M1 / M2: +1.250 / +1.250 / 0).

## 2:20–2:50 — Architecture and next steps

**Ekran:** README'deki mermaid mimari diyagramı, sonra "Reactive integration" bölümü.

> The design is symmetric. Both chains have an oracle and a market, and one Reactive contract subscribes to both. Omni matters here: legacy Reactive had seven-second blocks, Omni reacts in about one. A shorter window means a smaller void tolerance, so fewer honest bets get refunded by mistake. Next steps: plug in a real oracle like UMA or Chainlink, and add in-play suspend and resume. LastCall — every second counts, and the last one is ours.

---

## Yükleme

1. Videoyu kontrol et: süre **3:00'ün altında** olmalı, ekranda secret görünmemeli.
2. YouTube → Yükle → Görünürlük: **Liste dışı (Unlisted)**.
3. Başlık: `LastCall — past-posting protection for cross-chain prediction markets (Reactive Omni Buildathon)`
4. Linki [`docs/SUBMISSION.md`](SUBMISSION.md) dosyasındaki "Video" alanına ve README'nin en altındaki "Demo video" satırına koy. README'yi istersen ben güncellerim, linki yazman yeterli.
