import { createWriteStream, promises as fs, type WriteStream } from 'node:fs';
import path from 'node:path';
import type { SessionLogEntry } from '@seal-msb/shared';
import { safeText } from '../util/redact.js';
import type { Logger } from '../logger.js';

const RING_SIZE = 500;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Per-session operator log: an in-memory ring for the dashboard plus an
 * append-only JSON-lines file (rotated at 5 MiB, one previous file kept).
 * Callers must only pass operator-facing messages; never page content,
 * cookies, credentials or keystrokes.
 */
export class SessionLogRegistry {
  private readonly rings = new Map<string, SessionLogEntry[]>();
  private readonly streams = new Map<string, { stream: WriteStream; bytes: number }>();

  constructor(
    private readonly dir: string | null,
    private readonly appLogger: Logger,
  ) {}

  async init(): Promise<void> {
    if (this.dir) await fs.mkdir(this.dir, { recursive: true, mode: 0o750 });
  }

  log(sessionId: string, level: SessionLogEntry['level'], message: string): void {
    const entry: SessionLogEntry = { time: new Date().toISOString(), level, message: safeText(message, 1000) ?? '' };
    const ring = this.rings.get(sessionId) ?? [];
    ring.push(entry);
    if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
    this.rings.set(sessionId, ring);
    this.appLogger[level]({ sessionId }, entry.message);
    this.writeFile(sessionId, entry);
  }

  get(sessionId: string, limit = 200): SessionLogEntry[] {
    const ring = this.rings.get(sessionId) ?? [];
    return ring.slice(-limit);
  }

  /** Load the tail of the log file so history survives a backend restart. */
  async load(sessionId: string): Promise<void> {
    if (!this.dir || this.rings.has(sessionId)) return;
    try {
      const raw = await fs.readFile(this.file(sessionId), 'utf8');
      const entries = raw
        .split('\n')
        .slice(-RING_SIZE - 1)
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as SessionLogEntry];
          } catch {
            return [];
          }
        });
      this.rings.set(sessionId, entries.slice(-RING_SIZE));
    } catch {
      /* no previous log */
    }
  }

  forget(sessionId: string): void {
    this.rings.delete(sessionId);
    this.streams.get(sessionId)?.stream.end();
    this.streams.delete(sessionId);
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.streams.values()].map(
        ({ stream }) => new Promise<void>((resolve) => stream.end(() => resolve())),
      ),
    );
    this.streams.clear();
  }

  private file(sessionId: string): string {
    return path.join(this.dir!, `${sessionId}.log`);
  }

  private writeFile(sessionId: string, entry: SessionLogEntry): void {
    if (!this.dir) return;
    const line = `${JSON.stringify(entry)}\n`;
    let s = this.streams.get(sessionId);
    if (s && s.bytes + line.length > MAX_FILE_BYTES) {
      s.stream.end();
      this.streams.delete(sessionId);
      const file = this.file(sessionId);
      void fs.rename(file, `${file}.1`).catch(() => undefined);
      s = undefined;
    }
    if (!s) {
      const stream = createWriteStream(this.file(sessionId), { flags: 'a', mode: 0o640 });
      stream.on('error', (err) => this.appLogger.warn({ err, sessionId }, 'session log file write failed'));
      s = { stream, bytes: 0 };
      this.streams.set(sessionId, s);
    }
    s.bytes += line.length;
    s.stream.write(line);
  }
}
