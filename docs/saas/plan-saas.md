# Rencana: Seal Multi-Session Browser menjadi SaaS

Tanggal: 2026-11-23 · Basis analisis: branch `develop` (commit `a952b49`)
Status: **rencana saja, belum ada perubahan kode.**

Dua jaminan utama yang diminta:

1. **Credential user aman**: akun SaaS, sesi login, dan kredensial game (yang hidup di profil browser) tidak bisa dicuri atau dibaca pihak lain, termasuk oleh sesama pelanggan.
2. **Session browser tidak pernah ter-share ke user lain**: profil, layar VNC, proses Chromium, jaringan, dan log satu user tidak dapat dijangkau user lain, bahkan bila ada bug di API.

Prinsip desain: *defense in depth*. Setiap jaminan dijaga oleh minimal dua lapis yang berdiri sendiri (contoh: cek kepemilikan di API **dan** container terpisah **dan** kunci enkripsi per user), sehingga satu bug tidak langsung membuka data user lain.

---

## 1. Kondisi saat ini (yang sudah ada dan yang belum)

Aplikasi sekarang dirancang untuk **satu administrator**. Banyak fondasi keamanan sudah bagus dan bisa dipakai ulang:

| Sudah ada (dipakai ulang) | Lokasi |
|---|---|
| Hash password scrypt, compare constant-time | `backend/src/auth/password.ts` |
| Cookie sesi acak 256-bit, signed, `HttpOnly`, `SameSite=Strict`, `__Host-` | `backend/src/auth/plugin.ts` |
| CSRF token per login + cek `Origin` | `backend/src/auth/plugin.ts` |
| Tiket viewer sekali pakai 60 detik, terikat ke sesi **dan** login | `backend/src/viewer/tokens.ts` |
| x11vnc hanya di unix socket (tanpa port TCP), Xvfb `-nolisten tcp` + cookie | `backend/src/display/xvfbDisplay.ts` |
| Satu Xvfb + x11vnc + Chromium + folder profil per sesi | `backend/src/sessions/manager.ts` |
| CDP tidak terekspos (`--remote-debugging-pipe`), mode manual tanpa CDP | `backend/src/browser/` |
| Validasi Zod `.strict()`, rate limit, Helmet CSP, redaksi log | `backend/src/app.ts`, `config.ts` |

Celah yang **harus** ditutup sebelum bisa melayani banyak user:

| # | Celah | Dampak di SaaS |
|---|---|---|
| G1 | Hanya satu akun dari env (`ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`) | Tidak ada registrasi, reset password, MFA |
| G2 | Tidak ada konsep **pemilik**: setiap login boleh melihat/mengontrol **semua** sesi (`/api/sessions`, `/vnc`) | Pelanggan A bisa membuka layar pelanggan B (IDOR) |
| G3 | ID sesi dibuat user (`^[A-Za-z0-9]...`), satu namespace global | Tabrakan nama dan ID mudah ditebak |
| G4 | State di satu `sessions.json`, login hanya di memori | Tidak bisa skala, tidak ada audit, restart = semua logout |
| G5 | Semua profil di satu folder `DATA_DIR/sessions/<id>/profile`, satu user OS (`sealmsb`/`pwuser`) | Bug path traversal / proses Chromium yang dibobol bisa membaca profil user lain |
| G6 | Chromium di Linux tanpa keyring menyimpan cookie dengan kunci tetap (password store "basic") | Cookie login game di disk **praktis plaintext**; siapa pun yang dapat file profil bisa membajak akun game |
| G7 | Di container, sandbox Chromium **dimatikan** (`CHROMIUM_SANDBOX=false`) | Untuk satu pemilik ini diterima; untuk banyak pelanggan, exploit renderer = akses ke semua sesi dalam container yang sama |
| G8 | Browser punya akses jaringan bebas (address bar di mode manual) | User bisa membuka `http://127.0.0.1:8080`, IP metadata cloud, atau container user lain (SSRF) |
| G9 | `/api/system/*` menampilkan CPU/RAM/GPU host dan proses semua sesi | Bocor info user lain dan infrastruktur |
| G10 | Makro record & replay diizinkan pemilik (2026-11-16) tanpa izin pengelola game | Sebagai layanan publik, risikonya pindah ke bisnis Anda (lihat §9) |

---

## 2. Arsitektur target

