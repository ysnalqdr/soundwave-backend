'use strict';
// Uji perbaikan keamanan lewat HTTP.
const http = require('http');

const BASE = process.env.UJI_BASE || 'http://127.0.0.1:3000';

function minta(metode, jalur, token, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + jalur);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: metode,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => buf += c);
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  let lulus = 0, gagal = 0;
  const cek = (nama, kondisi, detail) => {
    if (kondisi) { lulus++; console.log(`  ok   ${nama}`); }
    else { gagal++; console.log(`  GAGAL ${nama}  ${detail || ''}`); }
  };

  console.log('\n== Tanpa token: rute admin harus 401 ==');
  for (const [m, j] of [['POST', '/sync-offline-scans']]) {
    const r = await minta(m, j, null, {});
    cek(`${m} ${j} tanpa token = 401`, r.status === 401, `dapat ${r.status}`);
  }
  // sweep-expired tetap untuk user login (bukan admin), tapi tetap butuh token.
  const sapu = await minta('POST', '/sweep-expired', null, {});
  cek('POST /sweep-expired tanpa token = 401', sapu.status === 401, `dapat ${sapu.status}`);

  console.log('\n== Rute publik tetap terbuka ==');
  const root = await minta('GET', '/', null);
  cek('GET / = 200', root.status === 200, `dapat ${root.status}`);
  const keys = await minta('GET', '/public-keys', null);
  cek('GET /public-keys = 200', keys.status === 200, `dapat ${keys.status}`);
  if (keys.status === 200) {
    try {
      const j = JSON.parse(keys.body);
      cek('/public-keys berisi kunci', !!j.kunci && Object.keys(j.kunci).length > 0,
          JSON.stringify(j).slice(0, 120));
      cek('/public-keys punya daftar dicabut', Array.isArray(j.dicabut));
    } catch (e) {
      cek('/public-keys JSON valid', false, e.message);
    }
  }

  console.log('\n== Rute bertoken tapi kosong: harus 401 ==');
  for (const j of ['/checkout-atomic', '/create-va', '/poll-payment']) {
    const r = await minta('POST', j, null, {});
    cek(`POST ${j} tanpa token = 401`, r.status === 401, `dapat ${r.status}`);
  }

  console.log(`\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal > 0 ? 1 : 0);
}

main().catch((e) => { console.error('uji gagal:', e.message); process.exit(1); });
