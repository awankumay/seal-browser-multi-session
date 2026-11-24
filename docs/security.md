# Security

## Threat model (short)
The dashboard gives full control over browsers that are logged in to game accounts. The
main risks are: someone reaching the dashboard or a VNC stream without authorization,
one viewer reaching another session, leaked secrets/profiles, and the server being used
to run arbitrary code. The design keeps every control surface behind one authenticated
HTTPS entry point.

## Controls implemented

| Requirement | Implementation |
|---|---|
| Admin authentication | Single admin (`ADMIN_USERNAME`), password verified against `ADMIN_PASSWORD_HASH` |
| Password hashing | scrypt (N=2^17, r=8, p=1, 16-byte salt, 64-byte key), constant-time compare; KDF always runs to avoid username probing |
| Session cookie | Random 256-bit ID, HMAC-signed, `HttpOnly`, `SameSite=Strict`, `Secure` + `__Host-` prefix when `COOKIE_SECURE=true` (required in production); server-side store with TTL; logout destroys it. SaaS: logins persist in PostgreSQL (`login_sessions`) keyed by the SHA-256 of the cookie token, so restarts keep users logged in and a database dump holds no usable cookie |
| Account lockout & MFA (SaaS) | 10 failed logins lock an account for 15 min and e-mail the owner. Optional TOTP (RFC 6238, ±1 step, no code reuse) with 10 hashed recovery codes; the secret is AES-256-GCM encrypted with a key derived from `PASSWORD_PEPPER`. A login challenge lasts 5 min / 5 tries. The Super Admin can only see and reset MFA status |
| Breached passwords, step-up, passkeys (SaaS) | New passwords are checked against Have I Been Pwned with k-anonymity (fail-open). Sensitive actions (delete a session/profile, manage members, add 2FA or a passkey) require a password, TOTP or passkey check within `STEP_UP_MINUTES`; with 2FA on, the password alone is not accepted. Passkeys (WebAuthn, user verification required, RP ID = `PUBLIC_URL` host) replace password and code; only public keys are stored |
| CSRF | Per-login token required in `X-CSRF-Token` on every non-GET API call, plus `Origin` must match `Host` |
| Rate limiting | Login: `LOGIN_RATE_LIMIT_MAX` per `LOGIN_RATE_LIMIT_WINDOW_MINUTES` per IP (app) + Nginx `limit_req`; all API: `API_RATE_LIMIT_PER_MINUTE` |
| Request validation | Zod `.strict()` schemas for bodies, params and queries; session IDs `^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`; 16 KiB body limit; start/navigate URLs restricted to `ALLOWED_START_ORIGINS` |
| Security headers | Helmet: strict CSP (`default-src 'self'`, `frame-ancestors 'none'`), HSTS (when secure), `nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP |
| Route authorization | Every `/api` route declares one action in `config.policy` (`backend/src/authz/policy.ts`); a route without one, or a `/api/sessions/:id` route whose action would skip the ownership check, makes the server refuse to start. One auth hook checks login, CSRF, **tenant ownership** (another tenant's session answers 404, same as a missing one) and then the role (`owner` / `player` / `viewer`). `/api/system/*` and host CPU in stream stats are for operators only. Single-admin mode: the admin owns tenant `default` and is the operator |
| SaaS packages | A session runs in one of its tenant's package slots; another tenant's slot id answers 404 like a missing one. Capacity refusals (409 `CAPACITY`) never name other tenants or sessions. The Super Admin grants and revokes slots and sees capacity as numbers only: admin slot listings say "in use", never which session (`docs/saas/dev-saas.md`) |
| Tenant data in PostgreSQL | Row-level security (migration 6, `FORCE`) on `tenants`, `memberships`, `slots`, `voucher_claims` and `audit_log`. Customer-facing queries run in `withTenant()`, which sets `app.tenant_id` for that transaction only, so a query that forgets its tenant filter still sees and writes only that tenant's rows. System work runs without a tenant and sees all rows. The app's database role must not be a superuser or have `BYPASSRLS` (warned at startup). In SaaS mode session ids are random and made by the server, so they never collide or reveal another tenant's sessions |
| Profile keys and pod users | Sealed profiles: each profile's data key is wrapped per tenant, either by a key derived from `PROFILE_MASTER_KEY` (HKDF, tenant id authenticated) or by Vault/OpenBao Transit with a derived key per tenant (`PROFILE_KMS=vault`; the node token can only encrypt/decrypt, the Super Admin has none). `SESSION_TENANT_UID_BASE` gives every tenant its own host UID/GID for its pods and files |
| Session containers | With `SESSION_RUNTIME=container` each session runs in its own pod: non-root user, no capabilities, `no-new-privileges`, read-only root, own network/IPC namespaces, package CPU/memory/pids limits, and only its own profile and runtime directory mounted. Chromium managed policy turns off the password manager, autofill, sync, sign-in and downloads. The X server listens on no TCP or abstract socket (`deploy/session/`) |
| Session egress and profiles | With `SESSION_EGRESS_PROXY` pods sit on an internal network and reach only allowlisted domains through `deploy/egress` (no literal IPs, no private/loopback/metadata answers, only hosts are logged). With `PROFILE_MASTER_KEY` profiles are sealed at rest (AES-256-GCM, random key per profile wrapped by the master key) and are plaintext only in the tmpfs runtime directory while running |
| Viewer authorization | WebSocket upgrade requires dashboard cookie + matching Origin + single-use, 60 s ticket bound to that session, that login **and** that login's tenant and user. Ownership and the `session.view` permission are checked again at connect time. Logout closes that login's viewers and revokes its tickets |
| Session-to-session isolation | One X server, VNC socket, Chromium process and profile directory per session; a ticket for A cannot open B |
| VNC not exposed | `x11vnc -rfbport 0 -unixsock` in a 0700 directory owned by the service user; socket 0600 |
| X not exposed | `Xvfb -nolisten tcp -auth <cookie file>`; fresh cookie on every start |
| Manual browser mode | Plain Chromium with no debugging pipe or port at all; the backend only spawns and signals the process |
| CDP not exposed | Playwright uses `--remote-debugging-pipe`; `--remote-debugging-port/address` are stripped from `CHROMIUM_EXTRA_ARGS` |
| Backend not exposed | Binds `127.0.0.1:8080`; Nginx/Cloudflare is the only public entry |
| Non-root | Standalone: system user `sealmsb` (nologin). Container: `pwuser`. A warning is logged if started as root |
| Least privilege | systemd: `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `ReadWritePaths` only data/log dirs, `UMask=0077`. Container: `cap_drop: ALL`, `no-new-privileges` |
| Chromium sandbox | Enabled in standalone mode (AppArmor profile `deploy/apparmor/seal-msb-chromium` for Ubuntu 24.04 userns restriction). Disabled by default in containers (see below) |
| Secrets | Only in the env file (`/etc/seal-msb/seal-msb.env`, 0640 root:sealmsb, or `.env` 0600). Never sent to the browser; `/api/settings` is an allow-listed view |
| Logging hygiene | Pino redaction for auth headers/cookies/passwords/tokens; URLs logged as origin+path only (no query/fragment); WebSocket tickets excluded from Nginx access log; no screen, keystroke or page content logging |
| Git hygiene | `.gitignore` excludes `.env*`, `data/*`, `logs/*`, backups, keys |
| File permissions | Profiles 0700, state 0600, runtime dir 0700, backups 0600 |

## Firewall

Standalone with Nginx (set by `scripts/setup.sh`, never disables ufw):

| Port | Rule |
|---|---|
| 22/tcp | allow (OpenSSH) |
| 80/tcp | allow (redirect + ACME) |
| 443/tcp | allow, or only from `--allow-cidr` networks |
| 8080, 59xx, 60xx, 9222 | **not opened** (nothing listens publicly on them anyway) |

With Cloudflare Tunnel only: 22 inbound (or none if you use Cloudflare for SSH too);
remove 80/443. Docker publishes on `127.0.0.1` only, so Docker's iptables rules do not
bypass ufw for the app port.

Verify with `sudo scripts/diagnose.sh` (section "Listening ports").

## Restricting network access (recommended)
1. **VPN**: install WireGuard or Tailscale, then `sudo scripts/setup.sh --allow-cidr 100.64.0.0/10`
   (Tailscale) or your WireGuard subnet. Nginx denies everyone else and ufw opens 443
   only to that range.
2. **Cloudflare Access**: with the tunnel, add an Access application for the hostname
   (email OTP / SSO). Unauthenticated users never reach the login page.
3. Keep `MAX_SESSIONS` and the admin password strong (≥ 12 chars, unique).

## Container sandbox trade-off
Docker/Podman's default seccomp/AppArmor profiles block the user namespaces Chromium's
sandbox needs, so the compose file sets `CHROMIUM_SANDBOX=false`. The container (non-root,
no capabilities, no-new-privileges, no host mounts besides the data volume) is the
isolation boundary. If you need the Chromium sandbox inside a container, run with a
seccomp profile that allows `clone`/`unshare` of user namespaces and set
`CONTAINER_CHROMIUM_SANDBOX=true`; this was **not tested**.

## Automation policy
Manual login and manual gameplay are the intended use. The project contains no cheats,
exploit code, anti-cheat/CAPTCHA/authentication bypasses or gameplay bots, and none
should be added. Diagnostic routines are disabled by default and never interact with
the game UI. Chromium keeps Playwright's `--enable-automation` flag (the
"controlled by automated test software" bar and `navigator.webdriver=true`) so the
browser does not hide that it is automation-capable; the game operator can see it.

**Viewer macros (record & replay).** Decided by the project owner on 2026-11-16, without
a permission from the game operator; the owner accepts the risk under the game's
rules. The viewer can record the key and mouse events it sends to one session and play
the recording back. The limits are part of the design and are enforced when stored
macros are loaded:

- one press plays a recording **once**; there is no loop, repeat count, timer or schedule;
- it goes only to the session open in the viewer, never to several sessions;
- recordings are capped (3000 events, 2 minutes) and stored only in that browser;
- playback can be stopped at any time and releases every key and button it held.

Anything beyond that (looping, auto-click, unattended or scheduled play, input to all
sessions) is still out of scope. Only add it if the game operator has explicitly
permitted it.

## Backups
Backups contain login cookies: anyone with the archive can impersonate the logged-in
accounts. Archives are 0600 in `/var/backups/seal-msb`; copy them off-host only
encrypted (e.g. `gpg -c` or `age`).
