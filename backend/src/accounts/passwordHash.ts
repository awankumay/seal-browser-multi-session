import { createHmac } from 'node:crypto';
import { hash, verify, type Algorithm } from '@node-rs/argon2';

/**
 * Customer passwords: HMAC-SHA256 with a server-side pepper (kept outside the database),
 * then argon2id. A stolen database alone is not enough for an offline guessing attack.
 */
export class PasswordHasher {
  private readonly opts: { memoryCost: number; timeCost: number; parallelism: number };
  /** Verified against unknown e-mails so a login takes the same time whether or not the account exists. */
  private dummy: Promise<string>;

  constructor(
    private readonly pepper: string,
    memoryKib = 65536,
  ) {
    this.opts = { memoryCost: memoryKib, timeCost: 3, parallelism: 1 };
    this.dummy = this.hash('dummy password for timing equalisation');
  }

  private peppered(password: string): string {
    return createHmac('sha256', this.pepper).update(password, 'utf8').digest('base64');
  }

  hash(password: string): Promise<string> {
    return hash(this.peppered(password), { ...this.opts, algorithm: 2 as Algorithm /* Argon2id */ });
  }

  async verify(password: string, stored: string | null | undefined): Promise<boolean> {
    const target = stored ?? (await this.dummy);
    try {
      const ok = await verify(target, this.peppered(password));
      return ok && Boolean(stored);
    } catch {
      return false;
    }
  }
}
