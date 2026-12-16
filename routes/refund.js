'use strict';
// Rute refund.

const express = require('express');
const K = require('../lib/konteks');
const { admin, log, db, kirimNotifikasi, batasAdmin, rupiah, stokSudahDipotong } = K;
const { wajibAdmin, wajibPengguna } = require('../auth_admin');

const router = express.Router();

// Beri tahu semua admin bahwa ada pengajuan refund baru.
async function kabariAdminRefund(info) {
  try {
    const snap = await db.collection('users')
      .where('role', 'in', ['admin', 'super_admin'])
      .get();
    for (const d of snap.docs) {
      await kirimNotifikasi(d.id, {
        title: 'Ada pengajuan refund baru 📩',
        message: `${info.nama || 'Pengguna'} mengajukan refund `
          + `${info.kode || info.orderId} (${info.jumlah} tiket, ${rupiah(info.total)}). `
          + `Alasan: ${info.alasan}. Buka panel Refund untuk meninjau.`,
        type: 'refund_requested',
        refId: info.refundId,
        sumber: 'ADMIN_ALERT',
      });
    }
  } catch (e) {
    log.warn(`[refund] gagal memberi tahu admin: ${e.message}`);
  }
}

router.post('/request-refund', wajibPengguna, async (req, res) => {
  try {
    const { orderId, alasan } = req.body;
    const userId = req.pengguna.uid;
    if (!orderId || !alasan) {
      return res.status(400).json({ success: false, message: 'orderId dan alasan wajib disertakan' });
    }

    const orderRef = db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();
    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }
    const orderData = orderDoc.data();

    if (orderData.userId !== userId) {
      return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke pesanan ini' });
    }

    if (!['AKTIF', 'TERPAKAI'].includes(orderData.status)) {
      return res.status(400).json({
        success: false,
        message: `Pesanan berstatus ${orderData.status}, tidak bisa request refund`,
      });
    }

    const refundRef = db.collection('refunds').doc();
    const refundId = refundRef.id;
    const now = new Date().toISOString();

    await refundRef.set({
      refundId,
      orderId,
      userId: orderData.userId || userId || null,
      alasan,
      status: 'PENDING',
      amount: Math.round(Number(orderData.totalHarga)) || 0,
      refundAmount: Math.round(Number(orderData.totalHarga)) || 0,
      kodeBooking: orderData.kodeBooking || null,
      judulKonser: orderData.judulKonser || null,
      namaPembeli: orderData.namaPembeli || null,
      jumlahTiket: Number(orderData.jumlahTiket) || 0,
      totalHarga: Number(orderData.totalHarga) || 0,
      tanggalRequest: admin.firestore.FieldValue.serverTimestamp(),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await orderRef.update({
      status: 'REFUND_REQUESTED',
      refundId,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      auditTrail: admin.firestore.FieldValue.arrayUnion({
        event: 'REFUND_REQUESTED',
        refundId,
        alasan,
        timestamp: now,
      }),
    });

    await kirimNotifikasi(orderData.userId || userId, {
      title: 'Pengajuan refund kamu sudah masuk 📩',
      message: `Pengajuan refund untuk ${orderData.kodeBooking || orderId} `
        + `sudah kami terima dan sedang ditinjau admin. Tenang, kami kabari lagi ya.`,
      type: 'refund_requested',
      refId: orderId,
    });

    await kabariAdminRefund({
      refundId,
      orderId,
      kode: orderData.kodeBooking,
      nama: orderData.namaPembeli,
      jumlah: Number(orderData.jumlahTiket) || 1,
      total: Number(orderData.totalHarga) || 0,
      alasan,
    });

    log.note(res, `pengajuan refund dibuat`);
    res.json({ success: true, refundId, status: 'PENDING' });
  } catch (err) {
    log.fail(res, 'request-refund', err);
    res.status(500).json({ success: false, message: 'Gagal membuat permintaan refund: ' + (err.message || err) });
  }
});

router.get('/admin/refunds', wajibAdmin, batasAdmin, async (req, res) => {
  try {
    const { status } = req.query;
    let query = db.collection('refunds');
    if (status) {
      query = query.where('status', '==', String(status).toUpperCase());
    }
    const snapshot = await query.get();
    const refunds = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    res.json({ success: true, count: refunds.length, refunds });
  } catch (err) {
    log.fail(res, 'admin/refunds', err);
    res.status(500).json({ success: false, message: 'Gagal mengambil daftar refund: ' + (err.message || err) });
  }
});

// Stok dipulihkan kalau tiket belum pernah discan. Pengembalian uang
// dilakukan manual oleh admin, tidak ada panggilan ke Midtrans.
// Satu transaksi: stok, status pesanan, status refund.
async function handleRefundApprove(req, res) {
  try {
    const { refundId } = req.body;
    let { orderId } = req.body;
    if (!refundId) {
      return res.status(400).json({ success: false, message: 'refundId wajib disertakan' });
    }

    const refundRef = db.collection('refunds').doc(refundId);
    const refundDoc = await refundRef.get();
    if (!refundDoc.exists) {
      return res.status(404).json({ success: false, message: 'Permintaan refund tidak ditemukan' });
    }
    const refundData = refundDoc.data();
    if (!orderId) orderId = refundData.orderId;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId tidak ditemukan pada dokumen refund' });
    }

    const orderRef = db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();
    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }

    const refundAmount = Math.round(
      Number(refundData.amount || refundData.refundAmount || orderDoc.data().totalHarga),
    ) || 0;
    const now = new Date().toISOString();
    const pelaku = req.admin ? req.admin.uid : null;

    let hasil;
    try {
      hasil = await db.runTransaction(async (transaction) => {
        const freshRefund = await transaction.get(refundRef);
        const freshOrder = await transaction.get(orderRef);

        if (!freshRefund.exists || !freshOrder.exists) {
          const e = new Error('Permintaan refund atau pesanan tidak ditemukan');
          e.code = 404;
          throw e;
        }

        const r = freshRefund.data();
        const o = freshOrder.data();

        // Idempotensi refund.
        if (r.status === 'APPROVED' || r.status === 'REJECTED') {
          const e = new Error(`Permintaan refund ini sudah ${r.status}`);
          e.code = 409;
          throw e;
        }

        if (!['REFUND_REQUESTED', 'REFUND_REQUIRED'].includes(o.status)) {
          const e = new Error(
            `Pesanan berstatus ${o.status}, tidak bisa menyetujui refund`,
          );
          e.code = 409;
          throw e;
        }

        // Tiket yang sudah discan tidak mengembalikan stok.
        const sudahDiscan = !!o.tanggalDigunakan;
        let stokDipulihkan = false;

        // Jangan pulihkan stok yang memang tidak pernah dipotong.
        if (!sudahDiscan && o.idTiket && stokSudahDipotong(o)) {
          const ticketRef = db.collection('tickets').doc(o.idTiket);
          const ticketDoc = await transaction.get(ticketRef);
          if (ticketDoc.exists) {
            const td = ticketDoc.data();
            const qty = o.jumlahTiket || 1;
            transaction.update(ticketRef, {
              stok: (td.stok || 0) + qty,
              terjual: Math.max(0, (td.terjual || 0) - qty),
              revisionCounter: (td.revisionCounter || 0) + 1,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            stokDipulihkan = true;
          }
        }

        transaction.update(orderRef, {
          status: 'REFUNDED',
          refundStatus: 'APPROVED',
          ...(stokDipulihkan ? { stokDilepas: true } : {}),
          refundAmount,
          refundProcessedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          auditTrail: admin.firestore.FieldValue.arrayUnion({
            event: 'REFUND_APPROVED',
            refundId,
            refundAmount,
            stokDipulihkan,
            metodePengembalian: 'MANUAL',
            diprosesOleh: pelaku,
            timestamp: now,
          }),
        });

        transaction.update(refundRef, {
          status: 'APPROVED',
          refundAmount,
          processedAt: admin.firestore.FieldValue.serverTimestamp(),
          processedBy: pelaku,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        return { stokDipulihkan, orderData: o };
      });
    } catch (e) {
      if (e && Number.isInteger(e.code) && e.code >= 400 && e.code < 500) {
        return res.status(e.code).json({ success: false, message: e.message });
      }
      throw e;
    }

    await kirimNotifikasi(hasil.orderData.userId, {
      title: 'Refund kamu disetujui ✅',
      message: `${rupiah(refundAmount)} untuk pesanan `
        + `${hasil.orderData.kodeBooking || orderId} sudah disetujui. `
        + `Pengembalian dana diproses manual oleh admin, kami kabari kalau sudah masuk.`,
      type: 'refund_approved',
      refId: orderId,
    });

    log.note(res, `refund disetujui · dana dikembalikan manual`);
    res.json({
      success: true,
      refundId,
      orderId,
      status: 'REFUNDED',
      refundAmount,
      stokDipulihkan: hasil.stokDipulihkan,
      metodePengembalian: 'MANUAL',
    });
  } catch (err) {
    log.fail(res, 'admin/refund/approve', err);
    res.status(500).json({ success: false, message: 'Gagal menyetujui refund: ' + (err.message || err) });
  }
}

router.post('/admin/refund/approve', wajibAdmin, batasAdmin, handleRefundApprove);
router.post('/approve-refund', wajibAdmin, batasAdmin, handleRefundApprove); // alias kompatibilitas app lama

// Pesanan kembali AKTIF, atau TERPAKAI kalau tiketnya sudah pernah discan,
// supaya tiket bisa dipakai lagi.
async function handleRefundReject(req, res) {
  try {
    const { refundId, alasanReject } = req.body;
    if (!refundId || !alasanReject) {
      return res.status(400).json({ success: false, message: 'refundId dan alasanReject wajib disertakan' });
    }

    const refundRef = db.collection('refunds').doc(refundId);
    const refundDoc = await refundRef.get();
    if (!refundDoc.exists) {
      return res.status(404).json({ success: false, message: 'Permintaan refund tidak ditemukan' });
    }
    const refundData = refundDoc.data();
    const orderId = refundData.orderId;
    const now = new Date().toISOString();

    await refundRef.update({
      status: 'REJECTED',
      alasanReject,
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    let statusOrderBaru = null;
    if (orderId) {
      const orderRef = db.collection('orders').doc(orderId);
      const orderDoc = await orderRef.get();
      if (orderDoc.exists) {
        const od = orderDoc.data();
        // Tiket yang sudah discan kembali ke TERPAKAI, sisanya AKTIF.
        statusOrderBaru = od.tanggalDigunakan ? 'TERPAKAI' : 'AKTIF';
        await orderRef.update({
          status: statusOrderBaru,
          refundStatus: 'REJECTED',
          refundRejectReason: alasanReject,
          refundProcessedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          auditTrail: admin.firestore.FieldValue.arrayUnion({
            event: 'REFUND_REJECTED',
            refundId,
            alasanReject,
            statusOrderBaru,
            timestamp: now,
          }),
        });

        await kirimNotifikasi(od.userId, {
          title: 'Refund kamu belum bisa disetujui',
          message: `Pengajuan refund untuk ${od.kodeBooking || orderId} `
            + `ditolak. Alasan: ${alasanReject}. `
            + `Tiketmu masih aktif dan bisa dipakai ya.`,
          type: 'refund_rejected',
          refId: orderId,
        });
      }
    }

    log.note(res, `refund ditolak · tiket ${statusOrderBaru}`);
    res.json({ success: true, refundId, orderId, status: 'REJECTED', statusOrder: statusOrderBaru });
  } catch (err) {
    log.fail(res, 'admin/refund/reject', err);
    res.status(500).json({ success: false, message: 'Gagal menolak refund: ' + (err.message || err) });
  }
}

router.post('/admin/refund/reject', wajibAdmin, batasAdmin, handleRefundReject);
router.post('/reject-refund', wajibAdmin, batasAdmin, handleRefundReject); // alias kompatibilitas app lama

module.exports = router;
