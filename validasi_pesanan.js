'use strict';
// Validasi pesanan: kepemilikan, batas tiket, dan hitung ulang harga.

const MAKS_PER_ORDER = 5;
const MIN_PER_ORDER = 1;

async function ambilPesananMilik(db, orderId, uid) {
  if (!orderId || typeof orderId !== 'string') {
    const e = new Error('orderId wajib disertakan');
    e.code = 400;
    throw e;
  }

  const ref = db.collection('orders').doc(orderId);
  const doc = await ref.get();

  if (!doc.exists) {
    const e = new Error('Pesanan tidak ditemukan');
    e.code = 404;
    throw e;
  }

  const data = doc.data();
  if (uid && data.userId && data.userId !== uid) {
    const e = new Error('Pesanan ini bukan milik akun Anda');
    e.code = 403;
    throw e;
  }

  return { ref, data };
}

function periksaJumlahTiket(jumlahTiket) {
  const n = Number(jumlahTiket);
  if (!Number.isInteger(n) || n < MIN_PER_ORDER || n > MAKS_PER_ORDER) {
    const e = new Error(
      `Jumlah tiket harus bilangan bulat ${MIN_PER_ORDER} sampai ${MAKS_PER_ORDER}`,
    );
    e.code = 400;
    throw e;
  }
  return n;
}

async function hitungUlangHarga(db, orderData, rumus) {
  const { hitungRincianHarga, hitungDiskonVoucher } = rumus;

  const jumlahTiket = periksaJumlahTiket(orderData.jumlahTiket);

  if (!orderData.idTiket) {
    const e = new Error('Pesanan tidak memiliki idTiket');
    e.code = 400;
    throw e;
  }

  const ticketDoc = await db.collection('tickets').doc(orderData.idTiket).get();
  if (!ticketDoc.exists) {
    const e = new Error('Data tiket konser tidak ditemukan');
    e.code = 404;
    throw e;
  }

  const ticketData = ticketDoc.data();
  const hargaSatuan = Number(ticketData.harga) || 0;
  if (hargaSatuan <= 0) {
    const e = new Error('Harga tiket tidak valid di database');
    e.code = 422;
    throw e;
  }

  const subtotal = Math.round(hargaSatuan * jumlahTiket);

  let diskonSah = 0;
  let kodePromo = null;
  if (orderData.kodePromo) {
    const kode = String(orderData.kodePromo).trim().toUpperCase();
    const promoSnap = await db
      .collection('promo_codes')
      .where('kode', '==', kode)
      .limit(1)
      .get();

    if (!promoSnap.empty) {
      const promoDoc = promoSnap.docs[0].data();
      const sekarang = Date.now();
      const keMs = (v) => {
        if (!v) return 0;
        if (typeof v.toDate === 'function') return v.toDate().getTime();
        return new Date(v).getTime();
      };
      const mulai = keMs(promoDoc.berlakuMulai);
      const akhir = promoDoc.berlakuAkhir ? keMs(promoDoc.berlakuAkhir) : Infinity;

      const masihBerlaku = promoDoc.aktif !== false
        && sekarang >= mulai
        && sekarang <= akhir
        && (Number(promoDoc.sudahDipakai) || 0) < (Number(promoDoc.maxPakai) || 100);

      if (masihBerlaku) {
        const v = hitungDiskonVoucher(promoDoc, subtotal);
        diskonSah = v.diskon;
        kodePromo = kode;
      }
    }
  }

  const rincian = hitungRincianHarga(hargaSatuan, jumlahTiket, diskonSah);

  return {
    hargaSatuan,
    jumlahTiket,
    rincian,
    total: rincian.total,
    diskonSah,
    kodePromo,
    ticketData,
  };
}

function rincianUntukSimpan(hasil) {
  const r = hasil.rincian;
  return {
    subtotal: r.subtotal,
    kodePromo: hasil.kodePromo,
    diskon: r.diskon,
    pajak: r.pajak,
    biayaLayananPersen: r.layananPersen,
    biayaLayananTetap: r.layananTetap,
    totalHarga: hasil.total,
  };
}

function jawabGalat(res, err) {
  if (err && Number.isInteger(err.code) && err.code >= 400 && err.code < 500) {
    res.status(err.code).json({ success: false, message: err.message });
    return true;
  }
  return false;
}

module.exports = {
  MAKS_PER_ORDER,
  MIN_PER_ORDER,
  ambilPesananMilik,
  periksaJumlahTiket,
  hitungUlangHarga,
  rincianUntukSimpan,
  jawabGalat,
};
