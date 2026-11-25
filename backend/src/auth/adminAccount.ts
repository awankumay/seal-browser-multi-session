import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AdminAccount } from '@seal-msb/shared';
import { ensureDir, writeFileAtomic } from '../util/fsx.js';

const fileSchema = z.object({
  displayName: z.string().max(80).default(''),
  passwordHash: z.string().optional(),
  /** ADMIN_PASSWORD_HASH at the time the password was changed in the dashboard. */
  envHash: z.string().optional(),
  passwordChangedAt: z.string().optional(),
});
type AccountFile = z.infer<typeof fileSchema>;

/**
 * The single administrator's editable settings, kept in <data>/state/admin-account.json (0600).
 *
 * A password changed in the dashboard overrides ADMIN_PASSWORD_HASH only while that env value
 * stays the same. Setting a new hash in the env file (installer "password" menu, hash-password)
 * therefore always wins, so a forgotten dashboard password can be reset from the server.
 */
export class AdminAccountStore {
  private data: AccountFile = { displayName: '' };
  private readonly file: string;

  constructor(
    dir: string,
    private readonly username: string,
    private readonly envHash: string,
  ) {
    this.file = path.join(dir, 'admin-account.json');
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    const parsed = fileSchema.safeParse(JSON.parse(raw));
    if (parsed.success) this.data = parsed.data;
  }

  private get dashboardPassword(): boolean {
    return Boolean(this.data.passwordHash && this.data.envHash === this.envHash);
  }

  passwordHash(): string {
    return this.dashboardPassword ? this.data.passwordHash! : this.envHash;
  }

  displayName(): string {
    return this.data.displayName;
  }

  summary(): AdminAccount {
    const dash = this.dashboardPassword;
    return {
      username: this.username,
      displayName: this.data.displayName,
      passwordChangedAt: dash ? (this.data.passwordChangedAt ?? null) : null,
      passwordSource: dash ? 'dashboard' : 'env',
    };
  }

  async setDisplayName(name: string): Promise<void> {
    await this.save({ ...this.data, displayName: name });
  }

  async setPasswordHash(hash: string, at = new Date()): Promise<void> {
    await this.save({ ...this.data, passwordHash: hash, envHash: this.envHash, passwordChangedAt: at.toISOString() });
  }

  private async save(next: AccountFile): Promise<void> {
    await ensureDir(path.dirname(this.file));
    await writeFileAtomic(this.file, JSON.stringify(next, null, 2) + '\n');
    this.data = next;
  }
}
