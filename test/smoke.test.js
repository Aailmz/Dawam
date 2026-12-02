// Smoke test alur end-to-end: memuat index.js UTUH dengan Baileys, OpenAI, dan cron di-mock, lalu
// mensimulasikan pesan WhatsApp masuk + memicu callback cron. Tidak butuh koneksi / API key.
process.env.DAWAM_DB_PATH = ':memory:';
process.env.AI_API_KEY = 'test';
process.env.AI_BASE_URL = 'http://localhost:1';
process.env.AI_MODEL = 'test-model';
process.env.OPERATOR_NUMBER = '6281199990000';
process.env.DAWAM_JEDA_KIRIM_MS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');

// Timer panjang (tawaran ngaji 10 menit) tidak boleh menahan proses test.
const setTimeoutAsli = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => {
  const t = setTimeoutAsli(fn, ms, ...a);
  if (ms >= 60000 && t.unref) t.unref();
  return t;
};

// ---- Mock: socket WhatsApp ----
const terkirim = []; // { jid, content }
const gagalKirimKe = new Set();
const fakeSock = {
  ev: new EventEmitter(),
  user: { id: '6280000000000:1@s.whatsapp.net', lid: '111111:1@lid' },
  sendMessage: async (jid, content) => {
    if (gagalKirimKe.has(jid)) throw new Error('nomor tidak valid');
    terkirim.push({ jid, content });
    return {};
  },
  readMessages: async () => {},
  sendPresenceUpdate: async () => {},
  groupFetchAllParticipating: async () => ({}),
  groupMetadata: async () => ({ participants: [] }),
  signalRepository: { lidMapping: { getPNForLID: async () => null } },
};

// ---- Mock: AI (diskrip per test) ----
let skripAI = () => ({ content: 'jawaban biasa' });
let sedangBerjalan = 0;
let puncakParalel = 0;
const panggilanAI = []; // salinan messages tiap panggilan

class FakeOpenAI {
  constructor() {
    this.chat = {
      completions: {
        create: async (args) => {
          sedangBerjalan++;
          puncakParalel = Math.max(puncakParalel, sedangBerjalan);
          panggilanAI.push({ tools: !!args.tools, namaTool: (args.tools || []).map((t) => t.function.name), messages: args.messages.map((m) => ({ ...m })) });
          try {
            await new Promise((r) => setTimeoutAsli(r, 15));
            const sistem = String(args.messages[0]?.content || '');
            let hasil = skripAI(args);
            if (hasil === undefined) {
              if (sistem.includes('parser onboarding')) hasil = { content: '{}' };
              else if (!args.tools && /Klasifikasikan jawaban ini/.test(String(args.messages.at(-1)?.content))) hasil = { content: 'TIDAK_JELAS' };
              else hasil = { content: 'jawaban biasa' };
            }
            if (hasil instanceof Error) throw hasil;
            return {
              choices: [
                {
                  message: hasil.tool_calls
                    ? { role: 'assistant', content: null, tool_calls: hasil.tool_calls }
                    : { role: 'assistant', content: hasil.content },
                  finish_reason: 'stop',
                },
              ],
            };
          } finally {
            sedangBerjalan--;
          }
        },
      },
    };
  }
}

const jadwalCron = []; // { expr, fn }
const muatAsli = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@whiskeysockets/baileys') {
    return {
      default: () => fakeSock,
      useMultiFileAuthState: async () => ({ state: {}, saveCreds() {} }),
      DisconnectReason: { loggedOut: 401, restartRequired: 515, connectionReplaced: 440 },
      fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 0], isLatest: true }),
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 0] }),
      Browsers: { ubuntu: (b) => ['Ubuntu', b, '22.04'] },
      normalizeMessageContent: (m) => m,
    };
  }
  if (request === 'openai') return FakeOpenAI;
  if (request === 'qrcode-terminal') return { generate() {} };
  if (request === 'node-cron') return { schedule: (expr, fn) => (jadwalCron.push({ expr, fn }), {}) };
  return muatAsli.call(this, request, ...rest);
};

