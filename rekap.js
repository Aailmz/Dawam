// Teks rekap grup. Prinsip: yang sudah tilawah diapresiasi dengan nama; yang belum hanya dihitung,
// tanpa nama dan tanpa tag. Anggota bisa meminta namanya tidak ditampilkan. Ditutup target bersama.
const db = require('./db');

// Gabungan bacaan semua anggota 7 hari terakhir, dibandingkan satu kali khatam (30 juz).
function barisKhatamBareng(anggotaJids, hariIni) {
  const awal = db.tanggalMundurISO(6);
  let total = 0;
  for (const jid of anggotaJids) {
    for (const log of db.getLogBacaanHarianRange(jid, awal, hariIni)) total += log.jumlah_kartu || 0;
  }
  if (total === 0) return null;
  const persen = Math.round((total / db.countBacaan()) * 100);
  return persen >= 100
    ? `🤝 Khatam bareng 7 hari terakhir: ${persen}%, sudah lebih dari satu kali khatam. Masya Allah!`
    : `🤝 Khatam bareng 7 hari terakhir: ${persen}%`;
}

function anggotaAktif(groupJid) {
  return db.getAnggotaGroup(groupJid)
    .map((jid) => db.getUser(jid))
    .filter((u) => u.is_registered === 1 && u.is_active === 1);
}

const barisBelumAktivasi = (groupJid) => {
  const n = db.getAnggotaGroup(groupJid).filter((jid) => db.getUser(jid).is_registered !== 1).length;
  return n ? `⏳ ${n} anggota belum aktivasi, kirim "dawam" ke chat pribadi ya.` : null;
};

// null kalau belum ada anggota yang aktivasi.
function formatRekapHarian(groupJid) {
  const anggota = anggotaAktif(groupJid);
  if (anggota.length === 0) return null;
  const hariIni = db.tanggalHariIniISO();

  const sudah = [];
  let belum = 0;
  for (const u of anggota) {
    const progres = db.hitungSisaProgressUser(u.jid);
    if (u.tanggal_terakhir_baca !== hariIni) {
      if (!db.sedangJeda(u)) belum++;
      continue;
    }
    if (u.tampil_di_rekap === 0) continue;
    const persen = progres.ada_target ? progres.persen_pace : null;
    const ikon = persen === 100 ? '🎉' : '📖';
    sudah.push(`${ikon} *${u.name || 'Sahabat'}* — ${persen === null || persen === undefined ? 'sudah tilawah' : `${persen}% dari target`}`);
  }

  const bagian = ['📊 *Tilawah Hari Ini*'];
  bagian.push(sudah.length ? sudah.join('\n') : 'Belum ada yang tercatat hari ini, masih ada waktu 🤍');
  if (belum && sudah.length) bagian.push(`🤍 ${belum} teman lain belum tercatat. Semoga dimudahkan.`);
  bagian.push(barisKhatamBareng(anggota.map((u) => u.jid), hariIni), barisBelumAktivasi(groupJid));
  return bagian.filter(Boolean).join('\n\n');
}

function formatRekapMingguan(groupJid) {
  const anggota = anggotaAktif(groupJid);
  if (anggota.length === 0) return null;
  const hariIni = db.tanggalHariIniISO();
  const awal = db.tanggalMundurISO(6);

  const aktif = [];
  let lainnya = 0;
  for (const u of anggota) {
    const hari = db.getLogBacaanHarianRange(u.jid, awal, hariIni).filter((l) => l.jumlah_kartu > 0).length;
    if (hari === 0) {
      lainnya++;
      continue;
    }
    if (u.tampil_di_rekap === 0) continue;
    const persen = db.hitungPersenMingguan(u.jid, awal, hariIni);
    const ikon = hari >= 6 ? '🔥' : hari >= 3 ? '📖' : '🌱';
    // Persen hanya disebut kalau pantas diapresiasi; angka kecil di depan grup terasa mempermalukan.
    const rata = persen >= 50 ? `, rata-rata ${persen}%` : '';
    aktif.push({ hari, teks: `${ikon} *${u.name || 'Sahabat'}* — ${hari}/7 hari${rata}` });
  }
  aktif.sort((a, b) => b.hari - a.hari);

  const bagian = [`📅 *Tilawah Pekan Ini* (${awal} s/d ${hariIni})`];
  bagian.push(aktif.length ? aktif.map((a) => a.teks).join('\n') : 'Pekan ini belum ada yang tercatat. Yuk mulai lagi bareng-bareng 🤍');
  if (lainnya && aktif.length) bagian.push(`🤍 ${lainnya} teman lain belum tercatat pekan ini. Ditunggu kapan saja.`);
  bagian.push(barisKhatamBareng(anggota.map((u) => u.jid), hariIni), barisBelumAktivasi(groupJid));
  return bagian.filter(Boolean).join('\n\n');
}

module.exports = { formatRekapHarian, formatRekapMingguan, barisKhatamBareng };
