# How To Install: Windows 10 / 11 (Docker Desktop atau Podman Desktop)

> **Ringkas (Podman/Docker + Tunnel):** [quickstart-windows.md](quickstart-windows.md).
>
> **Cara cepat:** installer sekali klik (Docker Desktop) ada di
> [install-desktop.md](install-desktop.md). Panduan di bawah ini adalah cara manual,
> untuk Podman atau jika ingin mengatur semuanya sendiri.

Panduan ini menjalankan Seal Miriel Multi-Session Browser di PC Windows memakai container
Linux di atas **WSL2**. Image dan `compose.yaml` sama dengan yang dipakai di server Ubuntu
([install-ubuntu.md](install-ubuntu.md)); yang berbeda hanya cara memasang engine dan
perintah yang dijalankan dari **PowerShell** (script `scripts/*.sh` hanya untuk Linux).

> **Status:** langkah container di bawah (build, `.env`, start, login lewat
> `http://localhost:8080`, backup/restore) sudah diuji dengan Docker dan Podman di Linux.
> Bagian khusus Windows (instalasi WSL2, Docker Desktop, Podman Desktop, perintah
> PowerShell) **belum diuji di mesin Windows sungguhan**. Jika ada langkah yang gagal,
> kirimkan pesan error-nya.

Cocok untuk: memakai dashboard di PC itu sendiri, atau sebagai server kecil di rumah. Untuk
server 24 jam, Ubuntu Server tetap disarankan.

## 1. Persyaratan

| Item | Minimal |
|---|---|
| Windows | Windows 10 22H2 (build 19045) atau Windows 11, 64-bit |
| Virtualisasi | Intel VT-x / AMD-V aktif di BIOS (cek: Task Manager > Performance > CPU > *Virtualization: Enabled*) |
| RAM | 8 GB (2 sesi), 16 GB disarankan |
| CPU | 4 core |
| Disk | 20 GB kosong di drive C: (WSL2 + image sekitar 2,5 GB + profil) |

Catatan penting:

