// Aturan pesan proaktif harian Dawam: SIAPA disapa, KAPAN, dan ISINYA apa.
// Murni logika + template (tanpa DB, tanpa socket, tanpa AI) supaya mudah diuji. Teksnya sengaja tidak
// mengutip ayat/hadits sama sekali sampai ada sumber yang sudah dicek.

const NAMA_SLOT = ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'];
const LABEL_SLOT = { subuh: 'Subuh', dzuhur: 'Dzuhur', ashar: 'Ashar', maghrib: 'Maghrib', isya: 'Isya' };
const SLOT_DEFAULT = ['subuh', 'maghrib'];
const MAKS_SLOT = 2;
const HARI_SAPA_SAAT_DIAM = [1, 4]; // Senin & Kamis (0 = Minggu)

// 'maghrib, subuh' -> ['subuh', 'maghrib']. Nilai tak dikenal dibuang, maksimal MAKS_SLOT.
function bacaSlot(teks) {
  const diminta = String(teks || '').toLowerCase().split(',').map((s) => s.trim());
  return NAMA_SLOT.filter((s) => diminta.includes(s)).slice(0, MAKS_SLOT);
}

function slotDariJam(jam) {
  if (jam >= 3 && jam < 11) return 'subuh';
  if (jam >= 11 && jam < 15) return 'dzuhur';
  if (jam >= 15 && jam < 17) return 'ashar';
  if (jam >= 17 && jam < 19) return 'maghrib';
  return 'isya';
}

// hariDiam = selisih hari sejak user terakhir chat atau tercatat tilawah.
function tingkatUser(hariDiam) {
  if (hariDiam >= 14) return 'TIDUR';
  if (hariDiam >= 7) return 'DIAM';
  if (hariDiam >= 3) return 'MULAI_DIAM';
  return 'AKTIF';
}

// Satu slot untuk user yang mulai diam: pilihan dia sendiri, atau jam dia biasanya membalas.
function slotTunggal(user, jamAktif = []) {
  const pilihan = bacaSlot(user.slot_pengingat);
  if (pilihan.length) return pilihan[0];
  const hitung = {};
  for (const jam of jamAktif) {
    const s = slotDariJam(jam);
    hitung[s] = (hitung[s] || 0) + 1;
  }
  const terbanyak = NAMA_SLOT.filter((s) => hitung[s]).sort((a, b) => hitung[b] - hitung[a])[0];
  return terbanyak || SLOT_DEFAULT[0];
}

function daftarSlotSapa(user, tingkat, jamAktif) {
  if (tingkat !== 'AKTIF') return [slotTunggal(user, jamAktif)];
  const pilihan = bacaSlot(user.slot_pengingat);
  return pilihan.length ? pilihan : SLOT_DEFAULT;
}

// Keputusan untuk satu user di satu waktu sholat.
//   sholat  = pesan menyinggung shalat
//   tilawah = pesan menawarkan tilawah
//   kahfi   = pesan menawarkan Al-Kahfi (Jumat)
//   rekap   = rekap 7 hari pribadi (Ahad, di sapaan terakhir hari itu, hanya user aktif)
//   pamit   = pesan perpisahan satu kali untuk user yang lama sekali diam
function rencanaPengingat({ user, slot, hariDiam, hariMinggu, hariIni, jamAktif = [], targetTercapai = false, jeda = false }) {
  const tingkat = tingkatUser(hariDiam);
  const kosong = { tingkat, kirim: false, pamit: false, sholat: false, tilawah: false, kahfi: false, rekap: false };
  const daftar = daftarSlotSapa(user, tingkat, jamAktif);

  if (tingkat === 'TIDUR') {
    if (jeda) return kosong; // sedang jeda yang dia minta sendiri: diam saja, jangan dipamiti
    if (user.pamit_pada || slot !== daftar[0]) return kosong;
    return { ...kosong, kirim: true, pamit: true };
  }

  const mauSholat = user.reminder_sholat_aktif !== 0;
  const limaWaktu = mauSholat && user.sholat_lima_waktu === 1;
  const giliran = daftar.includes(slot) && (tingkat !== 'DIAM' || HARI_SAPA_SAAT_DIAM.includes(hariMinggu));

  const sholat = mauSholat && (giliran || limaWaktu);
  const tilawah = giliran && user.tawaran_tilawah_aktif !== 0 && !jeda && !targetTercapai;
  const kahfi = giliran && hariMinggu === 5 && slot === daftar[0] && user.tawaran_alkahfi_aktif !== 0
    && user.tanggal_terakhir_alkahfi !== hariIni && !jeda;

  const rekap = giliran && tingkat === 'AKTIF' && hariMinggu === 0 && slot === daftar[daftar.length - 1]
    && user.tawaran_tilawah_aktif !== 0 && !jeda;

  return { ...kosong, kirim: sholat || tilawah || kahfi || rekap, sholat, tilawah, kahfi, rekap };
}

