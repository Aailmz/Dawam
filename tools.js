const db = require('./db');
const power = require('./power');
const { JUMLAH_AYAT } = require('./surat');
const notifikasi = require('./notifikasi');
const progres = require('./progres');
const jadwal = require('./jadwal');

// Cooldown in-memory untuk tool yang menulis ke grup, supaya satu orang tidak bisa membuat bot
// spam grup. cekCooldown = sisa ms (0 kalau boleh); tandaiCooldown dipanggil SETELAH berhasil kirim.
const terakhirDipakai = new Map();
function cekCooldown(kunci, jedaMs) {
  const sisa = (terakhirDipakai.get(kunci) || 0) + jedaMs - Date.now();
  return sisa > 0 ? sisa : 0;
}
function tandaiCooldown(kunci) {
  terakhirDipakai.set(kunci, Date.now());
}
const COOLDOWN_REKAP_MS = 10 * 60 * 1000;
const COOLDOWN_TAG_MS = 3 * 60 * 1000;
const COOLDOWN_BROADCAST_MS = 60 * 1000;

// Laporan/koreksi yang melompat jauh butuh DUA panggilan dengan argumen sama pada giliran (pesan
// user) yang BERBEDA, supaya "konfirmasi" benar-benar datang dari user, bukan AI memanggil ulang
// sendiri. (Dulu tool menolak terus walau user sudah mengonfirmasi.)
const MASA_KONFIRMASI_MS = 10 * 60 * 1000;
const laporMenunggu = new Map(); // jid -> { urutan, sampai, giliranId }
// Laporan susulan: hari apa yang dimaksud.
const MUNDUR_HARI = { kemarin: 1, dua_hari_lalu: 2 };
const SKEMA_TANGGAL = {
  type: 'string',
  enum: ['hari_ini', 'kemarin', 'dua_hari_lalu'],
  description: 'Isi kalau user melaporkan bacaan KEMARIN atau dua hari lalu. Kosong = hari ini.',
};

const koreksiMenunggu = new Map(); // jid -> { urutan, sampai, giliranId }
const pindahMenunggu = new Map(); // jid -> { urutan, sampai, giliranId }
function sudahDikonfirmasi(peta, jid, urutan, giliranId) {
  const m = peta.get(jid);
  // Tanpa penanda giliran (pemanggilan langsung, bukan lewat AI) setiap panggilan dianggap giliran baru.
  const valid = m && m.urutan === urutan && m.sampai >= Date.now() && (giliranId === undefined || m.giliranId !== giliranId);
  if (valid) peta.delete(jid);
  else peta.set(jid, { urutan, sampai: Date.now() + MASA_KONFIRMASI_MS, giliranId });
  return !!valid;
}

// ========== SCHEMA — PERSONAL ==========