const db = require('../db');
for (let i = 1; i <= 60; i++) {
  const kahf = i === 20 || i === 21;
  db.insertBacaan({
    kode: String(i).padStart(3, '0'),
    urutan: i,
    halaman: Math.ceil(i / 3),
    bagian: 'a',
    juz: 1,
    surat_ayat: kahf ? `Al-Kahf ${i - 19}-10` : `Surat${i} 1-10`,
    surat_mulai: kahf ? 'Al-Kahf' : `Surat${i}`,
    ayat_mulai: 1,
    surat_selesai: kahf ? 'Al-Kahf' : `Surat${i}`,
    ayat_selesai: 10,
    ayat_terpotong: 0,
  });
}

require('../index.js');
process.stdin.pause();

// ---- Helper ----
let nomorPesan = 0;
function kirimMasuk(jid, teks, ekstra = {}) {
  fakeSock.ev.emit('messages.upsert', {
    type: ekstra.type || 'notify',
    messages: [
      {
        key: { remoteJid: jid, id: `T${++nomorPesan}`, fromMe: false, participant: ekstra.participant },
        message: ekstra.message || { conversation: teks },
      },
    ],
  });
}

async function tungguSampai(kondisi, ms = 8000) {
  const batas = Date.now() + ms;
  while (Date.now() < batas) {
    if (kondisi()) return true;
    await new Promise((r) => setTimeoutAsli(r, 20));
  }
  return false;
}
const diam = (ms = 200) => new Promise((r) => setTimeoutAsli(r, ms));

const jelas = () => {
  terkirim.length = 0;
  panggilanAI.length = 0;
};
const teksKe = (jid) => terkirim.filter((t) => t.jid === jid && t.content.text).map((t) => t.content.text);
const gambarKe = (jid) => terkirim.filter((t) => t.jid === jid && t.content.image);

function buatUserSiap(jid, ekstra = {}) {
  db.registerUser(jid);
  db.updateUserFields(jid, {
    name: 'Rina', location: 'Bandung', gender: 'P', target_juz_per_hari: '12',
    motivasi_personal: 'dekat sama Allah', mulai_surat: 'dari awal', ...ekstra,
  });
  db.setUserState(jid, 'IDLE');
}

function jalankanCron(expr, urutan = 'terakhir') {
  const k = jadwalCron.filter((j) => j.expr === expr);
  assert.ok(k.length > 0, `cron "${expr}" tidak terdaftar`);
  return (urutan === 'pertama' ? k[0] : k[k.length - 1]).fn();
}

// Jalankan pengecekan per menit seolah sekarang baru masuk waktu sholat `slot` (domisili Bandung) hari ini.
async function jalankanSlot(slot) {
  const jadwalSholat = require('../jadwal');
  const waktu = jadwalSholat.waktuSholat('Bandung', db.tanggalHariIniISO())[slot];
  const asli = Date.now;
  Date.now = () => waktu.getTime() + 60000;
  let jalan;
  try {
    jalan = jalankanCron('* * * * *'); // "sekarang" dibaca langsung saat dipanggil
  } finally {
    Date.now = asli; // dipulihkan sebelum pengiriman, supaya masa berlaku lain memakai jam asli
  }
  await jalan;
}

// ========== Koneksi & penyaringan pesan ==========

test('koneksi open: scheduler terdaftar', async () => {
  await diam(100);
  fakeSock.ev.emit('connection.update', { connection: 'open' });
  await diam(100);
  const ekspresi = jadwalCron.map((j) => j.expr);
  for (const e of ['* * * * *', '30 2 * * *', '0 16 * * 5', '0 19 * * *', '0 21 * * *']) {
    assert.ok(ekspresi.includes(e), `cron ${e} harus terdaftar`);
  }
});

test('orang asing, status@broadcast, dan channel diabaikan & tidak membuat baris user', async () => {
  jelas();
  kirimMasuk('628100000001@s.whatsapp.net', 'halo');
  kirimMasuk('status@broadcast', 'halo');
  kirimMasuk('123@newsletter', 'halo');
  await diam(250);
  assert.equal(terkirim.length, 0);
  for (const j of ['628100000001@s.whatsapp.net', 'status@broadcast']) {
    assert.equal(db.getUserIfExists(j), null, j);
  }
});

// ========== Onboarding ==========