- **GPU tidak otomatis masuk ke container.** WSL2 tidak punya `/dev/dri`; GPU Windows
  hanya tersedia lewat `/dev/dxg` + library `/usr/lib/wsl`. Tanpa pengaturan tambahan WebGL
  game berjalan di CPU (software) dan satu sesi bisa memakan beberapa core. Untuk memakai GPU
  lihat [Quickstart langkah 4a](quickstart-windows.md#4a-opsional-pakai-gpu-windows-wsl2).
  Mulai dengan 1 sampai 2 sesi.
- PC harus tetap menyala dan **tidak sleep** selama sesi dipakai
  (Settings > System > Power > Sleep: *Never* saat dicolok listrik).

## 2. Pasang WSL2

Buka **PowerShell sebagai Administrator**:

```powershell
wsl --install --no-distribution
wsl --update
wsl --set-default-version 2
```

Restart Windows bila diminta. Cek dengan `wsl --status` (harus *Default Version: 2*).

Batasi RAM/CPU yang dipakai WSL2 (berlaku untuk Docker Desktop dan Podman) dengan membuat
file `%UserProfile%\.wslconfig`:

```ini
[wsl2]
memory=8GB
processors=4
```

Lalu `wsl --shutdown` agar setting dipakai. Sesuaikan dengan RAM PC (sisakan minimal 4 GB
untuk Windows).

## 3. Pasang container engine (pilih satu)

### Opsi A: Docker Desktop (paling mudah)

1. Unduh dan pasang **Docker Desktop for Windows** dari situs resmi Docker.
2. Saat instalasi, pilih **Use WSL 2 instead of Hyper-V**.
3. Buka Docker Desktop. Di *Settings > General*, aktifkan **Start Docker Desktop when you
   sign in** agar container ikut jalan setelah PC restart.
4. Cek di PowerShell biasa:

```powershell
docker version
docker compose version
```

Lisensi: Docker Desktop gratis untuk pemakaian pribadi dan usaha kecil; perusahaan besar
butuh langganan berbayar. Jika itu masalah, pakai Opsi B.

### Opsi B: Podman Desktop

1. Unduh dan pasang **Podman Desktop** dari podman-desktop.io (sudah termasuk Podman).
2. Ikuti onboarding: pasang **Compose** saat ditawarkan (dibutuhkan untuk `podman compose`).
3. Buat Podman machine dengan resource yang cukup. Default-nya hanya 2 GB RAM, terlalu kecil
   untuk Chromium:

```powershell
podman machine init --cpus 4 --memory 8192 --disk-size 40
podman machine start
podman version
podman compose version
```

Jika machine sudah terlanjur dibuat:
`podman machine stop; podman machine set --cpus 4 --memory 8192; podman machine start`.

Agar jalan otomatis setelah PC restart, aktifkan start otomatis di *Podman Desktop >
Settings > Preferences* dan pastikan machine ikut dinyalakan.

> Di bawah ini, pengguna Podman mengganti `docker` dengan `podman` dan
> `docker compose` dengan `podman compose`.

## 4. Ambil kode

Pasang **Git for Windows** (git-scm.com), lalu di PowerShell:

```powershell
cd $HOME
git clone --config core.autocrlf=false https://github.com/awankumay/seal-browser-multi-session.git
cd seal-browser-multi-session
```

`core.autocrlf=false` penting: tanpa itu Git bisa mengubah akhir baris file menjadi CRLF dan
script di dalam container gagal dengan error seperti `bash\r: No such file or directory`.
(Repo juga memaksa LF lewat `.gitattributes`.)

Jika folder berisi file `compose.override.yaml` (dari versi lama repo), hapus file itu.
File tersebut berisi GPU `/dev/dri` milik server dan membuat container gagal start di Windows.

```powershell
Remove-Item compose.override.yaml -ErrorAction SilentlyContinue
```

## 5. Build image

```powershell
# Docker
docker build -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .

# Podman (--format docker menjaga HEALTHCHECK image)
podman build --format docker -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .
```

Build pertama mengunduh base image Playwright (sekitar 1,5 GB) dan butuh 5 sampai 15 menit
tergantung koneksi.

## 6. Buat file `.env`

```powershell
Copy-Item .env.example .env

# Hash password admin (minimal 12 karakter, diketik dua kali, tidak tampil di layar)
docker run --rm -it localhost/seal-msb:latest node backend/dist/cli/hash-password.js

# Secret acak untuk cookie login
docker run --rm localhost/seal-msb:latest node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

notepad .env
```

Di Notepad isi dua baris ini dengan hasil perintah di atas, lalu simpan:

```ini
ADMIN_PASSWORD_HASH=scrypt:131072:8:1:....
SESSION_SECRET=0123abcd....
```

Jangan pakai tanda kutip. Biarkan nilai lain seperti bawaan; `HOST`, `DATA_DIR` dan
`TRUST_PROXY` diatur oleh `compose.yaml` untuk container. `MAX_SESSIONS=2` adalah awal yang
aman di Windows.

## 7. Jalankan

```powershell
docker compose up -d seal-msb
docker compose ps
Invoke-RestMethod http://localhost:8080/api/health
```

Health check harus menjawab `status: ok`. Selalu sebut nama service `seal-msb`, agar
container Cloudflare Tunnel tidak ikut jalan tanpa token.

Buka **http://localhost:8080** di browser PC itu, login sebagai `admin`, buat sesi (A dan B),
lalu **Start** dan **Open viewer**. Untuk game yang menolak browser otomatis (Cloudflare
check), ubah mode browser sesi menjadi **manual**.

Port hanya dibuka di `127.0.0.1` (localhost), jadi perangkat lain di jaringan tidak bisa
langsung mengakses. Ini disengaja: lihat langkah 9 untuk akses dari HP.

## 8. Operasional harian (PowerShell, dari folder repo)

| Tujuan | Perintah |
|---|---|
| Status | `docker compose ps` |
| Stop / start | `docker compose stop seal-msb` · `docker compose up -d seal-msb` |
| Terapkan perubahan `.env` (restart) | `docker compose up -d --force-recreate seal-msb` |
| Log | `docker compose logs -f --tail 200 seal-msb` |
| Cek konfigurasi | `docker compose exec seal-msb node backend/dist/cli/check-env.js` |
| Ganti password admin | ulangi perintah hash di langkah 6, ubah `ADMIN_PASSWORD_HASH`, lalu `--force-recreate` |

Gunakan `--force-recreate` setiap kali mengubah `.env`. `docker compose restart` dan
`podman compose up -d` biasa tetap memakai konfigurasi lama.

### Update ke versi terbaru

```powershell
git pull
docker build -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .
docker compose up -d --force-recreate seal-msb
```

Profil login sesi tersimpan di volume `seal-msb_msb-data` dan tidak hilang saat update.

### Backup dan restore

```powershell
mkdir backups -Force
docker compose stop seal-msb
docker run --rm --user root -v seal-msb_msb-data:/data -v "${PWD}\backups:/backup" --entrypoint tar localhost/seal-msb:latest czf /backup/seal-msb-backup.tar.gz -C /data .
docker compose up -d seal-msb
```

Restore (menimpa semua data sesi saat ini):

```powershell
docker compose stop seal-msb
docker run --rm --user root -v seal-msb_msb-data:/data -v "${PWD}\backups:/backup" --entrypoint sh localhost/seal-msb:latest -c "find /data -mindepth 1 -delete && tar xzf /backup/seal-msb-backup.tar.gz -C /data"
docker compose up -d seal-msb
```

### Uninstall

```powershell
docker compose --profile tunnel down          # hapus container, data tetap
docker volume rm seal-msb_msb-data            # hapus data (profil login) juga
docker image rm localhost/seal-msb:latest
```

## 9. Akses dari HP atau PC lain (opsional)

Cookie login hanya dikirim lewat **HTTPS** atau `http://localhost`, jadi membuka
`http://IP-PC:8080` dari HP tidak akan bisa login. Cara yang didukung adalah
**Cloudflare Tunnel** yang sudah ada di `compose.yaml`:

1. Buat tunnel di Cloudflare Zero Trust (lihat [deployment-cloudflare.md](deployment-cloudflare.md)),
   dengan Public Hostname yang menunjuk ke service `http://seal-msb:8080`.
2. Tambahkan token ke `.env`: `CLOUDFLARE_TUNNEL_TOKEN=eyJ...`
3. Jalankan:

```powershell
docker compose --profile tunnel up -d
docker compose logs --tail 50 cloudflared
```

Lindungi hostname itu dengan Cloudflare Access (login email) selain password admin.
Alternatif lain: Tailscale di Windows dengan `tailscale serve` (HTTPS) ke
`http://127.0.0.1:8080`. Kedua cara ini belum diuji di Windows.

## 10. Troubleshooting

| Gejala | Penyebab dan solusi |
|---|---|
| `WSL 2 requires an update` / `Virtual Machine Platform` belum aktif | `wsl --update`, aktifkan virtualisasi di BIOS, restart |
| `error gathering device information ... /dev/dri` | Ada `compose.override.yaml` berisi GPU server. Hapus file itu (langkah 4). |
| `error gathering device information ... /dev/dxg` | Machine tidak punya GPU WSL (provider Hyper-V, WSL lama, atau driver GPU lama). `wsl --update`, update driver GPU, atau hapus `compose.override.yaml` untuk kembali ke WebGL software. |
| Sistem > GPU: "Tidak ada GPU" padahal di WSL | `/dev/dxg` belum dipetakan ke container. Pakai `installer\new-env.ps1 -Gpu` atau salin `compose.override.wsl.example.yaml` ke `compose.override.yaml`, lalu `--force-recreate`. |
| `bash\r: No such file or directory` atau nilai `.env` aneh | File ber-CRLF. Clone ulang dengan `--config core.autocrlf=false`. |
| Build gagal `npm ci` / timeout | Periksa koneksi atau proxy kantor; ulangi build |
| `port is already allocated` (8080) | Isi `MSB_HOST_PORT=8090` di `.env`, `docker compose up -d --force-recreate seal-msb`, buka `http://localhost:8090` |
| Sesi crash / sangat lambat | RAM WSL2 kurang: naikkan `memory` di `.wslconfig` atau `podman machine set --memory`, kurangi sesi |
| Tidak bisa login dari HP | Pakai Cloudflare Tunnel (langkah 9), bukan `http://IP-PC` |
| Container tidak jalan setelah PC restart | Aktifkan start otomatis Docker Desktop / Podman Desktop dan machine-nya |

Lebih lengkap: [troubleshooting.md](troubleshooting.md).
