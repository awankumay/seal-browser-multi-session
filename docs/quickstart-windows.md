# Quickstart: Windows + Podman (atau Docker) + Cloudflare Tunnel

Versi ringkas dari [install-windows.md](install-windows.md). Semua perintah dijalankan di
**PowerShell** dari folder repo. Pengguna Docker: ganti `podman` dengan `docker` dan tambahkan
`-Engine docker` di langkah 4.

> **Status:** langkah 3-6 diuji 2026-12-18 di Windows 10 + Podman 5.8.2 (compose provider
> docker-compose v2.39.4): build, `.env`, health check, tunnel tersambung. Akses dashboard
> lewat hostname tunnel dan viewer WebSocket belum diverifikasi.

## 1. Persyaratan

- Windows 10 22H2 / 11, virtualisasi aktif di BIOS, RAM 8 GB+ (16 GB disarankan)
- Podman Desktop (+ Compose) **atau** Docker Desktop, Git for Windows

## 2. Siapkan Podman machine (sekali)

```powershell
podman machine init --cpus 4 --memory 8192 --disk-size 40   # machine baru
# machine sudah ada: podman machine stop; podman machine set --cpus 4 --memory 8192
podman machine start
podman compose version
```

Machine 2 GB bawaan terlalu kecil untuk Chromium.

## 3. Ambil kode dan build image (10-15 menit pertama kali)

```powershell
git clone --config core.autocrlf=false https://github.com/awankumay/seal-browser-multi-session.git
cd seal-browser-multi-session
Remove-Item compose.override.yaml -ErrorAction SilentlyContinue
podman build --format docker -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .
```

## 4. Buat `.env`

```powershell
powershell -ExecutionPolicy Bypass -File installer\new-env.ps1 -MaxSessions 2
```

Script meminta password admin (min. 12 karakter, dua kali) dan token Cloudflare Tunnel
(Enter untuk lewati), lalu menulis `.env` dengan: hash password, `SESSION_SECRET` acak,
`MAX_SESSIONS`, port `8080`, dan mode WebGL. Script mengecek `/dev/dxg` di Podman machine:
ada → `WEBGL_MODE=gpu` + `compose.override.yaml` GPU (langkah 4a); tidak ada →
`WEBGL_MODE=swiftshader` (WebGL di CPU). Paksa dengan `-Gpu` atau `-NoGpu`.
Ubah nilai lain dengan `notepad .env` bila perlu.

### 4a. (Opsional) Pakai GPU Windows (WSL2)

WSL2 tidak punya `/dev/dri`. GPU Windows masuk ke container lewat `/dev/dxg` dan library
DirectX di `/usr/lib/wsl`; Mesa `d3d12` di image merender WebGL di GPU. Syarat: Podman machine
berbasis WSL (bawaan, bukan Hyper-V), `wsl --update`, driver GPU Windows terbaru.

```powershell
podman machine ssh ls -l /dev/dxg /usr/lib/wsl/lib/libd3d12.so    # keduanya harus ada
```

Kalau keduanya ada, `new-env.ps1` (langkah 4) sudah otomatis menulis `WEBGL_MODE=gpu` dan
menyalin `compose.override.wsl.example.yaml` ke `compose.override.yaml` (memetakan `/dev/dxg`
dan `/usr/lib/wsl`). Docker Desktop: tambahkan `-Gpu`. Sudah punya `.env`? Cukup salin file itu: `Copy-Item compose.override.wsl.example.yaml compose.override.yaml`, lalu
`podman compose up -d --force-recreate seal-msb`.

Cek hasilnya: dashboard **Sistem > GPU** menampilkan "Windows GPU via WSL", dan

```powershell
podman compose exec seal-msb node scripts/browser-check.mjs   # renderer WebGL berisi "D3D12"
```

Terverifikasi 2026-12-18 di laptop Windows + Podman 5.8.2 dengan AMD Radeon iGPU:
`ANGLE (Microsoft Corporation, D3D12 (AMD Radeon(TM) Graphics), OpenGL ES 3.1)`.
`--ignore-gpu-blocklist` tidak diperlukan. Masih "SwiftShader"/"llvmpipe"? Lihat petunjuk di
**Sistem > GPU**. Persentase dan VRAM GPU per sesi tidak tersedia di WSL (tidak ada data DRM);
dashboard hanya menampilkan bahwa GPU dipakai.

## 5. Jalankan dan login

```powershell
podman compose up -d seal-msb
podman compose exec seal-msb node backend/dist/cli/check-env.js
Invoke-RestMethod http://localhost:8080/api/health      # status: ok
```

Buka **http://localhost:8080**, login `admin`. Buat sesi, **Mulai**, lalu **Buka viewer**.
Game menolak browser otomatis? Ubah mode browser sesi ke **manual**.

## 6. Cloudflare Tunnel (akses dari HP / luar rumah)

1. Cloudflare Zero Trust > **Networks > Tunnels > Create a tunnel** (Cloudflared), salin token.
2. **Public Hostname**: `msb.domainanda.com`, service `HTTP`, URL `seal-msb:8080`.
3. Token belum diisi di langkah 4? Tambahkan baris `CLOUDFLARE_TUNNEL_TOKEN=eyJ...` di `.env`.
4. Jalankan:

```powershell
podman compose --profile tunnel up -d
podman compose logs --tail 50 cloudflared     # cari "Registered tunnel connection"
```

5. Lindungi hostname dengan **Cloudflare Access** (Zero Trust > Access > Applications,
   izinkan email Anda saja).

## 7. Perintah harian

| Tujuan | Perintah |
|---|---|
| Status | `podman compose ps` |
| Stop / start | `podman compose --profile tunnel stop` · `podman compose --profile tunnel up -d` |
| Terapkan perubahan `.env` | `podman compose --profile tunnel up -d --force-recreate` |
| Log | `podman compose logs -f --tail 200 seal-msb` |
| Update | `git pull`, ulangi build langkah 3, lalu `--force-recreate` |

Masalah umum: lihat tabel troubleshooting di [install-windows.md](install-windows.md#10-troubleshooting).
