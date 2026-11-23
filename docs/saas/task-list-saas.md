# Task List: Seal Multi-Session Browser → SaaS

Pasangan dokumen: `docs/saas/plan-saas.md` (alasan dan arsitektur).
Tanda: **[C]** = menjaga jaminan Credential, **[I]** = menjaga jaminan Isolasi sesi, **[W]** = wajib sebelum buka publik.
Setiap tugas selesai bila kriteria "Selesai jika" terpenuhi dan test-nya hijau.

Branch: `feat/saas-dev` (integrasi pekerjaan SaaS) → `feat/saas` (rilis SaaS). `develop`/`main` tetap untuk versi self-hosted.

**Status 2026-11-23:** PR pertama ke `feat/saas-dev` mengerjakan 1.14, 1.15, 1.17, 1.18 dan sebagian 1.19 (`/api/system/*` dan CPU host di stream-stats hanya untuk operator). Belum: 1.4 (ID sesi masih dipilih user dan global, jadi nama yang sama di dua tenant bentrok), `/api/health` masih menampilkan jumlah sesi seluruh host.

---

## Tahap 0: Keputusan & validasi

| ID | Tugas | Selesai jika |
|---|---|---|
| 0.1 [W] | Minta izin tertulis pengelola Seal Miriel untuk layanan multi-sesi berbayar, makro, dan sesi tanpa viewer | Jawaban tertulis tersimpan; D1–D3 di plan diperbarui |
| 0.2 | Pilih hosting beta & produksi (server sendiri vs VPS Indonesia) | Keputusan + spesifikasi node tercatat |
| 0.3 | Ukur resource game sungguhan di server: 1, 2, 4 sesi (CPU, PSS, bandwidth VNC, FPS) dengan `scripts/diagnose.sh` + halaman Sistem | Tabel hasil di `docs/test-report.md` |
| 0.4 | Uji login game dari IP VPS kandidat (Cloudflare challenge) | Login + main berhasil di mode manual, atau kendala terdokumentasi |
| 0.5 [I] | Benchmark runtime: runc vs gVisor (`runsc`) untuk Chromium + SwiftShader + Xvfb | Selisih CPU/FPS tercatat; runtime dipilih |
| 0.6 [C] | Benchmark enkripsi profil: gocryptfs vs fscrypt (waktu start sesi, I/O) | Metode dipilih |
| 0.7 | Tetapkan struktur plan & harga awal dari hasil 0.3 | Draf tabel plan |

## Tahap 1: Fondasi multi-user

### 1A. Data & infrastruktur
| ID | Tugas | Selesai jika |
|---|---|---|
| 1.1 | Tambah `DEPLOY_MODE=single|saas`; mode `single` = perilaku sekarang | Semua test lama hijau di mode `single` |
| 1.2 | PostgreSQL + migrasi (Kysely/Drizzle): `tenants`, `users`, `memberships`, `browser_sessions`, `session_events`, `audit_log` | Migrasi naik/turun teruji |
| 1.3 | Redis untuk sesi login, tiket viewer, rate limit (ganti `Map` di `adminSessions.ts`, `tokens.ts`) | Restart backend tidak me-logout user; 2 replika backend berbagi sesi |
| 1.4 [I] | ID sesi = UUIDv7 dari server; `label` terpisah; validasi param UUID | Input ID dari user ditolak |
| 1.5 | Skrip migrasi `sessions.json` + profil lama → tenant pertama | Sesi lama tetap login setelah migrasi |
| 1.6 | Compose dev: postgres + redis | `npm run dev` jalan dengan satu perintah |

### 1B. Akun & credential
| ID | Tugas | Selesai jika |
|---|---|---|
| 1.7 [C] | Registrasi + verifikasi email (token di-hash, 24 jam) | Akun belum verifikasi tidak bisa membuat sesi |
| 1.8 [C] | Hash **argon2id** + pepper (KMS/env sementara); rehash otomatis dari scrypt | Test: hash lama tetap bisa login lalu berubah ke argon2id |
| 1.9 [C] | Cek password bocor (HIBP k-anonymity, fail-open dengan log) | Password di daftar bocor ditolak |
| 1.10 [C] | Lupa password: token 256-bit di-hash, 30 menit, sekali pakai, cabut sesi lain | Test reuse/kedaluwarsa ditolak |
| 1.11 [C] | Respons login/registrasi/reset identik untuk email ada/tidak ada | Test waktu & body |
| 1.12 [C] | Rate limit login per IP **dan** per akun + backoff | Test brute force terblokir |
| 1.13 | Halaman UI: daftar, masuk, verifikasi, lupa password (Bahasa Indonesia, gaya UI sekarang) | e2e alur lengkap hijau |