```
 Pelanggan (PC / Android)
        │ HTTPS + WSS (Cloudflare / Nginx, WAF, rate limit)
        ▼
┌────────────────────── CONTROL PLANE ──────────────────────┐
│  API Gateway / Backend (Fastify, stateless, N replika)    │
│   ├─ Auth service: akun, argon2id, MFA, sesi login        │
│   ├─ Policy layer: setiap request → (user, tenant, aksi,  │
│   │   resource) → izinkan/tolak; default tolak             │
│   ├─ Session API: CRUD sesi milik tenant                   │
│   ├─ Viewer gateway: WS → tiket → node yang benar          │
│   ├─ Billing & kuota                                       │
│   └─ Audit log (append-only)                               │
│  PostgreSQL (Row-Level Security per tenant)                │
│  Redis (sesi login, tiket viewer, rate limit)              │
│  KMS / Vault (master key → kunci data per tenant)          │
└───────────────┬───────────────────────────────────────────┘
                │ mTLS (sertifikat per node), perintah bertanda tangan
                ▼
┌────────────────────── WORKER NODE (Ubuntu 24.04) ─────────┐
│  node-agent (Node/TS, tanpa akses DB pelanggan)            │
│   ├─ menjalankan/menghentikan "session pod"                │
│   ├─ membuka volume profil terenkripsi per tenant          │
│   └─ meneruskan stream VNC hanya untuk tiket valid         │
│                                                            │
│  Session pod  (1 sesi = 1 container, rootless, gVisor)     │
│   ├─ Xvfb + xfwm4 + x11vnc (unix socket di dalam pod)      │
│   ├─ Chromium (sandbox ON, policy terkunci)                │
│   ├─ mount: HANYA /profile milik sesi ini (terdekripsi)    │
│   ├─ UID unik per tenant, cgroup CPU/RAM/PID limit         │
│   └─ jaringan: egress hanya ke domain game (allowlist)     │
└────────────────────────────────────────────────────────────┘
```

Keputusan kunci:

* **1 sesi browser = 1 container** (bukan 1 container per tenant berisi banyak sesi). Lebih mahal ~20–40 MiB per sesi, tapi batas isolasi paling jelas dan cocok dengan desain sekarang (satu Xvfb per sesi). Kode `XvfbDisplayDriver` + `BrowserDriver` dipindah ke image "session pod".
* **Runtime container dengan kernel sandbox tambahan**: gVisor (`runsc`) dipilih sebagai default, karena Chromium memproses konten web tak tepercaya dan user berbagi kernel host. Alternatif: Kata Containers (VM ringan, isolasi lebih kuat, butuh virtualisasi di host). Harus diukur dulu dampaknya ke performa WebGL/SwiftShader (Tahap 2).
* **Control plane tidak pernah menyentuh isi profil**, dan node-agent tidak memegang database pelanggan. Bocornya satu sisi tidak otomatis membocorkan sisi lain.
* **Orkestrasi bertahap**: Tahap awal cukup satu server dengan Podman/Docker rootless yang diatur node-agent. Kubernetes (atau Nomad) baru saat butuh >1 worker node. Semua batas isolasi di atas tetap berlaku di keduanya.

---

## 3. Jaminan 1: Keamanan credential

Ada tiga jenis kredensial yang berbeda, dengan perlakuan berbeda.

### 3.1 Akun SaaS (email + password)

| Kontrol | Rencana |
|---|---|
| Hash password | **argon2id** (m=64 MiB, t=3, p=1) via `@node-rs/argon2`; hash scrypt lama tetap dapat diverifikasi lalu di-rehash saat login (`password.ts` sudah menyimpan format berprefix, jadi migrasi mudah) |
| Pepper | Secret server tambahan (HMAC sebelum hash), disimpan di KMS, bukan di DB |
| Kebijakan password | Min. 12 karakter, cek kebocoran via HIBP k-anonymity (hanya 5 karakter awal hash SHA-1 yang dikirim), tanpa aturan komposisi aneh |
| MFA | TOTP (Google Authenticator dll.) + **Passkey/WebAuthn**; 10 recovery code sekali pakai (di-hash). MFA **wajib** untuk aksi sensitif: ubah email/password, hapus profil, ekspor, kelola anggota tim |
| Verifikasi email | Wajib sebelum boleh membuat sesi browser |
| Reset password | Token acak 256-bit, di-hash di DB, berlaku 30 menit, sekali pakai; semua sesi login lain dicabut setelah reset |
| Anti brute force | Rate limit per IP + per akun (backoff eksponensial), CAPTCHA (Cloudflare Turnstile) setelah beberapa gagal, notifikasi email login dari perangkat baru |
| Enumerasi akun | Respons login/registrasi/reset identik untuk email ada/tidak ada (KDF tetap dijalankan, seperti sekarang) |
| Sesi login | Cookie tetap seperti sekarang (`__Host-`, `HttpOnly`, `SameSite=Strict`), store pindah ke Redis; idle timeout 30 menit + absolut 12 jam; daftar perangkat aktif + tombol "keluar dari semua perangkat"; ID sesi diganti saat login dan naik level MFA |
| OAuth (opsional) | Login Google via OIDC (PKCE, cek `state`/`nonce`); akun tetap butuh MFA aplikasi untuk aksi sensitif |