const pilih = (daftar, n) => daftar[Math.abs(n) % daftar.length];

const KALIMAT_SHOLAT = [
  (w) => `Waktu ${w} sudah masuk, yuk shalat dulu.`,
  (w) => `Sudah ${w} nih, shalat dulu yuk.`,
  (w) => `Saatnya shalat ${w}. Semoga dimudahkan.`,
];

const KALIMAT_AJAKAN = [
  'Balas *lanjut* kalau mau Dawam kirim bacaannya.',
  'Mau lanjut tilawah? Balas *lanjut*, atau *nanti* kalau belum sempat.',
  'Kalau sempat, balas *lanjut* ya. Sedikit juga nggak apa-apa.',
];

// Sudah waktunya bertanya "sudah suci?": mode terjemah menyala >= 7 hari (atau sejak sebelum dicatat),
// dan belum ditanya dalam 7 hari terakhir. batas = tanggal 7 hari yang lalu.
function perluTanyaSuci(user, batas) {
  if (user.gender !== 'P' || user.mode_baca_arab_saja !== 0) return false;
  if (user.haid_mulai && user.haid_mulai > batas) return false;
  return !user.haid_ditanya_pada || user.haid_ditanya_pada <= batas;
}

// info: { nama, posisi, persenHariIni, streak, rekap, modeReminder, modeTerjemah, tanyaSuci, infoHaid, infoJadwal }
function susunPesan(rencana, slot, info, variasi = 0) {
  const nama = info.nama || 'Sahabat Dawam';

  if (rencana.pamit) {
    return `${nama}, biar nggak mengganggu, Dawam berhenti kirim pesan dulu ya 🤍\n\nCatatan bacaanmu tetap tersimpan. Kapan pun mau lanjut, tinggal chat di sini.`;
  }

  const bagian = [];
  bagian.push(rencana.sholat
    ? `Assalamu'alaikum, ${nama} 🌙 ${pilih(KALIMAT_SHOLAT, variasi)(LABEL_SLOT[slot])}`
    : `Hai ${nama} 🤍`);

  if (rencana.tilawah) {
    if (rencana.tingkat === 'MULAI_DIAM') bagian.push('Beberapa hari ini belum ketemu, nggak apa-apa kok.');
    if (rencana.tingkat === 'DIAM') bagian.push('Sudah lama nih. Dawam sekarang menyapa dua kali seminggu saja biar nggak mengganggu.');

    if (info.streak >= 3 && rencana.tingkat === 'AKTIF') bagian.push(`🔥 ${info.streak} hari beruntun, jaga terus ya.`);

    const persen = info.persenHariIni;
    if (persen > 0 && persen < 100) bagian.push(`Target hari ini sudah ${persen}%, tinggal ${100 - persen}% lagi.`);
    else if (info.posisi) bagian.push(`Bacaan terakhirmu: ${info.posisi}.`);

    if (info.modeReminder) bagian.push('Selesai baca, kirim saja surat dan ayatnya, misalnya *Al-Mulk 1-30*.');
    else if (info.modeTerjemah) bagian.push('Balas *lanjut* untuk dikirim terjemah berikutnya.');
    else bagian.push(pilih(KALIMAT_AJAKAN, variasi));

    if (info.tanyaSuci) bagian.push('Masih pakai mode terjemah. Kalau sudah suci, balas *sudah suci* ya.');
    if (info.infoHaid) bagian.push('Kalau sedang haid, bilang saja ya. Nanti Dawam kirim terjemahnya saja.');
    if (rencana.tingkat !== 'AKTIF') bagian.push('Lagi sibuk atau uzur? Balas *jeda 3 hari*.');
  }

  if (rencana.rekap && info.rekap) bagian.push(info.rekap);

  if (rencana.kahfi) bagian.push('Hari ini Jumat. Mau cicil Al-Kahfi? Balas *kahfi* ya.');

  if (info.infoJadwal) {
    bagian.push('_Info: sekarang Dawam menyapa maksimal dua kali sehari. Mau pilih jamnya, atau tetap diingatkan shalat 5 waktu? Bilang saja._');
  }

  return bagian.join('\n\n');
}

module.exports = {
  NAMA_SLOT,
  LABEL_SLOT,
  SLOT_DEFAULT,
  MAKS_SLOT,
  bacaSlot,
  slotDariJam,
  tingkatUser,
  slotTunggal,
  rencanaPengingat,
  perluTanyaSuci,
  susunPesan,
};
