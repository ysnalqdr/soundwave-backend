'use strict';
// Rute tiket.

const express = require('express');
const K = require('../lib/konteks');
const { admin, log, db, batasAdmin } = K;
const { wajibAdmin } = require('../auth_admin');

const router = express.Router();

router.post('/sync-offline-scans', wajibAdmin, batasAdmin, async (req, res) => {
  try {
    const { scans } = req.body;
    if (!Array.isArray(scans) || scans.length === 0) {
      return res.json({ syncedCount: 0, duplicateCount: 0 });
    }

    let syncedCount = 0;
    let duplicateCount = 0;

    for (const scan of scans) {
      const { scanId, orderId } = scan || {};
      if (!orderId || typeof orderId !== 'string') continue;

      const orderRef = db.collection('orders').doc(orderId);

      // Transaksi supaya tidak ada dua catatan TERPAKAI.
      const hasil = await db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);
        if (!orderDoc.exists) return 'missing';

        const data = orderDoc.data();
        if (data.status !== 'AKTIF') return 'duplicate';

        // Idempotensi per scanId.
        const sudahAda = Array.isArray(data.auditTrail)
          && data.auditTrail.some(
            (a) => a && a.event === 'OFFLINE_GATE_SCAN_SYNCED' && a.scanId === scanId,
          );
        if (sudahAda) return 'duplicate';

        transaction.update(orderRef, {
          status: 'TERPAKAI',
          tanggalDigunakan: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          auditTrail: admin.firestore.FieldValue.arrayUnion({
            event: 'OFFLINE_GATE_SCAN_SYNCED',
            scanId: scanId || null,
            syncedBy: req.admin ? req.admin.uid : null,
            timestamp: new Date().toISOString(),
          }),
        });
        return 'synced';
      });

      if (hasil === 'synced') syncedCount++;
      else duplicateCount++;
    }

    res.json({ syncedCount, duplicateCount });
  } catch (err) {
    log.fail(res, 'sync-offline-scans', err);
    res.status(500).json({ error: 'Sync failed' });
  }
});

module.exports = router;
