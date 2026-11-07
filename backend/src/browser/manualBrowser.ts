import { promises as fs } from 'node:fs';
import { chromium } from 'playwright';
import { BROWSER_NAMES, type BrowserMode } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { ManagedProcess, waitForSpawn } from '../util/managedProcess.js';
import { safeUrl } from '../util/redact.js';
import { sleep } from '../util/time.js';
import { buildChromiumArgs, clearRestorableTabs, clearStaleProfileLock, describeLaunchError } from './playwrightBrowser.js';
import type { BrowserDriver, BrowserEvents, BrowserHandle, BrowserLaunchOptions } from './types.js';

/** How long Chromium must stay up after spawning before the start counts as successful. */
const STARTUP_GRACE_MS = 2000;

/**
 * Strategy for browser mode "manual": the same Chromium build, profile directory and
 * X display as the Playwright mode, started as a plain process. There is no
 * --remote-debugging-pipe and none of Playwright's automation switches
 * (--enable-automation etc.), so the browser behaves like one a person launched.
 * The backend can only start, watch and stop it; everything else happens in the viewer.
 */
export class ManualBrowserDriver implements BrowserDriver {
  constructor(private readonly config: AppConfig['browser']) {}

  buildArgs(opts: BrowserLaunchOptions): string[] {
    const args = buildChromiumArgs(this.config, opts);
    // Keep timers and rendering at full speed when the window is not focused, as Playwright
    // does: a game in a session nobody is watching keeps running.
    args.push('--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows');
    args.push(`--user-data-dir=${opts.profileDir}`);
    if (!this.config.sandbox) args.push('--no-sandbox');
    args.push(opts.startUrl);
    return args;
  }

  executable(opts?: Pick<BrowserLaunchOptions, 'executablePath'>): string {
    return opts?.executablePath ?? this.config.executablePath ?? chromium.executablePath();
  }

  async launch(opts: BrowserLaunchOptions, events: BrowserEvents): Promise<BrowserHandle> {
    await fs.mkdir(opts.profileDir, { recursive: true, mode: 0o700 });
    await clearStaleProfileLock(opts.profileDir, events);
    await clearRestorableTabs(opts.profileDir);

    const kind = opts.browser ?? 'chromium';
    const name = BROWSER_NAMES[kind];
    const proc = new ManagedProcess(`${kind}:${opts.sessionId}`, this.executable(opts), this.buildArgs(opts), {
      env: { ...process.env, ...opts.env },
    });
    await waitForSpawn(proc);
    const early = await Promise.race([proc.exited.then(() => true), sleep(STARTUP_GRACE_MS).then(() => false)]);
    if (early || !proc.running) {
      throw new Error(describeLaunchError(new Error(proc.stderr() || `${name} exited during startup`), this.config.sandbox, kind));
    }

    let closing = false;
    void proc.exited.then(({ code, signal }) => {
      if (closing) return;
      events.onUnexpectedClose(`Browser closed unexpectedly (exit ${signal ?? code})`);
    });
    events.onLog('info', `${name} started in manual mode (no automation channel) at ${safeUrl(opts.startUrl)}`);

    const unsupported = (what: string) => Promise.reject(new Error(`${what} is not available in manual browser mode`));
    return {
      controllable: false,
      pid: () => proc.pid ?? null,
      // Without an automation channel the backend cannot see the page; the viewer shows it.
      currentUrl: () => null,
      title: async () => null,
      navigate: () => unsupported('Navigate'),
      newPage: () => unsupported('Opening a tab'),
      close: async (timeoutMs: number) => {
        closing = true;
        // SIGINT makes Chromium quit like Ctrl+Q and write cookies/storage to disk;
        // with SIGTERM it exits without flushing recent cookies (a fresh game login
        // would be lost). ManagedProcess sends SIGKILL if it is still running after timeoutMs.
        await proc.stop(timeoutMs, 'SIGINT');
      },
    };
  }
}

/** Picks the strategy per session from BrowserLaunchOptions.mode. */
export class ModeBrowserDriver implements BrowserDriver {
  constructor(private readonly drivers: Record<BrowserMode, BrowserDriver>) {}

  launch(opts: BrowserLaunchOptions, events: BrowserEvents): Promise<BrowserHandle> {
    return this.drivers[opts.mode].launch(opts, events);
  }
}