### 3.2 Kredensial game (username/password Seal Miriel)

Kebijakan utama: **platform tidak pernah menyimpan password game.** User mengetik password langsung di browser remote lewat viewer, sama seperti sekarang.

* Chromium dijalankan dengan enterprise policy: `PasswordManagerEnabled=false`, `AutofillAddressEnabled=false`, `AutofillCreditCardEnabled=false`, `SyncDisabled=true`, `BrowserSignin=0`. Jadi password tidak tersimpan di profil.
* Yang tetap tersimpan adalah **cookie/localStorage login game**, dan itu setara kredensial (siapa pun yang memilikinya bisa masuk ke akun). Perlindungannya ada di §3.3.
* Keystroke di viewer **tidak pernah dicatat** (sudah menjadi aturan logging sekarang; dipertahankan dan diuji).
* Makro record & replay **tidak boleh merekam saat halaman login** dan rekaman disimpan di perangkat user (localStorage), bukan di server. Jika nanti disinkronkan ke server, dienkripsi dengan kunci tenant.
* Opsi "Vault kredensial game" (platform menyimpan password terenkripsi lalu mengisi otomatis) **tidak direkomendasikan**: menambah risiko besar dan termasuk otomasi login.

### 3.3 Enkripsi data saat tersimpan (profil browser)

Masalah G6: cookie Chromium di disk hampir plaintext. Solusinya mengenkripsi seluruh folder profil.

```
KMS master key (HSM/KMS cloud atau HashiCorp Vault)
   └─ membungkus (wrap) Tenant Data Key (TDK, acak, per tenant)
        └─ membungkus Profile Key (per sesi browser)
             └─ gocryptfs / fscrypt: folder profil terenkripsi
```

* Setiap profil sesi = satu direktori terenkripsi (gocryptfs, AES-256-GCM, nama file juga terenkripsi). Alternatif berbasis kernel: **fscrypt** di ext4 (lebih cepat, tanpa FUSE); dipilih setelah benchmark di Tahap 2.
* Kunci dibuka **hanya saat sesi berjalan**: node-agent meminta Profile Key yang sudah di-unwrap dari control plane (lewat mTLS, untuk sesi yang memang dijadwalkan ke node itu), mount, lalu kunci dibuang dari memori dan volume di-unmount saat sesi berhenti.
* Backup berisi blob terenkripsi + kunci terbungkus; backup sendiri tidak bisa dibuka tanpa KMS.
* **Hapus akun = crypto-shredding**: hancurkan TDK, sehingga semua profil dan backup tenant itu tidak bisa dibaca lagi, termasuk salinan di backup lama.
* Disk host tetap dienkripsi (LUKS) sebagai lapis tambahan untuk pencurian fisik/snapshot.
* Database: kolom sensitif (secret TOTP, email jika diinginkan) dienkripsi di level aplikasi (AES-256-GCM, envelope dengan TDK atau kunci layanan).

### 3.4 Secret platform

* Semua secret (DB password, `SESSION_SECRET`, pepper, kunci mTLS, token Cloudflare, API key payment) di **Vault/KMS** atau secret store orkestrator; tidak ada lagi secret di file `.env` di server produksi.
* Rotasi terjadwal (90 hari) dan rotasi darurat yang terdokumentasi.
* `gitleaks` di CI dan pre-commit.

---

## 4. Jaminan 2: Session browser tidak ter-share

Isolasi dijaga di **tujuh lapis**. Satu lapis gagal, lapis lain tetap menahan.

