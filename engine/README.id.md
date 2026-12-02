# GAPDAY engine

Engine buat web GAPDAY: ngukur gerak harga saham tokenized di Robinhood Chain selama bursa AS tutup, terus ngebandinginnya sama harga buka bursa berikutnya. Ada game tebakan pakai poin, leaderboard, dan kartu hasil.

## Cara jalanin

```powershell
cd engine
npm install
copy .env.example .env   # opsional, isi ADMIN_TOKEN dll
npm start                # API di http://127.0.0.1:8787
npm test                 # 23 tes
```

Pertama kali jalan, engine:
1. Ngambil 205 saham tokenized dari registry Robinhood.
2. Nyari semua pool Uniswap v4 saham/USDG dan saham/ETH (scan seluruh chain).
3. Backfill swap `BACKFILL_DAYS` hari ke belakang (default 9).

Run pertama butuh sekitar 40 menit: kurang lebih 20 menit buat nyari pool (13 ribuan pool) dan 20 menit buat backfill 6 hari (sekitar 236 ribu swap). Semua kesimpen di `data/engine.db`, jadi run berikutnya langsung lanjut dari terakhir. Habis itu, engine update tiap 5 detik. Butuh Node 22.13 ke atas (pakai SQLite bawaan Node, nggak perlu database terpisah).

## Cara kerjanya

| Bagian | File | Isi |
|---|---|---|
| Kalender bursa | `src/calendar.mjs` | Jam NYSE (zona New York, otomatis DST), libur dan setengah hari 2026–2027, "cycle" = gap antara penutupan dan pembukaan berikutnya (weekend atau libur) |
| Data resmi | `src/robinhood.mjs` | `api.robinhood.com/rhj/assets` (daftar saham, multiplier) dan `/rhj/prices` (bid/ask per token) |
| Indexer chain | `src/indexer.mjs` | Event `Initialize` dan `Swap` dari Uniswap v4 PoolManager, dipecah otomatis kalau RPC nolak (batas 10k log) |
| Harga | `src/pricing.mjs` | Harga dari sqrtPrice, VWAP tahan outlier (buang harga >3 MAD), filter pool sampah (±20% dari harga acuan), skor confidence |
| Cycle | `src/cycles.mjs` | Snapshot harga penutupan, lock, pembukaan, settlement, Gap Board, detail saham |
| Game | `src/game.mjs` | Tebakan ditandatangani wallet (EOA dan smart wallet), poin, leaderboard |
| Kartu | `src/card.mjs` | Gambar SVG 1200×630 buat OG dan X |
| Alert | `src/notify.mjs` | Telegram (opsional) |
| API | `src/api.mjs` | Semua endpoint di bawah |

### Satu cycle
1. **Penutupan** (16:00 ET, atau 13:00 kalau setengah hari): snapshot harga resmi per token. Kalau engine lagi mati di momen itu, dipakai VWAP chain 15 menit sebelum tutup (`source: "chain"`).
2. **Weekend** (fase `weekend`): Gap Board live, tebakan dibuka.
3. **Lock** (20:00 ET malam sebelum buka): tebakan dikunci, dan "tebakan chain" diambil dari VWAP saat itu.
4. **Pembukaan** (09:30 ET + 1 menit): snapshot harga resmi, terus settlement: gap chain vs gap asli, skor semua tebakan.

Semua harga dibandingin per **token** (udah termasuk multiplier dividen), jadi dividen nggak ngerusak hitungan gap.

## API (buat UI)

Semua respons JSON. Persen udah dalam bentuk persen (`1.8` = 1,8%). Waktu dalam milidetik epoch.

| Method | Path | Isi |
|---|---|---|
| GET | `/api/status` | `phase` (`trading`/`weekend`/`locked`), `secondsToNext`, `nextEventAt`, `cycle` {id, closeAt, lockAt, openAt, kind}, `lastSettled` |
| GET | `/api/board` | `stocks[]`: symbol, name, logo, `official` (harga resmi), `fridayClose`, `chain` {price, trades, volumeUsd, confidence}, `gapPct`, `premiumPct`, `crowd` |
| GET | `/api/stock/:symbol` | Data board + `series` (harga chain tiap 15 menit), `refs` (close/lock/open), `largestTrades24h`, `history` (hasil cycle sebelumnya) |
| GET | `/api/results/latest` | `summary` {directionHits, called, directionAccuracyPct, medianAbsErrorPp} + `stocks[]` {chainGapPct, actualGapPct, errorPp, directionHit, crowdMedianPct} |
| GET | `/api/results/:cycle` | Sama, buat cycle tertentu (`2026-11-30`) |
| GET | `/api/cycles` | Daftar cycle yang udah selesai |
| GET | `/api/leaderboard?cycle=` | Peringkat: wallet, points, hits, hitRatePct |
| GET | `/api/predict/message?wallet=&symbol=&gapBps=` | Teks yang harus ditandatangani wallet + `issued` |
| POST | `/api/predict` | `{wallet, symbol, gapBps, issued, signature}` |
| GET | `/api/predictions/:wallet` | Tebakan milik satu wallet |
| GET | `/api/card/latest.svg` | Kartu hasil (1200×630) |
| GET | `/api/health` | Status indexer (lag detik), jumlah pool |
| POST | `/api/admin/jobs` | Paksa jalanin job cycle (header `x-admin-token`) |
| POST | `/api/admin/replay/:cycle` | Hitung ulang cycle lama dari data chain |
| GET | `/api/admin/state` | Status internal dan event terakhir |

