# Menjalankan mode SaaS (pengembangan)

Status: branch `feat/saas-dev`. Belum untuk produksi (lihat "Belum ada" di bawah).

## Persiapan
1. PostgreSQL 14+:
   ```bash
   sudo apt install postgresql
   sudo -u postgres psql -c "CREATE USER msb PASSWORD 'ganti-ini'" -c "CREATE DATABASE msb OWNER msb"
   ```
   Pakai user biasa seperti di atas, **bukan** `postgres` atau role dengan `SUPERUSER`/`BYPASSRLS`: PostgreSQL tidak menerapkan row-level security untuk role seperti itu. Server menulis peringatan di log saat start bila role-nya bisa melewati RLS.
2. Tambahkan ke `.env`:
   ```env
   DEPLOY_MODE=saas
   DATABASE_URL=postgres://msb:ganti-ini@127.0.0.1:5432/msb
   PUBLIC_URL=https://msb.example.com
   PASSWORD_PEPPER=<openssl rand -hex 32>
   SMTP_URL=smtps://user:pass@smtp.example.com:465
   ```
   Tanpa `SMTP_URL` (hanya `NODE_ENV=development`), isi e-mail beserta link-nya ditulis ke log server.
3. Start seperti biasa. Migrasi database berjalan otomatis saat start.

## Alamat
| Halaman | Untuk |
|---|---|
| `/login`, `/register`, `/forgot-password` | Pelanggan |
| `/verify-email`, `/reset-password`, `/accept-invite` | Link dari e-mail (sekali pakai) |
| `/admin` | Super Admin: login dengan `ADMIN_USERNAME` / password admin |

## Paket dan kapasitas (High / Medium / Low)
- Paket = spek per sesi: core CPU, RAM, GPU (`none` / `preferred` / `required`), resolusi, FPS, dan apakah CPU-nya dijamin. Default: Trial, Low, Medium, High (`backend/src/config.ts`, `DEFAULT_PLANS`). Ganti dengan `PLANS_FILE` (array JSON dengan field yang sama).
- Tenant memegang **slot**. Satu slot = satu sesi, dengan masa berlaku. Trial (`TRIAL_HOURS`, default 24 jam) diberikan sekali setelah verifikasi e-mail (hanya bila pendaftaran publik dibuka). Slot lain didapat dari voucher atau diberikan Super Admin di tab Tenant → Kelola paket (tambah, ganti paket, +30 hari, cabut).
- Saat Start, server memesan jatah paket dari anggaran host (`HOST_*` dikurangi cadangan). Gagal → 409 `CAPACITY` dengan pesan "Server/Slot GPU untuk paket X sedang penuh", tanpa info tenant lain. High butuh slot GPU (`GPU_SESSION_SLOTS`), Medium turun ke CPU bila GPU penuh, Low/Trial CPU-nya boleh overcommit (`CPU_OVERCOMMIT`).
- Spek diterapkan ke sesi: ukuran layar Xvfb, FPS x11vnc (`-wait`/`-defer`), WebGL GPU atau SwiftShader. Batas keras CPU/RAM per sesi hanya bila `SESSION_CGROUP_ROOT` menunjuk cgroup v2 yang didelegasikan (systemd `Delegate=yes`); tanpa itu jatah hanya dihitung saat start.
- Kuota node: Super Admin tidak bisa menambah (atau mengganti ke) paket yang sudah tidak muat di node. Hitungannya: jumlah jatah semua slot aktif ≤ anggaran node × `SLOT_OVERSELL` (default 1: semua slot terjual bisa berjalan bersamaan). High juga dibatasi jumlah slot GPU. Trial otomatis tetap diberikan, tapi ikut dihitung. Tab Kapasitas menampilkan per paket: slot terjual, sedang berjalan, maks per node, sisa bisa dijual, bisa start sekarang.
- Slot habis atau dicabut → sesinya dihentikan (cek tiap menit) dan tidak bisa di-start lagi. Profil tetap tersimpan.
- Super Admin melihat kapasitas (angka saja) di tab Kapasitas, dan slot hanya "Dipakai/Belum dipakai", tanpa nama sesi.

