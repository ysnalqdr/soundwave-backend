# ADR 0001 — `runTransaction` untuk potong stok, bukan optimistic lock

**Status:** Diterima

## Konteks

Dua pengguna membuka halaman checkout untuk tiket yang sama saat stok tersisa 1.
Keduanya menekan "Bayar" hampir bersamaan. Keduanya membaca `stok: 1`, keduanya
merasa berhak, dan keduanya menulis `stok: 0`.

Pola baca-lalu-tulis ini tidak aman tanpa penguncian. Hasil yang mungkin:
stok menjadi `-1`, dua tiket terbit untuk satu kursi, atau satu pengguna
membayar tiket yang tidak ada.

## Opsi

1. **Optimistic lock dengan field `revisionCounter` saja.** Klien mengirim
   nomor revisi; server menolak bila sudah berubah. Sederhana, tanpa kunci
   database, tetapi klien harus retry dan pengalaman pengguna jadi berputar.
2. **`db.runTransaction` (Firestore).** Firestore mengunci dokumen, menjalankan
   ulang transaksi bila ada konflik, dan menjamin hasilnya linear.
3. **Antrean di memori proses.** Cepat, tetapi hilang saat restart dan tidak
   berfungsi bila server lebih dari satu instance.

## Keputusan

Opsi 2, `db.runTransaction`, di `/checkout-atomic` (`routes/transaksi.js`).

Di dalam satu transaksi: baca dokumen tiket, periksa `stok >= jumlahTiket`,
kurangi `stok`, naikkan `terjual`, lalu tulis dokumen pesanan berstatus
`RESERVED` beserta `stokDipotong: true`. Bila stok tidak cukup, transaksi
melempar galat berkode 409 sehingga tidak ada penulisan yang terjadi.

`revisionCounter` tetap dipakai, tetapi sebagai penanda versi untuk klien —
bukan sebagai mekanisme penguncian. Klien yang mengirim revisi basi ditolak
sebelum transaksi dimulai, sehingga tidak ada kerja yang terbuang.

## Konsekuensi

**Lebih mudah:** tidak ada jalur kode yang bisa menghasilkan stok negatif.
Penanda `stokDipotong` membuat pemotongan dan pelepasan stok idempoten —
pemanggilan ulang tidak pernah memotong dua kali.

**Lebih sulit:** setiap penulisan stok wajib berada di dalam transaksi. Kode
yang menulis `stok` di luar `runTransaction` adalah bug, dan `uji_penjaga_keamanan.js`
menjaga agar hal itu tidak lolos.

**Ditunda:** retry otomatis di sisi klien bila transaksi gagal karena konflik.
Saat ini klien menerima 409 dan menampilkan pesan "Stok tidak mencukupi".
