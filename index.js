// Seluruh logika tanggal/jadwal Dawam berbasis WIB. Dipasang SEBELUM modul lain dimuat
// supaya cron ('0 20 * * *' = jam 20:00 WIB) dan Date lokal konsisten walau server di UTC.
process.env.TZ = process.env.TZ || 'Asia/Jakarta';

require('dotenv').config();

// Log server tidak perlu memuat nomor HP utuh. DAWAM_LOG_LENGKAP=1 untuk debug.
const LOG_LENGKAP = process.env.DAWAM_LOG_LENGKAP === '1';
const samarkan = (v) => (typeof v === 'string' ? v.replace(/\b(\d{4})\d{4,}(\d{3})(?=[:@])/g, '$1****$2') : v);
if (!LOG_LENGKAP) {
  for (const nama of ['log', 'warn', 'error']) {
    const asli = console[nama].bind(console);
    console[nama] = (...args) => asli(...args.map(samarkan));
  }
}
const isiUntukLog = (teks) => (LOG_LENGKAP ? `"${teks}"` : `(${String(teks).length} karakter)`);

// Jaring pengaman: promise yang gagal tanpa catch (mis. satu pengiriman WA gagal) cukup dicatat,
// tidak menjatuhkan seluruh proses. Kegagalan fatal saat start/reconnect tetap keluar lewat
// process.exit di startBot().catch(...) di bawah, supaya pm2 yang me-restart.
process.on('unhandledRejection', (reason) => {
  console.error('❌ unhandledRejection:', reason);
});

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const cron = require('node-cron');
const path = require('path');
const fs = require('fs');
const {
  getUser,
  setUserState,
  getAllUsers,
  getOrCreateUser,
  isUserRegistered,
  resolveNamaSurat,
  registerUser,
  getUserName,
  // phase 2
  getBacaanByUrutan,
  getUrutanMin,
  getUrutanMax,
  pathArabDariKode,
  pathIndoDariKode,
  cariBacaanBySuratLike,
  cariBacaanBySuratDanAyat,
  updateLastSentBacaanId,
  getKartuBelumTuntas,
  setKartuBelumTuntas,
  sedangJeda,
  getLogBacaanHarianByTanggal,
  setTanggalMulaiBaca,
  setStartBacaanId,
  setTanggalTerakhirBaca,
  sudahKhatamSetelahWrap,
  sudahKhatamSetelahKirim,
  resetNoResponse,
  setWaktuTawaranTerakhir,
  // onboarding conversational
  getFieldOnboardingKosong,
  updateUserFields,
  // phase 3 - groups (sosial)
  getGroup,
  aktifkanGroup,
  setGroupWaktuMotivasiTerakhir,
  getAllGroupsAktif,
  tambahAnggotaGroup,
  hapusAnggotaGroup,
  getAnggotaGroup,
  catatAktivitasGroup,
  sudahDikirimPada,
  getPengingatJatuhTempo,
  tandaiPengingatTerkirim,
  tandaiDitanyaSuci,
  getBacaanAlkahfiByUrutan,
  baruSajaChat,
  tanggalISO,
  tanggalMundurISO,
  // chat history (untuk agent)
  simpanChatHistory,
  getChatHistory,
  getHistoriAgent,
  MAKS_KARTU_SEKALI_KIRIM,
  setSudahLaporSesiIni,
  setGroupSosialJikaBelumAda,
  hitungSisaProgressUser,
  cariGroupUntukUserDariRoster,
  // log bacaan harian + lelang + rekap mingguan
  catatLogBacaanHarian,
  getAnggotaDiBawahPaceHariIni,
  // Jumat Al-Kahfi
  updateLastSentAlkahfiId,
  setTanggalTerakhirAlkahfi,
  // tanggal WIB
  tanggalHariIniISO,
  // aktivitas & events
  catatInteraksi,
  hitungHariDiam,
  getJamAktifUser,
  tandaiPamit,
  tandaiInfoJadwal,
  catatEvent,
  // koneksi SQLite mentah (dipakai getBacaanAlkahfiByUrutan & backup)
  db,
} = require('./db');
const notifikasi = require('./notifikasi');
const jadwal = require('./jadwal');
const progres = require('./progres');
const rekap = require('./rekap');
const router = require('./router');
const { parseLaporan } = require('./parser');
const { susunStatistik } = require('./statistik');
const groqAI = require('./groq');
const {
  toolsPersonalUntuk,
  TOOLS_GRUP,
  EKSEKUTOR_PERSONAL,
  EKSEKUTOR_GRUP,
} = require('./tools');
const power = require('./power');
const { jalankanAgentDawam } = require('./agent');
const { buatPromptPersonal, buatPromptGrup } = require('./prompts');

// ========== KONFIGURASI ==========

const INTERVAL_CRON_MOTIVASI_GROUP = '0 16 * * 5'; // tiap Jumat jam 16:00, rekap MINGGUAN ke grup aktif (bukan ajakan kosong lagi)
const INTERVAL_CRON_REKAP_HARIAN = '0 20 * * *'; // tiap hari jam 20:00, rekap progress ke grup aktif
const INTERVAL_CRON_LELANG_ISYA = '0 19 * * *'; // tiap hari jam 19:00 (bareng jadwal Isya), tawaran lelang card ke grup
const INTERVAL_CRON_BACKUP = '30 2 * * *'; // tiap hari jam 02:30, backup database
const INTERVAL_CRON_STATISTIK = '5 21 * * *'; // ringkasan harian ke operator, setelah digest feedback
const INTERVAL_CRON_JADWAL_SHOLAT = '* * * * *'; // tiap menit, cek siapa yang sudah masuk waktu sholat

// Jeda antar pengiriman broadcast supaya tidak beruntun (acak 2-5 detik). DAWAM_JEDA_KIRIM_MS untuk test.
const jedaAntarKirimMs = () =>
  process.env.DAWAM_JEDA_KIRIM_MS !== undefined
    ? Number(process.env.DAWAM_JEDA_KIRIM_MS) || 0
    : 2000 + Math.floor(Math.random() * 3000);
const BACKUP_DISIMPAN = 14; // jumlah file backup harian yang dipertahankan

let BOT_PN_NORMALIZED = null;  // nomor HP bot (format lama, @s.whatsapp.net)
let BOT_LID_NORMALIZED = null; // LID bot (format baru, @lid) -- dipakai di mentionedJid grup


// Tawaran lelang card yang lagi aktif per grup, direset tiap hari.
// Struktur: { [groupJid]: { [userJid]: { nama, jid, diklaimOleh: null|jid } } }
// In-memory saja (prototype) -- kalau bot restart, tawaran hari itu hilang, gak masalah
// karena besok di-generate ulang dari getAnggotaDiBawahPaceHariIni.
const tawaranLelangAktif = {};

function setTawaranLelangGrup(groupJid, daftarDiBawahPace) {
  tawaranLelangAktif[groupJid] = {};
  for (const d of daftarDiBawahPace) {
    tawaranLelangAktif[groupJid][d.jid] = { nama: d.nama, jid: d.jid, diklaimOleh: null };
  }
}

function ambilTawaranLelangAktif(groupJid, namaTarget) {
  const tawaranGrup = tawaranLelangAktif[groupJid];
  if (!tawaranGrup) return null;
  const namaLower = namaTarget.trim().toLowerCase();
  const match = Object.values(tawaranGrup).find(
    (t) => t.diklaimOleh === null && t.nama.toLowerCase().includes(namaLower)
  );
  return match || null;
}

function tandaiTawaranSudahDiklaim(groupJid, userJid) {
  if (tawaranLelangAktif[groupJid]?.[userJid]) {
    tawaranLelangAktif[groupJid][userJid].diklaimOleh = true;
  }
}

function getRegisteredTargets() {
  return getAllUsers()
    .filter((u) => u.is_registered === 1 && u.is_active === 1 && u.state !== 'ONBOARDING')
    .map((u) => u.jid);
}

// ========== PESAN STATIS ==========

const PESAN_SUDAH_DIPROSES = 'Sudah Dawam proses ya 👍 Cek kiriman di atas.';

const CAPTION_KARTU_ARAB = (suratAyat) => suratAyat;
const CAPTION_KARTU_TERJEMAH = (suratAyat) => `Terjemah: ${suratAyat}`;

// Dipakai HANYA saat agent gagal/timeout (bukan saat user salah jawab), supaya pesannya jujur.
const PESAN_AGENT_GANGGUAN =
  'Maaf, Dawam lagi ada gangguan sebentar 🙏 Coba kirim lagi pesanmu dalam beberapa saat ya, Sahabat.';

const PESAN_SELAMAT_DATANG =
  'Assalamu\'alaikum warahmatullahi wabarakatuh 🌙\n\nSelamat datang di *Dawam*, teman harianmu untuk istiqomah shalat dan tilawah Al-Qur\'an.\n\nMulai sekarang, Dawam akan menemanimu tilawah sedikit demi sedikit, tanpa beban. Yang penting rutin, walaupun sedikit.\n\nBarakallahu fiik, Sahabat Dawam 🤍';

const PESAN_PEMBUKA_ONBOARDING =
  'Sebelum lanjut, kenalan dulu yuk 😊 Nama panggilannya siapa, dan domisili di mana?';

// Pertanyaan onboarding per field: tetap dan bernomor supaya gampang dijawab.
const PERTANYAAN_ONBOARDING = {
  name: () => 'Siapa nama panggilanmu? 😊',
  location: (nama) => `Salam kenal, ${nama}! Domisili di kota/daerah mana? (buat menyesuaikan waktu shalat)`,
  gender: () => 'Dawam ngobrol sama *Akhi* atau *Ukhti* nih? 😊',
  cara_baca: () => 'Biasanya mau tilawah pakai apa?\n\n*1* Dawam kirim kartu bacaan\n*2* Mushaf atau aplikasi sendiri, Dawam cukup ingatkan dan catat',
  target_juz_per_hari: () =>
    'Tempo bacanya mau yang mana?\n\n*1* 1 juz per 12 hari (paling santai)\n*2* 1 juz per 6 hari\n*3* 1 juz per 3 hari\n*4* 1 juz per hari (paling cepat)\n\nMau yang lain? Ketik saja, misalnya *2 hari*',
};

const PESAN_ONBOARDING_SELESAI_TEMPLATE = (nama, lokasi, target) =>
  `Siap, ${nama}! Dawam sudah catat domisilimu di ${lokasi}, dengan target 1 juz per ${target} hari 📍`;

const PESAN_PERKENALAN_PERAN =
  'Sedikit cerita soal Dawam ya 🤍\n\nAku menyapa maksimal dua kali sehari, di waktu Subuh dan Maghrib, buat ngingetin shalat sekalian ngajak tilawah. Mau ganti waktunya, atau diingatkan shalat 5 waktu, tinggal bilang.\n\nKetik *menu* kapan saja buat lihat yang bisa Dawam bantu. Semoga Allah mudahkan 🌙';

const KEYWORD_AKTIVASI = 'dawam';
const adalahAktivasi = (teks) => /^\s*dawam[\s!.,]*$/i.test(teks);

// Pesan fallback statis kalau AI gagal total untuk fitur grup (jarang kepakai)
const PESAN_GROUP_SETUP_FALLBACK =
  'Assalamu\'alaikum 🌙 Dawam aktif di grup ini sebagai teman cerita progress tilawah dan saling menyemangati.\n\nBacaan Al-Qur\'an tetap dikirim personal ke chat pribadi masing-masing ya, biar nggak spam grup. Mau ngobrol sama Dawam di sini? Tinggal tag/mention atau reply pesan Dawam 😊';

// ========== BOT LOGIC ==========

let sock;
let terputusSejak = null; // untuk memberi tahu operator setelah tersambung lagi
const BATAS_TERPUTUS_MENIT = 5;

