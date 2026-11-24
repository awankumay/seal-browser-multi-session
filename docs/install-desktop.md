# How To Install: Windows dan macOS (installer sekali klik)

Cara paling mudah memasang Seal Miriel Multi-Session Browser edisi **Standalone** di PC
Windows atau Mac. Installer membuat (build) aplikasi di dalam Docker, membuat konfigurasi,
meminta password admin, lalu membuka dashboard di browser. Tidak perlu Git, Node.js, atau
mengedit file `.env`.

> **Status pengujian:** installer macOS/Linux (`install.sh`) sudah diuji di Linux dengan
> Docker: instal baru, login, start sesi, ganti password, stop/start, update, uninstall.
> Installer Windows (`install.ps1`) dan langkah khusus Windows/macOS (Docker Desktop,
> klik dua kali, Apple Silicon) **belum diuji di Windows/Mac sungguhan**. Jika ada langkah
> yang gagal, kirimkan pesan error-nya.

## 1. Persyaratan

| Item | Minimal |
|---|---|
| OS | Windows 10 22H2 / Windows 11 (64-bit), atau macOS 13+ (Intel atau Apple Silicon M1 sampai M4) |
| RAM | 8 GB (2 sesi), 16 GB disarankan |
| Disk | 15 GB kosong |
| Internet | Instal pertama mengunduh sekitar 2 GB |
| Software | **Docker Desktop** (gratis untuk pribadi dan usaha kecil). Di Mac boleh juga **OrbStack**. |

Di Windows, aktifkan virtualisasi (Intel VT-x / AMD-V) di BIOS. Docker Desktop memasang
WSL2 sendiri saat instalasi.

Game berjalan dengan WebGL software (CPU), karena Docker Desktop tidak meneruskan GPU ke
container. Mulai dengan 1 sampai 2 sesi.

## 2. Pasang

1. Pasang **Docker Desktop** dari <https://www.docker.com/products/docker-desktop/>, lalu
   buka sekali sampai statusnya *running*. (Jika belum terpasang, installer di Windows bisa
   memasangnya lewat `winget`, di Mac lewat Homebrew bila ada.)
2. Ambil **ZIP source** aplikasi (lihat bagian 6 untuk cara membuatnya) dan ekstrak ke
   folder tetap, misalnya `Documents\seal-msb` (Windows) atau `~/seal-msb` (Mac). Jangan
   jalankan dari dalam ZIP, dan jangan hapus folder ini setelah instal: konfigurasi
   (`.env`) disimpan di sana.
3. Jalankan installer:
   - **Windows:** klik dua kali `installer\Install-Windows.cmd`. Jika muncul
     *Windows protected your PC*, klik **More info > Run anyway**.
   - **macOS:** klik kanan `installer/Install-macOS.command` > **Open** > **Open**
     (klik kanan diperlukan sekali karena file tidak ditandatangani Apple).
4. Tunggu build selesai, **10 sampai 15 menit** untuk pertama kali.
5. Ketik password admin baru (minimal 12 karakter) dua kali.
6. Dashboard terbuka otomatis di **http://localhost:8080**. Login dengan user `admin`.
   Di Windows ada shortcut **Seal MSB** di Desktop.

Gunakan **Chrome, Edge, atau Firefox** untuk membuka dashboard. Safari belum diuji.

## 3. Pemakaian sehari-hari

Jalankan installer yang sama lagi (klik dua kali). Karena sudah terpasang, muncul menu:

| Pilihan | Fungsi |
|---|---|
| 1 Start | Menyalakan aplikasi dan membuka dashboard |
| 2 Stop | Menghentikan aplikasi (profil login sesi tetap tersimpan) |
| 3 Update | Build ulang dari source di folder ini, lalu restart |
| 4 Ganti password | Membuat password admin baru |
| 5 Log | Menampilkan log aplikasi (tutup dengan Ctrl+C) |
| 6 Uninstall | Menghapus aplikasi; data hanya dihapus jika mengetik `HAPUS` |

Aplikasi ikut menyala setiap Docker Desktop berjalan. Aktifkan
*Docker Desktop > Settings > General > Start Docker Desktop when you sign in* agar jalan
setelah PC/Mac restart. Matikan sleep selama sesi dipakai.

**Update ke versi baru:** ekstrak ZIP versi baru **menimpa** folder lama (file `.env`
tidak ada di ZIP, jadi konfigurasi tetap), lalu jalankan installer dan pilih **3 Update**.
Profil login sesi tersimpan di volume Docker dan tidak hilang.

Dari terminal, pilihan yang sama bisa dipanggil langsung:

```powershell
# Windows (dari folder seal-msb)
.\installer\Install-Windows.cmd update
```

```bash
# macOS (Terminal, dari folder seal-msb)
bash installer/install.sh update
```

Pengaturan lain (misalnya `MAX_SESSIONS`) ada di file `.env` di folder seal-msb. Setelah
mengubahnya, pilih **1 Start** agar dipakai.

## 4. Akses dari HP atau perangkat lain

Dashboard hanya dibuka untuk komputer itu sendiri (`localhost`), dan login hanya bekerja
lewat `http://localhost` atau HTTPS. Untuk akses dari HP pakai Cloudflare Tunnel, lihat
langkah 9 di [install-windows.md](install-windows.md) (perintahnya sama di Mac).

## 5. Troubleshooting

| Gejala | Solusi |
|---|---|
| `Docker belum jalan` | Buka Docker Desktop, tunggu *running*, jalankan installer lagi |
| `build image gagal` | Biasanya koneksi terputus saat mengunduh. Jalankan installer lagi; bagian yang sudah terunduh tidak diulang |
| Port 8080 dipakai aplikasi lain | Installer otomatis memakai 8090, 8100, dst. Alamatnya ditampilkan di akhir instal |
| Login gagal terus | Pilih **4 Ganti password**. Pastikan memakai Chrome/Edge/Firefox |
| Sesi crash / lambat | Tambah RAM untuk Docker (*Settings > Resources*), kurangi jumlah sesi |
| Mac: *cannot be opened because it is from an unidentified developer* | Klik kanan > Open, atau di Terminal: `xattr -dr com.apple.quarantine ~/seal-msb` |
| Mac: *permission denied* saat membuka `.command` | Di Terminal: `bash ~/seal-msb/installer/install.sh` |
| Windows: jendela langsung tertutup | Jalankan dari PowerShell: `powershell -ExecutionPolicy Bypass -File installer\install.ps1` untuk melihat pesan error |

Panduan manual lengkap (Podman, backup, Cloudflare Tunnel): [install-windows.md](install-windows.md).

## 6. Membuat ZIP untuk dibagikan (pemilik repo)

Repo ini private, jadi ZIP dibuat oleh pemilik lalu dibagikan (misalnya lewat Google
Drive). Dari clone repo, di branch rilis (`main`):

```bash
git archive --format zip --prefix seal-msb/ -o seal-msb.zip HEAD
```

`git archive` menyimpan akhir baris CRLF untuk `Install-Windows.cmd` dan izin eksekusi
untuk `Install-macOS.command`, jadi kedua file langsung bisa diklik dua kali. Tombol
GitHub *Code > Download ZIP* menghasilkan isi yang sama (tanpa folder `seal-msb/`).
