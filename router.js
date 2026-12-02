// Jalur cepat tanpa AI untuk balasan yang maksudnya jelas ("lanjut", "1", "batal", laporan surat-ayat).
// Modul ini tidak memegang socket: aksi kirim kartu dititipkan lewat deps dari index.js, pencatatan memakai
// eksekutor tool yang sama dengan AI. Mengembalikan null berarti "serahkan ke AI".
const db = require('./db');
const progres = require('./progres');
const { parseLaporan } = require('./parser');
const jadwal = require('./jadwal');
const { EKSEKUTOR_PERSONAL } = require('./tools');

// Konteks = pertanyaan terakhir Dawam yang jawabannya bisa dibaca tanpa AI. Disimpan di DB supaya tetap
// dikenali setelah restart.
//   TAWARAN : pengingat harian mengajak tilawah
//   KARTU   : habis kirim kartu, dengan pilihan 1/2/3
//   LOMPAT  : menunggu jawaban "dibaca semua / pindah posisi / batal"
const MASA_KONTEKS_MS = { TAWARAN: 12 * 3600e3, KARTU: 6 * 3600e3, LOMPAT: 30 * 60e3, HAPUS: 10 * 60e3 };

function setKonteks(jid, jenis, data = null) {
  db.simpanKonteksChat(jid, jenis, data, Date.now() + MASA_KONTEKS_MS[jenis]);
}
const hapusKonteks = (jid) => db.hapusKonteksChat(jid);
const getKonteks = (jid) => db.ambilKonteksChat(jid);

// Huruf kecil, tanpa emoji/tanda baca, tanpa sapaan penutup ("lanjut ya dong wam" -> "lanjut").
function rapikan(teks) {
  return String(teks || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/( (ya+|yaa+|dong|donk|deh|wam|dawam|min|kak))+$/, '');
}

const POLA = {
  menu: /^(menu|bantuan|help)$/,
  rekap: /^(rekap|progres|progress)( (aku|ku|saya|pribadi|bacaanku))?$/,
  batal: /^(batal|batalkan|undo|hapus laporan( tadi| terakhir)?|batalkan laporan( tadi| terakhir)?)$/,
  kahfi: /^((al )?kahfi|alkahfi|(lanjut|baca) (al ?)?kahfi)$/,
  lanjut: /^(lanjut|lanjutkan|lanjut tilawah|lanjut( kartu)?( berikutnya)?|kirim kartu( berikutnya| lanjutan)?)$/,
  sampaiTarget: /^((lanjut|kirim) )?(sampai( selesai| tuntas)?( target)?( selesai| tuntas)?|sisa(nya)?|semua sisa(nya)?)$/,
  jumlah: /^(?:lanjut|kirim|tambah) (\d{1,2})(?: kartu)?(?: lagi)?$/,
  setuju: /^((ya+|iya+|ys|siap|mau|boleh|gas|yuk|yuks)( (lanjut|boleh|siap|tilawah))*|(ok|oke|okey) lanjut)$/,
  nanti: /^nanti( (dulu|aja|lagi))*$/,
  cukup: /^(cukup|(udah|sudah|sdh) (dulu|cukup)|cukup dulu|selesai)$/,
  terjemah: /^((mau )?terjemah(an|nya)?|artinya)$/,
  suci: /^(aku |saya )?(sudah|udah|sdh) (suci|bersih)$/,
  mintaKartu: /^(minta|kirim|kirimin|kirimkan) kartu(nya)?( buat (nutup )?target)?$/,
  terimaKasih: /^((terima ?kasih|makasih|syukron|jazaka?(i)?llah( khair(an)?)?)( banyak)?)$/,
  aamiin: /^(aa?m+ii?n+)( (ya |allahumma |yaa )?[a-z ]{0,30})?$/,
  penutup: /^(ok|oke|okey|okay|sip|siap|baik|noted|oke deh|siap deh)$/,
};

