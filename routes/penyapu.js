'use strict';
// Rute penyapu.

const express = require('express');
const K = require('../lib/konteks');
const { admin, log, db, kirimNotifikasi, stokSudahDipotong, batasiLaju, HOLD_MENIT } = K;
const { wajibPengguna } = require('../auth_admin');

const router = express.Router();

async function sapuReservasiKedaluwarsa(limit = 50) {
  const sekarang = admin.firestore.Timestamp.fromMillis(Date.now());
  // Query hanya menyentuh satu field (reservedUntil), jadi tidak butuh
  // composite index.
  const snap = await db.collection('orders')
    .where('reservedUntil', '<', sekarang)
    .limit(limit)
    .get();

  let stokDilepas = 0;
  const selesai = [];

  for (const doc of snap.docs) {
    const awal = doc.data();
    if (awal.status !== 'PENDING' && awal.status !== 'RESERVED') continue;

    const hasil = await db.runTransaction(async (transaction) => {
      const fresh = await transaction.get(doc.ref);
      if (!fresh.exists) return null;

      const o = fresh.data();
      if (o.status !== 'PENDING' && o.status !== 'RESERVED') return null;

      const qty = o.jumlahTiket || 1;
      const bolehLepas = !!o.idTiket && stokSudahDipotong(o);

      if (bolehLepas) {
        const ticketRef = db.collection('tickets').doc(o.idTiket);
        const ticketDoc = await transaction.get(ticketRef);
        if (ticketDoc.exists) {
          const td = ticketDoc.data();
          transaction.update(ticketRef, {
            stok: (td.stok || 0) + qty,
            terjual: Math.max(0, (td.terjual || 0) - qty),
            revisionCounter: (td.revisionCounter || 0) + 1,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      }

      transaction.update(doc.ref, {
        status: 'EXPIRED',
        ...(bolehLepas ? { stokDilepas: true } : {}),
        expiredAt: admin.firestore.FieldValue.serverTimestamp(),
        auditTrail: admin.firestore.FieldValue.arrayUnion({
          event: 'RESERVATION_EXPIRED',
          stokDilepas: !!bolehLepas,
          timestamp: new Date().toISOString(),
        }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return {
        userId: o.userId || null,
        kode: o.kodeBooking || doc.id,
        id: doc.id,
        dilepas: !!bolehLepas,
      };
    });

    if (hasil) {
      if (hasil.dilepas) stokDilepas++;
      selesai.push(hasil);
    }
  }

  for (const n of selesai) {
    if (!n.userId) continue;
    try {
      await kirimNotifikasi(n.userId, {
        title: 'Waktu pembayaranmu habis ⏰',
        message: `Pesanan ${n.kode} kedaluwarsa karena tidak dibayar dalam ${HOLD_MENIT} menit. `
          + (n.dilepas
            ? 'Tenang, stok tiketnya sudah dilepas — silakan pesan ulang kalau masih ingin datang.'
            : 'Pesanan ini ditutup tanpa memotong stok, jadi tiketnya tetap tersedia.'),
        type: 'order_expired',
        refId: n.id,
      });
    } catch (_) { /* notifikasi tidak boleh menggagalkan penyapuan */ }
  }

  return { diperiksa: snap.size, kedaluwarsa: selesai.length, stokDilepas };
}

// Penyapu reservasi kedaluwarsa; dibatasi 10/menit per UID.
const batasSapu = batasiLaju({ maks: 10, nama: 'penyapu reservasi' });

router.post('/sweep-expired', wajibPengguna, batasSapu, async (req, res) => {
  try {
    const hasil = await sapuReservasiKedaluwarsa();
    log.note(res, `sapu reservasi · ${hasil.kedaluwarsa} kedaluwarsa · ${hasil.stokDilepas} stok dilepas`);
    res.json({ success: true, ...hasil });
  } catch (err) {
    log.fail(res, 'sweep-expired', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Penyapu berjalan tiap 30 detik. Aplikasi tidak menentukan waktu.
router.sapuReservasiKedaluwarsa = sapuReservasiKedaluwarsa;

module.exports = router;