## Pengguna masuk lewat undangan dan voucher (`backend/test/unit/vouchers.test.ts`)
- Pendaftaran publik tertutup secara default (`REGISTRATION_ENABLED=false`): link "Daftar akun baru" hilang dan `POST /api/auth/register` menjawab 404 `REGISTRATION_CLOSED`. Pengguna masuk lewat undangan Super Admin (tab Pengguna → Undang pengguna, biasanya sebagai owner tenant baru). Undangan yang belum diterima bisa dikirim ulang; link lama langsung tidak berlaku.
- **Voucher** (tab Voucher di Super Admin): satu kode untuk satu paket dan masa berlaku slot (jam/hari), dengan kuota klaim (mis. 50 pengguna) dan batas tanggal klaim opsional. Kode boleh ditulis sendiri (mis. `TRIAL-50`) atau acak; huruf besar/kecil dan tanda `-` tidak dibedakan. Voucher bisa dinonaktifkan; daftar klaim menunjukkan siapa yang sudah mengklaim.
- Owner memasukkan kode di halaman **Paket**, lalu dapat satu slot paket itu. Satu voucher hanya bisa diklaim sekali per pengguna **dan** per tenant (anggota lain di tenant yang sama tidak bisa mengklaim kode yang sama lagi). Klaim terakhir diambil secara atomik, jadi kuota tidak pernah terlampaui. Paket berbayar ditolak (`CAPACITY_FULL`) bila node sudah penuh, tanpa memakai kuota voucher; Trial selalu diberikan. Klaim dibatasi 10 percobaan per 15 menit per IP, dan kode yang salah ketik tidak dicatat di log.
- Owner mengelola **Anggota** sendiri: undang (owner/player/viewer), kirim ulang undangan, ubah peran (anggota langsung logout supaya peran baru berlaku), dan hapus (akun dihapus, sesi browser tetap milik tenant). Player dan viewer tidak bisa mengelola anggota atau mengklaim voucher.

## Container per sesi (`SESSION_RUNTIME=container`)
Default `process`: Xvfb dan Chromium jalan sebagai anak proses backend (cocok untuk mode single). Untuk pelanggan SaaS pakai `container`: setiap sesi punya container sendiri (session pod).

1. Build image pod: `docker build -f deploy/session/Dockerfile -t seal-msb-session .` (Podman juga bisa, set `SESSION_CONTAINER_CLI=podman`).
2. Set `SESSION_RUNTIME=container`. User layanan backend harus boleh menjalankan `docker` (Docker rootless atau Podman rootless lebih aman daripada grup `docker`, yang setara root).
3. Opsional: `SESSION_CONTAINER_OCI_RUNTIME=runsc` (gVisor), `SESSION_CONTAINER_SECCOMP=<file>`, `SESSION_CONTAINER_NETWORK=<network>` (default `bridge`; `host` ditolak).

Isi pod hanya Xvfb, xfwm4, x11vnc, dan Chromium; tidak ada kode backend atau rahasia. Setiap pod:
- jalan sebagai user non-root (user backend, atau 10001 bila backend root; `SESSION_CONTAINER_USER` untuk mengganti), `--cap-drop ALL`, `no-new-privileges`, root filesystem read-only, `/tmp` tmpfs, IPC dan network namespace sendiri, maks 1024 proses;
- hanya melihat dua folder: profil sesinya (`/profile`) dan folder runtime-nya (`/run/session`, berisi socket VNC). Profil sesi lain, data backend, dan socket X sesi lain tidak terlihat;
- dibatasi oleh paketnya: `--cpus`, `--memory` (tanpa swap), `--cpu-shares` (dijamin 2048, lainnya 512), `/dev/dri` hanya untuk render GPU;
- membawa Chromium policy (`deploy/session/policy.json`): password manager, autofill, sync, sign-in, dan download mati;
- dibuang saat sesi berhenti (`--rm`). Stop mengirim SIGINT ke Chromium dulu supaya cookie login game tersimpan.

