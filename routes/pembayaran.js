'use strict';
// Rute pembayaran.

const express = require('express');
const K = require('../lib/konteks');
const { crypto, admin, log, db, core, buildQrImageUrl, uniqueMidtransOrderId, isFutureTimestamp, fetchActionUrl, loadOrderForCharge, batasTransaksi, activeKeyId, getSigningKey, kirimNotifikasi } = K;
const { wajibPengguna } = require('../auth_admin');

const router = express.Router();

router.post('/create-va', wajibPengguna, batasTransaksi, async (req, res) => {
  try {
    const { orderId, bank } = req.body;
    const validBanks = ['bca', 'bni', 'mandiri'];
    const bankLower = (bank || '').toString().toLowerCase();

    if (!orderId || !bank || !validBanks.includes(bankLower)) {
      return res.status(400).json({
        success: false,
        message: 'orderId dan bank (bca/bni/mandiri) wajib disertakan',
      });
    }

    const { orderRef, orderData, grossAmount } = await loadOrderForCharge(orderId, req.pengguna.uid);

    // Idempotency: VA yang masih berlaku dikembalikan apa adanya, bukan dibuat baru.
    if (orderData.vaNumber && isFutureTimestamp(orderData.vaExpiresAt)) {
      return res.json({
        success: true,
        va_number: orderData.vaNumber,
        bank: orderData.vaBank || bankLower,
        bill_key: orderData.billKey || null,
        biller_code: orderData.billerCode || null,
        expires_at: orderData.vaExpiresAt && orderData.vaExpiresAt.toDate
          ? orderData.vaExpiresAt.toDate().toISOString() : null,
        order_id: orderId,
        transaction_status: 'pending',
        reused: true,
      });
    }

    const midtransOrderId = uniqueMidtransOrderId(orderData.kodeBooking || orderId);

    const parameter = {
      payment_type: 'bank_transfer',
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: grossAmount,
      },
      bank_transfer: { bank: bankLower },
      customer_details: {
        first_name: orderData.namaPembeli || 'Pembeli',
        email: orderData.emailPembeli || 'guest@soundwave.id',
        phone: orderData.teleponPembeli || '08123456789',
      },
      item_details: [
        {
          id: orderData.idTiket || orderData.idKonser || 'TIKET',
          price: grossAmount - 5000 > 0 ? grossAmount - 5000 : grossAmount,
          quantity: orderData.jumlahTiket || 1,
          name: `${orderData.judulKonser || 'Tiket'} (${orderData.kategoriTiket || ''})`.substring(0, 50),
        },
        { id: 'BIAYA-ADMIN', price: 5000, quantity: 1, name: 'Biaya Layanan' },
      ],
      expiry: { unit: 'day', duration: 1 }, // VA berlaku 24 jam
    };

    const chargeResponse = await core.charge(parameter);

    // BCA & BNI → va_numbers[]; Mandiri → bill_key + biller_code
    let vaNumber = null;
    let vaBank = bankLower;
    let billKey = null;
    let billerCode = null;

    if (Array.isArray(chargeResponse.va_numbers) && chargeResponse.va_numbers.length > 0) {
      vaNumber = chargeResponse.va_numbers[0].va_number;
      vaBank = chargeResponse.va_numbers[0].bank || vaBank;
    } else if (chargeResponse.permata_va_number) {
      vaNumber = chargeResponse.permata_va_number;
      vaBank = 'permata';
    } else if (chargeResponse.bill_key) {
      billKey = chargeResponse.bill_key;
      billerCode = chargeResponse.biller_code;
      vaNumber = billKey; // Nomor utama untuk ditampilkan / disalin
      vaBank = 'mandiri';
    }

    if (!vaNumber) {
      return res.status(502).json({
        success: false,
        message: 'Midtrans tidak mengembalikan nomor VA: ' + JSON.stringify(chargeResponse).substring(0, 200),
      });
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await orderRef.update({
      midtransOrderId,
      vaNumber,
      vaBank,
      billKey: billKey || null,
      billerCode: billerCode || null,
      paymentType: 'bank_transfer',
      metodePembayaran: `Transfer Bank (${vaBank.toUpperCase()})`,
      midtransTransactionId: chargeResponse.transaction_id || null,
      vaExpiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      auditTrail: admin.firestore.FieldValue.arrayUnion({
        event: 'VA_CREATED',
        bank: vaBank,
        vaNumber,
        timestamp: new Date().toISOString(),
      }),
    });

    log.note(res, `VA ${vaBank} dibuat`);
    res.json({
      success: true,
      va_number: vaNumber,
      bank: vaBank,
      bill_key: billKey,
      biller_code: billerCode,
      expires_at: expiresAt.toISOString(),
      order_id: orderId,
      transaction_status: chargeResponse.transaction_status || 'pending',
    });
  } catch (err) {
    log.fail(res, 'create-va', err);
    const status = err.code || 500;
    res.status(status).json({
      success: false,
      message: 'Gagal membuat Virtual Account: ' + (err.message || err),
    });
  }
});

