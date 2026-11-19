# Test report

Environment: Ubuntu 24.04 cloud container, 4 vCPU, no GPU, no systemd/AppArmor, outbound
network through a restrictive proxy. Node 22, Playwright 1.63.0 (Chromium build 1243).
Date: 2026-10-29.

## Automated suites (all green)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | pass |
| Lint (ESLint + react-hooks) | `npm run lint` | pass, 0 warnings |
| Shell lint | `shellcheck scripts/*.sh scripts/lib/*.sh` | pass |
| Backend unit/API | `npm test -w backend` | **54/54 pass** (config, password, auth/CSRF/origin, rate limit, validation, manager state machine, recovery, tickets, redaction) |
| Frontend unit | `npm test -w frontend` | **4/4 pass** |
| Integration (real Xvfb + x11vnc + Chromium) | `npm run test:integration` | **7/7 pass** |
| End-to-end (real backend + dashboard in Playwright) | `npm run test:e2e` | **9/9 pass** |

Integration covers: two sessions start in parallel; RFB banner over the VNC unix socket;
storage isolation between profiles; WebGL1/2 via SwiftShader; stopping one session leaves the
other running; profile persistence after restart; crash detection; clean shutdown with no
leftover processes.

E2E covers: login; create + start A and B; viewer click and typing reach A only; isolation and
persistence across restarts; stopping B leaves A running; kill Chromium → auto recovery;
graceful backend shutdown and restore on boot; Android-size viewer (Pixel 7 emulation) tap.
Screenshots: `test-results/e2e/*.png` (not committed).

## Deployment tests

| Item | Result |
|---|---|
| Container (Docker): setup, smoke test, restart, `update --rebuild`, backup (cookies + Local Storage included), tunnel container start/uninstall with dummy token | pass |
| Standalone (systemctl shim, no real systemd): setup, service as non-root `sealmsb`, Chromium sandbox **on**, HTTPS via Nginx + viewer smoke test, update, backup `--stop`, restore, restore `--force` | pass |
| File permissions (env 0640 root:sealmsb, data 0700) | pass |
| Listening ports: only 80/443 public, backend on 127.0.0.1:8080, no VNC/CDP ports | pass |
| `diagnose --browser`: WebGL1 + WebGL2 via SwiftShader | pass |
| 4 sessions in parallel (idle on fixture page) | ~250 MiB PSS each; host ~0.6–0.8 GiB used for the four |

## Container engines (2026-11-19)
| Item | Docker 29.10 + Compose v5.7 | Podman 4.9.3 + podman-compose 1.0.6 |
|---|---|---|
| `setup.sh --mode container`: build, `.env`, start, health check | pass | pass |
| Manual path (engine build, hash-password in the image, `compose up -d seal-msb`) | pass | pass |
| Smoke test via `http://localhost:8080` (login, A+B running, viewer, stop B keeps A) | pass | pass |
| `msb.sh status/stop/start/restart/logs/check-env/diagnose/backup` | pass | pass |
| `msb.sh restart` applies `.env` changes; `msb.sh rebuild` | pass | pass |
| Volume backup/restore with `tar` in the app image (Windows guide commands, run on Linux) | not tested | pass |

Fixed while testing: podman-compose 1.0.x ignores `profiles:` (started cloudflared without a
token), has no `logs --no-log-prefix`, and keeps the old container on `up -d`; Podman builds
dropped `HEALTHCHECK` (OCI format). The server's `compose.override.yaml` (with `/dev/dri`)
had been committed, which made `compose up` fail on any host without that device.

## Uninstall and coexistence with an existing Nginx
| Item | Result |
|---|---|
| Standalone uninstall with another Nginx site enabled: service stopped, unit/site/AppArmor/`/opt` removed, other site still served, data + env kept | pass |
| Standalone re-setup after uninstall: same env, sessions A/B restored, smoke test | pass |
| Setup with a conflicting Nginx directive: site disabled again, Nginx not reloaded, other site still served | pass |
| Setup warns on a duplicate `server_name` | pass |
| Container setup with Docker already installed (`--install-engine docker` given): no apt calls, healthy | pass |
| Container uninstall: containers removed, data volume + `.env` kept | pass |
| Mode guard: setup refuses container while standalone is installed, and the reverse | pass |

## Not verified
- **Live game https://seal-miriel.my.id/**: blocked by the test network (403 / DNS
  `ERR_NAME_NOT_RESOLVED`). Game loading, login, WebGL in the game, FPS, real-time network
  behaviour and long-running stability are **unverified**. Run
  `scripts/msb.sh diagnose --browser` on the real server first.
- Real systemd unit hardening and the AppArmor profile on a real Ubuntu 24.04 host (tested
  with a systemctl shim; the AppArmor profile could not be loaded in the test environment).
- Let's Encrypt issuance (no public DNS in the test environment; self-signed path tested).
- Real Cloudflare Tunnel connection (dummy token only).
- Rootless Podman, and Podman with real systemd (`podman-restart.service` after reboot).
- The Windows guide on a real Windows 10/11 machine (Docker Desktop / Podman Desktop).
- 4 sessions under real game load; GPU servers (`WEBGL_MODE=gpu`).
- Physical Android devices (Chromium phone emulation only).

## Known issue
Once during e2e, the fixture's WebGL canvas appeared blank in a VNC frame while it rendered
correctly in isolated runs. Not reproduced since; see
[troubleshooting.md](troubleshooting.md#webgl).
