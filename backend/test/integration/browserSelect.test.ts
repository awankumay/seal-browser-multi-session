/**
 * Per-session browser choice against real Xvfb + x11vnc: a session set to "chrome" starts
 * the Google Chrome executable found by the BrowserRegistry, in its own profile folder,
 * while a Chromium session keeps the original one. Skipped unless the X tools and a
 * Google Chrome package are installed (Brave/Opera are tested the same way on a server).
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { ManualBrowserDriver, ModeBrowserDriver } from '../../src/browser/manualBrowser.js';
import { PlaywrightBrowserDriver } from '../../src/browser/playwrightBrowser.js';
import { BROWSER_CANDIDATES, BrowserRegistry, systemProbe } from '../../src/browser/registry.js';
import { XvfbDisplayDriver } from '../../src/display/xvfbDisplay.js';
import { SessionManager } from '../../src/sessions/manager.js';
import { SessionLogRegistry } from '../../src/sessions/sessionLogs.js';
import { SessionStore } from '../../src/sessions/store.js';
import type { AppConfig } from '../../src/config.js';
import { findProcessesByArg, readCmdline } from '../../src/util/procfs.js';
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

const chromePath = BROWSER_CANDIDATES.chrome.find((p) => {
  try {
    return realpathSync(p) !== '';
  } catch {
    return false;
  }
});
const available = has('Xvfb') && has('x11vnc') && has('xauth') && chromePath !== undefined;
const isRoot = process.getuid?.() === 0;

describe.skipIf(!available)('browser selection with a real browser', () => {
  let fixture: Awaited<ReturnType<typeof startFixtureServer>>;
  let config: AppConfig;
  let manager: SessionManager;

  const procsOf = async (profileDir: string) => {
    const pids = await findProcessesByArg(`--user-data-dir=${profileDir}`);
    return Promise.all(pids.map(async (pid) => ({ pid, args: await readCmdline(pid) })));
  };

  beforeAll(async () => {
    fixture = await startFixtureServer();
    config = testConfig(await hashPassword(TEST_PASSWORD, { N: 1024 }), {
      GAME_URL: fixture.url,
      DISPLAY_BASE: '190',
      CHROMIUM_SANDBOX: isRoot ? 'false' : 'true',
      WINDOW_MANAGER: 'none',
      AUTO_RECOVERY: 'false',
    });
    const browsers = new BrowserRegistry(config.browser, systemProbe);
    await browsers.scan();
    const store = new SessionStore(config.paths.state);
    await store.load();
    manager = new SessionManager({
      config,
      store,
      logs: new SessionLogRegistry(null, silentLogger),
      displayDriver: new XvfbDisplayDriver(config.display),
      browserDriver: new ModeBrowserDriver({ playwright: new PlaywrightBrowserDriver(config.browser), manual: new ManualBrowserDriver(config.browser) }),
      browsers,
      logger: silentLogger,
    });
    await manager.init();
  }, 60_000);

  afterAll(async () => {
    await manager?.shutdown();
    await fixture?.close();
  });

  it('starts Google Chrome in manual mode in its own profile and keeps its login across restarts', async () => {
    await manager.create({ id: 'G', browser: 'chrome', browserMode: 'manual', startUrl: `${fixture.url}probe.html` });
    await manager.start('G');
    await waitFor(() => fixture.probes.length >= 1, 20_000);
    expect(fixture.probes[0]).toMatchObject({ webdriver: 'false', webgl: 'yes' });

    const procs = await procsOf(manager.profileDir('G', 'chrome'));
    expect(procs.length).toBeGreaterThan(0);
    expect(manager.profileDir('G', 'chrome')).toMatch(/profile-chrome$/);
    // The registry picked the Chrome package's executable for this session.
    expect(manager.browsers.list().find((b) => b.kind === 'chrome')?.path).toBe(chromePath);
    expect((await procsOf(manager.profileDir('G'))).length).toBe(0);

    await manager.stop('G');
    const before = fixture.probes.length;
    await manager.start('G');
    await waitFor(() => fixture.probes.length > before, 20_000);
    expect(fixture.probes.at(-1)?.cookie).toBe(fixture.probes[0]?.cookie);
    await manager.stop('G');
  }, 90_000);

  it('starts Google Chrome under Playwright when the session uses Playwright mode', async () => {
    await manager.update('G', { browserMode: 'playwright' });
    const before = fixture.probes.length;
    await manager.start('G');
    await waitFor(() => fixture.probes.length > before, 20_000);
    expect(fixture.probes.at(-1)).toMatchObject({ webdriver: 'true', webgl: 'yes' });
    expect(manager.get('G')).toMatchObject({ state: 'RUNNING', browser: 'chrome', controllable: true });
    await manager.stop('G');
  }, 90_000);

  it('gives a new login when a session switches browser, and the old one back when it switches back', async () => {
    await manager.create({ id: 'S', browserMode: 'manual', startUrl: `${fixture.url}probe.html` });
    let n = fixture.probes.length;
    await manager.start('S');
    await waitFor(() => fixture.probes.length > n, 20_000);
    const chromiumCookie = fixture.probes.at(-1)?.cookie;
    await manager.stop('S');

    await manager.update('S', { browser: 'chrome' });
    n = fixture.probes.length;
    await manager.start('S');
    await waitFor(() => fixture.probes.length > n, 20_000);
    expect(fixture.probes.at(-1)?.cookie).not.toBe(chromiumCookie);
    await manager.stop('S');

    await manager.update('S', { browser: 'chromium' });
    n = fixture.probes.length;
    await manager.start('S');
    await waitFor(() => fixture.probes.length > n, 20_000);
    expect(fixture.probes.at(-1)?.cookie).toBe(chromiumCookie);
  }, 120_000);
});
