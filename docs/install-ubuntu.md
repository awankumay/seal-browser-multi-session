# How To Install: Ubuntu Server (Container, Docker atau Podman)

Panduan ini memasang Seal Miriel Multi-Session Browser di **Ubuntu Server 24.04 LTS** sebagai
container. Image dan `compose.yaml` yang sama dipakai oleh **Docker** maupun **Podman**, jadi
pilih salah satu engine saja. Untuk Windows, lihat [install-windows.md](install-windows.md).
Mode standalone (systemd tanpa container) tetap ada di [installation.md](installation.md).

Ringkasnya:

```bash
git clone https://github.com/awankumay/seal-browser-multi-session.git
cd seal-browser-multi-session
sudo scripts/setup.sh --mode container      # pakai Docker/Podman yang sudah terpasang
```

## 1. Persyaratan

| Item | Minimal |
|---|---|
| OS | Ubuntu Server 24.04 LTS x86_64, user dengan `sudo` |
| 2 sesi | 2 vCPU, 4 GB RAM |
| 4 sesi | 4 vCPU, 8 GB RAM (naikkan `MAX_SESSIONS` setelah cek halaman System) |
| Disk | 10 GB kosong (image sekitar 2,5 GB + profil browser + log) |
| Jaringan | akses keluar ke `mcr.microsoft.com`, `registry.npmjs.org`, dan situs game |

Tanpa GPU, WebGL berjalan di CPU (software). Satu sesi yang sedang main bisa memakan beberapa
core. Server dengan GPU AMD/Intel bisa dipakai lewat `compose.override.yaml` (langkah 6).

## 2. Pasang container engine (lewati jika sudah ada)

Setup **tidak pernah** memasang ulang engine yang sudah ada. Kalau server sudah punya Docker
(termasuk Docker CE dari docker.com), langsung ke langkah 3.

Pilih **salah satu**:

```bash
# Docker (paket Ubuntu)
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2
sudo systemctl enable --now docker

# atau Podman
sudo apt-get update
sudo apt-get install -y podman podman-compose
sudo systemctl enable --now podman-restart.service   # wajib: lihat catatan Podman di bawah
```

Cek:

```bash
docker compose version        # Docker
podman-compose version        # Podman
```

Atau biarkan setup yang memasang: `sudo scripts/setup.sh --mode container --install-engine docker`
(atau `podman`). Opsi ini diabaikan bila engine sudah terpasang.

### Catatan Podman

- Jalankan sebagai root (`sudo`), sama seperti script lain di repo ini. Rootless Podman
  belum diuji untuk deployment server.
- Podman **tidak** otomatis menyalakan container lagi setelah server reboot walau
  `restart: unless-stopped`. Aktifkan `podman-restart.service` (perintah di atas) supaya
  container naik lagi saat boot. Docker tidak butuh langkah ini.
- `podman-compose` versi Ubuntu (1.0.6) mengabaikan `profiles:`. Script repo ini sudah
  selalu menyebut nama service (`seal-msb`), jadi container Cloudflare Tunnel tidak ikut
  jalan tanpa token. Kalau menjalankan compose sendiri, tulis juga nama service-nya:
  `podman-compose up -d seal-msb`.
- Jika Docker dan Podman sama-sama terpasang dan daemon Docker jalan, script memakai
  Docker. Pasang salah satu saja agar jelas engine mana yang dipakai.

## 3. Ambil kode

```bash
sudo apt-get install -y git
sudo mkdir -p /srv/seal-msb && sudo chown "$USER" /srv/seal-msb
git clone https://github.com/awankumay/seal-browser-multi-session.git /srv/seal-msb/src
cd /srv/seal-msb/src
```

Lokasi bebas; semua perintah berikut dijalankan dari folder checkout ini. `main` adalah versi
rilis. Untuk mencoba perubahan terbaru: `git checkout develop`.

## 4. Setup otomatis (disarankan)

```bash
sudo scripts/setup.sh --mode container
```

Script akan meminta password admin (minimal 12 karakter), lalu:

1. Mendeteksi engine (Docker, lalu Podman) dan compose-nya.
2. Build image `localhost/seal-msb:latest` dari `deploy/docker/Dockerfile`.
3. Membuat `.env` (mode `0600`) dari `.env.example`, berisi `SESSION_SECRET` acak dan hash
   password admin.
4. Menjalankan `compose up -d seal-msb`. Port hanya dibuka di `127.0.0.1:8080`.
5. Health check ke `http://127.0.0.1:8080/api/health`.

Opsi berguna:

