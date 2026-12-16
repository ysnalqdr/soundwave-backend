'use strict';
// Rute pesanan.

const express = require('express');
const K = require('../lib/konteks');
const { crypto, admin, log, db, isProduction, stokSudahDipotong, getSigningKey, activeKeyId, HOLD_MENIT, kirimNotifikasi } = K;
const { wajibPengguna } = require('../auth_admin');

const router = express.Router();

router.get('/check-status/:orderId', wajibPengguna, async (req, res) => {
  try {
    const { orderId } = req.params;
    const orderDoc = await db.collection('orders').doc(orderId).get();

    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }

    const data = orderDoc.data();
    if (data.userId !== req.pengguna.uid) {
      return res.status(403).json({ success: false, message: 'Pesanan ini bukan milik akun Anda' });
    }

    res.json({
      success: true,
      order_id: orderId,
      status: data.status,
      kodeBooking: data.kodeBooking,
      snapRedirectUrl: data.snapRedirectUrl || null,
    });
  } catch (err) {
    log.fail(res, 'check-status', err);
    res.status(500).json({ success: false, message: 'Gagal mengambil status pesanan' });
  }
});

// Simulasi pelunasan, butuh ALLOW_DEV_SETTLE=true.
router.post('/settle-dev', wajibPengguna, async (req, res) => {
  const diizinkan = !isProduction && process.env.ALLOW_DEV_SETTLE === 'true';
  if (!diizinkan) {
    return res.status(403).json({
      success: false,
      message: 'Rute simulasi pelunasan dinonaktifkan. Setel ALLOW_DEV_SETTLE=true untuk memakainya.',
    });
  }

  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId wajib disertakan' });
    }

    const orderRef = db.collection('orders').doc(orderId);
    let lunas = null;

    await db.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) throw new Error('Pesanan tidak ditemukan');

      const orderData = orderDoc.data();
      if (orderData.userId !== req.pengguna.uid) {
        throw new Error('Pesanan ini bukan milik akun Anda');
      }
      if (orderData.status === 'AKTIF' || orderData.status === 'TERPAKAI') return;
      if (orderData.status === 'EXPIRED') {
        throw new Error(
          `Waktu pembayaran ${HOLD_MENIT} menit sudah habis. Pesanan kedaluwarsa — silakan pesan ulang.`
        );
      }

      // Dulu blok ini memotong tanpa syarat, jadi satu tiket memotong stok dua kali.
      if (orderData.idTiket && !stokSudahDipotong(orderData)) {
        const ticketRef = db.collection('tickets').doc(orderData.idTiket);
        const ticketDoc = await transaction.get(ticketRef);
        if (ticketDoc.exists) {
          const td = ticketDoc.data();
          transaction.update(ticketRef, {
            stok: Math.max(0, (td.stok || 0) - (orderData.jumlahTiket || 1)),
            terjual: (td.terjual || 0) + (orderData.jumlahTiket || 1),
          });
        }
      }

      const privKey = crypto.createPrivateKey({ key: getSigningKey(), format: 'der', type: 'pkcs8' });
      const canonicalPayload = `SW2|${activeKeyId}|${orderRef.id}|${orderData.kodeBooking}|${orderData.idKonser}|${orderData.kategoriTiket}|${orderData.jumlahTiket}`;
      const edSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload), privKey).toString('hex');

      transaction.update(orderRef, {
        status: 'AKTIF',
        stokDipotong: true,
        stokDilepas: false,
        qrPayloadSignature: `${canonicalPayload}|${edSignatureHex}`,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        auditTrail: admin.firestore.FieldValue.arrayUnion({
          event: 'DEV_SETTLEMENT_SIMULATED',
          timestamp: new Date().toISOString(),
        }),
      });

      lunas = orderData;
    });

    if (lunas) {
      await kirimNotifikasi(req.pengguna.uid, {
        title: 'Yeay, tiketmu sudah aktif! 🎟️',
        message: `E-tiket ${lunas.judulKonser || 'konsermu'} `
          + `(${lunas.jumlahTiket || 1} tiket) siap dipakai. `
          + `Kode booking ${lunas.kodeBooking || orderId}. `
          + 'Jangan lupa siapkan QR-nya sebelum masuk ya!',
        type: 'payment_success',
        refId: orderId,
      });
    }

    log.note(res, `settlement dev · tiket AKTIF`);
    res.json({ success: true, message: 'Pesanan berhasil diselesaikan (DEV)' });
  } catch (err) {
    log.fail(res, 'settle-dev', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
