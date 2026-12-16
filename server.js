/**
 * SoundWave Backend Lokal — Midtrans + Firebase Admin
 *
 * Backend Node.js untuk demo kampus, gratis. Menggantikan Firebase Cloud
 * Functions yang butuh Blaze plan. Jalankan: node server.js
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const admin = require('firebase-admin');
const log = require('./logger');
const { headerKeamanan, batasiLaju } = require('./keamanan_http');

// .env dibaca sebelum modul lain memuat process.env.
require('dotenv').config ? require('dotenv').config({ quiet: true }) : (() => {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (match && !line.startsWith('#')) {
        process.env[match[1]] = (match[2] || '').replace(/^["']|["']$/g, '');
      }
    });
  }
})();

let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
try {
  let credential;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    credential = admin.credential.cert(serviceAccount);
    firebaseProjectId = firebaseProjectId || serviceAccount.project_id || '';
  } else {
    const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT || './serviceAccountKey.json';
    const resolvedPath = path.isAbsolute(serviceAccountPath)
      ? serviceAccountPath
      : path.resolve(__dirname, serviceAccountPath);
    const serviceAccount = require(resolvedPath);
    credential = admin.credential.cert(serviceAccount);
    firebaseProjectId = firebaseProjectId || serviceAccount.project_id || '';
  }
  admin.initializeApp({ credential });
  log.ok('Firebase Admin SDK siap');
} catch (e) {
  log.err('Firebase Admin SDK gagal init: ' + e.message);
  log.info('  Download serviceAccountKey.json dari Firebase Console → Project Settings → Service Accounts');
  process.exit(1);
}

if (!process.env.MIDTRANS_SERVER_KEY || process.env.MIDTRANS_SERVER_KEY.includes('XXXXXX')) {
  log.err('MIDTRANS_SERVER_KEY belum diisi di .env');
  process.exit(1);
}

const K = require('./lib/konteks');
const { isProduction } = K;

const app = express();

// Di belakang tunnel Cloudflare, alamat asli ada di X-Forwarded-For.
app.set('trust proxy', true);

app.use(cors());
app.use(express.json({ limit: '100kb' }));
app.use(headerKeamanan);
app.use(log.requestLogger());
app.use('/midtrans-webhook', batasiLaju({ maks: 120, nama: 'webhook' }));

app.use(require('./routes/publik'));
app.use(require('./routes/transaksi'));
app.use(require('./routes/pembayaran'));
app.use(require('./routes/webhook'));
app.use(require('./routes/pesanan'));
app.use(require('./routes/tiket'));
app.use(require('./routes/akun'));
app.use(require('./routes/promo'));
app.use(require('./routes/refund'));
app.use(require('./routes/invoice'));
app.use(require('./routes/penyapu'));

// Penyapu berjalan tiap 30 detik. Aplikasi tidak menentukan waktu.
const sapuTimer = setInterval(() => {
  const { sapuReservasiKedaluwarsa } = require('./routes/penyapu');
  sapuReservasiKedaluwarsa().catch((e) => log.warn(`[sweep] ${e.message}`));
}, 30000);
if (sapuTimer.unref) sapuTimer.unref();

const PORT = process.env.PORT || 3000;

const ROUTES = [
  { method: 'POST',   path: '/create-transaction' },
  { method: 'POST',   path: '/checkout-atomic' },
  { method: 'POST',   path: '/create-va' },
  { method: 'POST',   path: '/create-gopay' },
  { method: 'POST',   path: '/create-qris' },
  { method: 'POST',   path: '/poll-payment' },
  { method: 'POST',   path: '/midtrans-webhook' },
  { method: 'GET',    path: '/check-status/:orderId' },
  { method: 'POST',   path: '/settle-dev' },
  { method: 'POST',   path: '/sweep-expired' },
  { method: 'POST',   path: '/notify-event' },
  { method: 'POST',   path: '/validate-promo' },
  { method: 'POST',   path: '/request-refund' },
  { method: 'POST',   path: '/admin/refund/approve' },
  { method: 'POST',   path: '/admin/refund/reject' },
  { method: 'GET',    path: '/admin/refunds' },
  { method: 'POST',   path: '/admin/promo' },
  { method: 'GET',    path: '/admin/promos' },
  { method: 'DELETE', path: '/admin/promo/:id' },
  { method: 'GET',    path: '/invoice/:orderId' },
  { method: 'POST',   path: '/sync-offline-scans' },
];

function formatStartTime(d) {
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const p2 = (x) => String(x).padStart(2, '0');
  return `${p2(d.getDate())} ${BULAN[d.getMonth()]} ${d.getFullYear()}, ` +
         `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} WIB`;
}

const bootStart = Date.now();
app.listen(PORT, '0.0.0.0', () => {
  log.banner({
    port: PORT,
    midtrans: isProduction ? 'PRODUCTION' : 'SANDBOX',
    firebaseProject: firebaseProjectId,
    nodeVersion: process.version.replace(/^v/, ''),
    pid: process.pid,
    startedAt: formatStartTime(new Date()),
    routes: ROUTES,
  });
  log.ready(Date.now() - bootStart);
  log.startHeartbeat(60000);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { log.shutdown(sig); process.exit(0); });
}

// Satu galat async tidak boleh mematikan seluruh API.
process.on('unhandledRejection', (e) => {
  log.warn('[proses] promise ditolak tanpa penangkap: ' + ((e && e.message) || e));
});
process.on('uncaughtException', (e) => {
  log.warn('[proses] galat tak tertangkap: ' + ((e && e.stack) || e));
});
