import { randomBytes } from 'node:crypto';

/** Who a ticket is for: the login that asked for it and the tenant/user behind that login. */
export interface ViewerHolder {
  loginId: string;
  tenantId: string;
  userId: string;
}

interface ViewerGrant extends ViewerHolder {
  sessionId: string;
  expiresAt: number;
}

/**
 * Short-lived, single-use tickets that authorize one WebSocket connection to
 * one session's VNC stream. A ticket is bound to the login that created it and
 * to that login's tenant and user, so a leaked ticket is useless without that
 * login's cookie.
 */
export class ViewerTokenStore {
  private readonly grants = new Map<string, ViewerGrant>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  issue(sessionId: string, holder: ViewerHolder): { token: string; expiresAt: number } {
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + this.ttlMs;
    this.grants.set(token, { sessionId, loginId: holder.loginId, tenantId: holder.tenantId, userId: holder.userId, expiresAt });
    return { token, expiresAt };
  }

  /** Validate and consume. Returns false for unknown, expired, reused or mismatched tickets. */
  consume(token: string | null | undefined, sessionId: string, holder: ViewerHolder): boolean {
    if (!token) return false;
    const grant = this.grants.get(token);
    if (!grant) return false;
    this.grants.delete(token);
    return (
      grant.expiresAt > this.now() &&
      grant.sessionId === sessionId &&
      grant.loginId === holder.loginId &&
      grant.tenantId === holder.tenantId &&
      grant.userId === holder.userId
    );
  }

  revokeForLogin(loginId: string): void {
    for (const [t, g] of this.grants) if (g.loginId === loginId) this.grants.delete(t);
  }

  private prune(): void {
    const t = this.now();
    for (const [k, g] of this.grants) if (g.expiresAt <= t) this.grants.delete(k);
  }
}