| Lapis | Kontrol | Menutup celah |
|---|---|---|
| L1 Identitas | ID sesi = UUIDv7 dari server (bukan input user); nama tampilan terpisah. Setiap record punya `tenant_id` dan `owner_user_id` | G3 |
| L2 Otorisasi API | Satu fungsi `authorize(principal, action, resource)` dipanggil di **setiap** route (hook Fastify + helper `loadOwnedSession`). Query selalu `WHERE tenant_id = $currentTenant`. Resource milik tenant lain dijawab **404** (bukan 403) agar keberadaannya tidak bocor. Default tolak: route baru tanpa deklarasi kebijakan gagal di test | G2 |
| L3 Database | PostgreSQL **Row-Level Security**: setiap koneksi set `app.tenant_id`; policy RLS memaksa filter tenant walau developer lupa `WHERE` | G2, G4 |
| L4 Viewer/VNC | Tiket viewer (kembangan `tokens.ts`) terikat ke `tenant_id + user_id + session_id + login_session_id + node_id`, sekali pakai, 30 detik, ditandatangani. Gateway memeriksa ulang kepemilikan **saat upgrade WebSocket** (bukan hanya saat tiket dibuat). Node-agent memverifikasi tanda tangan tiket lagi sebelum menyambung ke socket. Saat logout, ganti password, atau akses dicabut, semua stream yang terkait langsung diputus (`closeAdmin` sudah ada, diperluas) | G2 |
| L5 Proses & file | 1 sesi = 1 container rootless, **UID host unik per tenant** (user namespace), filesystem root read-only, hanya volume profil sesi itu yang di-mount, `/tmp` privat, tanpa `docker.sock`, `cap_drop ALL`, seccomp, gVisor. Sandbox Chromium **dinyalakan** (G7). VNC socket hanya ada di dalam container, dibaca node-agent lewat bind-mount satu file | G5, G7 |
| L6 Jaringan | Setiap container di jaringan terpisah tanpa rute ke container lain, ke node-agent API, ke host, ke `169.254.169.254`, atau ke RFC1918. Egress hanya lewat proxy keluar dengan **allowlist domain** (seal-miriel.my.id, CDN dan domain Cloudflare challenge yang dibutuhkan game). DNS lewat resolver yang sama dengan allowlist | G8 |
| L7 Data at rest | Kunci enkripsi profil per tenant (§3.3): bahkan bila ada salah mount, isi profil tenant lain tidak terbaca | G5, G6 |

Hal lain yang juga sering bocor dan harus ditutup:

* **Clipboard**: clipboard VNC hanya mengalir antara satu viewer dan satu sesi; tidak ada clipboard bersama di server.
* **Download/upload file**: dimatikan secara default (policy `DownloadRestrictions=3`), karena game tidak membutuhkannya.
* **Monitoring**: `/api/system/*` dipisah: pelanggan hanya melihat CPU/RAM sesinya sendiri; metrik host hanya untuk operator (G9).
* **Log**: log sesi ditandai `tenant_id`, dan API log hanya mengembalikan baris milik tenant. Log tidak berisi URL query, keystroke, atau isi layar (aturan sekarang dipertahankan).
* **Screenshot/thumbnail**: snapshot preview disimpan per tenant (terenkripsi) atau hanya di browser user.
* **Penggunaan ulang slot**: display number dan container baru selalu dibuat dari image bersih; tidak ada proses atau file sisa sesi sebelumnya.
* **Akses staf/Super Admin**: **tidak ada** jalur bagi staf atau Super Admin untuk membuka viewer, mengontrol, atau membaca profil sesi pelanggan, termasuk tanpa fitur "izin support sementara". Rinciannya di §4A.
* **Tim/berbagi (opsional, nanti)**: jika ingin satu akun berbagi sesi dengan anggota tim, itu hanya di **dalam tenant yang sama**, dengan peran (`owner`, `player`, `viewer`) dan undangan yang perlu diterima. Lintas tenant tidak pernah.

---

## 4A. Peran Super Admin (tanpa akses ke Session Browser pelanggan)

Keputusan pemilik (2026-11-23): Super Admin **tidak berhak** mengakses Session Browser pelanggan. Super Admin hanya boleh:

1. **Create User / Invite**
2. **Update & Reset Password**
3. **Check Logger**

### 4A.1 Daftar izin (allowlist)

Super Admin hanya punya izin yang ditulis eksplisit. Semua yang tidak ada di tabel otomatis ditolak.

| Izin | Boleh | Catatan |
|---|---|---|
| `user.invite` | Ya | Mengirim undangan email; user sendiri yang membuat password |
| `user.read` | Ya, terbatas | Email, nama, status, plan, tanggal dibuat, login terakhir, MFA aktif/tidak. **Tanpa** daftar/label sesi browser, tanpa isi profil |
| `user.update` | Ya, terbatas | Nama, status (aktif/suspend), plan. Ganti email butuh konfirmasi user (lihat 4A.2) |
| `user.password_reset` | Ya | **Hanya** memicu link reset ke email user; admin tidak pernah mengetik atau melihat password |
| `user.mfa_reset` | Ya, dengan jeda | Lihat 4A.2 |
| `logs.read` | Ya, tersaring | Audit log & log sistem tanpa konten (lihat 4A.3) |
| `session.*` (lihat, viewer, start, stop, navigate, log sesi, screenshot, ekspor profil) | **Tidak** | Ditolak di API, gateway viewer, node-agent, dan KMS |
| `user.impersonate` / "login sebagai user" | **Tidak ada fiturnya** | Tidak dibuat sama sekali |

