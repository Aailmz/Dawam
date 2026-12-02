// Waktu sholat per domisili, hari beruntun, perayaan, rekap pribadi & grup, dan perkiraan khatam.
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const jadwal = require('../jadwal');
const progres = require('../progres');
const rekap = require('../rekap');
const n = require('../notifikasi');
const { EKSEKUTOR_PERSONAL } = require('../tools');
const { JUMLAH_AYAT } = require('../surat');

// 10 kartu per surat (atau satu per ayat untuk surat pendek); juz dibagi rata.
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
const lalu = (i) => db.tanggalMundurISO(i);
function buatUser(jid, f = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, { name: 'Tes', gender: 'P', target_juz_per_hari: '3', location: 'Depok', ...f });
  db.setUserState(jid, 'IDLE');
}
const baca = (jid, mundur, kartu = 5) => db.catatLogBacaanHarian(jid, lalu(mundur), 1, 'x', null, kartu);
const jamWib = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }).format(d);
const menit = (teks) => Number(teks.slice(0, 2)) * 60 + Number(teks.slice(3));

test('waktu sholat mengikuti domisili dan musim', () => {
  const dekat = (d, harap) => assert.ok(Math.abs(menit(jamWib(d)) - menit(harap)) <= 3, `${jamWib(d)} vs ${harap}`);
  const nov = jadwal.waktuSholat('Cimanggis Depok Jawa Barat', '2026-11-30');
  dekat(nov.subuh, '04:05');
  dekat(nov.maghrib, '17:57');
  dekat(jadwal.waktuSholat('Depok', '2027-02-10').subuh, '04:39'); // dulu dipatok 04:05
  dekat(jadwal.waktuSholat('Riau', '2026-11-30').subuh, '04:39');
});

test('teks domisili bebas dikenali; yang tidak dikenali memakai Jakarta', () => {
  const nama = (l) => jadwal.koordinatLokasi(l).nama;
  assert.deepEqual(
    ['Depok', 'Lenteng Agung Jaksel', 'Pasar Rebo, Jakarta Timur', 'Cileungsi', 'Jaktim', 'Riau', 'Bandung'].map(nama),
    ['depok', 'jaksel', 'jakarta', 'cileungsi', 'jaktim', 'riau', 'bandung']);
  for (const l of [null, '', 'Mars']) {
    assert.equal(nama(l), 'jakarta');
    assert.equal(jadwal.koordinatLokasi(l).dikenali, false);
  }
});

test('jendela kirim: tepat waktu sampai 20 menit sesudahnya', () => {
  const t = new Date('2026-11-30T04:05:00+07:00');
  const pada = (m) => jadwal.sudahWaktunya(t, new Date(t.getTime() + m * 60000));
  assert.deepEqual([-1, 0, 19, 20].map(pada), [false, true, true, false]);
  assert.equal(jadwal.sudahWaktunya(t, new Date(t.getTime() - 10 * 60000), -15), true);
});

test('hari beruntun: hari ini belum baca tidak memutus, satu bolong dimaafkan, dua tidak', () => {
  const jid = 's1@s.whatsapp.net';
  buatUser(jid);
  assert.equal(progres.hitungStreak(jid), 0);
  for (const i of [1, 2, 3]) baca(jid, i);
  assert.equal(progres.hitungStreak(jid), 3);
  baca(jid, 0);
  assert.equal(progres.hitungStreak(jid), 4);
  for (const i of [5, 6]) baca(jid, i); // bolong di hari ke-4
  assert.equal(progres.hitungStreak(jid), 6);
  for (const i of [9, 10]) baca(jid, i); // bolong dua hari (7 dan 8)
  assert.equal(progres.hitungStreak(jid), 6);
});

test('hari beruntun: jeda tidak memutus; dua bolong dalam seminggu memutus', () => {
  const jid = 's2@s.whatsapp.net';
  buatUser(jid);
  for (const i of [0, 8, 9]) baca(jid, i);
  assert.equal(progres.hitungStreak(jid), 1);
  db.db.prepare('INSERT INTO jeda_riwayat (user_jid, dari, sampai) VALUES (?, ?, ?)').run(jid, lalu(7), lalu(1));
  assert.equal(progres.hitungStreak(jid), 3);

  const b = 's3@s.whatsapp.net';
  buatUser(b);
  for (const i of [0, 2, 4, 5]) baca(b, i); // bolong 1 dan 3
  assert.equal(progres.hitungStreak(b), 2);
});

test('jeda yang diakhiri tersimpan di riwayat', () => {
  const jid = 's4@s.whatsapp.net';
  buatUser(jid);
  db.setJedaSampai(jid, db.tanggalMajuISO(5));
  db.db.prepare('UPDATE jeda_riwayat SET dari = ? WHERE user_jid = ?').run(lalu(3), jid);
  db.setJedaSampai(jid, null);
  assert.deepEqual(db.getRiwayatJeda(jid), [{ dari: lalu(3), sampai: lalu(1) }]);
});

