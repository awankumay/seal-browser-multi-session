import { describe, expect, it } from 'vitest';
import { safeText, safeUrl } from '../../src/util/redact.js';
import { ViewerTokenStore } from '../../src/viewer/tokens.js';
import { AdminSessionStore } from '../../src/auth/adminSessions.js';
import { PlaywrightBrowserDriver, describeLaunchError } from '../../src/browser/playwrightBrowser.js';
import { ManualBrowserDriver } from '../../src/browser/manualBrowser.js';

describe('redaction', () => {
  it('strips query strings and fragments from URLs', () => {
    expect(safeUrl('https://seal-miriel.my.id/login?token=secret#frag')).toBe('https://seal-miriel.my.id/login');
    expect(safeUrl('about:blank')).toBe('about:');
    expect(safeUrl('not a url')).toBeNull();
  });
  it('removes control characters and truncates', () => {
    expect(safeText('a\nb\u0007c')).toBe('a b c');
    expect(safeText('x'.repeat(300), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});

describe('viewer tokens', () => {
  const h = (loginId: string, tenantId = 'default', userId = 'admin') => ({ loginId, tenantId, userId });
  it('are single use and bound to session and login', () => {
    let now = 1000;
    const store = new ViewerTokenStore(60_000, () => now);
    const a = store.issue('A', h('admin1'));
    expect(store.consume(a.token, 'B', h('admin1'))).toBe(false); // wrong session, and now consumed
    expect(store.consume(a.token, 'A', h('admin1'))).toBe(false);
    const b = store.issue('A', h('admin1'));
    expect(store.consume(b.token, 'A', h('admin2'))).toBe(false);
    const c = store.issue('A', h('admin1'));
    expect(store.consume(c.token, 'A', h('admin1'))).toBe(true);
    expect(store.consume(c.token, 'A', h('admin1'))).toBe(false);
    const d = store.issue('A', h('admin1'));
    now += 61_000;
    expect(store.consume(d.token, 'A', h('admin1'))).toBe(false);
    expect(store.consume(undefined, 'A', h('admin1'))).toBe(false);
  });
  it('are bound to the tenant and user behind the login', () => {
    const store = new ViewerTokenStore(60_000);
    const a = store.issue('A', h('l1', 't1', 'u1'));
    expect(store.consume(a.token, 'A', h('l1', 't2', 'u1'))).toBe(false);
    const b = store.issue('A', h('l1', 't1', 'u1'));
    expect(store.consume(b.token, 'A', h('l1', 't1', 'u2'))).toBe(false);
    const c = store.issue('A', h('l1', 't1', 'u1'));
    expect(store.consume(c.token, 'A', h('l1', 't1', 'u1'))).toBe(true);
  });
  it('are revoked on logout', () => {
    const store = new ViewerTokenStore(60_000);
    const t = store.issue('A', h('admin1'));
    store.revokeForLogin('admin1');
    expect(store.consume(t.token, 'A', h('admin1'))).toBe(false);
  });
});

describe('admin sessions', () => {
  it('expire after the TTL and notify listeners', () => {
    let now = 0;
    const store = new AdminSessionStore(1000, () => now);
    const destroyed: string[] = [];
    store.onDestroy((id) => destroyed.push(id));
    const s = store.create('admin', { tenantId: 'default', userId: 'admin', role: 'owner', operator: true });
    expect(store.get(s.token)?.username).toBe('admin');
    // The id is a hash: it does not work as a cookie value.
    expect(store.get(s.id)).toBeNull();
    now = 1001;
    expect(store.get(s.token)).toBeNull();
    expect(destroyed).toEqual([s.id]);
  });

  it('survive a restart through the persistence layer without storing the cookie value', async () => {
    const rows = new Map<string, unknown>();
    const persist = {
      load: async () => [...rows.entries()].map(([idHash, session]) => ({ idHash, session: session as never })),
      save: async (k: string, s: unknown) => void rows.set(k, JSON.parse(JSON.stringify(s))),
      delete: async (k: string) => void rows.delete(k),
    };
    let now = 0;
    const a = new AdminSessionStore(1000, () => now, persist);
    const s = a.create('dewi@example.com', { tenantId: 't1', userId: 'u1', role: 'owner', operator: false });
    a.create('eka@example.com', { tenantId: 't2', userId: 'u2', role: 'owner', operator: false });
    await new Promise((r) => setImmediate(r));
    expect(JSON.stringify([...rows.entries()])).not.toContain(s.token);

    const b = new AdminSessionStore(1000, () => now, persist);
    expect(await b.load()).toBe(2);
    expect(b.get(s.token)).toMatchObject({ username: 'dewi@example.com', csrfToken: s.csrfToken, principal: { tenantId: 't1' } });
    b.destroyForUser('u1');
    await new Promise((r) => setImmediate(r));
    expect(rows.size).toBe(1);
    now = 2000;
    expect(await new AdminSessionStore(1000, () => now, persist).load()).toBe(0);
  });
});

describe('chromium arguments', () => {
  const base = { sandbox: true, executablePath: undefined, defaultMode: 'playwright' as const, defaultBrowser: 'chromium' as const, paths: {}, startTimeoutMs: 1, navigationTimeoutMs: 1, shutdownTimeoutMs: 1 };
  const opts = { sessionId: 'A', mode: 'manual' as const, profileDir: '/x', startUrl: 'https://a/', env: {}, width: 1280, height: 720, startTimeoutMs: 1, navigationTimeoutMs: 1 };
  it('never lets configuration open a remote debugging port', () => {
    const d = new PlaywrightBrowserDriver({ ...base, extraArgs: ['--remote-debugging-port=9222', '--remote-debugging-address=0.0.0.0', '--lang=id'], webglMode: 'auto' });
    const args = d.buildArgs(opts);
    expect(args.some((a) => a.startsWith('--remote-debugging'))).toBe(false);
    expect(args).toContain('--lang=id');
    expect(args).toContain('--window-size=1280,720');
  });
  it('forces SwiftShader only when requested, but allows the software fallback in auto mode', () => {
    const forced = new PlaywrightBrowserDriver({ ...base, extraArgs: [], webglMode: 'swiftshader' }).buildArgs(opts);
    expect(forced).toEqual(expect.arrayContaining(['--use-angle=swiftshader', '--enable-unsafe-swiftshader']));
    const auto = new ManualBrowserDriver({ ...base, extraArgs: [], webglMode: 'auto' }).buildArgs(opts);
    expect(auto).toContain('--enable-unsafe-swiftshader');
    expect(auto.some((a) => a.startsWith('--use-angle'))).toBe(false);
    const gpu = new ManualBrowserDriver({ ...base, extraArgs: [], webglMode: 'gpu' }).buildArgs(opts);
    expect(gpu).not.toContain('--enable-unsafe-swiftshader');
  });
  it('starts manual mode as a plain Chromium: own profile, no automation or debugging switches', () => {
    const d = new ManualBrowserDriver({ ...base, extraArgs: ['--remote-debugging-port=9222', '--lang=id'], webglMode: 'auto' });
    const args = d.buildArgs(opts);
    expect(args).toContain('--user-data-dir=/x');
    expect(args).toContain('--lang=id');
    expect(args.at(-1)).toBe('https://a/');
    expect(args.some((a) => /^--(remote-debugging|enable-automation)/.test(a))).toBe(false);
    expect(args).not.toContain('--no-sandbox');
    expect(new ManualBrowserDriver({ ...base, sandbox: false, extraArgs: [], webglMode: 'auto' }).buildArgs(opts)).toContain('--no-sandbox');
  });
  it('explains common launch failures', () => {
    expect(describeLaunchError(new Error("Executable doesn't exist at /x"), true)).toMatch(/playwright install/);
    expect(describeLaunchError(new Error('No usable sandbox!'), true)).toMatch(/AppArmor/);
    expect(describeLaunchError(new Error('error while loading shared libraries: libnss3.so'), true)).toMatch(/install-deps/);
    expect(describeLaunchError(new Error("Executable doesn't exist at /usr/bin/opera"), true, 'opera')).toMatch(/install-browser\.sh opera/);
    expect(describeLaunchError(new Error('No usable sandbox!'), true, 'brave')).toMatch(/^Brave sandbox.*AppArmor/);
  });
  it('starts manual mode with the executable chosen for the session', () => {
    const d = new ManualBrowserDriver({ ...base, extraArgs: [], webglMode: 'auto' });
    expect(d.executable({ executablePath: '/usr/bin/brave-browser' })).toBe('/usr/bin/brave-browser');
  });
});