async function resolveVersion() {
  try {
    const live = await fetchLatestWaWebVersion();
    if (live.isLatest) return live.version;
  } catch (err) {
    console.warn('fetchLatestWaWebVersion gagal, fallback:', err.message);
  }
  const fallback = await fetchLatestBaileysVersion();
  return fallback.version;
}
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_session');
  const version = await resolveVersion();

  sock = makeWASocket({
    auth: state,
    version,
    browser: Browsers.ubuntu('Chrome'),
    // printQRInTerminal: true,  <- hapus, sudah deprecated dan kamu sudah handle qr manual di bawah
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\nScan QR code ini dengan WhatsApp kamu (Linked Devices):\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      terputusSejak = terputusSejak || Date.now();
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Koneksi terputus. Reconnect:', shouldReconnect);
      if (shouldReconnect) {
        // Jeda singkat supaya tidak loop rapat kalau koneksi terus gagal.
        setTimeout(() => {
          startBot().catch((err) => {
            console.error('❌ Gagal reconnect, keluar supaya di-restart pm2:', err);
            process.exit(1);
          });
        }, 3000);
      } else {
        console.log('⚠️  Sesi WhatsApp logged out. Hapus folder auth_session lalu scan QR ulang.');
      }
    } else if (connection === 'open') {
      console.log('\n✅ Berhasil terkoneksi ke WhatsApp!\n');
      const menitPutus = terputusSejak ? Math.round((Date.now() - terputusSejak) / 60000) : 0;
      terputusSejak = null;
      if (menitPutus >= BATAS_TERPUTUS_MENIT) peringatkanOperator('koneksi', `WhatsApp sempat terputus ${menitPutus} menit.`);
      BOT_PN_NORMALIZED = sock.user?.id?.split(':')[0]?.split('@')[0] || null;
      BOT_LID_NORMALIZED = sock.user?.lid?.split(':')[0]?.split('@')[0] || null;
      console.log(`🤖 BOT_PN_NORMALIZED: "${BOT_PN_NORMALIZED}", BOT_LID_NORMALIZED: "${BOT_LID_NORMALIZED}"`);

      // WAJIB: supaya Baileys "kenal" semua grup yang sudah pernah di-invite SEBELUM
      // listener ini aktif. Tanpa ini, group-participants.update bisa silently tidak
      // ter-emit untuk grup yang belum pernah di-fetch metadatanya di sesi socket ini.
      sock.groupFetchAllParticipating()
        .then((grups) => {
          console.log(`✅ groupFetchAllParticipating selesai, ${Object.keys(grups).length} grup dikenal.`);
        })
        .catch((err) => {
          console.error('❌ Gagal groupFetchAllParticipating:', err.message);
        });

      setupScheduler();
      setupGroupMotivasiScheduler();
      //setupRekapHarianScheduler();
      setupLelangIsyaScheduler();
      setupBackupScheduler();
      setupFeedbackDigestScheduler();
      printHelp();
    }
  });

  sock.ev.on('group-participants.update', async (update) => {
    console.log('🔥 event grup masuk:', JSON.stringify(update));

    const { id: groupJid, participants, action } = update;

    const group = getGroup(groupJid);
    if (!group || group.is_aktif === 0) {
      console.log(`(Grup ${groupJid} belum aktif, perubahan member diabaikan.)`);
      return;
    }

    if (action === 'add') {
      const jidBaruList = [];
      for (const participant of participants) {
        const rawJid = participant.id; // ambil string JID dari object
        if (apakahJidBot(rawJid)) continue;

        // phoneNumber sudah tersedia langsung di payload event (format @s.whatsapp.net),
        // jadi tidak perlu lagi resolve lewat groupMetadata.
        const jidTernormalisasi =
          participant.phoneNumber && participant.phoneNumber.endsWith('@s.whatsapp.net')
            ? participant.phoneNumber
            : await resolveSenderJidViaGroupMetadata(groupJid, rawJid);

        tambahAnggotaGroup(groupJid, jidTernormalisasi);
        jidBaruList.push(jidTernormalisasi);
        console.log(`✅ Member baru terdeteksi join grup ${groupJid}: ${jidTernormalisasi}`);
      }

      if (jidBaruList.length > 0) {
        const tagText = jidBaruList.map((jid) => `@${jid.split('@')[0]}`).join(' ');
        const teks = `Halo ${tagText}, selamat datang di grup ini 🤍\n\nKalau mau ikutan lapor progress tilawah dan ditemani harian secara personal, tinggal kirim kata *"dawam"* ke chat pribadi Dawam ya 😊`;
        try {
          await sock.sendMessage(groupJid, { text: teks, mentions: jidBaruList });
        } catch (err) {
          console.error('❌ Gagal kirim sapaan member baru:', err.message);
        }
      }
    } else if (action === 'remove') {
      for (const participant of participants) {
        const rawJid = participant.id; // sama, pastikan ambil .id
        if (apakahJidBot(rawJid)) continue;
        const jidTernormalisasi =
          participant.phoneNumber && participant.phoneNumber.endsWith('@s.whatsapp.net')
            ? participant.phoneNumber
            : await resolveSenderJidViaGroupMetadata(groupJid, rawJid);
        hapusAnggotaGroup(groupJid, jidTernormalisasi);
        console.log(`➖ Member keluar dari grup ${groupJid}: ${jidTernormalisasi}`);
      }
    }
  });

  sock.ev.on('messages.upsert', async (m) => {
    // Proses SEMUA pesan dalam batch (dulu hanya yang pertama, sisanya hilang diam-diam), dan
    // JANGAN filter m.type: pesan yang masuk saat bot offline/restart datang dengan type 'append'.
    for (const message of m.messages || []) {
      try {
        terimaPesanMasuk(message);
      } catch (err) {
        console.error('❌ Error di messages.upsert:', err);
      }
    }
  });

  return sock;
}

// Satu pesan masuk -> disaring -> dimasukkan ke antrean chat-nya masing-masing.
function terimaPesanMasuk(message) {
  if (!message?.message || message.key.fromMe) return;

  const remoteJid = message.key.remoteJid;
  if (!remoteJid) return;
  // Status WA dan channel bukan chat user: jangan dibuatkan baris user / diproses.
  if (remoteJid.endsWith('@broadcast') || remoteJid.endsWith('@newsletter')) return;

  // Pesan yang sama (id sama) tidak diproses dua kali.
  if (pesanSudahDiproses(message)) return;

  const isGroup = remoteJid.endsWith('@g.us');
  const textAsli = ambilTeksPesan(message);
  const text = textAsli.toLowerCase();

  if (isGroup) {
    // Pilih JID @s.whatsapp.net kalau ada (participantAlt di Baileys 7 berisi nomor HP saat
    // participant berupa @lid), supaya konsisten dengan roster dan chat personal tanpa
    // perlu panggil groupMetadata tiap pesan.
    const sender = pilihJidPengirimGrup(message.key);
    if (!sender) return; // tidak bisa identifikasi pengirim, abaikan
    const teksGrup = ambilTeksGrup(message);
    console.log(`\n📩 [GRUP ${remoteJid}] Pesan dari ${sender}: ${isiUntukLog(teksGrup)}`);
    // Antrean per grup+pengirim: pesan beruntun dari orang yang sama diproses berurutan.
    jalankanBerurutan(`${remoteJid}|${sender}`, () =>
      handleIncomingGroupMessage(remoteJid, sender, teksGrup, message)
    );
  } else {
    const sender = normalizeJid(message);
    console.log(`\n📩 Pesan masuk dari ${sender}: ${isiUntukLog(textAsli)}`);
    // Antrean per chat: dua pesan cepat dari user yang sama tidak lagi jalan paralel
    // (mencegah kartu dobel / histori acak-acakan).
    const media = textAsli ? null : jenisMedia(message);
    jalankanBerurutan(`dm|${sender}`, () => handleIncomingMessage(sender, textAsli, text, media));
  }
}

// ========== HELPER PESAN MASUK (antrean, dedupe, unwrap) ==========

// Buka pembungkus "pesan sementara" (disappearing messages) supaya teks/mention di dalamnya
// tetap terbaca. Untuk pesan biasa hasilnya sama persis dengan message.message.
function bukaPembungkusPesan(isi) {
  let cur = isi;
  for (let i = 0; i < 3 && cur?.ephemeralMessage?.message; i++) {
    cur = cur.ephemeralMessage.message;
  }
  return cur;
}

function ambilTeksPesan(message) {
  const isi = bukaPembungkusPesan(message.message);
  return (isi?.conversation || isi?.extendedTextMessage?.text || '').trim();
}

// Di grup, keterangan foto/video juga dibaca supaya tag lewat caption tidak terlewat.
function ambilTeksGrup(message) {
  const isi = bukaPembungkusPesan(message.message);
  return ambilTeksPesan(message) || (isi?.imageMessage?.caption || isi?.videoMessage?.caption || '').trim();
}

// Jenis media yang belum bisa dibaca Dawam (stiker & reaksi sengaja dibiarkan tanpa balasan).
const NAMA_MEDIA = { audioMessage: 'pesan suara', imageMessage: 'gambar', videoMessage: 'video', documentMessage: 'dokumen' };
function jenisMedia(message) {
  const isi = bukaPembungkusPesan(message.message);
  return Object.keys(NAMA_MEDIA).find((k) => isi?.[k]) ? NAMA_MEDIA[Object.keys(NAMA_MEDIA).find((k) => isi?.[k])] : null;
}

// Di grup, pilih JID berformat @s.whatsapp.net kalau tersedia; fallback ke participant apa adanya.
function pilihJidPengirimGrup(key) {
  const kandidat = [key.senderPn, key.participantAlt, key.participant];
  const pn = kandidat.find((j) => typeof j === 'string' && j.endsWith('@s.whatsapp.net'));
  return pn || key.participant;
}

const ID_PESAN_DIPROSES = new Set();
function pesanSudahDiproses(message) {
  const id = message.key?.id;
  if (!id) return false;
  const kunci = `${message.key.remoteJid}|${id}`;
  if (ID_PESAN_DIPROSES.has(kunci)) return true;
  ID_PESAN_DIPROSES.add(kunci);
  if (ID_PESAN_DIPROSES.size > 1000) ID_PESAN_DIPROSES.delete(ID_PESAN_DIPROSES.values().next().value);
  return false;
}

// Antrean sederhana per kunci (satu chat = satu antrean). Tugas yang macet > BATAS_TUGAS_MS
// dilepas dari antrean supaya chat itu tidak terkunci selamanya.
const BATAS_TUGAS_MS = 5 * 60 * 1000;
const antreanPerChat = new Map();

function jalankanBerurutan(kunci, tugas) {
  const sebelumnya = antreanPerChat.get(kunci) || Promise.resolve();
  const berikutnya = sebelumnya.then(
    () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          console.error(`⏱️  Tugas chat ${kunci} melebihi ${BATAS_TUGAS_MS / 1000}s, dilepas dari antrean.`);
          resolve();
        }, BATAS_TUGAS_MS);
        Promise.resolve()
          .then(tugas)
          .catch((err) => console.error(`❌ Error memproses pesan ${kunci}:`, err))
          .finally(() => {
            clearTimeout(timer);
            resolve();
          });
      })
  );
  antreanPerChat.set(kunci, berikutnya);
  berikutnya.then(() => {
    if (antreanPerChat.get(kunci) === berikutnya) antreanPerChat.delete(kunci);
  });
}

// Jalankan fn untuk tiap jid; kegagalan satu user dicatat, tidak membatalkan user lainnya.
// Kalau fn mengembalikan true (benar-benar mengirim pesan), beri jeda sebelum user berikutnya.
async function untukSetiapJid(label, daftarJid, fn) {
  for (const jid of daftarJid) {
    try {
      if ((await fn(jid)) === true) await tunggu(jedaAntarKirimMs());
    } catch (err) {
      console.error(`❌ ${label} gagal untuk ${jid}:`, err.message);
      catatEvent(jid, 'KIRIM_GAGAL', `${label}: ${err.message}`.slice(0, 200));
      peringatkanOperator('kirim', `${label} gagal terkirim. ${err.message}`);
    }
  }
}

