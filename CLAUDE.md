# Seal MSB (Multi-Session Browser)

Fastify + React dashboard menjalankan 2–4 sesi Chromium terisolasi (Xvfb + x11vnc per sesi) yang dilihat lewat noVNC.
Detail arsitektur: `docs/architecture.md`. Operasional: `docs/operations.md`.

## Commands

| Command | Keterangan |
|---|---|
| `npm ci` | Install semua workspace (Node >= 22.12, lihat `.nvmrc`) |
| `npm run build` | Build `shared` → `backend` → `frontend` (urutan wajib) |
| `npm run lint && npm test` | Wajib lulus sebelum merge ke `develop` / `feat/saas-dev` (CI tidak jalan di sana) |
| `npm run typecheck` | Build `shared` lalu tsc backend + frontend |
| `npm test -w backend -- manager` | Satu file unit test backend (vitest, `backend/test/unit`) |
| `npm run test:integration` | Butuh Linux: xvfb x11vnc xauth xfwm4 dbus-x11 + Playwright Chromium |
| `npm run test:e2e` | Butuh Linux + X; screenshot ke `test-results/e2e/` |
| `npm run dev:backend` / `dev:frontend` | tsx watch / Vite |
| `shellcheck -x -S warning scripts/*.sh scripts/lib/common.sh` | Dijalankan CI untuk script |

## Layout

- `shared/` – tipe + skema Zod untuk backend & frontend; **harus di-build dulu** sebelum typecheck/test lain
- `backend/src/` – `sessions/manager.ts` (state machine + antrean per sesi), `display/` (Xvfb/x11vnc),
  `browser/` (Playwright persistent context, registry browser), `viewer/` (tiket 1x pakai + bridge WS⇄VNC unix socket)
- `frontend/src/` – React 19 + Vite + Tailwind 4 + shadcn (`components/ui`, alias `@/`), noVNC viewer
- `deploy/`, `scripts/msb.sh` (entry semua operasi server), `installer/`, `tests/e2e|fixtures`

## Gotchas

- Dev di Windows: integration & e2e test tidak bisa jalan (butuh X server Linux); cukup lint + unit test lokal.
- Teks UI berbahasa Indonesia ("Mulai", "Buka viewer", "Klik Kiri"); e2e memilih elemen via `getByRole(name: '...')`,
  jadi mengganti label UI = update `tests/e2e/dashboard.e2e.test.mjs`.
- `.gitattributes` memaksa LF (kecuali `*.cmd` CRLF); jangan commit CRLF di `.sh`/Dockerfile/`.env.example`.
- Tidak ada port VNC/CDP/backend publik: x11vnc hanya unix socket, Chromium `--remote-debugging-pipe`. Jangan buka port baru.
- Tidak boleh ada otomasi game; `backend/src/automation/` hanya diagnostik read-only dan off secara default.
- Branch ini = versi SaaS: `DEPLOY_MODE=single` (default, satu admin, state JSON `data/state/sessions.json`)
  atau `saas` (akun pelanggan di PostgreSQL via `DATABASE_URL`, argon2 + `PASSWORD_PEPPER`, passkey WebAuthn).
- Skema DB = array `MIGRATIONS` di `backend/src/db/db.ts`: jangan ubah migrasi yang sudah rilis, tambahkan yang baru.
  Test memakai PGlite lewat interface `Queryable`, bukan Postgres sungguhan.

## Workflow (Git/GitHub)

Dua versi produk, masing-masing dengan pasangan branch rilis + integrasi:

| Versi | Rilis (server track ini) | Integrasi (target PR fitur) |
|---|---|---|
| Standalone | `main` | `develop` |
| SaaS | `feat/saas` | `feat/saas-dev` |

- Feature branch dari branch integrasi → PR ke `develop` / `feat/saas-dev`; rilis lewat PR `develop` → `main`
  atau `feat/saas-dev` → `feat/saas`. Hanya 4 branch ini yang permanen; feature branch dihapus setelah merge.
- Fitur yang berlaku untuk dua versi di-port lewat PR terpisah per versi (contoh #48 → `develop`,
  #49 → `feat/saas`), bukan dengan merge silang antar jalur.
- CI (`.github/workflows/ci.yml`) hanya jalan untuk push/PR ke `main`; jalur SaaS belum punya CI,
  jadi `npm run lint && npm test` lokal wajib sebelum merge ke `feat/saas-dev`/`feat/saas`.