Di mode ini Chromium selalu mode Manual (tanpa kanal otomasi), dan hanya Chromium. `SESSION_CGROUP_ROOT` diabaikan karena batas datang dari container engine.

### Akses keluar hanya ke domain game (`deploy/egress`)
Pod ditaruh di network `--internal` (tanpa rute ke internet, host, atau LAN). Satu-satunya jalan keluar adalah container `msb-egress`, proxy yang hanya mengizinkan domain di `EGRESS_ALLOW` (dan subdomainnya), port 443/80, dan menolak nama yang mengarah ke IP privat, loopback, link-local, atau metadata cloud. IP langsung selalu ditolak. Log proxy hanya mencatat host yang ditolak, tanpa path.

```
docker build -f deploy/egress/Dockerfile -t seal-msb-egress .
EGRESS_ALLOW=game.example.com,challenges.cloudflare.com sh deploy/egress/setup-network.sh
# lalu di env backend:
SESSION_CONTAINER_NETWORK=msb-sessions
SESSION_EGRESS_PROXY=http://msb-egress:3128
```
Domain tambahan yang dibutuhkan game (CDN, login, Cloudflare challenge) terlihat di `docker logs msb-egress` sebagai `deny`; tambahkan ke `EGRESS_ALLOW` lalu jalankan ulang skrip. Pod di network yang sama masih bisa saling menyapa di level IP, tetapi tidak ada yang mendengarkan port di pod (X dan VNC hanya socket unix).

### Profil terenkripsi (`PROFILE_MASTER_KEY`)
Set `PROFILE_MASTER_KEY` (32 byte, `openssl rand -hex 32`) atau `PROFILE_MASTER_KEY_FILE`. Profil di disk lalu hanya berupa `sessions/<id>/profile.sealed`: tar profil dienkripsi AES-256-GCM dengan kunci acak per profil, dan kunci itu dibungkus kunci master. Saat sesi berjalan, profil terbuka di folder runtime, jadi `RUNTIME_DIR` harus di tmpfs (misalnya `/run/seal-msb`) supaya plaintext hanya ada di RAM. Profil disegel saat stop dan tiap `PROFILE_SEAL_INTERVAL_MINUTES` (default 10). Cache Chromium tidak ikut disegel. Profil lama yang masih plaintext dienkripsi dan dihapus pada start berikutnya. Kunci master hilang = semua profil tidak bisa dibuka (simpan cadangannya di tempat aman). Kunci profil diikat ke tenant: dari kunci master diturunkan kunci terpisah per tenant (HKDF), jadi kunci profil tenant A tidak bisa dibuka sebagai tenant B. Profil yang disegel sebelum fitur ini tetap bisa dibuka dan otomatis pindah ke kunci per tenant saat disegel ulang.

### Kunci profil di Vault (`PROFILE_KMS=vault`)
Dengan Vault (atau OpenBao) Transit, kunci pembungkus tidak pernah ada di server aplikasi. Node hanya bisa meminta Vault membungkus atau membuka kunci profil, dan Vault mencatat serta bisa mencabut izin itu. Super Admin tidak punya token Vault, jadi tidak bisa membuka profil (3A.4). Setiap tenant memakai kunci turunan sendiri di dalam Vault (`derived=true`, konteks = ID tenant).

```
vault secrets enable transit
vault write -f transit/keys/seal-msb-profiles derived=true
cat > seal-msb-node.hcl <<'HCL'
path "transit/encrypt/seal-msb-profiles" { capabilities = ["update"] }
path "transit/decrypt/seal-msb-profiles" { capabilities = ["update"] }
HCL
vault policy write seal-msb-node seal-msb-node.hcl
vault token create -policy=seal-msb-node -period=24h -orphan   # atau AppRole lewat Vault Agent
```
Env backend:
```
PROFILE_KMS=vault
VAULT_ADDR=https://vault.internal:8200
VAULT_TOKEN_FILE=/run/seal-msb/vault-token   # dibaca ulang tiap kali, cocok untuk token sink Vault Agent
# VAULT_TRANSIT_MOUNT=transit  VAULT_TRANSIT_KEY=seal-msb-profiles
```
Token periodik harus diperbarui (Vault Agent melakukannya otomatis). Saat start, server mencoba membungkus dan membuka satu kunci uji dan menulis error di log bila Vault tidak bisa dipakai; tanpa Vault, sesi tidak bisa start (fail-closed).