// Kabari operator kalau ada yang rusak, maksimal sekali per jam per jenis gangguan.
const peringatanTerakhir = new Map();
function peringatkanOperator(jenis, teks) {
  const operator = power.operatorJid();
  if (!operator || !sock) return;
  if (Date.now() - (peringatanTerakhir.get(jenis) || 0) < 60 * 60 * 1000) return;
  peringatanTerakhir.set(jenis, Date.now());
  Promise.resolve(sock.sendMessage(operator, { text: `⚠️ Dawam: ${teks}`.slice(0, 500) })).catch((err) =>
    console.error('❌ Gagal mengirim peringatan ke operator:', err.message)
  );
}

// Pembungkus cron: error di dalam satu eksekusi dicatat, tidak jadi unhandled rejection.
function jadwalkan(ekspresi, fn) {
  return cron.schedule(ekspresi, async () => {
    try {
      await fn();
    } catch (err) {
      console.error(`❌ Error di jadwal cron "${ekspresi}":`, err);
    }
  });
}

// Indikator "sedang mengetik" selama agent bekerja. Gagal pun tidak masalah.
function tandaiMengetik(jid) {
  try {
    Promise.resolve(sock.sendPresenceUpdate('composing', jid)).catch(() => {});
  } catch {
    /* abaikan */
  }
}

// ========== NORMALISASI JID (existing, tidak berubah) ==========

function normalizeJid(message) {
  const remoteJid = message.key.remoteJid;
  const altJid = message.key.senderPn || message.key.remoteJidAlt || null;

  if (remoteJid && remoteJid.endsWith('@lid') && altJid) {
    return altJid;
  }

  return remoteJid;
}

// Normalisasi JID mentah (dari groupMetadata, bukan dari objek message) ke bentuk
// kanonik @s.whatsapp.net kalau memungkinkan. Baileys kadang kasih participant.id
// dalam bentuk @lid; participant.jid (kalau ada) biasanya versi @s.whatsapp.net-nya.
// Fallback: pakai apa adanya kalau tidak ada pasangannya, supaya tidak hilang dari roster.
function normalizeParticipantJid(participant) {
  if (participant.phoneNumber && participant.phoneNumber.endsWith('@s.whatsapp.net')) {
    return participant.phoneNumber;
  }
  if (participant.id && participant.id.endsWith('@s.whatsapp.net')) {
    return participant.id;
  }
  console.log(`⚠️  Participant ${participant.id} tidak punya pasangan @s.whatsapp.net, disimpan apa adanya.`);
  return participant.id;
}

// Resolve 1 JID (biasanya dari sender pesan masuk, bisa @lid) ke bentuk
// @s.whatsapp.net dengan cari di groupMetadata grup terkait -- reuse field
// phoneNumber yang sudah terbukti ada di situ (lihat normalizeParticipantJid).
async function resolveSenderJidViaGroupMetadata(groupJid, senderJid) {
  if (!senderJid.endsWith('@lid')) return senderJid; // sudah bentuk normal, tidak perlu resolve

  try {
    const metadata = await sock.groupMetadata(groupJid);
    const match = (metadata.participants || []).find((p) => p.id === senderJid);
    if (match?.phoneNumber && match.phoneNumber.endsWith('@s.whatsapp.net')) {
      return match.phoneNumber;
    }
  } catch (err) {
    console.error('❌ Gagal resolve senderJid via groupMetadata:', err.message);
  }

  console.log(`⚠️  Tidak bisa resolve ${senderJid} ke @s.whatsapp.net lewat groupMetadata, dipakai apa adanya.`);
  return senderJid;
}


// Cek apakah sebuah JID (format apapun: @s.whatsapp.net, @lid, dengan/tanpa :device)
// adalah JID milik bot sendiri. Dipakai untuk deteksi mention/reply DAN untuk filter
// bot keluar dari roster grup (supaya bot tidak ikut kehitung sebagai "anggota").
function apakahJidBot(jid) {
  if (!jid) return false;
  const idBersih = jid.split('@')[0].split(':')[0];
  return (
    (BOT_PN_NORMALIZED && idBersih === BOT_PN_NORMALIZED) ||
    (BOT_LID_NORMALIZED && idBersih === BOT_LID_NORMALIZED)
  );
}

function apakahBotDitag(message) {
  const isi = bukaPembungkusPesan(message.message);
  const contextInfo = isi?.extendedTextMessage?.contextInfo || isi?.imageMessage?.contextInfo || isi?.videoMessage?.contextInfo;
  if (!contextInfo) return false;

  const mentionedJids = contextInfo.mentionedJid || [];
  const replyParticipant = contextInfo.participant || null;

  const diMention = mentionedJids.some(apakahJidBot);
  const diReplyKeBot = apakahJidBot(replyParticipant);

  return diMention || diReplyKeBot;
}

