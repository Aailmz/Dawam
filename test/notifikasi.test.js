// Aturan pesan harian (notifikasi.js), hitungan hari diam, validasi ayat, dan pengaturan jadwal.
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const n = require('../notifikasi');
const db = require('../db');
const { EKSEKUTOR_PERSONAL } = require('../tools');
const { JUMLAH_AYAT } = require('../surat');

const user = (ekstra = {}) => ({ reminder_sholat_aktif: 1, tawaran_tilawah_aktif: 1, tawaran_alkahfi_aktif: 1, ...ekstra });
// Hari: 0 Minggu, 1 Senin, 2 Selasa, 5 Jumat
const rencana = (ekstra = {}) =>
  n.rencanaPengingat({ user: user(), slot: 'subuh', hariDiam: 0, hariMinggu: 2, hariIni: '2026-12-01', ...ekstra });
const slotTerkirim = (ekstra) => n.NAMA_SLOT.filter((slot) => rencana({ ...ekstra, slot }).kirim);

test('tingkat user mengikuti lama diam', () => {
  assert.deepEqual([0, 2, 3, 6, 7, 13, 14, 60].map(n.tingkatUser),
    ['AKTIF', 'AKTIF', 'MULAI_DIAM', 'MULAI_DIAM', 'DIAM', 'DIAM', 'TIDUR', 'TIDUR']);
});

test('aktif: dua kali sehari (default Subuh & Maghrib) atau sesuai pilihan, maksimal dua', () => {
  assert.deepEqual(slotTerkirim({}), ['subuh', 'maghrib']);
  assert.deepEqual(slotTerkirim({ user: user({ slot_pengingat: 'isya' }) }), ['isya']);
  assert.deepEqual(n.bacaSlot('isya, SUBUH, ashar, ngawur'), ['subuh', 'ashar']);
});

test('mulai diam: sekali sehari di jam user biasa aktif; diam: hanya Senin & Kamis', () => {
  assert.deepEqual(slotTerkirim({ hariDiam: 4, jamAktif: [19, 20, 19, 5] }), ['isya']);
  assert.deepEqual(slotTerkirim({ hariDiam: 4 }), ['subuh']);
  assert.deepEqual(slotTerkirim({ hariDiam: 8, hariMinggu: 2 }), []);
  assert.deepEqual(slotTerkirim({ hariDiam: 8, hariMinggu: 1 }), ['subuh']);
  assert.deepEqual(slotTerkirim({ hariDiam: 8, hariMinggu: 4 }), ['subuh']);
});

test('tidur: satu pamit lalu tidak ada apa pun, termasuk yang minta 5 waktu', () => {
  const lima = user({ sholat_lima_waktu: 1 });
  assert.deepEqual(slotTerkirim({ user: lima, hariDiam: 20 }), ['subuh']);
  assert.equal(rencana({ user: lima, hariDiam: 20 }).pamit, true);
  assert.deepEqual(slotTerkirim({ user: { ...lima, pamit_pada: 'x' }, hariDiam: 20 }), []);
});

test('target tercapai / jeda: tidak ada tawaran tilawah', () => {
  assert.equal(rencana({ targetTercapai: true }).tilawah, false);
  assert.equal(rencana({ jeda: true }).tilawah, false);
  assert.equal(rencana({ jeda: true }).sholat, true);
});

test('toggle: shalat mati tidak menyinggung shalat; semuanya mati tidak kirim; 5 waktu hanya kalau diminta', () => {
  const tanpaSholat = rencana({ user: user({ reminder_sholat_aktif: 0, sholat_lima_waktu: 1 }) });
  assert.equal(tanpaSholat.sholat, false);
  assert.doesNotMatch(n.susunPesan(tanpaSholat, 'subuh', { nama: 'A' }), /shalat|Subuh/i);
  assert.deepEqual(slotTerkirim({ user: user({ reminder_sholat_aktif: 0, tawaran_tilawah_aktif: 0 }) }), []);
  assert.deepEqual(slotTerkirim({ user: user({ sholat_lima_waktu: 1 }) }), n.NAMA_SLOT);
  assert.equal(rencana({ user: user({ sholat_lima_waktu: 1 }), slot: 'ashar' }).tilawah, false);
});

