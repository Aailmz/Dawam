// Ringkasan pemakaian untuk operator (perintah /stats dan kiriman harian). Hanya membaca.
const db = require('./db');
const notifikasi = require('./notifikasi');

const hitung = (sql, ...args) => db.db.prepare(sql).get(...args)?.n || 0;

// Jumlah kejadian dan jumlah user berbeda untuk satu jenis event sejak tanggal WIB tertentu.
function kejadian(jenis, sejak) {
  return db.db
    .prepare(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT user_jid) AS user FROM events
       WHERE jenis = ? AND date(waktu, '+7 hours') >= ?`
    )
    .get(jenis, sejak);
}

function blok(judul, sejak) {
  const kirim = kejadian('PROAKTIF', sejak);
  const balas = kejadian('BALAS', sejak);
  const tilawah = hitung(
    'SELECT COUNT(DISTINCT user_jid) AS n FROM log_bacaan_harian WHERE tanggal >= ? AND jumlah_kartu > 0', sejak);
  return [
    `*${judul}*`,
    `Tilawah tercatat: ${tilawah} user`,
    `Pesan harian: ${kirim.n} ke ${kirim.user} user`,
    `User yang chat: ${balas.user} (${balas.n} pesan)`,
    `Pamit: ${kejadian('PAMIT', sejak).n} · Berhenti: ${kejadian('BERHENTI', sejak).n}`,
    `Gagal: kirim ${kejadian('KIRIM_GAGAL', sejak).n}, kartu ${kejadian('KARTU_GAGAL', sejak).n}, AI ${kejadian('AI_GAGAL', sejak).n}`,
  ].join('\n');
}

function susunStatistik() {
  const users = db.getAllUsers().filter((u) => u.is_registered === 1);
  const aktif = users.filter((u) => u.is_active === 1);
  const tingkat = { AKTIF: 0, MULAI_DIAM: 0, DIAM: 0, TIDUR: 0 };
  for (const u of aktif) tingkat[notifikasi.tingkatUser(db.hitungHariDiam(u))]++;

  const bagian = [
    '📈 *Statistik Dawam*',
    [
      `User: ${users.length} terdaftar, ${aktif.length} aktif, ${users.length - aktif.length} berhenti`,
      `Keaktifan: ${tingkat.AKTIF} aktif, ${tingkat.MULAI_DIAM} mulai diam, ${tingkat.DIAM} diam, ${tingkat.TIDUR} tidur`,
    ].join('\n'),
    blok('Hari ini', db.tanggalHariIniISO()),
    blok('7 hari terakhir', db.tanggalMundurISO(6)),
  ];

  const usul = db.db
    .prepare(
      `SELECT m.jenis, m.isi, u.name FROM masukan_user m LEFT JOIN users u ON u.jid = m.user_jid
       WHERE date(m.waktu, '+7 hours') >= ? ORDER BY m.id DESC LIMIT 5`
    )
    .all(db.tanggalMundurISO(6));
  if (usul.length) {
    bagian.push(['*Masukan user (7 hari, maks. 5)*', ...usul.map((m) => `• ${m.name || 'Tanpa nama'} (${m.jenis}): ${String(m.isi).slice(0, 150)}`)].join('\n'));
  }
  return bagian.join('\n\n');
}

module.exports = { susunStatistik };
