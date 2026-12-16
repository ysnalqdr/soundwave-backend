'use strict';
// Rute invoice.

const express = require('express');
const K = require('../lib/konteks');
const { admin, log, db } = K;
const { wajibPengguna } = require('../auth_admin');

const router = express.Router();

router.get('/invoice/:orderId', wajibPengguna, async (req, res) => {
  try {
    const { orderId } = req.params;
    const orderRef = db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();
    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }
    const orderData = orderDoc.data();
    if (orderData.userId !== req.pengguna.uid) {
      return res.status(403).json({ success: false, message: 'Invoice ini bukan milik akun Anda' });
    }

    let invoiceNumber = orderData.invoiceNumber;
    if (!invoiceNumber) {
      const year = new Date().getFullYear();
      const seq = String(Math.floor(1000 + Math.random() * 9000));
      invoiceNumber = `INV-SW-${year}-${seq}`;
      await orderRef.update({
        invoiceNumber,
        invoiceGeneratedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    // Harga diambil dari koleksi tickets, bukan dari total pesanan.
    let ticketPrice = 0;
    if (orderData.idTiket) {
      const ticketDoc = await db.collection('tickets').doc(orderData.idTiket).get();
      if (ticketDoc.exists) {
        ticketPrice = Number(ticketDoc.data().harga) || 0;
      }
    }
    const qty = Number(orderData.jumlahTiket) || 1;
    if (!ticketPrice) {
      // Cadangan: turunkan dari totalHarga setelah dikurangi biaya layanan 5000.
      const derived = (Number(orderData.totalHarga) - 5000) / qty;
      if (derived > 0) ticketPrice = Math.round(derived);
    }

    const items = [{
      name: `${orderData.judulKonser || 'Tiket Konser'} (${orderData.kategoriTiket || ''})`.trim(),
      price: ticketPrice,
      qty,
    }];

    const subtotal = ticketPrice * qty;
    const ppn11 = Math.round(subtotal * 0.11);
    const total = subtotal + ppn11;

    let date = new Date().toISOString();
    if (orderData.createdAt) {
      try {
        date = orderData.createdAt._seconds
          ? orderData.createdAt.toDate().toISOString()
          : new Date(orderData.createdAt).toISOString();
      } catch (_) { /* keep now */ }
    }

    res.json({
      invoiceNumber,
      date,
      buyerName: orderData.namaPembeli || null,
      buyerEmail: orderData.emailPembeli || null,
      items,
      subtotal,
      ppn11,
      total,
      status: orderData.status || null,
      paymentMethod: orderData.metodePembayaran || orderData.paymentType || null,
    });
  } catch (err) {
    log.fail(res, 'invoice', err);
    res.status(500).json({ success: false, message: 'Gagal membuat invoice: ' + (err.message || err) });
  }
});

// Lewat HOLD_MENIT menit, PENDING jadi EXPIRED tanpa melepas stok, sedangkan
// RESERVED jadi EXPIRED dan stoknya dilepas sekali. Dulu penyapu hanya
// mengenal PENDING, jadi pesanan RESERVED nyangkut dan stoknya terkunci.

module.exports = router;
