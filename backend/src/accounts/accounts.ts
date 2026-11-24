import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AccountActivity, AccountProfile, AdminAuditEntry, AdminTenant, AdminUser, Role, TenantMember, UserStatus } from '@seal-msb/shared';
import { withTenant, type Db, type Queryable } from '../db/db.js';
import type { Logger } from '../logger.js';
import type { Mailer } from '../mail/mailer.js';
import type { Principal } from '../authz/policy.js';
import type { PasswordHasher } from './passwordHash.js';
import type { BreachChecker } from './breach.js';
import { SecretBox, generateRecoveryCodes, generateSecret, hashRecoveryCode, otpauthUri, verifyTotp } from './totp.js';

/** Audit actions shown to a user on their own Keamanan page. */
const ACTIVITY_ACTIONS = [
  'auth.login',
  'auth.passkey_login',
  'auth.locked',
  'auth.password_change',
  'auth.password_reset',
  'mfa.enable',
  'mfa.disable',
  'mfa.admin_reset',
  'mfa.recovery_code_used',
  'passkey.add',
  'passkey.remove',
  'auth.logins_revoked',
];

/** Failed logins (password or second factor) before an account is locked, and for how long. */
export const LOCK_AFTER_FAILURES = 10;
export const LOCK_MS = 15 * 60_000;

type TokenPurpose = 'verify_email' | 'reset_password' | 'invite';

const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  verify_email: 24 * 3600_000,
  reset_password: 30 * 60_000,
  invite: 72 * 3600_000,
};

export type ActorType = 'user' | 'superadmin' | 'system' | 'anonymous';

export interface AuditInput {
  tenantId?: string | null;
  actorType: ActorType;
  actor?: string | null;
  action: string;
  target?: string | null;
  ip?: string | null;
  result?: 'ok' | 'denied' | 'failed';
}

export type LoginResult =
  | { ok: true; principal: Principal; email: string; displayName: string; /** Password was right; a TOTP or recovery code must follow. */ mfaRequired: boolean }
  | { ok: false; reason: 'INVALID_CREDENTIALS' | 'EMAIL_NOT_VERIFIED' | 'ACCOUNT_SUSPENDED' | 'LOCKED' };

