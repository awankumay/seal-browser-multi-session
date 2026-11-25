import { randomBytes } from 'node:crypto';

export interface AdminSession {
  id: string;
  /** Safe to show in the device list; the cookie id itself never leaves the server. */
  publicId: string;
  /** Coarse "Chrome di Windows" label from the login request. */
  device: string;
  username: string;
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
export class AdminSessionStore {
  private readonly sessions = new Map<string, AdminSession>();
  private readonly listeners = new Set<(id: string) => void>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  create(username: string, device = 'Perangkat tidak dikenal'): AdminSession {
    this.prune();
    const t = this.now();
    const session: AdminSession = {
      id: randomBytes(32).toString('base64url'),
      publicId: randomBytes(9).toString('base64url'),
      device,
      username,
      csrfToken: randomBytes(32).toString('base64url'),
      createdAt: t,
      expiresAt: t + this.ttlMs,
      lastSeenAt: t,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string | undefined | null): AdminSession | null {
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

  list(): AdminSession[] {
    this.prune();
    return [...this.sessions.values()];
  }

  /** Ends the login with this public id; false if there is none. */
  destroyPublic(publicId: string): boolean {
    const s = this.list().find((x) => x.publicId === publicId);
    if (!s) return false;
    this.destroy(s.id);
    return true;
  }

  /** Ends every login except `keepId` (after a password change, or "Keluarkan semua yang lain"). */
  destroyAllExcept(keepId: string | null): number {
    let n = 0;
    for (const id of [...this.sessions.keys()])
      if (id !== keepId) {
        this.destroy(id);
        n++;
      }
    return n;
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
