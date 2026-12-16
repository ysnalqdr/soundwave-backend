# SoundWave Backend

[![Backend CI](https://github.com/ysnalqdr/soundwave-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/ysnalqdr/soundwave-backend/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![API](https://img.shields.io/badge/API-OpenAPI%203.0-6BA539?logo=swagger&logoColor=white)](openapi.yaml)

Backend Express untuk aplikasi tiket konser SoundWave. Layanan ini memegang
seluruh keputusan yang menyangkut uang — pemotongan stok, penerbitan tagihan
Midtrans, verifikasi webhook, penerbitan tiket bertanda tangan, dan penerimaan
hasil pindai gerbang.

Aplikasi Flutter membaca Firestore langsung untuk tampilan, tetapi tidak pernah
menulis apa pun yang menyangkut harga atau stok. Server key Midtrans dan
service account Firebase hanya ada di proses ini, tidak pernah di APK.

| | |
|---|---|
| **Rute** | 25 (3 publik, 13 pengguna, 9 admin) |
| **Bahasa** | JavaScript (CommonJS), Node ≥ 18 |
| **Dependensi runtime** | 5 — `express`, `cors`, `dotenv`, `firebase-admin`, `midtrans-client` |
| **Basis data** | Cloud Firestore |
| **Pembayaran** | Midtrans Sandbox |
| **Uji** | 74 kasus mandiri + 5 uji E2E (butuh kredensial) |
| **Kontrak API** | [`openapi.yaml`](openapi.yaml) — 25 operasi |
| **Keputusan teknis** | [`docs/adr/`](docs/adr/) — 5 ADR |

Aplikasi klien: [ysnalqdr/SoundWave](https://github.com/ysnalqdr/SoundWave)

---

## English Summary

Express backend for the SoundWave concert ticketing app. It owns every
money-related decision: atomic stock deduction, Midtrans charge creation,
webhook signature verification, Ed25519 ticket signing, and gate scan sync.

The Flutter client reads Firestore directly for display but never writes
anything that affects price or stock. All pricing is recomputed server-side;
all stock mutations happen inside Firestore transactions; all payment
notifications are verified with an HMAC-style SHA-512 signature compared in
constant time.

25 routes, 74 dependency-free test cases, 5 architecture decision records, and
an OpenAPI 3.0 contract. No Docker required — runs on a laptop behind a
Cloudflare Quick Tunnel, or on any Node host that sets `PORT`.

---

## Daftar Isi

- [Ikhtisar Arsitektur](#ikhtisar-arsitektur)
- [Keputusan Teknis](#keputusan-teknis)
- [Kontrak API](#kontrak-api)
- [Memulai](#memulai)
- [Hasil Uji Beban](#hasil-uji-beban)
- [Pengujian](#pengujian)
- [Struktur Repositori](#struktur-repositori)
- [Keamanan](#keamanan)
- [Batasan yang Diketahui](#batasan-yang-diketahui)
- [Lisensi](#lisensi)

---

## Ikhtisar Arsitektur

```
┌──────────────────┐        ┌─────────────────────────┐
│  APK Flutter     │        │  Midtrans Sandbox       │
│  (Riverpod)      │        │  (tagihan + webhook)    │
└────────┬─────────┘        └───────────┬─────────────┘
         │  ID token (Bearer)           │  SHA-512 signature
         ▼                              ▼
┌────────────────────────────────────────────────────────┐
│              Backend Express (proses ini)              │
│                                                        │
│  middleware   : cors · json(100kb) · header keamanan   │
│                 pembatas laju per UID                  │
│  rute         : 11 modul di routes/                    │
│  konteks      : lib/konteks.js                         │
│                 db · logger · kunci Ed25519 · limiter  │
└───────────────────────────┬────────────────────────────┘
                            │  Firebase Admin SDK
                            ▼
                ┌───────────────────────────┐
                │   Cloud Firestore         │
                │   orders · tickets        │
                │   refunds · promo_codes   │
                │   notifications · users   │
                └───────────────────────────┘
```

### Pembagian tanggung jawab

| Bagian | Tanggung jawab |
|---|---|
| APK Flutter | Menampilkan data dan mengirim niat beli. Tidak memutuskan harga atau stok |
| Backend ini | Satu-satunya pemegang server key Midtrans dan service account Firebase |
| Firestore | Sumber kebenaran stok, harga, dan status pesanan |
| Midtrans Sandbox | Membuat tagihan dan mengirim notifikasi pembayaran |

Backend **tidak** menyimpan keadaan sendiri. Semua keadaan ada di Firestore;
server hanya memutuskan boleh atau tidaknya sebuah perubahan.

### Siklus hidup satu pembelian

```
1. Klien  → POST /checkout-atomic      { orderId, ticketId, jumlahTiket }
2. Server → runTransaction: cek revisi, potong stok, tulis pesanan RESERVED
3. Klien  → POST /create-va            → nomor VA dari Midtrans
4. Pengguna membayar
5. Midtrans → POST /midtrans-webhook   (SHA-512, gross_amount dicocokkan)
6. Server → tiket AKTIF + tanda tangan Ed25519, notifikasi + push FCM
7. Pengguna tiba → petugas memindai QR (daring atau luring)
8. Klien  → POST /sync-offline-scans   (idempoten per scanId) → TERPAKAI
9. Tidak dibayar dalam 5 menit → penyapu melepas stok
```

---

## Keputusan Teknis

Lima keputusan yang membentuk perilaku sistem. Masing-masing punya dokumen
tersendiri di [`docs/adr/`](docs/adr/) berisi konteks, opsi yang ditolak, dan
konsekuensinya.

| # | Keputusan | Alasan singkat |
|---|---|---|
| [0001](docs/adr/0001-transaksi-stok-checkout.md) | `runTransaction` untuk potong stok | Menutup race dua pembeli pada tiket terakhir; stok tidak pernah negatif |
| [0002](docs/adr/0002-pembatas-laju-per-uid.md) | Pembatas laju per UID, bukan per IP | `X-Forwarded-For` dapat dipalsukan di belakang tunnel |
| [0003](docs/adr/0003-harga-dihitung-ulang-di-server.md) | Harga dihitung ulang di server | APK dapat dimodifikasi; nominal klien tidak dipercaya |
| [0004](docs/adr/0004-ed25519-tiket-offline.md) | Tanda tangan Ed25519 untuk tiket | Petugas tidak memegang rahasia; verifikasi tetap jalan tanpa jaringan |
| [0005](docs/adr/0005-idempotensi-scan-dan-order.md) | Idempotensi per `scanId` dan `orderId` | Pengiriman ulang webhook dan sinkronisasi tidak memproses dua kali |

### Ringkasan jaminan

| Skenario | Perilaku |
|---|---|
| Dua pengguna membeli tiket terakhir bersamaan | Satu 200, satu 409. Stok tidak pernah negatif |
| Klien mengirim `totalHarga` palsu | Diabaikan; nominal dihitung ulang dari `tickets`, selisih dicatat `[SECURITY]` |
| Webhook palsu atau nominal salah | 403. Tanda tangan SHA-512 dibandingkan `timingSafeEqual`, lalu `gross_amount` dicocokkan |
| Webhook yang sama datang dua kali | Idempoten — status tidak berubah, stok tidak dipotong dua kali |
| Approve refund dua kali | Yang kedua 409; stok tidak dipulihkan dua kali |
| Petugas memindai tiket yang sama dua kali saat offline | Ledger lokal menolak; saat sinkron dihitung `duplicateCount` |
| Pengguna biasa memanggil rute admin | 403 — peran dibaca dari `users/{uid}`, bukan dari token |
| Pengguna biasa memanggil `/settle-dev` | 403 kecuali `ALLOW_DEV_SETTLE=true` |

---

## Kontrak API

Kontrak lengkap ada di [`openapi.yaml`](openapi.yaml) — 25 operasi, 6 skema,
6 respons bersama. Dapat diimpor ke Postman, Swagger UI, atau generator klien.

```bash
# Buka di Swagger Editor
# https://editor.swagger.io  →  File → Import file  →  openapi.yaml
```

### Kelompok rute

| Kelompok | Jumlah | Rute |
|---|---|---|
| Publik | 2 | `GET /`, `GET /public-keys` |
| Transaksi | 2 | `POST /create-transaction`, `POST /checkout-atomic` |
| Pembayaran | 4 | `POST /create-va`, `/create-gopay`, `/create-qris`, `/poll-payment` |
| Pesanan | 3 | `GET /check-status/:orderId`, `POST /settle-dev`, `POST /sweep-expired` |
| Tiket | 1 | `POST /sync-offline-scans` |
| Akun & promo | 2 | `POST /notify-event`, `POST /validate-promo` |
| Promo (admin) | 3 | `POST /admin/promo`, `GET /admin/promos`, `DELETE /admin/promo/:id` |
| Refund | 6 | `POST /request-refund`, `GET /admin/refunds`, approve/reject, +2 alias lama (`/approve-refund`, `/reject-refund`) |
| Invoice | 1 | `GET /invoice/:orderId` |
| Webhook | 1 | `POST /midtrans-webhook` |

### Autentikasi

Setiap rute pengguna membutuhkan Firebase ID token:

```
Authorization: Bearer <Firebase ID token>
```

Rute `/admin/*` membutuhkan hal yang sama ditambah peran `admin` atau
`super_admin` pada dokumen `users/{uid}`. Peran dibaca dari Firestore, bukan
dari klaim token, sehingga pencabutan peran berlaku seketika.

Pengecualian: `GET /`, `GET /public-keys`, dan `POST /midtrans-webhook`.
Webhook tidak memakai token melainkan tanda tangan SHA-512.

### Pembatas laju

Dikunci per UID, dipasang **setelah** autentikasi.

| Kelompok | Kuota |
|---|---|
| Pembuatan transaksi | 30/menit |
| Rute admin | 60/menit |
| `/sweep-expired` | 10/menit |
| Webhook (per IP) | 120/menit |

### Konvensi galat

Semua galat berbentuk `{ "success": false, "message": "..." }`.

| Kode | Arti |
|---|---|
| 400 | Permintaan tidak sah |
| 401 | Token tidak ada atau tidak sah |
| 403 | Bukan milik, bukan admin, atau fitur dimatikan |
| 404 | Sumber daya tidak ditemukan |
| 409 | Konflik — stok habis, sudah diproses, revisi berubah |
| 422 | Harga tidak valid di database |
| 429 | Kuota habis |
| 500 | Galat server |
| 502 | Payment gateway gagal |

---

## Memulai

Ringkasnya:

```bash
git clone https://github.com/ysnalqdr/soundwave-backend.git
cd soundwave-backend
npm install
cp .env.example .env      # isi MIDTRANS_* dan ED25519_PRIVATE_KEY_HEX
node buat_kunci_qr.js     # buat pasangan kunci tanda tangan tiket
npm start
```

Panduan lengkap langkah demi langkah — termasuk cara mendapatkan server key
Midtrans, service account Firebase, mengatur webhook, dan menghubungkan
aplikasi Flutter — ada di **[`docs/SETUP.md`](docs/SETUP.md)**.

### Variabel lingkungan

| Nama | Wajib | Keterangan |
|---|---|---|
| `MIDTRANS_SERVER_KEY` | ya | Server key Midtrans Sandbox |
| `MIDTRANS_CLIENT_KEY` | ya | Client key Midtrans |
| `MIDTRANS_IS_PRODUCTION` | tidak | `true` untuk produksi; default sandbox |
| `ED25519_PRIVATE_KEY_HEX` | ya | Kunci privat tanda tangan QR tiket (hex) |
| `ED25519_KEY_ID` | tidak | Penanda versi kunci; default `v1` |
| `FIREBASE_SERVICE_ACCOUNT` | salah satu | Path berkas service account |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | salah satu | Isi JSON service account (untuk hosting) |
| `PORT` | tidak | Default `3000` |
| `RESERVATION_HOLD_MINUTES` | tidak | Default `5` |
| `ALLOW_DEV_SETTLE` | tidak | `true` mengaktifkan `/settle-dev`; **mati secara default** |

### Perintah npm

| Perintah | Yang dijalankan | Kapan dipakai |
|---|---|---|
| `npm start` | `node server.js` | Menjalankan server |
| `npm run dev` | `node --watch server.js` | Pengembangan, restart otomatis |
| `npm run tunnel` | `node start_tunnel.js` | Saat HP perlu menghubungi backend |
| `npm test` | 3 uji mandiri | Sebelum commit; juga dipakai CI |
| `npm run check` | `node --check` | Cek sintaks cepat |

Tidak ada build step. Berkas `.js` dijalankan apa adanya.

---

## Hasil Uji Beban

Diukur dengan `node uji_beban.js --total 5000 --konkuren 200` pada Node 26,
satu proses, di laptop yang sama dengan server berjalan.

| Rute | Throughput | p50 | p95 | p99 | 5xx |
|---|---|---|---|---|---|
| `GET /` | 1.050 req/s | 144 ms | 567 ms | 677 ms | 0 |
| `GET /public-keys` | 956 req/s | 191 ms | 334 ms | 382 ms | 0 |
| `POST /checkout-atomic` (tanpa token) | 1.041 req/s | 189 ms | 258 ms | 311 ms | 0 |

**Kesimpulan:** 15.000 permintaan dengan 200 koneksi bersamaan tidak
menghasilkan satu pun respons 5xx maupun galat jaringan. Proses tetap
merespons setelah beban selesai.

**Batas pengukuran ini, apa adanya:** yang terukur adalah lapisan middleware
dan penolakan 401 — **bukan** throughput Firestore. Rute yang menyentuh basis
data membutuhkan Firebase ID token asli, dan `FIREBASE_WEB_API_KEY` tidak
tersedia di lingkungan pengujian. Angka di atas menjawab "apakah prosesnya
crash", bukan "berapa transaksi per detik yang dapat dilayani basis data".

Uji beban tanpa dependensi:

```bash
node uji_beban.js                              # 5.000 permintaan, 200 bersamaan
node uji_beban.js --total 1000 --konkuren 50   # lebih ringan
```

---

## Pengujian

```bash
npm test        # tiga uji mandiri sekaligus — tanpa Firebase, tanpa jaringan
npm run check   # node --check semua berkas
```

Ketiganya berjalan di CI (`.github/workflows/ci.yml`) pada setiap push.

### Uji mandiri

| Berkas | Kasus | Isi |
|---|---|---|
| `test_perhitungan_harga.js` | 20 | Rumus harga: subtotal, diskon persen/nominal, pajak, biaya layanan, pembulatan, normalisasi kosakata lama |
| `uji_validasi_pesanan.js` | 18 | Kepemilikan pesanan, batas jumlah tiket, hitung ulang harga (Firestore tiruan) |
| `uji_penjaga_keamanan.js` | 36 | Penjaga regresi — membaca seluruh sumber sebagai teks dan memastikan setiap perbaikan keamanan masih ada |

### Uji E2E (butuh kredensial)

```bash
node test_sweep_reservasi.js    # stok dilepas setelah 5 menit
node test_sweep_otomatis.js     # penyapu berjalan sendiri, bukan hanya endpoint
node test_settle_stok.js        # potong dan lepas stok tidak pernah dobel
node test_refund_flow.js        # pengajuan sampai keputusan admin
node test_notifikasi.js         # inbox Firestore
node test_push.js               # push FCM — 10 kasus, jalan tanpa kunci
```

Lima dari enam membutuhkan `FIREBASE_WEB_API_KEY` di `.env` karena rutenya
dijaga token. `test_push.js` memanggil modul `notifikasi.js` langsung sehingga
tidak butuh kunci. `test_refund_flow.js` juga butuh minimal satu pengguna
ber-peran `admin`. Tanpa keduanya, skrip berhenti dengan pesan `LEWATI`,
bukan gagal.

### Audit keamanan

```bash
node uji_keamanan.js                              # audit statis
node uji_keamanan.js --live http://localhost:3000 # tembak payload ke backend
```

Memeriksa kredensial tertanam, rute tanpa penjaga, pola injeksi, batas ukuran
body, dan verifikasi tanda tangan webhook.

Hasil terakhir: **10 aman, 1 perlu dilihat, 0 harus diperbaiki** (statis) dan
**20 aman, 1 perlu dilihat, 0 harus diperbaiki** (live). Satu peringatan yang
tersisa adalah CORS terbuka untuk semua origin — wajar untuk API publik tanpa
cookie, dicatat di [Batasan](#batasan-yang-diketahui).

---

## Struktur Repositori

```
soundwave-backend/
├── server.js                Titik masuk: init, middleware, mount router
├── lib/
│   └── konteks.js           db · logger · kunci Ed25519 · pembatas laju
├── routes/                  11 modul rute, satu berkas per kelompok
│   ├── publik.js            GET /, GET /public-keys
│   ├── transaksi.js         POST /create-transaction, /checkout-atomic
│   ├── pembayaran.js        VA, GoPay, QRIS, poll-payment
│   ├── webhook.js           POST /midtrans-webhook
│   ├── pesanan.js           check-status, settle-dev
│   ├── tiket.js             sync-offline-scans
│   ├── akun.js              notify-event, validate-promo
│   ├── promo.js             admin/promo*
│   ├── refund.js            request-refund, admin/refunds, approve/reject
│   ├── invoice.js           invoice/:orderId
│   └── penyapu.js           sapuReservasiKedaluwarsa, sweep-expired
├── perhitungan_harga.js     Satu sumber rumus harga (dipakai klien & server)
├── validasi_pesanan.js      Kepemilikan, batas tiket, hitung ulang harga
├── auth_admin.js            Penjaga rute: verifikasi token, cek peran
├── keamanan_http.js         Header keamanan dan pembatas laju per UID
├── notifikasi.js            Inbox Firestore + push FCM
├── logger.js                Tampilan konsol, tanpa dependensi
├── openapi.yaml             Kontrak API 25 operasi
├── CHANGELOG.md             Riwayat rilis
├── docs/
│   ├── SETUP.md             Panduan pemasangan lengkap
│   └── adr/                 5 Architecture Decision Record
├── .github/workflows/ci.yml CI: cek sintaks + 74 kasus uji
└── uji_*.js, test_*.js      Uji mandiri dan uji E2E
```

### Modul

| Berkas | Isi |
|---|---|
| `server.js` | Titik masuk: init Firebase & Midtrans, middleware, mount router, banner, heartbeat |
| `lib/konteks.js` | Konteks bersama: `db`, logger, kunci Ed25519, pembatas laju, `loadOrderForCharge` |
| `routes/publik.js` | `/` dan `/public-keys` |
| `routes/transaksi.js` | `/create-transaction` dan `/checkout-atomic` |
| `routes/pembayaran.js` | `/create-va`, `/create-gopay`, `/create-qris`, `/poll-payment` |
| `routes/webhook.js` | `/midtrans-webhook` — verifikasi SHA-512 dan `timingSafeEqual` |
| `routes/pesanan.js` | `/check-status/:orderId`, `/settle-dev` |
| `routes/tiket.js` | `/sync-offline-scans` — idempoten per `scanId` |
| `routes/akun.js` | `/notify-event`, `/validate-promo` |
| `routes/promo.js` | `/admin/promo`, `/admin/promos`, `/admin/promo/:id` |
| `routes/refund.js` | `/request-refund`, `/admin/refunds`, approve/reject |
| `routes/invoice.js` | `/invoice/:orderId` |
| `routes/penyapu.js` | `sapuReservasiKedaluwarsa`, `/sweep-expired` |
| `perhitungan_harga.js` | Satu sumber rumus harga: subtotal, diskon, pajak 10%, biaya layanan 5% + Rp 5.000 |
| `validasi_pesanan.js` | Kepemilikan pesanan, batas jumlah tiket, hitung ulang harga |
| `auth_admin.js` | Penjaga rute `/admin/*`: verifikasi ID token, lalu cek peran di `users/{uid}` |
| `keamanan_http.js` | Header keamanan dan pembatas laju per UID. Tanpa dependensi |
| `token_uji.js` | Pembuat ID token untuk skrip uji |
| `logger.js` | Tampilan konsol. Tanpa dependensi, warna mati otomatis saat output ke berkas |
| `notifikasi.js` | Satu jalur untuk inbox Firestore dan push FCM |
| `pengumuman.js` | Pengumuman manual ke pengguna |
| `start_tunnel.js` | Nyalakan server, buka tunnel, simpan alamat publik ke Firestore |
| `buat_kunci_qr.js` | Buat pasangan kunci Ed25519 untuk tanda tangan QR tiket |
| `reconcile_refund_orders.js` | Perbaiki pesanan yang statusnya tidak sinkron setelah refund |
| `diag_qris.js` | Periksa konfigurasi QRIS tanpa membuat transaksi sungguhan |
| `preview_tampilan.js` | Pratinjau tampilan konsol tanpa menjalankan server |

### Mengirim pengumuman

```bash
node pengumuman.js                                  # interaktif
node pengumuman.js "Judul" "Isi pesan"              # ke semua user
node pengumuman.js "Judul" "Isi" --uid=<UID>        # ke satu user
node pengumuman.js "Judul" "Isi" --email=<email>    # ke satu user
node pengumuman.js --help                           # bantuan lengkap
```

---

## Keamanan

### Yang sudah diterapkan

| Lapisan | Bentuk |
|---|---|
| Autentikasi | Firebase ID token diverifikasi `admin.auth().verifyIdToken()` |
| Otorisasi | Peran dibaca dari `users/{uid}` di Firestore, bukan dari klaim token |
| Kepemilikan | Setiap rute pesanan memeriksa `userId` sebelum menyentuh data |
| Integritas nominal | Harga dihitung ulang dari database pada semua rute tagihan |
| Integritas webhook | SHA-512 + `timingSafeEqual` + pencocokan `gross_amount` |
| Idempotensi | Webhook, scan offline, approve refund, potong stok |
| Konkurensi | `runTransaction` untuk semua mutasi stok |
| Pembatas laju | Per UID, dipasang setelah autentikasi |
| Ukuran body | `express.json({ limit: '100kb' })` |
| Header | `headerKeamanan` tanpa dependensi |
| Kunci tiket | Ed25519; kunci privat hanya di `.env`, kunci publik lewat `/public-keys` |
| Rahasia | `.env` dan service account masuk `.gitignore`; tidak pernah ada di riwayat git |

### Yang belum

- **Pembatas laju disimpan di memori** — hilang saat restart, tidak berbagi
  antar instance. Butuh Redis untuk skala lebih dari satu proses.
- **CORS terbuka untuk semua origin** — wajar untuk API publik tanpa cookie,
  tetapi perlu dipersempit bila kelak ada permukaan berbasis cookie.
- **Pengembalian dana manual** — approve refund mengubah status dan memulihkan
  stok, tetapi uang dikembalikan admin di luar sistem.

---

## Batasan yang Diketahui

Ditulis apa adanya, bukan disembunyikan.

1. **Validasi offline hanya menjamin keaslian, bukan keunikan.** Bila dua
   gerbang sama-sama offline dan menerima tiket yang sama, keduanya akan
   meloloskan. Ini batas fisik sistem tanpa jaringan.
2. **Pembatas laju tidak tahan restart.** Hitungan ada di memori proses.
3. **Harga mengikuti nilai terbaru di database.** Bila admin mengubah harga di
   tengah transaksi, pesanan memakai harga terbaru. Solusinya adalah menyimpan
   `hargaSatuan` pada dokumen pesanan saat pembuatan.
4. **Uji E2E butuh `FIREBASE_WEB_API_KEY`.** Tanpa itu, lima skrip berhenti
   dengan pesan `LEWATI`.
5. **Tidak ada pemantauan terpusat.** Log hanya ke konsol; tidak ada
   pengumpulan metrik atau penelusuran terdistribusi.
6. **Tunnel Cloudflare berubah alamat tiap sesi.** Untuk produksi, alamat
   publik perlu permanen dan webhook Midtrans didaftarkan ulang.

---

## Lisensi

[MIT](LICENSE)
