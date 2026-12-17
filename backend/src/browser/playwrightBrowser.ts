import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { BROWSER_NAMES, type BrowserKind } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { findProcessesByArg, isAlive } from '../util/procfs.js';
import { safeUrl } from '../util/redact.js';
import { sleep, withTimeout } from '../util/time.js';
import type { BrowserDriver, BrowserEvents, BrowserHandle, BrowserLaunchOptions } from './types.js';

/**
 * Strategy: one Playwright *persistent context* per session, i.e. a separate
 * Chromium process tree with its own --user-data-dir. Playwright talks to it
 * over --remote-debugging-pipe, so no CDP/debug port is ever opened.
 */
export class PlaywrightBrowserDriver implements BrowserDriver {
  constructor(private readonly config: AppConfig['browser']) {}

  buildArgs(opts: BrowserLaunchOptions): string[] {
    return buildChromiumArgs(this.config, opts);
  }

  async launch(opts: BrowserLaunchOptions, events: BrowserEvents): Promise<BrowserHandle> {
    await fs.mkdir(opts.profileDir, { recursive: true, mode: 0o700 });
    await clearStaleProfileLock(opts.profileDir, events);
    await clearRestorableTabs(opts.profileDir);

    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(opts.profileDir, {
        headless: false,
        viewport: null,
        args: this.buildArgs(opts),
        // Playwright starts Chromium with --disable-extensions, which would block the uploaded
        // extensions (--load-extension) and ones installed by hand in the viewer.
        ignoreDefaultArgs: ['--disable-extensions'],
        env: { ...process.env, ...opts.env } as Record<string, string>,
        chromiumSandbox: this.config.sandbox,
        executablePath: opts.executablePath ?? this.config.executablePath,
        timeout: opts.startTimeoutMs,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
    } catch (err) {
      throw new Error(describeLaunchError(err as Error, this.config.sandbox, opts.browser ?? 'chromium'), { cause: err });
    }

    let closing = false;
    let closedReported = false;
    let currentUrl: string | null = null;
    let mainPid: number | null = null;
    const profileArg = `--user-data-dir=${opts.profileDir}`;
    const pids = await findProcessesByArg(profileArg).catch(() => [] as number[]);
    mainPid = pids[0] ?? null;

    const reportClose = (reason: string) => {
      if (closing || closedReported) return;
      closedReported = true;
      events.onUnexpectedClose(reason);
    };
    context.on('close', () => reportClose('Browser closed unexpectedly (process exited or last window was closed)'));

    const watchPage = (page: Page) => {
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) {
          currentUrl = frame.url();
          events.onNavigate(currentUrl);
        }
      });
      page.on('crash', () => events.onLog('error', `Page renderer crashed at ${safeUrl(page.url()) ?? 'unknown URL'}`));
    };
    context.pages().forEach(watchPage);
    context.on('page', watchPage);

    const mainPage = (): Page | null => context.pages().find((p) => !p.isClosed()) ?? null;

    const page = mainPage() ?? (await context.newPage());
    // Only one tab per session: close anything else Chromium opened at startup.
    for (const extra of context.pages()) if (extra !== page) await extra.close().catch(() => undefined);
    try {
      await page.goto(opts.startUrl, { timeout: opts.navigationTimeoutMs, waitUntil: 'domcontentloaded' });
      currentUrl = page.url();
    } catch (err) {
      // Keep the browser open so the operator can see the error page and retry manually.
      events.onLog('warn', `Initial navigation to ${safeUrl(opts.startUrl)} failed: ${firstLine((err as Error).message)}`);
      currentUrl = page.url();
    }

    return {
      controllable: true,
      pid: () => mainPid,
      currentUrl: () => mainPage()?.url() ?? currentUrl,
      title: async () => {
        const p = mainPage();
        if (!p) return null;
        try {
          return await withTimeout(p.title(), 2000, 'title timeout');
        } catch {
          return null;
        }
      },
      navigate: async (url: string) => {
        const p = mainPage() ?? (await context.newPage());
        await p.goto(url, { timeout: opts.navigationTimeoutMs, waitUntil: 'domcontentloaded' });
      },
      newPage: () => context.newPage(),
      close: async (timeoutMs: number) => {
        closing = true;
        try {
          await withTimeout(context.close(), timeoutMs, 'browser close timed out');
        } catch {
          events.onLog('warn', 'Browser did not close in time; sending SIGKILL');
          if (mainPid && isAlive(mainPid)) process.kill(mainPid, 'SIGKILL');
          await sleep(500);
        }
      },
    };
  }
}

