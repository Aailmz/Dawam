// Persen khatam hanya naik sebanyak bacaan yang dikreditkan, dan target bebas "1 juz per N hari".
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { EKSEKUTOR_PERSONAL } = require('../tools');
const { saranTarget } = require('../progres');
const { cariYangKeliru, terapkan } = require('../perbaiki_khatam');
const { JUMLAH_AYAT } = require('../surat');

let urutan = 0;
db.db.transaction(() => {
  for (const [surat, jumlah] of JUMLAH_AYAT) {
    const potong = Math.min(10, jumlah);
    for (let i = 0; i < potong; i++) {
      const awal = Math.floor((jumlah * i) / potong) + 1;
      const akhir = Math.floor((jumlah * (i + 1)) / potong);
      urutan++;
      db.insertBacaan({ kode: String(urutan), urutan, halaman: urutan, bagian: 'a', juz: Math.min(30, Math.ceil(urutan / 36)), surat_ayat: `${surat} ${awal}-${akhir}`, surat_mulai: surat, ayat_mulai: awal, surat_selesai: surat, ayat_selesai: akhir, ayat_terpotong: 0 });
    }
  }
})();

const total = db.getUrutanMax();
const kartu = (surat, ayat) => db.cariBacaanBySuratDanAyat(surat, ayat).urutan;
const jarak = (jid) => {
  const u = db.getUser(jid);
  return db.hitungHalamanDitempuhDenganWrap(u.start_bacaan_id || 0, u.last_sent_bacaan_id);
};
function buatUser(jid, f = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, { name: 'Tes', gender: 'L', target_juz_per_hari: '1', ...f });
  db.setUserState(jid, 'IDLE');
}
let giliran = 0;
const lapor = (jid, args) => EKSEKUTOR_PERSONAL.lapor_bacaan_by_ayat(args, { jid, giliranId: ++giliran, sudahDikonfirmasi: true });

test('titik mulai selalu menghasilkan jarak yang diminta, juga saat melewati ujung mushaf', () => {
  for (const [posisi, d] of [[100, 40], [5, 40], [total, 0], [1, 1], [50, 50]]) {
    assert.equal(db.hitungHalamanDitempuhDenganWrap(db.titikMulaiUntuk(posisi, d), posisi), d, `${posisi}/${d}`);
  }
});

test('mulai di tengah mushaf: laporan pertama tidak dianggap sudah membaca semua sebelumnya', async () => {
  const jid = 'a@s.whatsapp.net';
  buatUser(jid);
  assert.equal((await lapor(jid, { nama_surat: 'Muhammad', nomor_ayat: 38 })).sukses, true);
  assert.equal(jarak(jid), 1);
  await lapor(jid, { nama_surat: 'Al-Fath', nomor_ayat: 29 });
  assert.equal(jarak(jid), 11, 'bacaan berurutan tetap bertambah');
});

test('melompat dengan rentang menambah sebanyak rentangnya; pindah posisi tidak menambah', async () => {
  const jid = 'b@s.whatsapp.net';
  buatUser(jid);
  await lapor(jid, { nama_surat: 'Al-Baqarah', nomor_ayat: 25 });
  const awal = jarak(jid);
  await lapor(jid, { nama_surat: 'Yasin', nomor_ayat: 83, dari_nama_surat: 'Yasin', dari_nomor_ayat: 1 });
  assert.equal(jarak(jid), awal + 10);
  await lapor(jid, { nama_surat: 'Al-Mulk', nomor_ayat: 1, hanya_pindah_posisi: true });
  assert.equal(jarak(jid), awal + 10);
  await lapor(jid, { nama_surat: 'Al-Baqarah', nomor_ayat: 25, hanya_pindah_posisi: true }); // mundur
  assert.equal(jarak(jid), awal + 10);
  assert.ok(db.hitungSisaProgressUser(jid).persen_progres_keseluruhan < 5);
});

test('skrip perbaikan hanya menyentuh yang jelas keliru, dan hanya titik mulainya', () => {
  const keliru = 'c@s.whatsapp.net';
  const wajar = 'd@s.whatsapp.net';
  for (const [jid, posisi, tercatat] of [[keliru, kartu('Muhammad', 38), 30], [wajar, 200, 150]]) {
    buatUser(jid);
    db.updateLastSentBacaanId(jid, posisi);
    db.catatLogBacaanHarian(jid, db.tanggalHariIniISO(), posisi, 'x', null, tercatat);
  }
  const daftar = cariYangKeliru().filter((x) => [keliru, wajar].includes(x.user.jid));
  assert.deepEqual(daftar.map((x) => x.user.jid), [keliru]);
  terapkan(daftar);
  assert.equal(jarak(keliru), 30);
  assert.equal(db.getUser(keliru).last_sent_bacaan_id, kartu('Muhammad', 38));
  assert.equal(jarak(wajar), 200);
  assert.ok(db.db.prepare("SELECT 1 FROM events WHERE user_jid = ? AND jenis = 'KOREKSI_KHATAM'").get(keliru));
});

test('target bebas 1 juz per N hari', async () => {
  const jid = 'e@s.whatsapp.net';
  buatUser(jid, { target_juz_per_hari: '3' });
  await EKSEKUTOR_PERSONAL.update_preferensi_user({ target_juz_per_hari: '2' }, { jid });
  assert.equal(db.getUser(jid).target_juz_per_hari, '2');
  db.setTanggalMulaiBaca(jid, db.tanggalMundurISO(1));
  const s = db.hitungSisaProgressUser(jid);
  assert.equal(s.ada_target, true);
  assert.equal(s.kartu_target_hari_ini, Math.round(db.rataKartuPerJuz() / 2));
  for (const sah of ['1', '7', '60']) assert.equal(db.isTargetValid(sah), true, sah);
  for (const salah of ['0', '61', '2.5', 'dua', '', null]) assert.equal(db.isTargetValid(salah), false, String(salah));
  assert.equal(db.hitungTargetHarian('60'), 1);

  db.setTanggalMulaiBaca(jid, db.tanggalMundurISO(10));
  for (const i of [0, 1, 2]) db.catatLogBacaanHarian(jid, db.tanggalMundurISO(i), 1, 'x', null, 1);
  assert.match(saranTarget(jid), /1 juz per 3 hari/);
});
