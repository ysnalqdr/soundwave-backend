'use strict';
// Rute transaksi.

const express = require('express');
const K = require('../lib/konteks');
const { crypto, admin, log, db, HOLD_MENIT, HOLD_MS, snap, stokSudahDipotong, getSigningKey, batasTransaksi, activeKeyId, kirimNotifikasi } = K;
const { wajibPengguna } = require('../auth_admin');
const {
  hitungRincianHarga,
  hitungDiskonVoucher,
  TARIF_PAJAK_PERSEN,
  TARIF_LAYANAN_PERSEN,
} = require('../perhitungan_harga');
const {
  hitungUlangHarga,
  rincianUntukSimpan,
  periksaJumlahTiket,
} = require('../validasi_pesanan');

const router = express.Router();

// Pesanan yang gagal karena stok habis ditutup, jangan dibiarkan menggantung.
async function tandaiGagalStok(orderId, pesan) {
  try {
    const ref = db.collection('orders').doc(orderId);
    const snap = await ref.get();
    if (!snap.exists) return;

    const o = snap.data();
    if (o.status !== 'PENDING' && o.status !== 'RESERVED') return;
    if (stokSudahDipotong(o)) return; // stok sudah terpotong: bukan kasus ini

    await ref.update({
      status: 'CANCELLED',
      alasanBatal: 'Stok tiket habis',
      batalKarenaStok: true,
      cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      auditTrail: admin.firestore.FieldValue.arrayUnion({
        event: 'CHECKOUT_FAILED_NO_STOCK',
        pesan: String(pesan).substring(0, 200),
        timestamp: new Date().toISOString(),
      }),
    });

    await kirimNotifikasi(o.userId, {
      title: 'Pembelian gagal — stok habis 😔',
      message: `Tiket untuk ${o.judulKonser || 'konser ini'} sudah habis `
        + 'sebelum pesananmu selesai. Kamu tidak tertagih apa pun. '
        + 'Silakan pilih konser atau kategori lain.',
      type: 'payment_cancelled',
      refId: orderId,
    });
  } catch (e) {
    log.warn(`[checkout] gagal menandai pesanan ${orderId}: ${e.message}`);
  }
}