// Helper: kirim pesan dengan jeda kecil opsional sebelumnya.
function tunggu(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function kirimPesan(jid, text, jedaMsSebelum = 0) {
  if (jedaMsSebelum > 0) await tunggu(jedaMsSebelum);
  return sock.sendMessage(jid, { text });
}

// ========== HANDLER PESAN PERSONAL ==========

async function handleIncomingMessage(jid, textAsli, textLower, media = null) {
  // "/umumkan <teks>": kirim pengumuman ke semua grup aktif lewat sesi yang sama dengan bot.
  const pengumuman = power.isOperator(jid) ? textAsli.match(/^\/umumkan\s+([\s\S]+)/i)?.[1].trim() : null;
  if (pengumuman) {
    let terkirim = 0;
    await untukSetiapJid('Pengumuman', getAllGroupsAktif().map((g) => g.jid), async (groupJid) => {
      await sock.sendMessage(groupJid, { text: pengumuman });
      terkirim++;
      return true;
    });
    await kirimPesan(jid, `Pengumuman terkirim ke ${terkirim} grup.`);
    return;
  }

  if (power.isOperator(jid) && /^\/stats?\b/i.test(textAsli)) {
    for (const bagian of power.pecahPesan(susunStatistik())) await kirimPesan(jid, bagian);
    return;
  }

  // Perintah operator (/power ..., /feedback ...) ditangani sebelum cek registrasi, supaya operator
  // tidak perlu onboarding dulu. Dari nomor lain, "/power" diperlakukan sebagai pesan biasa.
  if (power.isOperator(jid) && power.adalahPerintahOperator(textAsli)) {
    const balasan = await power.tanganiPerintahOperator(textAsli, jid, depsPower);
    for (const bagian of power.pecahPesan(balasan)) await kirimPesan(jid, bagian);
    return;
  }

  // Cek dulu: apakah user belum terdaftar dan ngirim keyword aktivasi?
  if (!isUserRegistered(jid)) {
    if (adalahAktivasi(textLower)) {
      registerUser(jid);
      setUserState(jid, 'ONBOARDING');
      catatInteraksi(jid);

      // Auto-link ke grup sosial kalau user ini sudah dikenal sebagai anggota
      // suatu grup aktif (dari roster Baileys), walau belum pernah chat di grup itu.
      const groupDariRoster = cariGroupUntukUserDariRoster(jid);
      if (groupDariRoster) {
        setGroupSosialJikaBelumAda(jid, groupDariRoster);
        console.log(`✅ ${jid} auto-linked ke grup sosial ${groupDariRoster} (dari roster).`);
      }

      await kirimPesan(jid, PESAN_SELAMAT_DATANG);
      await kirimPesan(jid, PESAN_PEMBUKA_ONBOARDING, 1500);
      console.log(`✅ User baru teraktivasi: ${jid}, mulai onboarding...`);
    } else {
      console.log('(User belum terdaftar, bukan keyword aktivasi, diabaikan)');
    }
    return;
  }

  const user = getUser(jid);
  const state = user.state;

  if (user.is_active === 0) {
    console.log(`(User ${jid} berstatus nonaktif, tetap diteruskan ke agent supaya bisa reaktivasi natural.)`);
  }

  // Re-check auto-link grup sosial tiap chat personal, bukan cuma sekali saat
  // registrasi -- kasus Mirza: onboarding personal duluan SEBELUM grupnya
  // diaktifkan/roster diambil, jadi auto-link awal gagal nemu grup apapun.
  // Ini jaring pengaman supaya begitu grupnya aktif belakangan, link tetap kejadian
  // di kesempatan pertama dia chat personal lagi.
  if (!user.group_sosial_jid) {
    const groupDariRoster = cariGroupUntukUserDariRoster(jid);
    if (groupDariRoster) {
      setGroupSosialJikaBelumAda(jid, groupDariRoster);
      user.group_sosial_jid = groupDariRoster; // sinkronkan variabel lokal biar konsisten dipakai di bawah
      console.log(`✅ ${jid} auto-linked ke grup sosial ${groupDariRoster} (re-check saat chat).`);
    }
  }

  const balasanPrivasi = state !== 'ONBOARDING' && textAsli ? router.jawabPrivasi(jid, textAsli) : null;
  if (balasanPrivasi) {
    await sock.sendMessage(jid, { text: balasanPrivasi });
    return;
  }

  catatInteraksi(jid);
  catatEvent(jid, 'BALAS');

  // ONBOARDING tetap state machine terpisah, tidak lewat agent.
  if (state === 'ONBOARDING') {
    await handleOnboardingTurn(jid, textAsli);
    return;
  }

  // State dari alur tanya-jawab lama (sebelum agent) tidak lagi dipakai oleh fitur apa pun: lepas
  // dan serahkan pesannya ke agent, supaya user tidak terjebak di jalur lama.
  if (['WAITING_LANJUT_SESI', 'WAITING_CONFIRM', 'WAITING_CONFIRM_TERJEMAH', 'WAITING_KONFIRMASI_ALKAHFI'].includes(state)) {
    setUserState(jid, 'IDLE');
    user.state = 'IDLE';
  }

  if (!textAsli) {
    if (media) await kirimPesan(jid, `Maaf, Dawam belum bisa membaca ${media} 🙏 Ketik saja ya.`);
    return;
  }

  // Histori diambil SEBELUM pesan ini disimpan, supaya pesannya tidak dobel di prompt.
  const histori = getHistoriAgent(jid, 20);
  simpanChatHistory(jid, 'user', textAsli);

  let kartuTerkirim = false;
  const kirimBacaan = async (opsi) => {
    const hasilKirim = await kirimBacaanLanjutanUntukAgent(jid, opsi);
    if (hasilKirim.sukses) kartuTerkirim = true;
    return hasilKirim;
  };

  // Balasan yang maksudnya jelas dijawab langsung tanpa AI (lihat router.js).
  const balasanCepat = await router.jawabCepat(jid, textAsli, {
    kirimBacaanLanjutan: kirimBacaan,
    kirimTerjemahBacaan: (pilihan) => kirimTerjemahBacaanUntukAgent(jid, pilihan),
    kirimAlkahfi: () => kirimCardAlkahfiLanjutan(jid),
  }, `cepat-${Date.now()}`);
  if (balasanCepat) {
    if (state === 'WAITING_ALASAN_TIDAK_BACA') setUserState(jid, 'IDLE');
    await sock.sendMessage(jid, { text: balasanCepat });
    simpanChatHistory(jid, 'assistant', balasanCepat);
    return;
  }

  const konteks = {
    jid,
    kirimBacaanLanjutan: kirimBacaan,
    kirimTerjemahBacaan: (pilihan) => kirimTerjemahBacaanUntukAgent(jid, pilihan),
    kirimAlkahfi: () => kirimCardAlkahfiLanjutan(jid),
    kirimKeGrup: async (targetGroupJid, text) => {
      try {
        await sock.sendMessage(targetGroupJid, { text });
        return true;
      } catch (err) {
        console.error('❌ Gagal kirim ke grup (broadcast):', err.message);
        return false;
      }
    },
  };

  // Konteks "baru ditanya kenapa belum sempat baca" berlaku untuk SATU balasan saja; setelah itu
  // dilepas (dulu menggantung dan terus dimasukkan ke prompt di setiap pesan berikutnya).
  const systemPrompt = buatPromptPersonal(user, {
    powerUser: power.isPowerUser(jid),
    ringkasan: ringkasanUser(user),
  });
  if (state === 'WAITING_ALASAN_TIDAK_BACA') setUserState(jid, 'IDLE');

  tandaiMengetik(jid);
  const hasil = await jalankanAgentDawam({
    systemPrompt,
    tools: toolsPersonalUntuk(jid),
    historiChat: histori,
    pesanBaru: textAsli,
    eksekutorTools: EKSEKUTOR_PERSONAL,
    konteks,
  });

  if (hasil.error || !hasil.jawabanFinal) {
    console.log(`⚠️  Agent gagal/kosong untuk ${jid}: ${hasil.error}`);
    catatEvent(jid, 'AI_GAGAL', String(hasil.error).slice(0, 200));
    peringatkanOperator('ai', `AI gagal menjawab. ${hasil.error}`);
    await sock.sendMessage(jid, { text: kartuTerkirim ? PESAN_SUDAH_DIPROSES : PESAN_AGENT_GANGGUAN });
    return;
  }

  // Setelah AI bicara, jawaban pendek berikutnya mengacu ke ucapan AI; kecuali baru saja kirim kartu.
  if (kartuTerkirim) router.setKonteks(jid, 'KARTU');
  else router.hapusKonteks(jid);

  await sock.sendMessage(jid, { text: hasil.jawabanFinal });
  simpanChatHistory(jid, 'assistant', hasil.jawabanFinal);
}

// Keadaan user saat ini untuk prompt AI.
function ringkasanUser(user) {
  const sisa = hitungSisaProgressUser(user.jid);
  return {
    posisi: getBacaanByUrutan(user.last_sent_bacaan_id)?.surat_ayat || null,
    juz: sisa.juz_sekarang ?? null,
    persenHariIni: sisa.persen_target_hari_ini ?? null,
    persenKhatam: sisa.persen_progres_keseluruhan ?? null,
    jedaSampai: sedangJeda(user) ? user.jeda_sampai : null,
  };
}

// ---- Sub-handler: ONBOARDING ----
// Jawaban yang maksudnya jelas untuk pertanyaan yang sedang diajukan, tanpa AI. null = perlu AI.
function bacaJawabanOnboarding(field, teks) {
  const t = teks.trim().toLowerCase().replace(/[.!*]+$/, '');
  if (field === 'gender') {
    if (/^(akhi|ikhwan|laki|laki[ -]?laki|cowok|pria)\b/.test(t)) return { gender: 'L' };
    if (/^(ukhti|akhwat|perempuan|cewek|wanita)\b/.test(t)) return { gender: 'P' };
  }
  if (field === 'cara_baca') {
    if (t === '1' || /^kartu\b/.test(t)) return { cara_baca: 'kartu' };
    if (t === '2' || /\b(mushaf|aplikasi|app|sendiri)\b/.test(t)) return { cara_baca: 'reminder' };
  }
  if (field === 'target_juz_per_hari') {
    const pilihan = { 1: '12', 2: '6', 3: '3', 4: '1' };
    if (pilihan[t]) return { target_juz_per_hari: pilihan[t] };
    const hari = t.match(/^(?:1 juz )?(?:per |tiap )?([1-9]\d?) hari\b/)?.[1];
    if (hari && Number(hari) <= 60) return { target_juz_per_hari: hari };
  }
  return null;
}

// Salam dan basa-basi yang tidak boleh tersimpan sebagai nama atau domisili.
const BUKAN_NAMA = /^(w[a'’]*\s*alaikum|ass?alam)|^(salam|halo|hallo|hai|hay|hi|ok|oke|okay|ya+|iya+|siap|bismillah|alhamdulillah|aamiin|amin|gatau|ga ?tau|gak ?tau|tidak tahu|apa|kenapa|gimana|lanjut|mulai|makasih|terima kasih|dawam|menu|stop|tes|test|pagi|siang|sore|malam)\b/i;

async function handleOnboardingTurn(jid, text) {
  const kosongSebelum = getFieldOnboardingKosong(jid);
  const ditanya = kosongSebelum[0];

  let terisi = bacaJawabanOnboarding(ditanya, text);
  if (!terisi) {
    terisi = await groqAI.extractDataOnboarding(text, [...kosongSebelum, 'mulai_surat']);
    if (text.includes('?')) delete terisi.target_juz_per_hari; // pertanyaan balik, bukan pilihan
    // Nama/domisili pendek diterima apa adanya kalau AI tidak menangkapnya, supaya tidak macet.
    if ((ditanya === 'name' || ditanya === 'location') && !terisi[ditanya]
        && !text.includes('?') && text.trim().split(/\s+/).length <= 3 && /[a-z]{2}/i.test(text)) {
      terisi[ditanya] = text.trim();
    }
  }
  for (const k of ['name', 'location']) {
    if (typeof terisi[k] === 'string' && BUKAN_NAMA.test(terisi[k].trim())) delete terisi[k];
  }
  updateUserFields(jid, terisi);
  const kosong = getFieldOnboardingKosong(jid);

  if (kosong.length === 0) {
    const user = getUser(jid);
    updateUserFields(jid, { bentuk_bacaan: user.cara_baca });
    const mulai = terisi.mulai_surat || user.mulai_surat;
    if (mulai && !['dari awal', 'awal', 'al-fatihah', 'fatihah'].includes(mulai.trim().toLowerCase())) {
      const { surat } = await groqAI.parseSuratAyatDariJawaban(mulai);
      const bacaan = surat ? cariBacaanBySuratLike(surat) : null;
      if (bacaan) {
        updateLastSentBacaanId(jid, bacaan.urutan - 1);
        setStartBacaanId(jid, bacaan.urutan - 1); // titik berangkat, buat hitung pace dari sini
        await kirimPesan(jid, `Siap, Dawam akan mulai dari sekitar ${bacaan.surat_ayat} ya 🤍`);
      }
    }
    await selesaikanOnboarding(jid);
    return;
  }

  const nama = getUserName(jid) || 'Sahabat';
  const belumMaju = kosong[0] === ditanya;
  const pertanyaan = PERTANYAAN_ONBOARDING[kosong[0]](nama);
  await kirimPesan(jid, belumMaju ? `Maaf, Dawam belum menangkap 🙏\n\n${pertanyaan}` : pertanyaan);
  console.log(`(Onboarding ${jid}: masih kosong=[${kosong.join(', ')}])`);
}

async function selesaikanOnboarding(jid) {
  const user = getUser(jid);
  setUserState(jid, 'IDLE');
  tandaiInfoJadwal(jid); // user baru sudah diberi tahu jadwal lewat perkenalan di bawah
  await kirimPesan(jid, PESAN_ONBOARDING_SELESAI_TEMPLATE(user.name, user.location, user.target_juz_per_hari));
  await kirimPesan(jid, PESAN_PERKENALAN_PERAN, 1500);

  // Langsung ke langkah pertama.
  if (user.bentuk_bacaan === 'reminder') {
    await kirimPesan(jid, 'Selesai baca, kirim saja surat dan ayatnya, misalnya *Al-Fatihah 1-7*. Langsung Dawam catat 📖', 1500);
  } else {
    router.setKonteks(jid, 'TAWARAN');
    await kirimPesan(jid, 'Mau langsung mulai? Balas *lanjut* buat bacaan pertamamu 📖', 1500);
  }
  console.log(`✅ Onboarding selesai untuk ${jid}.`);
}

// ========== LOGIC PENGIRIMAN BACAAN -- SELALU PERSONAL (§4) ==========
// PENTING: fungsi-fungsi ini HANYA pernah dipanggil dengan jid personal (@s.whatsapp.net),
// TIDAK PERNAH dengan jid grup. Bacaan tidak pernah dikirim ke grup.



// ========== FUNGSI UNTUK AGENT (dipanggil tools.js lewat konteks) ==========
// Sengaja independen dari kirimBacaanArab/kirimBacaanTerjemahSaja di atas
// (yang masih dipakai flow state lama) supaya tidak saling pengaruh selama migrasi bertahap.
// Akan di-cleanup/di-dedup di Step 10 setelah flow lama resmi dibuang.

async function kirimGambarBacaanMentah(jid, bacaan, jenis) {
  const relPath = jenis === 'arab' ? pathArabDariKode(bacaan.kode) : pathIndoDariKode(bacaan.kode);
  const caption = jenis === 'arab'
    ? CAPTION_KARTU_ARAB(bacaan.surat_ayat)
    : CAPTION_KARTU_TERJEMAH(bacaan.surat_ayat);
  try {
    await sock.sendMessage(jid, { image: { url: path.join(__dirname, relPath) }, caption });
    return true;
  } catch (err) {
    console.error(`❌ Gagal kirim bacaan ${jenis} (agent):`, err.message);
    catatEvent(jid, 'KARTU_GAGAL', `${relPath}: ${err.message}`.slice(0, 200));
    peringatkanOperator('kartu', `Kartu ${relPath} gagal terkirim. ${err.message}`);
    return false;
  }
}

function hitungStatusPaceUntukAgent(jid) {
  const sisa = hitungSisaProgressUser(jid);
  if (!sisa.ada_target) return { status: 'NORMAL', selisihTampilan: null };
  return { status: sisa.status, selisihTampilan: sisa.selisih_tampilan };
}

// Jumlah kartu dikirim sekaligus per panggilan kirim_bacaan_lanjutan, sesuai kecepatan
// target user -- user yang targetnya cepat (butuh banyak bacaan/hari) dikirim
// beberapa kartu sekaligus biar tidak keseringan harus minta "lanjut" manual satu-satu.
function tentukanJumlahKartuPerKirim(targetJuzPerHari) {
  const hari = Number(targetJuzPerHari); // "1 juz per N hari"
  if (!hari) return 1; // belum ada target
  if (hari === 1) return 6;
  if (hari === 2) return 4;
  if (hari <= 4) return 3;
  return hari <= 8 ? 2 : 1;
}

function buatCatatanSetelahKirimBacaan(modeArabSaja, statusPace, target, selisihTampilan, suratAyat, namaUser) {
  const sapa = namaUser || 'Sahabat';

  const bagianDasar = `Bacaan "${suratAyat}" sudah terkirim ke ${sapa}. Sebutkan ini di awal balasanmu dengan singkat dan natural (contoh gaya: "${suratAyat} udah terkirim, ${sapa}."), JANGAN pakai kalimat "Barakallahu fiik" atau sejenisnya lagi di sini (itu sudah terkirim terpisah sebelum kartu). PENTING: field selisihTampilan di bawah ini SUDAH khusus progress HARI INI SAJA (bukan total keseluruhan) -- JANGAN sebutkan angka progress total/keseluruhan apapun di sini, walau kamu tahu dari percakapan sebelumnya, karena itu akan membingungkan dan tidak relevan dengan konteks target harian ini.`;

  const bagianMode = modeArabSaja
    ? ' Setelah itu, tawarkan dengan natural apakah mau sekalian dikirim terjemahnya juga (tool kirim_terjemah_bacaan), ATAU langsung lanjut ke kartu berikutnya (tool kirim_bacaan_lanjutan) -- sebut dua opsi ini sebagai pertanyaan singkat di akhir, jangan pisah jadi dua pertanyaan.'
    : ' User sedang mode halangan (terjemah-saja).';

  let bagianPace = '';
  if (statusPace === 'DI_BAWAH_PACE') {
    bagianPace = ` User punya target (1 juz per ${target} hari) dan statusnya "${selisihTampilan}" dari target hari ini (field ini berupa PERSEN dan SUDAH termasuk kata "kurang"/"lebih" di depannya, jangan ditambah kata "kurang" lagi). WAJIB sebutkan angka persen ini APA ADANYA (contoh gaya: "${selisihTampilan} lagi buat target hari ini."), jangan dihitung ulang, jangan menyebut jumlah kartu/halaman. Bilang "tinggal sedikit" HANYA kalau kurangnya 30% atau kurang.`;
  } else if (statusPace === 'SUDAH_CAPAI_PACE') {
    bagianPace = ` User SUDAH mencapai 100% target pace hari ini (1 juz per ${target} hari), malah ${selisihTampilan} dari target. WAJIB sebutkan eksplisit bahwa target hari ini sudah tercapai/100% (jangan cuma tersirat) dan beri apresiasi hangat.`;
  }

  return bagianDasar + bagianMode + bagianPace;
}

// Berapa kartu untuk permintaan ini: angka yang diminta, sisa target hari ini, pilihan tetap user, atau
// mengikuti tempo target.
function tentukanJumlahDiminta(user, { jumlah = null, sampaiTarget = false } = {}) {
  const batasi = (n) => Math.min(MAKS_KARTU_SEKALI_KIRIM, Math.max(1, n));
  if (jumlah) return batasi(jumlah);
  if (sampaiTarget) {
    const sisa = hitungSisaProgressUser(user.jid).selisih_kartu;
    if (sisa > 0) return batasi(sisa);
  }
  return user.kartu_per_kirim ? batasi(user.kartu_per_kirim) : tentukanJumlahKartuPerKirim(user.target_juz_per_hari);
}

// "Al-Mujadalah 1-6" untuk satu surat, "An-Nas 1 s/d Al-Baqarah 5" kalau lintas surat.
function sebutRentangKartu(awal, akhir) {
  if (awal === akhir) return akhir.surat_ayat;
  if (awal.surat_mulai === akhir.surat_selesai) return `${awal.surat_mulai} ${awal.ayat_mulai}-${akhir.ayat_selesai}`;
  return `${awal.surat_mulai} ${awal.ayat_mulai} s/d ${akhir.surat_selesai} ${akhir.ayat_selesai}`;
}

async function kirimBacaanLanjutanUntukAgent(jid, opsi = {}) {
  const user = getUser(jid);

  if (user.bentuk_bacaan === 'reminder' && !opsi.paksaKartu) {
    const teks = `Waktunya tilawah, ${user.name || 'Sahabat'} 📖 Yuk lanjut baca dari mushaf/app kamu sendiri ya, Dawam cuma ngingetin aja.`;
    try {
      await sock.sendMessage(jid, { text: teks });
    } catch (err) {
      console.error('❌ Gagal kirim reminder bacaan:', err.message);
      return { sukses: false, pesan: 'Gagal mengirim reminder.' };
    }
    resetNoResponse(jid);
    setSudahLaporSesiIni(jid, true);
    console.log(`✅ [Agent] Reminder-saja terkirim ke ${jid} (mode bentuk_bacaan='reminder').`);
    return {
      sukses: true,
      mode: 'reminder_saja',
      catatan_untuk_ai: 'User sedang mode reminder-saja (tanpa kartu gambar), jadi posisi TIDAK otomatis bertambah. Kalau user lapor progress manual, cukup tanggapi natural tanpa tool set_posisi_bacaan.',
    };
  }

  const urutanMin = getUrutanMin();
  const urutanMax = getUrutanMax();
  const modeArabSaja = user.mode_baca_arab_saja === 1;
  const jenisDikirim = modeArabSaja ? 'arab' : 'indo';
  const jumlahKartuPerKirim = tentukanJumlahDiminta(user, opsi);

  let urutanSekarang = user.last_sent_bacaan_id || 0;
  let startBacaanId = user.start_bacaan_id || 0;
  const hariIniISO = tanggalHariIniISO();

  let barusanKhatamSekaliSaja = false;
  let bacaanPertamaTerkirim = null;
  let bacaanTerakhirTerkirim = null;
  let jumlahBerhasilTerkirim = 0;
  let kartuLanjutanDikirim = false;

  // Kartu yang tadi baru dibaca sebagian (user lapor ayat di tengah kartu): kirim kartu itu LAGI dulu,
  // baru lanjut ke kartu berikutnya kalau batch-nya lebih dari satu.
  const kartuBelumTuntas = getKartuBelumTuntas(jid);

  for (let i = 0; i < jumlahKartuPerKirim; i++) {
    const ulangKartuSisa = i === 0 && kartuBelumTuntas !== null;
    const urutanSebelumWrap = urutanSekarang + 1;
    let nextUrutan = ulangKartuSisa ? kartuBelumTuntas : urutanSebelumWrap;
    if (!ulangKartuSisa && nextUrutan > urutanMax) nextUrutan = urutanMin;

    const bacaan = getBacaanByUrutan(nextUrutan);
    if (!bacaan) {
      console.log(`⚠️  Bacaan urutan=${nextUrutan} tidak ditemukan (agent), berhenti di tengah batch.`);
      break; // data habis/belum lengkap, hentikan batch tapi tetap lanjut proses yang sudah terkirim
    }

    const terkirim = await kirimGambarBacaanMentah(jid, bacaan, jenisDikirim);
    if (!terkirim) {
      console.log(`⚠️  Gagal kirim 1 kartu di tengah batch (urutan=${nextUrutan}), berhenti di sini.`);
      break;
    }

    if (ulangKartuSisa) {
      // Posisi tidak berubah (user sudah di kartu ini). Kreditnya sudah masuk kalau laporannya hari ini;
      // kalau laporannya hari lain, sisa kartu ini yang dibaca hari ini dihitung 1 kartu.
      setKartuBelumTuntas(jid, null);
      const logHariIni = getLogBacaanHarianByTanggal(jid, hariIniISO);
      const sudahDikredit = logHariIni && logHariIni.bacaan_id_akhir === nextUrutan;
      catatLogBacaanHarian(jid, hariIniISO, nextUrutan, bacaan.surat_ayat, null, sudahDikredit ? 0 : 1);
      kartuLanjutanDikirim = true;
    } else {
      // Khatam: (1) satu putaran penuh dari titik start user (berlaku untuk start di mana pun),
      // atau (2) aturan lama berbasis wrap (menjaga user yang sedang tepat di kartu terakhir).
      const khatamPutaranPenuh = sudahKhatamSetelahKirim(startBacaanId, urutanSekarang, nextUrutan);
      const khatamWrapLama = sudahKhatamSetelahWrap(startBacaanId, urutanSebelumWrap, nextUrutan);
      if (khatamPutaranPenuh || khatamWrapLama) {
        startBacaanId = khatamPutaranPenuh ? nextUrutan : (nextUrutan - 1 < urutanMin ? urutanMax : nextUrutan - 1);
        setStartBacaanId(jid, startBacaanId);
        barusanKhatamSekaliSaja = true;
      }

      updateLastSentBacaanId(jid, nextUrutan);
      catatLogBacaanHarian(jid, hariIniISO, nextUrutan, bacaan.surat_ayat, null); // status final dihitung di akhir batch
      urutanSekarang = nextUrutan;
    }

    bacaanPertamaTerkirim = bacaanPertamaTerkirim || bacaan;
    bacaanTerakhirTerkirim = bacaan;
    jumlahBerhasilTerkirim++;

    // Jeda kecil antar kartu biar tidak kelihatan spam/kebanjiran sekaligus di WA.
    if (i < jumlahKartuPerKirim - 1) await tunggu(700);
  }

  if (jumlahBerhasilTerkirim === 0) {
    return { sukses: false, pesan: 'Gagal mengirim gambar bacaan.' };
  }

  if (!user.tanggal_mulai_baca) {
    setTanggalMulaiBaca(jid, hariIniISO);
  }
  setTanggalTerakhirBaca(jid, hariIniISO);
  resetNoResponse(jid);
  setSudahLaporSesiIni(jid, true);

  // Surat/juz yang tuntas oleh kartu-kartu baru ini (kartu yang dikirim ulang tidak dihitung lagi).
  const kartuBaru = jumlahBerhasilTerkirim - (kartuLanjutanDikirim ? 1 : 0);
  const pencapaian = progres.teksPencapaian(urutanSekarang, kartuBaru);

  // Dicatat di histori supaya AI tahu apa yang baru saja dikirim.
  const rentang = sebutRentangKartu(bacaanPertamaTerkirim, bacaanTerakhirTerkirim);
  simpanChatHistory(jid, 'assistant', `(kartu bacaan terkirim: ${rentang})`);

  // Status pace dihitung SEKALI di akhir batch (bukan tiap kartu), berdasarkan akumulasi
  // total hari ini -- lebih akurat daripada status per-kartu yang bisa berubah2 di tengah.
  const { status: statusPace, selisihTampilan } = hitungStatusPaceUntukAgent(jid);
  console.log(`✅ [Agent] ${jumlahBerhasilTerkirim} kartu ${jenisDikirim} terkirim ke ${jid}, terakhir: ${bacaanTerakhirTerkirim.surat_ayat}`);

  const catatanJumlahKartu = (jumlahBerhasilTerkirim > 1
    ? ' (Beberapa kartu dikirim sekaligus sesuai temponya. JANGAN menyebut jumlah kartunya.)'
    : '') + (kartuLanjutanDikirim
    ? ' (Kartu pertama yang dikirim adalah kartu yang tadi baru dibaca sebagian oleh user -- sebutkan singkat bahwa Dawam kirim lagi kartu tadi supaya bisa dituntaskan, lalu lanjutannya.)'
    : '');

  return {
    sukses: true,
    surat_ayat: rentang,
    juz: bacaanTerakhirTerkirim.juz,
    jenis_dikirim: jenisDikirim,
    barusan_khatam: barusanKhatamSekaliSaja,
    pencapaian,
    catatan_untuk_ai: (barusanKhatamSekaliSaja
      ? `User BARU SAJA KHATAM! Muter penuh dari titik mulainya dan sekarang kembali ke sana. Ucapkan selamat/apresiasi besar atas pencapaian khatamnya dengan hangat, sebelum lanjut ke catatan progress biasa berikut: ${buatCatatanSetelahKirimBacaan(modeArabSaja, statusPace, user.target_juz_per_hari, selisihTampilan, bacaanTerakhirTerkirim.surat_ayat, user.name)}`
      : buatCatatanSetelahKirimBacaan(modeArabSaja, statusPace, user.target_juz_per_hari, selisihTampilan, bacaanTerakhirTerkirim.surat_ayat, user.name)
    ) + catatanJumlahKartu + (pencapaian ? ` Sampaikan juga: "${pencapaian}"` : ''),
  };
}

// Terjemah surat/ayat pilihan user: paling banyak 3 gambar, posisi bacaan tidak berubah.
async function kirimTerjemahPilihan(jid, { surat, ayat, sampai }) {
  const awal = cariBacaanBySuratDanAyat(surat, ayat);
  if (!awal) return { sukses: false, pesan: `Tidak ada "${surat}" ayat ${ayat}.` };
  const akhir = (sampai && cariBacaanBySuratDanAyat(surat, sampai)) || awal;
  let terakhir = null;
  for (let u = awal.urutan; u <= Math.min(akhir.urutan, awal.urutan + 2); u++) {
    const bacaan = getBacaanByUrutan(u);
    if (!bacaan || !(await kirimGambarBacaanMentah(jid, bacaan, 'indo'))) break;
    terakhir = bacaan;
  }
  if (!terakhir) return { sukses: false, pesan: 'Gagal mengirim gambar terjemah.' };
  const rentang = sebutRentangKartu(awal, terakhir);
  simpanChatHistory(jid, 'assistant', `(terjemah terkirim: ${rentang})`);
  return {
    sukses: true,
    surat_ayat: rentang,
    catatan_untuk_ai: `Terjemah ${rentang} sudah terkirim.${akhir.urutan > terakhir.urutan ? ' Rentangnya panjang, baru sebagian yang dikirim; tawarkan lanjutannya.' : ''}`,
  };
}

async function kirimTerjemahBacaanUntukAgent(jid, pilihan) {
  if (pilihan) return kirimTerjemahPilihan(jid, pilihan);
  const user = getUser(jid);
  const bacaan = getBacaanByUrutan(user.last_sent_bacaan_id);
  if (!bacaan) {
    return { sukses: false, pesan: 'Belum ada bacaan Arab yang terkirim sebelumnya untuk diterjemahkan.' };
  }

  const terkirim = await kirimGambarBacaanMentah(jid, bacaan, 'indo');
  if (!terkirim) {
    return { sukses: false, pesan: 'Gagal mengirim gambar terjemah.' };
  }
  setSudahLaporSesiIni(jid, true);

  const { status: statusPace, selisihTampilan } = hitungStatusPaceUntukAgent(jid);
  let catatan = 'Terjemah sudah terkirim.';
  if (statusPace === 'DI_BAWAH_PACE') {
    catatan += ` User masih ${selisihTampilan} dari target (1 juz per ${user.target_juz_per_hari} hari), tawarkan lanjut baca kartu berikutnya.`;
  } else if (statusPace === 'SUDAH_CAPAI_PACE') {
    catatan += ` User sudah capai pace hari ini, malah ${selisihTampilan} dari target. Beri apresiasi dan cukupkan sesi.`;
  }

  console.log(`✅ [Agent] Terjemah terkirim ke ${jid}: ${bacaan.surat_ayat}`);
  return { sukses: true, surat_ayat: bacaan.surat_ayat, catatan_untuk_ai: catatan };
}

// ---- Lelang Isya (poin 1): kirim card LANJUTAN milik pemilikJid, tapi PERSONAL ke penerimaJid ----
async function kirimCardLelangPersonal(penerimaJid, pemilikJid) {
  const pemilik = getUser(pemilikJid);
  const urutanMin = getUrutanMin();
  const urutanMax = getUrutanMax();
  let nextUrutan = (pemilik.last_sent_bacaan_id || 0) + 1;
  if (nextUrutan > urutanMax) nextUrutan = urutanMin;

  const bacaan = getBacaanByUrutan(nextUrutan);
  if (!bacaan) {
    return { sukses: false, pesan: 'Data bacaan pemilik card tidak ditemukan.' };
  }

  const jenisDikirim = pemilik.mode_baca_arab_saja === 1 ? 'arab' : 'indo';
  const terkirim = await kirimGambarBacaanMentah(penerimaJid, bacaan, jenisDikirim);
  if (!terkirim) {
    return { sukses: false, pesan: 'Gagal mengirim gambar card lelang.' };
  }

  console.log(`✅ [Lelang] Card ${pemilik.name || pemilikJid} (${bacaan.surat_ayat}) dikirim personal ke ${penerimaJid}`);
  return { sukses: true, surat_ayat: bacaan.surat_ayat };
}

// ---- Broadcast tawaran lelang ke grup, dipanggil cron jam 19:00 SEBELUM rekap harian ----
async function kirimTawaranLelangKeGrup(groupJid) {
  const diBawahPace = getAnggotaDiBawahPaceHariIni(groupJid);

  // Tetap siapkan data lelang di belakang layar (biar klaim_card_kawan tetap bisa jalan),
  // TAPI teks pengumuman lelang ke grup dihilangkan dulu.
  if (diBawahPace.length > 0) {
    setTawaranLelangGrup(groupJid, diBawahPace);
  }

  // Jumat sudah ada rekap pekanan jam 16:00, tidak perlu rekap harian lagi.
  if (new Date(Date.now()).getDay() === 5) return;
  await kirimRekapHarianKeGrup(groupJid, false);
}



// ========== PESAN PROAKTIF HARIAN (aturan di notifikasi.js) ==========

// Satu-satunya pesan harian ke user: pengingat shalat dan tawaran tilawah digabung. Frekuensinya turun
// sendiri kalau user lama tidak membalas. Return true kalau ada pesan yang terkirim.
async function kirimPengingat(slot, jid, sekarang = new Date()) {
  const user = getUser(jid);
  if (user.is_registered !== 1 || user.is_active !== 1 || user.state === 'ONBOARDING') return false;

  const hariIni = tanggalHariIniISO();
  const sisa = hitungSisaProgressUser(jid);
  const targetTercapai = sisa.ada_target
    ? sisa.status !== 'DI_BAWAH_PACE'
    : user.tanggal_terakhir_baca === hariIni;
  const rencana = notifikasi.rencanaPengingat({
    user,
    slot,
    hariDiam: hitungHariDiam(user),
    hariMinggu: sekarang.getDay(),
    hariIni,
    jamAktif: getJamAktifUser(jid),
    targetTercapai,
    jeda: sedangJeda(user),
  });

  // Jumat: laki-laki sudah dapat pengingat Jumat, tidak perlu pengingat shalat Dzuhur lagi.
  if (slot === 'dzuhur' && sekarang.getDay() === 5 && user.gender === 'L' && user.reminder_jumat_laki_aktif !== 0) {
    rencana.sholat = false;
    rencana.kirim = rencana.pamit || rencana.tilawah || rencana.kahfi || rencana.rekap;
  }
  if (!rencana.kirim) return false;

  const bacaan = getBacaanByUrutan(user.last_sent_bacaan_id);
  const infoJadwal = !rencana.pamit && !user.info_jadwal_pada
    && !user.slot_pengingat && user.sholat_lima_waktu !== 1;
  const tanyaSuci = rencana.tilawah && notifikasi.perluTanyaSuci(user, tanggalMundurISO(7));
  const pesan = notifikasi.susunPesan(
    rencana,
    slot,
    {
      nama: user.name,
      posisi: bacaan?.surat_ayat || null,
      persenHariIni: sisa.persen_target_hari_ini ?? null,
      streak: progres.hitungStreak(jid),
      rekap: rencana.rekap ? progres.rekapPribadi(jid) : null,
      modeReminder: user.bentuk_bacaan === 'reminder',
      modeTerjemah: user.mode_baca_arab_saja === 0,
      tanyaSuci,
      infoHaid: user.gender === 'P' && !user.waktu_tawaran_terakhir,
      infoJadwal,
    },
    sekarang.getDate() + notifikasi.NAMA_SLOT.indexOf(slot)
  );

  await sock.sendMessage(jid, { text: pesan });
  simpanChatHistory(jid, 'assistant', pesan);
  if (rencana.pamit) tandaiPamit(jid);
  if (infoJadwal) tandaiInfoJadwal(jid);
  if (tanyaSuci) tandaiDitanyaSuci(jid);
  if (rencana.tilawah) {
    router.setKonteks(jid, 'TAWARAN');
    setSudahLaporSesiIni(jid, false);
    setWaktuTawaranTerakhir(jid, sekarang.toISOString());
  }
  const isi = ['pamit', 'sholat', 'tilawah', 'kahfi', 'rekap'].filter((k) => rencana[k]).join('+');
  catatEvent(jid, rencana.pamit ? 'PAMIT' : 'PROAKTIF', `${slot}|${rencana.tingkat}|${isi}`);
  console.log(`✅ Pengingat ${slot} (${rencana.tingkat}: ${isi}) terkirim ke ${jid}`);
  return true;
}

// ========== REMINDER JUMAT KHUSUS LAKI-LAKI (poin 5) ==========
// 15 menit sebelum waktu Dzuhur Jumat, HANYA untuk gender L, pesan khusus sholat Jumat
// (bukan reminder Dzuhur biasa yang generik).

async function kirimReminderJumatLaki(jid) {
  const nama = getUserName(jid) || 'Sahabat Dawam';
  const teks = `Assalamu'alaikum, ${nama} 🕌\n\n15 menit lagi menuju waktu sholat Jumat. Yuk bersiap, segerakan ke masjid ya, Akhi.`;
  await sock.sendMessage(jid, { text: teks });
  simpanChatHistory(jid, 'assistant', teks);
  catatEvent(jid, 'PROAKTIF', 'jumat_laki');
  console.log(`✅ Reminder Jumat (laki-laki) terkirim ke ${jid}`);
  return true;
}

// ========== GRUP: MURNI RUANG SOSIAL (phase 3) ==========
// Bacaan TIDAK PERNAH dikirim ke grup. Grup cuma tempat lapor progress,
// saling menyemangati, dan ngobrol soal tilawah. Bot silent di grup kecuali
// di-tag/mention/reply, atau sedang dalam flow setup yang aktif.

async function handleIncomingGroupMessage(groupJid, senderJid, text, message) {
  const group = getGroup(groupJid);
  const ditag = apakahBotDitag(message);

  // Keyword aktivasi grup -- siapa saja di grup bisa trigger setup
  if (adalahAktivasi(text) && (!group || group.is_aktif === 0)) {
    aktifkanGroup(groupJid);

    // Ambil roster lengkap grup via Baileys, supaya SEMUA anggota tercatat di
    // group_members sejak hari pertama -- bukan cuma yang pernah ngetik di grup.
    // JANGAN insert senderJid mentah di sini -- biarkan roster (sudah dinormalisasi
    // ke @s.whatsapp.net) jadi satu-satunya sumber, supaya tidak ada duplikasi JID
    // untuk orang yang sama (kasus Mirza: @lid vs @s.whatsapp.net).
    try {
      const metadata = await sock.groupMetadata(groupJid);
      const participantJids = (metadata.participants || [])
        .map(normalizeParticipantJid)
        .filter((jid) => !apakahJidBot(jid)); // bot sendiri tidak dihitung sebagai anggota
      for (const participantJid of participantJids) {
        tambahAnggotaGroup(groupJid, participantJid);
      }
      console.log(`✅ Roster grup ${groupJid} diambil: ${participantJids.length} anggota tercatat (bot dikecualikan).`);
    } catch (err) {
      console.error('❌ Gagal ambil groupMetadata saat aktivasi:', err.message);
    }

    let pesan = await groqAI.generatePerkenalanGroupSosial();
    if (!pesan) pesan = PESAN_GROUP_SETUP_FALLBACK;
    await sock.sendMessage(groupJid, { text: pesan });
    console.log(`✅ Grup ${groupJid} aktif sebagai ruang sosial.`);

    // Ajak orang yang mengaktifkan grup untuk onboarding personal dulu,
    // kalau dia belum terdaftar di chat pribadi.
    if (!isUserRegistered(senderJid)) {
      try {
        await sock.sendMessage(senderJid, {
          text: `Assalamu'alaikum 🌙 Terima kasih sudah mengaktifkan Dawam di grup tadi!\n\nSupaya Dawam bisa kenalan dan temani tilawah harianmu secara personal juga, yuk kirim kata *"dawam"* di chat pribadi ini ya 😊`,
        });
        console.log(`✅ Ajakan onboarding personal terkirim ke ${senderJid} (pengaktivasi grup ${groupJid}).`);
      } catch (err) {
        console.error('❌ Gagal kirim ajakan onboarding personal ke pengaktivasi grup:', err.message);
      }
    }

    return;
  }

  if (!group || group.is_aktif === 0) {
    // Grup belum aktif dan bukan keyword aktivasi -> selalu silent.
    return;
  }

  if (!ditag) {
    // Grup sudah aktif tapi bot tidak di-tag -> tetap silent, sesuai requirement
    // "jangan muncul terus, cuma pas di-tag". Tidak ada state grup yang menunggu
    // jawaban spesifik tanpa tag, karena grup tidak punya flow kirim-bacaan/tawaran.
    return;
  }

  // Normalisasi senderJid juga di sini -- kalau WA kirim dalam bentuk @lid padahal
  // orang ini sudah tercatat sebagai @s.whatsapp.net (dari roster/onboarding), JANGAN
  // bikin entitas baru. Coba cari existing match dulu sebelum insert.
  const senderJidTernormalisasi = await resolveSenderJidViaGroupMetadata(groupJid, senderJid);
  tambahAnggotaGroup(groupJid, senderJidTernormalisasi);
  setGroupSosialJikaBelumAda(senderJidTernormalisasi, groupJid);
  catatInteraksi(senderJidTernormalisasi);
  await routeGroupMessage(groupJid, senderJidTernormalisasi, text);
}
// Buang "@nomorbot" dari teks supaya tidak ikut terbaca sebagai isi pesan.
function buangMentionBot(teks) {
  return teks
    .replace(/@(\d+)/g, (utuh, nomor) => (apakahJidBot(`${nomor}@x`) ? '' : utuh))
    .trim();
}

async function routeGroupMessage(groupJid, senderJid, teksMentah) {
  const text = buangMentionBot(teksMentah);
  const namaSender = getUserName(senderJid) || null;
  const senderBelumOnboarding = !isUserRegistered(senderJid);

  if (!text) {
    await sock.sendMessage(groupJid, { text: 'Iya, ada yang bisa Dawam bantu? 😊' });
    return;
  }

  simpanChatHistory(groupJid, 'user', `${namaSender || 'Seseorang'}: ${text}`, senderJid);

  const konteks = {
    groupJid,
    senderJid,
    kirimKeGrup: async (targetGroupJid, text) => {
      try {
        await sock.sendMessage(targetGroupJid, { text });
        return true;
      } catch (err) {
        console.error('❌ Gagal kirim ke grup (broadcast):', err.message);
        return false;
      }
    },
    kirimRekapHarian: async (targetGroupJid) => kirimRekapHarianKeGrup(targetGroupJid, true),
    apakahAdmin: () => apakahAdminGrup(groupJid, senderJid),
    kirimTagKeGrup: (targetGroupJid, pesan, jidList) => kirimTagKeGrup(targetGroupJid, pesan, jidList),
    ambilTawaranLelangAktif: (targetGroupJid, namaTarget) => ambilTawaranLelangAktif(targetGroupJid, namaTarget),
    kirimCardLelangPersonal: (penerimaJid, pemilikJid) => kirimCardLelangPersonal(penerimaJid, pemilikJid),
    tandaiTawaranSudahDiklaim: (targetGroupJid, userJid) => tandaiTawaranSudahDiklaim(targetGroupJid, userJid),
  };

  // Laporan bacaan yang jelas dicatat langsung tanpa AI.
  const balasanCepat = await laporCepatGrup(senderJid, text);
  if (balasanCepat) {
    await sock.sendMessage(groupJid, { text: balasanCepat });
    simpanChatHistory(groupJid, 'assistant', balasanCepat);
    catatAktivitasGroup(groupJid, senderJid, 'LAPOR_PROGRESS', text.slice(0, 200));
    return;
  }

  tandaiMengetik(groupJid);
  const hasil = await jalankanAgentDawam({
    systemPrompt: buatPromptGrup(namaSender, senderBelumOnboarding),
    tools: TOOLS_GRUP,
    historiChat: getChatHistory(groupJid, 15),
    pesanBaru: text,
    eksekutorTools: EKSEKUTOR_GRUP,
    konteks,
  });

  if (hasil.error || !hasil.jawabanFinal) {
    console.log(`⚠️  Agent grup gagal/kosong untuk ${groupJid}: ${hasil.error}`);
    catatEvent(groupJid, 'AI_GAGAL', String(hasil.error).slice(0, 200));
    peringatkanOperator('ai', `AI gagal menjawab di grup. ${hasil.error}`);
    await sock.sendMessage(groupJid, { text: PESAN_AGENT_GANGGUAN });
    return;
  }

  await sock.sendMessage(groupJid, { text: hasil.jawabanFinal });
  simpanChatHistory(groupJid, 'assistant', hasil.jawabanFinal);
  catatAktivitasGroup(groupJid, senderJid, 'PESAN_GRUP', text.slice(0, 200));
}

// null = bukan laporan yang jelas (atau perlu ditanya dulu): serahkan ke AI grup.
async function laporCepatGrup(senderJid, teks) {
  if (!isUserRegistered(senderJid)) return null;
  const laporan = parseLaporan(teks, resolveNamaSurat);
  if (!laporan || laporan.jenis === 'JUZ') return null;
  const tanggal = laporan.tanggal ? { tanggal_relatif: laporan.tanggal } : {};
  const konteks = { senderJid, giliranId: `grup-${Date.now()}` };
  const hasil = laporan.jenis === 'HALAMAN'
    ? await EKSEKUTOR_GRUP.lapor_bacaan_manual({ jumlah_halaman: laporan.jumlah, ...tanggal }, konteks)
    : await EKSEKUTOR_GRUP.lapor_bacaan_by_ayat({
      nama_surat: laporan.sampai.surat,
      nomor_ayat: laporan.sampai.ayat,
      ...(laporan.dari ? { dari_nama_surat: laporan.dari.surat, dari_nomor_ayat: laporan.dari.ayat } : {}),
      ...(laporan.murajaah ? { murajaah: true } : {}),
      ...tanggal,
    }, konteks);
  if (!hasil.sukses) return null;
  const persen = hasil.persen_target_hari_ini;
  const target = !hasil.untuk_kemarin && persen !== null && persen !== undefined ? ` Target hari ini ${Math.min(persen, 100)}%.` : '';
  return `Tercatat ✅ ${getUserName(senderJid) || 'Sahabat'}.${target}${hasil.pencapaian ? `\n${hasil.pencapaian}` : ''}`;
}

// Kalau status admin tidak bisa dipastikan, anggap boleh supaya fitur tidak macet.
async function apakahAdminGrup(groupJid, senderJid) {
  try {
    const peserta = (await sock.groupMetadata(groupJid)).participants || [];
    if (!peserta.some((p) => p.admin)) return true;
    return peserta.some((p) => p.admin && (p.id === senderJid || p.phoneNumber === senderJid));
  } catch (err) {
    console.error('❌ Gagal cek admin grup:', err.message);
    return true;
  }
}

// ---- Rekap MINGGUAN asli ke grup aktif, tiap Jumat (poin 2) ----
// Beda dari rekap harian: agregat 7 hari terakhir per anggota, lebih deskriptif.
let groupMotivasiSchedulerSudahDiset = false;

function setupGroupMotivasiScheduler() {
  if (groupMotivasiSchedulerSudahDiset) return;
  groupMotivasiSchedulerSudahDiset = true;

  jadwalkan(INTERVAL_CRON_MOTIVASI_GROUP, async () => {
    console.log('\n📅 Mengirim rekap mingguan ke grup aktif...');
    const grupAktif = getAllGroupsAktif();

    if (grupAktif.length === 0) {
      console.log('(Tidak ada grup aktif saat ini)');
      return;
    }

    await untukSetiapJid('Rekap mingguan', grupAktif.map((g) => g.jid), async (groupJid) => {
      const teksRekap = rekap.formatRekapMingguan(groupJid);
      if (!teksRekap) {
        console.log(`(Grup ${groupJid}: belum ada anggota aktivasi, rekap mingguan dilewati.)`);
        return;
      }

      let kalimatPenutup = await groqAI.generateKalimatMotivasiRekapHarian(false);
      const pesanFinal = kalimatPenutup ? `${teksRekap}\n\n${kalimatPenutup}` : teksRekap;

      await sock.sendMessage(groupJid, { text: pesanFinal });
      setGroupWaktuMotivasiTerakhir(groupJid, new Date().toISOString());
      console.log(`✅ Rekap mingguan terkirim ke grup ${groupJid}`);
    });
  });

  console.log(`🕒 Group rekap mingguan scheduler diset (${INTERVAL_CRON_MOTIVASI_GROUP}).`);
}

// ---- Rekap harian progress ke grup aktif, jam 20:00 (poin 1) ----
let rekapHarianSchedulerSudahDiset = false;

let lelangIsyaSchedulerSudahDiset = false;

function setupLelangIsyaScheduler() {
  if (lelangIsyaSchedulerSudahDiset) return;
  lelangIsyaSchedulerSudahDiset = true;

  jadwalkan(INTERVAL_CRON_LELANG_ISYA, async () => {
    console.log('\n🔔 Mengirim tawaran lelang Isya ke grup aktif...');
    const grupAktif = getAllGroupsAktif();

    if (grupAktif.length === 0) {
      console.log('(Tidak ada grup aktif saat ini)');
      return;
    }

    await untukSetiapJid('Lelang Isya', grupAktif.map((g) => g.jid), kirimTawaranLelangKeGrup);
  });

  console.log(`🕒 Lelang Isya scheduler diset (${INTERVAL_CRON_LELANG_ISYA}).`);
}

function setupRekapHarianScheduler() {
  if (rekapHarianSchedulerSudahDiset) return;
  rekapHarianSchedulerSudahDiset = true;

  jadwalkan(INTERVAL_CRON_REKAP_HARIAN, async () => {
    console.log('\n📊 Mengirim rekap harian ke grup aktif...');
    const grupAktif = getAllGroupsAktif();

    if (grupAktif.length === 0) {
      console.log('(Tidak ada grup aktif saat ini)');
      return;
    }

    await untukSetiapJid('Rekap harian', grupAktif.map((g) => g.jid), (groupJid) =>
      kirimRekapHarianKeGrup(groupJid, false)
    );
  });

  console.log(`🕒 Rekap harian scheduler diset (${INTERVAL_CRON_REKAP_HARIAN}).`);
}

// Dipakai cron DAN trigger manual (lewat tool grup) -- satu sumber logic. Tidak menandai siapa pun.
async function kirimRekapHarianKeGrup(groupJid, modeManual) {
  const teksRekap = rekap.formatRekapHarian(groupJid);
  if (!teksRekap) {
    console.log(`(Rekap harian grup ${groupJid} dilewati -- belum ada anggota yang aktivasi.)`);
    return { terkirim: false, jidUntukMention: [] };
  }

  const kalimatMotivasi = await groqAI.generateKalimatMotivasiRekapHarian(false);
  const pesanFinal = kalimatMotivasi ? `${teksRekap}\n\n${kalimatMotivasi}` : teksRekap;

  try {
    await sock.sendMessage(groupJid, { text: pesanFinal });
    console.log(`✅ Rekap harian terkirim ke grup ${groupJid} (manual=${modeManual})`);
    return { terkirim: true, jidUntukMention: [] };
  } catch (err) {
    console.error('❌ Gagal kirim rekap harian ke grup:', err.message);
    return { terkirim: false, jidUntukMention: [] };
  }
}

// Kirim pesan ke grup dengan mention anggota tertentu -- generik, dipakai untuk
// berbagai kriteria tag (belum aktivasi, belum baca hari ini, orang spesifik, dll),
// AI yang tentukan jidList-nya dari data get_rekap_progress_grup.
async function kirimTagKeGrup(groupJid, pesanPembuka, jidList) {
  const tagText = jidList.map((jid) => `@${jid.split('@')[0]}`).join(' ');
  const teks = `${pesanPembuka}\n\n${tagText}`;
  try {
    await sock.sendMessage(groupJid, { text: teks, mentions: jidList });
    console.log(`✅ Tag terkirim ke grup ${groupJid} untuk ${jidList.length} orang.`);
    return true;
  } catch (err) {
    console.error('❌ Gagal kirim tag ke grup:', err.message);
    return false;
  }
}

// ========== JUMAT AL-KAHFI (poin 3) ==========
// Tiap Jumat pagi, tawarkan mulai/lanjut cicilan Al-Kahfi -- terpisah dari progress
// khataman utama. Posisi disimpan di last_sent_alkahfi_id (bukan last_sent_bacaan_id).

async function kirimCardAlkahfiLanjutan(jid) {
  const user = getUser(jid);
  let nextUrutan = (user.last_sent_alkahfi_id || 0) + 1;

  let bacaan = getBacaanAlkahfiByUrutan(nextUrutan);
  if (!bacaan) {
    // Habis/belum ada urutan berikutnya dalam rentang Al-Kahfi -- mulai dari awal lagi.
    bacaan = cariBacaanBySuratLike('Al-Kahf');
    if (!bacaan) {
      return { sukses: false, pesan: 'Data bacaan Al-Kahfi tidak ditemukan di database.' };
    }
    nextUrutan = bacaan.urutan;
  }

  // Mode terjemah-saja (haid): kirim terjemahnya, sama seperti bacaan harian.
  const pathGambar = user.mode_baca_arab_saja === 0 ? pathIndoDariKode(bacaan.kode) : pathArabDariKode(bacaan.kode);
  try {
    await sock.sendMessage(jid, {
      image: { url: path.join(__dirname, pathGambar) },
      caption: `Lanjutan Al-Kahfi untukmu (${bacaan.surat_ayat}) 🤍`,
    });
  } catch (err) {
    console.error('❌ Gagal kirim card Al-Kahfi:', err.message);
    catatEvent(jid, 'KARTU_GAGAL', `${pathGambar}: ${err.message}`.slice(0, 200));
    peringatkanOperator('kartu', `Kartu Al-Kahfi ${pathGambar} gagal terkirim. ${err.message}`);
    return { sukses: false, pesan: 'Gagal mengirim gambar.' };
  }

  updateLastSentAlkahfiId(jid, nextUrutan);
  setTanggalTerakhirAlkahfi(jid, tanggalHariIniISO());
  console.log(`✅ Card Al-Kahfi terkirim ke ${jid}: ${bacaan.surat_ayat} (kode=${bacaan.kode}, urutan=${nextUrutan})`);
  return { sukses: true, surat_ayat: bacaan.surat_ayat };
}

// ========== BACKUP DATABASE HARIAN ==========

// Salinan konsisten selagi bot jalan. Folder backups/ masih di server yang sama: salin juga ke luar VPS.
async function backupDatabase() {
  if (process.env.DAWAM_DB_PATH === ':memory:') return null;
  const folder = process.env.DAWAM_BACKUP_DIR || path.join(__dirname, 'backups');
  fs.mkdirSync(folder, { recursive: true });
  const tujuan = path.join(folder, `dawam-${tanggalHariIniISO()}.db`);
  await db.backup(tujuan);
  const semua = fs.readdirSync(folder).filter((f) => /^dawam-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of semua.slice(0, -BACKUP_DISIMPAN)) fs.unlinkSync(path.join(folder, f));
  console.log(`💾 Backup database: ${tujuan}`);
  return tujuan;
}

let backupSchedulerSudahDiset = false;

function setupBackupScheduler() {
  if (backupSchedulerSudahDiset) return;
  backupSchedulerSudahDiset = true;

  jadwalkan(INTERVAL_CRON_STATISTIK, async () => {
    const operator = power.operatorJid();
    if (!operator) return;
    for (const bagian of power.pecahPesan(susunStatistik())) await sock.sendMessage(operator, { text: bagian });
  });

  jadwalkan(INTERVAL_CRON_BACKUP, async () => {
    try {
      await backupDatabase();
    } catch (err) {
      console.error('❌ Backup database gagal:', err.message);
      peringatkanOperator('backup', `Backup database gagal. ${err.message}`);
    }
  });

  console.log(`🕒 Backup database diset (${INTERVAL_CRON_BACKUP}).`);
}

// ========== DIGEST FEEDBACK POWER USER KE OPERATOR ==========

// Dipakai power.js untuk kirim digest & kabar "feedback selesai" (tanpa power.js pegang socket).
const depsPower = {
  kirim: (jid, text) => sock.sendMessage(jid, { text }),
};

let digestSchedulerSudahDiset = false;

function setupFeedbackDigestScheduler() {
  if (digestSchedulerSudahDiset) return;
  digestSchedulerSudahDiset = true;

  if (!power.operatorJid()) {
    console.log('⚠️  OPERATOR_NUMBER belum diset/valid di .env, digest feedback power user tidak dijadwalkan.');
    return;
  }

  // Kalau pengiriman gagal (mis. koneksi WA baru putus), coba SEKALI lagi 10 menit kemudian.
  // Feedback tidak hilang: baru ditandai terkirim setelah berhasil.
  const jalankanDigest = async () => {
    const r = await power.kirimDigest(depsPower);
    if (r.status === 'GAGAL') {
      const ulang = setTimeout(() => {
        power.kirimDigest(depsPower).catch((err) => console.error('❌ Ulang digest feedback gagal:', err));
      }, 10 * 60 * 1000);
      ulang.unref?.();
    }
  };

  let ekspresi = process.env.FEEDBACK_DIGEST_CRON || power.CRON_DIGEST_DEFAULT;
  try {
    jadwalkan(ekspresi, jalankanDigest);
  } catch (err) {
    console.error(`❌ FEEDBACK_DIGEST_CRON "${ekspresi}" tidak valid (${err.message}), pakai ${power.CRON_DIGEST_DEFAULT}.`);
    ekspresi = power.CRON_DIGEST_DEFAULT;
    jadwalkan(ekspresi, jalankanDigest);
  }
  console.log(`🕒 Scheduler digest feedback power user diset (${ekspresi}).`);

  // Bot mati/restart tepat di jam kirim: susul begitu hidup lagi (jeda sebentar biar koneksi stabil).
  const timer = setTimeout(() => {
    power.susulDigestJikaTerlewat(depsPower, ekspresi).catch((err) => console.error('❌ Susul digest feedback gagal:', err));
  }, 10_000);
  timer.unref?.();
}

// ========== SCHEDULER OTOMATIS PERSONAL (existing, tidak berubah) ==========

// Dicek tiap menit: waktu sholat dihitung per domisili user. Yang sudah dikirimi hari ini dilewati
// (dicek ke tabel events, jadi aman walau bot restart).
const sudahDicoba = new Set(); // "tanggal|jid|label": sudah ditangani proses ini
const jumlahGagal = new Map(); // kunci -> berapa kali gagal terkirim
const MAKS_PERCOBAAN = 5; // dicoba lagi menit berikutnya selama masih dalam jendela waktunya
const JEDA_SETELAH_CHAT_MENIT = 10; // user yang sedang mengobrol tidak dipotong pengingat
let jadwalSedangJalan = false;

function daftarKirimSekarang(sekarang) {
  const tanggal = tanggalISO(sekarang);
  const daftar = [];
  const tambah = (user, label, kirim) => {
    const kunci = `${tanggal}|${user.jid}|${label}`;
    if (sudahDicoba.has(kunci) || sudahDikirimPada(user.jid, label, tanggal)) return;
    daftar.push({ jid: user.jid, label, kunci, kirim });
  };
  for (const user of getAllUsers()) {
    if (user.is_registered !== 1 || user.is_active !== 1 || user.state === 'ONBOARDING') continue;
    const waktu = jadwal.waktuSholat(user.location, tanggal);
    // Ditunda, bukan dibatalkan: dicek lagi menit berikutnya.
    const sedangMengobrol = baruSajaChat(user.jid, JEDA_SETELAH_CHAT_MENIT);
    for (const slot of sedangMengobrol ? [] : notifikasi.NAMA_SLOT) {
      if (jadwal.sudahWaktunya(waktu[slot], sekarang)) tambah(user, slot, () => kirimPengingat(slot, user.jid, sekarang));
    }
    // Jumat: laki-laki diingatkan 15 menit sebelum Dzuhur.
    if (sekarang.getDay() === 5 && user.gender === 'L' && user.reminder_jumat_laki_aktif !== 0
        && sekarang < waktu.dzuhur && jadwal.sudahWaktunya(waktu.dzuhur, sekarang, -15)
        && notifikasi.tingkatUser(hitungHariDiam(user)) !== 'TIDUR') {
      tambah(user, 'jumat_laki', () => kirimReminderJumatLaki(user.jid));
    }
  }
  return daftar;
}

// Pengingat sekali jalan yang diminta user sendiri.
async function kirimPengingatTunda(jid) {
  const user = getUser(jid);
  tandaiPengingatTerkirim(jid);
  if (user.is_active !== 1) return false;
  const ajakan = user.bentuk_bacaan === 'reminder'
    ? 'Selesai baca, kirim surat dan ayatnya ya.'
    : 'Balas *lanjut* kalau mau Dawam kirim bacaannya.';
  const pesan = `Hai ${user.name || 'Sahabat'} 🤍 Ini pengingat yang kamu minta, waktunya tilawah.\n\n${ajakan}`;
  await sock.sendMessage(jid, { text: pesan });
  simpanChatHistory(jid, 'assistant', pesan);
  router.setKonteks(jid, 'TAWARAN');
  catatEvent(jid, 'PROAKTIF', 'tunda');
  return true;
}

async function jalankanJadwalSholat(sekarang = new Date(Date.now())) {
  if (jadwalSedangJalan) return; // putaran sebelumnya belum selesai mengirim
  jadwalSedangJalan = true;
  try {
    for (const tunda of getPengingatJatuhTempo(sekarang)) {
      await untukSetiapJid('Pengingat sekali', [tunda.user_jid], kirimPengingatTunda);
    }
    for (const tugas of daftarKirimSekarang(sekarang)) {
      sudahDicoba.add(tugas.kunci);
      await untukSetiapJid(`Pengingat ${tugas.label}`, [tugas.jid], async () => {
        try {
          return await tugas.kirim();
        } catch (err) {
          const gagal = (jumlahGagal.get(tugas.kunci) || 0) + 1;
          jumlahGagal.set(tugas.kunci, gagal);
          if (gagal < MAKS_PERCOBAAN) sudahDicoba.delete(tugas.kunci);
          throw err;
        }
      });
    }
  } finally {
    jadwalSedangJalan = false;
  }
}

let schedulerSudahDiset = false;

function setupScheduler() {
  if (schedulerSudahDiset) {
    console.log('(Scheduler sudah pernah diset sebelumnya, dilewati biar ga dobel)');
    return;
  }
  schedulerSudahDiset = true;
  jadwalkan(INTERVAL_CRON_JADWAL_SHOLAT, () => jalankanJadwalSholat());
  console.log('🕒 Pengingat harian diset: dicek tiap menit sesuai waktu sholat domisili user.');
}

// ========== COMMAND MANUAL VIA TERMINAL (existing, tidak berubah) ==========

function printHelp() {
  console.log('Bot siap.');
  console.log(`Catatan: user harus chat "${KEYWORD_AKTIVASI}" dulu dari WhatsApp-nya supaya teraktivasi.\n`);
  console.log('Command yang bisa dipakai di terminal ini:');
  console.log('  (mengikuti aturan notifikasi: tidak semua user dikirimi di tiap waktu)');
  console.log('  subuh   -> trigger reminder Subuh ke semua user yang sudah aktivasi');
  console.log('  dzuhur  -> trigger reminder Dzuhur ke semua user yang sudah aktivasi');
  console.log('  ashar   -> trigger reminder Ashar ke semua user yang sudah aktivasi');
  console.log('  maghrib -> trigger reminder Maghrib ke semua user yang sudah aktivasi');
  console.log('  isya    -> trigger reminder Isya ke semua user yang sudah aktivasi');
  console.log('  help    -> tampilkan daftar command ini lagi\n');
}

process.stdin.on('data', async (data) => {
  const input = data.toString().trim().toLowerCase();
  const waktuSholatValid = ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'];

  if (waktuSholatValid.includes(input)) {
    if (!sock) {
      console.log('Bot belum siap, tunggu koneksi dulu.');
      return;
    }
    const targets = getRegisteredTargets();
    if (targets.length === 0) {
      console.log('⚠️  Belum ada user yang teraktivasi (chat "dawam" dulu dari WhatsApp).');
      return;
    }
    await untukSetiapJid(`Reminder ${input}`, targets, (jid) => kirimPengingat(input, jid));
  } else if (input === 'help') {
    printHelp();
  } else if (input) {
    console.log(`Command "${input}" tidak dikenali. Ketik "help" untuk lihat daftar command.`);
  }
});

startBot().catch((err) => {
  console.error('❌ Gagal menjalankan bot, keluar supaya di-restart pm2:', err);
  process.exit(1);
});