### 1C. Otorisasi
| ID | Tugas | Selesai jika |
|---|---|---|
| 1.14 [I][W] | Modul `authz`: `authorize(principal, action, resource)`; setiap route wajib mendeklarasikan kebijakan (`config.policy`), route tanpa kebijakan gagal saat start | Test startup gagal bila ada route tanpa kebijakan |
| 1.15 [I][W] | Helper `loadOwnedSession(req, id)`; semua route `/api/sessions/:id/*` memakainya; milik tenant lain → 404 | Matriks lintas tenant (1.18) hijau |
| 1.16 [I][W] | PostgreSQL RLS di semua tabel ber-`tenant_id`; koneksi set `app.tenant_id` per request | Test RLS tanpa `WHERE` hijau |
| 1.17 [I] | Peran `owner/player/viewer` dalam tenant | Test peran hijau |
| 1.18 [I][W] | **Test matriks lintas tenant otomatis** (enumerasi semua route Fastify × metode × resource tenant lain) | Masuk CI; gagal bila ada data bocor |
| 1.19 [I] | Pisah metrik: `/api/sessions/:id/resources` untuk pelanggan; `/api/system/*` hanya peran operator | Pelanggan dapat 404 di `/api/system/*` |
| 1.20 [I] | Log sesi bertanda `tenant_id`; API log disaring per tenant | Test log lintas tenant |
| 1.21 | Audit log append-only (login, MFA, start/stop, hapus, akses support) | Event tercatat di test e2e |

## Tahap 2: Isolasi runtime

| ID | Tugas | Selesai jika |
|---|---|---|
| 2.1 [I] | Image **session pod**: Xvfb + xfwm4 + x11vnc + browser; entrypoint minimal; root FS read-only | Image < target ukuran, start < 10 dtk |
| 2.2 [I] | **node-agent**: API mTLS ke control plane; start/stop/status pod; tanpa akses DB pelanggan | Control plane hanya bicara ke node via mTLS |
| 2.3 [I] | Container rootless, `cap_drop ALL`, seccomp, `no-new-privileges`, runtime gVisor (hasil 0.5) | Cek konfigurasi otomatis di test |
| 2.4 [I] | UID/GID host unik per tenant (user namespace mapping) | `ls -n` di host: profil tiap tenant beda pemilik |
| 2.5 [I] | Hanya volume profil sesi tsb. yang di-mount; `/tmp` privat; tanpa socket Docker/Podman | Test 8.3 hijau |
| 2.6 [I] | Sandbox Chromium **ON** di dalam pod (seccomp/userns yang diizinkan atau sandbox gVisor) | Renderer berjalan ter-sandbox |
| 2.7 [I][W] | Jaringan per pod tanpa rute ke pod lain/host/node-agent/metadata/RFC1918 | Test `fetch` internal gagal |
| 2.8 [I][W] | Egress proxy dengan **allowlist domain** game (+ domain challenge Cloudflare yang dibutuhkan) dan DNS terkontrol | Domain lain gagal, game berhasil login & main |
| 2.9 [C][W] | Enkripsi profil per sesi (gocryptfs/fscrypt) dengan hierarki KMS → TDK → Profile Key; mount saat start, unmount saat stop | Scan disk: cookie uji tidak ada dalam plaintext |
| 2.10 [C] | KMS/Vault (Vault self-host atau KMS cloud); unwrap kunci hanya untuk node yang menjadwalkan sesi | Node lain gagal meminta kunci |
| 2.11 [C] | Policy Chromium: password manager, autofill, sync, sign-in, download **mati** | `chrome://policy` menunjukkan nilai |
| 2.12 [I][W] | Gateway viewer: tiket bertanda tangan terikat `tenant+user+session+login+node`, 30 dtk, sekali pakai; cek ulang kepemilikan saat upgrade; node-agent verifikasi tanda tangan | Test 8.2 hijau |
| 2.13 [I] | Putus stream saat logout, ganti password, cabut anggota, sesi pindah node | Terputus < 2 dtk di test |
| 2.14 [I] | Clipboard VNC hanya per koneksi; tanpa clipboard bersama | Test clipboard antar sesi |
| 2.15 [I] | Slot/display & container selalu baru dari image bersih | Tidak ada file sisa di test |
| 2.16 | Penjadwal sesi: kapasitas per node + per tenant; tolak start bila penuh | Test kapasitas |
| 2.17 | Verifikasi game sungguhan (login + main) dengan semua isolasi aktif di server Anda | Dikonfirmasi user, hasil di test-report |

