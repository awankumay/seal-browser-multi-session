import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import type { Page } from 'playwright';
import { loadConfig, type AppConfig } from '../../src/config.js';
import type { BrowserDriver, BrowserEvents, BrowserHandle, BrowserLaunchOptions } from '../../src/browser/types.js';
import type { DisplayDriver, DisplayEvents, DisplayHandle, DisplayStartOptions } from '../../src/display/types.js';

/** Hash of "correct horse battery" with tiny scrypt cost, for fast tests. */
export const TEST_PASSWORD = 'correct horse battery';

export function tempDir(prefix = 'msb-test-'): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function testConfig(passwordHash: string, overrides: Record<string, string> = {}): AppConfig {
  const dir = tempDir();
  return loadConfig({
    NODE_ENV: 'test',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD_HASH: passwordHash,
    SESSION_SECRET: 'x'.repeat(48),
    COOKIE_SECURE: 'false',
    DATA_DIR: path.join(dir, 'data'),
    LOG_DIR: path.join(dir, 'logs'),
    RUNTIME_DIR: path.join(dir, 'run'),
    GAME_URL: 'https://seal-miriel.my.id/',
    MAX_SESSIONS: '2',
    RECOVERY_BACKOFF_MS: '100',
    BOOT_START_STAGGER_MS: '0',
    ...overrides,
  });
}

export const silentLogger = pino({ level: 'silent' });

export class FakeDisplayDriver implements DisplayDriver {
  started: DisplayStartOptions[] = [];
  stopped = 0;
  failNext: Error | null = null;
  events = new Map<string, DisplayEvents>();
  viewer = true;

  async start(opts: DisplayStartOptions, events: DisplayEvents): Promise<DisplayHandle> {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    this.started.push(opts);
    this.events.set(opts.sessionId, events);
    return {
      env: { DISPLAY: `:${opts.displayNumber}`, XAUTHORITY: path.join(opts.runtimeDir, 'Xauthority') },
      vncSocketPath: () => (this.viewer ? path.join(opts.runtimeDir, 'vnc.sock') : null),
      pids: () => [],
      stop: async () => {
        this.stopped += 1;
      },
    };
  }
}

export class FakeBrowserDriver implements BrowserDriver {
  launches: BrowserLaunchOptions[] = [];
  closed: string[] = [];
  failNext: Error | null = null;
  /** Milliseconds launch() waits before resolving (to test concurrency). */
  launchDelayMs = 0;
  events = new Map<string, BrowserEvents>();
  navigations: { sessionId: string; url: string }[] = [];

  async launch(opts: BrowserLaunchOptions, events: BrowserEvents): Promise<BrowserHandle> {
    if (this.launchDelayMs) await new Promise((r) => setTimeout(r, this.launchDelayMs));
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    this.launches.push(opts);
    this.events.set(opts.sessionId, events);
    let url = opts.startUrl;
    return {
      controllable: opts.mode === 'playwright',
      pid: () => null,
      currentUrl: () => url,
      title: async () => 'Fake title',
      navigate: async (u: string) => {
        url = u;
        this.navigations.push({ sessionId: opts.sessionId, url: u });
      },
      newPage: async () => {
        throw new Error('not supported in fake') as never as Page;
      },
      close: async () => {
        this.closed.push(opts.sessionId);
      },
    };
  }

  /** Simulate Chromium dying underneath us. */
  crash(sessionId: string, reason = 'Browser closed unexpectedly'): void {
    this.events.get(sessionId)?.onUnexpectedClose(reason);
  }
}

export async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 3000, stepMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('waitFor timed out');
}

/** In-process PostgreSQL (PGlite) behind the app's Db interface, for SaaS tests. */
export async function pgliteDb(): Promise<import('../../src/db/db.js').Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const wrap = (q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => ({
    query: async <T>(sql: string, params: unknown[] = []) => (await q.query(sql, params)).rows as T[],
  });
  return {
    ...wrap(pg),
    tx: (fn) => pg.transaction((t) => fn(wrap(t))),
    close: () => pg.close(),
  };
}

export const SAAS_ENV = {
  DEPLOY_MODE: 'saas',
  // Most tests sign up through /register; production keeps it closed by default.
  REGISTRATION_ENABLED: 'true',
  // No network in unit tests; the breach check has its own tests with a fake service.
  HIBP_ENABLED: 'false',
  DATABASE_URL: 'postgres://unused',
  PUBLIC_URL: 'https://msb.test',
  PASSWORD_PEPPER: 'p'.repeat(40),
  ARGON2_MEMORY_KIB: '1024',
  // Fixed host budget so admission does not depend on the test machine: 8 cores and 6 GB usable.
  HOST_CPU_CORES: '10',
  HOST_MEMORY_MB: '9216',
  GPU_SESSION_SLOTS: '1',
};
