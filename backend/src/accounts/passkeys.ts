import { randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Passkey } from '@seal-msb/shared';
import type { Db } from '../db/db.js';
import type { AccountService } from './accounts.js';
import { AccountError } from './accounts.js';

interface CredRow {
  id: string;
  user_id: string;
  public_key: string;
  counter: string | number;
  transports: string[] | string | null;
  name: string;
  created_at: Date | string;
  last_used_at: Date | string | null;
}

interface Pending {
  challenge: string;
  /** Registration and step-up are bound to one user; passwordless login is not (the passkey names the user). */
  userId: string | null;
  expiresAt: number;
}

const CHALLENGE_MS = 5 * 60_000;
const MAX_PENDING = 10_000;
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
const transportsOf = (r: CredRow) => (r.transports ? ((typeof r.transports === 'string' ? JSON.parse(r.transports) : r.transports) as AuthenticatorTransport[]) : undefined);

/**
 * Passkeys (WebAuthn). The server keeps only each credential's public key and signature
 * counter. User verification (fingerprint, face or device PIN) is always required, so a
 * passkey counts as a full login and as a step-up on its own.
 */
export class PasskeyService {
  private readonly pending = new Map<string, Pending>();
  readonly rpId: string;
  readonly origin: string;

  constructor(
    private readonly deps: { db: Db; accounts: AccountService; publicUrl: string; now?: () => number },
  ) {
    const u = new URL(deps.publicUrl);
    this.rpId = u.hostname;
    this.origin = u.origin;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private remember(p: Omit<Pending, 'expiresAt'>): string {
    const t = this.now();
    for (const [k, v] of this.pending) if (v.expiresAt <= t || this.pending.size > MAX_PENDING) this.pending.delete(k);
    const flowId = randomBytes(24).toString('base64url');
    this.pending.set(flowId, { ...p, expiresAt: t + CHALLENGE_MS });
    return flowId;
  }

  /** Single use: the challenge is gone after one try, right or wrong. */
  private take(flowId: string, userId: string | null): Pending {
    const p = this.pending.get(flowId);
    this.pending.delete(flowId);
    if (!p || p.expiresAt <= this.now() || p.userId !== userId) throw new AccountError('INVALID', 'Permintaan passkey kedaluwarsa. Coba lagi.');
    return p;
  }

  private async rows(userId: string): Promise<CredRow[]> {
    return this.deps.db.query<CredRow>('SELECT * FROM webauthn_credentials WHERE user_id = $1 ORDER BY created_at', [userId]);
  }

  async list(userId: string): Promise<Passkey[]> {
    return (await this.rows(userId)).map((r) => ({ id: r.id, name: r.name, createdAt: iso(r.created_at)!, lastUsedAt: iso(r.last_used_at) }));
  }

  async count(userId: string): Promise<number> {
    return (await this.rows(userId)).length;
  }

  async registrationOptions(userId: string, email: string): Promise<{ flowId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
    const existing = await this.rows(userId);
    if (existing.length >= 10) throw new AccountError('CONFLICT', 'Maksimal 10 passkey per akun. Hapus yang tidak dipakai.');
    const options = await generateRegistrationOptions({
      rpName: 'Guildbox',
      rpID: this.rpId,
      userName: email,
      userID: Buffer.from(userId.replace(/-/g, ''), 'hex'),
      attestationType: 'none',
      excludeCredentials: existing.map((r) => ({ id: r.id, ...(transportsOf(r) ? { transports: transportsOf(r) } : {}) })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return { flowId: this.remember({ challenge: options.challenge, userId }), options };
  }

  async register(userId: string, flowId: string, response: RegistrationResponseJSON, name: string, ip: string): Promise<Passkey> {
    const p = this.take(flowId, userId);
    const v = await verifyRegistrationResponse({ response, expectedChallenge: p.challenge, expectedOrigin: this.origin, expectedRPID: this.rpId, requireUserVerification: true }).catch(() => null);
    if (!v?.verified) throw new AccountError('INVALID', 'Passkey tidak bisa diverifikasi');
    const c = v.registrationInfo.credential;
    const done = await this.deps.db.query<CredRow>(
      'INSERT INTO webauthn_credentials (id, user_id, public_key, counter, transports, name) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING RETURNING *',
      [c.id, userId, Buffer.from(c.publicKey).toString('base64url'), c.counter, c.transports ? JSON.stringify(c.transports) : null, name || 'Passkey'],
    );
    if (!done[0]) throw new AccountError('CONFLICT', 'Passkey ini sudah terdaftar');
    await this.deps.accounts.audit({ actorType: 'user', actor: userId, action: 'passkey.add', target: `user:${userId}`, ip });
    return { id: done[0].id, name: done[0].name, createdAt: iso(done[0].created_at)!, lastUsedAt: null };
  }

  async remove(userId: string, credentialId: string, ip: string): Promise<void> {
    const gone = await this.deps.db.query('DELETE FROM webauthn_credentials WHERE id = $1 AND user_id = $2 RETURNING id', [credentialId, userId]);
    if (!gone.length) throw new AccountError('NOT_FOUND', 'Passkey tidak ditemukan');
    await this.deps.accounts.audit({ actorType: 'user', actor: userId, action: 'passkey.remove', target: `user:${userId}`, ip });
  }

  async rename(userId: string, credentialId: string, name: string): Promise<void> {
    const r = await this.deps.db.query('UPDATE webauthn_credentials SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [credentialId, userId, name]);
    if (!r.length) throw new AccountError('NOT_FOUND', 'Passkey tidak ditemukan');
  }

  /** Options for a sign-in; with a user (step-up) only that user's passkeys are offered. */
  async authenticationOptions(userId: string | null): Promise<{ flowId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const allow = userId ? (await this.rows(userId)).map((r) => ({ id: r.id, ...(transportsOf(r) ? { transports: transportsOf(r) } : {}) })) : [];
    if (userId && !allow.length) throw new AccountError('INVALID', 'Belum ada passkey di akun ini');
    const options = await generateAuthenticationOptions({ rpID: this.rpId, userVerification: 'required', ...(allow.length ? { allowCredentials: allow } : {}) });
    return { flowId: this.remember({ challenge: options.challenge, userId }), options };
  }

  /** Checks a passkey signature; returns the user it belongs to. */
  async authenticate(flowId: string, response: AuthenticationResponseJSON, expectUserId: string | null): Promise<string> {
    const p = this.take(flowId, expectUserId);
    const row = (await this.deps.db.query<CredRow>('SELECT * FROM webauthn_credentials WHERE id = $1', [response.id]))[0];
    if (!row || (expectUserId && row.user_id !== expectUserId)) throw new AccountError('INVALID', 'Passkey tidak dikenal');
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: p.challenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpId,
      requireUserVerification: true,
      credential: { id: row.id, publicKey: Buffer.from(row.public_key, 'base64url'), counter: Number(row.counter), ...(transportsOf(row) ? { transports: transportsOf(row) } : {}) },
    }).catch(() => null);
    if (!v?.verified) throw new AccountError('INVALID', 'Passkey tidak bisa diverifikasi');
    await this.deps.db.query('UPDATE webauthn_credentials SET counter = $2, last_used_at = now() WHERE id = $1', [row.id, v.authenticationInfo.newCounter]);
    return row.user_id;
  }
}