## Tahap 3: Pengerasan keamanan

| ID | Tugas | Selesai jika |
|---|---|---|
| 3.1 [C][W] | MFA TOTP (secret dienkripsi) + 10 recovery code di-hash | Test kode berulang/lama ditolak |
| 3.2 [C] | Passkey/WebAuthn | Login passkey di Chrome Android & desktop |
| 3.3 [C][W] | Step-up MFA untuk aksi sensitif (ubah email/password, hapus profil, kelola anggota) | Tanpa MFA → 403 |
| 3.4 [C] | Daftar perangkat aktif + "keluar dari semua perangkat"; rotasi ID sesi saat login/step-up | Test rotasi |
| 3.5 [C] | Email notifikasi login perangkat baru, ganti password, MFA dimatikan | Email terkirim di test (mailpit) |
| 3.6 [C] | CAPTCHA (Turnstile) setelah beberapa gagal login/registrasi | Test |
| 3.7 [C][W] | Semua secret platform ke Vault/KMS; rotasi terdokumentasi | Tidak ada secret di `.env` produksi |
| 3.8 [I] | ~~Akses support sementara~~ dihapus: Super Admin tidak punya akses sesi sama sekali (lihat Tahap 3A) | n/a |
| 3.9 [C] | Pastikan makro tidak merekam di halaman login; makro default **mati** di mode SaaS (sesuai D2) | Test |
| 3.10 [C][I] | Test log hygiene: grep password/token/cookie/secret TOTP di seluruh log e2e | Nol temuan |
| 3.11 | Semgrep, Trivy, gitleaks, Dependabot | Berjalan di CI/pre-commit |
| 3.12 [W] | Review OWASP ASVS L2 (V2 Auth, V3 Session, V4 Access Control, V6 Crypto) | Checklist terisi, gap ditutup |

## Tahap 3A: Panel Super Admin (tanpa akses Session Browser)

| ID | Tugas | Selesai jika |
|---|---|---|
| 3A.1 [I][W] | Realm admin terpisah: tabel `admins`, login di subdomain admin, wajib Passkey/MFA, opsi batas IP/VPN | Cookie admin tidak berlaku di app pelanggan dan sebaliknya |
| 3A.2 [I][W] | Policy allowlist admin: `user.invite`, `user.read` (terbatas), `user.update`, `user.password_reset`, `user.mfa_reset`, `logs.read`; tanpa `session.*`, tanpa impersonate | Test: semua route sesi → ditolak untuk admin |
| 3A.3 [I][W] | Gateway viewer & node-agent menolak principal admin | Test WebSocket viewer dengan cookie admin → 403 |
| 3A.4 [C][I] | Kebijakan KMS: admin tidak bisa `unwrap`; role DB panel admin tanpa akses kolom kunci & label sesi | Test izin KMS/DB |
| 3A.5 [C] | Invite via link (user set password + MFA sendiri) | Admin tidak pernah melihat password |
| 3A.6 [C][W] | Reset password = kirim link ke email user; cabut login & putus viewer setelah dipakai | Test: tidak ada endpoint "set password" untuk admin |
| 3A.7 [C] | Ganti email oleh admin butuh konfirmasi email lama + baru | Test alur |
| 3A.8 [C] | Reset MFA dengan jeda 24–72 jam + notifikasi + bisa dibatalkan user | Test timer & pembatalan |
| 3A.9 [C] | Notifikasi email ke user untuk setiap aksi admin atas akunnya | Email terkirim di test |
| 3A.10 [I] | Logger admin: audit + event sesi tanpa konten, ID sesi tersamar, tanpa label/URL/keystroke/frame | Test field terlarang tidak muncul |
| 3A.11 | Akses admin ke logger tercatat di audit log; retensi log (90 hari audit, 14 hari sistem) | Test |
| 3A.12 | Suspend user (stop semua sesi aman, tanpa melihat), paksa logout semua perangkat, lihat kuota | e2e |
| 3A.13 | Hapus user = crypto-shred, konfirmasi ulang + jeda 7 hari | Test |
| 3A.14 [I] | Pisahkan akses infrastruktur: bastion SSH + auditd + rekaman sesi SSH; dokumentasi batas akses root | Runbook di `docs/` |
| 3A.15 | UI panel admin (Bahasa Indonesia): Pengguna, Undang, Log | e2e |

