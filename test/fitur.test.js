// Laporan susulan, terjemah pilihan, pengingat sekali, mode haid, balasan penutup, dan usul user.
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const n = require('../notifikasi');
const jadwal = require('../jadwal');
const router = require('../router');
const { EKSEKUTOR_PERSONAL, EKSEKUTOR_GRUP } = require('../tools');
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
const kemarin = () => db.tanggalMundurISO(1);
const kartu = (surat, ayat) => db.cariBacaanBySuratDanAyat(surat, ayat).urutan;
const log = (jid, tanggal) => db.getLogBacaanHarianByTanggal(jid, tanggal)?.jumlah_kartu ?? null;
function buatUser(jid, f = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, { name: 'Tes', gender: 'P', target_juz_per_hari: '3', location: 'Depok', ...f });
  db.setUserState(jid, 'IDLE');
}
let giliran = 0;
function buatDeps(catatan = []) {
  return {
    catatan,
    kirimBacaanLanjutan: async (o) => (catatan.push(['kartu', o || {}]), { sukses: true, surat_ayat: 'X 1-5' }),
    kirimTerjemahBacaan: async (p) => (catatan.push(['terjemah', p || null]), { sukses: true, surat_ayat: 'X 1-5' }),
    kirimAlkahfi: async () => ({ sukses: true, surat_ayat: 'Al-Kahf 1' }),
  };
}
const jawab = (jid, teks, deps = buatDeps()) => router.jawabCepat(jid, teks, deps, ++giliran);

test('laporan kemarin masuk ke tanggal kemarin dan bisa dibatalkan', async () => {
  const jid = 'k1@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, kartu('Al-Mulk', 1) - 1);
  assert.match(await jawab(jid, 'kemarin baca al mulk 1-30'), /Tercatat untuk kemarin/);
  assert.equal(log(jid, kemarin()), 10);
  assert.equal(log(jid, hari()), null);
  assert.equal(db.getUser(jid).tanggal_terakhir_baca, kemarin());
  assert.match(await jawab(jid, '6 halaman kemarin'), /untuk kemarin/);
  assert.ok(log(jid, kemarin()) > 10);
  assert.equal(log(jid, hari()), null);
  await jawab(jid, 'batal');
  assert.equal(log(jid, kemarin()), 10);
});

test('laporan kemarin yang letaknya di belakang posisi tidak menggeser posisi', async () => {
  const jid = 'k2@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, kartu('Al-Qalam', 52));
  const awal = db.getUser(jid).last_sent_bacaan_id;
  const hasil = await EKSEKUTOR_PERSONAL.lapor_bacaan_by_ayat(
    { nama_surat: 'Al-Mulk', nomor_ayat: 30, tanggal_relatif: 'kemarin' }, { jid, giliranId: 1 });
  assert.equal(hasil.sukses, true);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, awal);
  assert.equal(log(jid, kemarin()), 10);
});

test('pengingat sekali: jam terdekat di masa depan, atau sesudah waktu sholat', async () => {
  const siang = new Date('2026-12-02T13:00:00+07:00');
  const jam = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
  assert.match(jam(jadwal.hitungWaktuTunda({ jam: 8 }, 'Depok', siang)), /^02.*20:00$/);
  assert.match(jam(jadwal.hitungWaktuTunda({ jam: 8, periode: 'pagi' }, 'Depok', siang)), /^03.*08:00$/);
  assert.match(jam(jadwal.hitungWaktuTunda({ setelah: 'isya' }, 'Depok', siang)), /^02.*19:/);
  assert.equal(jadwal.hitungWaktuTunda({ jam: 30 }, 'Depok', siang), null);

  const jid = 't1@s.whatsapp.net';
  buatUser(jid);
  assert.match(await jawab(jid, 'ingetin lagi jam 8 malam ya'), /ingetin lagi (besok )?jam 20\.00/);
  assert.match(await jawab(jid, 'nanti ingatkan habis isya'), /ingetin lagi/);
  assert.equal(await jawab(jid, 'ingatkan habis maghrib saja'), null, 'ubah jadwal harian -> AI');
  const besok = new Date(Date.now() + 2 * 86400000);
  assert.equal(db.getPengingatJatuhTempo(new Date()).length, 0);
  assert.equal(db.getPengingatJatuhTempo(besok).length, 0, 'yang terlewat lebih dari sejam tidak dikirim');
  db.aturPengingatTunda(jid, new Date(Date.now() - 60000));
  assert.equal(db.getPengingatJatuhTempo(new Date()).length, 1);
  db.tandaiPengingatTerkirim(jid);
  assert.equal(db.getPengingatJatuhTempo(new Date()).length, 0);
});

