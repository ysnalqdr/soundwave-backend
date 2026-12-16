'use strict';
// Rute webhook.

const express = require('express');
const K = require('../lib/konteks');
const { crypto, admin, log, db, kirimNotifikasi, stokSudahDipotong, getSigningKey, serverKey, activeKeyId, rupiah } = K;

const router = express.Router();

router.post('/midtrans-webhook', async (req, res) => {
  try {
    const notification = req.body;
    const {
      order_id: orderIdOrBookingCode,
      status_code: statusCode,
      gross_amount: grossAmount,
      signature_key: signatureKey,
      transaction_status: transactionStatus,
      fraud_status: fraudStatus,
      payment_type: paymentType,
    } = notification;

    // Tanda tangan SHA512 dari Midtrans.
    const rawSignature = `${orderIdOrBookingCode}${statusCode}${grossAmount}${serverKey}`;
    const calculatedSignature = crypto.createHash('sha512').update(rawSignature).digest('hex');

    // Dibandingkan dengan timingSafeEqual supaya tidak bisa ditebak lewat
    // selisih waktu respons.
    const tandaTanganCocok =
      typeof signatureKey === 'string' &&
      signatureKey.length === calculatedSignature.length &&
      crypto.timingSafeEqual(
        Buffer.from(signatureKey, 'utf8'),
        Buffer.from(calculatedSignature, 'utf8'),
      );

    if (!tandaTanganCocok) {
      log.warn(`[SECURITY] Invalid webhook signature for ${orderIdOrBookingCode}`);
      return res.status(403).json({ error: 'Invalid signature key' });
    }

    // Order dicari lewat ID, lalu kodeBooking, lalu midtransOrderId.
    let orderRef = db.collection('orders').doc(orderIdOrBookingCode);
    let orderDoc = await orderRef.get();

    if (!orderDoc.exists) {
      let query = await db.collection('orders')
        .where('kodeBooking', '==', orderIdOrBookingCode)
        .limit(1).get();
      if (query.empty) {
        // midtransOrderId dipakai karena order_id unik per charge.
        query = await db.collection('orders')
          .where('midtransOrderId', '==', orderIdOrBookingCode)
          .limit(1).get();
      }
      if (query.empty) {
        return res.status(404).json({ error: 'Order not found' });
      }
      orderDoc = query.docs[0];
      orderRef = query.docs[0].ref;
    }

    const currentOrder = orderDoc.data();

    // Nominal harus cocok dengan pesanan.
    if (currentOrder.totalHarga !== undefined && currentOrder.totalHarga !== null) {
      const nominalNotif = Math.round(Number(grossAmount));
      const nominalOrder = Math.round(Number(currentOrder.totalHarga));
      if (Number.isFinite(nominalNotif) && nominalNotif !== nominalOrder) {
        log.warn(
          `[SECURITY] Nominal webhook tidak cocok untuk ${orderIdOrBookingCode}: `
          + `notif ${nominalNotif} vs pesanan ${nominalOrder}`,
        );
        return res.status(400).json({ error: 'Gross amount mismatch' });
      }
    }

    let targetStatus = 'PENDING';
    let isPaidSuccess = false;

    if (transactionStatus === 'capture' && fraudStatus === 'accept') {
      targetStatus = 'AKTIF'; isPaidSuccess = true;
    } else if (transactionStatus === 'settlement') {
      targetStatus = 'AKTIF'; isPaidSuccess = true;
    } else if (['cancel', 'deny', 'expire'].includes(transactionStatus)) {
      targetStatus = 'CANCELLED';
    }

    // Idempotency: RESERVED ke AKTIF sah, jangan ditolak.
    if (currentOrder.status === 'AKTIF' || currentOrder.status === 'TERPAKAI') {
      return res.json({ status: 'already_processed' });
    }

    let finalStatus = targetStatus;
    // Penanda notifikasi hanya di-set kalau transaksi ini benar-benar
    // mengubah status, supaya webhook berulang tidak mengirim notifikasi dobel.
    let notifUntukDikirim = null;

    await db.runTransaction(async (transaction) => {
      const freshDoc = await transaction.get(orderRef);
      const freshData = freshDoc.data();

      if (freshData.status === 'AKTIF' || freshData.status === 'TERPAKAI') {
        finalStatus = freshData.status;
        return;
      }

      const nowMs = Date.now();
      const resUntilMs = freshData.reservedUntil ? freshData.reservedUntil.toMillis() : null;
      const isExpiredHold = resUntilMs && resUntilMs < nowMs;
      const sudahPotong = stokSudahDipotong(freshData);
      let isOverbooked = false;
      let potongSekarang = false;
      let lepasSekarang = false;

      // Stok dipotong sekali saat reservasi, dilepas sekali saat gagal atau
      // kedaluwarsa, tidak dipotong lagi saat pembayaran masuk.
      if (isPaidSuccess) {
        if (freshData.status === 'EXPIRED' || freshData.status === 'CANCELLED') {
          // Uang masuk tapi stok sudah dilepas → tiket tidak bisa diberikan.
          finalStatus = 'REFUND_REQUIRED';
          isOverbooked = true;
        } else if (freshData.idTiket && !sudahPotong) {
          // Alur lama / pesanan yang belum pernah memotong: potong sekali sekarang.
          const ticketRef = db.collection('tickets').doc(freshData.idTiket);
          const ticketDoc = await transaction.get(ticketRef);

          if (ticketDoc.exists) {
            const ticketData = ticketDoc.data();
            const currentStock = ticketData.stok || 0;
            const qty = freshData.jumlahTiket || 1;

            if (currentStock < qty) {
              isOverbooked = true;
              finalStatus = 'REFUND_REQUIRED';
            } else {
              transaction.update(ticketRef, {
                stok: currentStock - qty,
                terjual: (ticketData.terjual || 0) + qty,
                revisionCounter: (ticketData.revisionCounter || 0) + 1,
              });
              potongSekarang = true;
            }
          }
        }
      } else if (['cancel', 'deny', 'expire'].includes(transactionStatus)) {
        // Gagal bayar atau kedaluwarsa jadi EXPIRED, bukan CANCELLED, dan stok
        // dilepas sekali kalau memang pernah dipotong.
        finalStatus = 'EXPIRED';
        lepasSekarang = !!sudahPotong && !!freshData.idTiket;

        if (lepasSekarang) {
          const ticketRef = db.collection('tickets').doc(freshData.idTiket);
          const ticketDoc = await transaction.get(ticketRef);
          if (ticketDoc.exists) {
            const ticketData = ticketDoc.data();
            const qty = freshData.jumlahTiket || 1;
            transaction.update(ticketRef, {
              stok: (ticketData.stok || 0) + qty,
              terjual: Math.max(0, (ticketData.terjual || 0) - qty),
              revisionCounter: (ticketData.revisionCounter || 0) + 1,
            });
          }
        }
      }

      const privKey = crypto.createPrivateKey({ key: getSigningKey(), format: 'der', type: 'pkcs8' });
      const canonicalPayload = `SW2|${activeKeyId}|${orderRef.id}|${freshData.kodeBooking}|${freshData.idKonser}|${freshData.kategoriTiket}|${freshData.jumlahTiket}`;
      const edSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload), privKey).toString('hex');
      const signedQrPayload = `${canonicalPayload}|${edSignatureHex}`;

      transaction.update(orderRef, {
        status: finalStatus,
        ...(potongSekarang ? { stokDipotong: true } : {}),
        ...(lepasSekarang ? { stokDilepas: true } : {}),
        metodePembayaran: paymentType || freshData.metodePembayaran,
        qrPayloadSignature: signedQrPayload,
        paymentDetails: {
          transactionStatus, fraudStatus: fraudStatus || null,
          paymentType: paymentType || null,
          processedAt: admin.firestore.FieldValue.serverTimestamp(),
          isOverbooked,
        },
        auditTrail: admin.firestore.FieldValue.arrayUnion({
          event: finalStatus === 'AKTIF' ? 'PAYMENT_SETTLED_TICKET_ACTIVE' : 'WEBHOOK_STATUS_UPDATE',
          status: finalStatus, timestamp: new Date().toISOString(), transactionStatus,
        }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      notifUntukDikirim = finalStatus;
    });

    // Kuota voucher baru berkurang saat pembayaran BENAR-BENAR lunas.
    //
    // Sebelumnya `sudahDipakai` tidak pernah bertambah di mana pun, jadi
    // voucher berkuota 10 bisa dipakai tanpa batas. Penambahan dilakukan di
    // luar transaksi utama supaya kegagalan di sini tidak membatalkan tiket
    // yang sudah aktif — pemakaian voucher yang tercatat telat jauh lebih
    // ringan daripada tiket yang gagal terbit.
    if (notifUntukDikirim === 'AKTIF' && currentOrder.kodePromo) {
      try {
        const promoRef = db
          .collection('promo_codes')
          .where('kode', '==', String(currentOrder.kodePromo).toUpperCase())
          .limit(1);
        const promoSnap = await promoRef.get();
        if (!promoSnap.empty) {
          await promoSnap.docs[0].ref.update({
            sudahDipakai: admin.firestore.FieldValue.increment(1),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      } catch (e) {
        log.warn(`[VOUCHER] gagal menambah kuota terpakai: ${e.message}`);
      }
    }

    // Notifikasi in-app, non-fatal.
    if (notifUntukDikirim === 'AKTIF') {
      await kirimNotifikasi(currentOrder.userId, {
        title: 'Yeay, tiketmu sudah aktif! 🎟️',
        message: `E-tiket ${currentOrder.judulKonser || 'konsermu'} `
          + `(${currentOrder.jumlahTiket || 1} tiket) siap dipakai. `
          + `Kode booking ${currentOrder.kodeBooking || orderRef.id}. `
          + `Jangan lupa siapkan QR-nya sebelum masuk ya!`,
        type: 'payment_success',
        refId: orderRef.id,
      });
    } else if (notifUntukDikirim === 'REFUND_REQUIRED') {
      await kirimNotifikasi(currentOrder.userId, {
        title: 'Maaf, tiketnya keburu habis 😢',
        message: `Stok tiket habis saat pembayaranmu masuk. `
          + `Dana ${rupiah(currentOrder.totalHarga)} akan kami kembalikan. `
          + `Kode booking ${currentOrder.kodeBooking || orderRef.id}.`,
        type: 'refund_required',
        refId: orderRef.id,
      });
    } else if (notifUntukDikirim === 'EXPIRED') {
      await kirimNotifikasi(currentOrder.userId, {
        title: 'Waktu pembayaranmu habis ⏰',
        message: `Pembayaran untuk ${currentOrder.kodeBooking || orderRef.id} tidak selesai. `
          + `Tenang, stok tiketnya sudah dilepas lagi — silakan pesan ulang kalau masih ingin datang.`,
        type: 'order_expired',
        refId: orderRef.id,
      });
    } else if (notifUntukDikirim === 'CANCELLED') {
      await kirimNotifikasi(currentOrder.userId, {
        title: 'Pembayaran dibatalkan',
        message: `Pembayaran untuk ${currentOrder.kodeBooking || orderRef.id} `
          + `dibatalkan atau kedaluwarsa. Kursimu sudah dilepas kembali.`,
        type: 'payment_cancelled',
        refId: orderRef.id,
      });
    }

    log.note(res, `webhook Midtrans · status ${finalStatus}`);
    res.json({ status: 'ok', updated_status: finalStatus });
  } catch (err) {
    log.fail(res, 'webhook', err);
    res.status(500).json({ error: 'Internal transaction error' });
  }
});

module.exports = router;
