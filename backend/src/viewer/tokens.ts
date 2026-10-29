import { randomBytes } from 'node:crypto';

interface ViewerGrant {
  sessionId: string;
  adminSessionId: string;
  expiresAt: number;
}

/**
 * Short-lived, single-use tickets that authorize one WebSocket connection to
 * one session's VNC stream. A ticket is bound to the admin login that created
 * it, so a leaked ticket is useless without that login's cookie.
 */
export class ViewerTokenStore {
  private readonly grants = new Map<string, ViewerGrant>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  issue(sessionId: string, adminSessionId: string): { token: string; expiresAt: number } {
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + this.ttlMs;
    this.grants.set(token, { sessionId, adminSessionId, expiresAt });
    return { token, expiresAt };
  }

  /** Validate and consume. Returns false for unknown, expired, reused or mismatched tickets. */
  consume(token: string | null | undefined, sessionId: string, adminSessionId: string): boolean {
    if (!token) return false;
    const grant = this.grants.get(token);
    if (!grant) return false;
    this.grants.delete(token);
    return grant.expiresAt > this.now() && grant.sessionId === sessionId && grant.adminSessionId === adminSessionId;
  }

  revokeForAdmin(adminSessionId: string): void {
    for (const [t, g] of this.grants) if (g.adminSessionId === adminSessionId) this.grants.delete(t);
  }

  private prune(): void {
    const t = this.now();
    for (const [k, g] of this.grants) if (g.expiresAt <= t) this.grants.delete(k);
  }
}
