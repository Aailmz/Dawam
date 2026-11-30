// Jumlah ayat tiap surat (urutan mushaf, ejaan sama dengan tabel bacaan). Dipakai untuk menolak ayat yang
// tidak ada. Tidak bisa diambil dari tabel bacaan saja: kartu lintas surat tidak menyimpan ayat terakhir
// surat pertamanya.
const DAFTAR = `
Al-Fatihah:7|Al-Baqarah:286|Ali 'Imran:200|An-Nisa':176|Al-Ma'idah:120|Al-An'am:165|Al-A'raf:206|Al-Anfal:75
At-Taubah:129|Yunus:109|Hud:123|Yusuf:111|Ar-Ra'd:43|Ibrahim:52|Al-Hijr:99|An-Nahl:128|Al-Isra':111|Al-Kahf:110
Maryam:98|Thaha:135|Al-Anbiya':112|Al-Hajj:78|Al-Mu'minun:118|An-Nur:64|Al-Furqan:77|Asy-Syu'ara':227|An-Naml:93
Al-Qashash:88|Al-'Ankabut:69|Ar-Rum:60|Luqman:34|As-Sajdah:30|Al-Ahzab:73|Saba':54|Fathir:45|Yasin:83
Ash-Shaffat:182|Shad:88|Az-Zumar:75|Ghafir:85|Fushshilat:54|Asy-Syura:53|Az-Zukhruf:89|Ad-Dukhan:59
Al-Jatsiyah:37|Al-Ahqaf:35|Muhammad:38|Al-Fath:29|Al-Hujurat:18|Qaf:45|Adz-Dzariyat:60|Ath-Thur:49|An-Najm:62
Al-Qamar:55|Ar-Rahman:78|Al-Waqi'ah:96|Al-Hadid:29|Al-Mujadalah:22|Al-Hasyr:24|Al-Mumtahanah:13|Ash-Shaff:14
Al-Jumu'ah:11|Al-Munafiqun:11|At-Taghabun:18|Ath-Thalaq:12|At-Tahrim:12|Al-Mulk:30|Al-Qalam:52|Al-Haqqah:52
Al-Ma'arij:44|Nuh:28|Al-Jinn:28|Al-Muzzammil:20|Al-Muddatstsir:56|Al-Qiyamah:40|Al-Insan:31|Al-Mursalat:50
An-Naba':40|An-Nazi'at:46|Abasa:42|At-Takwir:29|Al-Infithar:19|Al-Muthaffifin:36|Al-Insyiqaq:25|Al-Buruj:22
Ath-Thariq:17|Al-A'la:19|Al-Ghasyiyah:26|Al-Fajr:30|Al-Balad:20|Asy-Syams:15|Al-Lail:21|Adh-Dhuha:11
Asy-Syarh:8|At-Tin:8|Al-'Alaq:19|Al-Qadr:5|Al-Bayyinah:8|Az-Zalzalah:8|Al-'Adiyat:11|Al-Qari'ah:11
At-Takatsur:8|Al-'Ashr:3|Al-Humazah:9|Al-Fil:5|Quraisy:4|Al-Ma'un:7|Al-Kautsar:3|Al-Kafirun:6|An-Nashr:3
Al-Lahab:5|Al-Ikhlas:4|Al-Falaq:5|An-Nas:6
`;

const JUMLAH_AYAT = new Map(
  DAFTAR.trim().split(/[|\n]/).map((baris) => {
    const [nama, jumlah] = baris.split(':');
    return [nama, Number(jumlah)];
  })
);

module.exports = { JUMLAH_AYAT };
