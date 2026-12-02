// Parser laporan, jalur cepat tanpa AI, batal, lompatan, dan ejaan surat. Contoh kalimat diambil dari pola
// percakapan nyata.
process.env.DAWAM_DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const router = require('../router');
const { parseLaporan } = require('../parser');
const { EKSEKUTOR_PERSONAL } = require('../tools');
const { buatPromptPersonal } = require('../prompts');
const { JUMLAH_AYAT } = require('../surat');

// 10 kartu per surat, 114 surat; juz dibagi rata.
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
const baca = (teks) => parseLaporan(teks, db.resolveNamaSurat);
const ringkas = (h) => h && (h.jenis === 'AYAT' ? `${h.dari ? `${h.dari.surat} ${h.dari.ayat} > ` : ''}${h.sampai.surat} ${h.sampai.ayat}` : `${h.jenis} ${h.jumlah || h.juz}`);

test('ejaan surat yang lazim dikenali; yang kurang huruf tetap tidak ditebak', () => {
  const nama = ('Fussilat|Al Mujadilah|As Saff|Ash Shaaf|At Talaq|Al Mudassir|Al Muzammil|Al Infitar|At Tariq|Ad Duha|Al Qadar|At Takasur|Al Asr|' +
    'Al Fatir|As Saffat|Sad|Qaaf|Az Zariyat|At Tur|Al Hasr|Al Qasas|Bani Israil|Al Maaidah|Ali Imraan|An Nisaa|Al Anaam|Al Mukminun|Al Jasiyah|' +
    'Al Ahqof|Al Hujarat|Al Buruuj|Al Ghasiyah|Al Bayinah|Al Fiil|Al Jin|Ar Rohman|Al Baqoroh|At Tagabun|Al Qolam|Nooh|Al Mursalaat|Al Kausar|Al Jumuah').split('|');
  assert.deepEqual(nama.filter((n) => !db.resolveNamaSurat(n)), []);
  assert.equal(db.resolveNamaSurat('As Saff'), 'Ash-Shaff');
  assert.equal(db.resolveNamaSurat('As Saffat'), 'Ash-Shaffat');
  assert.equal(db.resolveNamaSurat('At Talaq'), 'Ath-Thalaq');
  for (const salah of ['Al Baqrah', 'xyz', 'al', 'iya']) assert.equal(db.resolveNamaSurat(salah), null, salah);
  for (const [s] of JUMLAH_AYAT) assert.equal(db.resolveNamaSurat(s), s);
});

test('parser: kalimat laporan nyata', () => {
  const kasus = {
    'Ghafir 11-35': 'Ghafir 11 > Ghafir 35',
    'Al ahqaf 1 - Muhammad 38': 'Al-Ahqaf 1 > Muhammad 38',
    'Al mulk - al haqqah': 'Al-Mulk 1 > Al-Haqqah 52',
    'At thur 1-selesai': 'Ath-Thur 1 > Ath-Thur 49',
    'Aku sudah tilawah  Al Baqarah ayat 282 sampai Ali Imran 45': "Al-Baqarah 282 > Ali 'Imran 45",
    'Al waqiah ayat 1 sampai selesai surat al hadid': "Al-Waqi'ah 1 > Al-Hadid 29",
    'Surat at taghabun sampai akhir surat at tahrim': 'At-Taghabun 1 > At-Tahrim 12',
    'Sudah selesai tilawah.\nQS An Nisa ayat 148 sampai Al Maidah 17': "An-Nisa' 148 > Al-Ma'idah 17",
    'Alhamdulillah, saya sudah selesai tilawah An Nisa  66 sampai 113': "An-Nisa' 66 > An-Nisa' 113",
    'Tadi baca surat an nahl sampai selesai': 'An-Nahl 1 > An-Nahl 128',
    'An Nisa 128': "An-Nisa' 128",
    'Al maidah ayat 71': "Al-Ma'idah 71",
    'aku udah baca sampai Al ghasyiyah 26': 'Al-Ghasyiyah 26',
    'aku sdh sampai al baqarah 197': 'Al-Baqarah 197',
    'Sudah selesai sampai Al Ma’idah ayat 120': "Al-Ma'idah 120",
    '9 halaman': 'HALAMAN 9',
    'Di mushaf saya 7 halaman': 'HALAMAN 7',
    'Juz 27 sudah selesai !!!': 'JUZ 27',
    'Kemarin asy syura- az zukhruf': 'Asy-Syura 1 > Az-Zukhruf 89',
  };
  for (const [teks, harap] of Object.entries(kasus)) assert.equal(ringkas(baca(teks)), harap, teks);
});

