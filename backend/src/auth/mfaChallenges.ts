import { randomBytes } from 'node:crypto';
import type { Principal } from '../authz/policy.js';

interface Challenge {
  principal: Principal;
  email: string;
  expiresAt: number;
  attempts: number;
}

/** A password-checked login waiting for its second factor: 5 minutes, 5 tries. */
export class MfaChallenges {
  private readonly pending = new Map<string, Challenge>();

  constructor(
    private readonly ttlMs = 5 * 60_000,
    private readonly maxAttempts = 5,
    private readonly now: () => number = Date.now,
  ) {}

  create(principal: Principal, email: string): string {
    this.prune();
    const token = randomBytes(24).toString('base64url');
    this.pending.set(token, { principal, email, expiresAt: this.now() + this.ttlMs, attempts: 0 });
    return token;
  }

  /** The challenge, counting this attempt; null when unknown, expired or out of tries. */
  attempt(token: string): Challenge | null {
    const c = this.pending.get(token);
    if (!c || c.expiresAt <= this.now() || c.attempts >= this.maxAttempts) {
      this.pending.delete(token);
      return null;
    }
    c.attempts += 1;
    return c;
  }

  done(token: string): void {
    this.pending.delete(token);
  }

  private prune(): void {
    const t = this.now();
    for (const [k, c] of this.pending) if (c.expiresAt <= t) this.pending.delete(k);
  }
}
