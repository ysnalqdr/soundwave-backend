'use strict';
/**
 * Uji beban tanpa dependensi.
 *
 *   node uji_beban.js
 *   node uji_beban.js --total 5000 --konkuren 200 --url http://localhost:3000
 *
 * Mengukur throughput, latency persentil, dan tingkat galat pada rute publik.
 * Rute ber-auth hanya diuji sampai penolakan 401 — menguji jalur database
 * butuh Firebase ID token asli.
 */

const args = process.argv.slice(2);
function arg(nama, bawaan) {
  const i = args.indexOf('--' + nama);
  return i >= 0 && args[i + 1] ? args[i + 1] : bawaan;
}

const BASE = arg('url', 'http://localhost:3000');
const TOTAL = Number(arg('total', 5000));
const KONKUREN = Number(arg('konkuren', 200));

const SKENARIO = [
  { nama: 'GET /', metode: 'GET', jalur: '/', harap: [200] },
  { nama: 'GET /public-keys', metode: 'GET', jalur: '/public-keys', harap: [200] },
  { nama: 'POST /checkout-atomic (tanpa token)', metode: 'POST', jalur: '/checkout-atomic', harap: [401], body: {} },
];

function persentil(daftar, p) {
  if (!daftar.length) return 0;
  const urut = [...daftar].sort((a, b) => a - b);
  const i = Math.min(urut.length - 1, Math.floor((p / 100) * urut.length));
  return urut[i];
}

async function satuPermintaan(s) {
  const mulai = process.hrtime.bigint();
  try {
    const res = await fetch(BASE + s.jalur, {
      method: s.metode,
      headers: s.body ? { 'Content-Type': 'application/json' } : undefined,
      body: s.body ? JSON.stringify(s.body) : undefined,
    });
    await res.text();
    const ms = Number(process.hrtime.bigint() - mulai) / 1e6;
    return { ms, status: res.status, ok: s.harap.includes(res.status) };
  } catch (e) {
    const ms = Number(process.hrtime.bigint() - mulai) / 1e6;
    return { ms, status: 0, ok: false, galat: e.message };
  }
}

async function jalankanSkenario(s) {
  const hasil = [];
  let selesai = 0;
  const mulai = Date.now();

  async function pekerja() {
    while (selesai < TOTAL) {
      selesai += 1;
      hasil.push(await satuPermintaan(s));
    }
  }

  await Promise.all(Array.from({ length: Math.min(KONKUREN, TOTAL) }, pekerja));
  const detik = (Date.now() - mulai) / 1000;

  const lat = hasil.map((h) => h.ms);
  const gagal5xx = hasil.filter((h) => h.status >= 500).length;
  const ditolak = hasil.filter((h) => h.status === 429).length;
  const takTerduga = hasil.filter((h) => !h.ok && h.status !== 429).length;

  return {
    nama: s.nama,
    total: hasil.length,
    detik,
    rps: hasil.length / detik,
    p50: persentil(lat, 50),
    p95: persentil(lat, 95),
    p99: persentil(lat, 99),
    maks: Math.max(...lat),
    gagal5xx,
    ditolak,
    takTerduga,
  };
}

(async () => {
  console.log(`\nUJI BEBAN  ·  ${TOTAL} permintaan  ·  ${KONKUREN} bersamaan`);
  console.log(`Target: ${BASE}\n`);

  const semua = [];
  for (const s of SKENARIO) {
    const r = await jalankanSkenario(s);
    semua.push(r);
    console.log(`${r.nama}`);
    console.log(`  throughput : ${r.rps.toFixed(0)} req/s  (${r.total} dalam ${r.detik.toFixed(2)} s)`);
    console.log(`  latency    : p50 ${r.p50.toFixed(1)} ms  p95 ${r.p95.toFixed(1)} ms  p99 ${r.p99.toFixed(1)} ms  maks ${r.maks.toFixed(1)} ms`);
    console.log(`  429        : ${r.ditolak}   (pembatas laju bekerja)`);
    console.log(`  5xx        : ${r.gagal5xx}`);
    console.log(`  tak terduga: ${r.takTerduga}\n`);
  }

  const total5xx = semua.reduce((a, r) => a + r.gagal5xx, 0);
  const totalTak = semua.reduce((a, r) => a + r.takTerduga, 0);
  console.log('KESIMPULAN');
  if (total5xx === 0 && totalTak === 0) {
    console.log('  Server tetap merespons. Tidak ada 5xx, tidak ada galat jaringan.');
  } else {
    console.log(`  ${total5xx} respons 5xx dan ${totalTak} galat tak terduga — periksa log server.`);
  }
  process.exit(total5xx === 0 ? 0 : 1);
})();
