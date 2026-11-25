# Seal Miriel Multi-Session Browser

Web dashboard for running 2–4 isolated Chromium sessions for
[Seal Miriel](https://seal-miriel.my.id/) on an Ubuntu 24.04 server, each with its own
persistent profile, viewable and controllable from a PC or Android browser through noVNC.

- One Xvfb display + window manager + VNC (unix socket only) + browser profile per session;
  each session picks Chromium (bundled), Google Chrome, Brave or Opera ([operations](docs/operations.md#extra-browsers))
- Fastify backend: admin login (scrypt), CSRF, rate limiting, strict CSP, audit log,
  CPU/RAM monitoring, crash recovery, state restore after reboot
- React dashboard: live view-only preview wall of all sessions (grid/focus layout, per-tile and pause-all
  Pause View with auto-pause off screen, low/medium quality), start/stop/restart (also for several selected sessions in turn), navigate, session tabs and a rail of the
  other sessions (paused by default) in the viewer, live viewer (mouse, touch,
  phone trackpad mode with Klik Kiri/Klik Kanan, on-screen keyboard (real key presses incl. Space, hold, sticky Ctrl/Alt/Shift), shortcut buttons ("Tombol Pintas", one key or combination per press), fit/1:1 scaling, full-screen game mode with controls beside the game on phones), logs, system page
- Deploy as **standalone** (systemd) or **container** (Docker/Podman), with Nginx HTTPS or
  Cloudflare Tunnel; no VNC, CDP or backend port is public
- No game automation: automation is disabled by default and limited to read-only checks

> Compatibility with the live game (loading, login, WebGL performance) has **not been
> verified** yet: the site was unreachable from the build environment. See
> [docs/test-report.md](docs/test-report.md).

## Quick start (Bahasa Indonesia)

**Windows / macOS (paling mudah):** pasang Docker Desktop, ekstrak ZIP source aplikasi,
lalu klik dua kali `installer/Install-Windows.cmd` atau `installer/Install-macOS.command`.
Panduan: [docs/install-desktop.md](docs/install-desktop.md).

**Ubuntu Server:**

```bash
git clone https://github.com/awankumay/seal-browser-multi-session.git
cd seal-browser-multi-session

# Mode standalone (systemd + Nginx HTTPS)
sudo scripts/setup.sh --mode standalone --domain msb.domainanda.com --email anda@email.com

# atau mode container: Docker/Podman yang sudah terpasang langsung dipakai
sudo scripts/setup.sh --mode container
# (hanya jika server belum punya Docker: tambahkan --install-engine docker)
```

Panduan instalasi lengkap (container, Docker atau Podman):
- **Ubuntu Server 24.04**: [docs/install-ubuntu.md](docs/install-ubuntu.md)
- **Windows / macOS, installer sekali klik**: [docs/install-desktop.md](docs/install-desktop.md)
- **Windows 10/11 manual** (Docker Desktop atau Podman Desktop di WSL2): [docs/install-windows.md](docs/install-windows.md)

Setelah selesai, buka `https://msb.domainanda.com/`, login sebagai `admin`, buat session
(misalnya A dan B), lalu tekan **Start** dan **Open viewer**.

Perintah harian (semua lewat `scripts/msb.sh`):

| Tujuan | Perintah |
|---|---|
| Start / Stop / Restart / Status | `scripts/msb.sh start` · `stop` · `restart` · `status` |
| Lihat log | `scripts/msb.sh logs app -f` · `logs errors` · `logs session A -f` |
| Update dari git / rebuild | `scripts/msb.sh update` · `scripts/msb.sh rebuild` |
| Cloudflare Tunnel | `sudo scripts/cloudflare-tunnel.sh --token <TOKEN>` |
| Backup / restore | `scripts/msb.sh backup --stop` · `scripts/msb.sh restore file.tar.gz` |
| Diagnosa (Chromium, WebGL, akses game) | `scripts/msb.sh diagnose --browser` |
| Uninstall (data tetap disimpan) | `sudo scripts/msb.sh uninstall` · `--dry-run` · `--purge` (hapus semua data) |
| Ganti password admin | `scripts/msb.sh hash-password` lalu ubah `ADMIN_PASSWORD_HASH` |

Untuk 4 session: ubah `MAX_SESSIONS=4` di file env lalu `sudo scripts/msb.sh restart`
(disarankan minimal 4 vCPU / 8 GB RAM).

## Documentation
- [How To Install: Ubuntu Server](docs/install-ubuntu.md) (container, Docker/Podman, Bahasa Indonesia)
- [How To Install: Windows/macOS installer](docs/install-desktop.md) (sekali klik, Bahasa Indonesia)
- [How To Install: Windows 10/11](docs/install-windows.md) (Docker Desktop/Podman Desktop, Bahasa Indonesia)
- [Installation](docs/installation.md): standalone, container, Podman, HTTPS, VPN
- [Operations](docs/operations.md): start/stop, logs, update, backup, scaling, sizing
- [Cloudflare Tunnel](docs/deployment-cloudflare.md)
- [Architecture](docs/architecture.md)
- [Security](docs/security.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Test report](docs/test-report.md)
- [Implementation plan](docs/implementation-plan.md)

## Development
```bash
nvm use                 # Node 22.12+
npm ci
npm run build && npm run lint && npm test
npm run test:integration   # needs xvfb x11vnc xfwm4 dbus-x11 + Playwright Chromium
npm run test:e2e
cp .env.example .env    # then: npm run hash-password, set SESSION_SECRET, npm start
```

Branches:
- `main` is the released version. Servers should track `main`
  (`git pull` + `scripts/msb.sh rebuild`).
- `develop` is where changes land. Open feature PRs into `develop`, then release with a
  `develop` → `main` PR.
- GitHub Actions CI runs only for pushes to `main` and PRs into `main`. Run
  `npm run lint && npm test` locally before merging into `develop`.

Layout: `shared/` (types and schemas), `backend/` (Fastify), `frontend/` (React + Vite),
`deploy/` (systemd, Nginx, AppArmor, Docker, cloudflared), `scripts/` (operations),
`tests/` (e2e, smoke, fixtures).