test('mode haid: ditanya setelah 7 hari, "sudah suci" mematikannya', async () => {
  const jid = 'h1@s.whatsapp.net';
  buatUser(jid);
  const batas = db.tanggalMundurISO(7);
  db.setModeArabSaja(jid, false);
  assert.equal(n.perluTanyaSuci(db.getUser(jid), batas), false, 'baru dinyalakan');
  db.db.prepare('UPDATE users SET haid_mulai = ? WHERE jid = ?').run(db.tanggalMundurISO(8), jid);
  assert.equal(n.perluTanyaSuci(db.getUser(jid), batas), true);
  db.tandaiDitanyaSuci(jid);
  assert.equal(n.perluTanyaSuci(db.getUser(jid), batas), false, 'tidak ditanya lagi dalam 7 hari');
  assert.match(await jawab(jid, 'Alhamdulillah'.slice(0, 0) + 'sudah suci'), /mushaf Arab/);
  assert.equal(db.getUser(jid).mode_baca_arab_saja, 1);
});

test('terjemah pilihan dan minta kartu di mode mushaf', async () => {
  const jid = 'tj@s.whatsapp.net';
  buatUser(jid);
  db.updateUserFields(jid, { bentuk_bacaan: 'reminder' });
  const deps = buatDeps();
  assert.match(await jawab(jid, 'Kirimkan terjemahan surat Al-Fath ayat 1-2', deps), /Terjemah/);
  await jawab(jid, 'terjemah al mulk 5', deps);
  await jawab(jid, 'Kirimin kartunya buat nutup target', deps).catch(() => {});
  await jawab(jid, 'minta kartu', deps);
  assert.deepEqual(deps.catatan[0], ['terjemah', { surat: 'Al-Fath', ayat: 1, sampai: 2 }]);
  assert.deepEqual(deps.catatan[1], ['terjemah', { surat: 'Al-Mulk', ayat: 5, sampai: null }]);
  assert.deepEqual(deps.catatan.at(-1), ['kartu', { paksaKartu: true }]);
});

test('balasan penutup tanpa AI, kecuali Dawam sedang bertanya', async () => {
  const jid = 'o1@s.whatsapp.net';
  buatUser(jid);
  assert.equal(await jawab(jid, 'makasih'), 'Sama-sama 🤍');
  assert.equal(await jawab(jid, 'Aamiin Allahumma Aamiin'), 'Aamiin 🤍');
  assert.equal(await jawab(jid, 'oke'), 'Siap 🤍');
  db.simpanChatHistory(jid, 'assistant', 'Mau Dawam kirim sekarang?');
  assert.equal(await jawab(jid, 'oke'), null);
});

test('konteks jawaban cepat tersimpan di database', () => {
  router.setKonteks('x@s.whatsapp.net', 'KARTU');
  assert.equal(db.db.prepare('SELECT jenis FROM konteks_chat WHERE user_jid = ?').get('x@s.whatsapp.net').jenis, 'KARTU');
  router.hapusKonteks('x@s.whatsapp.net');
  assert.equal(router.getKonteks('x@s.whatsapp.net'), null);
});

test('usul user tersimpan; tag grup hanya untuk admin', async () => {
  const jid = 'u1@s.whatsapp.net';
  buatUser(jid);
  assert.equal((await EKSEKUTOR_PERSONAL.catat_masukan_user({ jenis: 'usul', isi: 'tambah mode gelap' }, { jid })).sukses, true);
  assert.equal(db.db.prepare('SELECT COUNT(*) c FROM masukan_user WHERE user_jid = ?').get(jid).c, 1);
  const tag = await EKSEKUTOR_GRUP.tag_anggota_grup(
    { kriteria: 'belum_baca_hari_ini', pesan_pembuka: 'yuk' }, { groupJid: 'g-admin@g.us', apakahAdmin: async () => false });
  assert.equal(tag.sukses, false);
  assert.match(tag.pesan, /admin/);
});