test('onboarding: lima pertanyaan, jawaban bernomor tanpa AI, lalu langsung ke langkah pertama', async () => {
  jelas();
  const jid = '628100000003@s.whatsapp.net';
  kirimMasuk(jid, 'dawam');
  assert.ok(await tungguSampai(() => teksKe(jid).length >= 2));
  assert.equal(db.getUser(jid).state, 'ONBOARDING');

  const jawabExtract = (obj) => (args) => (String(args.messages[0].content).includes('parser onboarding') ? { content: JSON.stringify(obj) } : undefined);
  const kirimTunggu = async (teks) => {
    const n = terkirim.length;
    kirimMasuk(jid, teks);
    assert.ok(await tungguSampai(() => terkirim.length > n), teks);
    return teksKe(jid).at(-1);
  };

  skripAI = jawabExtract({});
  assert.match(await kirimTunggu('Mamat'), /Domisili/); // AI tidak menangkap -> jawaban pendek diterima
  assert.equal(db.getUser(jid).name, 'Mamat');
  assert.match(await kirimTunggu('Sleman'), /Akhi/);

  jelas();
  assert.match(await kirimTunggu('akhi'), /tilawah pakai apa/);
  assert.match(await kirimTunggu('2'), /Tempo/);
  assert.equal(panggilanAI.length, 0, 'jawaban bernomor tidak butuh AI');

  skripAI = jawabExtract({ target_juz_per_hari: '6' });
  assert.match(await kirimTunggu('hah apa tuh juz?'), /belum menangkap/);
  assert.ok(!db.getUser(jid).target_juz_per_hari, 'target tidak ditebak dari pertanyaan');

  kirimMasuk(jid, '3');
  assert.ok(await tungguSampai(() => teksKe(jid).some((t) => /surat dan ayatnya/.test(t)), 10000));
  const user = db.getUser(jid);
  assert.equal(user.state, 'IDLE');
  assert.equal(user.target_juz_per_hari, '3');
  assert.equal(user.bentuk_bacaan, 'reminder');
  skripAI = () => undefined;
});

// ========== Agent ==========

test('agent: kartu terkirim, pesan user TIDAK dobel di prompt, posisi bertambah', async () => {
  jelas();
  const jid = '628100000004@s.whatsapp.net';
  buatUserSiap(jid);
  let panggilan = 0;
  skripAI = () => {
    panggilan++;
    if (panggilan === 1) return { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'kirim_bacaan_lanjutan', arguments: '{}' } }] };
    return { content: 'Kartunya sudah terkirim ya, Rina.' };
  };
  kirimMasuk(jid, 'tolong lanjut baca ya');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('Kartunya sudah terkirim ya, Rina.')));
  assert.equal(gambarKe(jid).length, 1);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 1);
  const dobel = panggilanAI[0].messages.filter((m) => m.role === 'user' && m.content === 'tolong lanjut baca ya');
  assert.equal(dobel.length, 1);
  skripAI = () => undefined;
});

test('lanjut setelah lapor ayat di tengah kartu: kartu yang sama dikirim lagi tanpa kredit dobel', async () => {
  jelas();
  const jid = '628100000090@s.whatsapp.net';
  buatUserSiap(jid); // target '12' -> 1 kartu per kirim
  db.updateLastSentBacaanId(jid, 5);
  db.setTanggalMulaiBaca(jid, db.tanggalHariIniISO());
  const jalankan = async (pesan, tool, args, balasan) => {
    let n = 0;
    skripAI = () => (++n === 1
      ? { tool_calls: [{ id: 'c' + n, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }
      : { content: balasan });
    kirimMasuk(jid, pesan);
    assert.ok(await tungguSampai(() => teksKe(jid).includes(balasan)), balasan);
  };
  await jalankan('tadi sampai Surat6 ayat 4', 'lapor_bacaan_by_ayat', { nama_surat: 'Surat6', nomor_ayat: 4 }, 'laporan tercatat');
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 6);
  assert.equal(db.getKartuBelumTuntas(jid), 6);
  const kreditSetelahLapor = db.getLogBacaanHarianByTanggal(jid, db.tanggalHariIniISO()).jumlah_kartu;

  await jalankan('lanjut dong 1', 'kirim_bacaan_lanjutan', {}, 'kartu tadi dikirim lagi');
  assert.deepEqual(gambarKe(jid).map((t) => t.content.caption), ['Surat6 1-10'], 'kartu yang belum tuntas dikirim lagi');
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 6);
  assert.equal(db.getKartuBelumTuntas(jid), null);
  assert.equal(db.getLogBacaanHarianByTanggal(jid, db.tanggalHariIniISO()).jumlah_kartu, kreditSetelahLapor, 'tidak dikredit dobel');

  await jalankan('lanjut dong 2', 'kirim_bacaan_lanjutan', {}, 'kartu berikutnya dikirim');
  assert.deepEqual(gambarKe(jid).map((t) => t.content.caption), ['Surat6 1-10', 'Surat7 1-10']);
  assert.equal(db.getUser(jid).last_sent_bacaan_id, 7);
  assert.equal(db.getLogBacaanHarianByTanggal(jid, db.tanggalHariIniISO()).jumlah_kartu, kreditSetelahLapor + 1);
  skripAI = () => undefined;
});

