// Waktu sholat per domisili user, dihitung offline (library adhan, parameter Kemenag: Subuh 20°, Isya 18°,
// ihtiyat beberapa menit). Koordinat diambil dari teks lokasi bebas lewat tabel di bawah; presisi
// tingkat kota sudah cukup (selisih dalam satu wilayah hanya sekitar satu menit).
const adhan = require('adhan');

// [kata kunci, lintang, bujur]. Urutan penting: yang lebih spesifik didahulukan.
const KOTA = [
  // Jabodetabek
  ['cileungsi', -6.40, 106.96], ['cimanggis', -6.37, 106.86], ['depok', -6.40, 106.79], ['bekasi', -6.24, 106.99],
  ['bogor', -6.60, 106.80], ['tangerang', -6.18, 106.63], ['tangsel', -6.29, 106.72], ['jakarta', -6.21, 106.85],
  ['jaktim', -6.23, 106.90], ['jaksel', -6.26, 106.81], ['jakbar', -6.17, 106.76], ['jakut', -6.12, 106.87],
  ['jakpus', -6.18, 106.83], ['jagakarsa', -6.33, 106.82], ['lenteng agung', -6.33, 106.83], ['pasar rebo', -6.31, 106.86],
  // Jawa
  ['bandung', -6.92, 107.61], ['cimahi', -6.87, 107.54], ['sukabumi', -6.92, 106.93], ['cirebon', -6.71, 108.56],
  ['tasik', -7.33, 108.22], ['garut', -7.22, 107.90], ['karawang', -6.31, 107.30], ['serang', -6.12, 106.15],
  ['cilegon', -6.00, 106.05], ['semarang', -6.97, 110.42], ['solo', -7.57, 110.82], ['surakarta', -7.57, 110.82],
  ['yogya', -7.80, 110.37], ['jogja', -7.80, 110.37], ['sleman', -7.72, 110.36], ['purwokerto', -7.42, 109.24],
  ['tegal', -6.87, 109.14], ['pekalongan', -6.89, 109.68], ['magelang', -7.47, 110.22], ['surabaya', -7.26, 112.75],
  ['sidoarjo', -7.45, 112.72], ['malang', -7.98, 112.63], ['kediri', -7.82, 112.01], ['madiun', -7.63, 111.52],
  ['jember', -8.17, 113.70], ['banyuwangi', -8.22, 114.37],
  // Sumatra
  ['aceh', 5.55, 95.32], ['medan', 3.60, 98.67], ['pekanbaru', 0.51, 101.45], ['riau', 0.51, 101.45],
  ['batam', 1.13, 104.05], ['padang', -0.95, 100.35], ['jambi', -1.61, 103.61], ['palembang', -2.98, 104.75],
  ['bengkulu', -3.80, 102.27], ['lampung', -5.45, 105.26], ['pangkal pinang', -2.13, 106.11],
  // Kalimantan, Sulawesi, Bali, Nusa Tenggara, Maluku, Papua
  ['pontianak', -0.02, 109.34], ['banjarmasin', -3.32, 114.59], ['palangka', -2.21, 113.92], ['samarinda', -0.50, 117.15],
  ['balikpapan', -1.27, 116.83], ['makassar', -5.15, 119.43], ['manado', 1.49, 124.84], ['palu', -0.90, 119.87],
  ['kendari', -3.97, 122.51], ['gorontalo', 0.54, 123.06], ['denpasar', -8.65, 115.22], ['bali', -8.65, 115.22],
  ['mataram', -8.58, 116.12], ['lombok', -8.58, 116.12], ['kupang', -10.18, 123.61], ['ambon', -3.70, 128.18],
  ['ternate', 0.79, 127.38], ['jayapura', -2.54, 140.72], ['sorong', -0.86, 131.25],
];
const BAWAAN = KOTA.find(([k]) => k === 'jakarta'); // domisili kosong / tidak dikenali

