/**
 * Integration tests against real Xvfb + x11vnc + Playwright Chromium.
 * Skipped automatically when the X tools are not installed.
 */
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { PlaywrightBrowserDriver } from '../../src/browser/playwrightBrowser.js';
import { XvfbDisplayDriver } from '../../src/display/xvfbDisplay.js';
import { SessionManager } from '../../src/sessions/manager.js';
import { SessionLogRegistry } from '../../src/sessions/sessionLogs.js';
import { SessionStore } from '../../src/sessions/store.js';
import type { AppConfig } from '../../src/config.js';
import { findProcessesByArg, isAlive } from '../../src/util/procfs.js';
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

async function makeManager(config: AppConfig) {
  const store = new SessionStore(config.paths.state);
  await store.load();
  const logs = new SessionLogRegistry(null, silentLogger);
  const manager = new SessionManager({
    config,
    store,
    logs,
    displayDriver: new XvfbDisplayDriver(config.display),
    browserDriver: new PlaywrightBrowserDriver(config.browser),
    logger: silentLogger,
  });
  await manager.init();
  return { manager, logs };
}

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

/** Read the fixture's visit counter / storage from inside the session's own profile. */
async function storageOf(manager: SessionManager, id: string, url: string) {
  const page = await manager.browser(id)!.newPage();
  try {
    await page.goto(url);
    return await page.evaluate(() => ({ visits: Number(localStorage.getItem('visits')), marker: localStorage.getItem('marker'), cookie: document.cookie }));
  } finally {
    await page.close();
  }
}

describe.skipIf(!available)('real Chromium sessions on private X displays', () => {
  let fixture: Awaited<ReturnType<typeof startFixtureServer>>;
  let config: AppConfig;
  let manager: SessionManager;

  beforeAll(async () => {
    fixture = await startFixtureServer();
    config = testConfig(await hashPassword(TEST_PASSWORD, { N: 1024 }), {
      GAME_URL: fixture.url,
      DISPLAY_BASE: '170',
      CHROMIUM_SANDBOX: isRoot ? 'false' : 'true',
      WINDOW_MANAGER: has('xfwm4') && has('dbus-run-session') ? 'xfwm4' : 'none',
      AUTO_RECOVERY: 'false',
    });
    ({ manager } = await makeManager(config));
    await manager.create({ id: 'A' });
    await manager.create({ id: 'B' });
  }, 60_000);

  afterAll(async () => {
    await manager?.shutdown();
    await fixture?.close();
  });

  it('runs two sessions at once on separate displays with working VNC sockets', async () => {
    await manager.start('A');
    await manager.start('B');
    const a = manager.get('A');
    const b = manager.get('B');
    expect(a.state).toBe('RUNNING');
    expect(b.state).toBe('RUNNING');
    expect(a.display).not.toBe(b.display);
    expect(a.viewerAvailable && b.viewerAvailable).toBe(true);
    expect(a.currentUrl).toBe(fixture.url);
    expect(await readRfbBanner(manager.vncSocketPath('A')!)).toMatch(/^RFB 003\.00\d\n/);
    expect(await readRfbBanner(manager.vncSocketPath('B')!)).toMatch(/^RFB 003\.00\d\n/);
  }, 90_000);

  it('keeps cookies and localStorage independent per session', async () => {
    const pageA = await manager.browser('A')!.newPage();
    await pageA.goto(fixture.url);
    await pageA.evaluate(() => localStorage.setItem('marker', 'only-in-A'));
    const cookieA = await pageA.evaluate(() => document.cookie);
    await pageA.close();

    const sb = await storageOf(manager, 'B', fixture.url);
    expect(sb.marker).toBeNull();
    expect(sb.cookie).not.toBe(cookieA);
    expect((await storageOf(manager, 'A', fixture.url)).marker).toBe('only-in-A');
  }, 60_000);

  it('can report WebGL support under Xvfb', async () => {
    const page = await manager.browser('A')!.newPage();
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl');
      if (!gl) return null;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'webgl';
    });
    await page.close();
    // Recorded for docs; software rendering (SwiftShader) is expected without a GPU.
    console.log(`[integration] WebGL renderer: ${renderer}`);
    expect(renderer).not.toBeNull();
  }, 30_000);

  it('stopping one session leaves the other running', async () => {
    await manager.stop('B');
    expect(manager.state('B')).toBe('STOPPED');
    expect(manager.state('A')).toBe('RUNNING');
    expect(await readRfbBanner(manager.vncSocketPath('A')!)).toMatch(/^RFB/);
  }, 60_000);

  it('profiles persist across a stop/start of the browser', async () => {
    await manager.stop('A');
    await manager.start('A');
    expect((await storageOf(manager, 'A', fixture.url)).marker).toBe('only-in-A');
  }, 90_000);

  it('detects a killed Chromium as a crash', async () => {
    const [pid] = await findProcessesByArg(`--user-data-dir=${manager.profileDir('A')}`);
    expect(pid).toBeDefined();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => manager.state('A') === 'CRASHED', 15_000);
    expect(manager.get('A').crashCount).toBe(1);
    expect(manager.get('A').lastError).toMatch(/unexpectedly/);
  }, 30_000);

  it('restarts a crashed session and leaves no stray processes after shutdown', async () => {
    await manager.restart('A');
    expect(manager.state('A')).toBe('RUNNING');
    const xPids = manager.sessionPids('A');
    expect(xPids.length).toBeGreaterThan(0);
    await manager.shutdown();
    await waitFor(() => xPids.every((p) => !isAlive(p)), 10_000);
    expect(await findProcessesByArg(`--user-data-dir=${manager.profileDir('A')}`)).toEqual([]);
  }, 90_000);
});
