# ADR 0004 — Tanda tangan Ed25519 untuk tiket offline

**Status:** Diterima

## Konteks

Di dalam venue, jaringan seluler sering tidak tersedia. Petugas gerbang harus
tetap dapat memvalidasi tiket. Ada dua hal yang harus dijamin:

1. Petugas tidak dapat membuat tiket palsu, walaupun ia memegang perangkat.
2. Tiket yang sudah dipakai tidak dapat dipakai lagi, walaupun tidak ada
   jaringan untuk mencatatnya.

Server tidak dapat dihubungi saat itu, jadi keputusan harus dapat diambil
sepenuhnya di perangkat.

## Opsi

1. **Verifikasi online saja.** Sederhana dan selalu benar, tetapi gagal total
   saat jaringan mati — justru di saat paling dibutuhkan.
2. **HMAC dengan kunci bersama.** Cepat, tetapi kunci yang sama ada di server
   dan di perangkat petugas. Siapa pun yang memegang perangkat dapat membuat
   tiket palsu.
3. **Ed25519 (tanda tangan asimetris).** Server menandatangani tiket dengan
   kunci privat; perangkat hanya memegang kunci publik. Perangkat tidak dapat
   membuat tanda tangan baru, hanya memverifikasi.

## Keputusan

Opsi 3. `buat_kunci_qr.js` membuat pasangan kunci Ed25519. Kunci privat hanya
ada di `.env` server, kunci publik tertanam di aplikasi.

Payload yang ditandatangani berbentuk kanonik:

```
SW2|<keyId>|<orderId>|<kodeBooking>|<idKonser>|<kategoriTiket>|<jumlahTiket>
```

Verifikasi dilakukan di perangkat memakai kunci publik, tanpa jaringan. Hasil
pindai dicatat di ledger lokal (`soundwave_gate_ledger.jsonl`) sehingga tiket
yang sama tidak dapat lolos dua kali walau offline.

Saat jaringan kembali, ledger dikirim ke `POST /sync-offline-scans` dan
status tiket di Firestore diperbarui menjadi `TERPAKAI`.

Rotasi kunci ditangani lewat `GET /public-keys`: aplikasi memperbarui key ring
dan daftar kunci yang dicabut tanpa perlu build ulang APK. Kunci `v0`–`v2`
sudah dicabut, `v3` aktif.

## Konsekuensi

**Lebih mudah:** petugas gerbang tidak memegang rahasia apa pun. Kehilangan
perangkat tidak membocorkan kemampuan membuat tiket.

**Lebih sulit:** setiap tiket butuh tanda tangan saat diterbitkan. Rotasi kunci
harus dilakukan hati-hati — kunci lama harus dicabut, bukan hanya diganti,
karena perangkat yang belum sinkron masih memegang key ring lama.

**Batasan yang diterima:** validasi offline hanya menjamin tiket **asli**.
Menjamin tiket **belum dipakai** di seluruh gerbang hanya dapat dilakukan saat
sinkronisasi. Bila dua gerbang sama-sama offline dan menerima tiket yang sama,
keduanya akan meloloskan. Ini batas fisik dari sistem tanpa jaringan, dicatat
di bagian "Batasan yang Diketahui" pada README.
