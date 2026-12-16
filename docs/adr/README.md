# Architecture Decision Record

Catatan keputusan teknis yang tidak dapat dibalik tanpa biaya berarti.
Setiap berkas menjawab satu keputusan: konteks, opsi, keputusan, konsekuensi.

| # | Keputusan | Status |
|---|---|---|
| [0001](0001-transaksi-stok-checkout.md) | `runTransaction` untuk potong stok, bukan optimistic lock | Diterima |
| [0002](0002-pembatas-laju-per-uid.md) | Pembatas laju dikunci per UID, bukan per IP | Diterima |
| [0003](0003-harga-dihitung-ulang-di-server.md) | Harga dihitung ulang di server, bukan dari klien | Diterima |
| [0004](0004-ed25519-tiket-offline.md) | Tanda tangan Ed25519 untuk tiket offline | Diterima |
| [0005](0005-idempotensi-scan-dan-order.md) | Idempotensi per `scanId` dan `orderId` | Diterima |

## Format

Setiap ADR memakai kerangka:

```
# ADR NNNN — <judul>

## Konteks
Masalah yang memaksa keputusan diambil.

## Opsi
Pilihan yang dipertimbangkan, beserta alasan ditolak.

## Keputusan
Yang dipilih dan bagaimana bentuknya di kode.

## Konsekuensi
Yang jadi lebih mudah, yang jadi lebih sulit, dan apa yang ditunda.
```

## Konvensi

- Nomor berurutan, tidak pernah dipakai ulang.
- Status: `Diterima`, `Digantikan oleh NNNN`, atau `Ditolak`.
- ADR lama tidak dihapus. Kalau berubah, tulis ADR baru dan tandai yang lama
  sebagai `Digantikan oleh`.