router.post('/create-gopay', wajibPengguna, batasTransaksi, async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId wajib disertakan' });
    }

    const { orderRef, orderData, grossAmount } = await loadOrderForCharge(orderId, req.pengguna.uid);

    // Idempotency: QR GoPay yang masih berlaku dikembalikan apa adanya.
    if (orderData.gopayQrString && isFutureTimestamp(orderData.gopayExpiresAt)) {
      return res.json({
        success: true,
        qr_string: orderData.gopayQrString,
        qr_image_url: orderData.gopayQrImageUrl || buildQrImageUrl(orderData.gopayQrString),
        expires_at: orderData.gopayExpiresAt && orderData.gopayExpiresAt.toDate
          ? orderData.gopayExpiresAt.toDate().toISOString() : null,
        order_id: orderId,
        transaction_status: 'pending',
        reused: true,
      });
    }

    const midtransOrderId = uniqueMidtransOrderId(orderData.kodeBooking || orderId);

    const parameter = {
      payment_type: 'gopay',
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: grossAmount,
      },
      customer_details: {
        first_name: orderData.namaPembeli || 'Pembeli',
        email: orderData.emailPembeli || 'guest@soundwave.id',
        phone: orderData.teleponPembeli || '08123456789',
      },
      gopay: {
        enable_callback: true,
        callback_url: (process.env.GOPAY_CALLBACK_URL || 'https://soundwave.id/callback'),
      },
      expiry: { unit: 'minute', duration: 5 }, // GoPay QR berlaku 5 menit
    };

    const chargeResponse = await core.charge(parameter);

    // GoPay mengembalikan actions[] berisi generate-qr-code. Sebagian versi
    // langsung mengirim qr_string.
    let qrString = chargeResponse.qr_string || chargeResponse.qrcode_string || null;
    let qrImageUrl = chargeResponse.qr_code_url || null;

    if (!qrString && Array.isArray(chargeResponse.actions)) {
      const qrAction = chargeResponse.actions.find(
        (a) => a.name === 'generate-qr-code' || (a.url && a.url.includes('gopay-qr'))
      );
      if (qrAction && qrAction.url) {
        const actionResp = await fetchActionUrl(qrAction.url);
        if (actionResp && typeof actionResp === 'object') {
          qrString = actionResp.qr_string || actionResp.qrcode_string || qrString;
          qrImageUrl = actionResp.qr_code_url || actionResp.qrcode_url || qrImageUrl;
        }
        // Fallback: render QR dari action URL itu sendiri
        if (!qrString) qrString = qrAction.url;
      }
    }

    if (!qrString) {
      return res.status(502).json({
        success: false,
        message: 'Midtrans tidak mengembalikan QR GoPay: ' + JSON.stringify(chargeResponse).substring(0, 200),
      });
    }

    qrImageUrl = qrImageUrl || buildQrImageUrl(qrString);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    await orderRef.update({
      midtransOrderId,
      gopayQrString: qrString,
      gopayQrImageUrl: qrImageUrl,
      paymentType: 'gopay',
      metodePembayaran: 'GoPay',
      midtransTransactionId: chargeResponse.transaction_id || null,
      gopayExpiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      auditTrail: admin.firestore.FieldValue.arrayUnion({
        event: 'GOPAY_QR_CREATED',
        timestamp: new Date().toISOString(),
      }),
    });

    log.note(res, `QR GoPay dibuat · berlaku 5 menit`);
    res.json({
      success: true,
      qr_string: qrString,
      qr_image_url: qrImageUrl,
      expires_at: expiresAt.toISOString(),
      order_id: orderId,
      transaction_status: chargeResponse.transaction_status || 'pending',
    });
  } catch (err) {
    log.fail(res, 'create-gopay', err);
    const status = err.code || 500;
    res.status(status).json({
      success: false,
      message: 'Gagal membuat QR GoPay: ' + (err.message || err),
    });
  }
});

