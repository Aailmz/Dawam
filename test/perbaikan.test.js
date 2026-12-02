// Bug yang ditemukan saat uji ulang, beserta perbaikannya.
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const n = require('../notifikasi');
const router = require('../router');
const { parseLaporan } = require('../parser');
const { susunStatistik } = require('../statistik');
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

const hari = () => db.tanggalHariIniISO();
const kartu = (surat, ayat) => db.cariBacaanBySuratDanAyat(surat, ayat).urutan;
const kredit = (jid) => db.getLogBacaanHarianByTanggal(jid, hari())?.jumlah_kartu ?? null;
function buatUser(jid, f = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, { name: 'Tes', gender: 'P', target_juz_per_hari: '3', location: 'Depok', ...f });
  db.setUserState(jid, 'IDLE');
}
let giliran = 0;
const jawab = (jid, teks) => router.jawabCepat(jid, teks, {}, ++giliran);

test('jeda panjang tidak dipamiti; sesudah jeda hitungan diam mulai dari akhir jeda', () => {
  const user = { reminder_sholat_aktif: 1, tawaran_tilawah_aktif: 1 };
  const r = (jeda) => n.rencanaPengingat({ user, slot: 'subuh', hariDiam: 20, hariMinggu: 2, hariIni: 'x', jeda });
  assert.equal(r(true).kirim, false);
  assert.equal(r(false).pamit, true);

  const jid = 'j1@s.whatsapp.net';
  buatUser(jid);
  db.db.prepare('UPDATE users SET terakhir_interaksi = ? WHERE jid = ?').run(db.tanggalMundurISO(30), jid);
  db.db.prepare('INSERT INTO jeda_riwayat (user_jid, dari, sampai) VALUES (?, ?, ?)').run(jid, db.tanggalMundurISO(29), db.tanggalMundurISO(2));
  assert.equal(db.hitungHariDiam(db.getUser(jid)), 2);
});

test('murajaah: dihitung, posisi khataman tetap, tidak dobel, bisa dibatalkan', async () => {
  const jid = 'm1@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, kartu("Ali 'Imran", 50));
  const posisi = () => db.getUser(jid).last_sent_bacaan_id;
  const awal = posisi();

  assert.equal(parseLaporan('murajaah yasin 1-selesai', db.resolveNamaSurat).murajaah, true);
  assert.match(await jawab(jid, 'Murojaah Al Mulk 1-30'), /Murajaah tercatat/);
  assert.equal(posisi(), awal);
  assert.equal(kredit(jid), 10);
  assert.match(await jawab(jid, "muraja'ah al mulk 1-30"), /sudah tercatat/);
  assert.equal(kredit(jid), 10);
  await jawab(jid, 'batal');
  assert.equal(kredit(jid), null);
});

test('laporan surat di belakang posisi: ditawari murajaah atau pindah', async () => {
  for (const [jid, pilihan, pindah, harapKredit] of [
    ['m2@s.whatsapp.net', '1', false, 10],
    ['m3@s.whatsapp.net', '2', true, 10],
    ['m4@s.whatsapp.net', '3', false, null],
  ]) {
    buatUser(jid);
    db.updateLastSentBacaanId(jid, kartu('Yasin', 83));
    const awal = db.getUser(jid).last_sent_bacaan_id;
    assert.match(await jawab(jid, 'al baqarah 1-286'.replace('286', '25')), /\*1\* murajaah/);
    await jawab(jid, pilihan);
    assert.equal(db.getUser(jid).last_sent_bacaan_id !== awal, pindah, pilihan);
    assert.equal(kredit(jid) === null ? null : kredit(jid) > 0, harapKredit === null ? null : true, pilihan);
  }
});

test('"al baqarah 1" sebagai jawaban "mau mulai dari mana" tidak dicatat sebagai laporan', async () => {
  const jid = 'q1@s.whatsapp.net';
  buatUser(jid);
  db.simpanChatHistory(jid, 'assistant', 'Siap, mau mulai dari surat dan ayat berapa?');
  assert.equal(await jawab(jid, 'al baqarah 1'), null);
  assert.match(await jawab(jid, 'sudah baca al baqarah 20'), /Tercatat/);
});

test('"baru saja chat" dan statistik operator', () => {
  const jid = 'c1@s.whatsapp.net';
  buatUser(jid);
  assert.equal(db.baruSajaChat(jid, 10), false);
  db.simpanChatHistory(jid, 'user', 'halo');
  assert.equal(db.baruSajaChat(jid, 10), true);
  db.catatEvent(jid, 'PROAKTIF', 'subuh|AKTIF|tilawah');
  db.catatEvent(jid, 'BALAS');
  const teks = susunStatistik();
  assert.match(teks, /Statistik Dawam/);
  assert.match(teks, /Pesan harian: 1 ke 1 user/);
  assert.doesNotMatch(teks, /undefined|null|@s\.whatsapp/);
});