const TEKS_MENU = `Yang bisa kamu kirim ke Dawam 📖

*lanjut* : kirim bacaan berikutnya
*sisa* : kirim sampai target hari ini
*al mulk 1-30* : lapor bacaan
*murajaah al mulk 1-30* : lapor murajaah, posisi khataman tetap
*6 halaman* : lapor jumlah halaman
*batal* : batalkan laporan terakhir
*rekap* : lihat 7 hari terakhirmu
*kahfi* : cicil Al-Kahfi
*terjemah al mulk 1* : lihat terjemah
*ingetin habis isya* : pengingat sekali
*jeda 3 hari* : libur sementara
*privasi* : data apa yang disimpan
*ingatkan habis maghrib saja* : atur waktu
*stop* : berhenti

Selain itu, ngobrol biasa juga boleh 😊`;

function barisTarget(persen) {
  if (persen === null || persen === undefined) return null;
  if (persen >= 100) return 'Target hari ini sudah tercapai 🎉';
  const sisa = 100 - persen;
  return `Target hari ini ${persen}%, tinggal ${sisa}% lagi${sisa <= 30 ? ', dikit lagi' : ''}.`;
}

function teksSetelahKartu(hasil, jid) {
  const sisa = db.hitungSisaProgressUser(jid);
  const bagian = [];
  if (hasil.barusan_khatam) bagian.push('Alhamdulillah, kamu *khatam*! Semoga Allah menerima bacaanmu 🤍');
  bagian.push(`${hasil.surat_ayat} sudah terkirim ✅`);
  const target = barisTarget(sisa.persen_target_hari_ini);
  if (target) bagian.push(target);
  if (hasil.pencapaian) bagian.push(hasil.pencapaian);
  bagian.push('Balas *1* lanjut, *2* terjemah, *3* cukup');
  return bagian.join('\n\n');
}

async function kirimKartu(jid, deps, opsi) {
  const hasil = await deps.kirimBacaanLanjutan(opsi);
  if (!hasil.sukses) return 'Maaf, bacaannya gagal terkirim. Coba balas *lanjut* sebentar lagi ya 🙏';
  if (hasil.mode === 'reminder_saja') return teksLanjutMushaf(jid);
  setKonteks(jid, 'KARTU');
  return teksSetelahKartu(hasil, jid);
}

function teksLanjutMushaf(jid) {
  const bacaan = db.getBacaanByUrutan(db.getUser(jid).last_sent_bacaan_id);
  const dari = bacaan ? `Lanjut dari mushafmu setelah ${bacaan.surat_ayat} ya 📖` : 'Silakan mulai dari mushafmu ya 📖';
  return `${dari}\n\nSelesai baca, kirim surat dan ayatnya, misalnya *Al-Mulk 1-30*.`;
}

function teksCukup(jid) {
  const target = barisTarget(db.hitungSisaProgressUser(jid).persen_target_hari_ini);
  return `Alhamdulillah, cukup dulu untuk sekarang 🤍${target ? `\n\n${target}` : ''}`;
}

const sebut = (ref) => `${ref.surat} ${ref.ayat}`;

// Dawam (AI) barusan bertanya mau mulai/pindah ke mana: jawaban "al baqarah 1" bukan laporan bacaan.
const TANYA_POSISI = /(mulai dari|mau mulai (surat|dari)|dari surat (apa|mana)|dari mana|pindah( posisi)?)[^?]{0,80}\?/i;
const ADA_KATA_LAPOR = /\b(sudah|udah|sdh|udh|dah|baca|membaca|tilawah|sampai|sampe|smpai|murajaah|murojaah)\b/i;
const menjawabPosisi = (jid, teks) => TANYA_POSISI.test(db.pesanDawamTerakhir(jid)) && !ADA_KATA_LAPOR.test(teks);

function barisStreak(jid) {
  const n = progres.hitungStreak(jid);
  return n >= 2 ? `🔥 ${n} hari beruntun` : null;
}

