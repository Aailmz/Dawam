// Pembaca laporan bacaan tanpa AI. Sengaja KETAT: hanya pesan yang seluruh katanya dikenali yang dibaca;
// sisanya mengembalikan null supaya ditangani AI seperti biasa.
//
// Hasil: { jenis: 'AYAT', dari: { surat, ayat } | null, sampai: { surat, ayat } }
//        { jenis: 'HALAMAN', jumlah }
//        { jenis: 'JUZ', juz }
const { JUMLAH_AYAT } = require('./surat');

const KATA_SAMPAI = new Set(['sampai', 'sampe', 'smpai', 'smp', 'sd', 'hingga']);
const KATA_SELESAI = new Set(['selesai', 'habis', 'tamat', 'akhir', 'tuntas']);
const KATA_AYAT = new Set(['ayat', 'ayt', 'ay']);
const KATA_KEMARIN = new Set(['kemarin', 'kemaren', 'kmrn', 'kmarin', 'kemrin']);
const KATA_MURAJAAH = new Set(['murajaah', 'murojaah', 'muraja', 'murajaa', 'murojaa', 'murajah', 'murojah']);
const KATA_PENGISI = new Set(
  ('aku saya sy aq ak sudah udah sdh udh dah baru tadi barusan hari ini alhamdulillah tilawah baca membaca dibaca ' +
    'lapor laporan catat dicatat qs surat surah dari ya wam dawam min kak yg setoran update bacaan terakhir pagi ' +
    'siang sore malam sekarang skrg di mushaf mushafku saya nih ok oke dengan info').split(' ')
);