### 4A.2 Saran agar "Update & Reset Password" tidak menjadi pintu belakang

Kalau admin bisa mengatur password user, admin bisa login sebagai user lalu membuka sesinya. Karena itu:

* **Reset password = kirim link**, bukan "set password baru". Link 256-bit, 30 menit, sekali pakai, dikirim ke email user. Setelah dipakai, semua login user dicabut dan stream viewer diputus.
* **Undangan user baru** juga lewat link: user menetapkan password sendiri dan wajib mengaktifkan MFA. Admin tidak pernah tahu password awal.
* **Ganti email oleh admin** butuh konfirmasi dari email lama **dan** email baru, plus notifikasi. Tanpa ini, admin bisa ganti email lalu reset password = ambil alih akun.
* **Reset MFA** (user kehilangan HP): hanya setelah verifikasi identitas, dengan **jeda tunggu 24–72 jam** dan email notifikasi ke user, sehingga user sempat membatalkan bila bukan dia yang meminta. Recovery code tetap jalan utama.
* Setiap aksi admin di atas **memberi notifikasi ke user** dan tercatat di audit log yang tidak bisa diubah admin.
* (Opsional) **Aturan dua orang** untuk aksi berisiko tinggi (reset MFA, hapus user) jika nanti ada lebih dari satu admin.

### 4A.3 Saran untuk "Check Logger"

Logger berguna untuk admin, tetapi log juga bisa membocorkan isi sesi. Aturannya:

| Admin boleh melihat | Admin **tidak** boleh melihat |
|---|---|
| Audit: login berhasil/gagal, reset password, perubahan akun, aksi admin | Keystroke, isi clipboard, rekaman makro |
| Event sesi tanpa konten: `start/stop/crash`, durasi, node, kode error | Screenshot/frame VNC, judul tab, URL lengkap (query/fragment) |
| Metrik agregat: CPU/RAM per node, jumlah sesi berjalan | Isi profil, cookie, localStorage |
| Log sistem backend/node-agent yang sudah diredaksi | Label/nama sesi buatan user (bisa berisi nama karakter/akun game) |

* Log sesi untuk admin memakai **ID sesi tersamar** (hash), bukan label dari user.
* Redaksi di sumber (pino redact, sudah ada) ditambah test otomatis yang memastikan field terlarang tidak pernah masuk log admin.
* Akses admin ke logger juga dicatat ("siapa membuka log apa, kapan").
* Retensi log dibatasi (mis. 90 hari audit, 14 hari log sistem) sesuai UU PDP.

### 4A.4 Penegakan teknis (bukan hanya di UI)

Menyembunyikan tombol di UI tidak cukup. Larangan ditegakkan di setiap lapis:

1. **Akun admin terpisah dari akun pelanggan**: tabel/realm berbeda, login di subdomain terpisah (mis. `admin.…`), wajib Passkey/MFA, dan bisa dibatasi IP/VPN (Tailscale/Cloudflare Access). Satu email tidak bisa menjadi admin dan pelanggan sekaligus.
2. **Policy API**: peran `superadmin` tidak punya satu pun izin `session.*`. Route sesi pelanggan hanya menerima principal dari realm pelanggan.
3. **Gateway viewer**: menolak upgrade WebSocket dari cookie/realm admin, apa pun tiketnya.
4. **Node-agent**: hanya menerima perintah sesi yang ditandatangani untuk user pemilik; tidak ada endpoint admin di node-agent.
5. **KMS**: kebijakan kunci hanya mengizinkan node-agent membuka Profile Key untuk sesi yang dijadwalkan. Peran admin tidak punya izin `unwrap`.
6. **Database**: koneksi panel admin memakai role DB terpisah tanpa `SELECT` ke `browser_sessions.profile_key_wrapped` dan label sesi; RLS tetap aktif.
7. **Test otomatis**: matriks yang mencoba setiap route `session.*` dan WebSocket viewer sebagai Super Admin harus selalu ditolak.

### 4A.5 Hal yang perlu jujur diakui