function koordinatLokasi(lokasi) {
  const teks = ` ${String(lokasi || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()} `;
  const [nama, lintang, bujur] = KOTA.find(([k]) => teks.includes(` ${k}`)) || BAWAAN;
  return { nama, lintang, bujur, dikenali: teks.includes(` ${nama}`) };
}

const cache = new Map();

// { subuh: Date, dzuhur: Date, ashar: Date, maghrib: Date, isya: Date } untuk tanggal WIB 'YYYY-MM-DD'.
function waktuSholat(lokasi, tanggalISO) {
  const { nama, lintang, bujur } = koordinatLokasi(lokasi);
  const kunci = `${nama}|${tanggalISO}`;
  if (!cache.has(kunci)) {
    const parameter = new adhan.CalculationParameters('Other', 20, 18);
    parameter.madhab = adhan.Madhab.Shafi;
    Object.assign(parameter.adjustments, { fajr: 2, dhuhr: 3, asr: 2, maghrib: 2, isha: 2 });
    const [tahun, bulan, hari] = tanggalISO.split('-').map(Number);
    const w = new adhan.PrayerTimes(new adhan.Coordinates(lintang, bujur), new Date(tahun, bulan - 1, hari, 12), parameter);
    if (cache.size > 500) cache.clear();
    cache.set(kunci, { subuh: w.fajr, dzuhur: w.dhuhr, ashar: w.asr, maghrib: w.maghrib, isya: w.isha });
  }
  return cache.get(kunci);
}

// Kapan pengingat sekali jalan dikirim.
//   { jam, menit, periode }: jam 1-12 tanpa periode berarti kemunculan terdekat (pagi atau sore)
//   { setelah: 'isya' }    : 15 menit sesudah waktu sholat tsb di domisili user
// Selalu di masa depan (maksimal besok).
function hitungWaktuTunda({ jam, menit = 0, periode = null, setelah = null }, lokasi, sekarang = new Date()) {
  const tanggal = (geser) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(sekarang.getTime() + geser * 86400000));
  const kandidat = [];
  for (const geser of [0, 1]) {
    if (setelah) {
      kandidat.push(new Date(waktuSholat(lokasi, tanggal(geser))[setelah].getTime() + 15 * 60000));
      continue;
    }
    if (!Number.isInteger(jam) || jam < 0 || jam > 23 || menit < 0 || menit > 59) return null;
    let pilihan = [jam];
    if (periode === 'pagi') pilihan = [jam % 12];
    else if (periode === 'siang' || periode === 'sore' || periode === 'malam') pilihan = [(jam % 12) + 12];
    else if (jam >= 1 && jam <= 12) pilihan = [jam % 12, (jam % 12) + 12];
    for (const j of pilihan) {
      kandidat.push(new Date(`${tanggal(geser)}T${String(j).padStart(2, '0')}:${String(menit).padStart(2, '0')}:00+07:00`));
    }
  }
  return kandidat.filter((d) => d > sekarang).sort((a, b) => a - b)[0] || null;
}

const sebutWaktu = (date, sekarang = new Date()) => {
  const f = (d, o) => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', ...o }).format(d);
  const jam = f(date, { hour: '2-digit', minute: '2-digit' });
  return f(date, { day: 'numeric' }) === f(sekarang, { day: 'numeric' }) ? `jam ${jam}` : `besok jam ${jam}`;
};

// Pengingat masih boleh dikirim sampai sekian menit setelah waktunya (mis. bot baru restart).
const TOLERANSI_MENIT = 20;

// Apakah `sekarang` berada di jendela kirim untuk satu waktu (opsional digeser beberapa menit).
function sudahWaktunya(target, sekarang, geserMenit = 0) {
  const selisih = sekarang.getTime() - (target.getTime() + geserMenit * 60000);
  return selisih >= 0 && selisih < TOLERANSI_MENIT * 60000;
}

module.exports = { koordinatLokasi, waktuSholat, sudahWaktunya, hitungWaktuTunda, sebutWaktu, TOLERANSI_MENIT };
