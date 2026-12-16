# ADR 0002 — Pembatas laju dikunci per UID, bukan per IP

**Status:** Diterima

## Konteks

Server berjalan di belakang Cloudflare Quick Tunnel. Pada konfigurasi itu
`req.ip` berisi alamat Cloudflare, atau nilai `X-Forwarded-For` yang dikirim
klien dan dapat dipalsukan dengan satu baris `curl -H`.

Dua akibatnya:

1. Semua pengguna berbagi satu kuota. Satu pengguna yang mengirim 30 permintaan
   membuat seluruh pengguna lain menerima 429.
2. Penyerang dapat memalsukan `X-Forwarded-For` berganti-ganti untuk
   menghindari pembatas sepenuhnya.

## Opsi

1. **Tetap per IP.** Sederhana, tidak butuh auth. Tetapi dapat dipalsukan dan
   menghukum pengguna yang tidak bersalah.
2. **Per UID, dipasang setelah middleware auth.** Tidak dapat dipalsukan karena
   UID berasal dari ID token yang sudah diverifikasi.
3. **Per UID dengan penyimpanan Redis.** Tahan restart dan berbagi antar
   instance, tetapi menambah satu proses yang harus hidup terus.

## Keputusan

Opsi 2. `keamanan_http.js` memakai kunci `uid:<uid>` bila `req.pengguna` atau
`req.admin` ada, dan jatuh ke `ip:<ip>` bila tidak.

Konsekuensi urutan: pembatas **wajib** dipasang setelah `wajibPengguna` atau
`wajibAdmin`. Dipasang sebelumnya, `req.pengguna` belum ada dan kuncinya jatuh
ke IP yang dapat dipalsukan.

Pengecualian yang disengaja: `/midtrans-webhook` tidak punya auth karena
Midtrans yang memanggilnya. Pembatas untuk rute itu tetap per IP dengan kuota
lebih longgar (120 permintaan), karena tidak ada identitas lain yang tersedia.

Tiga tingkat kuota:

| Pembatas | Kuota | Dipasang di |
|---|---|---|
| `batasTransaksi` | 30/menit | 5 rute pembuatan transaksi |
| `batasAdmin` | 60/menit | 10 rute admin |
| `batasSapu` | 10/menit | `/sweep-expired` |
| webhook | 120/menit | `/midtrans-webhook` (per IP) |

## Konsekuensi

**Lebih mudah:** satu pengguna tidak dapat memblokir pengguna lain. Kuota
dapat dijelaskan ke pengguna ("kamu terlalu cepat, tunggu sebentar") karena
memang miliknya.

**Lebih sulit:** pembatas tidak dapat dipasang global dengan `app.use`.
Setiap rute harus menyebutkannya sendiri, dan `uji_penjaga_keamanan.js`
memeriksa agar tidak ada yang terlewat.

**Ditunda:** Opsi 3 (Redis). Hitungan disimpan di `Map` memori sehingga hilang
saat restart dan tidak berbagi antar instance. Untuk satu instance di laptop
ini tidak berdampak; bila kelak dijalankan lebih dari satu instance, ADR baru
perlu dibuat.