* Orang yang memegang **akses root ke server/infrastruktur** (bukan peran Super Admin di aplikasi) secara teknis masih bisa membaca memori proses atau folder profil yang sedang ter-mount saat sesi berjalan. Ini batas semua layanan browser remote. Mitigasi: pisahkan peran "Super Admin aplikasi" dan "operator infrastruktur", akses SSH hanya lewat bastion dengan audit (auditd + rekaman sesi SSH), kunci hanya ada di memori selama sesi berjalan, dan opsi lanjutan confidential computing (AMD SEV-SNP) bila hosting mendukung.
* Karena admin tidak bisa melihat layar pelanggan, **support masalah tampilan/game** dilakukan dengan cara pelanggan mengirim screenshot atau deskripsi sendiri, ditambah log event tanpa konten.

### 4A.6 Saran tambahan untuk menu Super Admin

* **Suspend user**: otomatis menghentikan semua sesi user dengan aman (profil di-flush, lalu unmount) **tanpa** admin melihat apa pun. Berguna untuk penyalahgunaan atau gagal bayar.
* **Paksa logout semua perangkat** user (misalnya saat user melapor akunnya dibobol).
* **Lihat kuota & pemakaian** (jam-sesi, jumlah sesi) dalam angka, tanpa detail sesi.
* **Hapus user** = crypto-shred kunci tenant, dengan konfirmasi ulang dan jeda pembatalan 7 hari.

---

## 5. Model data (ringkas)

```
tenants(id, name, plan, status, data_key_wrapped, created_at)
users(id, email_ci, password_hash, email_verified_at, mfa_*, status)
memberships(tenant_id, user_id, role)            -- owner | player | viewer
login_sessions(id, user_id, tenant_id, ip, ua, mfa_level, expires_at)   -- Redis + ringkasan di DB
browser_sessions(id uuidv7, tenant_id, owner_user_id, label, browser, mode,
                 desired_state, node_id, profile_key_wrapped, quota_class, ...)
session_events(id, tenant_id, session_id, type, at, meta)   -- start/stop/crash, untuk billing
admins(id, email_ci, passkey_*, status)                -- realm terpisah dari users
audit_log(id, tenant_id, actor_user_id, actor_admin_id, action, target, ip, at, result)  -- append-only
subscriptions / invoices / usage_records
```

Semua tabel yang berisi data pelanggan punya `tenant_id` + RLS. `sessions.json` lama diimpor sekali ke tenant pertama (akun Anda) lewat skrip migrasi.

---

## 6. Resource, kuota, dan billing

Data terukur yang sudah ada: **~250 MiB PSS per sesi** dalam kondisi idle di halaman fixture (test-report, 4 vCPU tanpa GPU). Game sungguhan dengan WebGL SwiftShader **belum diukur** CPU-nya di server; ini harus diukur dulu karena menentukan harga.

Perkiraan awal (harus divalidasi di Tahap 0):

| Per sesi | Perkiraan |
|---|---|
| RAM | 400–700 MiB saat main (Chromium + SwiftShader + Xvfb/x11vnc + overhead container/gVisor) |
| CPU | 0,5–1,5 vCPU saat main dengan WebGL software; jauh lebih kecil bila ada GPU |
| Disk profil | 100–300 MiB per profil |
| Bandwidth VNC | ~0,5–3 Mbps per viewer aktif (tergantung kualitas/FPS) |

Mekanisme kuota (wajib sebelum buka publik):

* Batas per plan: jumlah sesi tersimpan, jumlah sesi berjalan bersamaan, jam-sesi per bulan, kualitas stream.
* cgroup per container: `memory.max`, `cpu.max`, `pids.max`; disk quota per volume profil.
* **Auto-stop saat idle** (tidak ada viewer dan tidak ada input selama N menit, sesuai plan) untuk menghemat biaya. Catatan: perlu keputusan apakah sesi boleh tetap jalan tanpa viewer (lihat §9).
* Penjadwal menolak start bila node penuh (sama seperti `MAX_SESSIONS` sekarang, tapi per node dan per tenant).

Billing:

* Model yang disarankan: **langganan bulanan per slot sesi bersamaan** + batas jam, karena biaya utama adalah CPU/RAM saat berjalan. Contoh struktur (angka harga ditentukan setelah pengukuran): Free trial 1 sesi × 2 jam; Basic 2 sesi; Pro 4 sesi.
* Pencatatan pemakaian dari `session_events` (start/stop) per menit, idempoten.
* Payment gateway Indonesia: **Midtrans** atau **Xendit** (QRIS, e-wallet, VA bank). Data kartu tidak pernah menyentuh server kita (hosted checkout); webhook diverifikasi tanda tangannya.
* Gagal bayar: masa tenggang → sesi tidak bisa di-start → setelah X hari data dihapus (crypto-shred), dengan email peringatan.

