'use strict';
// Rute promo.

const express = require('express');
const K = require('../lib/konteks');
const { admin, log, db, batasAdmin } = K;
const { wajibAdmin } = require('../auth_admin');
const { normalkanTipe } = require('../perhitungan_harga');

const router = express.Router();

router.post('/admin/promo', wajibAdmin, batasAdmin, async (req, res) => {
  try {
    const { kode, tipe, nilai, idKonser, minPembelian, maxPakai, berlakuMulai, berlakuAkhir, deskripsi } = req.body;
    if (!kode || !tipe || nilai === undefined) {
      return res.status(400).json({ success: false, message: 'kode, tipe, nilai wajib disertakan' });
    }
    // Terima kosakata lama ('persen'/'nominal') maupun yang dipakai
    // aplikasi ('percentage'/'fixed'), lalu simpan dalam bentuk baku.
    const tipeBaku = normalkanTipe(tipe);

    const promoRef = db.collection('promo_codes').doc(kode);
    const existing = await promoRef.get();
    if (existing.exists) {
      return res.status(409).json({ success: false, message: 'Kode promo sudah ada' });
    }

    const docData = {
      kode,
      tipe: tipeBaku,
      nilai: Number(nilai) || 0,
      idKonser: idKonser || null,
      minPembelian: Number(minPembelian) || 0,
      maxPakai: Number(maxPakai) || 0,
      sudahDipakai: 0,
      berlakuMulai: berlakuMulai ? new Date(berlakuMulai).toISOString() : null,
      berlakuAkhir: berlakuAkhir ? new Date(berlakuAkhir).toISOString() : null,
      deskripsi: deskripsi || null,
      aktif: true,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await promoRef.set(docData);

    log.note(res, `promo dibuat`);
    res.json({ success: true, kode, message: 'Kode promo berhasil dibuat' });
  } catch (err) {
    log.fail(res, 'admin/promo', err);
    res.status(500).json({ success: false, message: 'Gagal membuat kode promo: ' + (err.message || err) });
  }
});

router.get('/admin/promos', wajibAdmin, batasAdmin, async (req, res) => {
  try {
    const snapshot = await db.collection('promo_codes').get();
    const promos = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    res.json({ success: true, count: promos.length, promos });
  } catch (err) {
    log.fail(res, 'admin/promos', err);
    res.status(500).json({ success: false, message: 'Gagal mengambil daftar promo: ' + (err.message || err) });
  }
});

router.delete('/admin/promo/:id', wajibAdmin, batasAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const promoRef = db.collection('promo_codes').doc(id);
    const promoDoc = await promoRef.get();
    if (!promoDoc.exists) {
      return res.status(404).json({ success: false, message: 'Kode promo tidak ditemukan' });
    }
    await promoRef.update({
      aktif: false,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    log.note(res, `promo dinonaktifkan`);
    res.json({ success: true, message: 'Kode promo berhasil dinonaktifkan' });
  } catch (err) {
    log.fail(res, 'admin/promo DELETE', err);
    res.status(500).json({ success: false, message: 'Gagal menonaktifkan kode promo: ' + (err.message || err) });
  }
});

// Pesanan jadi REFUND_REQUESTED, dokumen refund menunggu keputusan admin.

module.exports = router;