Pindah dari `PROFILE_MASTER_KEY`: biarkan kunci master tetap terpasang dulu. Profil lama dibuka dengan kunci master dan disegel ulang dengan Vault saat sesinya berhenti. Profil yang belum pindah: `for f in /var/lib/seal-msb/sessions/*/profile.sealed; do head -c 400 "$f" | grep -q '"kid":"vault:' || echo "$f"; done`. Setelah daftar itu kosong, hapus `PROFILE_MASTER_KEY`. Cadangan profil hanya berguna bersama Vault-nya, jadi cadangkan Vault (snapshot) juga.

### UID per tenant (`SESSION_TENANT_UID_BASE`)
Set misalnya `SESSION_TENANT_UID_BASE=200000`. Tenant pertama yang menjalankan sesi mendapat UID/GID host 200000, tenant berikutnya 200001, dan seterusnya. Pembagiannya disimpan di `DATA_DIR/tenant-uids.json` dan UID tidak pernah dipakai ulang. Profil dan folder runtime (0700) setiap sesi dimiliki UID tenantnya, jadi proses yang lolos dari pod satu tenant tetap tidak bisa membaca file tenant lain. Butuh backend sebagai root atau dengan `CAP_CHOWN` dan `CAP_FOWNER` (server menolak start bila tidak bisa). Untuk Docker/Podman **rootless**, UID di dalam container dipetakan ke subuid, jadi fitur ini hanya untuk engine rootful; di rootless biarkan 0 (semua pod memakai `SESSION_CONTAINER_USER`).

## Yang dijamin dan diuji (`backend/test/unit/saas.test.ts`, `tenantIsolation.test.ts`)
- Password pelanggan: HMAC dengan `PASSWORD_PEPPER`, lalu argon2id. Token e-mail disimpan sebagai hash SHA-256, sekali pakai, berbatas waktu.
- Registrasi, login, dan lupa password menjawab sama untuk e-mail yang ada maupun tidak.
- Reset password mengeluarkan semua perangkat user.
- Sesi tenant lain selalu 404. Super Admin punya cookie terpisah (`msb_adm`) yang tidak berlaku di API sesi, dan tidak ada route admin yang menyentuh sesi.
- Super Admin tidak bisa mengatur atau melihat password: reset dan undangan hanya mengirim link ke e-mail user.
- Audit log tanpa konten: user ditulis sebagai `user:<id>`, e-mail atau password yang salah ketik tidak disimpan.
- **ID sesi dibuat server** (32 karakter hex acak). Pelanggan hanya mengisi nama sesi, jadi nama yang sama boleh dipakai di dua tenant, dan ID tidak bisa ditebak atau dipakai untuk mengecek apakah tenant lain punya sesi tertentu. Request yang mengirim `id` sendiri ditolak (400).
- **Row-level security PostgreSQL** (`backend/test/unit/rls.test.ts`, migrasi 6) pada `tenants`, `memberships`, `slots`, `voucher_claims` dan `audit_log`. Query atas nama pelanggan (daftar slot, memasang sesi ke slot, klaim voucher, daftar anggota) berjalan di dalam `withTenant()`, sehingga PostgreSQL sendiri hanya menampilkan dan menerima baris tenant itu, walaupun query-nya lupa memfilter `tenant_id`. Batasannya: pekerjaan sistem (sweep slot, halaman Super Admin, login) berjalan tanpa tenant dan melihat semua baris, tabel `users` dan `webauthn_credentials` tidak memakai RLS (dijaga di kode lewat `user_id`), dan daftar sesi sendiri masih di `sessions.json`, dijaga oleh pemeriksaan kepemilikan di hook auth.