---

## 7. Tahapan

| Tahap | Isi | Hasil yang bisa diuji |
|---|---|---|
| **0. Keputusan & validasi** (1–2 minggu) | Izin pengelola game, kebijakan makro, pilih hosting, ukur resource game sungguhan di server Anda (CPU/RAM per sesi, 2 dan 4 sesi), benchmark gVisor vs runc dan gocryptfs vs fscrypt | Laporan pengukuran + keputusan tertulis |
| **1. Fondasi multi-user** (3–4 minggu) | PostgreSQL + Redis, model tenant/user, registrasi/login/verifikasi email/reset, argon2id, lapisan otorisasi + RLS, ID UUID, migrasi data lama, audit log. Masih satu proses seperti sekarang | Test matriks lintas-tenant hijau (§8.1) |
| **2. Isolasi runtime** (4–6 minggu) | Image "session pod", node-agent, container per sesi rootless + gVisor + sandbox Chromium ON, UID per tenant, jaringan + egress allowlist, enkripsi profil per tenant + KMS, gateway viewer baru, policy Chromium | Test escape & jaringan hijau (§8.2–8.3), game tetap bisa login & main |
| **3. Pengerasan keamanan** (2–3 minggu) | MFA TOTP + Passkey, manajemen perangkat, notifikasi login, rate limit per akun, CAPTCHA, header & CSP final, secret ke Vault, pemisahan metrik, akses support dengan izin | Checklist OWASP ASVS L2 terpenuhi untuk area auth & session |
| **4. Kuota & billing** (2–3 minggu) | Plan, kuota, auto-stop idle, metering, Midtrans/Xendit, halaman tagihan, alur gagal bayar | Uji alur bayar di sandbox payment |
| **5. Operasional & skala** (3–4 minggu) | Multi-node (Kubernetes/Nomad atau beberapa node-agent), backup terenkripsi + uji restore, monitoring (Prometheus/Grafana/Loki), alert, runbook insiden, status page | Uji gagal node: sesi dipindah/restart tanpa campur profil |
| **6. Beta tertutup → publik** | Pentest eksternal (fokus isolasi & auth), bug bounty kecil, Kebijakan Privasi + Syarat Layanan (UU PDP), beta 10–20 user, lalu rilis | Laporan pentest tanpa temuan High/Critical terbuka |

Perkiraan total: ±4–6 bulan untuk satu developer penuh waktu. Tahap 1–2 adalah inti dua jaminan yang diminta; Tahap 4 dan 5 bisa disesuaikan ukurannya.

Mengikuti alur repo: setiap tahap = beberapa PR kecil ke `develop`; rilis ke `main` hanya setelah tahap selesai dan diuji. Fitur SaaS diaktifkan dengan `DEPLOY_MODE=saas` agar mode single-admin (self-hosted) yang ada sekarang tetap berfungsi.

---

## 8. Strategi pengujian isolasi dan credential

Prinsip: setiap jaminan punya **test otomatis yang membuktikan kegagalan akses**, bukan hanya keberhasilan.

### 8.1 Otorisasi API (unit + integration, jalan di setiap PR)
* **Matriks lintas tenant otomatis**: test membaca daftar semua route Fastify, lalu untuk setiap route × metode memanggilnya sebagai user tenant B dengan ID resource milik tenant A. Hasil yang diharapkan: 404/403, tidak ada data A di body. Route baru otomatis ikut diuji; route tanpa deklarasi kebijakan membuat test gagal.
* Peran dalam tenant: `viewer` tidak boleh start/stop/hapus; `player` tidak boleh kelola anggota.
* RLS: query langsung ke DB dengan `app.tenant_id` = B tidak mengembalikan baris A, walau tanpa `WHERE`.
* Fuzz ID: UUID acak, ID tenant lain, path traversal (`../`), ID sangat panjang.

### 8.2 Viewer/VNC
* Tiket untuk sesi A tidak bisa membuka sesi B; tiket A dari login lain ditolak; tiket dipakai ulang ditolak; tiket kedaluwarsa ditolak; tiket valid tapi user sudah dikeluarkan dari tenant ditolak.
* Logout / ganti password / cabut anggota memutus stream yang sedang berjalan (< 2 detik).
* Origin lain ditolak saat upgrade.

