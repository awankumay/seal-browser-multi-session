import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Host UID per tenant for session pods (task list 2.4). Each tenant gets the next free UID
 * from `base` and keeps it; UIDs are never reused, so files a removed tenant left behind can
 * never belong to a new one. With every tenant on its own UID (and GID), a process that got
 * out of one tenant's pod still cannot read another tenant's profile or runtime files.
 */
export class TenantUids {
  private map: Record<string, number> | null = null;

  constructor(
    private readonly base: number,
    private readonly file: string,
  ) {}

  private load(): Record<string, number> {
    if (this.map) return this.map;
    try {
      this.map = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${this.file}: ${(err as Error).message}`, { cause: err });
      this.map = {};
    }
    return this.map;
  }

  /** Synchronous on purpose: two pods starting at once can never get the same new UID. */
  uidFor(tenantId: string): number {
    const map = this.load();
    const known = map[tenantId];
    if (known !== undefined) return known;
    const uid = Math.max(this.base - 1, ...Object.values(map)) + 1;
    if (uid > 2 ** 31 - 2) throw new Error('No host UIDs left for session pods (SESSION_TENANT_UID_BASE)');
    const next = { ...map, [tenantId]: uid };
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.map = next;
    return uid;
  }
}
