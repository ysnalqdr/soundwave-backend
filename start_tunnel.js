const { spawn } = require('child_process');
const path = require('path');
const admin = require('firebase-admin');
const fs = require('fs');
const log = require('./logger');

// Baca .env jika ada
const envPath = path.resolve(__dirname, '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match && !line.startsWith('#')) {
      process.env[match[1]] = (match[2] || '').replace(/^["']|["']$/g, '');
    }
  });
}

// 1. Init Firebase Admin
try {
  let credential;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    credential = admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON));
  } else {
    credential = admin.credential.cert(require('./serviceAccountKey.json'));
  }
  admin.initializeApp({ credential });
} catch (e) {
  log.err('Firebase gagal init: ' + e.message);
}

const db = admin.firestore();

log.judul('SOUNDWAVE · server + tunnel');
log.info('memeriksa server di port 3000…');

// 2. Jalankan Node Server jika belum aktif
const http = require('http');

function checkServerRunning() {
  return new Promise((resolve) => {
    const req = http.get('http://localhost:3000', (res) => {
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// Simpan URL ke Firestore + url.txt (dipakai jalur baru maupun pakai-ulang).
async function simpanUrl(url) {
  const data = { url, updatedAt: new Date().toISOString() };
  await db.collection('app_config').doc('backend').set(data, { merge: true });
  await db.collection('events').doc('_backend_config').set(data, { merge: true });
  try { fs.writeFileSync(path.join(__dirname, 'url.txt'), url + '\n', 'utf8'); } catch (_) {}
}

// Tunnel yang sudah hidup dan URL-nya masih menjawab: pakai ulang, jangan bikin nama baru.
function pakaiUlang() {
  return new Promise((resolve) => {
    let isi = '';
    try { isi = fs.readFileSync(path.join(__dirname, 'url.txt'), 'utf8'); } catch (_) { isi = ''; }
    const url = (isi.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i) || [])[0];
    if (!url) return resolve(null);
    const host = url.replace('https://', '');

    // 1. cloudflared masih hidup dengan koneksi aktif?
    const { exec } = require('child_process');
    exec(
      'powershell -NoProfile -Command "$p=(Get-NetTCPConnection -OwningProcess ' +
      '(Get-Process cloudflared -ErrorAction SilentlyContinue).Id -State Listen ' +
      '-ErrorAction SilentlyContinue | Select-Object -First 1).LocalPort; if ($p) { ' +
      '(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 ' +
      '"http://127.0.0.1:$p/metrics").Content -match \'cloudflared_tunnel_ha_connections 1\' }"',
      (err, out) => {
        if (err || !/True/i.test(String(out || ''))) return resolve(null);
        // 2. hostname masih terdaftar di DNS publik?
        tanyaDns(host).then((ok) => resolve(ok ? url : null));
      },
    );
  });
}

(async () => {
  let server = null;

  // ---------------------------------------------------------------
  // Bersihkan server lama sebelum memulai.
  //
  // Tanpa ini, menjalankan START_SOUNDWAVE.bat dua kali menghasilkan
  // jendela yang terlihat "mati": skrip mendeteksi port 3000 sudah
  // terpakai, melewati spawn, sehingga TIDAK ada banner dan TIDAK ada log
  // request — padahal servernya hidup di jendela/jendela lama. Semua
  // aktivitas login dan pembayaran muncul di sana, bukan di sini.
  //
  // Yang dimatikan hanya proses `node server.js` milik proyek ini. Proses
  // lain yang kebetulan memakai port 3000 tidak disentuh.
  async function bebaskanPort() {
    const pid = await new Promise((resolve) => {
      const { exec } = require('child_process');
      exec('netstat -ano -p tcp', (err, out) => {
        if (err || !out) return resolve(null);
        const semua = out.split(String.fromCharCode(10));
        const baris = semua.find(
          (b) => b.includes(':3000') && b.includes('LISTENING'),
        );
        if (!baris) return resolve(null);
        const bagian = baris.trim().split(/\s+/);
        resolve(bagian[bagian.length - 1] || null);
      });
    });
    if (!pid) return;

    const cmd = await new Promise((resolve) => {
      const { exec } = require('child_process');
      exec(
        'powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter ' +
          '\\"ProcessId=' + pid + '\\").CommandLine"',
        (err, out) => resolve(err ? '' : String(out || '')),
      );
    });

    if (!cmd.includes('server.js')) {
      log.warn(`port 3000 dipakai proses lain (PID ${pid}) — tidak disentuh`);
      return;
    }

    log.warn(`server lama masih jalan (PID ${pid}) — dimatikan dulu`);
    await new Promise((resolve) => {
      const { exec } = require('child_process');
      exec(`taskkill /PID ${pid} /F`, () => resolve());
    });
    // Beri waktu OS melepas port.
    await new Promise((r) => setTimeout(r, 1200));
  }

  await bebaskanPort();

  const isRunning = await checkServerRunning();
  if (!isRunning) {
    server = spawn('node', ['server.js'], {
      cwd: __dirname,
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: true
    });
    server.on('error', (err) => log.err('gagal menjalankan server: ' + err.message));
    log.ok('server dijalankan (port 3000)');
  } else {
    log.warn('port 3000 masih dipakai proses lain');
    log.warn('log request TIDAK akan muncul di jendela ini.');
    log.info('tutup proses itu dulu:  taskkill /PID <pid> /F');
  }

  // 3. Jalankan Cloudflare Tunnel
  log.info('menghubungkan tunnel Cloudflare…');
  log.warn('setel daya laptop: JANGAN tidur selama tunnel dipakai');

  // Pakai ulang tunnel yang masih hidup supaya tidak antre nama baru.
  const urlLama = await pakaiUlang();
  if (urlLama) {
    log.ok('tunnel lama masih hidup — dipakai ulang, tidak membuat nama baru');
    try { await simpanUrl(urlLama); } catch (_) {}
    log.ok('SIAP DIPAKAI  ' + urlLama);
    log.warn('jangan tutup jendela ini dan jangan restart saat dipakai');
    log.warn('jendela LAMA yang memegang tunnel juga harus tetap terbuka');
    process.on('SIGINT', () => { if (server) server.kill(); process.exit(); });
    setInterval(async () => {
      const m = await bacaMetrik();
      if (m.ha < 1) {
        log.err('TUNNEL PUTUS, ha ' + m.ha);
        log.err('jalankan START_SOUNDWAVE.bat lagi');
      } else {
        log.info('pantau: tunnel sehat, ha ' + m.ha + ', request lewat tunnel ' + m.request);
      }
    }, 60000);
    return;
  }
  log.info('tidak ada tunnel hidup — membuat tunnel baru (nama baru perlu 1–12 menit)');

  const cfPath = path.resolve(__dirname, 'cloudflared.exe');
  const cf = spawn(cfPath, ['tunnel', '--url', 'http://localhost:3000'], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe']
  });

let foundUrl = false;
let siapPakai = false;
let urlPublik = null;
let waktuTunnel = 0;
let selesaiTunggu = false;

// Ambil angka dari metrics cloudflared: koneksi aktif & jumlah request.
function bacaMetrik() {
  return new Promise((resolve) => {
    const { exec } = require('child_process');
    exec(
      'powershell -NoProfile -Command "$p=(Get-NetTCPConnection -OwningProcess ' +
      '(Get-Process cloudflared).Id -State Listen -ErrorAction SilentlyContinue | ' +
      'Select-Object -First 1).LocalPort; if ($p) { ' +
      '(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 ' +
      '"http://127.0.0.1:$p/metrics").Content }"',
      (err, out) => {
        const t = String(out || '');
        const ha = t.match(/cloudflared_tunnel_ha_connections\s+(\d+)/);
        const rq = t.match(/cloudflared_tunnel_total_requests\s+(\d+)/);
        resolve({ ha: ha ? Number(ha[1]) : 0, request: rq ? Number(rq[1]) : 0 });
      },
    );
  });
}

function lama(ms) {
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
}

// Panel status berkala selama menunggu DNS.
const panel = setInterval(async () => {
  if (!urlPublik || selesaiTunggu) return;
  const m = await bacaMetrik();
  const tunggu = lama(Date.now() - waktuTunnel);
  const jam = new Date().toLocaleTimeString('id-ID', { hour12: false });
  log.info(jam + '  status: server hidup, cloudflared ' +
    (m.ha > 0 ? 'tersambung' : 'TIDAK tersambung') + ' (ha ' + m.ha + '), ' +
    'DNS belum menyebar, menunggu ' + tunggu + ' dari batas 12m');
}, 20000);

// Tanya DNS publik apakah hostname sudah terdaftar.
function tanyaDns(host) {
  return new Promise((resolve) => {
    const alamat = 'https://dns.google/resolve?name=' + encodeURIComponent(host) + '&type=A';
    const req = require('https').get(alamat, { timeout: 8000 }, (res) => {
      let isi = '';
      res.on('data', (d) => { isi += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(isi).Status === 0); } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// Tunnel hidup = cloudflared melaporkan koneksi aktif ke edge Cloudflare.
function tunnelTersambung() {
  return new Promise((resolve) => {
    const { exec } = require('child_process');
    exec(
      'powershell -NoProfile -Command "$p=(Get-NetTCPConnection -OwningProcess ' +
      '(Get-Process cloudflared).Id -State Listen -ErrorAction SilentlyContinue | ' +
      'Select-Object -First 1).LocalPort; if ($p) { ' +
      '(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 ' +
      '"http://127.0.0.1:$p/metrics").Content -match \'cloudflared_tunnel_ha_connections 1\' }"',
      (err, out) => resolve(!err && /True/i.test(String(out || ''))),
    );
  });
}

async function onTunnelOutput(chunk) {
  const text = chunk.toString();
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !foundUrl) {
    foundUrl = true;
    const tunnelUrl = match[0];
    const host = tunnelUrl.replace('https://', '');
    urlPublik = tunnelUrl;
    waktuTunnel = Date.now();
    log.ok('tunnel dibuat  ·  ' + tunnelUrl);

    // Simpan URL segera: DNS trycloudflare bisa lambat, itu rambat bukan kegagalan.
    // Cukup pastikan tunnel sendiri sudah tersambung ke edge Cloudflare.
    let siap = false;
    for (let coba = 1; coba <= 6 && !siap; coba++) {
      siap = await tunnelTersambung();
      if (!siap) await new Promise((r) => setTimeout(r, 5000));
    }

    if (!siap) {
      log.err('tunnel tidak tersambung ke Cloudflare — URL TIDAK disimpan');
      log.warn('tutup jendela ini lalu jalankan START_SOUNDWAVE.bat lagi');
      return;
    }

    log.ok('tunnel tersambung ke Cloudflare  ·  ' + tunnelUrl);

    try {
      const data = {
        url: tunnelUrl,
        updatedAt: new Date().toISOString()
      };
      await db.collection('app_config').doc('backend').set(data, { merge: true });
      await db.collection('events').doc('_backend_config').set(data, { merge: true });
      log.info('URL disimpan ke Firebase (app_config/backend + events/_backend_config)');
      log.info('HP dengan kuota data apa pun sudah bisa order tiket');
      try {
        fs.writeFileSync(path.join(__dirname, 'url.txt'), tunnelUrl + '\n', 'utf8');
        log.info('URL juga ditulis ke url.txt (gampang disalin)');
      } catch (_) { /* gagal tulis berkas tidak fatal */ }
    } catch (e) {
      log.err('gagal simpan URL ke Firebase: ' + e.message);
    }

    // DNS hanya rambat; aplikasi sudah memegang URL, jadi tidak perlu ditunggu.
    const batasDns = Date.now() + 12 * 60 * 1000;
    let dnsOk = false;
    let tahap = '';
    while (Date.now() < batasDns && !dnsOk) {
      dnsOk = await tanyaDns(host);
      if (!dnsOk) {
        if (tahap !== 'dns') log.warn('menunggu DNS Cloudflare menyebar (bisa 1–6 menit)…');
        tahap = 'dns';
        await new Promise((r) => setTimeout(r, 5000));
      }
    }

    selesaiTunggu = true;
    if (dnsOk) {
      // Uji mandiri lewat URL publik: bukti nyata bisa diakses dari internet.
      let kode = 0;
      try {
        kode = await new Promise((resolve) => {
          const req = require('https').get(tunnelUrl + '/public-keys', { timeout: 10000 }, (res) => {
            res.resume();
            resolve(res.statusCode);
          });
          req.on('error', () => resolve(0));
          req.on('timeout', () => { req.destroy(); resolve(0); });
        });
      } catch (_) { kode = 0; }

      siapPakai = true;
      const cocok = kode >= 200 && kode < 400;
      log.ok('SIAP DIPAKAI  ' + tunnelUrl);
      log.info('semua user bisa akses sekarang, jaringan apa pun');
      log.info('uji mandiri GET /public-keys: HTTP ' + kode + (cocok ? ' (terverifikasi)' : ' (periksa lagi)'));
      log.warn('jangan tutup jendela ini dan jangan restart saat dipakai');
      log.info('ringkasan: tunnel dibuat ' +
        new Date(waktuTunnel).toLocaleTimeString('id-ID', { hour12: false }) +
        ' · siap ' + new Date().toLocaleTimeString('id-ID', { hour12: false }) +
        ' · lama tunggu ' + lama(Date.now() - waktuTunnel));
    } else {
      log.warn('DNS belum menyebar, tapi URL sudah tersimpan — tunnel tetap hidup');
      log.warn('coba buka aplikasi lagi 1–2 menit lagi kalau belum tersambung');
    }
    log.warn('jangan tutup jendela ini selama backend dipakai');
  }
}

cf.stderr.on('data', onTunnelOutput);
cf.stdout.on('data', onTunnelOutput);

cf.on('close', (code) => {
  clearInterval(panel);
  log.err('TUNNEL PUTUS (kode keluar ' + code + ')');
  log.err('user akan gagal terhubung mulai sekarang');
  log.err('jalankan START_SOUNDWAVE.bat lagi, nama baru perlu 1-12 menit');
});

// Pemantau berkala setelah siap: deteksi koneksi putus lebih awal.
setInterval(async () => {
  if (!siapPakai) return;
  const m = await bacaMetrik();
  if (m.ha < 1) {
    log.err('TUNNEL PUTUS, ha ' + m.ha);
    log.err('jalankan START_SOUNDWAVE.bat lagi');
  } else {
    log.info('pantau: tunnel sehat, ha ' + m.ha + ', request lewat tunnel ' + m.request);
  }
}, 60000);

process.on('SIGINT', () => {
  if (server) server.kill();
  cf.kill();
  process.exit();
});
})();