## Tahap 4: Kuota & billing

| ID | Tugas | Selesai jika |
|---|---|---|
| 4.1 | Tabel plan & kuota (sesi tersimpan, sesi bersamaan, jam/bulan, kualitas stream) | Kuota ditegakkan di API dan penjadwal |
| 4.2 | cgroup per pod (`memory.max`, `cpu.max`, `pids.max`) + quota disk profil | Sesi rakus dibatasi, sesi lain tidak terganggu |
| 4.3 | Auto-stop idle sesuai plan (D3) | Test timer |
| 4.4 | Metering dari `session_events` per menit, idempoten | Test penghitungan |
| 4.5 | Integrasi Midtrans/Xendit (hosted checkout, verifikasi tanda tangan webhook) | Alur bayar di sandbox berhasil |
| 4.6 | Halaman Langganan & Tagihan (UI) | e2e |
| 4.7 | Alur gagal bayar: tenggang → blokir start → hapus (crypto-shred) dengan email | Test alur |

## Tahap 5: Operasional & skala

| ID | Tugas | Selesai jika |
|---|---|---|
| 5.1 | Multi-node: beberapa node-agent; orkestrator (K8s/Nomad) bila > 2 node | Sesi terjadwal ke node berbeda |
| 5.2 [C] | Backup terenkripsi (DB + blob profil + kunci terbungkus); uji restore bulanan | Restore sukses; tanpa KMS tidak terbaca |
| 5.3 [C] | Hapus akun = crypto-shred TDK | Test 8.4 |
| 5.4 | Monitoring (Prometheus, Grafana, Loki) + alert (node penuh, crash, login gagal massal) | Dashboard + alert uji |
| 5.5 | Runbook insiden (kebocoran kredensial, node dibobol, rotasi kunci darurat) | Dokumen di `docs/` |
| 5.6 | Uji kegagalan node: sesi restart di node lain dengan profil yang benar | Test chaos sederhana |
| 5.7 | Status page + kebijakan pemeliharaan | Publik |

## Tahap 6: Beta → publik

| ID | Tugas | Selesai jika |
|---|---|---|
| 6.1 [W] | Kebijakan Privasi + Syarat Layanan (UU PDP), persetujuan saat daftar | Terbit |
| 6.2 [W] | Pentest eksternal fokus isolasi & auth | Tidak ada High/Critical terbuka |
| 6.3 | Beta tertutup 10–20 user, kumpulkan data resource & masukan | Laporan beta |
| 6.4 | Program pelaporan kerentanan (`security.txt`, email khusus) | Terbit |
| 6.5 | Rilis publik (PR `develop` → `main`) | Rilis |

---

## Ringkasan test isolasi & credential (harus hijau sebelum rilis)

| Suite | Tempat jalan | Cakupan |
|---|---|---|
| Matriks lintas tenant (1.18) | CI setiap PR | Semua route × resource tenant lain |
| RLS (1.16) | CI | Query DB tanpa filter |
| Viewer/VNC (2.12–2.13) | CI | Tiket salah sesi/login/kedaluwarsa/reuse, pemutusan |
| Credential (1.8–1.12, 3.1–3.4) | CI | Hash, reset, brute force, MFA, rotasi sesi |
| Runtime & jaringan (2.3–2.8, 2.15) | Server uji sebelum rilis | Escape file/proses/socket, egress, sandbox |
| Data at rest (2.9, 5.2–5.3) | Server uji sebelum rilis | Scan plaintext cookie, backup, crypto-shred |
| Log hygiene (3.10) | CI | Tidak ada secret di log |
| Super Admin (3A.2–3A.4, 3A.10) | CI | Admin ditolak di semua route sesi, viewer, KMS; log admin tanpa konten |

Urutan mulai yang disarankan: **0.1 → 0.3 → 1.1 → 1.14 → 1.18**, karena lapisan otorisasi dan test lintas tenant adalah fondasi jaminan "session tidak ter-share".