test('parser: yang bukan laporan diserahkan ke AI', () => {
  const bukan = [
    'ya', 'lanjut', 'halo', 'al mulk', 'surat ar rahman', 'Mau mulai dari al fatihah 1', 'Kirimkan terjemahan surat Al-Fath ayat 1-2',
    'Terjemah albaqoroh 1-5 mana?', 'belum sampai al baqarah 20', 'itu salah harusnya al baqarah 5',
    'Tadabbur albaqoroh 1-9 ada ga?', 'Lanjutin Al Baqarah ya', 'Ash shaaf dan Al jumuah kehitung juga donk', 'Al-Fatihah 500', 'lanjut 36-60',
    'saya baca 3 halaman tapi lupa suratnya', 'jam 8 aja',
  ];
  for (const teks of bukan) assert.equal(baca(teks), null, teks);
});

// ---- jalur cepat ----
function buatUser(jid, f = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, { name: 'Tes', gender: 'L', target_juz_per_hari: '1', location: 'x', ...f });
  db.setUserState(jid, 'IDLE');
}
function buatDeps(log = []) {
  return {
    log,
    kirimBacaanLanjutan: async (opsi) => (log.push(['kartu', opsi || {}]), { sukses: true, surat_ayat: 'Al-Baqarah 1-5' }),
    kirimTerjemahBacaan: async () => (log.push(['terjemah']), { sukses: true, surat_ayat: 'Al-Baqarah 1-5' }),
    kirimAlkahfi: async () => (log.push(['kahfi']), { sukses: true, surat_ayat: 'Al-Kahf 1-11' }),
  };
}
let giliran = 0;
const jawab = (jid, teks, deps = buatDeps()) => router.jawabCepat(jid, teks, deps, ++giliran);
const kredit = (jid) => db.getLogBacaanHarianByTanggal(jid, hari())?.jumlah_kartu ?? null;

test('lanjut, jumlah, sisa target, dan pilihan 1/2/3', async () => {
  const jid = 'r1@s.whatsapp.net';
  buatUser(jid);
  const deps = buatDeps();
  assert.equal(await jawab(jid, 'ya', deps), null, '"ya" tanpa konteks -> AI');
  assert.equal(await jawab(jid, '1', deps), null);

  assert.match(await jawab(jid, 'Lanjut kartu berikutnya', deps), /\*1\* lanjut/);
  await jawab(jid, 'ya', deps);
  await jawab(jid, '1', deps);
  await jawab(jid, 'Lanjut 5', deps);
  await jawab(jid, 'Lanjut sampai selesai target', deps);
  await jawab(jid, 'sisa', deps);
  assert.deepEqual(deps.log.map((l) => l[1]), [{}, {}, {}, { jumlah: 5 }, { sampaiTarget: true }, { sampaiTarget: true }]);

  assert.match(await jawab(jid, '2', deps), /Terjemah/);
  assert.match(await jawab(jid, '3', deps), /cukup dulu/);
  assert.equal(await jawab(jid, 'ya', deps), null, 'konteks sudah ditutup');
  assert.equal(await jawab(jid, 'lanjut cerita yang tadi', deps), null);
});

