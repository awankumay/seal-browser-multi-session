/**
 * Browser mode "manual" against real Xvfb + x11vnc + Chromium: a plain Chromium
 * process without an automation channel, next to a Playwright-controlled one.
 * Skipped automatically when the X tools are not installed.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { ManualBrowserDriver, ModeBrowserDriver } from '../../src/browser/manualBrowser.js';
import { PlaywrightBrowserDriver } from '../../src/browser/playwrightBrowser.js';
import { XvfbDisplayDriver } from '../../src/display/xvfbDisplay.js';
import { SessionManager } from '../../src/sessions/manager.js';
import { SessionLogRegistry } from '../../src/sessions/sessionLogs.js';
import { SessionStore } from '../../src/sessions/store.js';
import type { AppConfig } from '../../src/config.js';
import { findProcessesByArg, isAlive, readCmdline } from '../../src/util/procfs.js';
import { TEST_PASSWORD, silentLogger, testConfig, waitFor } from '../helpers/fakes.js';
import { startFixtureServer } from '../helpers/fixtureServer.js';

function has(cmd: string): boolean {
  try {
    execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const available = has('Xvfb') && has('x11vnc') && has('xauth');
const isRoot = process.getuid?.() === 0;

async function readRfbBanner(socketPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(socketPath);
    s.once('data', (d) => {
      resolve(d.toString('latin1'));
      s.destroy();
    });
    s.once('error', reject);
  });
}

describe.skipIf(!available)('manual browser mode', () => {
  let fixture: Awaited<ReturnType<typeof startFixtureServer>>;
  let config: AppConfig;
  let manager: SessionManager;

  const chromiumOf = async (id: string) => {
    const pids = await findProcessesByArg(`--user-data-dir=${manager.profileDir(id)}`);
    return Promise.all(pids.map(async (pid) => ({ pid, args: await readCmdline(pid) })));
  };

  beforeAll(async () => {
    fixture = await startFixtureServer();
    config = testConfig(await hashPassword(TEST_PASSWORD, { N: 1024 }), {
      GAME_URL: fixture.url,
      DISPLAY_BASE: '180',
      CHROMIUM_SANDBOX: isRoot ? 'false' : 'true',
      WINDOW_MANAGER: has('xfwm4') && has('dbus-run-session') ? 'xfwm4' : 'none',
      AUTO_RECOVERY: 'false',
    });
    const store = new SessionStore(config.paths.state);
    await store.load();
    manager = new SessionManager({
      config,
      store,
      logs: new SessionLogRegistry(null, silentLogger),
      displayDriver: new XvfbDisplayDriver(config.display),
      browserDriver: new ModeBrowserDriver({
        playwright: new PlaywrightBrowserDriver(config.browser),
        manual: new ManualBrowserDriver(config.browser),
      }),
      logger: silentLogger,
    });
    await manager.init();
    await manager.create({ id: 'M', browserMode: 'manual', startUrl: `${fixture.url}probe.html` });
    await manager.create({ id: 'P', browserMode: 'playwright', startUrl: `${fixture.url}probe.html` });
  }, 60_000);

  afterAll(async () => {
    await manager?.shutdown();
    await fixture?.close();
  });

  it('runs a plain Chromium with no automation flag next to a Playwright session', async () => {
    await manager.start('M');
    await waitFor(() => fixture.probes.length >= 1, 20_000);
    expect(fixture.probes[0]?.webdriver).toBe('false');
    expect(fixture.probes[0]?.cookie).toMatch(/^fixture=\w+$/);
    // Software WebGL must work without a GPU (Xvfb), otherwise the game canvas stays black.
    expect(fixture.probes[0]?.webgl).toBe('yes');

    await manager.start('P');
    await waitFor(() => fixture.probes.length >= 2, 20_000);
    // The Playwright-controlled browser announces itself as automated; manual mode does not.
    expect(fixture.probes[1]?.webdriver).toBe('true');
    expect(fixture.probes[1]?.webgl).toBe('yes');

    const m = manager.get('M');
    expect(m).toMatchObject({ state: 'RUNNING', browserMode: 'manual', controllable: false, viewerAvailable: true });
    expect(await readRfbBanner(manager.vncSocketPath('M')!)).toMatch(/^RFB 003\.00\d\n/);

    const procs = await chromiumOf('M');
    expect(procs.length).toBeGreaterThan(0);
    for (const p of procs) {
      expect(p.args.some((a) => /^--(enable-automation|remote-debugging)/.test(a))).toBe(false);
    }
    const playwrightProcs = await chromiumOf('P');
    expect(playwrightProcs.some((p) => p.args.includes('--remote-debugging-pipe'))).toBe(true);
  }, 90_000);

  it('stops cleanly and keeps the profile (cookie survives a restart)', async () => {
    await manager.stop('M');
    expect(manager.state('M')).toBe('STOPPED');
    expect((await chromiumOf('M')).length).toBe(0);
    expect(manager.state('P')).toBe('RUNNING');

    const before = fixture.probes.length;
    await manager.start('M');
    await waitFor(() => fixture.probes.length > before, 20_000);
    // Same cookie as on the first run: the profile on disk was reused.
    expect(fixture.probes.at(-1)).toEqual({ webdriver: 'false', cookie: fixture.probes[0]?.cookie, webgl: 'yes' });
  }, 90_000);

  it('does not bring back the previous run\'s tabs on start, but keeps the login', async () => {
    await manager.stop('M');
    // Chromium saved the tab list of the run that was just stopped; on the next start it would
    // reopen those tabs and add the start URL as one more (one extra tab per Start/Restart).
    const sessions = path.join(manager.profileDir('M'), 'Default', 'Sessions');
    expect((await fs.readdir(sessions)).length).toBeGreaterThan(0);
    await fs.writeFile(path.join(sessions, 'Session_planted'), 'old tabs');

    const before = fixture.probes.length;
    await manager.start('M');
    await waitFor(() => fixture.probes.length > before, 20_000);
    expect(await fs.readdir(sessions).catch(() => [])).not.toContain('Session_planted');
    expect(fixture.probes.at(-1)?.cookie).toBe(fixture.probes[0]?.cookie);
  }, 60_000);

  it('detects the browser being killed as a crash', async () => {
    const pid = manager.get('M').state === 'RUNNING' ? manager.browser('M')!.pid() : null;
    expect(pid).not.toBeNull();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => manager.state('M') === 'CRASHED', 15_000);
    expect(isAlive(pid!)).toBe(false);
    expect(manager.get('M').lastError).toMatch(/closed unexpectedly/);
  }, 30_000);
});