## Keamanan akun (`backend/test/unit/accountSecurity.test.ts`)
- Login customer dan Super Admin disimpan di tabel `login_sessions`, jadi restart server tidak mengeluarkan siapa pun. Yang disimpan hanya SHA-256 token cookie, bukan token itu sendiri. Logout dan reset password menghapus barisnya.
- Setelah 10 kali gagal login, akun dikunci 15 menit (password benar pun ditolak, jawabannya 429 `ACCOUNT_LOCKED`) dan pemilik diberi tahu lewat e-mail. E-mail yang tidak terdaftar tetap dijawab seperti password salah.
- Verifikasi 2 langkah (TOTP, 6 digit, 30 detik) di menu **Keamanan** (`/account`). Secret dienkripsi AES-256-GCM dengan kunci turunan `PASSWORD_PEPPER`, jadi mengganti pepper juga mematikan semua MFA. Ada 10 kode cadangan sekali pakai (hanya hash yang disimpan). Kode yang sudah dipakai ditolak. Satu tantangan login berlaku 5 menit dan 5 kali coba. Mengaktifkan MFA mengeluarkan perangkat lain user itu.
- **Password bocor ditolak** saat daftar, reset password, dan menerima undangan (`HIBP_ENABLED`, default aktif). Server hanya mengirim 5 karakter pertama hash SHA-1 ke Have I Been Pwned (k-anonymity, dengan padding). Bila layanan itu tidak bisa dihubungi, password diterima dan peringatan dicatat di log (fail-open). Server produksi harus boleh mengakses `api.pwnedpasswords.com`.
- **Step-up**: aksi sensitif (hapus sesi beserta profilnya, undang/ubah/hapus anggota, mulai pengaturan 2 langkah, tambah/hapus passkey) butuh konfirmasi yang belum lewat `STEP_UP_MINUTES` (default 10 menit). Login baru dihitung sebagai konfirmasi. Konfirmasinya: password (akun tanpa 2 langkah), kode authenticator/kode cadangan (akun dengan 2 langkah; password saja tidak cukup), atau passkey. Setelah restart server, aksi sensitif minta konfirmasi lagi. Di browser, dialog "Konfirmasi bahwa ini Anda" muncul otomatis lalu aksi diulang.
- **Passkey** (WebAuthn, menu Keamanan): tambah passkey dari HP/laptop, lalu "Masuk dengan passkey" tanpa e-mail dan password. User verification (sidik jari/wajah/PIN) selalu diwajibkan, jadi passkey menggantikan password **dan** kode 2 langkah. Server hanya menyimpan kunci publik dan counter. RP ID diambil dari host `PUBLIC_URL`, jadi `PUBLIC_URL` harus domain HTTPS asli (passkey tidak bisa dipakai lewat alamat IP). Akun yang ditangguhkan tidak bisa masuk dengan passkey; kunci akun karena tebakan password tidak menghalangi passkey.
- Super Admin hanya melihat bahwa MFA aktif dan status kunci, dan bisa mematikan MFA user yang kehilangan HP. User diberi tahu lewat e-mail.

## Belum ada (task list `docs/saas/task-list-saas.md`)
- Jeda sebelum reset MFA oleh admin (3A.8). Passkey untuk login Super Admin.
- Daftar sesi masih di `sessions.json` (belum di PostgreSQL), jadi RLS belum mencakup sesi.
- Sisa Tahap 2: sandbox Chromium di dalam pod (seccomp khusus), node-agent untuk banyak server (nanti token Vault per node, supaya node lain tidak bisa membuka kunci sesi yang tidak dijadwalkan padanya).
- Pembayaran (Midtrans/Xendit) untuk membeli slot sendiri: Tahap 4.5. Saat ini slot didapat dari voucher atau diberikan Super Admin.
- Multi-node (pool node high/medium/low): Tahap 5.1; sekarang semua paket berjalan di satu server.