// Argumen eksekutor lapor dari hasil parser. null = tidak bisa dipetakan ke kartu.
function argumenLaporan(laporan) {
  if (laporan.jenis === 'JUZ') {
    const batas = db.getBatasJuz(laporan.juz);
    if (!batas) return null;
    return {
      nama_surat: batas.akhir.surat_selesai,
      nomor_ayat: batas.akhir.ayat_selesai,
      dari_nama_surat: batas.awal.surat_mulai,
      dari_nomor_ayat: batas.awal.ayat_mulai,
      label: `juz ${laporan.juz}`,
    };
  }
  const { dari, sampai } = laporan;
  return {
    nama_surat: sampai.surat,
    nomor_ayat: sampai.ayat,
    ...(dari ? { dari_nama_surat: dari.surat, dari_nomor_ayat: dari.ayat } : {}),
    label: dari ? `${sebut(dari)} sampai ${sebut(sampai)}` : `sampai ${sebut(sampai)}`,
  };
}

async function catatAyat(jid, args, konteksTool) {
  const { label, ...argumen } = args;
  const hasil = await EKSEKUTOR_PERSONAL.lapor_bacaan_by_ayat(argumen, konteksTool);

  if (hasil.butuh_konfirmasi) {
    const mundur = hasil.mundur && !hasil.melebihi_batas;
    setKonteks(jid, 'LOMPAT', { ...args, mundur });
    if (mundur) {
      return `${hasil.posisi_yang_dilaporkan} ada di belakang posisi khatamanmu (${hasil.posisi_sebelumnya}). Balas:\n\n*1* murajaah (dihitung, posisi khataman tetap)\n*2* pindahkan khataman ke situ\n*3* salah ketik`;
    }
    if (hasil.melebihi_batas) {
      return 'Itu banyak sekali untuk sehari. Balas:\n\n*2* kalau cuma mau pindah posisi ke situ\n*3* kalau salah ketik';
    }
    return `Dari ${hasil.posisi_sebelumnya} ke ${hasil.posisi_yang_dilaporkan} lumayan jauh. Balas:\n\n*1* semua itu sudah kubaca\n*2* cuma pindah posisi\n*3* salah ketik`;
  }
  if (!hasil.sukses) return null; // biar AI yang menjelaskan

  hapusKonteks(jid);
  if (hasil.hanya_pindah) {
    return `Posisi dipindah ke ${hasil.posisi_baru} ✅\n\nKeliru? Balas *batal*.`;
  }
  if (hasil.murajaah) {
    return [
      hasil.bacaan_bertambah ? `Murajaah tercatat ✅ ${label}` : 'Murajaah itu sudah tercatat hari ini 👍',
      barisTarget(hasil.persen_target_hari_ini),
      'Posisi khatamanmu tetap. Keliru? Balas *batal*.',
    ].filter(Boolean).join('\n\n');
  }
  if (hasil.untuk_kemarin) {
    const persen = hasil.persen_target_hari_itu;
    return [
      hasil.bacaan_bertambah ? `Tercatat untuk kemarin ✅ ${label}` : 'Itu sudah pernah tercatat 👍',
      persen === null || persen === undefined ? null : `Target kemarin ${Math.min(persen, 100)}%.`,
      'Keliru? Balas *batal*.',
    ].filter(Boolean).join('\n\n');
  }
  const bagian = [hasil.bacaan_bertambah ? `Tercatat ✅ ${label}` : `${label} sudah pernah tercatat, jadi nggak dihitung dua kali 👍`];
  const target = barisTarget(hasil.persen_target_hari_ini);
  if (target) bagian.push(target);
  if (hasil.pencapaian) bagian.push(hasil.pencapaian);
  const streak = hasil.bacaan_bertambah ? barisStreak(jid) : null;
  if (streak) bagian.push(streak);
  if (hasil.kartu_berikutnya_melanjutkan_kartu_ini) bagian.push('Kalau balas *lanjut*, Dawam kirim sisa bagian itu dulu.');
  bagian.push('Keliru? Balas *batal*.');
  return bagian.join('\n\n');
}

