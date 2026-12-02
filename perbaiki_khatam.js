// Memperbaiki persen khatam user lama yang jelas keliru: posisinya jauh melampaui bacaan yang pernah
// tercatat (dulu melompat / pindah surat tanpa menggeser titik mulai). Hanya titik mulai yang diubah;
// posisi bacaan dan catatan harian tidak disentuh.
//
//   node perbaiki_khatam.js              -> hanya menampilkan
//   node perbaiki_khatam.js --terapkan   -> menerapkan (nilai lama disimpan di tabel events)
const db = require('./db');

function cariYangKeliru() {
  const toleransi = Math.round(db.rataKartuPerJuz()); // kelonggaran satu juz
  return db.getAllUsers()
    .filter((u) => u.is_registered === 1 && u.last_sent_bacaan_id > 0)
    .map((u) => {
      const jarak = db.hitungHalamanDitempuhDenganWrap(u.start_bacaan_id || 0, u.last_sent_bacaan_id);
      const tercatat = db.db
        .prepare('SELECT COALESCE(SUM(jumlah_kartu), 0) AS n FROM log_bacaan_harian WHERE user_jid = ?')
        .get(u.jid).n;
      return { user: u, jarak, tercatat };
    })
    .filter((x) => x.jarak > 2 * x.tercatat + toleransi);
}

function terapkan(daftar) {
  for (const { user, tercatat } of daftar) {
    db.db.transaction(() => {
      db.catatEvent(user.jid, 'KOREKSI_KHATAM', `start_lama=${user.start_bacaan_id || 0}`);
      db.setStartBacaanId(user.jid, db.titikMulaiUntuk(user.last_sent_bacaan_id, tercatat));
    })();
  }
}

if (require.main === module) {
  const daftar = cariYangKeliru();
  if (daftar.length === 0) {
    console.log('Tidak ada persen khatam yang jelas keliru.');
  } else {
    console.table(daftar.map((x) => ({
      nama: x.user.name,
      sekarang: `${db.persenProgresKeseluruhan(x.jarak)}%`,
      menjadi: `${db.persenProgresKeseluruhan(x.tercatat)}%`,
    })));
    if (process.argv.includes('--terapkan')) {
      terapkan(daftar);
      console.log(`Diterapkan ke ${daftar.length} user. Nilai lama ada di tabel events (jenis KOREKSI_KHATAM).`);
    } else {
      console.log('Belum diubah. Jalankan dengan --terapkan kalau angkanya sudah sesuai.');
    }
  }
}

module.exports = { cariYangKeliru, terapkan };
