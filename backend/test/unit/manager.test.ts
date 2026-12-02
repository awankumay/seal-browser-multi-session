import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { SessionManager } from '../../src/sessions/manager.js';
import { SessionLogRegistry } from '../../src/sessions/sessionLogs.js';
import { SessionStore } from '../../src/sessions/store.js';
import type { AppConfig } from '../../src/config.js';
import { FakeBrowserDriver, FakeDisplayDriver, TEST_PASSWORD, silentLogger, testConfig, waitFor } from '../helpers/fakes.js';

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

async function makeManager(config: AppConfig, browser = new FakeBrowserDriver(), display = new FakeDisplayDriver()) {
  const store = new SessionStore(config.paths.state);
  await store.load();
  const logs = new SessionLogRegistry(null, silentLogger);
  const manager = new SessionManager({ config, store, logs, browserDriver: browser, displayDriver: display, logger: silentLogger });
  await manager.init();
  return { manager, store, logs, browser, display };
}

describe('SessionManager', () => {
  it('detects a crash and recovers automatically', async () => {
    const { manager, browser, logs } = await makeManager(testConfig(hash));
    await manager.create({ id: 'A' });
    await manager.start('A');
    browser.crash('A', 'Browser closed unexpectedly (process exited)');
    expect(manager.state('A')).toBe('CRASHED');
    expect(manager.get('A')).toMatchObject({ crashCount: 1, lastError: 'Browser closed unexpectedly (process exited)', health: 'unhealthy' });
    await waitFor(() => manager.state('A') === 'RUNNING');
    expect(browser.launches).toHaveLength(2);
    expect(manager.get('A').recoveryAttempts).toBe(1);
    expect(logs.get('A').some((e) => e.message.includes('Automatic recovery attempt 1/3'))).toBe(true);
  });

  it('detects the X server dying as a crash', async () => {
    const display = new FakeDisplayDriver();
    const { manager } = await makeManager(testConfig(hash, { AUTO_RECOVERY: 'false' }), undefined, display);
    await manager.create({ id: 'A' });
    await manager.start('A');
    display.events.get('A')!.onFatalExit('X server :101 exited (code=1)');
    expect(manager.state('A')).toBe('CRASHED');
    await new Promise((r) => setTimeout(r, 300));
    expect(manager.state('A')).toBe('CRASHED'); // recovery disabled
  });

  it('gives up after MAX_RECOVERY_ATTEMPTS', async () => {
    const browser = new FakeBrowserDriver();
    const { manager, logs } = await makeManager(testConfig(hash, { MAX_RECOVERY_ATTEMPTS: '2', RECOVERY_BACKOFF_MS: '100' }), browser);
    await manager.create({ id: 'A' });
    await manager.start('A');
    // Every subsequent launch fails.
    const realLaunch = browser.launch.bind(browser);
    browser.launch = async () => {
      throw new Error('boom');
    };
    browser.events.get('A')!.onUnexpectedClose('crash');
    await waitFor(() => logs.get('A').some((e) => e.message.includes('gave up')), 3000);
    expect(manager.state('A')).toBe('ERROR');
    browser.launch = realLaunch;
  });

  it('does not recover a session the operator stopped', async () => {
    const browser = new FakeBrowserDriver();
    const { manager } = await makeManager(testConfig(hash), browser);
    await manager.create({ id: 'A' });
    await manager.start('A');
    const events = browser.events.get('A')!;
    await manager.stop('A');
    events.onUnexpectedClose('late close event');
    expect(manager.state('A')).toBe('STOPPED');
    await new Promise((r) => setTimeout(r, 250));
    expect(browser.launches).toHaveLength(1);
  });

  it('serialises concurrent operations on one session', async () => {
    const browser = new FakeBrowserDriver();
    browser.launchDelayMs = 50;
    const { manager } = await makeManager(testConfig(hash), browser);
    await manager.create({ id: 'A' });
    const results = await Promise.allSettled([manager.start('A'), manager.start('A'), manager.stop('A'), manager.start('A')]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(manager.state('A')).toBe('RUNNING');
    expect(browser.launches).toHaveLength(2);
  });

  it('stops several sessions sent at once (dashboard bulk Stop)', async () => {
    const { manager, browser } = await makeManager(testConfig(hash, { MAX_SESSIONS: '4' }));
    for (const id of ['A', 'B', 'C', 'D']) {
      await manager.create({ id });
      await manager.start(id);
    }
    await Promise.all([manager.stop('B'), manager.stop('D')]);
    expect(['A', 'B', 'C', 'D'].map((id) => manager.state(id))).toEqual(['RUNNING', 'STOPPED', 'RUNNING', 'STOPPED']);
    expect(browser.closed.sort()).toEqual(['B', 'D']);
    await manager.shutdown();
  });

  it('spaces browser launches sent at once by BOOT_START_STAGGER_MS', async () => {
    const browser = new FakeBrowserDriver();
    const { manager } = await makeManager(testConfig(hash, { MAX_SESSIONS: '4', BOOT_START_STAGGER_MS: '150' }), browser);
    for (const id of ['A', 'B', 'C']) await manager.create({ id });
    const at: number[] = [];
    const launch = browser.launch.bind(browser);
    browser.launch = (o, e) => (at.push(Date.now()), launch(o, e));
    await Promise.all(['A', 'B', 'C'].map((id) => manager.start(id)));
    expect(['A', 'B', 'C'].map((id) => manager.state(id))).toEqual(['RUNNING', 'RUNNING', 'RUNNING']);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(140);
    expect(at[2]! - at[1]!).toBeGreaterThanOrEqual(140);
    await manager.shutdown();
  });

  it('does not pass MAX_SESSIONS when starts arrive at once', async () => {
    const config = testConfig(hash, { MAX_SESSIONS: '2' });
    const { manager, store } = await makeManager(config);
    await manager.create({ id: 'A' });
    await manager.create({ id: 'B' });
    await store.put({ ...store.get('B')!, id: 'C', slot: 3 });
    const browser = new FakeBrowserDriver();
    browser.launchDelayMs = 30;
    const m2 = (await makeManager(config, browser)).manager;
    const results = await Promise.allSettled(['A', 'B', 'C'].map((id) => m2.start(id)));
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(browser.launches).toHaveLength(2);
    await m2.shutdown();
    await manager.shutdown();
  });

  it('enforces the concurrent running limit even if more sessions exist', async () => {
    const config = testConfig(hash, { MAX_SESSIONS: '2' });
    const { manager, store } = await makeManager(config);
    await manager.create({ id: 'A' });
    await manager.create({ id: 'B' });
    // Simulate a third session left over from a time when MAX_SESSIONS was higher.
    await store.put({ ...store.get('B')!, id: 'C', slot: 3 });
    const m2 = (await makeManager(config)).manager;
    await m2.start('A');
    await m2.start('B');
    await expect(m2.start('C')).rejects.toMatchObject({ code: 'LIMIT_REACHED' });
    await m2.shutdown();
    await manager.shutdown();
  });

  it('graceful shutdown stops all browsers but remembers what was running', async () => {
    const config = testConfig(hash);
    const first = await makeManager(config);
    await first.manager.create({ id: 'A' });
    await first.manager.create({ id: 'B' });
    await first.manager.start('A');
    await first.manager.start('B');
    await first.manager.stop('B');
    await first.manager.shutdown();
    expect(first.browser.closed.sort()).toEqual(['A', 'B']);
    expect(first.manager.state('A')).toBe('STOPPED');
    await expect(first.manager.start('A')).rejects.toMatchObject({ code: 'CONFLICT' });

    // "Reboot": a new manager over the same data directory restores A only.
    const second = await makeManager(config);
    await second.manager.restoreOnBoot();
    expect(second.manager.state('A')).toBe('RUNNING');
    expect(second.manager.state('B')).toBe('STOPPED');
    expect(second.browser.launches[0]!.profileDir).toBe(first.manager.profileDir('A'));
    await second.manager.shutdown();
  });

  it('restores sessions marked autoStart', async () => {
    const config = testConfig(hash);
    const first = await makeManager(config);
    await first.manager.create({ id: 'A', autoStart: true });
    const second = await makeManager(config);
    await second.manager.restoreOnBoot();
    expect(second.manager.state('A')).toBe('RUNNING');
    await second.manager.shutdown();
  });

  it('defaults the browser mode from BROWSER_MODE and passes it to the driver', async () => {
    const { manager, browser } = await makeManager(testConfig(hash, { BROWSER_MODE: 'manual' }));
    await manager.create({ id: 'A' });
    await manager.create({ id: 'B', browserMode: 'playwright' });
    expect(manager.get('A')).toMatchObject({ browserMode: 'manual', controllable: false });
    expect(manager.get('B')).toMatchObject({ browserMode: 'playwright', controllable: true });
    await manager.start('A');
    await manager.start('B');
    expect(browser.launches.map((l) => [l.sessionId, l.mode])).toEqual([
      ['A', 'manual'],
      ['B', 'playwright'],
    ]);
  });

  it('refuses navigate in manual mode and applies a mode change on the next start', async () => {
    const { manager, browser, logs } = await makeManager(testConfig(hash));
    await manager.create({ id: 'A', browserMode: 'manual' });
    await manager.start('A');
    await expect(manager.navigate('A')).rejects.toThrow(/manual browser mode/);
    expect(browser.navigations).toHaveLength(0);
    await manager.update('A', { browserMode: 'playwright' });
    expect(logs.get('A').some((e) => e.message.includes('restart the session to apply it'))).toBe(true);
    expect(manager.get('A').controllable).toBe(false); // still the running manual browser
    await manager.restart('A');
    expect(browser.launches.at(-1)?.mode).toBe('playwright');
    expect(manager.get('A').controllable).toBe(true);
    await manager.navigate('A');
    expect(browser.navigations).toHaveLength(1);
  });

  it('treats records without a browser mode as playwright', async () => {
    const config = testConfig(hash);
    const first = await makeManager(config);
    await first.manager.create({ id: 'A' });
    const r = first.store.get('A')!;
    delete r.browserMode;
    await first.store.put(r);
    const second = await makeManager(config);
    expect(second.manager.get('A').browserMode).toBe('playwright');
  });

  it('persists counters across restarts', async () => {
    const config = testConfig(hash);
    const first = await makeManager(config);
    await first.manager.create({ id: 'A' });
    await first.manager.start('A');
    await first.manager.restart('A');
    first.browser.crash('A');
    await first.manager.shutdown();
    const second = await makeManager(config);
    expect(second.manager.get('A')).toMatchObject({ restartCount: 1, crashCount: 1 });
  });
});