router.post('/create-qris', wajibPengguna, batasTransaksi, async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId wajib disertakan' });
    }

    const { orderRef, orderData, grossAmount } = await loadOrderForCharge(orderId, req.pengguna.uid);

    // Idempotency: QR QRIS yang masih berlaku dikembalikan apa adanya.
    if (orderData.qrisQrString && isFutureTimestamp(orderData.qrisExpiresAt)) {
      return res.json({
        success: true,
        qr_string: orderData.qrisQrString,
        qr_image_url: orderData.qrisQrImageUrl || buildQrImageUrl(orderData.qrisQrString),
        expires_at: orderData.qrisExpiresAt && orderData.qrisExpiresAt.toDate
          ? orderData.qrisExpiresAt.toDate().toISOString() : null,
        order_id: orderId,
        transaction_status: 'pending',
        reused: true,
      });
    }

    const midtransOrderId = uniqueMidtransOrderId(orderData.kodeBooking || orderId);

    const parameter = {
      payment_type: 'qris',
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: grossAmount,
      },
      customer_details: {
        first_name: orderData.namaPembeli || 'Pembeli',
        email: orderData.emailPembeli || 'guest@soundwave.id',
        phone: orderData.teleponPembeli || '08123456789',
      },
      // Jangan set qris.acquirer = 'gpn'. Sandbox Midtrans menolaknya dengan
      // HTTP 500 "Our system is recovering". Biarkan default, sudah terbukti jalan.
      expiry: { unit: 'minute', duration: 5 }, // QRIS QR berlaku 5 menit
    };

    const chargeResponse = await core.charge(parameter);

    // QRIS mengembalikan qr_string langsung, tanpa actions[].
    let qrString = chargeResponse.qr_string || chargeResponse.qrcode_string || null;
    let qrImageUrl = chargeResponse.qr_code_url || null;

    if (!qrString && Array.isArray(chargeResponse.actions)) {
      const qrAction = chargeResponse.actions.find((a) => a.url);
      if (qrAction && qrAction.url) {
        const actionResp = await fetchActionUrl(qrAction.url);
        if (actionResp && typeof actionResp === 'object') {
          qrString = actionResp.qr_string || qrString;
          qrImageUrl = actionResp.qr_code_url || qrImageUrl;
        }
      }
    }

    if (!qrString) {
      return res.status(502).json({
        success: false,
        message: 'Midtrans tidak mengembalikan QR QRIS: ' + JSON.stringify(chargeResponse).substring(0, 200),
      });
    }

    qrImageUrl = qrImageUrl || buildQrImageUrl(qrString);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    await orderRef.update({
      midtransOrderId,
      qrisQrString: qrString,
      qrisQrImageUrl: qrImageUrl,
      paymentType: 'qris',
      metodePembayaran: 'QRIS',
      midtransTransactionId: chargeResponse.transaction_id || null,
      qrisExpiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      auditTrail: admin.firestore.FieldValue.arrayUnion({
        event: 'QRIS_QR_CREATED',
        timestamp: new Date().toISOString(),
      }),
    });

    log.note(res, `QR QRIS dibuat · berlaku 5 menit`);
    res.json({
      success: true,
      qr_string: qrString,
      qr_image_url: qrImageUrl,
      expires_at: expiresAt.toISOString(),
      order_id: orderId,
      transaction_status: chargeResponse.transaction_status || 'pending',
    });
  } catch (err) {
    log.fail(res, 'create-qris', err);
    const status = err.code || 500;
    res.status(status).json({
      success: false,
      message: 'Gagal membuat QR QRIS: ' + (err.message || err),
    });
  }
});

