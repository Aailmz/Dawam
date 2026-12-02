// Alasan untuk kembali: hari beruntun, rekap pekanan pribadi, perayaan selesai surat/juz/khatam, dan
// perkiraan khatam. Semua dihitung dari catatan yang ada; tidak mengubah data bacaan.
const db = require('./db');
const { JUMLAH_AYAT } = require('./surat');

const mundurHari = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
};

// Hari berturut-turut tilawah. Hari jeda tidak memutus, dan satu hari bolong dimaafkan per 7 hari.
// Hari ini belum tilawah juga tidak memutus (harinya belum selesai).
function hitungStreak(jid, hariIni = db.tanggalHariIniISO()) {
  const user = db.getUser(jid);
  const batas = mundurHari(hariIni, 400);
  const dibaca = new Set(
    db.getLogBacaanHarianRange(jid, batas, hariIni).filter((l) => l.jumlah_kartu > 0).map((l) => l.tanggal)
  );
  const jeda = db.getRiwayatJeda(jid);
  if (user.jeda_sampai) jeda.push({ dari: user.jeda_sampai, sampai: user.jeda_sampai });
  const sedangJedaPada = (t) => jeda.some((j) => t >= j.dari && t <= j.sampai);

  let hitung = 0;
  let dimaafkanPada = null; // hitungan saat terakhir memakai "satu hari bolong"
  let bolongTertunda = false;
  for (let i = 0; i <= 400; i++) {
    const t = mundurHari(hariIni, i);
    if (dibaca.has(t)) {
      hitung++;
      bolongTertunda = false;
    } else if (i === 0 || sedangJedaPada(t)) {
      continue;
    } else if (!bolongTertunda && (dimaafkanPada === null || hitung - dimaafkanPada >= 6)) {
      dimaafkanPada = hitung;
      bolongTertunda = true; // dua hari bolong berturut-turut tetap memutus
    } else {
      break;
    }
  }
  return hitung;
}

// Surat dan juz yang tuntas oleh kartu-kartu `dari`..`sampai` (urutan, dari <= sampai).
function tuntasDalamRentang(dari, sampai) {
  const surat = [];
  const juz = [];
  for (let u = dari; u <= sampai; u++) {
    const k = db.getBacaanByUrutan(u);
    if (!k) continue;
    if (k.surat_mulai !== k.surat_selesai) surat.push(k.surat_mulai);
    if (k.ayat_selesai === JUMLAH_AYAT.get(k.surat_selesai)) surat.push(k.surat_selesai);
    const berikut = db.getBacaanByUrutan(u + 1);
    if (!berikut || berikut.juz !== k.juz) juz.push(k.juz);
  }
  return { surat: [...new Set(surat)], juz };
}

// Kalimat perayaan untuk `jumlah` kartu terakhir yang berujung di `akhir`. null kalau tidak ada yang tuntas.
// Doa/kutipan sengaja tidak disertakan.
function teksPencapaian(akhir, jumlah) {
  if (!(akhir > 0) || !(jumlah > 0)) return null;
  const rentang = [[Math.max(1, akhir - jumlah + 1), akhir]];
  if (jumlah > akhir) rentang.push([db.getUrutanMax() - (jumlah - akhir) + 1, db.getUrutanMax()]); // putaran lewat ujung mushaf
  const surat = [];
  const juz = [];
  for (const [a, b] of rentang) {
    const t = tuntasDalamRentang(a, b);
    surat.push(...t.surat);
    juz.push(...t.juz);
  }
  const bagian = [];
  if (juz.length === 1) bagian.push(`juz ${juz[0]}`);
  else if (juz.length > 1) bagian.push(`${juz.length} juz`);
  if (surat.length > 3) bagian.push(`${surat.length} surat`);
  else if (surat.length) bagian.push(`surat ${surat.join(', ')}`);
  return bagian.length ? `🎉 Masya Allah, selesai ${bagian.join(' dan ')}!` : null;
}

// Ringkasan 7 hari terakhir untuk user sendiri (persen saja).
function rekapPribadi(jid, hariIni = db.tanggalHariIniISO()) {
  const awal = mundurHari(hariIni, 6);
  const logs = db.getLogBacaanHarianRange(jid, awal, hariIni).filter((l) => l.jumlah_kartu > 0);
  const persen = db.hitungPersenMingguan(jid, awal, hariIni);
  const progres = db.hitungSisaProgressUser(jid);
  const streak = hitungStreak(jid, hariIni);

  const baris = ['📅 *7 hari terakhirmu*', `Tilawah ${logs.length} dari 7 hari`];
  if (persen !== null) baris.push(`Rata-rata ${persen}% dari target harian`);
  if (streak >= 2) baris.push(`🔥 ${streak} hari beruntun`);
  baris.push(`Progres khatam ${progres.persen_progres_keseluruhan}%`);
  const saran = saranTarget(jid, hariIni);
  if (saran) baris.push('', saran);
  return baris.join('\n');
}

