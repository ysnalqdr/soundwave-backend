'use strict';
// Rute akun.

const express = require('express');
const K = require('../lib/konteks');
const { log, db, kirimNotifikasi } = K;
const { wajibPengguna } = require('../auth_admin');
const { hitungDiskonVoucher, normalkanTipe } = require('../perhitungan_harga');

const router = express.Router();

// Notifikasi peristiwa akun (daftar, ganti nama, dll).
// Teksnya ditulis di sini, bukan dikirim klien, supaya tidak bisa dipalsukan.
const NOTIF_AKUN = {
  akun_dibuat: {
    title: 'Selamat datang di SoundWave 🎉',
    message: 'Akunmu sudah jadi. Yuk cari konser pertamamu dan jangan lupa siapkan tiketnya!',
    type: 'account_created',
  },
  nama_diubah: {
    title: 'Nama kamu berhasil diperbarui ✨',
    message: 'Cantik! Sekarang nama barumu sudah tampil di profil SoundWave-mu.',
    type: 'profile_updated',
  },
};

// Idempoten untuk akun_dibuat: klien boleh mengulang tanpa notifikasi dobel.
const SUDAH_SEKALI = new Set(['akun_dibuat']);

router.post('/notify-event', wajibPengguna, async (req, res) => {
  try {
    const { event } = req.body || {};
    const templat = NOTIF_AKUN[event];
    if (!templat) {
      return res.status(400).json({ success: false, message: 'Peristiwa tidak dikenali' });
    }

    if (SUDAH_SEKALI.has(event)) {
      try {
        const sudah = await db.collection('notifications')
          .where('userId', '==', req.pengguna.uid)
          .where('type', '==', templat.type)
          .limit(1)
          .get();
        if (!sudah.empty) {
          return res.json({ success: true, skipped: true });
        }
      } catch (_) {
        // Pemeriksaan gagal: kirim saja, lebih baik dobel daripada hilang.
      }
    }

    await kirimNotifikasi(req.pengguna.uid, {
      title: templat.title,
      message: templat.message,
      type: templat.type,
      sumber: 'APP_EVENT',
    });

    res.json({ success: true });
  } catch (err) {
    log.fail(res, 'notify-event', err);
    res.status(500).json({ success: false, message: 'Gagal mengirim notifikasi' });
  }
});

router.post('/validate-promo', wajibPengguna, async (req, res) => {
  try {
    const { kode, idKonser, subtotal } = req.body;
    if (!kode || !idKonser || subtotal === undefined) {
      return res.status(400).json({ success: false, message: 'kode, idKonser, subtotal wajib disertakan' });
    }

    const subtotalNum = Math.round(Number(subtotal)) || 0;
    const promoRef = db.collection('promo_codes').doc(kode);
    const promoDoc = await promoRef.get();

    if (!promoDoc.exists) {
      return res.json({ valid: false, message: 'Kode promo tidak ditemukan' });
    }

    const promo = promoDoc.data();

    if (promo.aktif === false) {
      return res.json({ valid: false, message: 'Kode promo sudah tidak aktif' });
    }

    const nowMs = Date.now();
    const mulaiMs = promo.berlakuMulai ? new Date(promo.berlakuMulai).getTime() : 0;
    const akhirMs = promo.berlakuAkhir ? new Date(promo.berlakuAkhir).getTime() : Infinity;
    if (Number.isNaN(mulaiMs) || Number.isNaN(akhirMs) || nowMs < mulaiMs || nowMs > akhirMs) {
      return res.json({ valid: false, message: 'Kode promo di luar periode berlaku' });
    }

    if (promo.idKonser && promo.idKonser !== idKonser) {
      return res.json({ valid: false, message: 'Kode promo tidak berlaku untuk konser ini' });
    }

    const sudahDipakai = Number(promo.sudahDipakai) || 0;
    const maxPakai = Number(promo.maxPakai) || 0;
    if (maxPakai > 0 && sudahDipakai >= maxPakai) {
      return res.json({ valid: false, message: 'Kuota kode promo sudah habis' });
    }

    const minPembelian = Number(promo.minPembelian) || 0;
    if (minPembelian > 0 && subtotalNum < minPembelian) {
      return res.json({
        valid: false,
        message: `Minimal pembelian Rp${minPembelian.toLocaleString('id-ID')} untuk kode ini`,
      });
    }

    // Tipe dinormalkan: aplikasi menulis 'percentage'/'fixed', endpoint
    // lama memakai 'persen'/'nominal'. Tanpa normalisasi, voucher 50%
    // dianggap potongan Rp 50.
    const nilai = Number(promo.nilai) || 0;
    const tipe = normalkanTipe(promo.tipe);
    const { diskon: discountAmount } = hitungDiskonVoucher(promo, subtotalNum);

    log.note(res, `promo valid · diskon Rp${discountAmount}`);

    // Kembalikan objek promo LENGKAP, bukan hanya angka potongan.
    //
    // Aplikasi memakai respons ini untuk menyimpan voucher ke
    // `users/{uid}/claimed_promos` saat kode diketik manual (auto-claim).
    // Tanpa `berlakuAkhir`, `minPembelian`, dan `maxPakai`, voucher yang
    // tersimpan akan cacat: tanggal kedaluwarsa kosong, dan syarat minimum
    // belanja hilang — sehingga Diskon Saya menampilkan voucher yang
    // seolah-olah berlaku selamanya.
    //
    // `discountAmount` juga dikirim sebagai angka final supaya klien tidak
    // menghitung ulang dan menghasilkan selisih pembulatan.
    const keIso = (v) => {
      if (!v) return null;
      const d = v.toDate ? v.toDate() : new Date(v);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    };

    res.json({
      valid: true,
      tipe,
      nilai,
      discountAmount,
      deskripsi: promo.deskripsi || null,
      promo: {
        id: promoDoc.id,
        kode: promo.kode || kode,
        tipe,
        nilai,
        minPembelian: Number(promo.minPembelian) || 0,
        maxPakai: Number(promo.maxPakai) || 0,
        sudahDipakai: Number(promo.sudahDipakai) || 0,
        berlakuMulai: keIso(promo.berlakuMulai),
        berlakuAkhir: keIso(promo.berlakuAkhir),
        deskripsi: promo.deskripsi || null,
        tema: promo.tema || null,
        gambarUrl: promo.gambarUrl || null,
        idKonser: promo.idKonser || null,
      },
    });
  } catch (err) {
    log.fail(res, 'validate-promo', err);
    res.status(500).json({ success: false, message: 'Gagal memvalidasi kode promo: ' + (err.message || err) });
  }
});

module.exports = router;