test('balasan pengingat: ya / nanti; mode mushaf tidak dikirimi kartu', async () => {
  const jid = 'r2@s.whatsapp.net';
  buatUser(jid);
  router.setKonteks(jid, 'TAWARAN');
  assert.match(await jawab(jid, 'nanti dulu yaa 🙏🏻'), /santai/);
  router.setKonteks(jid, 'TAWARAN');
  const deps = buatDeps();
  await jawab(jid, 'Ya lanjut', deps);
  assert.equal(deps.log.length, 1);

  db.updateUserFields(jid, { bentuk_bacaan: 'reminder' });
  const mushaf = buatDeps();
  assert.match(await jawab(jid, 'lanjut', mushaf), /mushaf/);
  assert.equal(mushaf.log.length, 0);

  db.nonaktifkanUser(jid);
  assert.equal(await jawab(jid, 'lanjut'), null, 'user berhenti -> AI (reaktivasi)');
});

test('menu dan kahfi', async () => {
  const jid = 'r3@s.whatsapp.net';
  buatUser(jid);
  assert.match(await jawab(jid, 'Menu'), /batal/);
  const deps = buatDeps();
  assert.match(await jawab(jid, 'kahfi', deps), /Al-Kahfi/);
  assert.deepEqual(deps.log, [['kahfi']]);
});

test('lapor sekali jalan lalu batal mengembalikan keadaan semula', async () => {
  const jid = 'r4@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, kartu('Al-Mulk', 1) - 1);
  const awal = db.getUser(jid);

  const balasan = await jawab(jid, 'al mulk - al qalam');
  assert.match(balasan, /Tercatat ✅ Al-Mulk 1 sampai Al-Qalam 52/);
  assert.match(balasan, /Target hari ini \d+%|tercapai/);
  assert.doesNotMatch(balasan, /kartu|bener/i);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, kartu('Al-Qalam', 52));
  assert.equal(kredit(jid), 20);

  assert.match(await jawab(jid, 'al mulk - al qalam'), /sudah pernah tercatat/);
  assert.equal(kredit(jid), 20, 'tidak dihitung dobel');

  await jawab(jid, '6 halaman');
  const setelahHalaman = kredit(jid);
  assert.ok(setelahHalaman > 20);
  assert.match(await jawab(jid, 'batal'), /dibatalkan: 6 halaman/);
  assert.equal(kredit(jid), 20);
  assert.match(await jawab(jid, 'batal'), /dibatalkan/);
  assert.equal(kredit(jid), null);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, awal.last_sent_bacaan_id);
  assert.equal(db.getUser(jid).tanggal_terakhir_baca, awal.tanggal_terakhir_baca);
  assert.match(await jawab(jid, 'batal'), /belum ada laporan/);
});

test('batal ditolak kalau sesudah laporan sudah ada bacaan lain', async () => {
  const jid = 'r4b@s.whatsapp.net';
  buatUser(jid);
  await jawab(jid, 'al baqarah 10');
  db.updateLastSentBacaanId(jid, 40);
  assert.match(await jawab(jid, 'batal'), /sudah ada bacaan lain/);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 40);
});

test('lompatan jauh: satu pertanyaan, 1 dicatat / 2 pindah / 3 batal', async () => {
  for (const [jid, pilihan, kreditHarap, pindah] of [
    ['r5@s.whatsapp.net', '1', 60, true],
    ['r6@s.whatsapp.net', '2', null, true],
    ['r7@s.whatsapp.net', '3', null, false],
  ]) {
    buatUser(jid, { target_juz_per_hari: '6' });
    db.updateLastSentBacaanId(jid, 100);
    const tujuan = db.getBacaanByUrutan(160);
    const tanya = await jawab(jid, `${tujuan.surat_mulai} ${tujuan.ayat_selesai}`);
    assert.match(tanya, /\*1\*.*\n\*2\*.*\n\*3\*/s);
    assert.equal(db.getUser(jid).last_sent_bacaan_id, 100, 'belum dicatat');
    await jawab(jid, pilihan);
    assert.equal(db.getUser(jid).last_sent_bacaan_id, pindah ? 160 : 100);
    assert.equal(kredit(jid), kreditHarap);
  }
});