/** Launch flags shared by both browser modes. Remote-debugging flags are always dropped. */
export function buildChromiumArgs(config: AppConfig['browser'], opts: Pick<BrowserLaunchOptions, 'width' | 'height' | 'extensionDirs'>): string[] {
  const args = [
    `--window-size=${opts.width},${opts.height}`,
    '--window-position=0,0',
    '--start-maximized',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
    '--password-store=basic',
  ];
  // Chromium only falls back to software WebGL (SwiftShader) on a machine without a GPU,
  // such as Xvfb on a VPS, when --enable-unsafe-swiftshader is set. Playwright adds it on its
  // own, a plain Chromium (manual mode) does not: without it the game canvas stays black.
  if (config.webglMode === 'auto') args.push('--enable-unsafe-swiftshader');
  if (config.webglMode === 'swiftshader') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  if (config.webglMode === 'gpu') args.push('--ignore-gpu-blocklist', '--enable-gpu-rasterization');
  for (const a of config.extraArgs) {
    // Never allow a debugging port to be opened through configuration.
    if (/^--remote-debugging-(port|address)/.test(a)) continue;
    args.push(a);
  }
  // Uploaded extensions (System → Extension). The flag takes a comma separated list, so a
  // folder with a comma in its path cannot be passed. Branded Google Chrome 137+ ignores
  // --load-extension; Chromium, Chrome for Testing, Brave and Opera honor it. No
  // --disable-extensions-except: extensions installed by hand in a profile keep working.
  const ext = (opts.extensionDirs ?? []).filter((d) => d && !d.includes(','));
  if (ext.length) args.push(`--load-extension=${ext.join(',')}`);
  return args;
}

/**
 * Chromium refuses to start when SingletonLock points at a live process.
 * If the lock owner is dead (crash, power loss) the lock is removed. If it is
 * alive *and* is a Chromium using exactly this profile, it is an orphan of a
 * previous backend run and is terminated. Nothing else is ever killed.
 */
export async function clearStaleProfileLock(profileDir: string, events: BrowserEvents): Promise<void> {
  const lock = path.join(profileDir, 'SingletonLock');
  let target: string;
  try {
    target = await fs.readlink(lock);
  } catch {
    return;
  }
  const [host, pidStr] = [target.slice(0, target.lastIndexOf('-')), target.slice(target.lastIndexOf('-') + 1)];
  const pid = Number(pidStr);
  const owners = await findProcessesByArg(`--user-data-dir=${profileDir}`);
  if (host === os.hostname() && owners.length > 0) {
    for (const p of owners) {
      events.onLog('warn', `Terminating orphaned Chromium (PID ${p}) still using this session's profile`);
      try {
        process.kill(p, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    await sleep(1500);
    for (const p of owners) if (isAlive(p)) process.kill(p, 'SIGKILL');
  } else if (host === os.hostname() && Number.isInteger(pid) && isAlive(pid)) {
    throw new Error(`Profile is locked by running PID ${pid} that is not a Chromium for this session; refusing to touch it`);
  }
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) await fs.rm(path.join(profileDir, f), { force: true });
}

/**
 * Chromium reopens the tabs of the previous run whenever that run did not end with
 * a normal window close (SIGINT/SIGTERM from stop, a crash, a reboot), and then adds
 * the start URL as one more tab, so every Start/Restart left one tab more. The saved
 * tab list lives in <profile>/Default/Sessions (older builds: "Current Session" etc.);
 * removing it makes each start open just the configured URL. Cookies, localStorage
 * and the login are stored elsewhere in the profile and are not touched.
 */
export async function clearRestorableTabs(profileDir: string): Promise<void> {
  const dir = path.join(profileDir, 'Default');
  for (const f of ['Sessions', 'Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
    await fs.rm(path.join(dir, f), { recursive: true, force: true });
  }
}

function firstLine(msg: string): string {
  return msg.split('\n')[0] ?? msg;
}

export function describeLaunchError(err: Error, sandbox: boolean, browser: BrowserKind = 'chromium'): string {
  const msg = err.message;
  const name = BROWSER_NAMES[browser];
  if (/Executable doesn't exist/i.test(msg)) {
    return browser === 'chromium' ? 'Chromium is not installed for Playwright. Run: npx playwright install chromium' : `${name} executable not found. Run: sudo scripts/install-browser.sh ${browser}`;
  }
  if (sandbox && /(sandbox|namespace|zygote|No usable sandbox)/i.test(msg)) {
    return browser === 'chromium'
      ? 'Chromium sandbox failed to start. On Ubuntu 24.04 install the AppArmor profile from deploy/apparmor (see docs/troubleshooting.md); as a last resort set CHROMIUM_SANDBOX=false.'
      : `${name} sandbox failed to start. On Ubuntu 24.04 check that an AppArmor profile with "userns" covers its executable (see docs/troubleshooting.md, "Brave/Opera/Chrome").`;
  }
  if (/Missing X server|cannot open display/i.test(msg)) return `${name} could not connect to its X display.`;
  if (/error while loading shared libraries/i.test(msg)) return `${name} system libraries are missing. Run: sudo npx playwright install-deps chromium`;
  if (browser !== 'chromium' && /(Protocol error|Target closed|browserType\.launch)/i.test(msg)) {
    return `${name} did not accept the Playwright automation channel (${firstLine(msg)}). Use Manual browser mode for this browser.`;
  }
  return `Browser launch failed: ${firstLine(msg)}`;
}
