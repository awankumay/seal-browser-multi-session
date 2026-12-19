import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BROWSER_NAMES, type BrowserKind, type BrowserMode, type CreateSessionRequest, type ExtensionInfo, type ResourceUsage, type SessionHealth, type SessionInfo, type SessionState, type UpdateSessionRequest } from '@seal-msb/shared';
import { HARD_MAX_SESSIONS, isAllowedStartUrl, type AppConfig } from '../config.js';
import { BrowserRegistry } from '../browser/registry.js';
import type { BrowserDriver, BrowserHandle } from '../browser/types.js';
import type { ExtensionStore } from '../extensions/store.js';
import type { DisplayDriver, DisplayHandle } from '../display/types.js';
import type { Logger } from '../logger.js';
import { pathExists } from '../util/fsx.js';
import { safeText, safeUrl } from '../util/redact.js';
import { sleep } from '../util/time.js';
import type { SessionLogRegistry } from './sessionLogs.js';
import type { SessionRecord, SessionStore } from './store.js';

export type SessionErrorCode = 'NOT_FOUND' | 'ALREADY_EXISTS' | 'LIMIT_REACHED' | 'INVALID' | 'CONFLICT' | 'START_FAILED';

export class SessionError extends Error {
  constructor(
    public readonly code: SessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SessionError';
  }
}

interface Runtime {
  state: SessionState;
  generation: number;
  display: DisplayHandle | null;
  browser: BrowserHandle | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  currentUrl: string | null;
  pageTitle: string | null;
  recoveryAttempts: number;
  recoveryTimer: NodeJS.Timeout | null;
  stableTimer: NodeJS.Timeout | null;
  resources: ResourceUsage | null;
}

type StartReason = 'manual' | 'recovery' | 'boot' | 'restart';

/** A session that runs this long without crashing gets its recovery budget back. */
const STABLE_RESET_MS = 120_000;

export interface SessionManagerDeps {
  config: AppConfig;
  store: SessionStore;
  logs: SessionLogRegistry;
  displayDriver: DisplayDriver;
  browserDriver: BrowserDriver;
  /** Installed-browser lookup; defaults to one built from the configuration. */
  browsers?: BrowserRegistry;
  /** Uploaded extensions; each session loads the ones turned on for it (absent in some tests). */
  extensions?: ExtensionStore;
  logger: Logger;
}

/**
 * Owns the lifecycle of every session. All state transitions for one session
 * run through a per-session queue, so start/stop/restart/crash-cleanup never
 * interleave; different sessions never block each other.
 */
export class SessionManager extends EventEmitter {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private nextLaunchAt = 0;
  private shuttingDown = false;
  readonly browsers: BrowserRegistry;

  constructor(private readonly deps: SessionManagerDeps) {
    super();
    this.browsers = deps.browsers ?? new BrowserRegistry(deps.config.browser);
  }

