# Implementation plan and log

## Goal
Manage 2–4 isolated Chromium sessions for https://seal-miriel.my.id/ on an Ubuntu 24.04
server, each with its own persistent profile, viewable and controllable from a PC or Android
browser, behind one authenticated HTTPS entry point.

## Phases
1. **Inspect** — repository was empty; target site unreachable from the build environment.
2. **MVP** — shared types, Fastify backend (auth, sessions, viewer proxy, monitor), React
   dashboard with noVNC, tests.
3. **Deploy** — systemd unit, Nginx, AppArmor, Dockerfile/compose, setup/service/update/logs/
   backup/restore/diagnose/tunnel scripts.
4. **Verify** — unit, integration, e2e, deployment runs in both modes.
5. **Docs** — this folder and the README.

## Key decisions
| Decision | Why |
|---|---|
| One Xvfb + x11vnc per session, VNC on a unix socket, proxied by the backend | Full isolation; no VNC port; one auth layer |
| Playwright `launchPersistentContext` with `--remote-debugging-pipe` | Persistent profile; no CDP port |
| Single admin, in-memory login sessions | Small attack surface; restart requires re-login (acceptable) |
| JSON state file with atomic writes | No database to operate for ≤ 8 sessions |
| `scrypt:` hash with `:` separators | `$` was expanded when the env file was sourced |
| Chromium sandbox on in standalone, off in containers | Ubuntu 24.04 userns restriction handled with AppArmor; container is the boundary |
| Automation off by default, only read-only diagnostic routines | No gameplay automation, cheats or bypasses |

## Open decisions for the owner
- Access method: Nginx + Let's Encrypt with IP allow-list, Cloudflare Tunnel + Access, or VPN.
- Server size for 4 sessions once the game has been measured on the real host.
- Whether a GPU server is worth it (requires an Xorg/VirtualGL display driver; not built).

## Log
- MVP built and committed with all tests green.
- Fixed during verification: env-file `$` expansion, empty JSON bodies, x11vnc socket-path
  overflow, xfwm4 needing D-Bus, VNC respawn loop on startup failure, title refresh race,
  crash counter persisted before shutdown, nginx 1.24 `http2` syntax, IPv6-less hosts,
  WebSocket 403 behind Nginx (headers dropped in location), hard-coded node path in the unit,
  tar exit 1 during live backups, request-log noise, react-hooks lint errors.