| Opsi | Fungsi |
|---|---|
| `--domain msb.domainanda.com --email anda@email.com` | Pasang site Nginx + Let's Encrypt di host (Nginx yang sudah ada dipakai ulang, site lain tidak disentuh) |
| `--allow-cidr 203.0.113.0/24` | Batasi akses Nginx ke rentang IP tertentu |
| `--max-sessions 2` | Jumlah sesi maksimum |
| `--no-firewall` | Jangan ubah ufw |
| `--dry-run` | Tampilkan semua perintah tanpa menjalankannya |
| `--yes` | Non-interaktif (password dari `MSB_ADMIN_PASSWORD`) |

Ingin browser tambahan di dalam image (Chrome, Brave, Opera)? Isi `EXTRA_BROWSERS=brave` di
`.env`, lalu `sudo scripts/msb.sh rebuild`.

### Setup manual (tanpa setup.sh)

Langkah yang sama dengan tangan, misalnya jika ingin mengatur semuanya sendiri. Ganti
`docker` dengan `podman` dan `docker compose` dengan `podman-compose` bila memakai Podman.

```bash
# 1) build image
docker build -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .
#    Podman: tambahkan --format docker agar HEALTHCHECK image tidak dibuang
#    podman build --format docker -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .

# 2) buat .env
cp .env.example .env && chmod 600 .env
docker run --rm -it localhost/seal-msb:latest node backend/dist/cli/hash-password.js
#    -> salin hasil "scrypt:..." ke ADMIN_PASSWORD_HASH= di .env
openssl rand -hex 32
#    -> salin ke SESSION_SECRET= di .env
nano .env

# 3) jalankan
docker compose up -d seal-msb
curl http://127.0.0.1:8080/api/health
```

Variabel container (`HOST`, `DATA_DIR`, `TRUST_PROXY`, dan lainnya) sudah diatur oleh
`compose.yaml`, jadi nilai bawaan `.env.example` untuk path dan host tidak perlu diubah.

## 5. Akses dashboard

Backend hanya mendengarkan di `127.0.0.1:8080` server. Cookie login bertanda `Secure`,
sehingga dashboard harus dibuka lewat **HTTPS** atau lewat **`http://localhost`**. Pilih satu:

| Cara | Kapan | Perintah |
|---|---|---|
| SSH tunnel | Uji cepat dari PC sendiri | `ssh -L 8080:127.0.0.1:8080 user@server`, lalu buka `http://localhost:8080` di PC |
| Nginx + HTTPS | Punya domain yang mengarah ke server | `sudo scripts/setup.sh --mode container --domain msb.domainanda.com --email anda@email.com` |
| Cloudflare Tunnel | Tanpa membuka port, tanpa IP publik | `sudo scripts/cloudflare-tunnel.sh --token <TOKEN>` ([panduan](deployment-cloudflare.md)) |
| VPN (Tailscale/WireGuard) | Akses hanya dari perangkat sendiri | Nginx + `--allow-cidr 100.64.0.0/10` |

Login sebagai `admin` dengan password yang dibuat saat setup, buat sesi (misalnya A dan B),
lalu **Start** dan **Open viewer**. Untuk game yang menolak browser otomatis (Cloudflare
check), pilih mode browser **manual** pada sesi tersebut.

### Server yang sudah punya Nginx

Setup hanya menambah file miliknya sendiri (`sites-available/seal-msb`, symlink-nya, dan
`/etc/nginx/seal-msb-allow.conf`). Jika `nginx -t` gagal, site baru dinonaktifkan lagi dan
Nginx **tidak** di-reload, jadi site lain tetap jalan. Gunakan subdomain tersendiri.

## 6. GPU dan batas CPU (opsional)

Pengaturan khusus host ditaruh di `compose.override.yaml`, yang otomatis dibaca oleh
`docker compose` dan `podman-compose`. File ini **tidak di-commit** (ada di `.gitignore`).

```bash
cp compose.override.example.yaml compose.override.yaml
stat -c '%g %n' /dev/dri/card* /dev/dri/renderD*    # isi group_add dengan angka ini
nano compose.override.yaml
sudo scripts/msb.sh restart                         # membuat ulang container dengan setting baru
scripts/msb.sh diagnose --browser                   # cek WebGL memakai GPU
```

Server tanpa `/dev/dri` (VPS biasa) jangan memakai blok `devices`, karena container akan
gagal start dengan `error gathering device information ... /dev/dri`.

## 7. Operasional harian