### 8.3 Runtime dan jaringan (e2e di node uji, jalan sebelum rilis)
* Dari dalam container sesi A (proses uji): tidak bisa membaca `/profile` B, tidak melihat proses B (`ps`), tidak bisa membuka socket VNC B, tidak bisa `connect()` ke node-agent, host, metadata cloud, atau IP container lain.
* Halaman fixture yang mencoba `fetch()` ke `127.0.0.1`, `10.x`, `169.254.169.254`, dan domain di luar allowlist: semua harus gagal; domain game berhasil.
* Sandbox Chromium aktif (`chrome://sandbox` atau cek proses renderer berada di namespace terpisah).
* Container restart dari image bersih: tidak ada file sisa sesi lain.

### 8.4 Data at rest
* Setelah login di fixture, scan disk host dan volume mentah untuk nilai cookie uji: **tidak boleh ditemukan** dalam bentuk plaintext.
* Backup dipulihkan tanpa KMS → tidak bisa dibaca.
* Crypto-shred: setelah hapus tenant, profil dan backup tidak bisa didekripsi.

### 8.5 Credential akun
* Hash argon2id, rehash dari scrypt, pepper wajib.
* Brute force: lockout/backoff berjalan per akun dan per IP; respons tidak membedakan email ada/tidak.
* Reset token sekali pakai, kedaluwarsa, mencabut sesi lain.
* MFA: kode TOTP lama/berulang ditolak, recovery code sekali pakai, aksi sensitif tanpa MFA ditolak.
* Log & error: grep otomatis bahwa password, token, cookie, secret TOTP tidak muncul di log selama seluruh suite e2e.

### 8.6 Keamanan berkelanjutan
* SAST (ESLint security rules, Semgrep), `npm audit`/Dependabot, scan image (Trivy), `gitleaks`.
* Karena kuota GitHub Actions terbatas: suite cepat (8.1, 8.2, 8.5) di CI; suite runtime/jaringan (8.3, 8.4) dijalankan lewat skrip di server uji sebelum rilis.
* Pentest eksternal sebelum publik dan setiap perubahan besar di isolasi.

---

## 9. Risiko dan keputusan yang perlu Anda ambil

| # | Keputusan / risiko | Rekomendasi |
|---|---|---|
| D1 | **Izin pengelola game.** Menjual akses multi-sesi ke game pihak ketiga bisa melanggar Syarat Layanan game (multi-akun, hosting klien, makro). Akun pelanggan bisa diblokir dan ada risiko hukum | Minta izin tertulis dari pengelola Seal Miriel sebelum Tahap 6. Ini penentu apakah SaaS publik layak |
| D2 | **Makro record & replay** di layanan publik | Matikan default di mode SaaS; hanya aktif bila D1 mengizinkan. Batas yang ada (tanpa loop, satu sesi) tetap |
| D3 | **Sesi tetap jalan tanpa viewer** (AFK/idle) | Hanya untuk plan tertentu dan dengan batas jam; ini juga perlu masuk izin D1 karena menyerupai bot |
| D4 | Hosting: server sendiri (Radeon 680M, kapasitas kecil) vs VPS/cloud | Beta di server sendiri; produksi di VPS lokal Indonesia (latensi ke pemain) dengan beberapa node |
| D5 | gVisor vs Kata Containers | gVisor dulu (tanpa virtualisasi bersarang), putuskan setelah benchmark Tahap 0 |
| D8 | Super Admin tanpa akses sesi pelanggan (diputuskan 2026-11-23) | Sudah diputuskan; detail §4A. Fitur "izin support sementara" dihapus |
| D6 | Fitur tim (berbagi sesi dalam satu tenant) | Tidak di versi pertama; desain data sudah mendukung |
| D7 | Kepatuhan **UU PDP (UU 27/2022)** | Kebijakan privasi, persetujuan, hak hapus data (crypto-shred memudahkan), lokasi data, prosedur notifikasi kebocoran |
| R1 | Cloudflare challenge di game terhadap IP datacenter | Sudah pernah muncul di mode Playwright; mode manual lolos di server Anda. Harus diuji ulang dari IP VPS produksi di Tahap 0 |
| R2 | Biaya CPU WebGL software tinggi | Ukur dulu; GPU node (AMD/NVIDIA dengan passthrough ke container) bisa jadi tier "Pro" |

---

## 10. Langkah berikutnya yang disarankan

1. Putuskan D1–D4 (terutama izin pengelola game).
2. Jalankan Tahap 0: ukur resource game sungguhan di server Anda untuk 1, 2, dan 4 sesi.
3. Mulai Tahap 1 di branch fitur ke `develop`, dimulai dari lapisan otorisasi + test matriks lintas tenant, karena itu fondasi jaminan "tidak ter-share".

Rincian tugas per tahap ada di `docs/saas/task-list-saas.md`.