const TOOLS_PERSONAL = [
  {
    type: 'function',
    function: {
      name: 'get_progress_user',
      description: 'Ambil progress tilawah user saat ini: posisi bacaan terakhir, juz, target, hari berjalan. WAJIB dipanggil kalau user tanya soal progress mereka, jangan pernah mengarang.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_info_mushaf',
      description: 'Ambil data FAKTA soal struktur mushaf Dawam: total kartu/card keseluruhan, dan jumlah kartu di tiap juz (1-30). WAJIB panggil ini kalau user tanya soal total kartu, berapa kartu di suatu juz, atau pertanyaan struktural lain soal mushaf -- JANGAN mengarang angka ini dari asumsi (jumlah kartu per juz TIDAK rata/sama).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kirim_bacaan_lanjutan',
      description: 'Kirim gambar bacaan Al-Quran berikutnya (Arab, atau terjemah-saja kalau user sedang mode halangan) ke user, lalu update posisi terakhirnya. Panggil kalau user minta lanjut baca / siap tilawah. Panggil SEKALI saja per permintaan; pakai parameter kalau user minta banyak.',
      parameters: {
        type: 'object',
        properties: {
          jumlah: { type: 'integer', description: 'Isi HANYA kalau user menyebut mau berapa kartu (1 sampai 20).' },
          sampai_target: { type: 'boolean', description: 'true kalau user minta dikirim sampai target hari ini tuntas / "semua sisanya".' },
          sekali_ini: { type: 'boolean', description: 'true kalau user mode teks (tanpa kartu) khusus meminta kartu dikirim kali ini. Modenya tidak berubah.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_bacaan_manual',
      description: 'Catat laporan bacaan manual berupa JUMLAH (halaman mushaf atau kartu), untuk semua mode. LANGSUNG panggil begitu user menyebut jumlah yang dia baca hari ini, tanpa minta konfirmasi dulu (user bisa membatalkan). Tanpa tool ini laporannya TIDAK tercatat. Kalau user menyebut surat/ayat, pakai lapor_bacaan_by_ayat.',
      parameters: {
        type: 'object',
        properties: {
          jumlah_kartu: {
            type: 'number',
            description: 'Jumlah KARTU yang BARU SAJA dibaca user HARI INI (satuan resmi Dawam, bilangan bulat). Kalau user cuma bilang "udah baca" tanpa angka/kuantitas sama sekali, JANGAN panggil tool ini -- tanya dulu bacaannya (paling enak surat+ayat dari mana sampai mana; kalau cuma bisa jumlah, tanyakan perkiraannya).',
          },
          jumlah_halaman: {
            type: 'number',
            description: 'HANYA kalau user menyebut jumlah HALAMAN mushaf cetak (bukan kartu), isi ini, dan JANGAN isi jumlah_kartu. Sistem yang mengonversinya ke kartu. Jangan menghitung sendiri.',
          },
          tanggal_relatif: SKEMA_TANGGAL,
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_bacaan_by_ayat',
      description: 'Catat bacaan user berdasarkan surat/ayat, untuk semua mode. LANGSUNG panggil begitu user menyebutnya (misal "udah sampe Al-Baqarah ayat 50", "tadi baca Al-Mulk sampai selesai"), tanpa minta konfirmasi dulu (user bisa membatalkan). Hanya kalau hasilnya butuh_konfirmasi, tanyakan SATU kali: dibaca semua, cuma pindah posisi, atau salah sebut. Tanpa tool ini laporannya TIDAK tercatat.',
      parameters: {
        type: 'object',
        properties: {
          nama_surat: {
            type: 'string',
            description: 'Nama surat yang disebutkan user, apa adanya (contoh: "Al-Baqarah").',
          },
          nomor_ayat: {
            type: 'number',
            description: 'Nomor ayat terakhir yang dibaca. Kosongkan kalau sampai_akhir_surat=true.',
          },
          sampai_akhir_surat: {
            type: 'boolean',
            description: 'true kalau user membaca sampai surat nama_surat selesai tanpa menyebut nomor ayat.',
          },
          hanya_pindah_posisi: {
            type: 'boolean',
            description: 'true HANYA kalau user bilang itu bukan bacaan hari ini, cuma mau memindah posisi.',
          },
          tanggal_relatif: SKEMA_TANGGAL,
          murajaah: {
            type: 'boolean',
            description: 'true kalau itu murajaah / mengulang / baca di luar khataman: dihitung ke target hari ini, posisi khataman tidak berubah.',
          },
          dari_nama_surat: {
            type: 'string',
            description: 'OPSIONAL. Isi HANYA kalau user menyebut titik MULAI bacaannya ("tadi baca dari An-Nisa ayat 1 sampai ayat 20"). Nama surat titik mulai. Kalau user hanya menyebut titik akhir, JANGAN diisi.',
          },
          dari_nomor_ayat: {
            type: 'number',
            description: 'OPSIONAL. Nomor ayat titik mulai (default 1).',
          },
        },
        required: ['nama_surat'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_laporan_terakhir',
      description: 'Batalkan pencatatan bacaan terakhir yang dibuat hari ini (laporan, pindah posisi, atau koreksi). Panggil kalau user bilang "batal" atau laporan barusan salah dan harus dihapus.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_jeda_tilawah',
      description: 'Atur JEDA tilawah sementara (break) untuk user: sedang uzur/sakit/safar/sibuk berat dan belum bisa tilawah beberapa hari. Selama jeda Dawam tidak menawari/mengingatkan tilawah, user tidak ditag dan tidak dihitung "belum baca" di rekap grup (tampil sebagai sedang jeda), lalu otomatis kembali setelah tanggal jeda berakhir. Beda dari berhenti total (minta_berhenti_dawam). Isi SATU dari: lama_hari atau sampai_tanggal. Isi akhiri=true kalau user bilang sudah siap tilawah lagi / jedanya selesai. JANGAN menanyakan alasan jeda, cukup tanya berapa lama kalau belum jelas.',
      parameters: {
        type: 'object',
        properties: {
          lama_hari: { type: 'number', description: 'Berapa hari jeda, dihitung mulai hari ini (1-60). Contoh: "jeda 3 hari" = 3.' },
          sampai_tanggal: { type: 'string', description: 'Alternatif: tanggal terakhir jeda format YYYY-MM-DD, kalau user menyebut tanggal pasti dan kamu yakin tanggalnya benar. Kalau ragu, pakai lama_hari atau tanya balik.' },
          akhiri: { type: 'boolean', description: 'true = akhiri jeda sekarang, user kembali ke rekap & pengingat normal.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'koreksi_catatan_bacaan',
      description: 'Perbaiki catatan bacaan yang SALAH tercatat oleh Dawam, berdasarkan komplain/koreksi eksplisit dari user (misal "itu salah, aku kemarin baca lebih banyak", "posisiku bukan di situ, harusnya..."). WAJIB konfirmasi dulu detail koreksinya ke user sebelum panggil tool ini, dan panggil HANYA setelah user benar-benar mengonfirmasi (bilang "iya"/"benar"/"betul" dsb). JANGAN panggil tool ini untuk laporan bacaan BARU (pakai lapor_bacaan_by_ayat/lapor_bacaan_manual untuk itu) -- ini KHUSUS untuk membetulkan catatan yang SUDAH ada tapi keliru, TERMASUK kalau jumlah kartu yang tercatat terlalu sedikit/banyak (isi dari_nama_surat+dari_nomor_ayat atau jumlah_kartu supaya total kartu tanggal itu ditimpa dengan angka yang benar).',
      parameters: {
        type: 'object',
        properties: {
          jenis_koreksi: {
            type: 'string',
            enum: ['posisi_sekarang', 'log_tanggal_tertentu'],
            description: 'posisi_sekarang: betulkan posisi bacaan terkini user (last_sent_bacaan_id). log_tanggal_tertentu: betulkan catatan di tanggal TERTENTU di masa lalu (termasuk hari ini).',
          },
          nama_surat: {
            type: 'string',
            description: 'Nama surat yang BENAR menurut user, apa adanya.',
          },
          nomor_ayat: {
            type: 'number',
            description: 'Nomor ayat yang BENAR menurut user.',
          },
          tanggal_relatif: {
            type: 'string',
            enum: ['hari_ini', 'kemarin', 'dua_hari_lalu', 'tiga_hari_lalu'],
            description: 'WAJIB diisi kalau jenis_koreksi=log_tanggal_tertentu. Tanggal mana yang mau dikoreksi.',
          },
          dari_nama_surat: {
            type: 'string',
            description: 'OPSIONAL, hanya untuk log_tanggal_tertentu. Nama surat titik MULAI bacaan yang benar (misal user: "harusnya dari At-Tin ayat 1 sampai An-Nas ayat 6"). Kalau diisi, total kartu tanggal itu DITIMPA dengan jumlah kartu dari titik mulai sampai titik akhir (nama_surat/nomor_ayat).',
          },
          dari_nomor_ayat: {
            type: 'number',
            description: 'OPSIONAL. Nomor ayat titik mulai; wajib diisi bersama dari_nama_surat.',
          },
          jumlah_kartu: {
            type: 'number',
            description: 'OPSIONAL, hanya untuk log_tanggal_tertentu. Kalau user menyebut langsung total KARTU yang benar untuk tanggal itu ("harusnya 12 kartu"), isi ini: total kartu tanggal itu DITIMPA (bukan ditambah). Jangan isi kalau dari_nama_surat sudah diisi.',
          },
          alasan_koreksi: {
            type: 'string',
            description: 'Ringkasan singkat alasan/komplain user, apa adanya, buat jejak audit.',
          },
        },
        required: ['jenis_koreksi', 'nama_surat', 'nomor_ayat', 'alasan_koreksi'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kirim_terjemah_bacaan',
      description: 'Kirim gambar terjemah. Tanpa parameter: terjemah bacaan yang baru dikirim. Dengan nama_surat dan nomor_ayat: terjemah bagian yang diminta user (surat/ayat apa saja). Tidak mengubah posisi bacaan.',
      parameters: {
        type: 'object',
        properties: {
          nama_surat: { type: 'string' },
          nomor_ayat: { type: 'integer', description: 'Ayat awal yang diminta (default 1).' },
          sampai_ayat: { type: 'integer', description: 'Opsional, ayat akhir (maksimal 3 gambar sekali kirim).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_pengingat_sekali',
      description: 'Pasang SATU pengingat tilawah sekali jalan ("ingetin lagi jam 8 malam", "ingetin habis isya"). Bukan untuk mengubah jadwal harian (itu atur_fitur_dawam).',
      parameters: {
        type: 'object',
        properties: {
          jam: { type: 'integer', description: 'Jam 0-23.' },
          menit: { type: 'integer' },
          periode: { type: 'string', enum: ['pagi', 'siang', 'sore', 'malam'] },
          setelah: { type: 'string', enum: ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'], description: 'Kalau user menyebut sesudah waktu sholat, isi ini dan kosongkan jam.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'catat_masukan_user',
      description: 'Simpan usul fitur, keluhan, atau laporan masalah tentang Dawam dari user. WAJIB dipanggil sebelum bilang masukannya ditampung; tanpa tool ini masukannya hilang.',
      parameters: {
        type: 'object',
        properties: {
          jenis: { type: 'string', description: 'Satu kata: usul, keluhan, bug, hapus_data, atau lain.' },
          isi: { type: 'string', description: 'Isi masukan sesuai maksud user, tanpa menambah-nambah.' },
        },
        required: ['jenis', 'isi'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'estimasi_khatam',
      description: 'Hitung kapan user khatam dengan tempo sekarang, dan (kalau ada tujuan) tempo yang dibutuhkan. Panggil untuk pertanyaan seperti "kapan aku khatam", "bisa khatam sebelum Ramadhan?", "Ramadhan berapa hari lagi".',
      parameters: {
        type: 'object',
        properties: {
          sebelum: { type: 'string', description: 'Opsional: "ramadhan" atau tanggal tujuan YYYY-MM-DD.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kirim_alkahfi_lanjutan',
      description: 'Kirim satu kartu lanjutan Surat Al-Kahfi (posisinya terpisah dari khataman utama, tidak mengubahnya). Panggil kalau user membalas "kahfi" atau minta baca/lanjut Al-Kahfi, hari apa pun.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'aktifkan_mode_terjemah_halangan',
      description: 'Aktifkan mode terjemah-saja (untuk user yang sedang halangan/haid, tidak ingin pegang mushaf Arab). Setelah ini, bacaan yang dikirim hanya terjemahnya.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'nonaktifkan_mode_terjemah_halangan',
      description: 'Nonaktifkan mode terjemah-saja (user sudah selesai halangan/suci), kembali ke bacaan Arab normal.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'catat_user_belum_baca',
      description: 'Catat bahwa user belum sempat tilawah saat ditawari (user bilang "nanti"/belum siap). Menambah counter belum-baca, dan memberi tahu kalau sudah waktunya tanya alasan dengan lembut.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_preferensi_user',
      description: 'Ubah data preferensi user yang sudah onboarding: target khatam, motivasi personal, atau lokasi. Panggil kalau user minta ganti salah satu data ini.',
      parameters: {
        type: 'object',
        properties: {
          target_juz_per_hari: {
            type: 'string',
            enum: ['12', '6', '3', '1'],
            description: 'Target baru: khatam 1 juz per berapa hari. HANYA salah satu dari 4 nilai ini -- kalau user menyebut angka lain atau maksudnya ambigu, JANGAN panggil tool ini, tanyakan balik dulu ke user dengan menyebutkan ulang 4 pilihan yang ada.',
          },
          motivasi_personal: {
            type: 'string',
            description: 'Motivasi personal baru, apa adanya sesuai yang disebutkan user.',
          },
          location: {
            type: 'string',
            description: 'Domisili/kota baru.',
          },
          name: {
            type: 'string',
            description: 'Nama panggilan baru.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_fitur_dawam',
      description: 'Nyalakan/matikan salah satu fitur personal Dawam sesuai request user, ATAU ganti bentuk kartu bacaan jadi reminder-saja (tanpa gambar). Isi HANYA field yang user minta ubah, biarkan field lain undefined.',
      parameters: {
        type: 'object',
        properties: {
          reminder_sholat_aktif: { type: 'boolean', description: 'Apakah pesan Dawam mengingatkan shalat. false = tidak mengingatkan shalat sama sekali (termasuk yang 5 waktu). true = ingatkan shalat di pesan harian saja.' },
          sholat_lima_waktu: { type: 'boolean', description: 'true = user minta diingatkan shalat 5 waktu (pilih ini kalau user bilang "nyalakan reminder sholat" / "ingatkan tiap waktu shalat"). false = kembali ke pesan harian biasa (maksimal dua kali sehari).' },
          waktu_pengingat: {
            type: 'array',
            items: { type: 'string', enum: ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'] },
            description: 'Waktu Dawam menyapa untuk pesan harian (maksimal 2, default subuh dan maghrib). Isi daftar LENGKAP yang diinginkan, misal ["maghrib"] kalau user cuma mau habis maghrib.',
          },
          tawaran_tilawah_aktif: { type: 'boolean', description: 'Tawaran tilawah 10 menit setelah reminder sholat. false = tidak ditawarin tilawah sama sekali (reminder sholat tetap jalan kalau itu juga aktif).' },
          tawaran_alkahfi_aktif: { type: 'boolean', description: 'Tawaran baca Al-Kahfi tiap Jumat pagi.' },
          reminder_jumat_laki_aktif: { type: 'boolean', description: 'Reminder sholat Jumat khusus laki-laki (15 menit sebelum Dzuhur). Hanya relevan untuk user gender L.' },
          tampil_di_rekap: { type: 'boolean', description: 'false = nama dan progres user tidak ditampilkan di rekap grup (dan tidak ditandai). true = tampil lagi.' },
          kartu_per_kirim: {
            type: 'integer',
            description: 'Berapa kartu dikirim tiap kali user bilang lanjut (1 sampai 10). 0 = otomatis mengikuti target.',
          },
          bentuk_bacaan: {
            type: 'string',
            enum: ['kartu', 'reminder'],
            description: '"kartu" = kirim gambar bacaan seperti biasa (default). "reminder" = JANGAN kirim gambar sama sekali, cukup kirim pesan teks pengingat buat baca dari mushaf sendiri, posisi tidak otomatis bertambah.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_pengaturan_user',
      description: 'Ambil status on/off semua fitur personal Dawam untuk user ini (reminder sholat, tawaran tilawah, tawaran Al-Kahfi, reminder Jumat laki-laki, bentuk bacaan kartu/reminder). WAJIB panggil ini kalau user tanya "fitur apa aja yang aktif/nonaktif", "pengaturanku gimana", atau sejenisnya -- JANGAN mengarang statusnya.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_posisi_bacaan',
      description: 'Memindah posisi akan menghitung ulang persen khatam, jadi tool ini minta konfirmasi dulu kalau user sudah punya progres. HANYA untuk user yang MULAI PERTAMA KALI minta pindah ke surat yang BELUM pernah dia baca sebelumnya di progress khataman utamanya (misal "mulai dari Ar-Rahman aja"). JANGAN PERNAH panggil ini kalau: (1) user minta "lanjut"/"balik lagi" ke surat yang sebelumnya SUDAH dia baca (termasuk balik ke Al-Baqarah setelah mampir ke surat lain) -- itu artinya last_sent_bacaan_id SUDAH berubah karena hal lain dan harus dibenerin manual, BUKAN di-reset lagi; (2) untuk Al-Kahfi dalam bentuk apapun -- Al-Kahfi PUNYA TRACKING SENDIRI (last_sent_alkahfi_id) lewat tool kirim_alkahfi_lanjutan, TIDAK ADA tool ini yang boleh dipanggil untuknya. Tool ini mereset start_bacaan_id, jadi salah pakai = progress user hilang.',
      parameters: {
        type: 'object',
        properties: {
          nama_surat: {
            type: 'string',
            description: 'Nama surat yang diminta user, apa adanya (contoh: "Al-Baqarah", "Ar-Rahman").',
          },
        },
        required: ['nama_surat'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'broadcast_ke_grup_sosial',
      description: 'Kirim pesan ke grup sosial user (setelah user mengkonfirmasi isi pesannya). JANGAN panggil sebelum user eksplisit setuju dengan isi pesan yang akan dikirim.',
      parameters: {
        type: 'object',
        properties: {
          isi_pesan: {
            type: 'string',
            description: 'Isi pesan yang akan dikirim ke grup, sudah disepakati dengan user.',
          },
        },
        required: ['isi_pesan'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tanya_bacaan_hari_lain',
      description: 'Ambil histori bacaan user di tanggal tertentu (bukan hari ini), misal user tanya "kemarin aku baca apa" atau "hari senin kemarin sampe mana". JANGAN mengarang, selalu panggil tool ini kalau user tanya soal bacaan hari-hari sebelumnya.',
      parameters: {
        type: 'object',
        properties: {
          tanggal_relatif: {
            type: 'string',
            enum: ['kemarin', 'dua_hari_lalu', 'tiga_hari_lalu'],
            description: 'Posisi hari yang dimaksud relatif terhadap hari ini.',
          },
        },
        required: ['tanggal_relatif'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'minta_berhenti_dawam',
      description: 'Hentikan layanan Dawam untuk user ini (tidak dikirimi pesan apa pun lagi). Panggil LANGSUNG begitu user tegas bilang berhenti/stop/off, TANPA menanyakan alasan dulu. Kalau sesudahnya user menyebut alasan, boleh panggil lagi dengan field feedback.',
      parameters: {
        type: 'object',
        properties: {
          feedback: {
            type: 'string',
            description: 'Alasan/feedback berhenti dari user, apa adanya.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'aktifkan_kembali_dawam',
      description: 'Aktifkan kembali layanan Dawam untuk user yang sebelumnya berhenti/nonaktif. Panggil kalau user yang statusnya nonaktif bilang mau lanjut/aktif lagi/balik lagi.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

// ========== SCHEMA — POWER USER (hanya diberikan ke power user, lihat toolsPersonalUntuk) ==========

const TOOLS_POWER = [
  {
    type: 'function',
    function: {
      name: 'kirim_feedback_dawam',
      description: 'Catat masukan/feedback dari Power User tentang Dawam (laporan bug/error, usul fitur, keluhan, ide perbaikan) supaya diteruskan ke tim pengembang. WAJIB dipanggil kalau power user menyampaikan masukan yang sudah jelas; tanpa pemanggilan tool ini masukannya TIDAK tersimpan. Kalau masukannya masih kabur atau kamu ragu ini masukan atau obrolan biasa, tanya dulu ke user sebelum memanggil.',
      parameters: {
        type: 'object',
        properties: {
          isi: {
            type: 'string',
            description: 'Isi masukan sesuai maksud user, dengan semua detail yang dia sebut (apa yang terjadi, apa yang diharapkan, contohnya). Boleh menggabungkan beberapa pesan terakhirnya. Jangan menambah hal yang tidak dia katakan.',
          },
          kategori: {
            type: 'string',
            enum: ['BUG', 'SARAN', 'KELUHAN', 'LAIN'],
            description: 'BUG = ada yang error/salah/tidak jalan. SARAN = usul fitur atau perbaikan. KELUHAN = tidak nyaman/kurang puas tanpa permintaan spesifik. LAIN = selain itu.',
          },
        },
        required: ['isi', 'kategori'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ubah_feedback_dawam',
      description: 'Ubah/lengkapi isi feedback MILIK USER INI yang barusan dicatat, kalau dia mengoreksi atau menambah detail. Hanya berhasil selama feedback belum diteruskan ke tim; kalau gagal karena sudah diteruskan, catat sebagai feedback baru lewat kirim_feedback_dawam.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: 'Nomor feedback (yang kamu sebut ke user saat mencatat, tanpa tanda #).' },
          isi_baru: { type: 'string', description: 'Isi feedback LENGKAP setelah diperbarui (bukan hanya tambahannya).' },
          kategori: { type: 'string', enum: ['BUG', 'SARAN', 'KELUHAN', 'LAIN'], description: 'Isi hanya kalau kategorinya perlu diganti.' },
        },
        required: ['id', 'isi_baru'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_feedback_saya',
      description: 'Ambil daftar feedback terakhir milik user ini beserta statusnya (menunggu diteruskan / sudah diteruskan ke tim / sudah dikerjakan). Panggil kalau user tanya soal status masukannya ("udah sampai belum", "yang kemarin gimana"). Jangan mengarang status.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

// Tool power hanya ikut diberikan ke power user (operator termasuk). User biasa tidak melihatnya.
function toolsPersonalUntuk(jid) {
  return power.isPowerUser(jid) ? [...TOOLS_PERSONAL, ...TOOLS_POWER] : TOOLS_PERSONAL;
}

// ========== SCHEMA — GRUP ==========
// Grup TIDAK PERNAH dapat tool kirim bacaan.

const TOOLS_GRUP = [
  {
    type: 'function',
    function: {
      name: 'get_rekap_progress_grup',
      description: 'Ambil rekap progress tilawah semua anggota grup ini. Panggil kalau ada yang tanya progress grup / siapa aja yang udah jalan, dalam bentuk jawaban singkat natural.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_info_mushaf',
      description: 'Ambil data FAKTA soal struktur mushaf Dawam: total kartu/card keseluruhan, dan jumlah kartu di tiap juz (1-30). WAJIB panggil ini kalau user tanya soal total kartu, berapa kartu di suatu juz, atau pertanyaan struktural lain soal mushaf -- JANGAN mengarang angka ini dari asumsi (jumlah kartu per juz TIDAK rata/sama).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_bacaan_manual',
      description: 'Catat laporan bacaan (perkiraan jumlah KARTU) milik ORANG YANG BICARA di grup ini, supaya masuk rekap harian. WAJIB panggil kalau si pengirim pesan melaporkan sudah baca sekian kartu hari ini; tanpa pemanggilan tool ini laporannya TIDAK tercatat. Hanya untuk pengirim pesan sendiri, bukan untuk orang lain. Kalau pengirim cuma bilang "udah baca" tanpa angka sama sekali, JANGAN panggil, tanya dulu bacaannya (paling enak surat+ayat dari mana sampai mana; kalau cuma bisa jumlah, tanyakan perkiraannya).',
      parameters: {
        type: 'object',
        properties: {
          jumlah_kartu: {
            type: 'number',
            description: 'Jumlah KARTU yang BARU SAJA dibaca pengirim HARI INI (satuan resmi Dawam, bilangan bulat), sesuai pesannya.',
          },
          jumlah_halaman: {
            type: 'number',
            description: 'HANYA kalau pengirim menyebut jumlah HALAMAN mushaf cetak (bukan kartu), isi ini, dan JANGAN isi jumlah_kartu. Sistem yang mengonversinya ke kartu.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_bacaan_by_ayat',
      description: 'Catat progress bacaan milik ORANG YANG BICARA di grup berdasarkan surat+ayat yang dia sebut (misal "udah sampe Al-Baqarah ayat 50"), supaya masuk rekap harian. WAJIB panggil (bukan lapor_bacaan_manual) kalau pengirim menyebut surat+ayat spesifik; tanpa pemanggilan tool ini laporannya TIDAK tercatat. Hanya untuk pengirim pesan sendiri.',
      parameters: {
        type: 'object',
        properties: {
          nama_surat: { type: 'string', description: 'Nama surat yang disebutkan, apa adanya (contoh: "Al-Baqarah").' },
          nomor_ayat: { type: 'number', description: 'Nomor ayat terakhir. Kosongkan kalau sampai_akhir_surat=true.' },
          sampai_akhir_surat: { type: 'boolean', description: 'true kalau dibaca sampai surat itu selesai.' },
          hanya_pindah_posisi: { type: 'boolean', description: 'true kalau cuma mau memindah posisi, bukan bacaan hari ini.' },
          dari_nama_surat: { type: 'string', description: 'OPSIONAL. Isi HANYA kalau pengirim menyebut titik MULAI bacaannya ("dari An-Nisa 1 sampai 20"). Nama surat titik mulai.' },
          dari_nomor_ayat: { type: 'number', description: 'OPSIONAL. Nomor ayat titik mulai; wajib diisi bersama dari_nama_surat.' },
        },
        required: ['nama_surat'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_jeda_tilawah',
      description: 'Atur JEDA tilawah sementara (break) untuk ORANG YANG BICARA di grup ini (hanya dirinya sendiri): sedang uzur/sakit/safar/sibuk berat dan belum bisa tilawah beberapa hari. Selama jeda Dawam tidak menawari/mengingatkan tilawah, user tidak ditag dan tidak dihitung "belum baca" di rekap grup (tampil sebagai sedang jeda), lalu otomatis kembali setelah tanggal jeda berakhir. Beda dari berhenti total (minta_berhenti_dawam). Isi SATU dari: lama_hari atau sampai_tanggal. Isi akhiri=true kalau user bilang sudah siap tilawah lagi / jedanya selesai. JANGAN menanyakan alasan jeda, cukup tanya berapa lama kalau belum jelas.',
      parameters: {
        type: 'object',
        properties: {
          lama_hari: { type: 'number', description: 'Berapa hari jeda, dihitung mulai hari ini (1-60). Contoh: "jeda 3 hari" = 3.' },
          sampai_tanggal: { type: 'string', description: 'Alternatif: tanggal terakhir jeda format YYYY-MM-DD, kalau user menyebut tanggal pasti dan kamu yakin tanggalnya benar. Kalau ragu, pakai lama_hari atau tanya balik.' },
          akhiri: { type: 'boolean', description: 'true = akhiri jeda sekarang, user kembali ke rekap & pengingat normal.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'minta_rekap_harian',
      description: 'Kirim pesan rekap harian grup (siapa yang sudah tilawah beserta persennya, jumlah yang belum tanpa nama, dan target bersama) ke grup ini SEKARANG JUGA. Tidak menandai siapa pun. Panggil kalau ada yang minta "kirim rekap harian" atau "progress hari ini". Kalau yang diminta MENANDAI orang, pakai tag_anggota_grup.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tag_anggota_grup',
      description: 'Kirim pesan ke grup yang nge-tag (mention) anggota berdasarkan KRITERIA yang sudah ditentukan (bukan milih manual). Filter siapa yang kena tag dihitung otomatis dari data asli, supaya tidak salah tag. Panggil kalau user minta tag/sebut anggota sesuai salah satu kriteria yang tersedia. Kalau user minta tag orang SPESIFIK by nama (misal "tag si Mirza"), pakai kriteria nama_spesifik dan isi nama_target.',
      parameters: {
        type: 'object',
        properties: {
          kriteria: {
            type: 'string',
            enum: ['belum_aktivasi', 'belum_baca_hari_ini', 'di_bawah_pace', 'nama_spesifik'],
            description: 'belum_aktivasi: anggota yang belum pernah kirim "dawam" ke chat pribadi. belum_baca_hari_ini: sudah aktivasi tapi belum baca sama sekali hari ini. di_bawah_pace: sudah aktivasi dan statusnya di bawah target pace (hanya relevan buat yang punya target cepat). nama_spesifik: satu orang tertentu by nama, isi nama_target.',
          },
          nama_target: {
            type: 'string',
            description: 'WAJIB diisi kalau kriteria=nama_spesifik. Nama anggota yang dimaksud, apa adanya sesuai disebut user.',
          },
          pesan_pembuka: {
            type: 'string',
            description: 'Kalimat singkat sebelum tag, sesuai konteks permintaan user (misal: "Yuk yang belum gabung, kirim dawam ke chat pribadi ya").',
          },
        },
        required: ['kriteria', 'pesan_pembuka'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_grup_sosial_ini',
      description: 'Jadikan grup ini sebagai grup sosial resmi pengirim pesan (tempat lapor progress & broadcast). Panggil kalau user eksplisit minta menghubungkan/memindahkan dirinya ke grup ini.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'klaim_card_kawan',
      description: 'Panggil kalau seseorang di grup bilang mau baca/klaim card lanjutan milik anggota lain yang sedang ditawarkan (konteks lelang Isya), misal "aku baca punya si A ya" atau "gas punya Fulan". Card akan dikirim PERSONAL ke orang yang klaim (bukan ke grup). Panggil HANYA kalau ada nama target yang jelas disebut dan sedang dalam konteks tawaran lelang yang masih berlaku.',
      parameters: {
        type: 'object',
        properties: {
          nama_target: {
            type: 'string',
            description: 'Nama anggota yang card-nya mau diklaim/dibaca, sesuai disebut user.',
          },
        },
        required: ['nama_target'],
      },
    },
  },
];

// ========== EKSEKUTOR — PERSONAL ==========
// konteks wajib berisi: { jid, kirimBacaanLanjutan, kirimTerjemahBacaan }
// kirimBacaanLanjutan/kirimTerjemahBacaan adalah callback dari index.js (butuh akses sock),
// sama pola dengan konteks.kirimPesan di Harga Petani.

async function eksekusiLaporBacaanManual(args, konteks) {
  // Satuan resmi = KARTU. Kalau user menyebut halaman mushaf cetak, sistem yang mengonversi ke kartu.
  const kartuMentah = args.jumlah_kartu !== undefined && args.jumlah_kartu !== null && args.jumlah_kartu !== ''
    ? Number(args.jumlah_kartu)
    : (args.jumlah_halaman !== undefined && args.jumlah_halaman !== null && args.jumlah_halaman !== ''
      ? db.halamanKeKartu(Number(args.jumlah_halaman))
      : NaN);
  const jumlah_kartu = Math.round(kartuMentah);
  const user = db.getUser(konteks.jid);

  // Batas wajar per hari ~3 juz (dulu 60 halaman mushaf), dalam kartu.
  const BATAS_WAJAR_PER_HARI = Math.round(db.kartuPerHalaman() * 60);

  if (!Number.isFinite(jumlah_kartu) || jumlah_kartu <= 0 || jumlah_kartu > BATAS_WAJAR_PER_HARI) {
    const sisa = db.hitungSisaProgressUser(konteks.jid);
    return {
      sukses: false,
      target_juz_per_hari: user.target_juz_per_hari || 'belum ditentukan',
      catatan_untuk_ai: `Angka yang dilaporkan user kelihatan tidak masuk akal (tidak jelas atau terlalu besar untuk satu hari). JANGAN dicatat. Tegur dengan lembut, minta user infokan ulang bacaannya dengan lebih jelas -- paling gampang sebut surat+ayat dari mana sampai mana -- dan sebutkan targetnya biar ada acuan: 1 juz per ${user.target_juz_per_hari || '?'} hari. JANGAN menyebut angka kartu/halaman.`,
    };
  }

  // Cek TOTAL akumulasi tanggal itu (termasuk laporan sebelumnya) supaya tidak bisa lapor berkali-kali
  // sampai ratusan dalam sehari.
  const mundurHari = MUNDUR_HARI[args.tanggal_relatif] || 0;
  const hariIniISO = db.tanggalMundurISO(mundurHari); // tanggal yang dicatat
  const logHariIni = db.getLogBacaanHarianByTanggal(konteks.jid, hariIniISO);
  const sudahDilaporkanHariIni = logHariIni?.jumlah_kartu || 0;
  const totalSetelahIni = sudahDilaporkanHariIni + jumlah_kartu;

  if (totalSetelahIni > BATAS_WAJAR_PER_HARI) {
    return {
      sukses: false,
      catatan_untuk_ai: 'Digabung dengan laporan user sebelumnya hari ini, total bacaannya kelihatan tidak masuk akal untuk satu hari. JANGAN dicatat. Tegur dengan lembut, tanya ulang apakah ini laporan susulan dari hari lain (bukan hari ini) atau memang ada salah sebut. JANGAN menyebut angka kartu/halaman.',
    };
  }

  const label = args.jumlah_halaman ? `${Number(args.jumlah_halaman)} halaman` : 'laporan jumlah bacaan';
  db.catatDenganRiwayat(konteks.jid, 'MANUAL', label, hariIniISO, () => {
    db.catatLaporanBacaanManual(konteks.jid, hariIniISO, jumlah_kartu);
    db.majukanTanggalTerakhirBaca(konteks.jid, hariIniISO);
    // Tanpa ini user yang cuma lapor manual dianggap "tanpa target" (persen rekap tidak terhitung).
    db.pastikanTanggalMulaiBaca(konteks.jid, hariIniISO);
  });
  db.resetNoResponse(konteks.jid);

  const sisa = db.hitungSisaProgressUser(konteks.jid);
  return {
    sukses: true,
    untuk_kemarin: mundurHari > 0,
    persen_target_hari_itu: mundurHari ? db.persenTargetPada(konteks.jid, hariIniISO) : null,
    persen_target_hari_ini: sisa.persen_target_hari_ini ?? null,
    status_pace: sisa.status,
    selisih_dari_target: sisa.selisih_tampilan,
    catatan_untuk_ai: 'Laporan berhasil dicatat. Apresiasi singkat, sebutkan progress terhadap target hari ini dalam PERSEN APA ADANYA (jangan hitung ulang sendiri, jangan sebut angka kartu/halaman), lalu bilang kalau keliru cukup balas "batal". Jangan mengajukan pertanyaan lain.',
  };
}

async function eksekusiLaporBacaanByAyat(args, konteks) {
  const { nama_surat, dari_nama_surat, dari_nomor_ayat: dariAyatMentah } = args;
  const sampaiAkhir = args.sampai_akhir_surat === true || args.sampai_akhir_surat === 'true';
  const hanyaPindah = args.hanya_pindah_posisi === true || args.hanya_pindah_posisi === 'true';
  const murajaah = args.murajaah === true || args.murajaah === 'true';
  let nomor_ayat = Math.trunc(Number(args.nomor_ayat)); // LLM kadang mengirim string
  if (!Number.isFinite(nomor_ayat) && sampaiAkhir) nomor_ayat = JUMLAH_AYAT.get(db.resolveNamaSurat(nama_surat)) ?? NaN;
  const user = db.getUser(konteks.jid);

  // Posisi SEBELUM lapor ini -- dipakai buat validasi arah & kasih konteks "dari...ke..." ke AI.
  const posisiSebelumnya = db.getBacaanByUrutan(user.last_sent_bacaan_id);

  const bacaanDitemukan = db.cariBacaanBySuratDanAyat(nama_surat, nomor_ayat);
  if (!bacaanDitemukan) {
    return {
      sukses: false,
      pesan: `Tidak ditemukan "${nama_surat}" ayat ${args.nomor_ayat ?? ''}.`,
      catatan_untuk_ai: 'Nama surat atau nomor ayatnya tidak ada. Tanyakan dengan singkat apakah ejaan surat atau nomor ayatnya sudah benar.',
    };
  }

  // Titik MULAI bacaan (opsional): dengan titik mulai, yang dihitung adalah rentang yang dibaca.
  let bacaanAwal = null;
  if (typeof dari_nama_surat === 'string' && dari_nama_surat.trim() !== '') {
    const dariAyat = dariAyatMentah === undefined || dariAyatMentah === null || dariAyatMentah === ''
      ? 1
      : Math.trunc(Number(dariAyatMentah));
    bacaanAwal = db.cariBacaanBySuratDanAyat(dari_nama_surat, dariAyat);
    if (!bacaanAwal) {
      return {
        sukses: false,
        pesan: `Tidak ditemukan titik mulai "${dari_nama_surat}" ayat ${dariAyatMentah}.`,
        catatan_untuk_ai: 'Titik mulai bacaan yang disebut tidak ditemukan. Tanyakan apakah nama surat/nomor ayat awalnya sudah benar.',
      };
    }
    if (bacaanAwal.urutan > bacaanDitemukan.urutan) {
      return {
        sukses: false,
        pesan: 'Titik mulai berada SETELAH titik akhir.',
        catatan_untuk_ai: `Titik mulai (${bacaanAwal.surat_ayat}) ada setelah titik akhir (${bacaanDitemukan.surat_ayat}) di urutan mushaf. JANGAN dicatat. Tanyakan apakah ada yang tertukar.`,
      };
    }
  }

  if (murajaah) return catatMurajaah(konteks, bacaanDitemukan, bacaanAwal, nama_surat, nomor_ayat);

  const mundurHari = MUNDUR_HARI[args.tanggal_relatif] || 0;
  const posisiLama = posisiSebelumnya?.urutan || 0;
  const akhir = bacaanDitemukan.urutan;
  // Laporan susulan yang letaknya di belakang posisi sekarang: dicatat tanpa menggeser posisi.
  if (mundurHari && posisiLama > akhir) {
    const susulan = bacaanAwal || db.cariBacaanBySuratDanAyat(nama_surat, 1) || bacaanDitemukan;
    return catatSusulan(konteks, db.tanggalMundurISO(mundurHari), Math.max(1, akhir - susulan.urutan + 1), `${nama_surat} ${nomor_ayat}`);
  }
  const selisih = akhir - posisiLama;
  // "Terlalu jauh" = lebih dari 1 juz, atau lebih dari dua hari target untuk yang targetnya cepat.
  const batasLompat = Math.max(10, Math.round(db.rataKartuPerJuz()), 2 * (db.hitungTargetHarian(user.target_juz_per_hari) || 0));
  // Dari ujung mushaf kembali ke awal (putaran baru) dihitung maju.
  const jarakPutar = db.countBacaan() - posisiLama + akhir;
  const putaranBaru = posisiLama > 0 && selisih < -3 && jarakPutar <= batasLompat;
  const mundur = posisiLama > 0 && selisih < -3 && !putaranBaru;

  // Kartu yang dikreditkan hari ini. Mengulang laporan yang sama = 0.
  let kredit;
  if (bacaanAwal) {
    if (!posisiLama || mundur) kredit = akhir - bacaanAwal.urutan + 1;
    else if (putaranBaru) kredit = jarakPutar;
    else kredit = Math.max(0, akhir - Math.max(bacaanAwal.urutan - 1, posisiLama));
    if (mundur && posisiLama - akhir <= batasLompat) kredit = 0; // mengulang bagian yang baru dibaca
  } else if (!posisiLama) kredit = 1;
  else if (putaranBaru) kredit = jarakPutar;
  else kredit = Math.max(0, selisih);

  const hariIniISO = db.tanggalMundurISO(mundurHari); // tanggal yang dicatat
  const batasHarian = Math.round(db.kartuPerHalaman() * 60); // ~3 juz per hari
  const sudahHariIni = db.getLogBacaanHarianByTanggal(konteks.jid, hariIniISO)?.jumlah_kartu || 0;
  const melebihiBatas = !hanyaPindah && sudahHariIni + kredit > batasHarian;
  const terlaluJauh = !hanyaPindah && posisiLama > 0 && (mundur || (bacaanAwal ? kredit : selisih) > batasLompat);

  // Satu konfirmasi saja: dari jalur cepat (user menjawab "1") atau panggilan ulang di giliran berikutnya.
  if (melebihiBatas || (terlaluJauh && !konteks.sudahDikonfirmasi &&
      !sudahDikonfirmasi(laporMenunggu, konteks.jid, akhir, konteks.giliranId))) {
    return {
      sukses: false,
      butuh_konfirmasi: true,
      melebihi_batas: melebihiBatas,
      mundur,
      posisi_sebelumnya: posisiSebelumnya?.surat_ayat || null,
      posisi_yang_dilaporkan: bacaanDitemukan.surat_ayat,
      catatan_untuk_ai: melebihiBatas
        ? 'Ini terlalu banyak untuk satu hari, jadi BELUM dicatat. Tanyakan SATU kali: mau pindah posisi saja (panggil ulang dengan hanya_pindah_posisi=true), atau salah sebut.'
        : mundur
          ? `"${bacaanDitemukan.surat_ayat}" ada di BELAKANG posisi khataman ("${posisiSebelumnya?.surat_ayat}"), BELUM dicatat. Tanyakan SATU kali: itu murajaah (panggil ulang dengan murajaah=true, posisi tetap), khataman mau dipindah ke situ (panggil ulang dengan argumen yang SAMA), atau salah sebut.`
          : `Dari "${posisiSebelumnya?.surat_ayat}" ke "${bacaanDitemukan.surat_ayat}" cukup jauh, BELUM dicatat. Tanyakan SATU kali: semua itu dibaca (panggil ulang dengan argumen yang SAMA), cuma pindah posisi (tambah hanya_pindah_posisi=true), atau salah sebut.`,
    };
  }

  // Ayat terakhir di TENGAH kartu: kartu itu ditandai belum tuntas supaya "lanjut" mengirimnya lagi.
  const kartuTuntas = db.laporanMenuntaskanKartu(bacaanDitemukan, nama_surat, nomor_ayat);
  const sebutSurat = (nama, ayat) => `${db.resolveNamaSurat(nama) || nama} ${ayat}`;
  const tujuan = sebutSurat(nama_surat, nomor_ayat);
  let label = `sampai ${tujuan}`;
  if (hanyaPindah) label = `pindah posisi ke ${tujuan}`;
  else if (bacaanAwal) label = `${sebutSurat(dari_nama_surat, dariAyatMentah || 1)} sampai ${tujuan}`;
  db.catatDenganRiwayat(konteks.jid, hanyaPindah ? 'PINDAH' : 'AYAT', label, hariIniISO, () => {
    db.updateLastSentBacaanId(konteks.jid, akhir);
    db.setKartuBelumTuntas(konteks.jid, kartuTuntas ? null : akhir);
    if (hanyaPindah) return;
    db.majukanTanggalTerakhirBaca(konteks.jid, hariIniISO);
    db.pastikanTanggalMulaiBaca(konteks.jid, hariIniISO);
    db.catatLogBacaanHarian(konteks.jid, hariIniISO, akhir, bacaanDitemukan.surat_ayat, null, kredit);
  });
  db.resetNoResponse(konteks.jid);

  const sisa = db.hitungSisaProgressUser(konteks.jid);
  const pencapaian = hanyaPindah ? null : progres.teksPencapaian(akhir, kredit);
  return {
    sukses: true,
    pencapaian,
    untuk_kemarin: mundurHari > 0,
    persen_target_hari_itu: mundurHari ? db.persenTargetPada(konteks.jid, hariIniISO) : null,
    hanya_pindah: hanyaPindah,
    bacaan_bertambah: !hanyaPindah && kredit > 0,
    posisi_sebelumnya: posisiSebelumnya?.surat_ayat || null,
    posisi_baru: bacaanDitemukan.surat_ayat,
    posisi_mulai: bacaanAwal ? bacaanAwal.surat_ayat : null,
    persen_target_hari_ini: sisa.persen_target_hari_ini ?? null,
    kartu_berikutnya_melanjutkan_kartu_ini: !kartuTuntas,
    status_pace: sisa.status,
    selisih_dari_target: sisa.selisih_tampilan,
    catatan_untuk_ai: (hanyaPindah
      ? `Posisi dipindah ke "${bacaanDitemukan.surat_ayat}" tanpa dihitung sebagai bacaan.`
      : `Tercatat sampai "${bacaanDitemukan.surat_ayat}". Sebutkan singkat, apresiasi, dan sebut progres hari ini dalam PERSEN APA ADANYA (jangan sebut angka kartu/halaman).`)
      + (pencapaian ? ` Sampaikan juga: "${pencapaian}"` : '')
      + ' Bilang kalau keliru cukup balas "batal". Jangan mengajukan pertanyaan lain.',
  };
}

function catatSusulan(konteks, tanggal, kredit, label) {
  const batas = Math.round(db.kartuPerHalaman() * 60);
  if ((db.getLogBacaanHarianByTanggal(konteks.jid, tanggal)?.jumlah_kartu || 0) + kredit > batas) {
    return { sukses: false, pesan: 'Terlalu banyak untuk satu hari.', catatan_untuk_ai: 'Tanyakan ulang rentang bacaannya.' };
  }
  db.catatDenganRiwayat(konteks.jid, 'MANUAL', `susulan ${label}`, tanggal, () => {
    db.catatLaporanBacaanManual(konteks.jid, tanggal, kredit);
    db.majukanTanggalTerakhirBaca(konteks.jid, tanggal);
    db.pastikanTanggalMulaiBaca(konteks.jid, tanggal);
  });
  return {
    sukses: true,
    untuk_kemarin: true,
    bacaan_bertambah: true,
    persen_target_hari_itu: db.persenTargetPada(konteks.jid, tanggal),
    catatan_untuk_ai: 'Tercatat untuk hari yang lalu tanpa mengubah posisi sekarang. Konfirmasi singkat.',
  };
}

// Murajaah / baca di luar khataman: dihitung ke target hari ini, posisi khataman tidak disentuh.
function catatMurajaah(konteks, akhir, awal, namaSurat, nomorAyat) {
  const mulai = awal || db.cariBacaanBySuratDanAyat(namaSurat, 1) || akhir;
  const tanggal = db.tanggalHariIniISO();
  const surat = db.resolveNamaSurat(namaSurat) || namaSurat;
  const label = `murajaah ${surat} sampai ${nomorAyat}`;
  const sudah = db.adaRiwayatHariIni(konteks.jid, 'MURAJAAH', label);
  const kredit = sudah ? 0 : Math.max(1, akhir.urutan - mulai.urutan + 1);
  const batas = Math.round(db.kartuPerHalaman() * 60);
  if ((db.getLogBacaanHarianByTanggal(konteks.jid, tanggal)?.jumlah_kartu || 0) + kredit > batas) {
    return { sukses: false, pesan: 'Terlalu banyak untuk satu hari.', catatan_untuk_ai: 'Murajaah sebanyak itu tidak masuk akal untuk satu hari. Tanyakan ulang rentangnya.' };
  }
  if (kredit > 0) {
    db.catatDenganRiwayat(konteks.jid, 'MURAJAAH', label, tanggal, () => {
      db.catatLaporanBacaanManual(konteks.jid, tanggal, kredit);
      db.setTanggalTerakhirBaca(konteks.jid, tanggal);
      db.pastikanTanggalMulaiBaca(konteks.jid, tanggal);
    });
    db.resetNoResponse(konteks.jid);
  }
  const sisa = db.hitungSisaProgressUser(konteks.jid);
  return {
    sukses: true,
    murajaah: true,
    bacaan_bertambah: kredit > 0,
    persen_target_hari_ini: sisa.persen_target_hari_ini ?? null,
    catatan_untuk_ai: 'Murajaah tercatat dan dihitung ke target hari ini; posisi khataman TIDAK berubah. Apresiasi singkat, sebut persen, bilang kalau keliru balas "batal".',
  };
}

async function eksekusiBatalkanLaporan(_, konteks) {
  const hasil = db.batalkanBacaanTerakhir(konteks.jid);
  if (hasil.sukses) return { sukses: true, dibatalkan: hasil.label, catatan_untuk_ai: 'Sudah dibatalkan. Konfirmasi singkat, persilakan kirim yang benar.' };
  return {
    sukses: false,
    pesan: hasil.alasan === 'SUDAH_BERUBAH' ? 'Sudah ada bacaan lain setelahnya.' : 'Tidak ada laporan hari ini yang bisa dibatalkan.',
    catatan_untuk_ai: 'Tidak bisa dibatalkan otomatis. Kalau catatannya salah, tanyakan yang benar lalu pakai koreksi_catatan_bacaan.',
  };
}

async function eksekusiKoreksiCatatanBacaan({ jenis_koreksi, nama_surat, nomor_ayat, tanggal_relatif, alasan_koreksi, dari_nama_surat, dari_nomor_ayat: dariAyatMentah, jumlah_kartu }, konteks) {
  const bacaanDitemukan = db.cariBacaanBySuratDanAyat(nama_surat, nomor_ayat);
  if (!bacaanDitemukan) {
    return {
      sukses: false,
      pesan: `Tidak ditemukan card yang mengandung "${nama_surat}" ayat ${nomor_ayat}.`,
      catatan_untuk_ai: 'Data tidak ditemukan untuk ayat ini. Minta maaf dengan lembut, tanyakan apakah user yakin dengan nama surat/nomor ayatnya, atau tawarkan sebut rentang lain yang lebih pas.',
    };
  }

  // Koreksi JUMLAH KARTU hari itu (hanya log_tanggal_tertentu). Ini koreksi eksplisit dari user, jadi
  // MENIMPA total kartu tanggal itu (bukan menambah, dan tidak kena aturan anti-hitung-dobel laporan biasa).
  // Dua cara: sebut titik mulai (jumlah = kartu dari titik mulai sampai titik akhir, inklusif) atau
  // sebut jumlah_kartu langsung. Tanpa keduanya, koreksi hanya menimpa label/posisi (perilaku lama).
  let jumlahKartuTimpa = null;
  let bacaanAwal = null;
  if (jenis_koreksi === 'log_tanggal_tertentu') {
    const BATAS_KARTU_PER_HARI = Math.round(db.kartuPerHalaman() * 60);
    if (typeof dari_nama_surat === 'string' && dari_nama_surat.trim() !== '') {
      const dariAyat = Math.trunc(Number(dariAyatMentah));
      bacaanAwal = Number.isFinite(dariAyat) ? db.cariBacaanBySuratDanAyat(dari_nama_surat, dariAyat) : null;
      if (!bacaanAwal) {
        return {
          sukses: false,
          pesan: `Tidak ditemukan card yang mengandung titik mulai "${dari_nama_surat}" ayat ${dariAyatMentah}.`,
          catatan_untuk_ai: 'Titik mulai yang disebut tidak ditemukan. Minta maaf dengan lembut dan tanyakan apakah nama surat/nomor ayat awalnya sudah benar.',
        };
      }
      if (bacaanAwal.urutan > bacaanDitemukan.urutan) {
        return {
          sukses: false,
          pesan: 'Titik mulai berada SETELAH titik akhir.',
          catatan_untuk_ai: `Titik mulai (${bacaanAwal.surat_ayat}) ada setelah titik akhir (${bacaanDitemukan.surat_ayat}) di urutan mushaf. JANGAN dikoreksi dulu; tanyakan dengan lembut apakah ada yang tertukar.`,
        };
      }
      jumlahKartuTimpa = bacaanDitemukan.urutan - bacaanAwal.urutan + 1;
    } else if (jumlah_kartu !== undefined && jumlah_kartu !== null && jumlah_kartu !== '') {
      jumlahKartuTimpa = Math.round(Number(jumlah_kartu));
      if (!Number.isFinite(jumlahKartuTimpa) || jumlahKartuTimpa < 0) {
        return { sukses: false, pesan: 'jumlah_kartu tidak valid.', catatan_untuk_ai: 'Angka jumlah kartu dari user tidak jelas. Tanyakan ulang dengan lembut berapa kartu yang sebenarnya dia baca.' };
      }
    }
    if (jumlahKartuTimpa !== null && jumlahKartuTimpa > BATAS_KARTU_PER_HARI) {
      return {
        sukses: false,
        pesan: 'Jumlah bacaan yang disebut melebihi batas wajar satu hari.',
        catatan_untuk_ai: 'Bacaan sebanyak itu untuk satu hari kelihatan tidak masuk akal. JANGAN dikoreksi; tanyakan dengan lembut apakah ada salah sebut titik mulai/akhir atau ini gabungan beberapa hari. JANGAN menyebut angka kartu/halaman.',
      };
    }
  }

  // Koreksi yang memindahkan POSISI jauh butuh konfirmasi kedua (lihat koreksiMenunggu).
  const mempengaruhiPosisi =
    jenis_koreksi === 'posisi_sekarang' ||
    (jenis_koreksi === 'log_tanggal_tertentu' && tanggal_relatif === 'hari_ini');
  if (mempengaruhiPosisi) {
    const posisiSaatIni = db.getUser(konteks.jid).last_sent_bacaan_id || 0;
    const lompat = Math.abs(bacaanDitemukan.urutan - posisiSaatIni);
    const batasLompat = Math.round(db.rataKartuPerJuz()); // ~1 juz
    if (posisiSaatIni > 0 && lompat > batasLompat) {
      if (!sudahDikonfirmasi(koreksiMenunggu, konteks.jid, bacaanDitemukan.urutan, konteks.giliranId)) {
        const posisiLama = db.getBacaanByUrutan(posisiSaatIni);
        return {
          sukses: false,
          butuh_konfirmasi: true,
          posisi_sekarang: posisiLama?.surat_ayat || null,
          posisi_diminta: bacaanDitemukan.surat_ayat,
          catatan_untuk_ai: `Koreksi ini memindahkan posisi bacaan user SANGAT JAUH (dari "${posisiLama?.surat_ayat}" ke "${bacaanDitemukan.surat_ayat}", sekitar ${lompat} kartu) dan BELUM dilakukan. Tanyakan sekali lagi dengan jelas apakah memang posisinya mau dipindah ke situ (bukan salah sebut surat/ayat), dan JANGAN memanggil tool ini lagi sebelum user menjawab tegas. Kalau user menjawab tegas ya, panggil ulang dengan argumen yang SAMA.`,
        };
      }
    }
  }

  // Jejak audit sederhana -- biar kalau ada yang aneh belakangan, bisa ditelusuri siapa
  // yang minta koreksi apa dan kapan. Reuse tabel group_activity_log walau ini personal,
  // dengan jenis khusus biar bisa dibedakan nanti.
  db.catatAktivitasGroup(konteks.jid, konteks.jid, 'KOREKSI_MANUAL', `${jenis_koreksi}: ${alasan_koreksi} -> ${bacaanDitemukan.surat_ayat}`);

  if (jenis_koreksi === 'posisi_sekarang') {
    const posisiSebelumnya = db.getBacaanByUrutan(db.getUser(konteks.jid).last_sent_bacaan_id);
    db.catatDenganRiwayat(konteks.jid, 'KOREKSI', bacaanDitemukan.surat_ayat, db.tanggalHariIniISO(), () => {
      db.updateLastSentBacaanId(konteks.jid, bacaanDitemukan.urutan);
      db.setKartuBelumTuntas(konteks.jid, null);
    });

    return {
      sukses: true,
      posisi_lama: posisiSebelumnya?.surat_ayat || null,
      posisi_baru: bacaanDitemukan.surat_ayat,
      catatan_untuk_ai: `Posisi bacaan user berhasil dikoreksi dari "${posisiSebelumnya?.surat_ayat || 'belum ada'}" ke "${bacaanDitemukan.surat_ayat}". Konfirmasi ke user dengan hangat bahwa sudah dibetulkan.`,
    };
  }

  if (jenis_koreksi === 'log_tanggal_tertentu') {
    if (!tanggal_relatif) {
      return { sukses: false, pesan: 'tanggal_relatif wajib diisi untuk koreksi log tanggal tertentu.' };
    }
    const mapHari = { hari_ini: 0, kemarin: 1, dua_hari_lalu: 2, tiga_hari_lalu: 3 };
    const mundur = mapHari[tanggal_relatif] ?? 0;
    const tanggalISO = db.tanggalMundurISO(mundur);

    // Koreksi = TIMPA label/posisi catatan tanggal itu (dulu malah menambah +1 kartu). Kalau user
    // menyebut titik mulai atau jumlah kartu, total kartu tanggal itu ikut ditimpa.
    db.catatDenganRiwayat(konteks.jid, 'KOREKSI', bacaanDitemukan.surat_ayat, tanggalISO, () => {
      db.setLogBacaanHarian(konteks.jid, tanggalISO, bacaanDitemukan.urutan, bacaanDitemukan.surat_ayat, {
        jumlahKartu: jumlahKartuTimpa,
        bacaanIdAwal: bacaanAwal ? bacaanAwal.urutan : null,
      });
      // Kalau hari ini diberi total kartu > 0 lewat koreksi, tandai juga sudah baca hari ini.
      if (jumlahKartuTimpa !== null && jumlahKartuTimpa > 0 && mundur === 0) {
        db.setTanggalTerakhirBaca(konteks.jid, tanggalISO);
        db.pastikanTanggalMulaiBaca(konteks.jid, tanggalISO);
      }
      // Kalau yang dikoreksi adalah tanggal hari ini, sinkronkan juga posisi utamanya.
      if (mundur === 0) {
        db.updateLastSentBacaanId(konteks.jid, bacaanDitemukan.urutan);
        db.setKartuBelumTuntas(konteks.jid, null);
      }
    });

    return {
      sukses: true,
      tanggal_dikoreksi: tanggalISO,
      posisi_baru: bacaanDitemukan.surat_ayat,
      posisi_mulai: bacaanAwal ? bacaanAwal.surat_ayat : null,
      persen_target_hari_ini: mundur === 0 ? (db.hitungSisaProgressUser(konteks.jid).persen_target_hari_ini ?? null) : null,
      catatan_untuk_ai: `Catatan tanggal ${tanggalISO} berhasil dikoreksi jadi "${bacaanDitemukan.surat_ayat}"${jumlahKartuTimpa !== null ? ', dan jumlah bacaan tanggal itu sudah ditimpa dengan yang benar' : ''}. Konfirmasi ke user dengan hangat bahwa sudah dibetulkan${mundur === 0 ? ' dan sebutkan capaian hari ini dalam PERSEN dari persen_target_hari_ini' : ''} (jangan sebut angka kartu/halaman).`,
    };
  }

  return { sukses: false, pesan: 'jenis_koreksi tidak dikenali.' };
}

async function eksekusiGetProgressUser(_, konteks) {
  const user = db.getUser(konteks.jid);
  const bacaan = db.getBacaanByUrutan(user.last_sent_bacaan_id);
  const sisaProgress = db.hitungSisaProgressUser(konteks.jid);
  return {
    sukses: true,
    posisi_terakhir: bacaan?.surat_ayat || 'belum mulai membaca',
    juz_sekarang: bacaan?.juz ?? null,
    persen_progres_keseluruhan: sisaProgress.persen_progres_keseluruhan,
    persen_target_hari_ini: sisaProgress.persen_target_hari_ini ?? null,
    target_hari_per_juz: user.target_juz_per_hari || 'belum ditentukan',
    hari_berjalan: db.hitungHariBerjalanUser(konteks.jid),
    mode_saat_ini: user.mode_baca_arab_saja === 1 ? 'arab' : 'terjemah-saja (halangan)',
    status_pace: sisaProgress.status || null,
    selisih_dari_target: sisaProgress.selisih_tampilan || null,
    catatan_untuk_ai: 'posisi_terakhir/juz_sekarang cuma LOKASI baca (bisa jadi user memang mulai dari situ, bukan berarti progress banyak). Progress SEBENARNYA: persen_progres_keseluruhan (persen menuju khatam sejak mulai), persen_target_hari_ini (capaian hari ini) dan selisih_dari_target (sudah final, pakai apa adanya, JANGAN dihitung ulang). Sebut progres HANYA dalam persen, jangan sebut angka kartu/halaman.',
  };
}

async function eksekusiGetInfoMushaf(_, konteks) {
  const totalKartu = db.countBacaan();
  const daftarPerJuz = db.getJumlahKartuPerJuz();

  return {
    sukses: true,
    total_kartu_keseluruhan: totalKartu,
    jumlah_kartu_per_juz: daftarPerJuz,
    catatan_untuk_ai: 'Data ini FINAL dan akurat dari database, pakai apa adanya. Jumlah kartu per juz BERBEDA-BEDA (tidak rata 30/juz) karena ngikutin panjang-pendeknya ayat di skema Mushaf Madinah -- JANGAN asumsikan rata/sama, JANGAN menghitung sendiri, JANGAN membulatkan. Kalau user tanya soal juz tertentu, cari angkanya di jumlah_kartu_per_juz sesuai nomor juz yang ditanya.',
  };
}

async function eksekusiSetPosisiBacaan({ nama_surat }, konteks) {
  const bacaan = db.cariBacaanBySuratLike(nama_surat);
  if (!bacaan) {
    return { sukses: false, pesan: `Surat "${nama_surat}" tidak ditemukan di data bacaan.` };
  }
  const punyaProgres = (db.getUser(konteks.jid).last_sent_bacaan_id || 0) > 0;
  if (punyaProgres && !sudahDikonfirmasi(pindahMenunggu, konteks.jid, bacaan.urutan, konteks.giliranId)) {
    return {
      sukses: false,
      butuh_konfirmasi: true,
      catatan_untuk_ai: `BELUM dipindah. Tanyakan SATU kali apakah user yakin mau pindah ke ${bacaan.surat_ayat}, dan beri tahu persen khatam akan dihitung ulang dari situ. Kalau dia setuju, panggil ulang dengan argumen yang sama.`,
    };
  }
  db.catatDenganRiwayat(konteks.jid, 'PINDAH', `pindah ke ${bacaan.surat_ayat}`, db.tanggalHariIniISO(), () => {
    db.updateLastSentBacaanId(konteks.jid, bacaan.urutan - 1);
    db.setKartuBelumTuntas(konteks.jid, null);
    db.setStartBacaanId(konteks.jid, bacaan.urutan - 1);
  });
  return {
    sukses: true,
    surat_ayat: bacaan.surat_ayat,
    catatan_untuk_ai: `Posisi bacaan user dipindah ke sekitar ${bacaan.surat_ayat}. Bacaan berikutnya yang dikirim akan mulai dari sini, dan progress/pace dihitung ulang dari titik ini.`,
  };
}

async function eksekusiKirimBacaanLanjutan(args, konteks) {
  return await konteks.kirimBacaanLanjutan({
    jumlah: Math.trunc(Number(args?.jumlah)) || null,
    sampaiTarget: args?.sampai_target === true || args?.sampai_target === 'true',
    paksaKartu: args?.sekali_ini === true || args?.sekali_ini === 'true',
  });
}

async function eksekusiKirimTerjemahBacaan(args, konteks) {
  return await konteks.kirimTerjemahBacaan(args?.nama_surat
    ? { surat: args.nama_surat, ayat: Math.trunc(Number(args.nomor_ayat)) || 1, sampai: Math.trunc(Number(args.sampai_ayat)) || null }
    : undefined);
}

async function eksekusiAturPengingat(args, konteks) {
  const setelah = args.setelah ? String(args.setelah).toLowerCase() : null;
  const waktu = jadwal.hitungWaktuTunda(
    { setelah, jam: args.jam === undefined ? NaN : Math.trunc(Number(args.jam)), menit: Math.trunc(Number(args.menit)) || 0, periode: args.periode || null },
    db.getUser(konteks.jid).location
  );
  if (!waktu) return { sukses: false, pesan: 'Waktunya belum jelas.', catatan_untuk_ai: 'Tanyakan jam berapa atau habis sholat apa.' };
  db.aturPengingatTunda(konteks.jid, waktu);
  const kapan = jadwal.sebutWaktu(waktu);
  return { sukses: true, kapan, catatan_untuk_ai: `Pengingat dipasang ${kapan}. Konfirmasi singkat.` };
}

async function eksekusiCatatMasukan({ jenis, isi }, konteks) {
  const teks = String(isi ?? '').trim();
  if (teks.length < 3) return { sukses: false, pesan: 'Isi masukan kosong.' };
  db.simpanMasukanUser(konteks.jid, String(jenis || 'lain').slice(0, 30), teks.slice(0, 1000));
  return { sukses: true, catatan_untuk_ai: 'Masukan tersimpan untuk dibaca pengelola. Ucapkan terima kasih singkat, tanpa menjanjikan kapan dikerjakan.' };
}

async function eksekusiEstimasiKhatam(args, konteks) {
  return {
    sukses: true,
    ...progres.perkiraanKhatam(konteks.jid, args?.sebelum),
    catatan_untuk_ai: 'Angka sudah final, jangan hitung ulang. Sebut sebagai perkiraan (tanggal Ramadhan bisa selisih satu hari). Kalau tempo yang dibutuhkan lebih cepat dari 1 juz per hari, sampaikan jujur dengan lembut. Jangan sebut angka kartu/halaman.',
  };
}

async function eksekusiKirimAlkahfi(_, konteks) {
  const hasil = await konteks.kirimAlkahfi();
  if (!hasil.sukses) return hasil;
  return {
    ...hasil,
    catatan_untuk_ai: `Kartu Al-Kahfi (${hasil.surat_ayat}) sudah terkirim. Sebutkan singkat, bilang kalau mau lanjut tinggal balas "kahfi" lagi.`,
  };
}

async function eksekusiAktifkanModeHalangan(_, konteks) {
  const user = db.getUser(konteks.jid);
  if (user.gender === 'L') {
    return { sukses: false, pesan: 'Mode terjemah-saja ini khusus untuk halangan (haid).', catatan_untuk_ai: 'User laki-laki. Kalau dia cuma ingin membaca terjemah, kirim lewat kirim_terjemah_bacaan.' };
  }
  if (user.mode_baca_arab_saja === 0) {
    return { sukses: false, pesan: 'Mode terjemah-saja sudah aktif sebelumnya.' };
  }
  db.setModeArabSaja(konteks.jid, false);
  return { sukses: true, catatan_untuk_ai: 'Mode terjemah-saja berhasil diaktifkan. Beri tahu user dengan hangat, singkat.' };
}

async function eksekusiNonaktifkanModeHalangan(_, konteks) {
  const user = db.getUser(konteks.jid);
  if (user.mode_baca_arab_saja === 1) {
    return { sukses: false, pesan: 'User sudah dalam mode bacaan Arab normal.' };
  }
  db.setModeArabSaja(konteks.jid, true);
  return { sukses: true, catatan_untuk_ai: 'Mode kembali ke bacaan Arab normal. Beri tahu user dengan hangat, singkat.' };
}

async function eksekusiCatatUserBelumBaca(_, konteks) {
  db.catatBelumBacaHariIni(konteks.jid, db.tanggalHariIniISO()); // maksimal sekali per hari
  db.setUserState(konteks.jid, 'IDLE');
  db.setSudahLaporSesiIni(konteks.jid, true);
  const user = db.getUser(konteks.jid);

  return {
    sukses: true,
    counter_belum_baca: user.consecutive_no_response,
    catatan_untuk_ai: user.consecutive_no_response >= 3
      ? `User sudah ${user.consecutive_no_response}x berturut-turut belum sempat tilawah. Tanyakan dengan lembut, TANPA menghakimi, apa yang membuatnya belum sempat.${user.motivasi_personal ? ` Ingatkan dengan motivasi personalnya sendiri: "${user.motivasi_personal}".` : ''}`
      : 'Tanggapi dengan hangat, tidak menghakimi, tetap menyemangati tanpa memaksa.',
  };
}

async function eksekusiUpdatePreferensiUser(args, konteks) {
  const fieldDiubah = Object.keys(args).filter((k) => args[k] !== undefined && args[k] !== null);
  if (fieldDiubah.length === 0) {
    return { sukses: false, pesan: 'Tidak ada data yang diubah.' };
  }
  db.updateUserFields(konteks.jid, args);
  return { sukses: true, field_diubah: fieldDiubah, data_baru: args };
}

async function eksekusiAturFiturDawam(args, konteks) {
  const fieldDiubah = Object.keys(args).filter((k) => args[k] !== undefined && args[k] !== null);
  if (fieldDiubah.length === 0) {
    return { sukses: false, pesan: 'Tidak ada pengaturan yang diubah.' };
  }
  const dataUntukDb = { ...args };
  delete dataUntukDb.waktu_pengingat;
  if (args.waktu_pengingat !== undefined && args.waktu_pengingat !== null) {
    const diminta = [].concat(args.waktu_pengingat).map((w) => String(w).trim().toLowerCase());
    const sah = [...new Set(diminta.filter((w) => notifikasi.NAMA_SLOT.includes(w)))];
    if (sah.length === 0 || sah.length > notifikasi.MAKS_SLOT) {
      return {
        sukses: false,
        pesan: `Pilih 1 sampai ${notifikasi.MAKS_SLOT} waktu: ${notifikasi.NAMA_SLOT.join(', ')}.`,
        catatan_untuk_ai: `Pesan harian maksimal ${notifikasi.MAKS_SLOT} kali sehari. Tanyakan waktu mana yang paling pas. Kalau maksudnya diingatkan shalat di semua waktu, pakai sholat_lima_waktu=true.`,
      };
    }
    dataUntukDb.slot_pengingat = notifikasi.bacaSlot(sah.join(',')).join(',');
  }
  if (dataUntukDb.sholat_lima_waktu === true) dataUntukDb.reminder_sholat_aktif = true;
  if (dataUntukDb.reminder_sholat_aktif === false) dataUntukDb.sholat_lima_waktu = false;
  if (dataUntukDb.kartu_per_kirim !== undefined && dataUntukDb.kartu_per_kirim !== null) {
    const n = Math.trunc(Number(dataUntukDb.kartu_per_kirim));
    if (!Number.isFinite(n) || n < 0 || n > 10) {
      return { sukses: false, pesan: 'Jumlah kartu per kirim harus 1 sampai 10, atau 0 untuk otomatis.' };
    }
    dataUntukDb.kartu_per_kirim = n;
  }
  if (typeof dataUntukDb.tampil_di_rekap === 'boolean') dataUntukDb.tampil_di_rekap = dataUntukDb.tampil_di_rekap ? 1 : 0;
  for (const k of ['sholat_lima_waktu', 'reminder_sholat_aktif', 'tawaran_tilawah_aktif', 'tawaran_alkahfi_aktif', 'reminder_jumat_laki_aktif']) {
    if (typeof dataUntukDb[k] === 'boolean') dataUntukDb[k] = dataUntukDb[k] ? 1 : 0;
  }
  db.updateUserFields(konteks.jid, dataUntukDb);
  return {
    sukses: true,
    field_diubah: fieldDiubah,
    catatan_untuk_ai: 'Pengaturan berhasil diubah. Konfirmasi singkat ke user apa yang baru saja dimatikan/dinyalakan/diubah.',
  };
}

async function eksekusiGetPengaturanUser(_, konteks) {
  const user = db.getUser(konteks.jid);
  const emoji = (aktif) => (aktif ? '✅' : '❌');

  const slot = notifikasi.bacaSlot(user.slot_pengingat);
  const jadwalSapa = (slot.length ? slot : notifikasi.SLOT_DEFAULT).map((s) => notifikasi.LABEL_SLOT[s]).join(' dan ');
  const wilayah = jadwal.koordinatLokasi(user.location);
  const ingatShalat = user.reminder_sholat_aktif !== 0;
  const limaWaktu = ingatShalat && user.sholat_lima_waktu === 1;

  const baris = [
    `🕒 Dawam menyapa di waktu: ${jadwalSapa}`,
    `📍 Waktu shalat mengikuti: ${wilayah.dikenali ? user.location : 'Jakarta (domisili belum dikenali)'}`,
    `${emoji(user.tampil_di_rekap !== 0)} Nama tampil di rekap grup: ${user.tampil_di_rekap !== 0 ? 'ya' : 'tidak'}`,
    `${emoji(ingatShalat)} Ingatkan shalat di pesan harian: ${ingatShalat ? 'aktif' : 'nonaktif'}`,
    `${emoji(limaWaktu)} Pengingat shalat 5 waktu: ${limaWaktu ? 'aktif' : 'nonaktif'}`,
    `${emoji(user.tawaran_tilawah_aktif !== 0)} Tawaran tilawah: ${user.tawaran_tilawah_aktif !== 0 ? `aktif${user.bentuk_bacaan === 'reminder' ? ' (versi teks, tanpa kartu gambar)' : ' (kirim kartu gambar)'}` : 'nonaktif'}`,
    `${emoji(user.tawaran_alkahfi_aktif !== 0)} Tawaran Al-Kahfi (Jumat): ${user.tawaran_alkahfi_aktif !== 0 ? 'aktif' : 'nonaktif'}`,
  ];
  if (user.gender === 'L') {
    baris.push(`${emoji(user.reminder_jumat_laki_aktif !== 0)} Reminder Jumat laki-laki: ${user.reminder_jumat_laki_aktif !== 0 ? 'aktif' : 'nonaktif'}`);
  }

  return {
    sukses: true,
    teks_pengaturan: baris.join('\n'),
    catatan_untuk_ai: 'Kirim field teks_pengaturan PERSIS APA ADANYA (list yang sudah jadi), boleh tambah 1 kalimat pembuka singkat sebelum list dan tawaran mau ubah apa di akhir, TAPI JANGAN mengubah/menyusun ulang isi list itu sendiri.',
  };
}

async function eksekusiTanyaBacaanHariLain({ tanggal_relatif }, konteks) {
  const mapHari = { kemarin: 1, dua_hari_lalu: 2, tiga_hari_lalu: 3 };
  const mundur = mapHari[tanggal_relatif] || 1;
  const tanggalISO = db.tanggalMundurISO(mundur);

  const log = db.getLogBacaanHarianByTanggal(konteks.jid, tanggalISO);
  if (!log) {
    return {
      sukses: true,
      ada_data: false,
      tanggal: tanggalISO,
      pesan: 'Tidak ada catatan bacaan di tanggal itu (kemungkinan user tidak tilawah hari itu).',
    };
  }
  return {
    sukses: true,
    ada_data: true,
    tanggal: tanggalISO,
    surat_ayat_terakhir: log.surat_ayat_akhir,
    jumlah_kartu: log.jumlah_kartu,
  };
}

async function eksekusiAturJedaTilawah({ lama_hari, sampai_tanggal, akhiri }, konteks) {
  const user = db.getUser(konteks.jid);
  if (!user) return { sukses: false, pesan: 'User tidak ditemukan.' };

  if (akhiri === true || akhiri === 'true') {
    const sebelumnya = db.sedangJeda(user);
    db.setJedaSampai(konteks.jid, null);
    return {
      sukses: true,
      jeda_aktif: false,
      catatan_untuk_ai: sebelumnya
        ? 'Jeda tilawah user sudah diakhiri; pengingat dan rekap kembali normal. Sambut hangat tanpa menekan, boleh tawarkan lanjut baca kapan pun dia siap.'
        : 'User sebenarnya tidak sedang jeda. Tanggapi santai saja.',
    };
  }

  const hariIni = db.tanggalHariIniISO();
  let sampai = null;
  if (typeof sampai_tanggal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(sampai_tanggal.trim())) {
    const sel = db.selisihHariISO(hariIni, sampai_tanggal.trim());
    if (sel >= 0 && sel <= 59) sampai = sampai_tanggal.trim();
  }
  if (!sampai && lama_hari !== undefined && lama_hari !== null && lama_hari !== '') {
    const n = Math.round(Number(lama_hari));
    if (Number.isFinite(n) && n >= 1 && n <= 60) sampai = db.tanggalMajuISO(n - 1);
  }
  if (!sampai) {
    return {
      sukses: false,
      pesan: 'Lama jeda tidak jelas atau di luar batas (1-60 hari).',
      catatan_untuk_ai: 'Tanyakan dengan lembut berapa hari kira-kira jedanya (maksimal 60 hari). Jangan menanyakan alasan.',
    };
  }

  db.setJedaSampai(konteks.jid, sampai);
  return {
    sukses: true,
    jeda_aktif: true,
    jeda_sampai: sampai,
    catatan_untuk_ai: `Jeda tilawah dicatat sampai ${sampai} (inklusif). Selama itu Dawam tidak menawari/mengingatkan tilawah, dia tidak ditag dan tampil "sedang jeda" di rekap grup, lalu otomatis kembali setelah tanggal itu. Tanggapi dengan hangat dan penuh pengertian, TANPA menghakimi dan TANPA menanyakan alasan; doakan semoga lekas lapang. Sebut sampai kapan jedanya (tanggalnya) dan bahwa kalau mau mulai lagi lebih awal tinggal bilang.`,
  };
}

async function eksekusiMintaBerhentiDawam({ feedback }, konteks) {
  if (feedback) {
    db.simpanFeedbackBerhenti(konteks.jid, feedback);
  }
  db.nonaktifkanUser(konteks.jid);
  db.catatEvent(konteks.jid, 'BERHENTI', feedback || null);
  return {
    sukses: true,
    feedback_tersimpan: !!feedback,
    catatan_untuk_ai: 'Dawam berhasil dinonaktifkan untuk user ini. Beri tahu dengan hangat bahwa semua pesan otomatis berhenti, TANPA menghakimi keputusannya, dan beri tahu dia bisa aktif lagi kapan saja cukup dengan bilang ke Dawam (misal "aktifin lagi" / "lanjut lagi") kapanpun dia mau.',
  };
}

async function eksekusiAktifkanKembaliDawam(_, konteks) {
  const user = db.getUser(konteks.jid);
  if (user.is_active === 1) {
    return { sukses: false, pesan: 'User sudah dalam status aktif sebelumnya.' };
  }
  db.aktifkanKembaliUser(konteks.jid);
  return {
    sukses: true,
    catatan_untuk_ai: 'Dawam berhasil diaktifkan kembali. Sambut hangat, beri tahu singkat bahwa reminder sholat & tilawah akan jalan lagi seperti biasa (progress & data lama tetap tersimpan, tidak hilang).',
  };
}

async function eksekusiBroadcastKeGrupSosial({ isi_pesan }, konteks) {
  const user = db.getUser(konteks.jid);
  if (!user.group_sosial_jid) {
    return {
      sukses: false,
      pesan: 'User belum terhubung ke grup sosial manapun. Beri tahu user untuk kirim pesan apa saja di grup yang mau dijadikan grup sosialnya, nanti otomatis terhubung.',
    };
  }

  const namaPengirim = user.name || 'Seseorang';
  if (cekCooldown(`broadcast:${konteks.jid}`, COOLDOWN_BROADCAST_MS) > 0) {
    return {
      sukses: false,
      pesan: 'Baru saja mengirim ke grup.',
      catatan_untuk_ai: 'User baru saja kirim pesan ke grup beberapa saat lalu. Minta dia tunggu sebentar sebelum kirim lagi supaya grup tidak kebanjiran.',
    };
  }
  const terkirim = await konteks.kirimKeGrup(user.group_sosial_jid, `${namaPengirim}: ${isi_pesan}`);

  if (!terkirim) {
    return { sukses: false, pesan: 'Gagal mengirim pesan ke grup.' };
  }
  tandaiCooldown(`broadcast:${konteks.jid}`);

  db.catatAktivitasGroup(user.group_sosial_jid, konteks.jid, 'BROADCAST_PERSONAL', isi_pesan.slice(0, 200));

  return { sukses: true, catatan_untuk_ai: 'Pesan berhasil dikirim ke grup sosial. Beri tahu user singkat bahwa sudah terkirim.' };
}

// ---- Power user: feedback ke tim ----

const LABEL_STATUS_FEEDBACK = {
  PENDING: 'menunggu diteruskan ke tim',
  TERKIRIM: 'sudah diteruskan ke tim, belum dikerjakan',
  SELESAI: 'sudah dikerjakan',
};

function tolakBukanPowerUser() {
  return {
    sukses: false,
    pesan: 'User ini bukan Power User.',
    catatan_untuk_ai: 'Fitur feedback ke tim hanya untuk Power User. Jangan menjanjikan masukan ini akan sampai ke tim. Tanggapi natural, boleh bilang idenya bagus dan akan ditampung, tanpa janji apapun.',
  };
}

async function eksekusiKirimFeedbackDawam({ isi, kategori }, konteks) {
  if (!power.isPowerUser(konteks.jid)) return tolakBukanPowerUser();

  const teks = String(isi ?? '').trim();
  if (teks.length < 8) {
    return { sukses: false, pesan: 'Isi masukan terlalu singkat.', catatan_untuk_ai: 'Isi masukannya belum cukup jelas untuk dicatat. Tanya user dengan natural apa yang terjadi / apa yang dia harapkan, baru catat setelah jelas.' };
  }
  if (teks.length > power.BATAS_PANJANG_FEEDBACK) {
    return { sukses: false, pesan: 'Isi masukan terlalu panjang.', catatan_untuk_ai: `Isi masukan melebihi ${power.BATAS_PANJANG_FEEDBACK} karakter. Ringkas dulu intinya (tetap pertahankan detail penting) lalu panggil ulang.` };
  }

  const sama = db.cariFeedbackPendingSama(konteks.jid, teks);
  if (sama) {
    return { sukses: true, id: sama, sudah_ada: true, catatan_untuk_ai: `Masukan yang sama persis sudah tercatat sebagai #${sama}. Beri tahu user itu sudah tercatat, jangan dicatat ulang.` };
  }

  if (db.hitungFeedbackPowerHariIni(konteks.jid) >= power.BATAS_FEEDBACK_PER_HARI) {
    return { sukses: false, pesan: 'Batas harian tercapai.', catatan_untuk_ai: `User sudah mengirim ${power.BATAS_FEEDBACK_PER_HARI} masukan hari ini, batas harian tercapai. Sampaikan dengan lembut, minta lanjut besok, dan terima kasih atas semangatnya.` };
  }

  const id = db.simpanFeedbackPower(konteks.jid, teks, kategori);
  return {
    sukses: true,
    id,
    kategori: db.KATEGORI_FEEDBACK.includes(kategori) ? kategori : 'LAIN',
    catatan_untuk_ai: `Tercatat sebagai feedback #${id}. Sebutkan singkat apa yang dicatat beserta nomor #${id}, bilang masukan dikumpulkan lalu diteruskan ke tim, dan dia akan dikabari kalau sudah dikerjakan. JANGAN menjanjikan kapan atau apakah pasti dikerjakan.`,
  };
}

async function eksekusiUbahFeedbackDawam({ id, isi_baru, kategori }, konteks) {
  if (!power.isPowerUser(konteks.jid)) return tolakBukanPowerUser();

  const nomor = Math.trunc(Number(id));
  const teks = String(isi_baru ?? '').trim();
  if (teks.length < 8 || teks.length > power.BATAS_PANJANG_FEEDBACK) {
    return { sukses: false, pesan: 'Isi baru tidak valid.', catatan_untuk_ai: `Isi feedback harus 8 sampai ${power.BATAS_PANJANG_FEEDBACK} karakter dan lengkap. Perbaiki lalu panggil ulang, atau tanya user.` };
  }

  if (db.ubahFeedbackPending(nomor, konteks.jid, teks, kategori)) {
    return { sukses: true, id: nomor, catatan_untuk_ai: `Feedback #${nomor} berhasil diperbarui. Konfirmasi singkat ke user.` };
  }

  const ada = db.getFeedbackPower(nomor);
  if (!ada || ada.user_jid !== konteks.jid) {
    return { sukses: false, pesan: 'Feedback tidak ditemukan.', catatan_untuk_ai: `Tidak ada feedback #${nomor} milik user ini. Cek nomornya lewat get_feedback_saya kalau perlu.` };
  }
  return {
    sukses: false,
    pesan: 'Feedback sudah diteruskan ke tim.',
    catatan_untuk_ai: `Feedback #${nomor} sudah diteruskan ke tim jadi tidak bisa diubah lagi. Tawarkan untuk mencatat tambahan/koreksinya sebagai feedback baru lewat kirim_feedback_dawam (sebut bahwa ini lanjutan dari #${nomor}).`,
  };
}

async function eksekusiGetFeedbackSaya(_, konteks) {
  if (!power.isPowerUser(konteks.jid)) return tolakBukanPowerUser();
  const daftar = db.getFeedbackPowerUser(konteks.jid, 10);
  if (daftar.length === 0) {
    return { sukses: true, jumlah: 0, catatan_untuk_ai: 'User ini belum pernah mengirim feedback.' };
  }
  return {
    sukses: true,
    jumlah: daftar.length,
    feedback: daftar.map((f) => ({
      id: f.id,
      tanggal: f.tanggal,
      kategori: f.kategori,
      isi: f.isi_asli.length > 200 ? `${f.isi_asli.slice(0, 200)}...` : f.isi_asli,
      status: LABEL_STATUS_FEEDBACK[f.status] || f.status,
      catatan_tim: f.catatan_selesai || null,
    })),
    catatan_untuk_ai: 'Ringkas status feedback ini apa adanya sesuai field status. Jangan mengarang perkiraan waktu pengerjaan.',
  };
}

const EKSEKUTOR_PERSONAL = {
  kirim_feedback_dawam: eksekusiKirimFeedbackDawam,
  ubah_feedback_dawam: eksekusiUbahFeedbackDawam,
  get_feedback_saya: eksekusiGetFeedbackSaya,
  get_progress_user: eksekusiGetProgressUser,
  get_info_mushaf: eksekusiGetInfoMushaf,
  kirim_bacaan_lanjutan: eksekusiKirimBacaanLanjutan,
  kirim_terjemah_bacaan: eksekusiKirimTerjemahBacaan,
  kirim_alkahfi_lanjutan: eksekusiKirimAlkahfi,
  estimasi_khatam: eksekusiEstimasiKhatam,
  catat_masukan_user: eksekusiCatatMasukan,
  atur_pengingat_sekali: eksekusiAturPengingat,
  batalkan_laporan_terakhir: eksekusiBatalkanLaporan,
  aktifkan_mode_terjemah_halangan: eksekusiAktifkanModeHalangan,
  nonaktifkan_mode_terjemah_halangan: eksekusiNonaktifkanModeHalangan,
  catat_user_belum_baca: eksekusiCatatUserBelumBaca,
  update_preferensi_user: eksekusiUpdatePreferensiUser,
  set_posisi_bacaan: eksekusiSetPosisiBacaan,
  broadcast_ke_grup_sosial: eksekusiBroadcastKeGrupSosial,
  tanya_bacaan_hari_lain: eksekusiTanyaBacaanHariLain,
  minta_berhenti_dawam: eksekusiMintaBerhentiDawam,
  atur_jeda_tilawah: eksekusiAturJedaTilawah,
  aktifkan_kembali_dawam: eksekusiAktifkanKembaliDawam,
  atur_fitur_dawam: eksekusiAturFiturDawam,
  get_pengaturan_user: eksekusiGetPengaturanUser,
  lapor_bacaan_manual: eksekusiLaporBacaanManual,
  lapor_bacaan_by_ayat: eksekusiLaporBacaanByAyat,
  koreksi_catatan_bacaan: eksekusiKoreksiCatatanBacaan,
};

// ========== EKSEKUTOR — GRUP ==========
// konteks wajib berisi: { groupJid }

async function eksekusiGetRekapProgressGrup(_, konteks) {
  const rekap = db.getRekapProgressGroup(konteks.groupJid);
  if (rekap.length === 0) {
    return { sukses: true, jumlah: 0, pesan: 'Belum ada anggota grup yang tercatat progress-nya.' };
  }
  return { sukses: true, jumlah: rekap.length, daftar: rekap };
}

async function eksekusiMintaRekapHarian(_, konteks) {
  if (cekCooldown(`rekap:${konteks.groupJid}`, COOLDOWN_REKAP_MS) > 0) {
    return {
      sukses: false,
      pesan: 'Rekap harian baru saja dikirim.',
      catatan_untuk_ai: 'Rekap harian baru saja dikirim ke grup (belum 10 menit). Bilang santai bahwa rekapnya barusan sudah ada di atas, jadi scroll saja dulu.',
    };
  }
  const hasil = await konteks.kirimRekapHarian(konteks.groupJid);
  if (hasil.terkirim) tandaiCooldown(`rekap:${konteks.groupJid}`);
  if (!hasil.terkirim) {
    return {
      sukses: false,
      pesan: 'Belum ada anggota grup yang aktivasi personal, jadi belum ada progress yang bisa direkap.',
    };
  }
  return {
    sukses: true,
    jumlah_ditag: hasil.jidUntukMention.length,
    catatan_untuk_ai: `Rekap harian sudah terkirim sebagai pesan terpisah. JANGAN mengulang isinya -- cukup balas singkat seperti "oke, rekapnya udah di atas ya 👆".`,
  };
}

async function eksekusiTagAnggotaGrup({ kriteria, nama_target, pesan_pembuka }, konteks) {
  if (konteks.apakahAdmin && !(await konteks.apakahAdmin())) {
    return { sukses: false, pesan: 'Menandai anggota hanya untuk admin grup.', catatan_untuk_ai: 'Sampaikan dengan santai bahwa menandai anggota hanya bisa diminta admin grup.' };
  }
  if (cekCooldown(`tag:${konteks.groupJid}`, COOLDOWN_TAG_MS) > 0) {
    return {
      sukses: false,
      pesan: 'Tag baru saja dikirim.',
      catatan_untuk_ai: 'Tag ke anggota baru saja dikirim ke grup beberapa menit lalu. Bilang santai agar tunggu sebentar supaya anggota tidak terganggu.',
    };
  }
  const dataRekap = db.getRekapProgressGroup(konteks.groupJid);

  let targetList;
  switch (kriteria) {
    case 'belum_aktivasi':
      targetList = dataRekap.filter((d) => !d.sudah_aktivasi_personal);
      break;
    case 'belum_baca_hari_ini':
      targetList = dataRekap.filter((d) => d.sudah_aktivasi_personal && !d.sudah_baca_hari_ini && !d.sedang_jeda);
      break;
    case 'di_bawah_pace':
      targetList = dataRekap.filter((d) => d.sudah_aktivasi_personal && d.status_pace === 'DI_BAWAH_PACE' && !d.sedang_jeda);
      break;
    case 'nama_spesifik': {
      if (!nama_target) {
        return { sukses: false, pesan: 'nama_target wajib diisi untuk kriteria nama_spesifik.' };
      }
      const namaLower = nama_target.trim().toLowerCase();
      targetList = dataRekap.filter((d) => (d.nama || '').toLowerCase().includes(namaLower));
      break;
    }
    default:
      return { sukses: false, pesan: `Kriteria "${kriteria}" tidak dikenali.` };
  }

  const jidList = targetList.map((d) => d.jid).filter(Boolean);

  if (jidList.length === 0) {
    return {
      sukses: false,
      pesan: `Tidak ada anggota yang cocok dengan kriteria "${kriteria}"${nama_target ? ` (nama: ${nama_target})` : ''}.`,
    };
  }

  const terkirim = await konteks.kirimTagKeGrup(konteks.groupJid, pesan_pembuka, jidList);
  if (!terkirim) {
    return { sukses: false, pesan: 'Gagal mengirim tag ke grup.' };
  }
  tandaiCooldown(`tag:${konteks.groupJid}`);
  return {
    sukses: true,
    jumlah_ditag: jidList.length,
    nama_yang_ditag: targetList.map((d) => d.nama),
    catatan_untuk_ai: 'Pesan tag sudah terkirim sebagai pesan terpisah. Balas singkat saja, JANGAN mengulang isi pesan/nama yang ditag.',
  };
}

async function eksekusiSetGrupSosialIni(_, konteks) {
  const berhasil = db.setGroupSosialJikaBelumAda(konteks.senderJid, konteks.groupJid);

  if (!berhasil) {
    return {
      sukses: false,
      pesan: 'User sudah terhubung ke grup sosial lain sebelumnya. Kalau mau pindah, perlu fitur ganti grup sosial (belum tersedia).',
    };
  }

  return { sukses: true, catatan_untuk_ai: 'Grup ini berhasil dijadikan grup sosial user. Beri tahu singkat bahwa mulai sekarang progressnya akan di-report ke sini.' };
}

// Klaim card lelang Isya -- cari apakah ada tawaran aktif untuk nama_target di grup ini,
// kalau ada, kirim card LANJUTAN milik nama_target secara PERSONAL ke yang klaim (senderJid),
// bukan ke grup. Grup cuma dapat teks konfirmasi.
async function eksekusiKlaimCardKawan({ nama_target }, konteks) {
  const tawaran = konteks.ambilTawaranLelangAktif(konteks.groupJid, nama_target);
  if (!tawaran) {
    return {
      sukses: false,
      pesan: `Tidak ada tawaran lelang aktif untuk "${nama_target}" di grup ini saat ini (mungkin sudah diklaim orang lain, atau belum pernah ditawarkan hari ini).`,
    };
  }

  if (tawaran.jid === konteks.senderJid) {
    return { sukses: false, pesan: 'Itu card milik sendiri.', catatan_untuk_ai: 'Sampaikan santai bahwa itu card miliknya sendiri; kalau mau baca tinggal balas "lanjut" di chat pribadi.' };
  }
  const hasilKirim = await konteks.kirimCardLelangPersonal(konteks.senderJid, tawaran.jid);
  if (!hasilKirim.sukses) {
    return { sukses: false, pesan: hasilKirim.pesan || 'Gagal mengirim card.' };
  }

  konteks.tandaiTawaranSudahDiklaim(konteks.groupJid, tawaran.jid);

  return {
    sukses: true,
    nama_pemilik_card: tawaran.nama,
    catatan_untuk_ai: `Card lanjutan milik ${tawaran.nama} berhasil dikirim PERSONAL ke chat pribadi yang klaim. Beri tahu singkat di grup bahwa card sudah dikirim ke chat pribadinya, tanpa perlu detail isi bacaannya.`,
  };
}

// Lapor bacaan dari dalam grup: dicatat ke akun PERSONAL si pengirim (konteks.senderJid),
// pakai logic yang sama persis dengan lapor di chat pribadi supaya masuk log harian + rekap.
function bungkusLaporDariGrup(eksekutorPersonal) {
  return async (args, konteks) => {
    const user = db.getUser(konteks.senderJid);
    if (!user || user.is_registered !== 1) {
      return {
        sukses: false,
        pesan: 'Pengirim belum aktivasi personal, jadi laporannya belum bisa dicatat.',
        catatan_untuk_ai: 'JANGAN bilang laporannya sudah tercatat. Tanggapi hangat, lalu ajak dia kirim kata "dawam" ke chat pribadi dulu biar progressnya bisa tercatat, baru lapor lagi.',
      };
    }
    return eksekutorPersonal(args, { ...konteks, jid: konteks.senderJid, dariGrup: true });
  };
}

const EKSEKUTOR_GRUP = {
  lapor_bacaan_manual: bungkusLaporDariGrup(eksekusiLaporBacaanManual),
  lapor_bacaan_by_ayat: bungkusLaporDariGrup(eksekusiLaporBacaanByAyat),
  atur_jeda_tilawah: bungkusLaporDariGrup(eksekusiAturJedaTilawah),
  get_rekap_progress_grup: eksekusiGetRekapProgressGrup,
  get_info_mushaf: eksekusiGetInfoMushaf,
  minta_rekap_harian: eksekusiMintaRekapHarian,
  tag_anggota_grup: eksekusiTagAnggotaGrup,
  set_grup_sosial_ini: eksekusiSetGrupSosialIni,
  klaim_card_kawan: eksekusiKlaimCardKawan,
};

module.exports = {
  TOOLS_PERSONAL,
  TOOLS_POWER,
  toolsPersonalUntuk,
  TOOLS_GRUP,
  EKSEKUTOR_PERSONAL,
  EKSEKUTOR_GRUP,
};