| Tujuan | Perintah |
|---|---|
| Start / stop / restart / status | `sudo scripts/msb.sh start` · `stop` · `restart` · `status` |
| Log aplikasi / error / per sesi | `scripts/msb.sh logs app -f` · `logs errors` · `logs session A -f` |
| Update dari git + rebuild | `sudo scripts/msb.sh update` |
| Rebuild tanpa git pull | `sudo scripts/msb.sh rebuild` |
| Backup / restore | `sudo scripts/msb.sh backup --stop` · `sudo scripts/msb.sh restore <file.tar.gz>` |
| Diagnosa | `scripts/msb.sh diagnose --browser` |
| Ganti password admin | `scripts/msb.sh hash-password`, ubah `ADMIN_PASSWORD_HASH` di `.env`, lalu `sudo scripts/msb.sh restart` |
| Uninstall (data tetap) | `sudo scripts/msb.sh uninstall` (tambah `--purge` untuk menghapus data) |

Setelah mengubah `.env` atau `compose.override.yaml`, jalankan `sudo scripts/msb.sh restart`.
Perintah ini membuat ulang container (`up -d --force-recreate seal-msb`) sehingga setting baru
terbaca, baik di Docker maupun Podman.

Data (profil login tiap sesi, state, log) ada di volume `seal-msb_msb-data`, jadi aman saat
container dibuat ulang atau image di-rebuild. Backup tersimpan di `/var/backups/seal-msb/`.

### Server lama yang punya `compose.override.yaml` dari git

Sebelumnya `compose.override.yaml` milik server ikut ter-commit di repo. Sekarang file itu
dikeluarkan dari git supaya instalasi baru (dan Windows) tidak ikut memakai `/dev/dri`.
Pada server yang sudah memakainya, `git pull` berikutnya akan **menghapus** file itu dari
folder kerja. Simpan dulu, lalu kembalikan:

```bash
cd /srv/seal-borwser-multi-session/src          # folder checkout Anda
cp compose.override.yaml ~/compose.override.yaml.bak
sudo scripts/msb.sh update
cp ~/compose.override.yaml.bak compose.override.yaml
sudo scripts/msb.sh restart                        # pakai lagi GPU + batas CPU
```

Setelah itu file tersebut tidak akan disentuh git lagi.

## 8. Troubleshooting singkat

| Gejala | Penyebab dan solusi |
|---|---|
| `error gathering device information ... /dev/dri` | Ada `compose.override.yaml` dengan blok GPU di host tanpa GPU. Hapus blok `devices`/`group_add` atau file itu. |
| `the Docker daemon is not reachable` | `sudo systemctl enable --now docker` |
| `Podman is installed but no compose provider was found` | `sudo apt-get install podman-compose` |
| Container Podman tidak jalan setelah reboot | `sudo systemctl enable --now podman-restart.service` |
| Status Podman tetap `(starting)` | Healthcheck Podman butuh systemd timer. Aplikasi tetap jalan; cek dengan `curl http://127.0.0.1:8080/api/health`. |
| Tidak bisa login atau halaman rusak saat dibuka lewat `http://IP-server` | Cookie login hanya dikirim lewat HTTPS atau `http://localhost`. Gunakan HTTPS, SSH tunnel, atau Cloudflare Tunnel. |
| Port 8080 sudah dipakai | Isi `MSB_HOST_PORT=8090` di `.env`, lalu `sudo scripts/msb.sh restart`. Nginx/SSH tunnel juga harus menunjuk ke port baru. |
| Build gagal di jaringan dengan proxy TLS | `sudo MSB_BUILD_CA_FILE=/path/ca.crt scripts/setup.sh --mode container` |

Lebih lengkap: [troubleshooting.md](troubleshooting.md) dan [operations.md](operations.md).

## Status pengujian (2026-11-19)

Diuji di container cloud Ubuntu 24.04 (4 vCPU, tanpa GPU, tanpa systemd):

| Item | Docker 29.10 + Compose v5.7 | Podman 4.9.3 + podman-compose 1.0.6 |
|---|---|---|
| `setup.sh --mode container` (build, `.env`, start, health check) | lulus | lulus |
| Setup manual (build, hash password, `compose up -d seal-msb`) | lulus | lulus |
| Smoke test: login lewat `http://localhost:8080`, sesi A+B jalan, viewer VNC tersambung, stop B tanpa mengganggu A | lulus | lulus |
| Sesi tetap ada setelah `compose down` lalu `up` | lulus | tidak diuji |
| `msb.sh status`, `restart`, `stop`, `start`, `logs`, `check-env`, `diagnose`, `backup` | lulus | lulus |
| `msb.sh restart` menerapkan perubahan `.env` | lulus | lulus |
| `msb.sh rebuild` (build ulang + container baru) | lulus | lulus |
| `uninstall --purge` | lulus | tidak diuji |

Belum diuji: Ubuntu dengan systemd sungguhan (`podman-restart.service`, reboot), rootless
Podman, Nginx + Let's Encrypt via mode container, dan game live (situs game diblokir dari
lingkungan uji; sudah Anda verifikasi sendiri di server dengan mode manual).
