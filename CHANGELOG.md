# Changelog

Semua perubahan penting pada proyek ini dicatat di berkas ini.

Format mengikuti [Keep a Changelog](https://keepachangelog.com/id/1.1.0/),
dan penomoran versi mengikuti [Semantic Versioning](https://semver.org/lang/id/).

## [Belum dirilis]

### Ditambah
- `.github/workflows/ci.yml` — CI menjalankan cek sintaks dan 74 kasus uji mandiri
- `npm test` dan `npm run check`
- `lib/konteks.js` — konteks bersama: `db`, logger, kunci Ed25519, pembatas laju
- `routes/` — 11 modul rute; `server.js` menyusut dari 2.318 menjadi 141 baris
- `validasi_pesanan.js` — kepemilikan pesanan, batas jumlah tiket, hitung ulang harga
- `POST /notify-event` — notifikasi peristiwa akun (daftar, ganti nama)
- `GET /public-keys` — manifest kunci publik untuk verifikasi tiket offline
- `docs/adr/` — 5 Architecture Decision Record
- `openapi.yaml` — kontrak API 25 rute
- `uji_beban.js` — uji beban tanpa dependensi
- Badge CI, Node, dan lisensi di README

### Diperbaiki
- `POST /sync-offline-scans` kini wajib admin — sebelumnya siapa pun yang login
  bisa menandai tiket orang lain menjadi TERPAKAI
- Approve refund kini atomik: approve ganda tidak lagi memulihkan stok dua kali
- Harga dihitung ulang di server pada semua rute tagihan — sebelumnya nominal
  dari klien dipakai apa adanya
- Kepemilikan pesanan diperiksa di `/checkout-atomic`, `/poll-payment`, dan
  seluruh rute VA/GoPay/QRIS
- `terjual` dijaga dengan `Math.max(0, …)` agar tidak pernah negatif
- `uji_keamanan.js` tidak lagi menandai placeholder di README sebagai kredensial

### Keamanan
- Pembatas laju dikunci per UID, bukan per IP — IP dapat dipalsukan lewat
  `X-Forwarded-For` di belakang tunnel
- `POST /settle-dev` digerbang `ALLOW_DEV_SETTLE=true`
- Nominal `gross_amount` pada webhook dicocokkan dengan pesanan
- Jumlah tiket dibatasi 1–5 di server, bukan hanya di UI
- Stok habis mengembalikan 409, bukan 500

## [2.0.0] — 2025-11-16

### Ditambah
- Penjaga rute `/admin/*`: verifikasi ID token lalu periksa peran di `users/{uid}`
- Modul `notifikasi.js` — satu jalur untuk inbox Firestore dan push FCM
- Modul `keamanan_http.js` — header keamanan dan pembatas laju tanpa dependensi
- `pengumuman.js` — pengumuman manual ke pengguna
- `start_tunnel.js` — nyalakan server, buka tunnel, simpan alamat publik
- `reconcile_refund_orders.js` — perbaiki pesanan yang statusnya tidak sinkron
- `buat_kunci_qr.js` — pasangan kunci Ed25519 untuk tanda tangan QR tiket

### Diperbaiki
- Server lama dimatikan lebih dulu sebelum `start_tunnel.js` membuka tunnel
- Komentar dekoratif dihapus, gaya kode diseragamkan

## [1.0.0] — 2025-10-15

### Ditambah
- Rilis pertama: checkout atomik, Midtrans Sandbox, webhook SHA-512,
  tiket QR bertanda tangan Ed25519, refund, dan penyapu reservasi kedaluwarsa
