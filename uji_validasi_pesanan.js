'use strict';
// Uji validasi pesanan (mock Firestore).
const {
  periksaJumlahTiket,
  hitungUlangHarga,
  MAKS_PER_ORDER,
} = require('./validasi_pesanan');
const { hitungRincianHarga, hitungDiskonVoucher } = require('./perhitungan_harga');

const RUMUS = { hitungRincianHarga, hitungDiskonVoucher };

// Firestore tiruan.
function dbTiruan({ harga = 150000, stok = 10, promo = null } = {}) {
  const tickets = { t1: { harga, stok, terjual: 0 } };
  const promos = promo ? [promo] : [];
  return {
    collection(nama) {
      if (nama === 'tickets') {
        return {
          doc: (id) => ({
            get: async () => ({
              exists: !!tickets[id],
              data: () => tickets[id],
            }),
          }),
        };
      }
      if (nama === 'promo_codes') {
        return {
          where: () => ({
            limit: () => ({
              get: async () => ({
                empty: promos.length === 0,
                docs: promos.map((p) => ({ data: () => p })),
              }),
            }),
          }),
        };
      }
      throw new Error('koleksi tak terduga: ' + nama);
    },
  };
}

let lulus = 0, gagal = 0;
function cek(nama, kondisi, detail) {
  if (kondisi) { lulus++; console.log(`  ok   ${nama}`); }
  else { gagal++; console.log(`  GAGAL ${nama}  ${detail || ''}`); }
}

(async () => {
  console.log('\n== Batas jumlah tiket ==');
  cek('1 sah', periksaJumlahTiket(1) === 1);
  cek('5 sah', periksaJumlahTiket(5) === 5);
  for (const salah of [0, 6, 100, -1, 2.5, 'abc', null]) {
    let ditolak = false;
    try { periksaJumlahTiket(salah); } catch (e) { ditolak = e.code === 400; }
    cek(`${JSON.stringify(salah)} ditolak`, ditolak);
  }

  console.log('\n== Harga dihitung ulang (tanpa voucher) ==');
  const db1 = dbTiruan({ harga: 150000 });
  const h1 = await hitungUlangHarga(db1, { idTiket: 't1', jumlahTiket: 2 }, RUMUS);
  const harap1 = hitungRincianHarga(150000, 2, 0).total;
  cek(`total = ${harap1}`, h1.total === harap1, `dapat ${h1.total}`);
  cek('hargaSatuan dari database', h1.hargaSatuan === 150000);

  console.log('\n== totalHarga klien yang dipalsukan diabaikan ==');
  const db2 = dbTiruan({ harga: 150000 });
  const h2 = await hitungUlangHarga(
    db2,
    { idTiket: 't1', jumlahTiket: 1, totalHarga: 1000 },   // klien menulis 1000
    RUMUS,
  );
  cek('nominal tetap dari database, bukan 1000',
      h2.total === hitungRincianHarga(150000, 1, 0).total,
      `dapat ${h2.total}`);

  console.log('\n== Voucher sah dipakai ==');
  const promo = {
    kode: 'HEMAT50', aktif: true, tipe: 'percentage', nilai: 50,
    minPembelian: 0, maxPakai: 100, sudahDipakai: 0,
    berlakuMulai: new Date(Date.now() - 86400000).toISOString(),
    berlakuAkhir: new Date(Date.now() + 86400000).toISOString(),
  };
  const db3 = dbTiruan({ harga: 100000, promo });
  const h3 = await hitungUlangHarga(
    db3, { idTiket: 't1', jumlahTiket: 2, kodePromo: 'hemat50' }, RUMUS);
  const harap3 = hitungRincianHarga(100000, 2, 100000).total;
  cek(`voucher 50% dipakai (total ${harap3})`, h3.total === harap3, `dapat ${h3.total}`);
  cek('kodePromo dinormalkan ke huruf besar', h3.kodePromo === 'HEMAT50');

  console.log('\n== Voucher kedaluwarsa / habis tidak dipakai ==');
  const promoMati = { ...promo, berlakuAkhir: new Date(Date.now() - 1000).toISOString() };
  const db4 = dbTiruan({ harga: 100000, promo: promoMati });
  const h4 = await hitungUlangHarga(
    db4, { idTiket: 't1', jumlahTiket: 1, kodePromo: 'HEMAT50' }, RUMUS);
  cek('voucher kedaluwarsa diabaikan', h4.diskonSah === 0, `diskon ${h4.diskonSah}`);

  const promoHabis = { ...promo, sudahDipakai: 100, maxPakai: 100 };
  const db5 = dbTiruan({ harga: 100000, promo: promoHabis });
  const h5 = await hitungUlangHarga(
    db5, { idTiket: 't1', jumlahTiket: 1, kodePromo: 'HEMAT50' }, RUMUS);
  cek('voucher kuota habis diabaikan', h5.diskonSah === 0, `diskon ${h5.diskonSah}`);

  console.log('\n== Tiket tidak ada ==');
  const db6 = dbTiruan({});
  let ditolak = false;
  try {
    await hitungUlangHarga(db6, { idTiket: 'tidak-ada', jumlahTiket: 1 }, RUMUS);
  } catch (e) { ditolak = e.code === 404; }
  cek('tiket tidak ada → 404', ditolak);

  console.log('\n== jumlahTiket tidak sah ditolak di hitungUlangHarga ==');
  let ditolak2 = false;
  try {
    await hitungUlangHarga(db1, { idTiket: 't1', jumlahTiket: 99 }, RUMUS);
  } catch (e) { ditolak2 = e.code === 400; }
  cek('99 tiket → 400', ditolak2);

  console.log(`\nMAKS_PER_ORDER = ${MAKS_PER_ORDER}`);
  console.log(`${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal > 0 ? 1 : 0);
})();