test('antrean per chat: dua pesan cepat dari user sama tidak diproses paralel', async () => {
  jelas();
  puncakParalel = 0;
  const jid = '628100000005@s.whatsapp.net';
  buatUserSiap(jid);
  skripAI = () => ({ content: 'ok' });
  kirimMasuk(jid, 'pesan pertama');
  kirimMasuk(jid, 'pesan kedua');
  assert.ok(await tungguSampai(() => teksKe(jid).filter((t) => t === 'ok').length === 2));
  assert.equal(puncakParalel, 1);
  skripAI = () => undefined;
});

test('AI gagal: pesan gangguan yang benar; gagal SETELAH kartu terkirim: pesan netral', async () => {
  jelas();
  const a = '628100000006@s.whatsapp.net';
  buatUserSiap(a);
  skripAI = () => new Error('timeout');
  kirimMasuk(a, 'apa kabar dawam');
  assert.ok(await tungguSampai(() => teksKe(a).length >= 1));
  assert.match(teksKe(a)[0], /gangguan/);
  assert.doesNotMatch(teksKe(a)[0], /"ya"/);

  jelas();
  const b = '628100000007@s.whatsapp.net';
  buatUserSiap(b);
  let n = 0;
  skripAI = () => {
    n++;
    if (n === 1) return { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'kirim_bacaan_lanjutan', arguments: '{}' } }] };
    return new Error('rate limit');
  };
  kirimMasuk(b, 'tolong kirimkan bacaannya');
  assert.ok(await tungguSampai(() => teksKe(b).length >= 1));
  assert.equal(gambarKe(b).length, 1);
  assert.match(teksKe(b)[0], /Sudah Dawam proses/);
  skripAI = () => undefined;
});

test('pesan satu karakter ("5") sampai ke agent; voice note dibalas; stiker diabaikan', async () => {
  jelas();
  const jid = '628100000008@s.whatsapp.net';
  buatUserSiap(jid);
  skripAI = () => ({ content: 'siap, 5 halaman ya' });
  kirimMasuk(jid, '5');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('siap, 5 halaman ya')));

  jelas();
  kirimMasuk(jid, '', { message: { audioMessage: { ptt: true } } });
  assert.ok(await tungguSampai(() => teksKe(jid).length >= 1));
  assert.match(teksKe(jid)[0], /pesan suara/);
  const n = terkirim.length;
  kirimMasuk(jid, '', { message: { stickerMessage: {} } });
  await diam(200);
  assert.equal(terkirim.length, n);
  skripAI = () => undefined;
});

test('state lama WAITING_* dilepas; WAITING_ALASAN_TIDAK_BACA berlaku untuk SATU balasan', async () => {
  jelas();
  const jid = '628100000009@s.whatsapp.net';
  buatUserSiap(jid);
  db.setUserState(jid, 'WAITING_LANJUT_SESI');
  skripAI = () => ({ content: 'halo juga' });
  kirimMasuk(jid, 'halo');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('halo juga')));
  assert.equal(db.getUser(jid).state, 'IDLE');

  jelas();
  db.setUserState(jid, 'WAITING_ALASAN_TIDAK_BACA');
  kirimMasuk(jid, 'lagi sibuk kerja');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('halo juga')));
  assert.match(panggilanAI[0].messages[0].content, /ditanya dengan lembut/); // konteks dipakai sekali
  assert.equal(db.getUser(jid).state, 'IDLE'); // lalu dilepas
  skripAI = () => undefined;
});

// ========== Al-Kahfi ==========

