# Installation (Ubuntu 24.04)

Step-by-step guides in Bahasa Indonesia: [Ubuntu Server (container)](install-ubuntu.md) and
[Windows 10/11](install-windows.md).

Two deployment modes share one codebase and one set of scripts:

| | Standalone | Container |
|---|---|---|
| Runs as | systemd unit `seal-msb`, user `sealmsb` | Compose service `seal-msb`, user `pwuser` |
| Code | `/opt/seal-msb` | image `seal-msb:latest` |
| Config | `/etc/seal-msb/seal-msb.env` | `.env` in the repo checkout |
| Data (profiles, state) | `/var/lib/seal-msb` | volume `seal-msb_msb-data` |
| Logs | `/var/log/seal-msb` + journald | volume + `docker logs` |
| Chromium sandbox | on (AppArmor profile) | off by default (container is the boundary) |
| HTTPS | Nginx + Let's Encrypt (or self-signed) | Nginx on the host, or Cloudflare Tunnel |

The backend always listens on `127.0.0.1:8080` only. Pick **one** public entry: Nginx (HTTPS),
Cloudflare Tunnel, or a VPN (WireGuard/Tailscale) with Nginx bound to the VPN interface.

## Requirements
- Ubuntu 24.04 x86_64, a sudo user (never run the app itself as root).
- 2 sessions: 2 vCPU / 4 GB RAM minimum. 4 sessions: 4 vCPU / 8 GB RAM recommended.
  See [operations.md](operations.md#resource-sizing).
- 10 GB free disk (Chromium + profiles + logs).
- For Let's Encrypt: a DNS name pointing at the server and ports 80/443 reachable.

## 1. Get the code
```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/awankumay/seal-browser-multi-session.git
cd seal-browser-multi-session
```

## 2a. Standalone install
```bash
# Prompts for the admin password (or pass it via MSB_ADMIN_PASSWORD).
sudo scripts/setup.sh --mode standalone \
  --domain msb.example.com --email you@example.com \
  --allow-cidr 203.0.113.0/24 \
  --max-sessions 2
```
What it does (idempotent; re-running keeps your env file, data and profiles):
1. Installs Node.js 22 (NodeSource) if missing, Xvfb, x11vnc, xfwm4, dbus-x11, fonts, Nginx,
   certbot, ufw.
2. Creates system user `sealmsb`, directories with `0750/0700` permissions.
3. Builds the app, copies it to `/opt/seal-msb`, installs Playwright Chromium into
   `/opt/seal-msb/ms-playwright`.
4. Writes `/etc/seal-msb/seal-msb.env` (`0640 root:sealmsb`) with a generated `SESSION_SECRET`
   and the scrypt hash of your password. An existing env file is never overwritten.
5. Installs the AppArmor profile (Chromium sandbox under Ubuntu's userns restriction).
6. Installs and starts `seal-msb.service`.
7. Installs the Nginx site (Let's Encrypt when `--domain` + `--email` are given, otherwise a
   self-signed certificate) and the allow-list `/etc/nginx/seal-msb-allow.conf`.
8. ufw: allows OpenSSH, 80 and 443 (rules added, firewall never disabled).
9. Runs a health check.

Useful flags: `--no-nginx` (when using Cloudflare Tunnel only), `--no-firewall`,
`--dry-run` (print every command without running it), `--yes` (non-interactive).

## 2b. Container install (Docker or Podman)
```bash
# Docker or Podman already installed: it is detected and used as is (nothing is installed)
sudo scripts/setup.sh --mode container
# No engine yet: let setup install Ubuntu's docker.io + docker-compose-v2 (or podman)
sudo scripts/setup.sh --mode container --install-engine docker   # or podman
```
`--install-engine` is ignored when an engine is already present, so it never installs
`docker.io` over Docker CE from docker.com (the two conflict). If Docker is present but
`docker compose` is missing, setup stops and names the package to add
(`docker-compose-plugin` for Docker CE). Nginx is only installed with `--domain`, and an
installed Nginx is reused.

Standalone and container cannot be installed at the same time (both use port 8080): setup
refuses and tells you to run `scripts/uninstall.sh` for the other mode first.

This builds `seal-msb:latest` from `deploy/docker/Dockerfile` (Playwright Ubuntu noble base),
creates `.env` (`0600`) from `.env.example` with a generated secret and password hash, and runs
`docker compose up -d`. The port is published as `127.0.0.1:8080` only.

Add HTTPS with Nginx on the host (same flags as standalone, `--domain/--email`) or with the
tunnel (step 4). Podman: the scripts use `podman compose` / `podman-compose` when Docker is
absent. Tested with Ubuntu's Podman 4.9.3 + podman-compose 1.0.6 (2026-11-19, rootful, no
systemd). Enable `podman-restart.service` so containers come back after a reboot.

Behind a TLS-intercepting proxy, pass the CA for the build: `MSB_BUILD_CA_FILE=/path/ca.crt`.

Host-specific tuning (CPU cap, GPU WebGL through `/dev/dri`, extra Chromium flags) goes in
`compose.override.yaml`, which `docker compose` and `podman-compose` load automatically. Start
from `compose.override.example.yaml`; it explains each option and its measured effect. The
file is git-ignored; never commit a host's copy (its `/dev/dri` block breaks hosts without a GPU).

### Existing Nginx on the server
Setup adds only its own files (`sites-available/seal-msb`, its symlink and
`/etc/nginx/seal-msb-allow.conf`) and never edits other sites. It warns when another enabled
site uses the same `server_name`, and if `nginx -t` fails with the new site, it disables that
site again and stops **without reloading Nginx**, so your other sites keep running. Use a
separate subdomain with `--domain`. If you manage Nginx yourself, run setup with
`--no-nginx` and copy the `location` blocks from `deploy/nginx/seal-msb.conf`.

## 3. First login
Open `https://msb.example.com/` (or `https://<server-ip>/` with the self-signed cert), sign in
as `admin` with the password you chose, create sessions, then press **Start**.

Change the password later:
```bash
scripts/msb.sh hash-password        # prints scrypt:... hash
sudoedit /etc/seal-msb/seal-msb.env # ADMIN_PASSWORD_HASH=...   (container: edit .env)
scripts/msb.sh restart
```

## 4. Optional: Cloudflare Tunnel
See [deployment-cloudflare.md](deployment-cloudflare.md):
```bash
sudo scripts/cloudflare-tunnel.sh --token <TUNNEL_TOKEN>
```

## 5. Optional: VPN-only access
Install WireGuard or Tailscale, then restrict Nginx to the VPN range with
`--allow-cidr 100.64.0.0/10` (Tailscale) or your WireGuard subnet. The allow-list lives in
`/etc/nginx/seal-msb-allow.conf`; edit it and `sudo systemctl reload nginx`.

## Verify
```bash
scripts/msb.sh status
scripts/msb.sh check-env
scripts/msb.sh diagnose --browser   # Chromium launch + WebGL report + game URL reachability
MSB_SMOKE_PASSWORD='...' node tests/e2e/smoke.mjs https://msb.example.com
```
