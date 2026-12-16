# ADR 0005 — Idempotensi per `scanId` dan `orderId`

**Status:** Diterima

## Konteks

Ada tiga jalur yang dapat tiba lebih dari sekali untuk kejadian yang sama:

1. **Webhook Midtrans.** Midtrans mengirim ulang notifikasi bila tidak
   menerima 200 dalam batas waktu. Notifikasi yang sama dapat datang dua kali.
2. **Sinkronisasi scan offline.** Aplikasi petugas mengirim ulang ledger bila
   respons sebelumnya hilang di jaringan.
3. **Approve refund.** Dua admin dapat menekan "Setujui" pada saat bersamaan.

Tanpa penjagaan, ketiganya menghasilkan kerugian nyata: stok dipotong dua kali,
tiket tercatat terpakai dua kali, atau stok dipulihkan dua kali.

## Opsi

1. **Percaya bahwa pengiriman hanya sekali.** Tidak ada pekerjaan tambahan,
   tetapi salah untuk ketiga jalur di atas.
2. **Idempotensi berbasis kunci alami.** Setiap kejadian punya kunci yang
   ditentukan pengirim (`scanId` dari aplikasi, `orderId` dari Midtrans), dan
   server menolak memproses kunci yang sudah pernah tercatat.
3. **Idempotensi berbasis tabel `processed_events` terpisah.** Umum dan rapi,
   tetapi menambah satu koleksi dan satu pembacaan pada setiap permintaan.

## Keputusan

Opsi 2. Kunci alami disimpan di dokumen yang sama, sehingga tidak ada pembacaan
tambahan.

| Jalur | Kunci | Cara | Efek bila diulang |
|---|---|---|---|
| Webhook | `orderId` | Status akhir diperiksa lebih dulu | Tidak ada perubahan status |
| Scan offline | `scanId` | Dicari di `auditTrail` di dalam `runTransaction` | `duplicateCount += 1` |
| Approve refund | `refundId` | `status` diperiksa di dalam `runTransaction` | Galat 409, stok tidak berubah |
| Potong stok | `orderId` | Penanda `stokDipotong` / `stokDilepas` | Tidak ada pemotongan kedua |

Untuk scan offline, pemeriksaan dilakukan **di dalam transaksi**, bukan
sebelumnya. Pemeriksaan di luar transaksi membuka celah: dua permintaan
bersamaan sama-sama lolos pemeriksaan lalu sama-sama menulis.

## Konsekuensi

**Lebih mudah:** semua jalur aman diulang. Pengiriman ulang menjadi cara yang
sah untuk menangani jaringan putus, bukan sumber bug. Respons mengembalikan
`duplicateCount` sehingga aplikasi dapat melaporkan "3 baru, 2 sudah tercatat".

**Lebih sulit:** `auditTrail` tumbuh seiring jumlah scan. Untuk satu konser
berisi puluhan ribu tiket, array ini masih jauh di bawah batas dokumen
Firestore (1 MiB). Bila kelak melewati batas, perlu koleksi terpisah — dan itu
menjadi ADR baru.

**Ditunda:** kedaluwarsa catatan idempotensi. Saat ini catatan disimpan
selamanya. Untuk aplikasi ini justru diinginkan karena berfungsi sebagai jejak
audit.