test('Al-Kahfi: state tawaran lama dilepas dan pesan diteruskan ke agent (tidak ditelan)', async () => {
  jelas();
  const jid = '628100000010@s.whatsapp.net';
  buatUserSiap(jid);
  db.setUserState(jid, 'WAITING_KONFIRMASI_ALKAHFI');
  skripAI = (args) => (args.tools ? { content: 'dijawab agent' } : undefined);
  kirimMasuk(jid, 'kak progress aku gimana sih');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('dijawab agent')));
  assert.equal(db.getUser(jid).state, 'IDLE');
  assert.equal(db.getUser(jid).terakhir_interaksi, db.tanggalHariIniISO());
  skripAI = () => undefined;
});

test('Al-Kahfi: "kahfi" mengirim kartu tanpa AI dan tanpa mengubah posisi utama; mode haid dapat terjemah', async () => {
  for (const [jid, arab, pola] of [
    ['628100000011@s.whatsapp.net', true, /kartu-/],
    ['628100000012@s.whatsapp.net', false, /terjemahan-/],
  ]) {
    jelas();
    buatUserSiap(jid);
    db.setModeArabSaja(jid, arab);
    kirimMasuk(jid, 'kahfi');
    assert.ok(await tungguSampai(() => teksKe(jid).some((t) => /sudah terkirim/.test(t))));
    assert.equal(panggilanAI.length, 0);
    assert.equal(gambarKe(jid).length, 1);
    assert.match(gambarKe(jid)[0].content.image.url, pola);
    assert.equal(db.getUser(jid).last_sent_alkahfi_id, 20);
    assert.equal(db.getUser(jid).last_sent_bacaan_id, 0);
  }
});

// ========== Grup ==========

test('grup: aktivasi "Dawam." mengisi roster tanpa bot; tag lewat caption gambar; mention dibuang; tanpa tag silent', async () => {
  jelas();
  const grup = '120363000000000001@g.us';
  const budi = '628100000020@s.whatsapp.net';
  fakeSock.groupMetadata = async () => ({
    participants: [
      { id: budi, phoneNumber: budi },
      { id: '6280000000000@s.whatsapp.net', phoneNumber: '6280000000000@s.whatsapp.net' },
      { id: '628100000021@s.whatsapp.net', phoneNumber: '628100000021@s.whatsapp.net' },
    ],
  });
  skripAI = () => ({ content: 'Halo, Dawam di sini.' });

  const grupMasuk = (message) =>
    fakeSock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { remoteJid: grup, id: `G${++nomorPesan}`, fromMe: false, participant: budi }, message }],
    });

  grupMasuk({ conversation: 'halo semua' });
  await diam(200);
  assert.equal(terkirim.filter((t) => t.jid === grup).length, 0);

  grupMasuk({ conversation: 'Dawam.' });
  assert.ok(await tungguSampai(() => terkirim.some((t) => t.jid === grup)));
  assert.deepEqual(db.getAnggotaGroup(grup).sort(), [budi, '628100000021@s.whatsapp.net'].sort());

  jelas();
  grupMasuk({ conversation: 'obrolan biasa tanpa tag' });
  await diam(200);
  assert.equal(terkirim.filter((t) => t.jid === grup).length, 0);

  grupMasuk({ imageMessage: { caption: '@6280000000000 gimana kabar?', contextInfo: { mentionedJid: ['6280000000000@s.whatsapp.net'] } } });
  assert.ok(await tungguSampai(() => teksKe(grup).includes('Halo, Dawam di sini.')));
  const userMsg = panggilanAI[0].messages.filter((m) => m.role === 'user').map((m) => m.content).join('|');
  assert.doesNotMatch(userMsg, /@6280000000000/);

  jelas();
  grupMasuk({ extendedTextMessage: { text: '@6280000000000', contextInfo: { mentionedJid: ['6280000000000@s.whatsapp.net'] } } });
  assert.ok(await tungguSampai(() => teksKe(grup).length >= 1));
  assert.match(teksKe(grup)[0], /ada yang bisa Dawam bantu/);
  skripAI = () => undefined;
});

// ========== Scheduler (callback cron ditangkap lalu dipicu manual) ==========

const eventUser = (jid) => db.db.prepare('SELECT jenis, detail FROM events WHERE user_jid = ? ORDER BY id').all(jid);