### Alur tebakan di UI
1. User connect wallet, pilih saham, geser angka gap (misal +1,25% → `gapBps = 125`).
2. `GET /api/predict/message?wallet=0x..&symbol=NVDA&gapBps=125` → dapet `message` dan `issued`.
3. Wallet tanda tangan `message` (personal_sign).
4. `POST /api/predict` dengan `{wallet, symbol, gapBps, issued, signature}`.

Satu tebakan per saham per cycle (bisa diubah sampai lock). Poin: arah benar 50, plus kedekatan sampai 100 (0 kalau meleset 5 poin persen atau lebih). Cuma poin, nggak ada uang.

## Batasan yang perlu diketahui
- Likuiditas weekend bisa tipis. Tiap harga punya `confidence` (`high`/`medium`/`low`); tampilin "data tipis" kalau `low`.
- Venue selain Uniswap v4 (misal Rialto) belum diindeks.
- Daftar libur NYSE ditulis manual sampai 2027; tambahin lewat `EXTRA_HOLIDAYS` kalau ada pengumuman baru.
- Saham tokenized nggak tersedia buat warga AS. Pasang disclaimer di web, dan jangan pakai nama atau logo Robinhood di branding.

## Engine tambahan (v0.2)

| Engine | File | Endpoint | Isi |
|---|---|---|---|
| Catalyst | `src/catalysts.mjs` | `GET /api/catalysts` | Earnings saham yang dilacak + data makro AS (kalender publik Nasdaq), tanda `gapRisk` kalau jatuh di antara tutup dan buka berikutnya. Sinkron tiap 6 jam. |
| Signals | `src/signals.mjs` | `GET /api/signals?type=&symbol=` | Deteksi tiap 30 detik: lonjakan volume (≥3× jam biasa), whale (≥10× ukuran trade biasa, min $5K), momentum (≥1,5%/jam), dislokasi harga chain vs Wall Street / penutupan. Disimpan 7 hari. |
| Crypto link | `src/cryptolink.mjs` | `GET /api/crypto` | Harga ETH di chain, perubahan 24 jam dan sejak penutupan, korelasi dan beta tiap saham terhadap ETH (return 30 menit, 7 hari). |
| Track record | `src/cycles.mjs` | `GET /api/history` | Ringkasan akurasi chain per weekend yang udah selesai. |
| Chart | `src/cycles.mjs` | `GET /api/series?symbols=SPY,NVDA&range=1d` | Harga + volume per bucket buat chart barcode (1h, 4h, 1d, 3d, 1w; maks 4 saham). |
| Order flow | `src/cycles.mjs` | `GET /api/flow?window=3600` | Beli vs jual per saham dan per waktu (900, 3600, 14400, 86400 detik). |
| Backfill histori | `src/indexer.mjs` | `POST /api/admin/backfill?days=15` | Isi data lebih lama di belakang tanpa ganggu indexing live (pelan, tahan rate limit), lalu otomatis ngitung weekend lama. |

## Keamanan dan keandalan
- Request yang rusak dibales 400, error di background nggak bisa matiin proses (`unhandledRejection` dicatat).
- Langkah awal (registry, quotes, pool, index) dicoba ulang otomatis kalau RPC atau API lagi error.
- Snapshot per saham: yang gagal dicoba lagi. Pembukaan diambil dari harga resmi 1 menit setelah bel, sisanya dari chain setelah 7 menit.
- Rate limit cuma buat `/api/*`. Di belakang nginx, set `TRUST_PROXY=1` biar IP klien diambil dari hop terakhir `X-Forwarded-For`.
- Halaman cuma boleh di-frame dari domain sendiri (`SAMEORIGIN`), HTML nggak di-cache (`no-store`).
- Tes: `npm test` (23 tes, termasuk tes regresi buat semua bug dari audit).

## Siap dicek (Lighthouse, scanner keamanan, LARP check)
- **Header keamanan** di semua respons: Content-Security-Policy (script cuma dari domain sendiri), X-Frame-Options SAMEORIGIN, nosniff, Referrer-Policy, Permissions-Policy, COOP/CORP. HSTS otomatis nyala kalau `SITE_URL` pakai https.
- **Performa**: brotli/gzip buat HTML, JS, CSS, dan JSON API (Board 90 KB → 16 KB). Link aset pakai `?v=<hash isi>` yang dihitung server (berantai ke file yang di-import), jadi aman di-cache 1 tahun `immutable`.
- **SEO**: `robots.txt`, `sitemap.xml`, canonical, og:url, dan URL gambar share absolut, semuanya aktif begitu `SITE_URL=https://domainlo` di-set. Gambar share PNG 1200×630 di `web/assets/og.png`, manifest + ikon 512.
- **Bukti data (LARP check)**: section "Don't trust. Verify." + `GET /api/proof`. Isinya blok terakhir yang diindeks, swap terakhir (link ke RobinScan), kontrak yang dibaca, cakupan data, sumber data, daftar API terbuka dengan tombol "Try it", dan metodologi lengkap yang dicocokin sama kode. Isi `REPO_URL` kalau repo kodenya udah publik.

Env baru: `SITE_URL`, `REPO_URL`, `TRUST_PROXY=1` (di belakang nginx).
