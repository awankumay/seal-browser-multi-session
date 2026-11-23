import { randomBytes } from 'node:crypto';
import type { Principal } from '../authz/policy.js';

export interface AdminSession<P = Principal> {
  id: string;
  username: string;
  /** Who this login acts as: tenant, user, role. Fixed for the lifetime of the login. */
  principal: P;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
}

/**
 * Server-side store for dashboard logins. The cookie only carries the random
 * session id (signed); everything else stays in memory. A backend restart
 * logs administrators out, which is acceptable for a single-admin tool and
 * avoids persisting bearer credentials to disk.
 */
export class AdminSessionStore<P extends { userId: string } = Principal> {
  private readonly sessions = new Map<string, AdminSession<P>>();
  private readonly listeners = new Set<(id: string) => void>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  create(username: string, principal: P): AdminSession<P> {
    this.prune();
    const t = this.now();
    const session: AdminSession<P> = {
      id: randomBytes(32).toString('base64url'),
      username,
      principal: { ...principal },
      csrfToken: randomBytes(32).toString('base64url'),
      createdAt: t,
      expiresAt: t + this.ttlMs,
      lastSeenAt: t,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string | undefined | null): AdminSession<P> | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.expiresAt <= this.now()) {
      this.destroy(id);
      return null;
    }
    s.lastSeenAt = this.now();
    return s;
  }

  destroy(id: string): void {
    if (this.sessions.delete(id)) for (const l of this.listeners) l(id);
  }

  /** Notified when a login ends, so open viewer connections can be closed. */
  onDestroy(listener: (id: string) => void): void {
    this.listeners.add(listener);
  }

  /** End every login of one user (password reset, suspension). */
  destroyForUser(userId: string): void {
    for (const [id, s] of this.sessions) if (s.principal.userId === userId) this.destroy(id);
  }

  count(): number {
    this.prune();
    return this.sessions.size;
  }

  private prune(): void {
    const t = this.now();
    for (const [id, s] of this.sessions) if (s.expiresAt <= t) this.destroy(id);
  }
}
