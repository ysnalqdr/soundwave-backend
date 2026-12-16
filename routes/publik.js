'use strict';
// Rute publik.

const express = require('express');
const K = require('../lib/konteks');
const { isProduction, activeKeyId, publicKeyHex } = K;

const router = express.Router();

router.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'SoundWave Backend',
    midtrans: isProduction ? 'production' : 'sandbox',
    timestamp: new Date().toISOString(),
  });
});

// Manifest kunci publik untuk verifikasi tiket offline.
router.get('/public-keys', (req, res) => {
  res.json({
    aktif: activeKeyId,
    kunci: { [activeKeyId]: publicKeyHex },
    dicabut: ['v0', 'v1', 'v2'],
  });
});

module.exports = router;
