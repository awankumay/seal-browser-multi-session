import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AdminAuditEntry, AdminTenant, AdminUser, Role, UserStatus } from '@seal-msb/shared';
import type { Db, Queryable } from '../db/db.js';
import type { Logger } from '../logger.js';
import type { Mailer } from '../mail/mailer.js';
import type { Principal } from '../authz/policy.js';
import type { PasswordHasher } from './passwordHash.js';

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
  | { ok: true; principal: Principal; email: string; displayName: string }
  | { ok: false; reason: 'INVALID_CREDENTIALS' | 'EMAIL_NOT_VERIFIED' | 'ACCOUNT_SUSPENDED' };

export class AccountError extends Error {
  constructor(
    public readonly code: 'INVALID_TOKEN' | 'EMAIL_TAKEN' | 'NOT_FOUND' | 'INVALID',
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
  tenant_id: string | null;
  tenant_name: string | null;
  role: Role | null;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const USER_SELECT = `
  SELECT u.id, u.email, u.display_name, u.password_hash, u.status, u.email_verified_at, u.last_login_at, u.created_at,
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
    private readonly deps: { db: Db; hasher: PasswordHasher; mailer: Mailer; publicUrl: string; logger: Logger },
  ) {}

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
  async register(input: { email: string; password: string; displayName: string; tenantName: string }, ip: string): Promise<void> {
    const email = normalizeEmail(input.email);
    const existing = await this.findByEmail(email);
    if (existing) {
      await this.deps.mailer.send({
        to: email,
        subject: 'Akun Seal MSB sudah ada',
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
      subject: 'Verifikasi e-mail Seal MSB',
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
    if (!user || !ok) {
      // The attempted e-mail is not stored: people sometimes type a password into that field.
      await this.audit({ actorType: 'anonymous', action: 'auth.login', target: user ? `user:${user.id}` : null, ip, result: 'failed' });
      return { ok: false, reason: 'INVALID_CREDENTIALS' };
    }
    if (user.status === 'pending') return { ok: false, reason: 'EMAIL_NOT_VERIFIED' };
    if (user.status === 'suspended' || !user.tenant_id || !user.role) {
      await this.audit({ tenantId: user.tenant_id, actorType: 'user', actor: user.id, action: 'auth.login', target: `user:${user.id}`, ip, result: 'denied' });
      return { ok: false, reason: 'ACCOUNT_SUSPENDED' };
    }
    await this.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    await this.audit({ tenantId: user.tenant_id, actorType: 'user', actor: user.id, action: 'auth.login', target: `user:${user.id}`, ip });
    return {
      ok: true,
      email: user.email,
      displayName: user.display_name,
      principal: { tenantId: user.tenant_id, userId: user.id, role: user.role, operator: false },
    };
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
      subject: 'Reset password Seal MSB',
      text: `Halo ${user.display_name || user.email},\n\nBuka link ini untuk membuat password baru (berlaku 30 menit, sekali pakai):\n${this.link('/reset-password', token)}\n\nSetelah password diganti, semua perangkat yang sedang login akan keluar.\nJika Anda tidak meminta ini, abaikan e-mail ini; password lama tetap berlaku.`,
    });
  }

  /** Returns the user whose logins must now be ended. */
  async resetPassword(token: string, password: string, ip: string): Promise<string> {
    const passwordHash = await this.deps.hasher.hash(password);
    return this.db.tx(async (q) => {
      const userId = await this.consumeToken(q, token, 'reset_password');
      // A reset link proves control of the mailbox, so it also verifies the address.
      await q.query("UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()), status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE id = $1", [userId, passwordHash]);
      await this.audit({ actorType: 'user', actor: userId, action: 'auth.password_reset', target: `user:${userId}`, ip }, q);
      return userId;
    });
  }

  async acceptInvite(token: string, password: string, displayName: string, ip: string): Promise<void> {
    const passwordHash = await this.deps.hasher.hash(password);
    await this.db.tx(async (q) => {
      const userId = await this.consumeToken(q, token, 'invite');
      await q.query("UPDATE users SET password_hash = $2, display_name = $3, email_verified_at = now(), status = 'active' WHERE id = $1 AND status = 'pending'", [userId, passwordHash, displayName]);
      await this.audit({ actorType: 'user', actor: userId, action: 'auth.accept_invite', target: `user:${userId}`, ip }, q);
    });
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

  /** Creates a pending user (no password) and mails an invite link; the user sets the password. */
  async invite(input: { email: string; role: Role; tenantId?: string; tenantName?: string; displayName?: string }, actor: { name: string; ip: string }): Promise<AdminUser> {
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
      await this.audit({ tenantId, actorType: 'superadmin', actor: actor.name, action: 'admin.user_invited', target: `user:${userId}`, ip: actor.ip }, q);
      return this.issueToken(q, userId, 'invite');
    });
    await this.deps.mailer.send({
      to: email,
      subject: 'Undangan Seal MSB',
      text: `Anda diundang ke Seal MSB.\n\nBuka link ini untuk membuat password dan mengaktifkan akun (berlaku 72 jam):\n${this.link('/accept-invite', token)}\n\nJika Anda tidak mengharapkan undangan ini, abaikan e-mail ini.`,
    });
    return this.getUser(userId);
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
        subject: patch.status === 'suspended' ? 'Akun Seal MSB ditangguhkan' : 'Akun Seal MSB aktif kembali',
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