test('pesan harian: satu pesan gabungan tanpa AI; satu gagal tidak membatalkan sisanya; onboarding & berhenti dilewati', async () => {
  db.db.prepare('UPDATE users SET is_active = 0').run(); // sisihkan user dari test sebelumnya
  jelas();
  const rusak = '628100000030@s.whatsapp.net';
  const bagus = '628100000031@s.whatsapp.net';
  const onboarding = '628100000032@s.whatsapp.net';
  const berhenti = '628100000033@s.whatsapp.net';
  for (const j of [rusak, bagus, onboarding, berhenti]) {
    buatUserSiap(j, { name: 'Bagus' });
    db.catatInteraksi(j);
  }
  db.setUserState(onboarding, 'ONBOARDING');
  db.nonaktifkanUser(berhenti);

  gagalKirimKe.add(rusak);
  await jalankanSlot('subuh');
  gagalKirimKe.delete(rusak);

  assert.equal(teksKe(bagus).length, 1);
  assert.match(teksKe(bagus)[0], /Subuh/);
  assert.match(teksKe(bagus)[0], /\*lanjut\*/);
  assert.match(teksKe(bagus)[0], /maksimal dua kali sehari/);
  assert.doesNotMatch(teksKe(bagus)[0], /QS\.|Rasulullah|berfirman/);
  assert.equal(teksKe(onboarding).length, 0);
  assert.equal(teksKe(berhenti).length, 0);
  assert.equal(panggilanAI.length, 0, 'pesan harian tidak memakai AI');
  assert.ok(eventUser(bagus).some((e) => e.jenis === 'PROAKTIF'));
  assert.ok(eventUser(rusak).some((e) => e.jenis === 'KIRIM_GAGAL'));
  assert.ok(teksKe('6281199990000@s.whatsapp.net').some((t) => /gagal terkirim/.test(t)), 'operator dikabari');

  jelas();
  await jalankanSlot('dzuhur'); // Dzuhur bukan waktu default
  assert.equal(teksKe(bagus).length, 0);

  jelas();
  await jalankanSlot('maghrib'); // Maghrib; info jadwal hanya sekali
  assert.equal(teksKe(bagus).length, 1);
  assert.doesNotMatch(teksKe(bagus)[0], /maksimal dua kali sehari/);

  jelas();
  await jalankanSlot('maghrib'); // pengecekan menit berikutnya tidak mengirim dobel
  assert.equal(teksKe(bagus).length, 0);
});

test('pesan harian: user lama diam dapat SATU pamit lalu berhenti; chat lagi menghidupkan kembali', async () => {
  db.db.prepare('UPDATE users SET is_active = 0').run();
  jelas();
  const jid = '628100000040@s.whatsapp.net';
  buatUserSiap(jid);
  db.db.prepare('UPDATE users SET terakhir_interaksi = ? WHERE jid = ?').run(db.tanggalMundurISO(20), jid);

  await jalankanSlot('subuh');
  assert.equal(teksKe(jid).length, 1);
  assert.match(teksKe(jid)[0], /berhenti kirim pesan/);
  assert.ok(db.getUser(jid).pamit_pada);

  jelas();
  for (const slot of ['subuh', 'dzuhur', 'maghrib']) await jalankanSlot(slot);
  assert.equal(teksKe(jid).length, 0);

  skripAI = () => ({ content: 'senang kamu balik' });
  kirimMasuk(jid, 'aku mau lanjut lagi');
  assert.ok(await tungguSampai(() => teksKe(jid).includes('senang kamu balik')));
  assert.equal(db.getUser(jid).pamit_pada, null);
  skripAI = () => undefined;
});