  private get config() {
    return this.deps.config;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.config.paths.sessions, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.config.paths.runtime, { recursive: true, mode: 0o700 });
    await fs.chmod(this.config.paths.runtime, 0o700);
    for (const r of this.deps.store.list()) {
      this.runtimes.set(r.id, this.newRuntime());
      await this.deps.logs.load(r.id);
    }
  }

  // ---------------------------------------------------------------- queries

  list(): SessionInfo[] {
    return this.deps.store.list().map((r) => this.toInfo(r));
  }

  get(id: string): SessionInfo {
    return this.toInfo(this.requireRecord(id));
  }

  has(id: string): boolean {
    return this.deps.store.get(id) !== undefined;
  }

  state(id: string): SessionState | null {
    return this.runtimes.get(id)?.state ?? null;
  }

  runningIds(): string[] {
    return [...this.runtimes.entries()].filter(([, r]) => r.state === 'RUNNING').map(([id]) => id);
  }

  /** Process IDs that belong to a running session (browser + display stack). */
  sessionPids(id: string): number[] {
    const rt = this.runtimes.get(id);
    if (!rt || rt.state !== 'RUNNING') return [];
    const pids = [...(rt.display?.pids() ?? [])];
    const bp = rt.browser?.pid();
    if (bp) pids.push(bp);
    return pids;
  }

  vncSocketPath(id: string): string | null {
    const rt = this.runtimes.get(id);
    if (!rt || rt.state !== 'RUNNING') return null;
    return rt.display?.vncSocketPath() ?? null;
  }

  browser(id: string): BrowserHandle | null {
    const rt = this.runtimes.get(id);
    return rt?.state === 'RUNNING' ? rt.browser : null;
  }

  // ---------------------------------------------------------------- updates from monitors / viewer

  touch(id: string): void {
    const rt = this.runtimes.get(id);
    if (rt) rt.lastActivityAt = Date.now();
  }

  setResources(id: string, usage: ResourceUsage | null): void {
    const rt = this.runtimes.get(id);
    if (rt) rt.resources = usage;
  }

  async refreshTitle(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    const browser = rt?.browser;
    if (!rt || !browser || rt.state !== 'RUNNING') return;
    const title = safeText(await browser.title(), 120);
    // The session may have stopped while we were waiting.
    if (rt.browser !== browser) return;
    rt.pageTitle = title;
    rt.currentUrl = browser.currentUrl();
  }

  // ---------------------------------------------------------------- CRUD

  async create(req: CreateSessionRequest): Promise<SessionInfo> {
    const { store } = this.deps;
    if (store.get(req.id)) throw new SessionError('ALREADY_EXISTS', `Session ${req.id} already exists`);
    if (store.list().length >= this.config.maxSessions) {
      throw new SessionError('LIMIT_REACHED', `Maximum of ${this.config.maxSessions} sessions reached (MAX_SESSIONS)`);
    }
    const startUrl = req.startUrl ?? this.config.gameUrl;
    if (!isAllowedStartUrl(this.config, startUrl)) {
      throw new SessionError('INVALID', `Start URL origin is not allowed. Allowed: ${this.config.allowedStartOrigins.join(', ')}`);
    }
    const browserMode = req.browserMode ?? this.config.browser.defaultMode;
    const browser = req.browser ?? this.config.browser.defaultBrowser;
    this.checkBrowser(browser, browserMode);
    const used = new Set(store.list().map((r) => r.slot));
    let slot = 1;
    while (used.has(slot) && slot <= HARD_MAX_SESSIONS) slot += 1;
    if (slot > HARD_MAX_SESSIONS) throw new SessionError('LIMIT_REACHED', 'No free display slot');

    const profileDir = this.profileDir(req.id, browser);
    const reused = await pathExists(profileDir);
    await fs.mkdir(profileDir, { recursive: true, mode: 0o700 });

    const record: SessionRecord = {
      id: req.id,
      label: req.label ?? `Session ${req.id}`,
      startUrl,
      autoStart: req.autoStart ?? false,
      browserMode,
      browser,
      extensions: [],
      slot,
      createdAt: new Date().toISOString(),
      desiredState: 'STOPPED',
      restartCount: 0,
      crashCount: 0,
      lastError: null,
      lastStartedAt: null,
      lastStoppedAt: null,
    };
    await store.put(record);
    this.runtimes.set(record.id, this.newRuntime());
    this.log(record.id, 'info', `Session created with ${BROWSER_NAMES[browser]} (display :${this.displayNumber(record)})${reused ? '; existing profile directory reused' : ''}`);
    return this.toInfo(record);
  }

  async update(id: string, req: UpdateSessionRequest): Promise<SessionInfo> {
    const current = this.requireRecord(id);
    if (req.startUrl && !isAllowedStartUrl(this.config, req.startUrl)) {
      throw new SessionError('INVALID', `Start URL origin is not allowed. Allowed: ${this.config.allowedStartOrigins.join(', ')}`);
    }
    const patch: Partial<SessionRecord> = {};
    if (req.label !== undefined) patch.label = req.label;
    if (req.startUrl !== undefined) patch.startUrl = req.startUrl;
    if (req.autoStart !== undefined) patch.autoStart = req.autoStart;
    if (req.browserMode !== undefined) patch.browserMode = req.browserMode;
    if (req.browser !== undefined) patch.browser = req.browser;
    if (req.extensions !== undefined) {
      const known = this.enabledExtensions({ ...current, extensions: req.extensions }).map((e) => e.id);
      const unknown = req.extensions.find((e) => !known.includes(e));
      if (unknown) throw new SessionError('INVALID', `Extension ${unknown} is not installed`);
      patch.extensions = known;
    }
    const beforeMode = current.browserMode ?? 'playwright';
    const beforeBrowser = current.browser ?? 'chromium';
    const nextMode = req.browserMode ?? beforeMode;
    const nextBrowser = req.browser ?? beforeBrowser;
    if (nextMode !== beforeMode || nextBrowser !== beforeBrowser) this.checkBrowser(nextBrowser, nextMode);
    const r = await this.deps.store.update(id, patch);
    this.log(id, 'info', 'Session settings updated');
    if (nextBrowser !== beforeBrowser) {
      this.log(id, 'info', `Browser changed to ${BROWSER_NAMES[nextBrowser]}; it uses its own profile, so log in again in the viewer after the next start`);
    }
    if ((nextMode !== beforeMode || nextBrowser !== beforeBrowser) && this.runtimes.get(id)?.state === 'RUNNING') {
      const what = nextBrowser !== beforeBrowser ? `Browser changed to ${BROWSER_NAMES[nextBrowser]} (${nextMode})` : `Browser mode changed to ${nextMode}`;
      this.log(id, 'info', `${what}; restart the session to apply it`);
    }
    return this.toInfo(r);
  }

  /** Turns a deleted extension off everywhere, so installing it again starts switched off. */
  async forgetExtension(extensionId: string): Promise<void> {
    for (const r of this.deps.store.list()) {
      if (r.extensions?.includes(extensionId)) await this.deps.store.update(r.id, { extensions: r.extensions.filter((e) => e !== extensionId) });
    }
  }

  /**
   * Remove a stopped session. The profile is kept unless deleteProfile is set,
   * and even then it is moved to data/trash rather than erased.
   */
  async remove(id: string, opts: { deleteProfile?: boolean } = {}): Promise<{ profileMovedTo: string | null }> {
    return this.exclusive(id, async () => {
      this.requireRecord(id);
      const rt = this.runtimes.get(id)!;
      if (!['STOPPED', 'ERROR', 'CRASHED'].includes(rt.state)) {
        throw new SessionError('CONFLICT', `Stop session ${id} before deleting it (state ${rt.state})`);
      }
      this.clearTimers(rt);
      await this.cleanupRuntime(rt);
      let profileMovedTo: string | null = null;
      if (opts.deleteProfile) {
        const trash = path.join(this.config.paths.data, 'trash');
        await fs.mkdir(trash, { recursive: true, mode: 0o700 });
        profileMovedTo = path.join(trash, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        if (await pathExists(this.sessionDir(id))) await fs.rename(this.sessionDir(id), profileMovedTo);
      }
      await this.deps.store.remove(id);
      this.runtimes.delete(id);
      this.log(id, 'info', `Session deleted${profileMovedTo ? `; profile moved to ${profileMovedTo}` : '; profile kept on disk'}`);
      this.deps.logs.forget(id);
      return { profileMovedTo };
    });
  }

  // ---------------------------------------------------------------- lifecycle

  start(id: string, reason: StartReason = 'manual'): Promise<SessionInfo> {
    this.requireRecord(id);
    return this.exclusive(id, async () => {
      await this.startLocked(id, reason);
      return this.get(id);
    });
  }

  stop(id: string, why = 'Stopped by operator'): Promise<SessionInfo> {
    this.requireRecord(id);
    return this.exclusive(id, async () => {
      await this.deps.store.update(id, { desiredState: 'STOPPED' });
      await this.stopLocked(id, why);
      return this.get(id);
    });
  }

  restart(id: string): Promise<SessionInfo> {
    this.requireRecord(id);
    return this.exclusive(id, async () => {
      const r = this.requireRecord(id);
      await this.deps.store.update(id, { restartCount: r.restartCount + 1 });
      await this.stopLocked(id, 'Restarting');
      await this.startLocked(id, 'restart');
      return this.get(id);
    });
  }

  async navigate(id: string, url?: string): Promise<SessionInfo> {
    const r = this.requireRecord(id);
    const target = url ?? r.startUrl;
    if (!isAllowedStartUrl(this.config, target)) throw new SessionError('INVALID', 'URL origin is not allowed');
    const browser = this.browser(id);
    if (!browser) throw new SessionError('CONFLICT', `Session ${id} is not running`);
    if (!browser.controllable) {
      throw new SessionError('CONFLICT', 'Navigate is not available in manual browser mode; use the address bar in the viewer');
    }
    try {
      await browser.navigate(target);
    } catch (err) {
      this.log(id, 'warn', `Navigation to ${safeUrl(target)} failed: ${(err as Error).message.split('\n')[0]}`);
      throw new SessionError('CONFLICT', 'Navigation failed; see session logs');
    }
    this.log(id, 'info', `Navigated to ${safeUrl(target)}`);
    return this.get(id);
  }

  /** Start sessions that were running (or marked auto-start) before the last shutdown. */
  async restoreOnBoot(): Promise<void> {
    const candidates = this.deps.store.list().filter((r) => r.desiredState === 'RUNNING' || r.autoStart);
    for (const [i, r] of candidates.entries()) {
      if (this.shuttingDown) return;
      if (i > 0 && this.config.recovery.bootStaggerMs > 0) await sleep(this.config.recovery.bootStaggerMs);
      this.log(r.id, 'info', 'Restoring session after server start');
      await this.start(r.id, 'boot').catch(() => undefined);
    }
  }

  /** Stop every browser for a graceful shutdown; desired states are kept for the next boot. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const rt of this.runtimes.values()) this.clearTimers(rt);
    await Promise.all(
      this.deps.store.list().map((r) => this.exclusive(r.id, () => this.stopLocked(r.id, 'Server shutting down')).catch(() => undefined)),
    );
    await this.deps.store.idle();
  }

  // ---------------------------------------------------------------- internals

  private async startLocked(id: string, reason: StartReason): Promise<void> {
    if (this.shuttingDown) throw new SessionError('CONFLICT', 'Server is shutting down');
    const record = this.requireRecord(id);
    const rt = this.runtimes.get(id)!;
    if (rt.state === 'RUNNING') return;
    const active = [...this.runtimes.values()].filter((r) => r.state === 'RUNNING' || r.state === 'STARTING').length;
    if (active >= this.config.maxSessions) {
      throw new SessionError('LIMIT_REACHED', `Cannot run more than ${this.config.maxSessions} sessions at once (MAX_SESSIONS)`);
    }
    if (rt.recoveryTimer) {
      clearTimeout(rt.recoveryTimer);
      rt.recoveryTimer = null;
    }
    if (reason === 'manual' || reason === 'restart') rt.recoveryAttempts = 0;
    // Claim the slot before the first await: starts of several sessions may run in
    // parallel (dashboard bulk actions) and must not get past MAX_SESSIONS together.
    rt.generation += 1;
    const generation = rt.generation;
    this.setState(id, rt, 'STARTING');

    const displayNumber = this.displayNumber(record);
    const mode = record.browserMode ?? 'playwright';
    const kind = record.browser ?? 'chromium';
    const extensions = this.enabledExtensions(record);
    try {
      if (reason === 'manual') await this.deps.store.update(id, { desiredState: 'RUNNING' });
      await this.cleanupRuntime(rt);
      this.log(id, 'info', `Starting (${reason})`);
      await this.waitLaunchTurn();
      if (this.shuttingDown) throw new Error('Server is shutting down');
      const resolved = await this.browsers.resolve(kind, mode);
      rt.display = await this.deps.displayDriver.start(
        {
          sessionId: id,
          displayNumber,
          width: this.config.display.width,
          height: this.config.display.height,
          depth: this.config.display.depth,
          runtimeDir: path.join(this.config.paths.runtime, id),
          timeoutMs: this.config.browser.startTimeoutMs,
        },
        {
          onFatalExit: (why) => this.handleUnexpectedExit(id, generation, why),
          onLog: (level, message) => this.log(id, level, message),
        },
      );
      rt.browser = await this.deps.browserDriver.launch(
        {
          sessionId: id,
          mode,
          browser: kind,
          executablePath: resolved.executablePath,
          profileDir: this.profileDir(id, kind),
          extensionDirs: extensions.map((e) => e.path),
          startUrl: record.startUrl,
          env: rt.display.env,
          width: this.config.display.width,
          height: this.config.display.height,
          startTimeoutMs: this.config.browser.startTimeoutMs,
          navigationTimeoutMs: this.config.browser.navigationTimeoutMs,
        },
        {
          onUnexpectedClose: (why) => this.handleUnexpectedExit(id, generation, why),
          onNavigate: (url) => {
            if (rt.generation !== generation) return;
            rt.currentUrl = url;
            rt.lastActivityAt = Date.now();
          },
          onLog: (level, message) => this.log(id, level, message),
        },
      );
    } catch (err) {
      const message = safeText((err as Error).message, 500) ?? 'Unknown start error';
      this.log(id, 'error', `Start failed: ${message}`);
      await this.cleanupRuntime(rt);
      this.setState(id, rt, 'ERROR');
      await this.deps.store.update(id, { lastError: message });
      if (reason === 'recovery' || reason === 'boot') this.scheduleRecovery(id, rt);
      throw new SessionError('START_FAILED', message);
    }

    if (rt.generation !== generation || rt.state !== 'STARTING') {
      // Crashed while starting; the crash handler already took over.
      throw new SessionError('START_FAILED', this.requireRecord(id).lastError ?? 'Browser exited during startup');
    }
    rt.startedAt = Date.now();
    rt.lastActivityAt = rt.startedAt;
    rt.currentUrl = rt.browser.currentUrl();
    this.setState(id, rt, 'RUNNING');
    await this.deps.store.update(id, { lastError: null, lastStartedAt: new Date(rt.startedAt).toISOString() });
    rt.stableTimer = setTimeout(() => {
      rt.recoveryAttempts = 0;
    }, STABLE_RESET_MS);
    rt.stableTimer.unref();
    this.log(id, 'info', `Running on display :${displayNumber}${rt.display?.vncSocketPath() ? ' with remote viewer' : ' (remote viewer unavailable)'}`);
    if (extensions.length) this.log(id, 'info', `Extensions loaded: ${extensions.map((e) => `${e.name} ${e.version}`).join(', ')}`);
    void this.refreshTitle(id);
  }

  private async stopLocked(id: string, why: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.clearTimers(rt);
    if (rt.state === 'STOPPED') return;
    if (!rt.browser && !rt.display) {
      // Nothing running (ERROR/CRASHED with resources already released).
      this.setState(id, rt, 'STOPPED');
      return;
    }
    this.setState(id, rt, 'STOPPING');
    this.emit('session-stopping', id);
    this.log(id, 'info', `${why}…`);
    await this.cleanupRuntime(rt);
    rt.startedAt = null;
    rt.resources = null;
    this.setState(id, rt, 'STOPPED');
    await this.deps.store.update(id, { lastStoppedAt: new Date().toISOString() });
    this.log(id, 'info', 'Stopped');
  }

  private handleUnexpectedExit(id: string, generation: number, reason: string): void {
    const rt = this.runtimes.get(id);
    if (!rt || rt.generation !== generation) return;
    if (rt.state !== 'RUNNING' && rt.state !== 'STARTING') return;
    const record = this.deps.store.get(id);
    if (!record) return;
    this.log(id, 'error', reason);
    this.setState(id, rt, 'CRASHED');
    this.emit('session-stopping', id);
    rt.startedAt = null;
    rt.resources = null;
    this.clearTimers(rt);
    void this.deps.store.update(id, { crashCount: record.crashCount + 1, lastError: safeText(reason, 500), lastStoppedAt: new Date().toISOString() });
    void this.exclusive(id, async () => {
      if (rt.generation === generation) await this.cleanupRuntime(rt);
    }).then(() => this.scheduleRecovery(id, rt));
  }

  private scheduleRecovery(id: string, rt: Runtime): void {
    const record = this.deps.store.get(id);
    const { recovery } = this.config;
    if (!record || this.shuttingDown || !recovery.enabled || record.desiredState !== 'RUNNING') return;
    if (rt.recoveryAttempts >= recovery.maxAttempts) {
      if (recovery.maxAttempts > 0) this.log(id, 'error', `Automatic recovery gave up after ${rt.recoveryAttempts} attempts; start the session manually`);
      return;
    }
    const delay = recovery.backoffMs * 2 ** rt.recoveryAttempts;
    rt.recoveryAttempts += 1;
    this.log(id, 'warn', `Automatic recovery attempt ${rt.recoveryAttempts}/${recovery.maxAttempts} in ${Math.round(delay / 1000)} s`);
    rt.recoveryTimer = setTimeout(() => {
      rt.recoveryTimer = null;
      if (rt.state === 'CRASHED' || rt.state === 'ERROR') void this.start(id, 'recovery').catch(() => undefined);
    }, delay);
    rt.recoveryTimer.unref();
  }

  private async cleanupRuntime(rt: Runtime): Promise<void> {
    const { browser, display } = rt;
    rt.browser = null;
    rt.display = null;
    if (browser) await browser.close(this.config.browser.shutdownTimeoutMs).catch(() => undefined);
    if (display) await display.stop().catch(() => undefined);
  }

  /**
   * Space browser launches BOOT_START_STAGGER_MS apart across all sessions, so a
   * bulk Start/Restart from the dashboard (sent all at once) does not start
   * several Chromiums on the same second. The turn is reserved synchronously.
   */
  private async waitLaunchTurn(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextLaunchAt);
    this.nextLaunchAt = at + this.config.recovery.bootStaggerMs;
    if (at > now) await sleep(at - now);
  }

  private clearTimers(rt: Runtime): void {
    if (rt.recoveryTimer) clearTimeout(rt.recoveryTimer);
    if (rt.stableTimer) clearTimeout(rt.stableTimer);
    rt.recoveryTimer = null;
    rt.stableTimer = null;
  }

  private exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  private setState(id: string, rt: Runtime, state: SessionState): void {
    rt.state = state;
    this.emit('state', id, state);
  }

  private log(id: string, level: 'info' | 'warn' | 'error', message: string): void {
    this.deps.logs.log(id, level, message);
  }

  private requireRecord(id: string): SessionRecord {
    const r = this.deps.store.get(id);
    if (!r) throw new SessionError('NOT_FOUND', `Session ${id} not found`);
    return r;
  }

  private newRuntime(): Runtime {
    return {
      state: 'STOPPED',
      generation: 0,
      display: null,
      browser: null,
      startedAt: null,
      lastActivityAt: null,
      currentUrl: null,
      pageTitle: null,
      recoveryAttempts: 0,
      recoveryTimer: null,
      stableTimer: null,
      resources: null,
    };
  }

  sessionDir(id: string): string {
    return path.join(this.config.paths.sessions, id);
  }

  /**
   * Each browser keeps its own profile: their formats and cookie encryption differ, and
   * opening one browser's profile with another can corrupt it. Chromium keeps the original
   * "profile" folder so existing sessions stay logged in.
   */
  profileDir(id: string, browser: BrowserKind = 'chromium'): string {
    return path.join(this.sessionDir(id), browser === 'chromium' ? 'profile' : `profile-${browser}`);
  }

  private checkBrowser(browser: BrowserKind, mode: BrowserMode): void {
    try {
      this.browsers.checkSelectable(browser, mode);
    } catch (err) {
      throw new SessionError('INVALID', (err as Error).message);
    }
  }

  private displayNumber(r: SessionRecord): number {
    return this.config.display.base + r.slot;
  }

  private health(rt: Runtime, viewer: boolean): SessionHealth {
    switch (rt.state) {
      case 'RUNNING':
        return viewer ? 'healthy' : 'degraded';
      case 'CRASHED':
      case 'ERROR':
        return 'unhealthy';
      case 'STOPPED':
        return 'unknown';
      default:
        return 'degraded';
    }
  }

  private enabledExtensions(r: SessionRecord): ExtensionInfo[] {
    return this.deps.extensions?.select(r.extensions) ?? [];
  }

  private toInfo(r: SessionRecord): SessionInfo {
    const rt = this.runtimes.get(r.id) ?? this.newRuntime();
    const viewer = rt.state === 'RUNNING' && !!rt.display?.vncSocketPath();
    const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
    return {
      id: r.id,
      label: r.label,
      state: rt.state,
      health: this.health(rt, viewer),
      startUrl: r.startUrl,
      autoStart: r.autoStart,
      browserMode: r.browserMode ?? 'playwright',
      browser: r.browser ?? 'chromium',
      controllable: rt.browser ? rt.browser.controllable : (r.browserMode ?? 'playwright') === 'playwright',
      display: this.displayNumber(r),
      createdAt: r.createdAt,
      startedAt: iso(rt.startedAt),
      stoppedAt: r.lastStoppedAt,
      lastActivityAt: iso(rt.lastActivityAt),
      currentUrl: rt.state === 'RUNNING' ? safeUrl(rt.currentUrl) : null,
      pageTitle: rt.state === 'RUNNING' ? rt.pageTitle : null,
      lastError: r.lastError,
      restartCount: r.restartCount,
      crashCount: r.crashCount,
      recoveryAttempts: rt.recoveryAttempts,
      uptimeSeconds: rt.startedAt ? Math.round((Date.now() - rt.startedAt) / 1000) : null,
      resources: rt.state === 'RUNNING' ? rt.resources : null,
      viewerAvailable: viewer,
      extensions: this.enabledExtensions(r).map((e) => e.id),
    };
  }
}
