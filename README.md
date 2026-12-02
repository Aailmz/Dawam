# Dawam
Work in Progress.

## Pesan harian

Aturannya ada di `notifikasi.js`. Pengingat shalat dan ajakan tilawah digabung jadi satu pesan template
(tanpa AI), maksimal dua kali sehari (default Subuh dan Maghrib).

| Terakhir chat / tilawah | Pesan |
| --- | --- |
| 0–2 hari | di waktu pilihan user (maks. 2) |
| 3–6 hari | 1 per hari, di jam user biasa aktif |
| 7–13 hari | Senin dan Kamis |
| 14 hari atau lebih | 1 pesan pamit, lalu diam sampai user chat lagi |

Pengingat shalat 5 waktu hanya untuk yang memintanya. Target hari ini tercapai atau sedang jeda: tidak ada
ajakan tilawah. Pengingat Jumat laki-laki tetap pesan tersendiri.

Waktunya mengikuti waktu shalat di domisili user (`jadwal.js`, library `adhan`, parameter Kemenag),
dicek tiap menit dengan toleransi 20 menit. Domisili yang tidak dikenali dihitung sebagai Jakarta; tambah
kota di tabel `KOTA`.

## Rekap dan progres

- `progres.js`: hari beruntun (jeda tidak memutus, satu hari bolong per 7 hari dimaafkan), ucapan selesai
  surat/juz, rekap 7 hari pribadi (perintah `rekap`, dan otomatis hari Ahad), perkiraan khatam.
- `rekap.js`: rekap grup hanya menyebut yang sudah tilawah, tanpa tag; user bisa menyembunyikan namanya.
  Ditutup persen "khatam bareng" 7 hari terakhir.

## Jalur cepat tanpa AI

Balasan yang maksudnya jelas dijawab `router.js`, sisanya diteruskan ke AI.

| User mengetik | Hasil |
| --- | --- |
| `lanjut`, atau `ya` setelah pengingat / kartu | kirim bacaan berikutnya |
| `1` / `2` / `3` setelah kartu | lanjut / terjemah / cukup |
| `lanjut 5`, `sisa` | kirim 5 kartu / sampai target hari ini (maks. 20 sekali kirim) |
| `al mulk 1-30`, `juz 27 selesai`, `6 halaman` | langsung tercatat (`parser.js`) |
| `batal` | batalkan pencatatan terakhir hari ini |
| `kahfi`, `menu` | cicilan Al-Kahfi / daftar perintah |

Laporan yang melompat jauh ditanya sekali: dibaca semua, pindah posisi, atau salah ketik. Riwayat untuk
`batal` ada di tabel `bacaan_event`.

Perintah lain: `murajaah ...` (posisi khataman tetap), `kemarin ...` (dicatat ke kemarin),
`terjemah al mulk 1`, `ingetin habis isya` / `ingetin jam 8 malam`, `sudah suci`, `privasi`, `hapus dataku`.

## Deploy

```bash
cp dawam.db ~/dawam-sebelum-deploy.db   # cadangan manual
git pull
npm ci                                  # wajib kalau package.json berubah
pm2 restart <nama-proses>               # cek nama dengan: pm2 ls
pm2 logs <nama-proses> --lines 50
```

Database yang skemanya lama otomatis dicadangkan ke `backups/` sebelum diubah. Untuk kembali ke versi
sebelumnya: `git checkout <commit-lama>`, `npm ci`, restart. Kolom tambahan tidak mengganggu kode lama.

Pemasangan baru saja: `pm2 start ecosystem.config.js`, scan QR dari log, lalu `pm2 save`.

`.env`: `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `OPERATOR_NUMBER`. Opsional: `DAWAM_BACKUP_DIR`,
`DAWAM_LOG_LENGKAP=1` (log memuat nomor dan isi chat, hanya untuk debug).

Persen khatam hanya naik sebanyak bacaan yang dikreditkan (melompat atau pindah posisi tidak menaikkannya).
Untuk memperbaiki angka user lama yang jelas keliru, sekali saja setelah deploy:
`node perbaiki_khatam.js` (hanya menampilkan), lalu `node perbaiki_khatam.js --terapkan`.

Target tilawah: 1 juz per N hari, N = 1 sampai 60.

Perintah operator di chat pribadi: `/stats` (juga dikirim otomatis 21:05), `/umumkan <teks>` ke semua grup
aktif, serta `/power` dan `/feedback` di bawah.

## Operasional

- Backup otomatis tiap 02:30 ke `backups/` (14 file terakhir, bisa diganti lewat `DAWAM_BACKUP_DIR`).
  Folder ini masih di server yang sama, jadi salin juga secara berkala ke luar VPS.
- `OPERATOR_NUMBER` menerima peringatan kalau pengiriman, AI, kartu, atau backup gagal (maks. sekali per jam
  per jenis).
- Tabel `events` mencatat `PROAKTIF`, `PAMIT`, `BALAS`, `BERHENTI`, `KARTU_GAGAL`, `KIRIM_GAGAL`, `AI_GAGAL`.

```sql
-- pesan terkirim vs balasan per hari (WIB)
SELECT date(waktu, '+7 hours') AS tanggal, SUM(jenis = 'PROAKTIF') AS dikirim, SUM(jenis = 'BALAS') AS balasan
FROM events GROUP BY 1 ORDER BY 1 DESC;
```

## Power User (feedback ke tim)

User tertentu bisa memberi masukan ke Dawam lewat chat biasa. Masukan disimpan ke DB, dirapikan, dan
dikirim sebagai satu digest ke nomor operator tiap malam. Pengerjaannya dilakukan manusia.

Konfigurasi `.env`:

| Variabel | Fungsi |
| --- | --- |
| `OPERATOR_NUMBER` | Nomor operator (contoh `081234567890`). Wajib untuk digest dan perintah operator. Operator otomatis power user. |
| `FEEDBACK_DIGEST_CRON` | Opsional, bentuk `M H * * *`. Default `0 21 * * *` (21:00 WIB). |

Perintah dari nomor operator (chat pribadi ke Dawam):

```
/power tambah 0812xxxx        jadikan power user
/power hapus 0812xxxx
/power daftar
/feedback daftar              feedback yang belum selesai
/feedback kirim               kirim digest sekarang
/feedback selesai 12-15 [catatan]   tandai selesai, pengirimnya otomatis dikabari
```

Kalau bot mati saat jam kirim, digest hari itu dikirim begitu bot hidup lagi (selama masih ada feedback
yang menunggu). Tabel baru: `power_users`, `feedback_power`, `feedback_digest_log` (dibuat otomatis,
tabel lama tidak diubah).