test('rekap mingguan & harian: tanpa "null", user berhenti tidak ikut / tidak di-tag, satuan kartu', async () => {
  db.db.prepare('UPDATE users SET is_active = 0').run();
  jelas();
  const grup = '120363000000000002@g.us';
  const p = '628100000060@s.whatsapp.net';
  const q = '628100000061@s.whatsapp.net';
  const berhenti = '628100000062@s.whatsapp.net';
  buatUserSiap(p, { name: 'Pia', target_juz_per_hari: '1' });
  buatUserSiap(q, { name: 'Qori', target_juz_per_hari: '12' });
  buatUserSiap(berhenti, { name: 'Haris' });
  db.nonaktifkanUser(berhenti);
  db.aktifkanGroup(grup);
  for (const j of [p, q, berhenti]) db.tambahAnggotaGroup(grup, j);
  db.setTanggalMulaiBaca(p, db.tanggalMundurISO(3));
  db.setTanggalMulaiBaca(q, db.tanggalMundurISO(3));
  db.catatLogBacaanHarian(p, db.tanggalHariIniISO(), 5, 'Surat5 1-10', null, 30); // 30 kartu
  db.setTanggalTerakhirBaca(p, db.tanggalHariIniISO());
  db.catatLaporanBacaanManual(q, db.tanggalMundurISO(1), 6); // lapor manual: tanpa label

  skripAI = () => ({ content: 'Semangat terus!' });
  await jalankanCron('0 16 * * 5');
  const mingguan = teksKe(grup).join('\n');
  assert.match(mingguan, /Tilawah Pekan Ini/);
  assert.match(mingguan, /Pia/);
  assert.doesNotMatch(mingguan, /Haris/);
  assert.doesNotMatch(mingguan, /null|undefined/);

  jelas();
  await jalankanCron('0 19 * * *'); // laporan harian Isya
  const harian = terkirim.filter((t) => t.jid === grup);
  assert.equal(harian.length, 1);
  assert.match(harian[0].content.text, /Tilawah Hari Ini/);
  assert.doesNotMatch(harian[0].content.text, /halaman|kartu|Haris|Qori|@/, 'persen saja, tanpa tag/nama yang belum');
  assert.match(harian[0].content.text, /\d+% dari target/);
  assert.equal(harian[0].content.mentions, undefined);
  skripAI = () => undefined;
});

// ========== Power user: feedback -> digest operator -> kabar selesai ==========

test('power user: tool feedback hanya untuk power user; agent mencatat feedback; user biasa tidak bisa', async () => {
  const power = '628100000070@s.whatsapp.net';
  const biasa = '628100000071@s.whatsapp.net';
  buatUserSiap(power, { name: 'Pak Power' });
  buatUserSiap(biasa, { name: 'Biasa' });
  db.tambahPowerUser(power, 'tes');

  jelas();
  skripAI = () => ({ content: 'ok' });
  kirimMasuk(biasa, 'halo dawam');
  assert.ok(await tungguSampai(() => teksKe(biasa).includes('ok')));
  assert.ok(!panggilanAI[0].namaTool.includes('kirim_feedback_dawam'), 'user biasa tidak diberi tool feedback');
  assert.doesNotMatch(panggilanAI[0].messages[0].content, /FITUR POWER USER/);

  jelas();
  let n = 0;
  skripAI = () => {
    n++;
    if (n === 1) {
      return {
        tool_calls: [{ id: 'f1', type: 'function', function: { name: 'kirim_feedback_dawam', arguments: JSON.stringify({ isi: 'kartu subuh sering telat datang, kadang jam 5', kategori: 'BUG' }) } }],
      };
    }
    return { content: 'Sudah Dawam catat ya, feedback tercatat sebagai #1.' };
  };
  kirimMasuk(power, 'dawam, kartu subuh sering telat datang, kadang jam 5');
  assert.ok(await tungguSampai(() => teksKe(power).some((t) => /tercatat/.test(t))));
  assert.ok(panggilanAI[0].namaTool.includes('kirim_feedback_dawam'));
  assert.match(panggilanAI[0].messages[0].content, /FITUR POWER USER/);
  const tercatat = db.getFeedbackPowerPending().filter((f) => f.user_jid === power);
  assert.equal(tercatat.length, 1);
  assert.equal(tercatat[0].kategori, 'BUG');
  assert.equal(panggilanAI.length, 2, 'klaim "tercatat" setelah tool sukses tidak ditegur ulang');

  // user biasa memaksa memanggil tool lewat AI: ditolak di eksekutor, tidak tersimpan
  jelas();
  let m = 0;
  skripAI = () => {
    m++;
    if (m === 1) return { tool_calls: [{ id: 'f2', type: 'function', function: { name: 'kirim_feedback_dawam', arguments: JSON.stringify({ isi: 'user biasa mencoba kirim feedback', kategori: 'SARAN' }) } }] };
    return { content: 'oke' };
  };
  kirimMasuk(biasa, 'tolong catat feedback ini dong');
  assert.ok(await tungguSampai(() => teksKe(biasa).includes('oke')));
  assert.equal(db.getFeedbackPowerPending().filter((f) => f.user_jid === biasa).length, 0);
  skripAI = () => undefined;
});

