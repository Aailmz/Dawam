// Pencocokan nama surat. Jalankan: node --test test/surat.test.js (DB in-memory)
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db');

// [surat_mulai, ayat_mulai, surat_selesai, ayat_selesai], berurutan seperti mushaf.
// An-Nashr sengaja sebelum An-Nas, dan Ash-Shaffat sebelum Ash-Shaff.
const KARTU = [
  ['Al-Baqarah', 1, 'Al-Baqarah', 5],
  ["Ali 'Imran", 1, "Ali 'Imran", 3],
  ["Ali 'Imran", 44, "Ali 'Imran", 45],
  ["An-Nisa'", 9, "An-Nisa'", 10],
  ["Al-Ma'idah", 1, "Al-Ma'idah", 3],
  ["Al-An'am", 2, "Al-An'am", 5],
  ['Al-Kahf', 1, 'Al-Kahf', 4],
  ['Yasin', 1, 'Yasin', 12],
  ['Ash-Shaffat', 1, 'Ash-Shaffat', 8],
  ['Ash-Shaff', 1, 'Ash-Shaff', 5],
  ['An-Nashr', 1, 'An-Nashr', 3],
  ['Al-Falaq', 1, 'An-Nas', 2],
  ['An-Nas', 3, 'An-Nas', 6],
];

KARTU.forEach(([sm, am, ss, as], i) => {
  db.insertBacaan({
    kode: String(i + 1),
    urutan: i + 1,
    halaman: i + 1,
    bagian: 'a',
    juz: 1,
    surat_ayat: sm === ss ? `${sm} ${am}-${as}` : `${sm} ${am} - ${ss} ${as}`,
    surat_mulai: sm,
    ayat_mulai: am,
    surat_selesai: ss,
    ayat_selesai: as,
    ayat_terpotong: 0,
  });
});

const urutan = (nama, ayat) => db.cariBacaanBySuratDanAyat(nama, ayat)?.urutan ?? null;

test('ejaan berbeda tetap menemukan kartu yang benar', () => {
  for (const nama of ["Ali 'Imran", 'Ali Imran', 'ali-imran', 'ALIIMRAN', 'Ali ‘Imran', 'Imran', 'Al Imran', 'surat Ali Imran', 'QS. Ali Imron']) {
    assert.equal(urutan(nama, 45), 3, nama);
  }
  assert.equal(urutan('Al Baqarah', 5), 1);
  assert.equal(urutan('albaqarah', 5), 1);
  assert.equal(urutan('Baqarah', 5), 1);
  assert.equal(urutan('An Nisa', 10), 4);
  assert.equal(urutan('Al-Maidah', 3), 5);
  assert.equal(urutan('Al-Anam', 5), 6);
  assert.equal(urutan('Al-Kahfi', 4), 7);
  assert.equal(urutan('Yaasiin', 3), 8);
});

test('nama yang mirip tidak tertukar', () => {
  assert.equal(urutan('An-Nas', 3), 13);
  assert.equal(urutan('an nas', 1), 12); // ujung kartu lintas surat
  assert.equal(urutan('An-Nashr', 3), 11);
  assert.equal(urutan('An-Nasr', 3), 11);
  assert.equal(urutan('Ash-Shaff', 3), 10);
  assert.equal(urutan('Ash-Shaffat', 3), 9);
  assert.equal(db.cariBacaanBySuratLike('An-Nas').urutan, 12);
  assert.equal(db.cariBacaanBySuratLike('Ash-Shaff').urutan, 10);
  assert.equal(db.cariBacaanBySuratLike('ali imran').urutan, 2);
});

test('nama tidak dikenal tidak ditebak', () => {
  assert.equal(db.resolveNamaSurat('xyz'), null);
  assert.equal(db.resolveNamaSurat('Al-Baqrah'), null);
  assert.equal(db.resolveNamaSurat(''), null);
  assert.equal(db.resolveNamaSurat(undefined), null);
  assert.equal(urutan('xyz', 1), null);
});

test('kartu dituntaskan memakai pencocokan yang sama', () => {
  const imran = db.getBacaanByUrutan(3);
  assert.equal(db.laporanMenuntaskanKartu(imran, 'Ali Imran', 45), true);
  assert.equal(db.laporanMenuntaskanKartu(imran, 'Ali Imran', 44), false);
  const shaffat = db.getBacaanByUrutan(9);
  assert.equal(db.laporanMenuntaskanKartu(shaffat, 'Ash-Shaff', 8), false);
});
