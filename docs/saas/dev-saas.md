# Menjalankan mode SaaS (pengembangan)

Status: branch `feat/saas-dev`. Belum untuk produksi (lihat "Belum ada" di bawah).

## Persiapan
1. PostgreSQL 14+:
   ```bash
   sudo apt install postgresql
   sudo -u postgres psql -c "CREATE USER msb PASSWORD 'ganti-ini'" -c "CREATE DATABASE msb OWNER msb"
   ```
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
- Tenant memegang **slot**. Satu slot = satu sesi, dengan masa berlaku. Trial (`TRIAL_HOURS`, default 24 jam) diberikan sekali setelah verifikasi e-mail. Slot lain diberikan Super Admin di tab Tenant → Kelola paket (tambah, ganti paket, +30 hari, cabut).
- Saat Start, server memesan jatah paket dari anggaran host (`HOST_*` dikurangi cadangan). Gagal → 409 `CAPACITY` dengan pesan "Server/Slot GPU untuk paket X sedang penuh", tanpa info tenant lain. High butuh slot GPU (`GPU_SESSION_SLOTS`), Medium turun ke CPU bila GPU penuh, Low/Trial CPU-nya boleh overcommit (`CPU_OVERCOMMIT`).
- Spek diterapkan ke sesi: ukuran layar Xvfb, FPS x11vnc (`-wait`/`-defer`), WebGL GPU atau SwiftShader. Batas keras CPU/RAM per sesi hanya bila `SESSION_CGROUP_ROOT` menunjuk cgroup v2 yang didelegasikan (systemd `Delegate=yes`); tanpa itu jatah hanya dihitung saat start.
- Kuota node: Super Admin tidak bisa menambah (atau mengganti ke) paket yang sudah tidak muat di node. Hitungannya: jumlah jatah semua slot aktif ≤ anggaran node × `SLOT_OVERSELL` (default 1: semua slot terjual bisa berjalan bersamaan). High juga dibatasi jumlah slot GPU. Trial otomatis tetap diberikan, tapi ikut dihitung. Tab Kapasitas menampilkan per paket: slot terjual, sedang berjalan, maks per node, sisa bisa dijual, bisa start sekarang.
- Slot habis atau dicabut → sesinya dihentikan (cek tiap menit) dan tidak bisa di-start lagi. Profil tetap tersimpan.
- Super Admin melihat kapasitas (angka saja) di tab Kapasitas, dan slot hanya "Dipakai/Belum dipakai", tanpa nama sesi.

## Yang dijamin dan diuji (`backend/test/unit/saas.test.ts`, `tenantIsolation.test.ts`)
- Password pelanggan: HMAC dengan `PASSWORD_PEPPER`, lalu argon2id. Token e-mail disimpan sebagai hash SHA-256, sekali pakai, berbatas waktu.
- Registrasi, login, dan lupa password menjawab sama untuk e-mail yang ada maupun tidak.
- Reset password mengeluarkan semua perangkat user.
- Sesi tenant lain selalu 404. Super Admin punya cookie terpisah (`msb_adm`) yang tidak berlaku di API sesi, dan tidak ada route admin yang menyentuh sesi.
- Super Admin tidak bisa mengatur atau melihat password: reset dan undangan hanya mengirim link ke e-mail user.
- Audit log tanpa konten: user ditulis sebagai `user:<id>`, e-mail atau password yang salah ketik tidak disimpan.

## Belum ada (task list `docs/saas/task-list-saas.md`)
- MFA (TOTP/Passkey), batas percobaan login per akun, cek password bocor (HIBP).
- Login disimpan di memori (Redis belum); restart = semua logout.
- ID sesi masih global (1.4); RLS PostgreSQL (1.16) belum karena sesi masih di `sessions.json`.
- Isolasi runtime (container per sesi, enkripsi profil) = Tahap 2.
- Owner belum bisa mengundang anggota tenant sendiri (saat ini lewat Super Admin).
- Pembayaran (Midtrans/Xendit) untuk membeli slot sendiri: Tahap 4.5. Saat ini slot diberikan Super Admin.
- Multi-node (pool node high/medium/low): Tahap 5.1; sekarang semua paket berjalan di satu server.
