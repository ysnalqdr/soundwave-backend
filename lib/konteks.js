'use strict';
// Konteks bersama: db, log, kunci tanda tangan, helper.

const crypto = require('crypto');
const admin = require('firebase-admin');
const midtransClient = require('midtrans-client');
const log = require('../logger');
const { buatPengirim } = require('../notifikasi');
const { headerKeamanan, batasiLaju } = require('../keamanan_http');

const db = admin.firestore();

const { kirimNotifikasi, kirimPush } = buatPengirim({
  db,
  messaging: admin.messaging(),
  log,
});

const isProduction = process.env.MIDTRANS_IS_PRODUCTION === 'true';
const serverKey = process.env.MIDTRANS_SERVER_KEY || '';
const clientKey = process.env.MIDTRANS_CLIENT_KEY || '';

const HOLD_MENIT = Number(process.env.RESERVATION_HOLD_MINUTES || 5);
const HOLD_MS = HOLD_MENIT * 60 * 1000;

const snap = new midtransClient.Snap({ isProduction, serverKey, clientKey });
const core = new midtransClient.CoreApi({ isProduction, serverKey, clientKey });

// Penanda stok sudah dipotong. Dipakai checkout, webhook, settle-dev, dan
// penyapu supaya potong/lepas tidak pernah dobel.
function stokSudahDipotong(order) {
  if (!order) return false;
  if (order.stokDilepas === true) return false;
  if (order.stokDipotong === true) return true;
  if (order.stokDipotong === false) return false;
  return order.status === 'RESERVED';
}

function rupiah(n) {
  return 'Rp ' + (Math.round(Number(n)) || 0).toLocaleString('id-ID');
}

function buildQrImageUrl(qrString) {
  if (!qrString) return null;
  return `https://quickchart.io/qr?text=${encodeURIComponent(qrString)}&size=300&dark=000000&light=FFFFFF&margin=2`;
}

function uniqueMidtransOrderId(base) {
  const clean = (base || 'SW').toString().replace(/[^A-Za-z0-9\-_.]/g, '').slice(0, 30);
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return `${clean}-${suffix}`.slice(0, 50);
}

function isFutureTimestamp(value) {
  try {
    if (!value) return false;
    const ms = typeof value.toMillis === 'function'
      ? value.toMillis()
      : (value instanceof Date ? value.getTime() : new Date(value).getTime());
    return Number.isFinite(ms) && ms > Date.now();
  } catch (_) {
    return false;
  }
}

async function fetchActionUrl(url) {
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': 'Basic ' + Buffer.from(serverKey + ':').toString('base64'),
        'Accept': 'application/json',
      },
    });
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('application/json')) return await resp.json();
    return { _text: await resp.text(), _contentType: contentType };
  } catch (e) {
    return { _error: e.message };
  }
}

const activeKeyId = process.env.ED25519_KEY_ID || 'v1';

function getSigningKey() {
  const hex = process.env.ED25519_PRIVATE_KEY_HEX;
  if (!hex) {
    throw new Error(
      'ED25519_PRIVATE_KEY_HEX belum diisi. Jalankan "node buat_kunci_qr.js", ' +
        'lalu salin hasilnya ke .env. Kunci privat tidak boleh ada di dalam repo.',
    );
  }
  return Buffer.from(hex, 'hex');
}

// Kunci publik untuk /public-keys.
let publicKeyHex = null;
try {
  const priv = crypto.createPrivateKey({
    key: getSigningKey(),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = crypto.createPublicKey(priv);
  publicKeyHex = pub.export({ type: 'spki', format: 'der' }).slice(-32).toString('hex');
} catch (_) {
  publicKeyHex = null;
}

// Ambil pesanan untuk ditagih, nominal dihitung ulang dari database.
async function loadOrderForCharge(orderId, uid) {
  const { hitungRincianHarga, hitungDiskonVoucher } = require('../perhitungan_harga');
  const { hitungUlangHarga, rincianUntukSimpan } = require('../validasi_pesanan');

  const orderRef = db.collection('orders').doc(orderId);
  const orderDoc = await orderRef.get();
  if (!orderDoc.exists) {
    const err = new Error('Pesanan tidak ditemukan');
    err.code = 404;
    throw err;
  }
  const orderData = orderDoc.data();

  // Cek kepemilikan (menutup VA, GoPay, QRIS).
  if (uid && orderData.userId && orderData.userId !== uid) {
    const err = new Error('Pesanan ini bukan milik akun Anda');
    err.code = 403;
    throw err;
  }

  const hasil = await hitungUlangHarga(db, orderData, {
    hitungRincianHarga,
    hitungDiskonVoucher,
  });

  const grossAmount = hasil.total;
  if (!grossAmount || grossAmount <= 0) {
    const err = new Error('Total harga tidak valid');
    err.code = 422;
    throw err;
  }

  const bedaTotal = Math.round(Number(orderData.totalHarga) || 0) !== grossAmount;
  const bedaDiskon = Math.round(Number(orderData.diskon) || 0) !== hasil.rincian.diskon;
  if (bedaTotal || bedaDiskon) {
    log.warn(
      `[SECURITY] Nominal pesanan ${orderId} tidak cocok. `
      + `Expected ${grossAmount} (diskon ${hasil.rincian.diskon}), `
      + `got ${orderData.totalHarga} (diskon ${orderData.diskon || 0}). Diperbaiki.`,
    );
    await orderRef.update({
      ...rincianUntukSimpan(hasil),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }

  return { orderRef, orderData, grossAmount, hasil };
}

const batasAdmin = batasiLaju({ maks: 60, nama: 'rute admin' });
const batasTransaksi = batasiLaju({ maks: 30, nama: 'pembuatan transaksi' });

module.exports = {
  crypto,
  admin,
  log,
  db,
  kirimNotifikasi,
  kirimPush,
  isProduction,
  serverKey,
  clientKey,
  HOLD_MENIT,
  HOLD_MS,
  snap,
  core,
  stokSudahDipotong,
  rupiah,
  buildQrImageUrl,
  uniqueMidtransOrderId,
  isFutureTimestamp,
  fetchActionUrl,
  activeKeyId,
  getSigningKey,
  publicKeyHex,
  loadOrderForCharge,
  batasAdmin,
  batasTransaksi,
  headerKeamanan,
  batasiLaju,
};