router.post('/create-transaction', wajibPengguna, batasTransaksi, async (req, res) => {
  try {
    const { orderId } = req.body;
    // Identitas diambil dari token, bukan dari body permintaan.
    const userId = req.pengguna.uid;

    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId wajib disertakan' });
    }

    const orderRef = db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();

    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }

    const orderData = orderDoc.data();

    if (userId && orderData.userId !== userId) {
      return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke pesanan ini' });
    }

    if (orderData.status !== 'PENDING') {
      return res.status(400).json({
        success: false,
        message: `Pesanan sudah berstatus ${orderData.status}, tidak dapat diproses ulang`,
      });
    }

    let authoritativePrice = 0;
    if (orderData.idTiket) {
      const ticketDoc = await db.collection('tickets').doc(orderData.idTiket).get();
      if (!ticketDoc.exists) {
        return res.status(404).json({ success: false, message: 'Data tiket konser tidak ditemukan' });
      }
      const ticketData = ticketDoc.data();
      if (ticketData.stok < orderData.jumlahTiket) {
        return res.status(409).json({
          success: false,
          message: `Stok tiket tidak mencukupi. Sisa stok: ${ticketData.stok}`,
        });
      }
      authoritativePrice = Number(ticketData.harga) || 0;
    }

    // ---------------------------------------------------------------
    // Hitung ulang total dari HARGA DATABASE, termasuk voucher, pajak,
    // dan biaya layanan.
    //
    // Sebelumnya blok ini memakai `harga x jumlah + 5000` saja lalu MENIMPA
    // totalHarga klien. Akibatnya voucher yang dipilih pembeli hilang tepat
    // saat pembayaran dimulai: layar menampilkan Rp 95.000, Midtrans menagih
    // Rp 105.000. Rumusnya sekarang satu, dicerminkan dari
    // `lib/utils/rincian_harga.dart`.
    // ---------------------------------------------------------------
    const subtotal = Math.round(authoritativePrice * orderData.jumlahTiket);

    // Validasi voucher: kode harus ada, aktif, dalam masa berlaku, dan
    // kuotanya belum habis. Potongan dihitung dari subtotal hasil hitung
    // ulang — bukan dari angka kiriman klien.
    let diskonSah = 0;
    let promoDoc = null;
    if (orderData.kodePromo) {
      const promoSnap = await db
        .collection('promo_codes')
        .where('kode', '==', String(orderData.kodePromo).trim().toUpperCase())
        .limit(1)
        .get();

      if (!promoSnap.empty) {
        promoDoc = { id: promoSnap.docs[0].id, ...promoSnap.docs[0].data() };
        const sekarang = Date.now();
        const mulai = promoDoc.berlakuMulai && promoDoc.berlakuMulai.toDate
          ? promoDoc.berlakuMulai.toDate().getTime()
          : new Date(promoDoc.berlakuMulai || 0).getTime();
        const akhir = promoDoc.berlakuAkhir && promoDoc.berlakuAkhir.toDate
          ? promoDoc.berlakuAkhir.toDate().getTime()
          : new Date(promoDoc.berlakuAkhir || 0).getTime();

        const masihBerlaku = promoDoc.aktif !== false
          && sekarang >= mulai
          && sekarang <= akhir
          && (Number(promoDoc.sudahDipakai) || 0) < (Number(promoDoc.maxPakai) || 100);

        if (masihBerlaku) {
          const v = hitungDiskonVoucher(promoDoc, subtotal);
          diskonSah = v.diskon;
          if (v.alasan) {
            log.warn(`[VOUCHER] ${orderData.kodePromo}: ${v.alasan}`);
          }
        } else {
          log.warn(`[VOUCHER] ${orderData.kodePromo} tidak berlaku (waktu/kuota/aktif)`);
        }
      } else {
        log.warn(`[VOUCHER] kode ${orderData.kodePromo} tidak ditemukan`);
      }
    }

    const rincian = hitungRincianHarga(
      authoritativePrice,
      orderData.jumlahTiket,
      diskonSah,
    );
    const authoritativeTotal = rincian.total;

    // Simpan rincian supaya struk bisa menampilkan komponennya dan refund
    // bisa dihitung ulang dengan benar.
    const rincianUntukSimpan = {
      subtotal: rincian.subtotal,
      kodePromo: diskonSah > 0 ? String(orderData.kodePromo).toUpperCase() : null,
      diskon: rincian.diskon,
      pajak: rincian.pajak,
      biayaLayananPersen: rincian.layananPersen,
      biayaLayananTetap: rincian.layananTetap,
      totalHarga: authoritativeTotal,
    };

    // Harga dari klien ditimpa hasil hitung ulang server.
    const bedaTotal = Math.round(Number(orderData.totalHarga) || 0) !== authoritativeTotal;
    const bedaDiskon = Math.round(Number(orderData.diskon) || 0) !== rincian.diskon;
    if (bedaTotal || bedaDiskon) {
      log.warn(
        `[SECURITY] Price mismatch order ${orderId}. ` +
        `Expected total ${authoritativeTotal} (diskon ${rincian.diskon}), ` +
        `got total ${orderData.totalHarga} (diskon ${orderData.diskon || 0})`,
      );
      await orderRef.update({
        ...rincianUntukSimpan,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } else if (orderData.kodePromo && !orderData.subtotal) {
      // Pesanan lama dari aplikasi versi sebelumnya: belum punya rincian.
      await orderRef.update({
        ...rincianUntukSimpan,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    if (orderData.snapToken && orderData.snapRedirectUrl) {
      return res.json({
        success: true,
        token: orderData.snapToken,
        redirect_url: orderData.snapRedirectUrl,
        order_id: orderId,
      });
    }

    const parameter = {
      transaction_details: {
        order_id: orderData.kodeBooking || orderId,
        gross_amount: authoritativeTotal,
      },
      // Rincian item HARUS berjumlah tepat sama dengan gross_amount,
      // kalau tidak Midtrans menolak transaksi. Karena itu komponennya
      // diturunkan dari `rincian` yang sama dengan total — bukan dihitung
      // ulang di sini. Struk Midtrans juga jadi transparan: pembeli melihat
      // harga tiket, potongan voucher, pajak, dan biaya layanan terpisah.
      item_details: authoritativePrice > 0
        ? [
            {
              id: orderData.idTiket || orderData.idKonser,
              price: authoritativePrice,
              quantity: orderData.jumlahTiket,
              name: `${orderData.judulKonser} (${orderData.kategoriTiket})`.substring(0, 50),
            },
            ...(rincian.diskon > 0
              ? [{
                  id: 'DISKON',
                  price: -rincian.diskon,
                  quantity: 1,
                  name: `Potongan ${String(orderData.kodePromo).toUpperCase()}`.substring(0, 50),
                }]
              : []),
            {
              id: 'PAJAK',
              price: rincian.pajak,
              quantity: 1,
              name: `Pajak Hiburan ${TARIF_PAJAK_PERSEN}%`,
            },
            {
              id: 'LAYANAN-PERSEN',
              price: rincian.layananPersen,
              quantity: 1,
              name: `Biaya Layanan ${TARIF_LAYANAN_PERSEN}%`,
            },
            {
              id: 'LAYANAN-TETAP',
              price: rincian.layananTetap,
              quantity: 1,
              name: 'Biaya Layanan',
            },
          ]
        : [
            {
              id: orderData.idKonser || orderId,
              price: authoritativeTotal,
              quantity: 1,
              name: `${orderData.judulKonser}`.substring(0, 50),
            },
          ],
      customer_details: {
        first_name: orderData.namaPembeli,
        email: orderData.emailPembeli,
        phone: orderData.teleponPembeli || '08123456789',
      },
    };

    const transaction = await snap.createTransaction(parameter);

    await orderRef.update({
      snapToken: transaction.token,
      snapRedirectUrl: transaction.redirect_url,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    log.note(res, `token Snap dibuat`);

    res.json({
      success: true,
      token: transaction.token,
      redirect_url: transaction.redirect_url,
      order_id: orderId,
    });
  } catch (err) {
    log.fail(res, 'create-transaction', err);
    res.status(500).json({ success: false, message: 'Gagal menghubungi payment gateway Midtrans' });
  }
});

router.post('/checkout-atomic', wajibPengguna, batasTransaksi, async (req, res) => {
  try {
    const { orderId, ticketId, revisionCounter } = req.body;

    if (!orderId || !ticketId || !req.body.jumlahTiket) {
      return res.status(400).json({ success: false, message: 'orderId, ticketId, jumlahTiket wajib' });
    }

    // Batas jumlah tiket di server.
    const jumlahTiket = periksaJumlahTiket(req.body.jumlahTiket);

    const orderRef = db.collection('orders').doc(orderId);
    const ticketRef = db.collection('tickets').doc(ticketId);

    // Cek kepemilikan sebelum transaksi.
    const praOrder = await orderRef.get();
    if (!praOrder.exists) {
      return res.status(404).json({ success: false, message: 'Order tidak ditemukan' });
    }
    if (praOrder.data().userId && praOrder.data().userId !== req.pengguna.uid) {
      return res.status(403).json({ success: false, message: 'Pesanan ini bukan milik akun Anda' });
    }

    // Harga dihitung ulang dari database.
    const harga = await hitungUlangHarga(db, praOrder.data(), {
      hitungRincianHarga,
      hitungDiskonVoucher,
    });

    let snapToken = null;
    let redirectUrl = null;
    let finalRevision = null;
    let conflictDetected = false;
    let stokSaatKonflik = null;

    await db.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      const ticketDoc = await transaction.get(ticketRef);

      if (!orderDoc.exists) {
        throw new Error('Order tidak ditemukan');
      }
      if (!ticketDoc.exists) {
        throw new Error('Tiket konser tidak ditemukan');
      }

      const orderData = orderDoc.data();
      const ticketData = ticketDoc.data();

      // PENDING: stok belum dipotong, potong sekarang. RESERVED yang sudah
      // dipotong cukup disegarkan jendela bayarnya.
      const statusAwal = orderData.status;
      const sudahPotong = stokSudahDipotong(orderData);

      if (statusAwal === 'EXPIRED') {
        throw new Error(
          `Waktu pembayaran ${HOLD_MENIT} menit sudah habis. Pesanan kedaluwarsa — silakan pesan ulang.`
        );
      }
      // Pesanan yang batal karena stok habis tidak pernah memegang stok,
      // jadi aman dipakai ulang saat pengguna mencoba lagi.
      const bolehUlang = statusAwal === 'CANCELLED'
        && orderData.batalKarenaStok === true
        && !sudahPotong;

      if (!(statusAwal === 'PENDING' || (statusAwal === 'RESERVED' && sudahPotong) || bolehUlang)) {
        throw new Error(`Order status ${statusAwal}, tidak bisa checkout ulang`);
      }

      const currentRevision = ticketData.revisionCounter || 0;

      // Optimistic lock hanya relevan saat stok akan dipotong. Untuk pesanan yang
      // sudah direservasi, revision sudah naik karena potongan kita sendiri.
      if (!sudahPotong && revisionCounter !== undefined && revisionCounter !== currentRevision) {
        conflictDetected = true;
        stokSaatKonflik = ticketData.stok || 0;
        return;
      }

      if (!sudahPotong) {
        const currentStock = ticketData.stok || 0;
        if (currentStock < jumlahTiket) {
          throw new Error(`Stok tidak cukup. Sisa: ${currentStock}`);
        }

        const newStock = currentStock - jumlahTiket;
        const newRevision = (currentRevision || 0) + 1;
        const newTerjual = Math.max(0, (ticketData.terjual || 0) + jumlahTiket);

        transaction.update(ticketRef, {
          stok: newStock,
          terjual: newTerjual,
          revisionCounter: newRevision,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        finalRevision = newRevision;
      } else {
        finalRevision = currentRevision;
      }

      const privKey = crypto.createPrivateKey({ key: getSigningKey(), format: 'der', type: 'pkcs8' });
      const canonicalPayload = `SW2|${activeKeyId}|${orderRef.id}|${orderData.kodeBooking}|${orderData.idKonser}|${orderData.kategoriTiket}|${jumlahTiket}`;
      const edSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload), privKey).toString('hex');
      const signedQrPayload = `${canonicalPayload}|${edSignatureHex}`;

      // Nominal dari hasil hitung ulang.
      const grossAmount = harga.total;
      const rincian = harga.rincian;
      const namaItem =
        `${orderData.judulKonser} (${orderData.kategoriTiket})`.substring(0, 50);

      // item_details harus berjumlah tepat sama dengan gross_amount (validasi Snap).
      const itemDetails = [
        {
          id: ticketId,
          price: harga.hargaSatuan,
          quantity: harga.jumlahTiket,
          name: namaItem,
        },
        ...(rincian.diskon > 0
          ? [{
              id: 'DISKON',
              price: -rincian.diskon,
              quantity: 1,
              name: `Potongan ${(harga.kodePromo || '').toUpperCase()}`.substring(0, 50),
            }]
          : []),
        { id: 'PAJAK', price: rincian.pajak, quantity: 1, name: `Pajak Hiburan ${TARIF_PAJAK_PERSEN}%` },
        { id: 'LAYANAN-PERSEN', price: rincian.layananPersen, quantity: 1, name: `Biaya Layanan ${TARIF_LAYANAN_PERSEN}%` },
        { id: 'LAYANAN-TETAP', price: rincian.layananTetap, quantity: 1, name: 'Biaya Layanan' },
      ];

      const parameter = {
        transaction_details: {
          order_id: orderData.kodeBooking || orderId,
          gross_amount: grossAmount,
        },
        item_details: itemDetails,
        customer_details: {
          first_name: orderData.namaPembeli,
          email: orderData.emailPembeli,
          phone: orderData.teleponPembeli || '08123456789',
        },
      };

      // Kalau order sudah punya transaksi VA atau QR, snap.createTransaction gagal
      // dengan "order_id already exists". Token lama dipakai ulang dan reservasi
      // stok tetap diselesaikan.
      try {
        const mtxResult = await snap.createTransaction(parameter);
        snapToken = mtxResult.token;
        redirectUrl = mtxResult.redirect_url;
      } catch (snapErr) {
        log.warn(`[checkout-atomic] Snap create skipped (non-fatal): ${(snapErr.message || snapErr).toString().substring(0, 150)}`);
        snapToken = orderData.snapToken || snapToken;
        redirectUrl = orderData.snapRedirectUrl || redirectUrl;
      }

      const metodeBayar = req.body && req.body.metodePembayaran
        ? String(req.body.metodePembayaran).substring(0, 60)
        : null;
      transaction.update(orderRef, {
        status: 'RESERVED',
        // Stok dipotong tepat sekali, jendela bayar dihitung dari jam server.
        stokDipotong: true,
        stokDilepas: false,
        reservedUntil: admin.firestore.Timestamp.fromMillis(Date.now() + HOLD_MS),
        holdMenit: HOLD_MENIT,
        ...rincianUntukSimpan(harga),
        ...(metodeBayar ? { metodePembayaran: metodeBayar } : {}),
        snapToken: snapToken,
        snapRedirectUrl: redirectUrl,
        qrPayloadSignature: signedQrPayload,
        ticketRevisionAtCheckout: finalRevision,
        auditTrail: admin.firestore.FieldValue.arrayUnion({
          event: 'ATOMIC_CHECKOUT_RESERVED',
          ticketRevision: finalRevision,
          timestamp: new Date().toISOString(),
        }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    if (conflictDetected) {
      // Revisi berubah karena orang lain membeli. Kalau sisa stok memang tidak
      // cukup, ini kegagalan sungguhan: tutup pesanan, jangan biarkan menggantung.
      const sisa = Number.isInteger(stokSaatKonflik) ? stokSaatKonflik : null;
      if (sisa !== null && sisa < jumlahTiket) {
        await tandaiGagalStok(orderId, `Stok tidak cukup. Sisa: ${sisa}`);
        return res.status(409).json({
          success: false,
          message: 'Stok tiket habis',
          conflict: true,
          stok_habis: true,
        });
      }

      return res.status(409).json({
        success: false,
        message: 'Stok tiket berubah. Silakan refresh untuk lihat update terbaru',
        currentRevision: finalRevision,
        conflict: true,
      });
    }

    log.note(res, `pesanan dibuat · kursi dikunci`);
    res.json({
      success: true,
      order_id: orderId,
      token: snapToken,
      redirect_url: redirectUrl,
      ticketRevision: finalRevision,
    });
  } catch (err) {
    log.fail(res, 'checkout-atomic', err);
    // Galat 4xx ke statusnya sendiri; stok habis = 409.
    const pesan = String(err && err.message || err);
    if (Number.isInteger(err && err.code) && err.code >= 400 && err.code < 500) {
      return res.status(err.code).json({ success: false, message: pesan });
    }
    // `orderId` di atas ber-scope blok try, jadi ambil ulang dari body.
    const orderIdGagal = req.body && req.body.orderId;
    if (orderIdGagal && /stok tidak cukup|stok tidak mencukupi/i.test(pesan)) {
      await tandaiGagalStok(orderIdGagal, pesan);
      return res.status(409).json({
        success: false,
        message: pesan,
        conflict: true,
        stok_habis: true,
      });
    }
    res.status(500).json({ success: false, message: pesan });
  }
});

module.exports = router;
