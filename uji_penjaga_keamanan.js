'use strict';
// Penjaga regresi perbaikan keamanan.
const fs = require('fs');
const path = require('path');

// Sumber dipecah jadi beberapa berkas; penjaga membaca semuanya berurutan.
const URUTAN = [
  'server.js',
  'lib/konteks.js',
  'routes/publik.js',
  'routes/transaksi.js',
  'routes/pembayaran.js',
  'routes/webhook.js',
  'routes/pesanan.js',
  'routes/tiket.js',
  'routes/akun.js',
  'routes/promo.js',
  'routes/refund.js',
  'routes/invoice.js',
  'routes/penyapu.js',
];
const SRC = URUTAN
  .map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'))
  .join('\n')
  // Rute kini memakai express.Router(); samakan bentuknya dengan app.*
  .replace(/router\.(get|post|put|delete)\(/g, 'app.$1(');
const HTTP = fs.readFileSync(path.join(__dirname, 'keamanan_http.js'), 'utf8');

let lulus = 0, gagal = 0;
function cek(nama, kondisi, alasan) {
  if (kondisi) { lulus++; console.log(`  ok   ${nama}`); }
  else { gagal++; console.log(`  GAGAL ${nama}  ${alasan || ''}`); }
}

function blok(awal, akhir) {
  const a = SRC.indexOf(awal);
  if (a < 0) return '';
  const b = SRC.indexOf(akhir, a);
  return SRC.slice(a, b < 0 ? undefined : b);
}

console.log('\n== 1. /sync-offline-scans hanya admin ==');
cek('pakai wajibAdmin', SRC.includes("app.post('/sync-offline-scans', wajibAdmin"));
cek('tidak lagi wajibPengguna',
    !SRC.includes("app.post('/sync-offline-scans', wajibPengguna"));
const syncBlok = blok("app.post('/sync-offline-scans'", "app.post('/validate-promo'");
cek('memakai runTransaction', syncBlok.includes('db.runTransaction'));
cek('idempoten per scanId', syncBlok.includes("OFFLINE_GATE_SCAN_SYNCED' && a.scanId === scanId"));

console.log('\n== 2. Approve refund atomik ==');
const refundBlok = blok('async function handleRefundApprove', 'app.post(\'/admin/refund/approve\'');
cek('memakai runTransaction', refundBlok.includes('db.runTransaction'));
cek('menolak refund yang sudah diputuskan',
    refundBlok.includes("r.status === 'APPROVED' || r.status === 'REJECTED'"));
cek('tidak ada update stok di luar transaksi',
    !/await ticketRef\.update/.test(refundBlok));

console.log('\n== 3. Harga dihitung ulang di semua rute tagihan ==');
cek('loadOrderForCharge memanggil hitungUlangHarga',
    blok('async function loadOrderForCharge', 'function uniqueMidtransOrderId')
      .includes('hitungUlangHarga'));
const atomicBlok = blok("app.post('/checkout-atomic'", "app.post('/create-va'");
cek('/checkout-atomic pakai harga.total', atomicBlok.includes('const grossAmount = harga.total'));
cek('/checkout-atomic tidak pakai totalHarga klien',
    !atomicBlok.includes('const grossAmount = Math.round(Number(orderData.totalHarga))'));
cek('/create-transaction masih menghitung ulang',
    SRC.includes('const authoritativeTotal = rincian.total'));

console.log('\n== 4. Kepemilikan pesanan diperiksa ==');
cek('loadOrderForCharge cek uid', blok('async function loadOrderForCharge', 'function uniqueMidtransOrderId')
    .includes('orderData.userId !== uid'));
cek('/checkout-atomic cek uid', atomicBlok.includes('praOrder.data().userId !== req.pengguna.uid'));
const pollBlok = blok("app.post('/poll-payment'", "app.post('/midtrans-webhook'");
cek('/poll-payment cek uid', pollBlok.includes('orderData.userId !== req.pengguna.uid'));
cek('VA/GoPay/QRIS memakai loadOrderForCharge dengan uid',
    (SRC.match(/loadOrderForCharge\(orderId, req\.pengguna\.uid\)/g) || []).length === 3);

console.log('\n== 5. Jumlah tiket dibatasi server ==');
cek('/checkout-atomic memakai periksaJumlahTiket',
    atomicBlok.includes('periksaJumlahTiket(req.body.jumlahTiket)'));
cek('validasi_pesanan.js ada', fs.existsSync(path.join(__dirname, 'validasi_pesanan.js')));
cek('MAKS_PER_ORDER = 5',
    fs.readFileSync(path.join(__dirname, 'validasi_pesanan.js'), 'utf8')
      .includes('const MAKS_PER_ORDER = 5'));

console.log('\n== 6. Nominal webhook dicocokkan ==');
const hookBlok = blok("app.post('/midtrans-webhook'", "app.get('/check-status");
cek('cek gross_amount vs totalHarga', hookBlok.includes('Gross amount mismatch'));
cek('masih ada SHA-512', hookBlok.includes("createHash('sha512')"));
cek('masih ada timingSafeEqual', hookBlok.includes('timingSafeEqual'));

console.log('\n== 7. Rute simulasi digerbang env ==');
cek('settle-dev butuh ALLOW_DEV_SETTLE',
    blok("app.post('/settle-dev'", "app.post('/sync-offline-scans'")
      .includes("process.env.ALLOW_DEV_SETTLE === 'true'"));

console.log('\n== 8. sweep-expired: tetap untuk user, tapi dibatasi laju ==');
cek('pakai wajibPengguna', SRC.includes("app.post('/sweep-expired', wajibPengguna"));
cek('punya pembatas laju sendiri', SRC.includes("batasSapu = batasiLaju({ maks: 10"));
cek('batasSapu dipakai di rute', SRC.includes("app.post('/sweep-expired', wajibPengguna, batasSapu"));

console.log('\n== 9. Pembatas laju per UID ==');
cek('keamanan_http memakai uid', HTTP.includes('req.pengguna?.uid'));
cek('kunci uid: atau ip:', HTTP.includes("kunci = uid ? `uid:${uid}` : `ip:${ip}`"));
cek('tidak ada app.use global untuk /admin',
    !SRC.includes("app.use('/admin', batasiLaju"));
cek('batasAdmin dipakai di rute admin',
    (SRC.match(/wajibAdmin, batasAdmin/g) || []).length >= 8);
cek('batasTransaksi dipakai di rute transaksi',
    (SRC.match(/wajibPengguna, batasTransaksi/g) || []).length === 5);

console.log('\n== 10. Endpoint kunci publik ==');
cek('/public-keys ada', SRC.includes("app.get('/public-keys'"));
cek('menurunkan kunci publik dari privat', SRC.includes('createPublicKey(priv)'));

console.log('\n== 11. Notifikasi peristiwa akun ==');
cek('/notify-event ada', SRC.includes("app.post('/notify-event', wajibPengguna"));
cek('teks notif ditulis server, bukan klien',
    SRC.includes('const NOTIF_AKUN = {'));
cek('hanya menerima event yang dikenal',
    SRC.includes('const templat = NOTIF_AKUN[event]'));
cek('menolak event tak dikenal', SRC.includes("message: 'Peristiwa tidak dikenali'"));

console.log('\n== 12. Setiap modul rute mengimpor yang dipakainya ==');
const RUTE_DIR = path.join(__dirname, 'routes');
const konteks = fs.readFileSync(path.join(__dirname, 'lib', 'konteks.js'), 'utf8');
const ekspor = (konteks.match(/module\.exports = \{([\s\S]+?)\};/) || ['', ''])[1];
const namaKonteks = ekspor.split(',').map((n) => n.trim().split(':')[0].trim()).filter(Boolean);
for (const f of fs.readdirSync(RUTE_DIR).filter((x) => x.endsWith('.js'))) {
  const isi = fs.readFileSync(path.join(RUTE_DIR, f), 'utf8');
  const m = isi.match(/const \{([^}]+)\} = K;/);
  const ada = m ? m[1].split(',').map((n) => n.trim()) : [];
  // Buang string & komentar; regex kutip tunggal dibuat non-greedy per baris
  // supaya apostrof di dalam string tidak menelan kode berikutnya.
  let bersih = isi.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  bersih = bersih.replace(/`(?:[^`\\]|\\.)*`/g, '``');
  bersih = bersih.replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  bersih = bersih.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  bersih = bersih.replace(/\.\s*[A-Za-z_$][\w$]*/g, '');
  // Deklarasi lokal bukan milik konteks.
  // Buang destructure dari K dulu supaya tidak dianggap deklarasi lokal.
  const tanpaK = bersih.replace(/const \{[^}]+\} = K;/, '');
  const lokal = new Set();
  for (const r of [/const\s+([A-Za-z_$][\w$]*)/g, /let\s+([A-Za-z_$][\w$]*)/g, /function\s+([A-Za-z_$][\w$]*)/g]) {
    for (const mm of tanpaK.matchAll(r)) lokal.add(mm[1]);
  }
  for (const mm of tanpaK.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const n of mm[1].split(',')) {
      const v = n.trim().split(':').pop().trim();
      if (v) lokal.add(v);
    }
  }
  for (const mm of bersih.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const n of mm[1].split(',')) {
      const v = n.trim().split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(v)) lokal.add(v);
    }
  }
  for (const mm of bersih.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)/g)) lokal.add(mm[1]);
  for (const mm of bersih.matchAll(/for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) lokal.add(mm[1]);

  const dipakai = new Set(bersih.match(/[A-Za-z_$][\w$]*/g) || []);
  const hilang = namaKonteks.filter((n) => dipakai.has(n) && !ada.includes(n) && !lokal.has(n));
  cek(`${f} mengimpor semua yang dipakai`, hilang.length === 0,
      hilang.length ? 'tidak di-import: ' + hilang.join(', ') : '');
}

// Identifier yang dideklarasikan di dalam blok, dipakai di luar blok (catch).
// Bug ini lolos dari `node --check` karena baru meledak saat dijalankan.
function cariBlok(baris, mulai) {
  if (!baris[mulai].includes('{')) return mulai;
  const sisa = baris[mulai].split('{').slice(1).join('{');
  let dalam = 1 + (sisa.match(/\{/g) || []).length - (sisa.match(/\}/g) || []).length;
  let i = mulai + 1;
  while (i < baris.length && dalam > 0) {
    dalam += (baris[i].match(/\{/g) || []).length - (baris[i].match(/\}/g) || []).length;
    if (dalam <= 0) return i;
    i++;
  }
  return baris.length - 1;
}

for (const f of URUTAN) {
  const baris = fs.readFileSync(path.join(__dirname, f), 'utf8').split('\n');
  const deklarasi = [];
  baris.forEach((b, i) => {
    const m = b.match(/^(\s*)(?:const|let|var)\s+(?:\{([^}]*)\}|([\w$]+))/);
    if (!m) return;
    const indent = m[1].length;
    if (m[2] !== undefined) {
      for (const bagian of m[2].split(',')) {
        const nama = bagian.split(':')[0].split('=')[0].trim();
        if (nama) deklarasi.push({ nama, indent, baris: i + 1 });
      }
    } else {
      deklarasi.push({ nama: m[3], indent, baris: i + 1 });
    }
  });

  const bocor = [];
  baris.forEach((b, i) => {
    const m = b.match(/^\s*\}?\s*catch\s*\(\s*([\w$]+)\s*\)\s*\{/) || b.match(/^\s*catch\s*\{/);
    if (!m) return;
    const indentCatch = b.search(/\S/);
    const akhir = cariBlok(baris, i);
    const isi = baris.slice(i, akhir + 1).join('\n')
      .replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""').replace(/`[^`]*`/g, '``')
      .replace(/\.[A-Za-z_$][\w$]*/g, '');
    const lokal = new Set();
    if (m[1]) lokal.add(m[1]);
    for (const mm of isi.matchAll(/(?:const|let|var)\s+(?:\{([^}]*)\}|([\w$]+))/g)) {
      if (mm[2]) lokal.add(mm[2]);
      if (mm[1]) for (const n of mm[1].split(',')) {
        const v = n.split(':')[0].split('=')[0].trim();
        if (v) lokal.add(v);
      }
    }
    for (const nama of new Set(isi.match(/[A-Za-z_$][\w$]*/g) || [])) {
      if (lokal.has(nama)) continue;
      const cocok = deklarasi.filter((d) => d.nama === nama);
      if (cocok.length && cocok.every((d) => d.indent > indentCatch)) bocor.push(`${nama}@${i + 1}`);
    }
  });

  cek(`${f} tidak memakai identifier blok-dalam di catch`, bocor.length === 0,
      bocor.length ? 'bocor: ' + bocor.join(', ') : '');
}

console.log(`\n${lulus} lulus, ${gagal} gagal`);
process.exit(gagal > 0 ? 1 : 0);
