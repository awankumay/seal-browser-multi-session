import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SESSION_ID_PATTERN, type BrowserKind, type BrowserMode } from '@seal-msb/shared';
import { ensureDir, writeFileAtomic } from '../util/fsx.js';

export interface SessionRecord {
  id: string;
  label: string;
  startUrl: string;
  autoStart: boolean;
  /** Absent in records written before browser modes existed (= playwright). */
  browserMode?: BrowserMode;
  /** Absent in records written before browser selection existed (= chromium). */
  browser?: BrowserKind;
  /** Owning tenant. Absent in records written before multi-tenancy (= DEFAULT_TENANT). */
  tenantId?: string;
  /** User who created the session. Absent in older records. */
  ownerUserId?: string;
  /** SaaS package slot (plans/plans.ts). Absent in single mode. */
  planSlotId?: string;
  /** Display slot 1..HARD_MAX; display number = DISPLAY_BASE + slot. */
  slot: number;
  createdAt: string;
  /** What the operator last asked for; used to restore sessions after a reboot. */
  desiredState: 'RUNNING' | 'STOPPED';
  restartCount: number;
  crashCount: number;
  lastError: string | null;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
}

interface StateFile {
  version: 1;
  sessions: SessionRecord[];
}

/**
 * Session metadata lives in one small JSON file (atomic writes, mode 0600).
 * A database would add a dependency without benefit at <= 8 records; the
 * browser profiles themselves are plain Chromium directories.
 */
export class SessionStore {
  private records = new Map<string, SessionRecord>();
  private writeChain: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(private readonly stateDir: string) {
    this.file = path.join(stateDir, 'sessions.json');
  }

  async load(): Promise<void> {
    await ensureDir(this.stateDir);
    let raw: string;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    let parsed: StateFile;
    try {
      parsed = JSON.parse(raw) as StateFile;
    } catch {
      // Keep the corrupt file for inspection instead of overwriting it.
      const backup = `${this.file}.corrupt-${Date.now()}`;
      await fs.copyFile(this.file, backup);
      throw new Error(`State file ${this.file} is not valid JSON; a copy was saved to ${backup}. Fix or remove it to continue.`);
    }
    for (const r of parsed.sessions ?? []) {
      if (SESSION_ID_PATTERN.test(r.id)) this.records.set(r.id, { ...r });
    }
  }

  list(): SessionRecord[] {
    return [...this.records.values()].sort((a, b) => a.slot - b.slot);
  }

  get(id: string): SessionRecord | undefined {
    return this.records.get(id);
  }

  async put(record: SessionRecord): Promise<void> {
    this.records.set(record.id, { ...record });
    await this.flush();
  }

  async update(id: string, patch: Partial<SessionRecord>): Promise<SessionRecord> {
    const current = this.records.get(id);
    if (!current) throw new Error(`Unknown session ${id}`);
    const next = { ...current, ...patch, id };
    this.records.set(id, next);
    await this.flush();
    return next;
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
    await this.flush();
  }

  /** Resolves once every queued write has reached disk. */
  async idle(): Promise<void> {
    await this.writeChain.catch(() => undefined);
  }

  private flush(): Promise<void> {
    const snapshot: StateFile = { version: 1, sessions: this.list() };
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => writeFileAtomic(this.file, `${JSON.stringify(snapshot, null, 2)}\n`));
    return this.writeChain;
  }
}
