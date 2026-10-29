# Architecture

## Overview

```
 Browser (PC / Android)
        │  HTTPS (Nginx with Let's Encrypt/self-signed, or Cloudflare Tunnel)
        ▼
 ┌──────────────────────── seal-msb service (user: sealmsb) ────────────────────────┐
 │ Fastify backend 127.0.0.1:8080                                                   │
 │  ├─ auth (scrypt, signed cookie, CSRF, rate limits)                              │
 │  ├─ REST API  /api/...                                                           │
 │  ├─ static React dashboard (frontend/dist)                                       │
 │  ├─ VNC WebSocket bridge  /api/sessions/:id/vnc?token=…  (auth + 1-use ticket)   │
 │  ├─ SessionManager ── per-session queue, state machine, crash recovery          │
 │  ├─ ResourceMonitor ─ /proc sampling (CPU, PSS/RSS, host memory, disk)          │
 │  └─ automation/ (diagnostic routines, disabled by default)                       │
 │                                                                                  │
 │  Session A                          Session B            … up to MAX_SESSIONS    │
 │  ├─ Xvfb :101 (-nolisten tcp, -auth cookie)                                      │
 │  ├─ xfwm4 (own D-Bus session)                                                    │
 │  ├─ x11vnc → unix socket /run/seal-msb/A/vnc.sock (0600, no TCP port)            │
 │  └─ Chromium (Playwright persistent context, --user-data-dir=…/sessions/A/profile│
 │      --remote-debugging-pipe, no debug port)                                     │
 └──────────────────────────────────────────────────────────────────────────────────┘
```

Repository layout:

| Path | Purpose |
|---|---|
| `shared/` | Types and Zod request schemas used by backend and frontend |
| `backend/src/config.ts` | Environment validation (Zod), defaults, limits |
| `backend/src/auth/` | Password hashing, admin session store, auth/CSRF/origin hook |
| `backend/src/sessions/` | `SessionManager` (lifecycle), `SessionStore` (JSON state), per-session logs |
| `backend/src/display/` | `XvfbDisplayDriver`: Xvfb + window manager + x11vnc per session |
| `backend/src/browser/` | `PlaywrightBrowserDriver`: persistent Chromium per session |
| `backend/src/viewer/` | Viewer tickets and the WebSocket⇄VNC bridge |
| `backend/src/system/` | Resource monitor |
| `backend/src/automation/` | Approved diagnostic routines (off by default) |
| `frontend/` | React + Vite dashboard and noVNC viewer |
| `deploy/` | systemd unit, Nginx site, AppArmor profile, Dockerfile, cloudflared template |
| `scripts/` | setup / update / service / logs / tunnel / backup / restore / diagnose |
| `tests/` | e2e dashboard test, post-deploy smoke test, fixture site |

## Key decisions

### Session strategy: separate Chromium processes via persistent contexts (A + B)
Each session is `chromium.launchPersistentContext(<own user-data-dir>)`, which is a
separate Chromium process tree with its own profile directory. This combines both
options from the brief: cookies, localStorage, IndexedDB, service workers and cache are
physically separate on disk, a crash kills only one session, and profiles survive
restarts. A user-data dir is never shared: slot/ID uniqueness is enforced, and a stale
`SingletonLock` is only cleared when its owner is dead or is a Chromium using exactly
that profile.

### Display strategy: one private X server per session (not a shared desktop)
A shared XFCE desktop with four windows would let one viewer see and click every
session and makes "which window is which" an operator problem. Instead every session
gets its own `Xvfb :N` with an MIT-MAGIC-COOKIE, its own lightweight XFCE window
manager (`xfwm4`, optional) and its own `x11vnc`. A viewer connected to session A can
physically only reach display A. Cost: ~15–25 MiB per session for Xvfb + x11vnc + xfwm4.
A full XFCE desktop session was not used because nothing in it is needed for a single
maximised browser window.

### Remote viewing: x11vnc on a unix socket + in-process WebSocket bridge + noVNC
`x11vnc -rfbport 0 -unixsock …` listens on no TCP port at all. The backend does the job
of websockify itself: it accepts `GET /api/sessions/:id/vnc` upgrades only with a valid
dashboard cookie, a matching `Origin`, and a single-use ticket (60 s) that is bound to
that session and that login, then pipes bytes to the session's socket. The dashboard
uses the noVNC library (`@novnc/novnc`) with scaling, touch support and an on-screen
keyboard bridge for Android. On phones the viewer also offers a trackpad mode
(`frontend/src/trackpad.ts`, `remoteMouse.ts`, `components/TrackpadPanel.tsx`): finger
strokes on a pad move a cursor drawn over the remote screen, and taps, the Klik Kiri /
Klik Kanan buttons and two-finger scrolls are delivered as synthetic mouse/wheel events
on noVNC's canvas, so noVNC still does the scaling and VNC encoding. Separate websockify processes or per-session ports would
have meant more listeners to protect.

### Persistence: JSON state file, no database
Session metadata (≤ 8 records: label, start URL, slot, desired state, counters) is one
JSON file written atomically (`data/state/sessions.json`, mode 0600). SQLite would add a
native dependency without benefit at this size. Admin logins are kept in memory only
(a restart requires logging in again) so no bearer credentials are written to disk.

### Recovery
- Unexpected Chromium exit (context `close` event) or X server death → `CRASHED`,
  crash counter++, then automatic restart with exponential backoff
  (`RECOVERY_BACKOFF_MS × 2^n`, max `MAX_RECOVERY_ATTEMPTS`; budget resets after 2 min
  of stable running). A session the operator stopped is never auto-restarted.
- The *desired* state is persisted. After a reboot or service restart the backend
  starts every session that was running (or is marked auto-start), staggered by
  `BOOT_START_STAGGER_MS`.
- Graceful shutdown (SIGTERM) closes viewers, closes every browser (so profiles are
  flushed), stops X servers and flushes state; systemd `KillMode=mixed` cleans up anything
  left after `TimeoutStopSec`.

### Lifecycle and concurrency
States: `STOPPED → STARTING → RUNNING → STOPPING → STOPPED`, plus `CRASHED` and `ERROR`.
All operations on one session (start/stop/restart/delete/crash cleanup) run through a
per-session promise queue, so they never interleave; different sessions never block each
other. Starting is refused when `MAX_SESSIONS` sessions are already running.

### Automation boundary
`backend/src/automation/` contains only diagnostics (`page-availability`,
`webgl-check`, `storage-probe`). They run in a temporary tab, never touch the operator's
game tab, and are disabled unless `AUTOMATION_ENABLED=true` and listed in
`AUTOMATION_ALLOWED_ROUTINES`. The session manager and dashboard do not depend on it.

### Deployment modes
- **Standalone**: Node 22 + system packages on Ubuntu 24.04, systemd unit with
  hardening, Nginx TLS reverse proxy, ufw. Chromium sandbox enabled (AppArmor profile).
- **Container**: one image (Playwright noble base + Xvfb/x11vnc/xfwm4) running as
  non-root `pwuser`, `cap_drop: ALL`, data in a named volume, published on 127.0.0.1
  only. Works with Docker Compose or Podman (`podman compose`/`podman-compose`).
- **Cloudflare Tunnel** can front either mode (no inbound ports).
