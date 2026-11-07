import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { BrowserRegistry, type BrowserProbe } from '../../src/browser/registry.js';
import { SessionManager } from '../../src/sessions/manager.js';
import { SessionLogRegistry } from '../../src/sessions/sessionLogs.js';
import { SessionStore } from '../../src/sessions/store.js';
import type { AppConfig } from '../../src/config.js';
import { FakeBrowserDriver, FakeDisplayDriver, TEST_PASSWORD, silentLogger, testConfig } from '../helpers/fakes.js';

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

/** A probe that pretends exactly the given files are installed. */
function fakeProbe(installed: Record<string, string>): BrowserProbe & { files: Record<string, string> } {
  const files = { ...installed };
  return {
    files,
    executable: async (f) => f in files,
    version: async (f) => files[f] ?? null,
  };
}

async function makeManager(config: AppConfig, browsers: BrowserRegistry) {
  const store = new SessionStore(config.paths.state);
  await store.load();
  const logs = new SessionLogRegistry(null, silentLogger);
  const browser = new FakeBrowserDriver();
  const manager = new SessionManager({ config, store, logs, browserDriver: browser, displayDriver: new FakeDisplayDriver(), browsers, logger: silentLogger });
  await manager.init();
  return { manager, browser, logs };
}

describe('BrowserRegistry', () => {
  it('finds browsers at their package locations and reads their versions', async () => {
    const config = testConfig(hash);
    const probe = fakeProbe({ '/opt/brave.com/brave/brave': 'Brave Browser 141.1.84.112', '/usr/bin/opera': 'Opera 123.0.5669.23' });
    const reg = new BrowserRegistry(config.browser, probe);
    await reg.scan();
    const byKind = Object.fromEntries(reg.list().map((b) => [b.kind, b]));
    expect(byKind.brave).toMatchObject({ available: true, path: '/opt/brave.com/brave/brave', version: 'Brave Browser 141.1.84.112', modes: ['playwright', 'manual'] });
    expect(byKind.opera).toMatchObject({ available: true, path: '/usr/bin/opera', modes: ['manual'] });
    expect(byKind.chrome).toMatchObject({ available: false, path: null });
    // Chromium stays selectable even when the probe cannot see it.
    expect(byKind.chromium!.available).toBe(true);
  });

  it('uses BROWSER_PATH_<KIND> instead of the search list', async () => {
    const config = testConfig(hash, { BROWSER_PATH_BRAVE: '/srv/brave/brave' });
    const reg = new BrowserRegistry(config.browser, fakeProbe({ '/usr/bin/brave-browser': 'x', '/srv/brave/brave': 'Brave custom' }));
    await reg.scan();
    expect(reg.list().find((b) => b.kind === 'brave')).toMatchObject({ path: '/srv/brave/brave', version: 'Brave custom' });
  });

  it('refuses modes a browser does not support and missing browsers', async () => {
    const config = testConfig(hash);
    const reg = new BrowserRegistry(config.browser, fakeProbe({ '/usr/bin/opera': 'Opera' }));
    await reg.scan();
    expect(() => reg.checkSelectable('opera', 'playwright')).toThrow(/manual mode/);
    expect(() => reg.checkSelectable('opera', 'manual')).not.toThrow();
    expect(() => reg.checkSelectable('brave', 'manual')).toThrow(/not installed/);
    await expect(reg.resolve('brave', 'manual')).rejects.toThrow(/install-browser\.sh brave/);
  });
});

describe('SessionManager with browser selection', () => {
  it('creates a session with the chosen browser and launches its executable with its own profile', async () => {
    const config = testConfig(hash);
    const reg = new BrowserRegistry(config.browser, fakeProbe({ '/usr/bin/brave-browser': 'Brave' }));
    await reg.scan();
    const { manager, browser } = await makeManager(config, reg);
    const s = await manager.create({ id: 'A', browser: 'brave', browserMode: 'manual' });
    expect(s.browser).toBe('brave');
    await manager.start('A');
    expect(browser.launches[0]).toMatchObject({ browser: 'brave', executablePath: '/usr/bin/brave-browser', mode: 'manual' });
    expect(browser.launches[0]!.profileDir).toBe(manager.profileDir('A', 'brave'));
    expect(manager.profileDir('A', 'brave')).toMatch(/[/\\]A[/\\]profile-brave$/);
    expect(manager.profileDir('A')).toMatch(/[/\\]A[/\\]profile$/);
  });

  it('rejects an uninstalled browser or an unsupported mode with a 400-class error', async () => {
    const config = testConfig(hash);
    const reg = new BrowserRegistry(config.browser, fakeProbe({ '/usr/bin/opera': 'Opera' }));
    await reg.scan();
    const { manager } = await makeManager(config, reg);
    await expect(manager.create({ id: 'A', browser: 'brave' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(manager.create({ id: 'A', browser: 'opera', browserMode: 'playwright' })).rejects.toMatchObject({ code: 'INVALID' });
    await manager.create({ id: 'A', browser: 'opera', browserMode: 'manual' });
    await expect(manager.update('A', { browserMode: 'playwright' })).rejects.toMatchObject({ code: 'INVALID' });
    // Switching to Chromium first makes Playwright mode valid again.
    expect(await manager.update('A', { browser: 'chromium', browserMode: 'playwright' })).toMatchObject({ browser: 'chromium', browserMode: 'playwright' });
  });

  it('fails the start with a clear error when the browser was removed after the session was set up', async () => {
    const config = testConfig(hash, { AUTO_RECOVERY: 'false' });
    const probe = fakeProbe({ '/usr/bin/brave-browser': 'Brave' });
    const reg = new BrowserRegistry(config.browser, probe);
    await reg.scan();
    const { manager, browser } = await makeManager(config, reg);
    await manager.create({ id: 'A', browser: 'brave', browserMode: 'manual' });
    delete probe.files['/usr/bin/brave-browser'];
    await expect(manager.start('A')).rejects.toMatchObject({ code: 'START_FAILED' });
    expect(manager.get('A')).toMatchObject({ state: 'ERROR' });
    expect(manager.get('A').lastError).toMatch(/Brave is not installed/);
    expect(browser.launches).toHaveLength(0);
    expect(reg.list().find((b) => b.kind === 'brave')!.available).toBe(false);
  });

  it('treats sessions saved before browser selection as Chromium', async () => {
    const config = testConfig(hash);
    const { manager } = await makeManager(config, new BrowserRegistry(config.browser, fakeProbe({})));
    await manager.create({ id: 'A' });
    expect(manager.get('A').browser).toBe('chromium');
  });
});
