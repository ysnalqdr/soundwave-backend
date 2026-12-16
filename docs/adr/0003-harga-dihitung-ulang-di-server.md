# ADR 0003 — Harga dihitung ulang di server, bukan dari klien

**Status:** Diterima

## Konteks

APK Flutter menghitung total harga di perangkat lalu mengirim `totalHarga` ke
server saat membuat pesanan. APK dapat dibongkar, dimodifikasi, dan dipasang
ulang. Pembeli yang memodifikasi APK dapat mengirim `totalHarga: 1000` untuk
tiket seharga Rp 155.000, lalu membayar Rp 1.000.

Karena nominal itu juga yang dikirim ke Midtrans, kerugiannya nyata dan
berulang — bukan sekadar tampilan yang salah.

## Opsi

1. **Percayai `totalHarga` dari klien.** Tidak ada pekerjaan tambahan, tetapi
   membuka celah kerugian langsung.
2. **Hitung ulang di server pada setiap rute tagihan.** Satu sumber kebenaran:
   koleksi `tickets` untuk harga satuan, `promo_codes` untuk voucher,
   `perhitungan_harga.js` untuk pajak dan biaya layanan.
3. **Hitung ulang lalu tolak bila berbeda.** Paling ketat, tetapi pengguna sah
   dapat tertolak hanya karena harga berubah di antara dua permintaan.

## Keputusan

Opsi 2, dengan sedikit kelonggaran dari Opsi 3.

`validasi_pesanan.js` menyediakan `hitungUlangHarga()` yang membaca harga
satuan dari Firestore, memvalidasi kupon (aktif, dalam rentang tanggal, kuota
belum habis), lalu menghitung ulang seluruh rincian memakai modul yang sama
dengan klien.

Bila nominal di dokumen pesanan berbeda dari hasil hitung ulang, dokumen
**diperbaiki** dan selisihnya dicatat sebagai `[SECURITY]` di log. Permintaan
tidak ditolak — pengguna sah tidak dirugikan, dan percobaan pemalsuan tetap
meninggalkan jejak.

Modul `perhitungan_harga.js` dipakai bersama oleh klien dan server, sehingga
rumusnya tidak dapat menyimpang. `test_perhitungan_harga.js` menguji 20 kasus.

## Konsekuensi

**Lebih mudah:** tidak ada rute yang memakai nominal kiriman klien. Setiap rute
tagihan memanggil `hitungUlangHarga`, dan `uji_penjaga_keamanan.js` memastikan
tidak ada yang memakai `orderData.totalHarga` secara langsung.

**Lebih sulit:** setiap rute tagihan butuh satu pembacaan Firestore tambahan
untuk mengambil harga tiket. Ditambah satu pembacaan untuk validasi kupon bila
ada. Dapat diterima: rute ini dipanggil sekali per transaksi.

**Ditunda:** perhitungan ulang tidak mempertimbangkan harga yang berlaku pada
saat pesanan dibuat. Bila admin mengubah harga di tengah transaksi, pesanan
memakai harga terbaru. Untuk aplikasi ini dapat diterima; bila kelak perlu,
simpan `hargaSatuan` pada dokumen pesanan saat pembuatan.