function tokenkan(teks) {
  return String(teks || '')
    .toLowerCase()
    .replace(/['’‘`ʼʿ]/g, '')
    .replace(/s\/d/g, ' sd ')
    // Tanda hubung yang menempel di angka atau berjarak = rentang; di dalam nama surat = spasi.
    .replace(/(\d)\s*[-–—]\s*/g, '$1 sd ')
    .replace(/\s[-–—]\s*|\s*[-–—]\s/g, ' sd ')
    .replace(/[-–—]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

const angka = (t) => (/^\d{1,3}$/.test(t || '') ? Number(t) : null);
const kataBiasa = (t) => !!t && !/\d/.test(t) && !KATA_SAMPAI.has(t) && !KATA_SELESAI.has(t) && !KATA_AYAT.has(t);

// cariSurat(teks) -> nama surat sesuai data, atau null.
function parseLaporan(teks, cariSurat) {
  const mentah = String(teks || '');
  if (!mentah.trim() || mentah.length > 160 || mentah.includes('?')) return null;
  const kata = tokenkan(mentah);
  if (kata.length === 0) return null;

  // "kemarin baca al mulk": dicatat ke tanggal kemarin.
  const tanpaKemarin = kata.filter((t) => !KATA_KEMARIN.has(t));
  if (tanpaKemarin.length < kata.length) {
    const hasil = parseLaporan(tanpaKemarin.join(' ').replace(/\bsd\b/g, 'sampai'), cariSurat);
    return hasil ? { ...hasil, tanggal: 'kemarin' } : null;
  }

  // "murajaah al mulk 1-30": dibaca, tapi bukan kelanjutan khataman.
  const tanpaMurajaah = kata.filter((t) => !KATA_MURAJAAH.has(t));
  if (tanpaMurajaah.length < kata.length) {
    const hasil = parseLaporan(tanpaMurajaah.join(' ').replace(/\bsd\b/g, 'sampai'), cariSurat);
    return hasil?.jenis === 'AYAT' ? { ...hasil, murajaah: true } : null;
  }

  const halaman = parseHalaman(kata);
  if (halaman) return halaman;
  const juz = parseJuz(kata);
  if (juz) return juz;

  let i = 0;
  let adaSampaiDiDepan = false;
  let adaSelesaiDiDepan = false;
  const lewati = () => {
    while (i < kata.length && KATA_PENGISI.has(kata[i])) i++;
  };

  // Nama surat (sampai 3 kata) + opsional "ayat N".
  const bacaRef = () => {
    for (let n = 3; n >= 1; n--) {
      const potongan = kata.slice(i, i + n);
      if (potongan.length < n || !potongan.every(kataBiasa) || KATA_PENGISI.has(potongan[0])) continue;
      const surat = cariSurat(potongan.join(' '));
      if (!surat) continue;
      i += n;
      let ayat = null;
      const j = KATA_AYAT.has(kata[i]) ? i + 1 : i;
      if (angka(kata[j]) !== null) {
        ayat = angka(kata[j]);
        i = j + 1;
      }
      return { surat, ayat };
    }
    return null;
  };

  while (i < kata.length && (KATA_PENGISI.has(kata[i]) || KATA_SAMPAI.has(kata[i]) || KATA_SELESAI.has(kata[i]))) {
    if (KATA_SAMPAI.has(kata[i])) adaSampaiDiDepan = true;
    if (KATA_SELESAI.has(kata[i])) adaSelesaiDiDepan = true;
    i++;
  }
  const pertama = bacaRef();
  if (!pertama) return null;
  const terakhirDari = (surat) => JUMLAH_AYAT.get(surat) ?? null;

  lewati();
  let dari = null;
  let sampai = null;

  if (KATA_SAMPAI.has(kata[i])) {
    i++;
    lewati();
    const j = KATA_AYAT.has(kata[i]) ? i + 1 : i;
    if (KATA_SELESAI.has(kata[i])) {
      i++;
      lewati();
      const ref = bacaRef(); // "sampai selesai surat al hadid" / "sampai selesai"
      const surat = ref ? ref.surat : pertama.surat;
      sampai = { surat, ayat: ref?.ayat ?? terakhirDari(surat) };
    } else if (angka(kata[j]) !== null) {
      sampai = { surat: pertama.surat, ayat: angka(kata[j]) };
      i = j + 1;
    } else {
      const ref = bacaRef();
      if (!ref) return null;
      sampai = { surat: ref.surat, ayat: ref.ayat ?? terakhirDari(ref.surat) };
    }
    dari = { surat: pertama.surat, ayat: pertama.ayat ?? 1 };
  } else if (KATA_SELESAI.has(kata[i]) && pertama.ayat === null) {
    dari = { surat: pertama.surat, ayat: 1 };
    sampai = { surat: pertama.surat, ayat: terakhirDari(pertama.surat) };
  } else if (pertama.ayat !== null) {
    sampai = pertama;
  } else if (adaSelesaiDiDepan || (adaSampaiDiDepan && adaSelesaiDiDepan)) {
    sampai = { surat: pertama.surat, ayat: terakhirDari(pertama.surat) };
  } else {
    return null; // cuma nama surat: belum tentu laporan
  }

  // Sisa pesan hanya boleh kata pengisi / "selesai".
  while (i < kata.length && (KATA_PENGISI.has(kata[i]) || KATA_SELESAI.has(kata[i]))) i++;
  const ayatAda = (ref) => ref.ayat >= 1 && ref.ayat <= (terakhirDari(ref.surat) ?? ref.ayat);
  if (i < kata.length || !sampai.ayat || !ayatAda(sampai) || (dari && !ayatAda(dari))) return null;
  return { jenis: 'AYAT', dari, sampai };
}

function parseHalaman(kata) {
  const i = kata.findIndex((t) => ['halaman', 'hal', 'hlm'].includes(t));
  if (i < 1) return null;
  const jumlah = angka(kata[i - 1]);
  const sisa = kata.filter((_, k) => k !== i && k !== i - 1);
  if (!jumlah || !sisa.every((t) => KATA_PENGISI.has(t) || KATA_SELESAI.has(t))) return null;
  return { jenis: 'HALAMAN', jumlah };
}

function parseJuz(kata) {
  const i = kata.indexOf('juz');
  if (i < 0) return null;
  const juz = angka(kata[i + 1]);
  const sisa = kata.filter((_, k) => k !== i && k !== i + 1);
  if (!juz || juz > 30 || !sisa.some((t) => KATA_SELESAI.has(t) || t === 'khatam')) return null;
  if (!sisa.every((t) => KATA_PENGISI.has(t) || KATA_SELESAI.has(t) || t === 'khatam')) return null;
  return { jenis: 'JUZ', juz };
}

module.exports = { parseLaporan, tokenkan };