router.post('/poll-payment', wajibPengguna, async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId wajib disertakan' });
    }

    // Midtrans memakai kodeBooking sebagai order_id, jadi order dibaca dulu.
    const orderRef = db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();
    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }
    const orderData = orderDoc.data();

    // Cek kepemilikan (rute ini juga bisa mengubah status).
    if (orderData.userId && orderData.userId !== req.pengguna.uid) {
      return res.status(403).json({
        success: false,
        message: 'Pesanan ini bukan milik akun Anda',
      });
    }

    const midtransOrderId = orderData.midtransOrderId || orderData.kodeBooking || orderId;

    const statusResponse = await core.transaction.status(midtransOrderId);

    const txStatus = statusResponse.transaction_status || 'pending';
    const fraudStatus = statusResponse.fraud_status;

    let mappedStatus = 'PENDING';
    let isPaid = false;
    if (txStatus === 'capture' && fraudStatus === 'accept') {
      mappedStatus = 'AKTIF'; isPaid = true;
    } else if (txStatus === 'settlement') {
      mappedStatus = 'AKTIF'; isPaid = true;
    } else if (['deny', 'cancel', 'expire'].includes(txStatus)) {
      mappedStatus = 'CANCELLED';
    }

    let lunas = null;

    if (isPaid && orderData.status !== 'AKTIF' && orderData.status !== 'TERPAKAI') {
      try {
        await db.runTransaction(async (transaction) => {
          const freshDoc = await transaction.get(orderRef);
          if (!freshDoc.exists) return;
          const freshData = freshDoc.data();
          if (freshData.status === 'AKTIF' || freshData.status === 'TERPAKAI') return;

          const privKey = crypto.createPrivateKey({ key: getSigningKey(), format: 'der', type: 'pkcs8' });
          const canonicalPayload = `SW2|${activeKeyId}|${orderRef.id}|${freshData.kodeBooking}|${freshData.idKonser}|${freshData.kategoriTiket}|${freshData.jumlahTiket}`;
          const edSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload), privKey).toString('hex');

          transaction.update(orderRef, {
            status: 'AKTIF',
            qrPayloadSignature: `${canonicalPayload}|${edSignatureHex}`,
            paymentDetails: {
              transactionStatus: txStatus,
              fraudStatus: fraudStatus || null,
              paymentType: statusResponse.payment_type || orderData.paymentType || null,
              processedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            auditTrail: admin.firestore.FieldValue.arrayUnion({
              event: 'POLL_PAYMENT_SETTLED',
              status: 'AKTIF',
              timestamp: new Date().toISOString(),
              transactionStatus: txStatus,
            }),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });

          lunas = freshData;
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

        log.note(res, `pembayaran selesai · tiket AKTIF`);
      } catch (txErr) {
        log.warn(`[poll-payment] Firestore update failed (non-fatal): ${txErr.message}`);
      }
    }

    res.json({
      success: true,
      order_id: orderId,
      transaction_status: txStatus,
      status: mappedStatus,
      fraud_status: fraudStatus || null,
      payment_type: statusResponse.payment_type || null,
      is_paid: isPaid,
    });
  } catch (err) {
    log.fail(res, 'poll-payment', err);
    res.status(500).json({
      success: false,
      message: 'Gagal mengecek status pembayaran: ' + (err.message || err),
    });
  }
});

module.exports = router;
