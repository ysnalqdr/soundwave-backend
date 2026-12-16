# Panduan Pemasangan SoundWave Backend

Panduan langkah demi langkah: dari nol sampai server jalan dan aplikasi
Flutter bisa terhubung. Untuk gambaran arsitektur dan keputusan teknis,
lihat [README utama](../README.md).

[Kembali ke README](../README.md)

## Daftar Isi Panduan

- [Prasyarat](#prasyarat)
- [Cara Memakai: Dari Nol Sampai Jalan](#cara-memakai-dari-nol-sampai-jalan)
- [Menyiapkan Midtrans Sandbox](#menyiapkan-midtrans-sandbox)
- [Menyiapkan Kunci Tanda Tangan Tiket](#menyiapkan-kunci-tanda-tangan-tiket)
- [Menjalankan Server](#menjalankan-server)
- [Menghubungkan Aplikasi Flutter](#menghubungkan-aplikasi-flutter)
- [Mencoba Endpoint dengan curl](#mencoba-endpoint-dengan-curl)
- [Pemecahan Masalah](#pemecahan-masalah)

---

## Peran di Sistem

| Bagian | Tanggung jawab |
|---|---|
| APK Flutter | Menampilkan data dan mengirim niat beli. Tidak memutuskan harga atau stok |
| Backend ini | Satu-satunya pemegang server key Midtrans dan service account Firebase |
| Firestore | Sumber kebenaran stok, harga, dan status pesanan |
| Midtrans Sandbox | Membuat tagihan dan mengirim notifikasi pembayaran |

Backend ini **tidak** menyimpan data sendiri. Semua keadaan ada di Firestore; server hanya memutuskan boleh atau tidaknya sebuah perubahan.

---

## Prasyarat

| Kebutuhan | Keterangan |
|---|---|
| Node.js | 18 atau lebih baru (`package.json` menetapkan `>=18`) |
| npm | Ikut terpasang bersama Node.js |
| Akun Midtrans Sandbox | Untuk server key dan client key |
| Service account Firebase | JSON dari project Firebase yang sama dengan aplikasi |
| `cloudflared.exe` | Hanya untuk mode tunnel. Unduh dari [Cloudflare](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), taruh di folder ini |

Cek versi Node sebelum mulai:

```bash
node --version     # harus v18 atau lebih
```

---

## Cara Memakai: Dari Nol Sampai Jalan

Bagian ini urut dari repo yang baru di-clone sampai server menjawab permintaan. Ikuti berurutan.

### Langkah 1 — Ambil kode dan pasang dependency

```bash
git clone https://github.com/ysnalqdr/soundwave-backend.git
cd soundwave-backend
npm install
```

`npm install` mengunduh `express`, `firebase-admin`, `midtrans-client`, `dotenv`, dan `cors`.

### Langkah 2 — Buat berkas `.env`

```bash
copy .env.example .env      # Windows
cp .env.example .env        # macOS / Linux
```

Berkas `.env` sudah masuk `.gitignore`, jadi isinya tidak akan ikut ter-commit. Isi nilainya mengikuti tabel di bawah.

### Langkah 3 — Unduh service account Firebase

1. Buka [Firebase Console](https://console.firebase.google.com), pilih project aplikasi SoundWave.
2. Klik ikon gerigi → **Project settings** → tab **Service accounts**.
3. Klik **Generate new private key**, lalu **Generate key**.
4. Simpan berkas JSON hasil unduhan ke folder ini dengan nama `serviceAccountKey.json`.
5. Pastikan `.env` berisi:

```
FIREBASE_SERVICE_ACCOUNT=./serviceAccountKey.json
```

> Berkas ini memberi akses penuh ke Firestore dan Auth. Jangan pernah di-commit, jangan dikirim lewat chat, dan jangan ditaruh di folder yang tersinkron ke cloud publik.

### Langkah 4 — Isi kunci Midtrans

Ambil dari [dashboard Sandbox](https://dashboard.sandbox.midtrans.com/settings/config_info):

```
MIDTRANS_SERVER_KEY=SB-Mid-server-xxxxxxxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxxxxxxx
MIDTRANS_IS_PRODUCTION=false
```

Nilai `MIDTRANS_IS_PRODUCTION` harus **persis** `false` untuk Sandbox. Kode memeriksa string `'true'`, jadi nilai lain dianggap Sandbox.

### Langkah 5 — Buat kunci tanda tangan tiket

```bash
node buat_kunci_qr.js
```

Skrip ini mencetak pasangan kunci Ed25519. Salin dua baris yang diminta ke `.env`:

```
ED25519_KEY_ID=v3
ED25519_PRIVATE_KEY_HEX=<96 karakter hex>
```

Simpan juga **kunci publik** yang dicetak, karena harus ditempel ke aplikasi Flutter (lihat [Menyiapkan Kunci Tanda Tangan Tiket](#menyiapkan-kunci-tanda-tangan-tiket)).

### Langkah 6 — Nyalakan server

```bash
npm start
```

Kalau berhasil, konsol menampilkan banner berisi port, mode Midtrans (`SANDBOX`), project Firebase, versi Node, PID, dan daftar rute. Uji dari terminal lain:

```bash
curl http://localhost:3000
```

Jawaban yang benar:

```json
{ "status": "ok", "service": "SoundWave Backend", "midtrans": "sandbox", "timestamp": "..." }
```

### Langkah 7 — Buka akses dari HP (opsional)

Supaya HP bisa menghubungi backend, alamat `localhost` tidak cukup. Jalankan:

```bash
npm run tunnel
```

Skrip ini memeriksa port 3000 lebih dulu, menyalakan server kalau belum jalan, lalu menjalankan `cloudflared.exe`. Setelah alamat `https://xxx.trycloudflare.com` muncul, alamat itu otomatis ditulis ke dua dokumen Firestore:

| Dokumen | Peran |
|---|---|
| `app_config/backend` | Lokasi utama yang dibaca aplikasi sejak Okt 2026 |
| `events/_backend_config` | Cadangan, supaya aplikasi versi lama tetap jalan |

Aplikasi membaca alamat itu saat dibuka, jadi tidak perlu build ulang APK ketika tunnel berganti alamat.

> **Penting:** alamat Quick Tunnel **berubah setiap kali** `npm run tunnel` dijalankan ulang. Karena itu penulisan ke Firestore dilakukan otomatis oleh skrip, bukan manual.

### Langkah 8 — Siapkan akun admin

Rute `/admin/*` menolak akun biasa. Untuk membuat akun pertama berperan admin, buka Firestore Console → koleksi `users` → dokumen dengan `id` sama dengan UID akun → ubah field `role` menjadi `admin` atau `super_admin`. Setelah itu akun tersebut bisa mempromosikan akun lain lewat panel admin di aplikasi.

---

## Menyiapkan Midtrans Sandbox

### Mendaftar

1. Buat akun di [dashboard.sandbox.midtrans.com](https://dashboard.sandbox.midtrans.com).
2. Setelah masuk, buka **Settings → Access Keys** untuk melihat `Server Key` dan `Client Key`.
3. Keduanya berakhiran `-server-` dan `-client-` untuk Sandbox.

### Mengatur webhook

Webhook adalah cara Midtrans memberi tahu backend bahwa pembayaran selesai. Alamatnya harus bisa diakses publik, jadi tunnel diperlukan saat pengujian lokal.

1. Jalankan `npm run tunnel` dan catat alamat `https://xxx.trycloudflare.com`.
2. Buka **Settings → Configuration**.
3. Isi **Payment Notification URL** dengan:

```
https://xxx.trycloudflare.com/midtrans-webhook
```

4. Simpan.

Kalau alamat tunnel berganti, **webhook harus diperbarui manual** di dashboard Midtrans. Ini batasan nyata dari Quick Tunnel, bukan bug.

### Melunasi pesanan tanpa uang

Di Sandbox, transaksi bisa disimulasikan:

1. Buka [dashboard.sandbox.midtrans.com](https://dashboard.sandbox.midtrans.com) → **Transactions**.
2. Cari transaksi dengan `order_id` yang sesuai.
3. Klik **Simulate Payment** dan pilih status yang diinginkan.

Backend akan menerima webhook dan mengubah pesanan menjadi `AKTIF`, lalu menerbitkan tiket bertanda tangan.

### Catatan QRIS

Jangan mengisi `qris.acquirer` pada permintaan. Sandbox menolak nilai `gpn` dengan HTTP 500. Biarkan kosong.

---

## Menyiapkan Kunci Tanda Tangan Tiket

Tiket diverifikasi **offline** di HP, tanpa bertanya ke server. Karena itu kunci publik harus ikut ditanam di aplikasi.

### Membuat pasangan kunci

```bash
node buat_kunci_qr.js
```

Keluaran skrip:

```
Pasangan kunci Ed25519 baru
──────────────────────────────────────────────────────────────
kunci publik  : <64 karakter hex>
sidik jari    : <hash>

Simpan baris berikut di .env backend (jangan di-commit):
  ED25519_KEY_ID=v3
  ED25519_PRIVATE_KEY_HEX=<96 karakter hex>
```

### Menempelkan kunci publik ke aplikasi

1. Buka repo aplikasi Flutter.
2. Cari `OfflineTicketService.publicKeyRing` di `lib/services/offline_ticket_service.dart`.
3. Tambahkan entri dengan `keyId` yang sama seperti `ED25519_KEY_ID` dan kunci publik yang baru dicetak.

Kalau `keyId` di backend dan di aplikasi berbeda, semua tiket akan ditolak scanner dengan status `INVALID`, walaupun tiketnya asli.

### Merotasi kunci

1. Jalankan `node buat_kunci_qr.js` lagi untuk pasangan baru, misalnya dengan `ED25519_KEY_ID=v4`.
2. Tambahkan kunci publik baru ke `publicKeyRing` di aplikasi dan rilis APK.
3. Baru setelah APK beredar, ganti `ED25519_KEY_ID` dan `ED25519_PRIVATE_KEY_HEX` di `.env` backend.

`publicKeyRing` sengaja berupa peta `keyId → publicKey` supaya tiket lama tetap bisa diverifikasi setelah kunci berganti.

---

## Menjalankan Server

### Mode yang tersedia

```bash
npm start          # server saja
npm run dev        # server dengan watch, restart otomatis saat berkas berubah
npm run tunnel     # server + Cloudflare Quick Tunnel
```

### Di Windows, tanpa terminal

Klik dua kali **`START_SOUNDWAVE.bat`**. Berkas ini menjalankan `node start_tunnel.js` dan menahan jendela tetap terbuka kalau terjadi galat.

### Port

Default `3000`, bisa diubah lewat `PORT` di `.env`. Server mendengarkan di `0.0.0.0`, jadi bisa diakses dari perangkat lain di jaringan lokal selain lewat tunnel.

### Menghentikan server

Tekan `Ctrl+C`. Server menangani `SIGINT` dan `SIGTERM`, menutup koneksi, lalu keluar.

Kalau port 3000 masih tertahan proses lama:

```bash
netstat -ano | findstr :3000      # Windows, catat PID di kolom terakhir
taskkill /PID <pid> /F
```

`npm run tunnel` sudah mencoba menangani ini sendiri: ia memeriksa port lebih dulu, dan hanya mematikan proses yang benar-benar `node` yang mendengarkan di port 3000. Proses lain tidak disentuh.

---

## Menghubungkan Aplikasi Flutter

Aplikasi **tidak** menyimpan alamat backend di dalam kode. Alamat dibaca dari Firestore saat aplikasi dibuka, dengan urutan:

1. `app_config/backend` → field `url`
2. `events/_backend_config` → field `url` (cadangan untuk kompatibilitas)
3. Kalau keduanya kosong atau Firestore tidak terjangkau, aplikasi menampilkan pesan server belum siap

`npm run tunnel` menulis ke kedua dokumen itu secara otomatis, jadi alur normalnya tidak perlu campur tangan manual.

### Kalau ingin mengisi manual

Buka Firestore Console, buat dokumen `app_config/backend`, lalu isi satu field:

| Field | Tipe | Isi |
|---|---|---|
| `url` | string | `https://xxx.trycloudflare.com` (tanpa garis miring di akhir) |

### Yang harus selaras antara backend dan aplikasi

| Nilai | Di backend | Di aplikasi |
|---|---|---|
| Jendela reservasi | `RESERVATION_HOLD_MINUTES` (default `5`) | `AppConstants.reservationHoldMinutes` |
| Kunci tanda tangan | `ED25519_KEY_ID` + `ED25519_PRIVATE_KEY_HEX` | `OfflineTicketService.publicKeyRing` |
| Client key Midtrans | `MIDTRANS_CLIENT_KEY` | `MIDTRANS_CLIENT_KEY` di `.env` aplikasi |

Kalau jendela reservasi berbeda, aplikasi menghitung hitung mundur dengan angka yang tidak sama dengan yang dipakai server saat menyapu pesanan kedaluwarsa.

---

## Mencoba Endpoint dengan curl

Semua rute selain `GET /` dan `/midtrans-webhook` memerlukan ID token Firebase. Contoh lengkap untuk rute yang dijaga:

```bash
# 1. Ambil ID token (butuh FIREBASE_WEB_API_KEY di .env)
node -e "require('./token_uji').ambilToken('<UID>').then(t=>console.log(t))"

# 2. Pakai token itu
curl http://localhost:3000/check-status/<orderId> \
  -H "Authorization: Bearer <ID_TOKEN>"
```

Contoh rute yang tidak butuh token:

```bash
# Health check
curl http://localhost:3000

# Cek promo (butuh token)
curl -X POST http://localhost:3000/validate-promo \
  -H "Authorization: Bearer <ID_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"kode":"EARLYBIRD50","idKonser":"<idKonser>","subtotal":500000}'
```

Bentuk body beberapa rute penting:

| Rute | Body wajib |
|---|---|
| `POST /checkout-atomic` | `orderId`, `ticketId`, `jumlahTiket` |
| `POST /validate-promo` | `kode`, `idKonser`, `subtotal` |
| `GET /check-status/:orderId` | — (orderId di URL) |
| `POST /settle-dev` | `orderId` |

---

---

## Pemecahan Masalah

| Gejala | Sebab | Solusi |
|---|---|---|
| `Cannot find module 'firebase-admin'` | Dependency belum dipasang | `npm install` |
| Server mati dengan pesan service account | `serviceAccountKey.json` tidak ada atau path salah | Periksa `FIREBASE_SERVICE_ACCOUNT` di `.env` |
| `EADDRINUSE :3000` | Port dipakai proses lain | `taskkill /PID <pid> /F`, atau ubah `PORT` |
| Aplikasi menampilkan "server belum siap" | Dokumen `app_config/backend` kosong atau tunnel mati | Jalankan `npm run tunnel`, pastikan field `url` terisi |
| Tunnel jalan tapi webhook tidak masuk | URL notifikasi di dashboard Midtrans masih alamat lama | Perbarui **Payment Notification URL** setiap tunnel berganti |
| Scanner menolak semua tiket (`INVALID`) | `ED25519_KEY_ID` backend tidak ada di `publicKeyRing` aplikasi | Samakan `keyId`, tempel kunci publik yang benar, rilis ulang APK |
| Rute `/admin/*` menjawab `401` | Token tidak dikirim, kedaluwarsa, atau `role` bukan admin | Kirim header `Authorization: Bearer …`, cek `users/{uid}.role` |
| Rute `/admin/*` menjawab `403` | Token sah tapi perannya bukan `admin`/`super_admin` | Ubah `role` di Firestore |
| `settle-dev` menjawab `403` | `MIDTRANS_IS_PRODUCTION=true` | Set `false` untuk Sandbox |
| QRIS gagal dengan HTTP 500 | Field `qris.acquirer` terisi | Kosongkan field itu |
| Skrip uji mencetak `LEWATI` | `FIREBASE_WEB_API_KEY` kosong | Isi di `.env` |
| Semua permintaan tampak dari `127.0.0.1` | Proxy tidak dipercaya | Sudah ditangani: `app.set('trust proxy', true)` |
| `cloudflared.exe` tidak ditemukan | Berkas belum diunduh | Unduh dari Cloudflare, taruh di folder ini |

### Melihat log

Server menulis log ke konsol. Untuk menyimpan ke berkas:

```bash
npm start > backend.log 2>&1     # macOS / Linux
npm start > backend.log 2>&1     # Windows PowerShell
```

`LOG_VERBOSE=1` di `.env` menaikkan tingkat detail log. Berkas `*.log` sudah masuk `.gitignore`.

---

Panduan lain: [README utama](../README.md) · [Keputusan teknis](adr/) · [Kontrak API](../openapi.yaml)