test('melebihi batas harian hanya boleh pindah posisi; putaran baru setelah khatam dihitung maju', async () => {
  const jid = 'r8@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, 1);
  const jauh = db.getBacaanByUrutan(700);
  assert.match(await jawab(jid, `${jauh.surat_mulai} ${jauh.ayat_selesai}`), /banyak sekali/);
  await jawab(jid, '1');
  assert.equal(kredit(jid), null, 'tetap tidak dicatat sebagai bacaan');
  await jawab(jid, '2');
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 700);
  assert.equal(kredit(jid), null);

  const khatam = 'r9@s.whatsapp.net';
  buatUser(khatam);
  db.updateLastSentBacaanId(khatam, db.getUrutanMax());
  assert.match(await jawab(khatam, 'al fatihah 1 - al baqarah 20'), /Tercatat/);
  assert.equal(kredit(khatam), kartu('Al-Baqarah', 20));
});

test('juz selesai dicatat dari awal sampai akhir juz', async () => {
  const jid = 'r10@s.whatsapp.net';
  buatUser(jid);
  assert.match(await jawab(jid, 'juz 2 sudah selesai'), /Tercatat ✅ juz 2/);
  assert.equal(kredit(jid), 36);
});

test('pindah posisi lewat AI butuh konfirmasi kalau sudah ada progres, dan bisa dibatalkan', async () => {
  const jid = 'r11@s.whatsapp.net';
  buatUser(jid);
  db.updateLastSentBacaanId(jid, 50);
  const pindah = (g) => EKSEKUTOR_PERSONAL.set_posisi_bacaan({ nama_surat: 'Yasin' }, { jid, giliranId: g });
  assert.equal((await pindah(1)).butuh_konfirmasi, true);
  assert.equal((await pindah(1)).sukses, false, 'giliran yang sama belum boleh');
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 50);
  assert.equal((await pindah(2)).sukses, true);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, kartu('Yasin', 1) - 1);
  assert.equal((await EKSEKUTOR_PERSONAL.batalkan_laporan_terakhir({}, { jid })).sukses, true);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 50);
});

test('prompt memuat waktu dan data user, tanpa perintah konfirmasi berlapis', () => {
  const prompt = buatPromptPersonal({ name: 'Rina', bentuk_bacaan: 'reminder', target_juz_per_hari: '3' },
    { ringkasan: { posisi: 'Al-Mulk 1-5', juz: 29, persenHariIni: 40, persenKhatam: 12.5, jedaSampai: null } });
  assert.match(prompt, /WAKTU SEKARANG: .*\d{4}.*WIB/);
  assert.match(prompt, /Hijriah: .*H\b|Hijriah: /);
  assert.match(prompt, /Al-Mulk 1-5/);
  assert.match(prompt, /mode teks/);
  assert.match(prompt, /40%/);
  assert.doesNotMatch(prompt, /SELALU konfirmasi dulu ke user rentang/);
});

test('histori agent: pengingat beruntun dipangkas, pesan hari lain diberi tanggal', () => {
  const jid = 'h1@s.whatsapp.net';
  db.simpanChatHistory(jid, 'user', 'halo kemarin');
  db.db.prepare("UPDATE chat_history SET waktu = datetime('now', '-3 days') WHERE chat_jid = ?").run(jid);
  for (let i = 1; i <= 10; i++) db.simpanChatHistory(jid, 'assistant', `pengingat ${i}`);
  db.simpanChatHistory(jid, 'user', 'baru');
  const h = db.getHistoriAgent(jid, 20);
  assert.deepEqual(h.map((m) => m.content.replace(/\(pesan tanggal [\d-]+\)/, '(lama)')),
    ['(lama) halo kemarin', 'pengingat 8', 'pengingat 9', 'pengingat 10', 'baru']);
});
