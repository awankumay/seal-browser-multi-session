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