// "ingetin lagi jam 8 malam" / "nanti ingatkan habis isya" -> argumen jadwal.hitungWaktuTunda, atau null.
const POLA_TUNDA = /^(?:nanti )?(?:ingetin|ingatin|ingatkan|ingetkan)(?: (?:aku|saya|gue))?(?: lagi)?(?: nanti)? (?:(?:jam|pukul) (\d{1,2})(?:[.: ](\d{2}))?(?: (pagi|siang|sore|malam))?|(?:habis|abis|setelah|sesudah|bada|ba da) (subuh|dzuhur|zuhur|duhur|ashar|asar|maghrib|magrib|isya|isha))$/;
const NAMA_WAKTU = { zuhur: 'dzuhur', duhur: 'dzuhur', asar: 'ashar', magrib: 'maghrib', isha: 'isya' };

function bacaTunda(teks) {
  const polos = String(teks).toLowerCase().replace(/[’']/g, ' ').replace(/[^a-z0-9.: ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/( (ya+|dong|deh|wam|dawam|min|kak))+$/, '');
  const m = polos.match(POLA_TUNDA);
  if (!m) return null;
  if (m[4]) return { setelah: NAMA_WAKTU[m[4]] || m[4] };
  return { jam: Number(m[1]), menit: Number(m[2] || 0), periode: m[3] || null };
}

const TEKS_PRIVASI = `Yang disimpan Dawam 🔒

Nama, domisili, jenis kelamin, pengaturan (termasuk mode halangan), catatan bacaan, dan percakapanmu dengan Dawam. Pengelola Dawam bisa melihatnya, dan pesan yang butuh jawaban AI diproses oleh layanan AI pihak ketiga.

Di grup hanya progres tilawah yang tampil, dan bisa kamu sembunyikan ("jangan tampilkan namaku di rekap").

Mau menghapus semuanya? Ketik *hapus dataku*.`;

// Privasi dan hapus data; berlaku juga untuk user yang sudah berhenti. null = bukan soal ini.
function jawabPrivasi(jid, teksAsli) {
  const t = rapikan(teksAsli);
  if (/^(privasi|kebijakan privasi)$/.test(t)) return TEKS_PRIVASI;
  if (/^hapus (semua )?data(ku| ku| saya| aku)?$/.test(t)) {
    setKonteks(jid, 'HAPUS');
    return 'Ini akan menghapus *semua* datamu: catatan bacaan, pengaturan, dan percakapan. Tidak bisa dikembalikan.\n\nKalau yakin, balas *HAPUS SEMUA*. Balasan lain berarti batal.';
  }
  if (getKonteks(jid)?.jenis !== 'HAPUS') return null;
  hapusKonteks(jid);
  if (t !== 'hapus semua') return t === 'batal' ? 'Oke, tidak jadi dihapus. Datamu aman.' : null;
  db.hapusDataUser(jid);
  return 'Datamu sudah dihapus. Salinan cadangan di server masih menyimpannya untuk sementara.\n\nTerima kasih sudah bersama Dawam 🤍 Kalau suatu saat mau mulai lagi, kirim *dawam*.';
}

// deps: { kirimBacaanLanjutan(opsi), kirimTerjemahBacaan(pilihan), kirimAlkahfi() }
// Mengembalikan teks balasan, atau null kalau pesan ini harus ditangani AI.
async function jawabCepat(jid, teksAsli, deps, giliranId) {
  const user = db.getUser(jid);
  if (user.is_active !== 1) return null;

  const t = rapikan(teksAsli);
  if (!t) return null;
  const konteks = getKonteks(jid);
  const konteksTool = { jid, giliranId };

  const tunda = bacaTunda(teksAsli);
  if (tunda) {
    const waktu = jadwal.hitungWaktuTunda(tunda, user.location);
    if (!waktu) return null;
    db.aturPengingatTunda(jid, waktu);
    hapusKonteks(jid);
    return `Siap, Dawam ingetin lagi ${jadwal.sebutWaktu(waktu)} 🤍`;
  }
  if (POLA.suci.test(t) && user.mode_baca_arab_saja === 0) {
    db.setModeArabSaja(jid, true);
    return 'Alhamdulillah 🤍 Mulai sekarang bacaannya kembali pakai mushaf Arab.';
  }
  const mintaKartu = t.match(POLA.mintaKartu);
  if (mintaKartu) return kirimKartu(jid, deps, { paksaKartu: true, ...(mintaKartu[3] ? { sampaiTarget: true } : {}) });

  // "terjemah al fath 1-2" -> terjemah bagian itu, posisi tidak berubah.
  const diminta = String(teksAsli).match(/^\s*(?:mau |minta |kirim(?:kan|in)? )?terjemah(?:an|kan|nya)?\s+(.+)$/i)?.[1];
  const ref = diminta ? parseLaporan(diminta, db.resolveNamaSurat) : null;
  if (ref?.jenis === 'AYAT') {
    const mulai = ref.dari || ref.sampai;
    const hasil = await deps.kirimTerjemahBacaan({ surat: mulai.surat, ayat: mulai.ayat, sampai: ref.dari ? ref.sampai.ayat : null });
    hapusKonteks(jid);
    return hasil.sukses ? `Terjemah ${hasil.surat_ayat} sudah terkirim ✅` : null;
  }

  if (POLA.menu.test(t)) return TEKS_MENU;
  if (POLA.rekap.test(t)) return progres.rekapPribadi(jid);

  if (konteks?.jenis === 'LOMPAT') {
    const { mundur, ...tertunda } = konteks.data; // argumen laporan yang belum dicatat
    const dikonfirmasi = { ...konteksTool, sudahDikonfirmasi: true };
    if (mundur) {
      if (/^(1|murajaah|murojaah)$/.test(t)) return catatAyat(jid, { ...tertunda, murajaah: true }, konteksTool);
      if (/^(2|pindah|pindah posisi)$/.test(t)) {
        // Dengan titik mulai, rentangnya ikut dihitung; tanpa itu hanya posisinya yang pindah.
        return tertunda.dari_nama_surat
          ? catatAyat(jid, tertunda, dikonfirmasi)
          : catatAyat(jid, { ...tertunda, hanya_pindah_posisi: true }, konteksTool);
      }
    } else {
      if (/^(1|dibaca|semua|ya+|iya+|betul|benar|bener)$/.test(t)) return catatAyat(jid, tertunda, dikonfirmasi);
      if (/^(2|pindah|pindah posisi)$/.test(t)) {
        return catatAyat(jid, { ...tertunda, hanya_pindah_posisi: true }, konteksTool);
      }
    }
    if (/^(3|batal|batalkan|salah|bukan|tidak|gak|ga|nggak)$/.test(t)) {
      hapusKonteks(jid);
      return 'Oke, nggak jadi dicatat. Kirim lagi yang benar kapan saja 👍';
    }
  }

  if (POLA.batal.test(t)) {
    const hasil = db.batalkanBacaanTerakhir(jid);
    hapusKonteks(jid);
    if (hasil.sukses) return `Sudah dibatalkan: ${hasil.label} ↩️\n\nKirim lagi yang benar kapan saja.`;
    return hasil.alasan === 'SUDAH_BERUBAH'
      ? 'Setelah laporan itu sudah ada bacaan lain, jadi nggak bisa dibatalkan otomatis. Sebutkan saja yang benar, nanti Dawam betulkan.'
      : 'Hari ini belum ada laporan yang bisa dibatalkan.';
  }

  if (POLA.kahfi.test(t)) {
    const hasil = await deps.kirimAlkahfi();
    hapusKonteks(jid);
    return hasil.sukses
      ? `Al-Kahfi (${hasil.surat_ayat}) sudah terkirim 🤍\n\nMau lanjut? Balas *kahfi* lagi.`
      : 'Maaf, Al-Kahfi gagal terkirim. Coba lagi sebentar ya 🙏';
  }

  const modeMushaf = user.bentuk_bacaan === 'reminder';
  const jumlah = Number(t.match(POLA.jumlah)?.[1]);
  const adaKonteks = konteks?.jenis === 'KARTU' || konteks?.jenis === 'TAWARAN';

  if (!modeMushaf) {
    if (jumlah >= 1 && jumlah <= db.MAKS_KARTU_SEKALI_KIRIM) return kirimKartu(jid, deps, { jumlah });
    if (POLA.sampaiTarget.test(t) && (adaKonteks || /^(lanjut|kirim) /.test(t))) return kirimKartu(jid, deps, { sampaiTarget: true });
    if (konteks?.jenis === 'KARTU' && t === '1') return kirimKartu(jid, deps);
  }
  if (POLA.lanjut.test(t) || (adaKonteks && POLA.setuju.test(t))) {
    if (modeMushaf) {
      hapusKonteks(jid);
      return teksLanjutMushaf(jid);
    }
    return kirimKartu(jid, deps);
  }
  if (konteks?.jenis === 'KARTU' && (t === '2' || POLA.terjemah.test(t))) {
    const hasil = await deps.kirimTerjemahBacaan();
    return hasil.sukses
      ? `Terjemah ${hasil.surat_ayat} sudah terkirim ✅\n\nBalas *1* lanjut, *3* cukup`
      : 'Maaf, terjemahnya gagal terkirim. Coba lagi sebentar ya 🙏';
  }
  if (konteks?.jenis === 'KARTU' && (t === '3' || POLA.cukup.test(t))) {
    hapusKonteks(jid);
    return teksCukup(jid);
  }
  if (adaKonteks && POLA.nanti.test(t)) {
    hapusKonteks(jid);
    return 'Siap, santai aja 🤍 Kalau sudah sempat, balas *lanjut*.';
  }

  const tidakAdaPertanyaan = (!konteks || konteks.jenis === 'KARTU') && !db.pesanDawamTerakhir(jid).includes('?');
  if (tidakAdaPertanyaan) {
    if (POLA.terimaKasih.test(t)) return 'Sama-sama 🤍';
    if (POLA.aamiin.test(t)) return 'Aamiin 🤍';
    if (POLA.penutup.test(t)) return 'Siap 🤍';
  }

  const laporan = parseLaporan(teksAsli, db.resolveNamaSurat);
  if (!laporan || menjawabPosisi(jid, teksAsli)) return null;
  if (laporan.jenis === 'HALAMAN') {
    const hasil = await EKSEKUTOR_PERSONAL.lapor_bacaan_manual({ jumlah_halaman: laporan.jumlah, tanggal_relatif: laporan.tanggal }, konteksTool);
    if (!hasil.sukses) return null;
    hapusKonteks(jid);
    if (hasil.untuk_kemarin) return `Tercatat untuk kemarin ✅ ${laporan.jumlah} halaman\n\nKeliru? Balas *batal*.`;
    const target = barisTarget(hasil.persen_target_hari_ini);
    return [`Tercatat ✅ ${laporan.jumlah} halaman`, target, barisStreak(jid), 'Keliru? Balas *batal*.'].filter(Boolean).join('\n\n');
  }
  const args = argumenLaporan(laporan);
  if (!args) return null;
  return catatAyat(jid, {
    ...args,
    ...(laporan.murajaah ? { murajaah: true } : {}),
    ...(laporan.tanggal ? { tanggal_relatif: laporan.tanggal } : {}),
  }, konteksTool);
}

module.exports = { jawabCepat, jawabPrivasi, setKonteks, hapusKonteks, getKonteks, rapikan, TEKS_MENU };