// Saran ganti target dari capaian 7 hari terakhir (butuh minimal 7 hari sejak mulai). Hanya saran.
function saranTarget(jid, hariIni = db.tanggalHariIniISO()) {
  const user = db.getUser(jid);
  const sekarang = Number(user.target_juz_per_hari);
  const pilihan = db.OPSI_TARGET_VALID.map(Number); // dari paling santai ke paling cepat
  if (!sekarang || !user.tanggal_mulai_baca || user.tanggal_mulai_baca > mundurHari(hariIni, 6)) return null;
  const logs = db.getLogBacaanHarianRange(jid, mundurHari(hariIni, 6), hariIni).filter((l) => l.jumlah_kartu > 0);
  if (logs.length < 3) return null;
  const target = db.hitungTargetHarian(user.target_juz_per_hari);
  const rasio = logs.reduce((a, l) => a + l.jumlah_kartu, 0) / (target * 7);
  const lebihSantai = [...pilihan].reverse().find((n) => n > sekarang);
  const lebihCepat = pilihan.find((n) => n < sekarang);
  if (rasio < 0.4 && lebihSantai) {
    return `Biar lebih ringan, mau coba 1 juz per ${lebihSantai} hari dulu? Bilang saja "ganti target".`;
  }
  if (rasio > 1.5 && lebihCepat) {
    return `Kamu sering jauh melewati target. Mau naik ke 1 juz per ${lebihCepat} hari? Bilang saja "ganti target".`;
  }
  return null;
}

const formatTanggal = (date) =>
  new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' }).format(date);

// Perkiraan 1 Ramadhan berikutnya (kalender Umm al-Qura, bisa selisih satu hari dari sidang isbat).
function ramadhanBerikutnya(dari = new Date()) {
  const f = new Intl.DateTimeFormat('en-US-u-ca-islamic-umalqura', { timeZone: 'Asia/Jakarta', month: 'numeric', day: 'numeric' });
  for (let i = 1; i <= 400; i++) {
    const t = new Date(dari.getTime() + i * 86400000);
    const bagian = Object.fromEntries(f.formatToParts(t).map((p) => [p.type, p.value]));
    if (bagian.month === '9' && bagian.day === '1') return t;
  }
  return null;
}

// "1 juz per 2 hari" / "2 juz per hari" dari jumlah kartu per hari.
function sebutTempo(kartuPerHari) {
  const juzPerHari = kartuPerHari / db.rataKartuPerJuz();
  if (juzPerHari >= 1) return `sekitar ${Math.round(juzPerHari * 10) / 10} juz per hari`;
  return `sekitar 1 juz per ${Math.max(1, Math.floor(1 / juzPerHari))} hari`;
}

// sebelum: 'ramadhan', 'YYYY-MM-DD', atau kosong.
function perkiraanKhatam(jid, sebelum = null, sekarang = new Date()) {
  const hariIni = db.tanggalISO(sekarang);
  const progres = db.hitungSisaProgressUser(jid);
  const sisa = Math.max(0, db.countBacaan() - (progres.kartu_ditempuh || 0));
  const user = db.getUser(jid);

  const awal = [mundurHari(hariIni, 6), user.tanggal_mulai_baca].filter(Boolean).sort().pop();
  const hariData = db.selisihHariISO(awal, hariIni) + 1;
  const dibaca = db.getLogBacaanHarianRange(jid, awal, hariIni).reduce((a, l) => a + l.jumlah_kartu, 0);
  const rata = user.tanggal_mulai_baca ? dibaca / hariData : 0;

  const hasil = {
    persen_progres_keseluruhan: progres.persen_progres_keseluruhan,
    perkiraan_selesai_tempo_sekarang: rata > 0 ? formatTanggal(new Date(sekarang.getTime() + Math.ceil(sisa / rata) * 86400000)) : null,
    tempo_sekarang: rata > 0 ? sebutTempo(rata) : null,
  };

  let tujuan = null;
  if (String(sebelum || '').toLowerCase().startsWith('rama')) tujuan = ramadhanBerikutnya(sekarang);
  else if (/^\d{4}-\d{2}-\d{2}$/.test(sebelum || '')) tujuan = new Date(`${sebelum}T12:00:00+07:00`);
  if (tujuan) {
    const hari = db.selisihHariISO(hariIni, db.tanggalISO(tujuan));
    hasil.tanggal_tujuan = formatTanggal(tujuan);
    hasil.sisa_hari = hari;
    hasil.tempo_yang_dibutuhkan = hari > 0 ? sebutTempo(sisa / hari) : null;
  }
  return hasil;
}

module.exports = { hitungStreak, teksPencapaian, rekapPribadi, saranTarget, perkiraanKhatam, ramadhanBerikutnya };
