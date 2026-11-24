import { createHash } from 'node:crypto';
import type { Logger } from '../logger.js';

/** Is this password in a public breach corpus? */
export interface BreachChecker {
  isBreached(password: string): Promise<boolean>;
}

/**
 * Have I Been Pwned "range" API with k-anonymity: only the first 5 hex characters of
 * the password's SHA-1 are sent, and the answer is padded so its size reveals nothing.
 * Fail-open: when the service cannot be reached, the password is accepted and a
 * warning is logged (a sign-up should not depend on a third party being up).
 */
export class HibpChecker implements BreachChecker {
  constructor(
    private readonly baseUrl: string,
    private readonly logger: Logger,
    private readonly timeoutMs = 3000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async isBreached(password: string): Promise<boolean> {
    const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    try {
      const res = await this.fetchFn(`${this.baseUrl}/range/${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'seal-msb-password-check' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for (const line of (await res.text()).split('\n')) {
        const [s, count] = line.trim().split(':');
        // Padding entries carry a count of 0.
        if (s === suffix && Number(count) > 0) return true;
      }
      return false;
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'breached-password check unavailable; password accepted');
      return false;
    }
  }
}