test('perayaan selesai surat dan juz, tanpa kutipan', async () => {
  const akhirMulk = db.cariBacaanBySuratDanAyat('Al-Mulk', 30).urutan;
  assert.match(progres.teksPencapaian(akhirMulk, 10), /selesai .*surat Al-Mulk/);
  assert.equal(progres.teksPencapaian(akhirMulk - 1, 2), null);
  assert.match(progres.teksPencapaian(36, 36), /juz 1/);
  assert.equal(progres.teksPencapaian(akhirMulk, 0), null);

  const jid = 'a1@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, akhirMulk - 10);
  const hasil = await EKSEKUTOR_PERSONAL.lapor_bacaan_by_ayat({ nama_surat: 'Al-Mulk', nomor_ayat: 30 }, { jid, giliranId: 1 });
  assert.match(hasil.pencapaian, /Al-Mulk/);
  assert.doesNotMatch(hasil.pencapaian, /Allah berfirman|QS\./);
});

test('rekap pribadi: persen saja, saran target sesuai capaian', () => {
  const jid = 'p1@s.whatsapp.net';
  buatUser(jid, { target_juz_per_hari: '1' });
  db.setTanggalMulaiBaca(jid, lalu(10));
  for (const i of [0, 1, 2]) baca(jid, i, 5);
  const teks = progres.rekapPribadi(jid);
  assert.match(teks, /Tilawah 3 dari 7 hari/);
  assert.match(teks, /3 hari beruntun/);
  assert.match(teks, /coba 1 juz per 3 hari/);
  assert.doesNotMatch(teks, /kartu|halaman|null|undefined/);
  for (const i of [0, 1, 2, 3, 4, 5, 6]) db.catatLogBacaanHarian(jid, lalu(i), 1, 'x', null, 150);
  assert.match(progres.saranTarget(jid) || 'tidak ada', /tidak ada/, 'target paling cepat tidak disuruh naik');
});

test('rekap Ahad hanya di sapaan terakhir untuk user aktif', () => {
  const user = { reminder_sholat_aktif: 1, tawaran_tilawah_aktif: 1 };
  const r = (ekstra) => n.rencanaPengingat({ user, slot: 'maghrib', hariDiam: 0, hariMinggu: 0, hariIni: 'x', ...ekstra });
  assert.equal(r({}).rekap, true);
  assert.equal(r({ slot: 'subuh' }).rekap, false);
  assert.equal(r({ hariMinggu: 1 }).rekap, false);
  assert.equal(r({ hariDiam: 4 }).rekap, false);
  assert.match(n.susunPesan(r({}), 'maghrib', { nama: 'A', rekap: 'REKAPKU', streak: 5 }), /REKAPKU/);
});

test('rekap grup: yang belum tilawah tidak disebut namanya; nama bisa disembunyikan; ada target bersama', async () => {
  const grup = '120363000000000009@g.us';
  const [pia, qori, sari, tamu] = ['g1', 'g2', 'g3', 'g4'].map((x) => `${x}@s.whatsapp.net`);
  buatUser(pia, { name: 'Pia' });
  buatUser(qori, { name: 'Qori' });
  buatUser(sari, { name: 'Sari' });
  db.aktifkanGroup(grup);
  for (const j of [pia, qori, sari, tamu]) db.tambahAnggotaGroup(grup, j);
  for (const j of [pia, sari]) {
    db.setTanggalMulaiBaca(j, lalu(1));
    baca(j, 0, 100);
    db.setTanggalTerakhirBaca(j, hari());
  }
  await EKSEKUTOR_PERSONAL.atur_fitur_dawam({ tampil_di_rekap: false }, { jid: sari });

  for (const teks of [rekap.formatRekapHarian(grup), rekap.formatRekapMingguan(grup)]) {
    assert.match(teks, /Pia/);
    assert.doesNotMatch(teks, /Qori|Sari|@|null|undefined/);
    assert.match(teks, /1 teman lain/);
    assert.match(teks, /Khatam bareng 7 hari terakhir: \d+%/);
    assert.match(teks, /1 anggota belum aktivasi/);
  }
  assert.ok(!db.getRekapProgressGroup(grup).some((d) => d.jid === sari));
});

test('perkiraan khatam dan target sebelum Ramadhan', async () => {
  const sekarang = new Date('2026-11-30T12:00:00+07:00');
  const r = progres.ramadhanBerikutnya(sekarang);
  assert.match(db.tanggalISO(r), /^2027-02-(0[6-9]|10)$/);

  const jid = 'k1@s.whatsapp.net';
  buatUser(jid);
  db.setTanggalMulaiBaca(jid, lalu(6));
  for (let i = 0; i < 7; i++) baca(jid, i, 18);
  const hasil = await EKSEKUTOR_PERSONAL.estimasi_khatam({ sebelum: 'ramadhan' }, { jid });
  assert.ok(hasil.perkiraan_selesai_tempo_sekarang);
  assert.ok(hasil.sisa_hari > 0);
  assert.match(hasil.tempo_yang_dibutuhkan, /juz/);
  const kosong = 'k2@s.whatsapp.net';
  buatUser(kosong);
  assert.equal(progres.perkiraanKhatam(kosong).perkiraan_selesai_tempo_sekarang, null);
});
