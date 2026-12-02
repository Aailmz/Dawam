// Konfigurasi pm2. HANYA untuk pemasangan baru: kalau bot sudah jalan di pm2 dengan nama lain, cukup
// `pm2 restart <nama-lama>`. Dua proses dengan sesi WhatsApp yang sama akan saling memutus.
module.exports = {
  apps: [
    {
      name: 'dawam',
      script: 'index.js',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      restart_delay: 5000,
      max_memory_restart: '600M',
      time: true,
      env: { TZ: 'Asia/Jakarta' },
    },
  ],
};