test('Jumat: Al-Kahfi digabung di sapaan pertama saja', () => {
  assert.equal(rencana({ hariMinggu: 5 }).kahfi, true);
  assert.equal(rencana({ hariMinggu: 5, slot: 'maghrib' }).kahfi, false);
  assert.equal(rencana({ hariMinggu: 5, user: user({ tawaran_alkahfi_aktif: 0 }) }).kahfi, false);
});

test('isi pesan: persen, mode lapor, tanpa kutipan, tanpa nilai kosong', () => {
  for (const slot of n.NAMA_SLOT) {
    for (let v = 0; v < 3; v++) {
      for (const hariDiam of [0, 4, 8]) {
        const r = rencana({ slot, hariDiam, hariMinggu: 1, user: user({ sholat_lima_waktu: 1 }) });
        const teks = n.susunPesan(r, slot, { nama: 'Rina', posisi: 'Al-Mulk 1-5', modeReminder: v === 1, modeTerjemah: v === 2 }, v);
        assert.doesNotMatch(teks, /undefined|null|QS\.|HR\.|Rasulullah|berfirman|—/);
      }
    }
  }
  const teks = n.susunPesan(rencana(), 'subuh', { nama: 'Rina', persenHariIni: 40 });
  assert.match(teks, /40%.*60%/);
});

test('hari diam: memakai interaksi, bacaan, atau histori; tanpa jejak dianggap baru', () => {
  const jid = '628200000001@s.whatsapp.net';
  db.registerUser(jid);
  assert.equal(db.hitungHariDiam(db.getUser(jid)), 0);
  db.db.prepare("INSERT INTO chat_history (chat_jid, role, content, waktu) VALUES (?, 'assistant', 'x', datetime('now', '-20 days'))").run(jid);
  assert.ok(db.hitungHariDiam(db.getUser(jid)) >= 19, 'tidak pernah membalas dihitung dari pesan pertama');
  db.setTanggalTerakhirBaca(jid, db.tanggalMundurISO(5));
  assert.equal(db.hitungHariDiam(db.getUser(jid)), 5);
  db.catatInteraksi(jid);
  assert.equal(db.hitungHariDiam(db.getUser(jid)), 0);
});

test('ayat yang tidak ada ditolak, ayat terakhir diterima', () => {
  db.insertBacaan({ kode: '001', urutan: 1, halaman: 1, bagian: 'a', juz: 1, surat_ayat: 'Al-Fatihah 1-7', surat_mulai: 'Al-Fatihah', ayat_mulai: 1, surat_selesai: 'Al-Fatihah', ayat_selesai: 7, ayat_terpotong: 0 });
  assert.equal(db.cariBacaanBySuratDanAyat('Al-Fatihah', 7).urutan, 1);
  assert.equal(db.cariBacaanBySuratDanAyat('al fatihah', '3').urutan, 1);
  for (const ayat of [8, 500, 0, -1, 'abc']) assert.equal(db.cariBacaanBySuratDanAyat('Al-Fatihah', ayat), null, String(ayat));
  assert.equal(JUMLAH_AYAT.size, 114);
  assert.equal([...JUMLAH_AYAT.values()].reduce((a, b) => a + b, 0), 6236);
});

test('atur jadwal lewat tool: waktu pilihan, 5 waktu, dan matikan shalat', async () => {
  const jid = '628200000002@s.whatsapp.net';
  db.registerUser(jid);
  const atur = (args) => EKSEKUTOR_PERSONAL.atur_fitur_dawam(args, { jid });

  assert.equal((await atur({ waktu_pengingat: ['maghrib', 'subuh'] })).sukses, true);
  assert.equal(db.getUser(jid).slot_pengingat, 'subuh,maghrib');
  assert.equal((await atur({ waktu_pengingat: ['subuh', 'ashar', 'isya'] })).sukses, false);
  assert.equal(db.getUser(jid).slot_pengingat, 'subuh,maghrib');

  await atur({ sholat_lima_waktu: true });
  assert.equal(db.getUser(jid).sholat_lima_waktu, 1);
  await atur({ reminder_sholat_aktif: false });
  assert.equal(db.getUser(jid).sholat_lima_waktu, 0);
  assert.equal(db.getUser(jid).reminder_sholat_aktif, 0);

  const lihat = await EKSEKUTOR_PERSONAL.get_pengaturan_user({}, { jid });
  assert.match(lihat.teks_pengaturan, /Subuh dan Maghrib/);
});