test('operator: perintah /power dan /feedback hanya dari nomor operator, tanpa perlu onboarding', async () => {
  const operator = '6281199990000@s.whatsapp.net';
  const asing = '628100000072@s.whatsapp.net';
  const adaBarisUser = () => !!db.db.prepare('SELECT 1 FROM users WHERE jid = ?').get(operator);
  assert.equal(adaBarisUser(), false, 'operator belum jadi user Dawam');

  jelas();
  kirimMasuk(operator, '/power tambah 0812-0000-0099');
  assert.ok(await tungguSampai(() => teksKe(operator).some((t) => /sekarang power user/.test(t))));
  assert.ok(db.isPowerUserDb('6281200000099@s.whatsapp.net'));
  assert.equal(adaBarisUser(), false, 'perintah operator tidak membuat baris user');
  assert.equal(panggilanAI.length, 0, 'perintah operator tidak lewat AI');

  // dari nomor lain: bukan perintah. Tidak terdaftar -> diabaikan; tidak jadi power user.
  jelas();
  kirimMasuk(asing, '/power tambah 0812-0000-0088');
  await diam(250);
  assert.equal(terkirim.length, 0);
  assert.ok(!db.isPowerUserDb('6281200000088@s.whatsapp.net'));

  // user terdaftar biasa: ke agent seperti pesan biasa, bukan perintah
  const biasa = '628100000073@s.whatsapp.net';
  buatUserSiap(biasa);
  skripAI = () => ({ content: 'dijawab agent' });
  kirimMasuk(biasa, '/power tambah 0812-0000-0077');
  assert.ok(await tungguSampai(() => teksKe(biasa).includes('dijawab agent')));
  assert.ok(!db.isPowerUserDb('6281200000077@s.whatsapp.net'));
  skripAI = () => undefined;
});

test('digest 21:00 ke operator lalu "/feedback selesai" mengabari pengirim (end-to-end)', async () => {
  db.db.prepare('DELETE FROM feedback_power').run();
  const operator = '6281199990000@s.whatsapp.net';
  const rina = '628100000074@s.whatsapp.net';
  buatUserSiap(rina, { name: 'Rina' });
  db.tambahPowerUser(rina, 'tes');
  const id = db.simpanFeedbackPower(rina, 'tolong tambahkan pengingat khusus malam jumat', 'SARAN');

  jelas();
  await jalankanCron('0 21 * * *');
  const digest = teksKe(operator).join(' | ');
  assert.match(digest, /Feedback Power User Dawam/);
  assert.match(digest, new RegExp(`#${id} Rina`));
  assert.match(digest, /tolong tambahkan pengingat khusus malam jumat/, 'AI rapikan gagal parse -> kalimat asli');
  assert.equal(db.getFeedbackPower(id).status, 'TERKIRIM');

  jelas();
  await jalankanCron('0 21 * * *');
  assert.equal(teksKe(operator).length, 0, 'tidak ada feedback baru, tidak ada pesan');

  jelas();
  kirimMasuk(operator, `/feedback selesai ${id} sudah rilis`);
  assert.ok(await tungguSampai(() => teksKe(rina).length === 1 && teksKe(operator).length >= 1));
  assert.match(teksKe(rina)[0], /Halo Rina/);
  assert.match(teksKe(rina)[0], /sudah rilis/);
  assert.match(teksKe(operator)[0], new RegExp(`Selesai: #${id}`));
  assert.equal(db.getFeedbackPower(id).status, 'SELESAI');
});

// ========== Jalur cepat end-to-end ==========

test('jalur cepat: pengingat -> "ya" -> kartu -> "3", tanpa satu pun panggilan AI', async () => {
  db.db.prepare('UPDATE users SET is_active = 0').run();
  jelas();
  const jid = '628100000095@s.whatsapp.net';
  buatUserSiap(jid);
  db.catatInteraksi(jid);
  await jalankanSlot('subuh');
  kirimMasuk(jid, 'Ya');
  assert.ok(await tungguSampai(() => teksKe(jid).some((t) => /sudah terkirim/.test(t))));
  assert.equal(gambarKe(jid).length, 1);
  kirimMasuk(jid, '3');
  assert.ok(await tungguSampai(() => teksKe(jid).some((t) => /cukup dulu/.test(t))));
  assert.equal(panggilanAI.length, 0);
  assert.ok(db.getChatHistory(jid, 20).some((m) => /kartu bacaan terkirim/.test(m.content)));
});