export class AccountError extends Error {
  constructor(
    public readonly code: 'INVALID_TOKEN' | 'EMAIL_TAKEN' | 'NOT_FOUND' | 'INVALID' | 'CONFLICT' | 'PASSWORD_BREACHED' | 'LOCKED',
    message: string,
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  status: UserStatus;
  email_verified_at: Date | string | null;
  last_login_at: Date | string | null;
  created_at: Date | string;
  password_changed_at: Date | string | null;
  failed_logins: number;
  locked_until: Date | string | null;
  totp_secret: string | null;
  totp_enabled_at: Date | string | null;
  totp_last_step: string | number | null;
  recovery_codes: string[] | string | null;
  tenant_id: string | null;
  tenant_name: string | null;
  role: Role | null;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const USER_SELECT = `
  SELECT u.id, u.email, u.display_name, u.password_hash, u.status, u.email_verified_at, u.last_login_at, u.created_at, u.password_changed_at,
         u.failed_logins, u.locked_until, u.totp_secret, u.totp_enabled_at, u.totp_last_step, u.recovery_codes,
         m.tenant_id, t.name AS tenant_name, m.role
    FROM users u
    LEFT JOIN memberships m ON m.user_id = u.id
    LEFT JOIN tenants t ON t.id = m.tenant_id`;

/**
 * Customer accounts (SaaS mode). Passwords are only ever set by the user themself:
 * registration, a reset link or an invite link. Nothing here lets an administrator
 * choose or read a password (docs/saas/plan-saas.md §4A).
 */
export class AccountService {
  constructor(
    private readonly deps: { db: Db; hasher: PasswordHasher; mailer: Mailer; publicUrl: string; logger: Logger; secrets: SecretBox; breach?: BreachChecker | null; now?: () => number },
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get db() {
    return this.deps.db;
  }

  async audit(e: AuditInput, q: Queryable = this.db): Promise<void> {
    await q.query('INSERT INTO audit_log(tenant_id, actor_type, actor, action, target, ip, result) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      e.tenantId ?? null,
      e.actorType,
      e.actor ?? null,
      e.action,
      e.target ?? null,
      e.ip ?? null,
      e.result ?? 'ok',
    ]);
  }

  private async issueToken(q: Queryable, userId: string, purpose: TokenPurpose): Promise<string> {
    // Older unused links of the same kind stop working: only the newest mail is valid.
    await q.query('UPDATE auth_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL', [userId, purpose]);
    const token = randomBytes(32).toString('base64url');
    await q.query('INSERT INTO auth_tokens(token_hash, purpose, user_id, expires_at) VALUES ($1,$2,$3,$4)', [
      hashToken(token),
      purpose,
      userId,
      new Date(Date.now() + TOKEN_TTL_MS[purpose]),
    ]);
    return token;
  }

  /** Single use: marks the token used and returns its user, or throws INVALID_TOKEN. */
  private async consumeToken(q: Queryable, token: string, purpose: TokenPurpose): Promise<string> {
    const rows = await q.query<{ user_id: string }>(
      'UPDATE auth_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id',
      [hashToken(token), purpose],
    );
    if (!rows[0]) throw new AccountError('INVALID_TOKEN', 'This link is invalid, already used or expired. Request a new one.');
    return rows[0].user_id;
  }

  private link(path: string, token: string): string {
    return `${this.deps.publicUrl}${path}?token=${encodeURIComponent(token)}`;
  }

  private async findByEmail(email: string, q: Queryable = this.db): Promise<UserRow | null> {
    return (await q.query<UserRow>(`${USER_SELECT} WHERE u.email = $1`, [normalizeEmail(email)]))[0] ?? null;
  }

  private async findById(id: string, q: Queryable = this.db): Promise<UserRow | null> {
    return (await q.query<UserRow>(`${USER_SELECT} WHERE u.id = $1`, [id]))[0] ?? null;
  }

  // ------------------------------------------------------------------ self service

  /**
   * New tenant with this user as owner. The answer is the same whether or not the e-mail is
   * taken (the owner of that address gets a mail instead), so registration cannot be used to
   * find out who has an account.
   */
  /** New passwords must not be in a known breach (checked before anything else, so it reveals nothing about accounts). */
  private async assertNotBreached(password: string): Promise<void> {
    if (this.deps.breach && (await this.deps.breach.isBreached(password))) {
      throw new AccountError('PASSWORD_BREACHED', 'Password ini pernah bocor di internet dan mudah ditebak. Pilih password lain.');
    }
  }

  async register(input: { email: string; password: string; displayName: string; tenantName: string }, ip: string): Promise<void> {
    await this.assertNotBreached(input.password);
    const email = normalizeEmail(input.email);
    const existing = await this.findByEmail(email);
    if (existing) {
      await this.deps.mailer.send({
        to: email,
        subject: 'Akun Guildbox sudah ada',
        text: `Ada yang mencoba mendaftar dengan e-mail ini, tetapi akunnya sudah ada.\n\nJika itu Anda dan lupa password, buka:\n${this.deps.publicUrl}/forgot-password\n\nJika bukan Anda, abaikan e-mail ini.`,
      });
      await this.audit({ actorType: 'anonymous', action: 'auth.register', target: `user:${existing.id}`, ip, result: 'denied' });
      return;
    }
    const passwordHash = await this.deps.hasher.hash(input.password);
    const userId = randomUUID();
    const tenantId = randomUUID();
    const token = await this.db.tx(async (q) => {
      await q.query('INSERT INTO tenants(id, name) VALUES ($1,$2)', [tenantId, input.tenantName]);
      await q.query("INSERT INTO users(id, email, display_name, password_hash, status) VALUES ($1,$2,$3,$4,'pending')", [userId, email, input.displayName, passwordHash]);
      await q.query("INSERT INTO memberships(tenant_id, user_id, role) VALUES ($1,$2,'owner')", [tenantId, userId]);
      await this.audit({ tenantId, actorType: 'anonymous', action: 'auth.register', target: `user:${userId}`, ip }, q);
      return this.issueToken(q, userId, 'verify_email');
    });
    await this.deps.mailer.send({
      to: email,
      subject: 'Verifikasi e-mail Guildbox',
      text: `Halo ${input.displayName},\n\nBuka link ini untuk mengaktifkan akun (berlaku 24 jam):\n${this.link('/verify-email', token)}\n\nJika Anda tidak mendaftar, abaikan e-mail ini.`,
    });
  }

  /** Returns the user's tenant (so a Trial slot can be given). */
  async verifyEmail(token: string, ip: string): Promise<{ userId: string; tenantId: string | null }> {
    return this.db.tx(async (q) => {
      const userId = await this.consumeToken(q, token, 'verify_email');
      await q.query("UPDATE users SET email_verified_at = now(), status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = $1", [userId]);
      await this.audit({ actorType: 'user', actor: userId, action: 'auth.verify_email', target: `user:${userId}`, ip }, q);
      const m = await q.query<{ tenant_id: string }>('SELECT tenant_id FROM memberships WHERE user_id = $1', [userId]);
      return { userId, tenantId: m[0]?.tenant_id ?? null };
    });
  }

  async login(emailInput: string, password: string, ip: string): Promise<LoginResult> {
    const user = await this.findByEmail(emailInput);
    // Always runs the KDF (against a dummy hash for unknown e-mails) so timing does not reveal accounts.
    const ok = await this.deps.hasher.verify(password, user?.password_hash);
    if (user && this.isLocked(user)) {
      // Even the right password waits out the lock: guessing cannot continue in the meantime.
      await this.audit({ tenantId: user.tenant_id, actorType: 'anonymous', action: 'auth.login', target: `user:${user.id}`, ip, result: 'denied' });
      return { ok: false, reason: 'LOCKED' };
    }
    if (!user || !ok) {
      // The attempted e-mail is not stored: people sometimes type a password into that field.
      await this.audit({ actorType: 'anonymous', action: 'auth.login', target: user ? `user:${user.id}` : null, ip, result: 'failed' });
      if (user) await this.recordFailure(user, ip);
      return { ok: false, reason: 'INVALID_CREDENTIALS' };
    }
    if (user.status === 'pending') return { ok: false, reason: 'EMAIL_NOT_VERIFIED' };
    if (user.status === 'suspended' || !user.tenant_id || !user.role) {
      await this.audit({ tenantId: user.tenant_id, actorType: 'user', actor: user.id, action: 'auth.login', target: `user:${user.id}`, ip, result: 'denied' });
      return { ok: false, reason: 'ACCOUNT_SUSPENDED' };
    }
    const mfaRequired = user.totp_enabled_at !== null;
    if (mfaRequired) await this.audit({ tenantId: user.tenant_id, actorType: 'user', actor: user.id, action: 'auth.login_password', target: `user:${user.id}`, ip });
    else await this.finishLogin(user.id, user.tenant_id, ip);
    return {
      ok: true,
      email: user.email,
      displayName: user.display_name,
      principal: { tenantId: user.tenant_id, userId: user.id, role: user.role, operator: false },
      mfaRequired,
    };
  }

  /**
   * Login with a passkey (already verified by the caller). A passkey proves possession and the
   * user's own unlock (fingerprint, face, PIN), so it replaces both the password and the code.
   * A lock from password guessing does not block it.
   */
  async passkeyLogin(userId: string, ip: string): Promise<LoginResult> {
    const user = await this.findById(userId);
    if (!user) return { ok: false, reason: 'INVALID_CREDENTIALS' };
    if (user.status === 'pending') return { ok: false, reason: 'EMAIL_NOT_VERIFIED' };
    if (user.status === 'suspended' || !user.tenant_id || !user.role) return { ok: false, reason: 'ACCOUNT_SUSPENDED' };
    await this.finishLogin(user.id, user.tenant_id, ip);
    await this.audit({ tenantId: user.tenant_id, actorType: 'user', actor: user.id, action: 'auth.passkey_login', target: `user:${user.id}`, ip });
    return { ok: true, email: user.email, displayName: user.display_name, principal: { tenantId: user.tenant_id, userId: user.id, role: user.role, operator: false }, mfaRequired: false };
  }

  /** Step-up for a user without 2FA: the password again. Wrong answers count toward the lock. */
  async confirmPassword(userId: string, password: string, ip: string): Promise<void> {
    const u = await this.findById(userId);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    if (this.isLocked(u)) throw new AccountError('LOCKED', 'Terlalu banyak percobaan. Coba lagi nanti.');
    if (!(await this.deps.hasher.verify(password, u.password_hash))) {
      await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'auth.step_up', target: `user:${userId}`, ip, result: 'failed' });
      await this.recordFailure(u, ip);
      throw new AccountError('INVALID', 'Password salah');
    }
    await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'auth.step_up', target: `user:${userId}`, ip });
  }

  async hasTotp(userId: string): Promise<boolean> {
    return (await this.findById(userId))?.totp_enabled_at != null;
  }

  /** Record a completed login (after the second factor when there is one). */
  async finishLogin(userId: string, tenantId: string | null, ip: string): Promise<void> {
    await this.db.query('UPDATE users SET last_login_at = now(), failed_logins = 0, locked_until = NULL WHERE id = $1', [userId]);
    await this.audit({ tenantId, actorType: 'user', actor: userId, action: 'auth.login', target: `user:${userId}`, ip });
  }

  private isLocked(user: UserRow): boolean {
    return user.locked_until !== null && new Date(user.locked_until).getTime() > this.now();
  }

  /** Count a wrong password or code; lock the account for LOCK_MS after LOCK_AFTER_FAILURES in a row. */
  private async recordFailure(user: UserRow, ip: string): Promise<void> {
    const rows = await this.db.query<{ failed_logins: number }>('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = $1 RETURNING failed_logins', [user.id]);
    if ((rows[0]?.failed_logins ?? 0) < LOCK_AFTER_FAILURES) return;
    await this.db.query('UPDATE users SET failed_logins = 0, locked_until = $2 WHERE id = $1', [user.id, new Date(this.now() + LOCK_MS).toISOString()]);
    await this.audit({ tenantId: user.tenant_id, actorType: 'system', action: 'auth.locked', target: `user:${user.id}`, ip });
    await this.deps.mailer
      .send({
        to: user.email,
        subject: 'Login Guildbox dikunci sementara',
        text: `Halo ${user.display_name || user.email},\n\nAda ${LOCK_AFTER_FAILURES} percobaan login yang salah ke akun Anda, jadi login dikunci ${LOCK_MS / 60_000} menit.\nJika itu bukan Anda, ganti password lewat "Lupa password" setelah kunci berakhir, dan aktifkan verifikasi 2 langkah.`,
      })
      .catch((err: Error) => this.deps.logger.warn({ err: err.message }, 'lock notice not sent'));
  }

  // ------------------------------------------------------------------ two-step verification (TOTP)

  async mfaStatus(userId: string): Promise<{ enabled: boolean; recoveryCodesLeft: number }> {
    const u = await this.findById(userId);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    return { enabled: u.totp_enabled_at !== null, recoveryCodesLeft: u.totp_enabled_at ? this.recoveryHashes(u).length : 0 };
  }

  /** Start enrolment: a new secret, stored encrypted and inactive until a code from it is confirmed. */
  async mfaSetup(userId: string, ip: string): Promise<{ secret: string; uri: string }> {
    const u = await this.findById(userId);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    if (u.totp_enabled_at) throw new AccountError('CONFLICT', 'Verifikasi 2 langkah sudah aktif');
    const secret = generateSecret();
    await this.db.query('UPDATE users SET totp_secret = $2, totp_last_step = NULL WHERE id = $1', [userId, this.deps.secrets.seal(secret)]);
    await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'mfa.setup', target: `user:${userId}`, ip });
    return { secret, uri: otpauthUri('Guildbox', u.email, secret) };
  }

  /** Confirm enrolment with a code from the app; returns the recovery codes (shown once). */
  async mfaEnable(userId: string, code: string, ip: string): Promise<string[]> {
    const u = await this.findById(userId);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    if (u.totp_enabled_at) throw new AccountError('CONFLICT', 'Verifikasi 2 langkah sudah aktif');
    if (!u.totp_secret) throw new AccountError('INVALID', 'Mulai pengaturan dulu');
    const step = verifyTotp(this.deps.secrets.open(u.totp_secret), code.trim(), this.now(), null);
    if (step === null) throw new AccountError('INVALID', 'Kode salah atau sudah kedaluwarsa');
    const codes = generateRecoveryCodes();
    await this.db.tx(async (q) => {
      await q.query('UPDATE users SET totp_enabled_at = now(), totp_last_step = $2, recovery_codes = $3 WHERE id = $1', [userId, step, JSON.stringify(codes.map(hashRecoveryCode))]);
      await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'mfa.enable', target: `user:${userId}`, ip }, q);
    });
    return codes;
  }

  /**
   * Check a TOTP code or a recovery code (used up on success). Wrong codes count toward
   * the account lock like wrong passwords.
   */
  async mfaVerify(userId: string, code: string, ip: string): Promise<'ok' | 'invalid' | 'locked'> {
    const u = await this.findById(userId);
    if (!u || !u.totp_enabled_at || !u.totp_secret) return 'invalid';
    if (this.isLocked(u)) return 'locked';
    const c = code.trim();
    if (/^\d{6}$/.test(c)) {
      const last = u.totp_last_step === null ? null : Number(u.totp_last_step);
      const step = verifyTotp(this.deps.secrets.open(u.totp_secret), c, this.now(), last);
      // The step only moves forward, so the same code cannot be replayed even by two requests at once.
      if (step !== null && (await this.db.query('UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id', [userId, step])).length) return 'ok';
    } else {
      const h = hashRecoveryCode(c);
      const left = this.recoveryHashes(u);
      if (left.includes(h)) {
        const rest = left.filter((x) => x !== h);
        const done = await this.db.query('UPDATE users SET recovery_codes = $2 WHERE id = $1 AND recovery_codes::text = $3::jsonb::text RETURNING id', [userId, JSON.stringify(rest), JSON.stringify(left)]);
        if (done.length) {
          await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'mfa.recovery_code_used', target: `user:${userId}`, ip });
          return 'ok';
        }
      }
    }
    await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'mfa.verify', target: `user:${userId}`, ip, result: 'failed' });
    await this.recordFailure(u, ip);
    return 'invalid';
  }

  async mfaDisable(userId: string, code: string, ip: string): Promise<void> {
    const r = await this.mfaVerify(userId, code, ip);
    if (r === 'locked') throw new AccountError('INVALID', 'Terlalu banyak percobaan. Coba lagi nanti.');
    if (r !== 'ok') throw new AccountError('INVALID', 'Kode salah');
    await this.clearMfa(userId);
    await this.audit({ actorType: 'user', actor: userId, action: 'mfa.disable', target: `user:${userId}`, ip });
  }

  /** Super Admin: remove a lost second factor. The user is told by e-mail; codes are never shown to the admin. */
  async adminResetMfa(id: string, actor: { name: string; ip: string }): Promise<void> {
    const u = await this.findById(id);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    await this.clearMfa(id);
    await this.audit({ tenantId: u.tenant_id, actorType: 'superadmin', actor: actor.name, action: 'mfa.admin_reset', target: `user:${id}`, ip: actor.ip });
    await this.deps.mailer.send({
      to: u.email,
      subject: 'Verifikasi 2 langkah Guildbox dimatikan',
      text: `Halo ${u.display_name || u.email},\n\nAdministrator mematikan verifikasi 2 langkah di akun Anda atas permintaan pemulihan akses.\nLogin lalu aktifkan lagi di menu Keamanan akun. Jika Anda tidak memintanya, segera ganti password dan hubungi kami.`,
    });
  }

  private async clearMfa(userId: string): Promise<void> {
    await this.db.query('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = NULL WHERE id = $1', [userId]);
  }

  private recoveryHashes(u: UserRow): string[] {
    if (!u.recovery_codes) return [];
    return (typeof u.recovery_codes === 'string' ? JSON.parse(u.recovery_codes) : u.recovery_codes) as string[];
  }

  /** Same answer whether or not the account exists. */
  async forgotPassword(emailInput: string, ip: string): Promise<void> {
    const user = await this.findByEmail(emailInput);
    if (!user || user.status === 'suspended') {
      await this.audit({ actorType: 'anonymous', action: 'auth.forgot_password', target: user ? `user:${user.id}` : null, ip, result: 'denied' });
      return;
    }
    await this.sendReset(user, { actorType: 'anonymous', ip });
  }

  private async sendReset(user: UserRow, by: { actorType: ActorType; actor?: string; ip: string }): Promise<void> {
    const token = await this.db.tx(async (q) => {
      await this.audit({ tenantId: user.tenant_id, actorType: by.actorType, actor: by.actor, action: 'auth.reset_link_sent', target: `user:${user.id}`, ip: by.ip }, q);
      return this.issueToken(q, user.id, 'reset_password');
    });
    await this.deps.mailer.send({
      to: user.email,
      subject: 'Reset password Guildbox',
      text: `Halo ${user.display_name || user.email},\n\nBuka link ini untuk membuat password baru (berlaku 30 menit, sekali pakai):\n${this.link('/reset-password', token)}\n\nSetelah password diganti, semua perangkat yang sedang login akan keluar.\nJika Anda tidak meminta ini, abaikan e-mail ini; password lama tetap berlaku.`,
    });
  }

  /** Returns the user whose logins must now be ended. */
  async resetPassword(token: string, password: string, ip: string): Promise<string> {
    await this.assertNotBreached(password);
    const passwordHash = await this.deps.hasher.hash(password);
    return this.db.tx(async (q) => {
      const userId = await this.consumeToken(q, token, 'reset_password');
      // A reset link proves control of the mailbox, so it also verifies the address.
      await q.query("UPDATE users SET password_hash = $2, password_changed_at = now(), email_verified_at = COALESCE(email_verified_at, now()), status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = $1", [userId, passwordHash]);
      await this.audit({ actorType: 'user', actor: userId, action: 'auth.password_reset', target: `user:${userId}`, ip }, q);
      return userId;
    });
  }

  async acceptInvite(token: string, password: string, displayName: string, ip: string): Promise<void> {
    await this.assertNotBreached(password);
    const passwordHash = await this.deps.hasher.hash(password);
    await this.db.tx(async (q) => {
      const userId = await this.consumeToken(q, token, 'invite');
      await q.query("UPDATE users SET password_hash = $2, display_name = $3, email_verified_at = now(), status = 'active' WHERE id = $1 AND status = 'pending'", [userId, passwordHash, displayName]);
      await this.audit({ actorType: 'user', actor: userId, action: 'auth.accept_invite', target: `user:${userId}`, ip }, q);
    });
  }

  // ------------------------------------------------------------------ own account pages

  async profile(userId: string): Promise<AccountProfile> {
    const u = await this.findById(userId);
    if (!u || !u.tenant_id || !u.role) throw new AccountError('NOT_FOUND', 'User not found');
    const tenantId = u.tenant_id;
    const members = await withTenant(this.db, tenantId, (q) => q.query<{ n: string | number }>('SELECT count(*) AS n FROM memberships WHERE tenant_id = $1', [tenantId]));
    return {
      email: u.email,
      displayName: u.display_name,
      tenantName: u.tenant_name ?? '',
      role: u.role,
      createdAt: iso(u.created_at)!,
      passwordChangedAt: iso(u.password_changed_at),
      memberCount: Number(members[0]?.n ?? 0),
    };
  }

  async updateDisplayName(userId: string, tenantId: string, displayName: string, ip: string): Promise<void> {
    await this.db.query('UPDATE users SET display_name = $2 WHERE id = $1', [userId, displayName]);
    await this.audit({ tenantId, actorType: 'user', actor: userId, action: 'account.profile_update', target: `user:${userId}`, ip });
  }

  /** Owner only (route policy member.manage). */
  async renameTenant(tenantId: string, name: string, actor: { userId: string; ip: string }): Promise<void> {
    await withTenant(this.db, tenantId, async (q) => {
      const r = await q.query('UPDATE tenants SET name = $2 WHERE id = $1 RETURNING id', [tenantId, name]);
      if (!r.length) throw new AccountError('NOT_FOUND', 'Tenant not found');
      await this.audit({ tenantId, actorType: 'user', actor: actor.userId, action: 'tenant.rename', target: `tenant:${tenantId}`, ip: actor.ip }, q);
    });
  }

  /**
   * Change the password while logged in. The current password is asked again (a wrong one counts
   * toward the lock), the new one must not be breached, and the owner gets a notice by e-mail.
   * The caller ends the user's other logins.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string, ip: string): Promise<void> {
    const u = await this.findById(userId);
    if (!u) throw new AccountError('NOT_FOUND', 'User not found');
    if (this.isLocked(u)) throw new AccountError('LOCKED', 'Terlalu banyak percobaan. Coba lagi nanti.');
    if (!(await this.deps.hasher.verify(currentPassword, u.password_hash))) {
      await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'auth.password_change', target: `user:${userId}`, ip, result: 'failed' });
      await this.recordFailure(u, ip);
      throw new AccountError('INVALID', 'Password saat ini salah');
    }
    if (currentPassword === newPassword) throw new AccountError('INVALID', 'Password baru harus berbeda dari yang lama');
    await this.assertNotBreached(newPassword);
    const passwordHash = await this.deps.hasher.hash(newPassword);
    await this.db.query('UPDATE users SET password_hash = $2, password_changed_at = now(), failed_logins = 0 WHERE id = $1', [userId, passwordHash]);
    await this.audit({ tenantId: u.tenant_id, actorType: 'user', actor: userId, action: 'auth.password_change', target: `user:${userId}`, ip });
    await this.deps.mailer
      .send({
        to: u.email,
        subject: 'Password Guildbox diubah',
        text: `Halo ${u.display_name || u.email},\n\nPassword akun Anda baru saja diubah, dan perangkat lain sudah dikeluarkan.\nJika itu bukan Anda, segera buka ${this.deps.publicUrl}/forgot-password untuk mengatur ulang password.`,
      })
      .catch((err: Error) => this.deps.logger.warn({ err: err.message }, 'password change notice not sent'));
  }

  /** The last security events on the user's own account (no IPs: the page only says what happened and when). */
  async activity(userId: string, limit = 10): Promise<AccountActivity[]> {
    const rows = await this.db.query<{ at: Date | string; action: string; result: AccountActivity['result'] }>(
      `SELECT at, action, result FROM audit_log WHERE target = $1 AND action = ANY($2) ORDER BY id DESC LIMIT $3`,
      [`user:${userId}`, ACTIVITY_ACTIONS, limit],
    );
    return rows.map((r) => ({ at: iso(r.at)!, action: r.action, result: r.result }));
  }

  // ------------------------------------------------------------------ Super Admin

  async listUsers(search?: string): Promise<AdminUser[]> {
    const rows = search
      ? await this.db.query<UserRow>(`${USER_SELECT} WHERE u.email LIKE $1 OR lower(u.display_name) LIKE $1 OR lower(t.name) LIKE $1 ORDER BY u.created_at DESC LIMIT 500`, [`%${search.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`])
      : await this.db.query<UserRow>(`${USER_SELECT} ORDER BY u.created_at DESC LIMIT 500`);
    return rows.map((r) => this.toAdminUser(r));
  }

  async getUser(id: string): Promise<AdminUser> {
    const r = await this.findById(id);
    if (!r) throw new AccountError('NOT_FOUND', 'User not found');
    return this.toAdminUser(r);
  }

  private toAdminUser(r: UserRow): AdminUser {
    return {
      id: r.id,
      email: r.email,
      displayName: r.display_name,
      status: r.status,
      emailVerified: r.email_verified_at !== null,
      mfaEnabled: r.totp_enabled_at !== null,
      lockedUntil: r.locked_until && new Date(r.locked_until).getTime() > this.now() ? iso(r.locked_until) : null,
      tenantId: r.tenant_id,
      tenantName: r.tenant_name,
      role: r.role,
      createdAt: iso(r.created_at)!,
      lastLoginAt: iso(r.last_login_at),
    };
  }

  async listTenants(): Promise<Omit<AdminTenant, 'sessionCount' | 'activeSlots'>[]> {
    const rows = await this.db.query<{ id: string; name: string; status: string; created_at: Date | string; members: string | number }>(
      'SELECT t.id, t.name, t.status, t.created_at, count(m.user_id) AS members FROM tenants t LEFT JOIN memberships m ON m.tenant_id = t.id GROUP BY t.id ORDER BY t.created_at DESC',
    );
    return rows.map((r) => ({ id: r.id, name: r.name, status: r.status as AdminTenant['status'], createdAt: iso(r.created_at)!, memberCount: Number(r.members) }));
  }

  /**
   * Creates a pending user (no password) and mails an invite link; the user sets the password.
   * The actor is the Super Admin, or a tenant owner inviting into their own tenant (type 'user').
   */
  async invite(input: { email: string; role: Role; tenantId?: string; tenantName?: string; displayName?: string }, actor: { name: string; ip: string; type?: 'superadmin' | 'user' }): Promise<AdminUser> {
    const email = normalizeEmail(input.email);
    if (await this.findByEmail(email)) throw new AccountError('EMAIL_TAKEN', 'A user with this e-mail already exists');
    if (!input.tenantId && !input.tenantName) throw new AccountError('INVALID', 'Choose an existing tenant or name a new one');
    const userId = randomUUID();
    const token = await this.db.tx(async (q) => {
      let tenantId = input.tenantId;
      if (tenantId) {
        if (!(await q.query('SELECT 1 FROM tenants WHERE id = $1', [tenantId]))[0]) throw new AccountError('NOT_FOUND', 'Tenant not found');
      } else {
        tenantId = randomUUID();
        await q.query('INSERT INTO tenants(id, name) VALUES ($1,$2)', [tenantId, input.tenantName]);
      }
      await q.query("INSERT INTO users(id, email, display_name, status) VALUES ($1,$2,$3,'pending')", [userId, email, input.displayName ?? '']);
      await q.query('INSERT INTO memberships(tenant_id, user_id, role) VALUES ($1,$2,$3)', [tenantId, userId, input.role]);
      const byOwner = actor.type === 'user';
      await this.audit({ tenantId, actorType: byOwner ? 'user' : 'superadmin', actor: actor.name, action: byOwner ? 'member.invited' : 'admin.user_invited', target: `user:${userId}`, ip: actor.ip }, q);
      return this.issueToken(q, userId, 'invite');
    });
    await this.mailInvite(email, token);
    return this.getUser(userId);
  }

  private async mailInvite(email: string, token: string): Promise<void> {
    await this.deps.mailer.send({
      to: email,
      subject: 'Undangan Guildbox',
      text: `Anda diundang ke Guildbox.\n\nBuka link ini untuk membuat password dan mengaktifkan akun (berlaku 72 jam):\n${this.link('/accept-invite', token)}\n\nJika Anda tidak mengharapkan undangan ini, abaikan e-mail ini.`,
    });
  }

  /** New invite link for a user who has not accepted yet; the old link stops working. `tenantId` limits it to an owner's own tenant. */
  async resendInvite(userId: string, actor: { name: string; ip: string; type?: 'superadmin' | 'user' }, tenantId?: string): Promise<void> {
    const user = await this.findById(userId);
    if (!user || (tenantId && user.tenant_id !== tenantId)) throw new AccountError('NOT_FOUND', 'User not found');
    if (user.status !== 'pending') throw new AccountError('INVALID', 'Undangan hanya bisa dikirim ulang ke pengguna yang belum aktif');
    const token = await this.db.tx(async (q) => {
      await this.audit({ tenantId: user.tenant_id, actorType: actor.type === 'user' ? 'user' : 'superadmin', actor: actor.name, action: 'invite.resent', target: `user:${userId}`, ip: actor.ip }, q);
      return this.issueToken(q, userId, 'invite');
    });
    await this.mailInvite(user.email, token);
  }

  // ------------------------------------------------------------------ Tenant owner: members

  async listMembers(tenantId: string, selfId: string): Promise<TenantMember[]> {
    const rows = await withTenant(this.db, tenantId, (q) => q.query<UserRow>(`${USER_SELECT} WHERE m.tenant_id = $1 ORDER BY u.created_at`, [tenantId]));
    return rows.map((r) => ({ id: r.id, email: r.email, displayName: r.display_name, role: r.role!, status: r.status, lastLoginAt: iso(r.last_login_at), self: r.id === selfId }));
  }

  private async memberOf(tenantId: string, userId: string, selfId: string): Promise<UserRow> {
    const user = await this.findById(userId);
    // Someone in another tenant looks exactly like nobody.
    if (!user || user.tenant_id !== tenantId) throw new AccountError('NOT_FOUND', 'Anggota tidak ditemukan');
    if (user.id === selfId) throw new AccountError('INVALID', 'Anda tidak bisa mengubah atau menghapus akun Anda sendiri di sini');
    return user;
  }

  async setMemberRole(tenantId: string, userId: string, role: Role, actor: { userId: string; ip: string }): Promise<void> {
    await this.memberOf(tenantId, userId, actor.userId);
    await this.db.tx(async (q) => {
      await q.query('UPDATE memberships SET role = $3 WHERE tenant_id = $1 AND user_id = $2', [tenantId, userId, role]);
      await this.audit({ tenantId, actorType: 'user', actor: actor.userId, action: 'member.role_changed', target: `user:${userId}`, ip: actor.ip }, q);
    });
  }

  /** Removes the member's account; the caller logs it out everywhere. The tenant's sessions stay with the tenant. */
  async removeMember(tenantId: string, userId: string, actor: { userId: string; ip: string }): Promise<void> {
    const user = await this.memberOf(tenantId, userId, actor.userId);
    await this.db.tx(async (q) => {
      await this.audit({ tenantId, actorType: 'user', actor: actor.userId, action: 'member.removed', target: `user:${userId}`, ip: actor.ip }, q);
      await q.query('DELETE FROM users WHERE id = $1', [userId]);
    });
    if (user.status !== 'pending') await this.deps.mailer.send({ to: user.email, subject: 'Akses Guildbox dicabut', text: 'Pemilik tenant menghapus akun Anda dari tenantnya. Anda tidak bisa login lagi dengan akun ini.' });
  }

  async updateUser(id: string, patch: { displayName?: string; status?: 'active' | 'suspended' }, actor: { name: string; ip: string }): Promise<AdminUser> {
    const before = await this.findById(id);
    if (!before) throw new AccountError('NOT_FOUND', 'User not found');
    if (patch.status === 'active' && before.status === 'pending') throw new AccountError('INVALID', 'A pending user becomes active by confirming their e-mail or invite');
    await this.db.tx(async (q) => {
      if (patch.displayName !== undefined) await q.query('UPDATE users SET display_name = $2 WHERE id = $1', [id, patch.displayName]);
      if (patch.status !== undefined && patch.status !== before.status) await q.query('UPDATE users SET status = $2 WHERE id = $1', [id, patch.status]);
      await this.audit({ tenantId: before.tenant_id, actorType: 'superadmin', actor: actor.name, action: patch.status && patch.status !== before.status ? `admin.user_${patch.status === 'suspended' ? 'suspended' : 'reactivated'}` : 'admin.user_updated', target: `user:${id}`, ip: actor.ip }, q);
    });
    if (patch.status && patch.status !== before.status) {
      await this.deps.mailer.send({
        to: before.email,
        subject: patch.status === 'suspended' ? 'Akun Guildbox ditangguhkan' : 'Akun Guildbox aktif kembali',
        text: patch.status === 'suspended' ? 'Akun Anda ditangguhkan oleh administrator. Semua sesi browser Anda dihentikan. Hubungi kami jika ini keliru.' : 'Akun Anda sudah aktif kembali. Anda bisa login lagi.',
      });
    }
    return this.getUser(id);
  }

  /** Mails a reset link to the user's own address. The administrator never sees or sets a password. */
  async adminSendReset(id: string, actor: { name: string; ip: string }): Promise<void> {
    const user = await this.findById(id);
    if (!user) throw new AccountError('NOT_FOUND', 'User not found');
    if (user.status !== 'active') throw new AccountError('INVALID', 'Only active users can receive a reset link');
    await this.sendReset(user, { actorType: 'superadmin', actor: actor.name, ip: actor.ip });
  }

  async listAudit(limit: number, beforeId?: number): Promise<AdminAuditEntry[]> {
    const rows = await this.db.query<{ id: string | number; at: Date | string; tenant_id: string | null; actor_type: string; actor: string | null; action: string; target: string | null; ip: string | null; result: string }>(
      beforeId ? 'SELECT * FROM audit_log WHERE id < $2 ORDER BY id DESC LIMIT $1' : 'SELECT * FROM audit_log ORDER BY id DESC LIMIT $1',
      beforeId ? [limit, beforeId] : [limit],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      at: iso(r.at)!,
      tenantId: r.tenant_id,
      actorType: r.actor_type as AdminAuditEntry['actorType'],
      actor: r.actor,
      action: r.action,
      target: r.target,
      ip: r.ip,
      result: r.result as AdminAuditEntry['result'],
    }));
  }
}
