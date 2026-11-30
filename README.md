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
