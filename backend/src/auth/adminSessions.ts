import { createHash, randomBytes } from 'node:crypto';
import type { Principal } from '../authz/policy.js';

export interface AdminSession<P = Principal> {
  /** SHA-256 of the cookie value: names the login inside the server (and in the database). */
  id: string;
  username: string;
  /** Who this login acts as: tenant, user, role. Fixed for the lifetime of the login. */
  principal: P;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  /** Last time this login proved its owner (login, password, code or passkey); kept in memory only. */
  verifiedAt: number;
  /** Coarse browser/OS label and how the login was made; shown on the account's device list. */
  device?: LoginDeviceInfo;
}

export interface LoginDeviceInfo {
  label: string;
  method: 'password' | 'code' | 'passkey' | null;
}

/** The id shown to the account owner for one of their logins: a prefix of the hash, never the cookie. */
export const publicLoginId = (id: string) => id.slice(0, 16);

/** Where logins are kept across restarts (SaaS: PostgreSQL). Keys are hashes of the login id. */
export interface LoginPersistence<P> {
  load(): Promise<Array<{ idHash: string; session: Omit<AdminSession<P>, 'id' | 'lastSeenAt' | 'verifiedAt'> }>>;
  save(idHash: string, session: AdminSession<P>): Promise<void>;
  delete(idHash: string): Promise<void>;
}

const hashId = (id: string) => createHash('sha256').update(id).digest('hex');

/**
 * Server-side store for dashboard logins. The cookie only carries the random
 * session id (signed). In single mode logins stay in memory: a restart logs the
 * administrator out. In SaaS mode they are written through to PostgreSQL, keyed by
 * a SHA-256 of the id, so a restart keeps customers logged in and the database
 * never holds a usable cookie value.
 */
export class AdminSessionStore<P extends { userId: string } = Principal> {
  /** Keyed by hashId(session id). */
  private readonly sessions = new Map<string, AdminSession<P>>();
  private readonly listeners = new Set<(id: string) => void>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    private readonly persist: LoginPersistence<P> | null = null,
    private readonly onPersistError: (err: Error) => void = () => undefined,
  ) {}

  /** Restore logins saved before a restart (expired ones are dropped). */
  async load(): Promise<number> {
    if (!this.persist) return 0;
    const t = this.now();
    let n = 0;
    for (const row of await this.persist.load()) {
      if (row.session.expiresAt <= t) {
        void this.persist.delete(row.idHash).catch(this.onPersistError);
        continue;
      }
      // After a restart a sensitive action asks for a fresh check again.
      this.sessions.set(row.idHash, { ...row.session, id: row.idHash, lastSeenAt: t, verifiedAt: 0 });
      n += 1;
    }
    return n;
  }

  /** Start a login. `token` goes into the cookie and is never stored; the session is keyed by its hash. */
  create(username: string, principal: P, device?: LoginDeviceInfo): AdminSession<P> & { token: string } {
    this.prune();
    const t = this.now();
    const token = randomBytes(32).toString('base64url');
    const session: AdminSession<P> = {
      id: hashId(token),
      username,
      principal: { ...principal },
      csrfToken: randomBytes(32).toString('base64url'),
      createdAt: t,
      expiresAt: t + this.ttlMs,
      lastSeenAt: t,
      verifiedAt: t,
      ...(device ? { device } : {}),
    };
    this.sessions.set(session.id, session);
    void this.persist?.save(session.id, session).catch(this.onPersistError);
    return { ...session, token };
  }

  /** The owner just proved it is them again (step-up). */
  markVerified(id: string): void {
    const s = this.sessions.get(id);
    if (s) s.verifiedAt = this.now();
  }

  /** Look up a login by the cookie value. */
  get(token: string | undefined | null): AdminSession<P> | null {
    if (!token) return null;
    const s = this.sessions.get(hashId(token));
    if (!s) return null;
    if (s.expiresAt <= this.now()) {
      this.destroy(s.id);
      return null;
    }
    s.lastSeenAt = this.now();
    return s;
  }

  /** Look up a login by its id (AdminSession.id), e.g. one remembered by a viewer ticket. */
  byId(id: string): AdminSession<P> | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.expiresAt <= this.now()) {
      this.destroy(id);
      return null;
    }
    return s;
  }

  /** End a login by its id (AdminSession.id, the hash). */
  destroy(id: string): void {
    if (!this.sessions.delete(id)) return;
    void this.persist?.delete(id).catch(this.onPersistError);
    for (const l of this.listeners) l(id);
  }

  /** Notified when a login ends, so open viewer connections can be closed. */
  onDestroy(listener: (id: string) => void): void {
    this.listeners.add(listener);
  }

  /** End the user's other logins, keeping one (turning on two-step verification). */
  destroyOthers(userId: string, keepId: string): void {
    for (const [key, s] of this.sessions) if (s.principal.userId === userId && key !== keepId) this.destroy(key);
  }

  /** End every login of one user (password reset, suspension). */
  destroyForUser(userId: string): void {
    for (const [key, s] of this.sessions) if (s.principal.userId === userId) this.destroy(key);
  }

  /** The user's live logins, newest first. */
  listForUser(userId: string): AdminSession<P>[] {
    this.prune();
    return [...this.sessions.values()].filter((s) => s.principal.userId === userId).sort((a, b) => b.createdAt - a.createdAt);
  }

  /** End one of the user's logins by its public id; false when the user has no such login. */
  destroyForUserById(userId: string, publicId: string): boolean {
    for (const [key, s] of this.sessions) {
      if (s.principal.userId === userId && publicLoginId(key) === publicId) {
        this.destroy(key);
        return true;
      }
    }
    return false;
  }

  count(): number {
    this.prune();
    return this.sessions.size;
  }

  private prune(): void {
    const t = this.now();
    for (const [key, s] of this.sessions) if (s.expiresAt <= t) this.destroy(key);
  }
}
