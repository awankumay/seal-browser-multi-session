import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { FakeBrowserDriver, FakeDisplayDriver, TEST_PASSWORD, silentLogger, tempDir, testConfig } from '../helpers/fakes.js';

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

interface Ctx {
  instance: App;
  browser: FakeBrowserDriver;
  display: FakeDisplayDriver;
  cookie: string;
  csrf: string;
}

const instances: App[] = [];
afterEach(async () => {
  while (instances.length) await instances.pop()!.close();
});

async function setup(overrides: Record<string, string> = {}): Promise<Omit<Ctx, 'cookie' | 'csrf'>> {
  const browser = new FakeBrowserDriver();
  const display = new FakeDisplayDriver();
  const config = testConfig(hash, overrides);
  const instance = await buildApp({ config, logger: silentLogger, browserDriver: browser, displayDriver: display, startMonitor: false });
  instances.push(instance);
  return { instance, browser, display };
}

function cookieOf(res: LightMyRequestResponse): string {
  const c = res.cookies.find((x) => x.name === 'msb_sid');
  if (!c) throw new Error('no session cookie');
  return `msb_sid=${c.value}`;
}

async function login(instance: App): Promise<{ cookie: string; csrf: string }> {
  const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
  expect(res.statusCode).toBe(200);
  return { cookie: cookieOf(res), csrf: res.json().csrfToken };
}

async function setupLoggedIn(overrides: Record<string, string> = {}): Promise<Ctx> {
  const base = await setup(overrides);
  return { ...base, ...(await login(base.instance)) };
}

function call(ctx: Ctx, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return ctx.instance.app.inject({
    method,
    url,
    headers: { cookie: ctx.cookie, 'x-csrf-token': ctx.csrf, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

describe('authentication', () => {
  it('health is public and reports status', async () => {
    const { instance } = await setup();
    const res = await instance.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', sessions: { total: 0 } });
  });

  it('rejects wrong password and wrong username with the same error', async () => {
    const { instance } = await setup();
    for (const payload of [
      { username: 'admin', password: 'wrong password!' },
      { username: 'root', password: TEST_PASSWORD },
    ]) {
      const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'INVALID_CREDENTIALS', message: 'Invalid username or password' });
      expect(res.cookies).toHaveLength(0);
    }
  });

  it('validates the login body strictly', async () => {
    const { instance } = await setup();
    const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'x', extra: 1 } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_FAILED');
  });

  it('rate-limits login attempts', async () => {
    const { instance } = await setup({ LOGIN_RATE_LIMIT_MAX: '3' });
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'wrong password!' } });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('keys the login rate limit on the proxy-appended client IP, not a spoofed X-Forwarded-For', async () => {
    const { instance } = await setup({ TRUST_PROXY: '127.0.0.1/8,172.19.0.0/16', LOGIN_RATE_LIMIT_MAX: '5' });
    const codes: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const res = await instance.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '172.19.0.3', // cloudflared on the compose network
        headers: { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.7` },
        payload: { username: 'admin', password: 'wrong password!' },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });

  it('issues an httpOnly SameSite=Strict signed cookie', async () => {
    const { instance } = await setup();
    const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
    const c = res.cookies.find((x) => x.name === 'msb_sid')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(c.value).toContain('.'); // signature
    expect(res.json().csrfToken).toBeTruthy();
  });

  it('uses a __Host- Secure cookie when COOKIE_SECURE is on', async () => {
    const { instance } = await setup({ COOKIE_SECURE: 'true' });
    const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
    const c = res.cookies.find((x) => x.name === '__Host-msb_sid')!;
    expect(c.secure).toBe(true);
    expect(c.path).toBe('/');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('requires a login for every management endpoint', async () => {
    const { instance } = await setup();
    const routes: [string, string][] = [
      ['GET', '/api/sessions'],
      ['POST', '/api/sessions'],
      ['GET', '/api/sessions/A'],
      ['PATCH', '/api/sessions/A'],
      ['DELETE', '/api/sessions/A'],
      ['POST', '/api/sessions/A/start'],
      ['POST', '/api/sessions/A/stop'],
      ['POST', '/api/sessions/A/restart'],
      ['POST', '/api/sessions/A/navigate'],
      ['GET', '/api/sessions/A/logs'],
      ['POST', '/api/sessions/A/viewer-token'],
      ['GET', '/api/sessions/A/stream-stats'],
      ['GET', '/api/system/resources'],
      ['GET', '/api/settings'],
      ['GET', '/api/automation/routines'],
      ['POST', '/api/sessions/A/automation/webgl-check'],
      ['POST', '/api/auth/logout'],
    ];
    for (const [method, url] of routes) {
      const res = await instance.app.inject({ method: method as 'GET', url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('rejects forged or tampered cookies', async () => {
    const { instance } = await setup();
    const { cookie } = await login(instance);
    const tampered = `${cookie.slice(0, -3)}abc`;
    const res = await instance.app.inject({ method: 'GET', url: '/api/sessions', headers: { cookie: tampered } });
    expect(res.statusCode).toBe(401);
  });

  it('requires the CSRF token for state-changing requests', async () => {
    const ctx = await setupLoggedIn();
    const noToken = await ctx.instance.app.inject({ method: 'POST', url: '/api/sessions', headers: { cookie: ctx.cookie }, payload: { id: 'A' } });
    expect(noToken.statusCode).toBe(403);
    expect(noToken.json().error).toBe('CSRF_FAILED');
    const badToken = await ctx.instance.app.inject({ method: 'POST', url: '/api/sessions', headers: { cookie: ctx.cookie, 'x-csrf-token': 'nope' }, payload: { id: 'A' } });
    expect(badToken.statusCode).toBe(403);
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
  });

  it('rejects cross-origin state-changing requests', async () => {
    const ctx = await setupLoggedIn();
    const res = await ctx.instance.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { cookie: ctx.cookie, 'x-csrf-token': ctx.csrf, origin: 'https://evil.example', host: 'msb.local' },
      payload: { id: 'A' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('ORIGIN_MISMATCH');
    const same = await ctx.instance.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { cookie: ctx.cookie, 'x-csrf-token': ctx.csrf, origin: 'https://msb.local', host: 'msb.local' },
      payload: { id: 'A' },
    });
    expect(same.statusCode).toBe(201);
  });

  it('logout invalidates the session cookie server side', async () => {
    const ctx = await setupLoggedIn();
    expect((await call(ctx, 'POST', '/api/auth/logout')).statusCode).toBe(200);
    expect((await call(ctx, 'GET', '/api/sessions')).statusCode).toBe(401);
  });

  it('sets security headers', async () => {
    const { instance } = await setup();
    const res = await instance.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('session API', () => {
  it('creates sessions with separate profile directories', async () => {
    const ctx = await setupLoggedIn();
    const a = await call(ctx, 'POST', '/api/sessions', { id: 'A', label: 'Main' });
    const b = await call(ctx, 'POST', '/api/sessions', { id: 'B' });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ id: 'A', label: 'Main', state: 'STOPPED', startUrl: 'https://seal-miriel.my.id/', display: 101 });
    expect(b.json().display).toBe(102);
    const pa = ctx.instance.manager.profileDir('A');
    const pb = ctx.instance.manager.profileDir('B');
    expect(pa).not.toBe(pb);
    expect(existsSync(pa) && existsSync(pb)).toBe(true);
    expect(statSync(pa).mode & 0o777).toBe(0o700);
  });

  it('rejects duplicate IDs, invalid IDs and the max session count', async () => {
    const ctx = await setupLoggedIn();
    for (const id of ['../etc', '', 'a b', 'x'.repeat(33), '-start', 'A/B', 'é']) {
      const res = await call(ctx, 'POST', '/api/sessions', { id });
      expect(res.statusCode, JSON.stringify(id)).toBe(400);
    }
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    const dup = await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('ALREADY_EXISTS');
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'B' })).statusCode).toBe(201);
    const over = await call(ctx, 'POST', '/api/sessions', { id: 'C' });
    expect(over.statusCode).toBe(409);
    expect(over.json().error).toBe('LIMIT_REACHED');
  });

  it('rejects unknown fields and disallowed start URLs', async () => {
    const ctx = await setupLoggedIn();
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A', shell: 'rm -rf /' })).statusCode).toBe(400);
    const evil = await call(ctx, 'POST', '/api/sessions', { id: 'A', startUrl: 'https://evil.example/' });
    expect(evil.statusCode).toBe(400);
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A', startUrl: 'file:///etc/passwd' })).statusCode).toBe(400);
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A', startUrl: 'https://seal-miriel.my.id/play' })).statusCode).toBe(201);
  });

  it('returns 404 for unknown sessions and 400 for invalid IDs in the path', async () => {
    const ctx = await setupLoggedIn();
    expect((await call(ctx, 'GET', '/api/sessions/nope')).statusCode).toBe(404);
    expect((await call(ctx, 'POST', '/api/sessions/nope/start')).statusCode).toBe(404);
    expect((await call(ctx, 'GET', '/api/sessions/..%2F..%2Fetc')).statusCode).toBe(400);
  });

  it('starts and stops sessions independently', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions', { id: 'B' });
    const a = await call(ctx, 'POST', '/api/sessions/A/start');
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ state: 'RUNNING', viewerAvailable: true, health: 'healthy' });
    expect((await call(ctx, 'POST', '/api/sessions/B/start')).json().state).toBe('RUNNING');
    expect(ctx.browser.launches.map((l) => l.profileDir)).toEqual([ctx.instance.manager.profileDir('A'), ctx.instance.manager.profileDir('B')]);
    expect(new Set(ctx.display.started.map((d) => d.displayNumber)).size).toBe(2);

    const stopA = await call(ctx, 'POST', '/api/sessions/A/stop');
    expect(stopA.json().state).toBe('STOPPED');
    expect((await call(ctx, 'GET', '/api/sessions/B')).json().state).toBe('RUNNING');
    expect(ctx.browser.closed).toEqual(['A']);
  });

  it('start is idempotent for a running session', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    expect((await call(ctx, 'POST', '/api/sessions/A/start')).json().state).toBe('RUNNING');
    expect(ctx.browser.launches).toHaveLength(1);
  });

  it('reports browser start errors without leaking resources', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    ctx.browser.failNext = new Error('Chromium sandbox failed to start');
    const res = await call(ctx, 'POST', '/api/sessions/A/start');
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ error: 'START_FAILED', message: 'Chromium sandbox failed to start' });
    const info = (await call(ctx, 'GET', '/api/sessions/A')).json();
    expect(info).toMatchObject({ state: 'ERROR', lastError: 'Chromium sandbox failed to start', health: 'unhealthy' });
    expect(ctx.display.stopped).toBe(1); // display released after failed launch
    const logs = (await call(ctx, 'GET', '/api/sessions/A/logs')).json();
    expect(logs.entries.some((e: { message: string }) => e.message.includes('Start failed'))).toBe(true);
    // A retry works.
    expect((await call(ctx, 'POST', '/api/sessions/A/start')).json().state).toBe('RUNNING');
  });

  it('restart counts restarts and relaunches the browser', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    const r = await call(ctx, 'POST', '/api/sessions/A/restart');
    expect(r.json()).toMatchObject({ state: 'RUNNING', restartCount: 1 });
    expect(ctx.browser.launches).toHaveLength(2);
    expect(ctx.browser.closed).toEqual(['A']);
  });

  it('issues viewer tokens only for running sessions', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    expect((await call(ctx, 'POST', '/api/sessions/A/viewer-token')).statusCode).toBe(409);
    await call(ctx, 'POST', '/api/sessions/A/start');
    const t = await call(ctx, 'POST', '/api/sessions/A/viewer-token');
    expect(t.statusCode).toBe(200);
    expect(t.json().path).toMatch(/^\/api\/sessions\/A\/vnc\?token=[\w-]{20,}$/);
  });

  it('reports stream stats with no viewer open', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    const r = await call(ctx, 'GET', '/api/sessions/A/stream-stats');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ viewer: null, server: expect.any(Object) });
    expect((await call(ctx, 'GET', '/api/sessions/B/stream-stats')).statusCode).toBe(404);
  });

  it('accepts a bodyless JSON POST that a proxy forwards as chunked', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    const res = await ctx.instance.app.inject({
      method: 'POST',
      url: '/api/sessions/A/viewer-token',
      headers: { cookie: ctx.cookie, 'x-csrf-token': ctx.csrf, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      payload: '',
    });
    expect(res.statusCode).toBe(200);
  });

  it('navigates only to allowed origins', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    expect((await call(ctx, 'POST', '/api/sessions/A/navigate', { url: 'https://evil.example/' })).statusCode).toBe(400);
    expect((await call(ctx, 'POST', '/api/sessions/A/navigate', {})).statusCode).toBe(200);
    expect(ctx.browser.navigations).toEqual([{ sessionId: 'A', url: 'https://seal-miriel.my.id/' }]);
  });

  it('accepts a browser mode and refuses navigate for manual sessions', async () => {
    const ctx = await setupLoggedIn();
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A', browserMode: 'stealth' })).statusCode).toBe(400);
    const created = await call(ctx, 'POST', '/api/sessions', { id: 'A', browserMode: 'manual' });
    expect(created.json()).toMatchObject({ browserMode: 'manual', controllable: false });
    await call(ctx, 'POST', '/api/sessions/A/start');
    const nav = await call(ctx, 'POST', '/api/sessions/A/navigate', {});
    expect(nav.statusCode).toBe(409);
    expect(nav.json().message).toMatch(/manual browser mode/);
    expect((await call(ctx, 'PATCH', '/api/sessions/A', { browserMode: 'playwright' })).json().browserMode).toBe('playwright');
  });

  it('refuses to delete a running session and keeps the profile by default', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    expect((await call(ctx, 'DELETE', '/api/sessions/A')).statusCode).toBe(409);
    await call(ctx, 'POST', '/api/sessions/A/stop');
    const profile = ctx.instance.manager.profileDir('A');
    expect((await call(ctx, 'DELETE', '/api/sessions/A')).json()).toEqual({ profileMovedTo: null });
    expect(existsSync(profile)).toBe(true);
    // Re-creating the same ID reuses the profile (persistent login).
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    const moved = (await call(ctx, 'DELETE', '/api/sessions/A?deleteProfile=true')).json().profileMovedTo as string;
    expect(moved).toContain(`${path.sep}trash${path.sep}A-`);
    expect(existsSync(profile)).toBe(false);
    expect(existsSync(moved)).toBe(true);
  });

  it('keeps automation disabled by default', async () => {
    const ctx = await setupLoggedIn();
    await call(ctx, 'POST', '/api/sessions', { id: 'A' });
    await call(ctx, 'POST', '/api/sessions/A/start');
    const list = (await call(ctx, 'GET', '/api/automation/routines')).json();
    expect(list.enabled).toBe(false);
    expect(list.routines.every((r: { enabled: boolean }) => !r.enabled)).toBe(true);
    expect((await call(ctx, 'POST', '/api/sessions/A/automation/webgl-check')).statusCode).toBe(403);
    expect((await call(ctx, 'POST', '/api/sessions/A/automation/autoplay')).statusCode).toBe(404);
  });

  it('settings never expose secrets', async () => {
    const ctx = await setupLoggedIn();
    const body = (await call(ctx, 'GET', '/api/settings')).body;
    expect(body).not.toContain(hash);
    expect(body).not.toContain('x'.repeat(48));
    expect(JSON.parse(body).maxSessions).toBe(2);
  });

  it('honours MAX_SESSIONS=4', async () => {
    const ctx = await setupLoggedIn({ MAX_SESSIONS: '4' });
    for (const id of ['A', 'B', 'C', 'D']) expect((await call(ctx, 'POST', '/api/sessions', { id })).statusCode).toBe(201);
    for (const id of ['A', 'B', 'C', 'D']) expect((await call(ctx, 'POST', `/api/sessions/${id}/start`)).json().state).toBe('RUNNING');
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'E' })).statusCode).toBe(409);
    expect(new Set(ctx.display.started.map((d) => d.displayNumber))).toEqual(new Set([101, 102, 103, 104]));
  });
});

describe('viewer upgrade', () => {
  async function rawUpgrade(port: number, target: string): Promise<string> {
    const { connect } = await import('node:net');
    return new Promise((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () =>
        s.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`),
      );
      let data = '';
      s.on('data', (d) => (data += d.toString()));
      s.on('close', () => resolve(data));
      s.on('error', reject);
    });
  }

  it('rejects malformed percent-escapes with 400 before auth and keeps serving', async () => {
    const { instance } = await setup();
    await instance.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = instance.app.server.address() as { port: number };
    for (const target of ['/api/sessions/%/vnc', '/api/sessions/%C0/vnc']) {
      expect(await rawUpgrade(port, target)).toMatch(/^HTTP\/1\.1 400 /);
    }
    expect((await instance.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });
});

describe('dashboard static files', () => {
  it('revalidates index.html on every load but caches the hashed assets', async () => {
    const dist = tempDir('msb-dist-');
    mkdirSync(path.join(dist, 'assets'));
    writeFileSync(path.join(dist, 'index.html'), '<script src="/assets/index-abc.js"></script>');
    writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'console.log(1)');
    const { instance } = await setup({ FRONTEND_DIST: dist });
    for (const url of ['/', '/system', '/sessions/a']) {
      const res = await instance.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['cache-control'], url).toBe('no-cache');
    }
    const asset = await instance.app.inject({ method: 'GET', url: '/assets/index-abc.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=3600');
  });
});

describe('browser selection API', () => {
  it('lists browsers with the sessions that use them and validates the choice', async () => {
    const ctx = await setupLoggedIn();
    // The cloud/CI machine has no Brave or Opera installed under the standard paths.
    expect((await call(ctx, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    const list = await call(ctx, 'GET', '/api/system/browsers');
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.defaultBrowser).toBe('chromium');
    expect(body.browsers.map((b: { kind: string }) => b.kind)).toEqual(['chromium', 'chrome', 'brave', 'opera']);
    expect(body.browsers[0]).toMatchObject({ kind: 'chromium', available: true, sessions: ['A'] });
    expect(body.browsers[3]).toMatchObject({ kind: 'opera', modes: ['manual'] });
    const bad = await call(ctx, 'POST', '/api/sessions', { id: 'B', browser: 'netscape' });
    expect(bad.statusCode).toBe(400);
    const rescan = await call(ctx, 'POST', '/api/system/browsers/rescan');
    expect(rescan.statusCode).toBe(200);
    expect(rescan.json().scannedAt).toEqual(expect.any(String));
    expect((await call(ctx, 'GET', '/api/settings')).json().defaultBrowser).toBe('chromium');
  });

  it('requires login', async () => {
    const { instance } = await setup();
    expect((await instance.app.inject({ method: 'GET', url: '/api/system/browsers' })).statusCode).toBe(401);
  });
});

describe('admin account (Profil & Keamanan)', () => {
  const NEW_PASSWORD = 'kalimat sandi baru yang panjang';
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

  it('reports the configurable app name before and after login', async () => {
    const { instance } = await setup({ APP_NAME: 'Guild Kita' });
    const anon = await instance.app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(anon.json()).toEqual({ authenticated: false, appName: 'Guild Kita' });
    const def = await setupLoggedIn();
    const me = await call(def, 'GET', '/api/auth/me');
    expect(me.json()).toMatchObject({ authenticated: true, username: 'admin', appName: 'Seal Miriel Sessions' });
  });

  it('saves the display name', async () => {
    const ctx = await setupLoggedIn();
    expect((await call(ctx, 'GET', '/api/account')).json()).toEqual({ username: 'admin', displayName: '', passwordChangedAt: null, passwordSource: 'env' });
    const res = await call(ctx, 'PATCH', '/api/account', { displayName: '  Andi  ' });
    expect(res.json()).toMatchObject({ displayName: 'Andi' });
    expect((await call(ctx, 'GET', '/api/auth/me')).json()).toMatchObject({ displayName: 'Andi' });
    expect((await call(ctx, 'PATCH', '/api/account', { displayName: 'x'.repeat(81) })).statusCode).toBe(400);
  });

  it('lists logins by device and signs out the others', async () => {
    const ctx = await setupLoggedIn();
    const other = await ctx.instance.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'user-agent': UA }, payload: { username: 'admin', password: TEST_PASSWORD } });
    const otherCookie = cookieOf(other);
    const list = (await call(ctx, 'GET', '/api/account/logins')).json().logins as { id: string; label: string; current: boolean }[];
    expect(list).toHaveLength(2);
    const win = list.find((l) => !l.current)!;
    expect(win.label).toBe('Chrome di Windows');
    expect(JSON.stringify(list)).not.toContain(otherCookie.split('=')[1]!.split('.')[0]);
    expect((await call(ctx, 'DELETE', `/api/account/logins/${list.find((l) => l.current)!.id}`)).statusCode).toBe(400);
    expect((await call(ctx, 'DELETE', `/api/account/logins/${win.id}`)).statusCode).toBe(200);
    expect((await ctx.instance.app.inject({ method: 'GET', url: '/api/sessions', headers: { cookie: otherCookie } })).statusCode).toBe(401);
    expect((await call(ctx, 'POST', '/api/account/logins/revoke-others')).json()).toEqual({ signedOut: 0 });
  });

  it('changes the password, signs out other logins and keeps it after a restart', async () => {
    const DATA_DIR = path.join(tempDir(), 'data');
    const ctx = await setupLoggedIn({ DATA_DIR });
    const other = await login(ctx.instance);
    const wrong = await call(ctx, 'POST', '/api/account/password', { currentPassword: 'not the password', newPassword: NEW_PASSWORD });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('WRONG_PASSWORD');
    expect((await call(ctx, 'POST', '/api/account/password', { currentPassword: TEST_PASSWORD, newPassword: 'short' })).statusCode).toBe(400);

    const ok = await call(ctx, 'POST', '/api/account/password', { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ passwordSource: 'dashboard', signedOut: 1 });
    expect(ok.json().passwordChangedAt).toEqual(expect.any(String));
    expect((await ctx.instance.app.inject({ method: 'GET', url: '/api/sessions', headers: { cookie: other.cookie } })).statusCode).toBe(401);
    expect((await call(ctx, 'GET', '/api/sessions')).statusCode).toBe(200);
    const file = path.join(DATA_DIR, 'state', 'admin-account.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(NEW_PASSWORD);

    // A fresh backend on the same data directory accepts only the new password.
    const login2 = async (instance: App, password: string) =>
      (await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password } })).statusCode;
    const restarted = (await setup({ DATA_DIR })).instance;
    expect(await login2(restarted, TEST_PASSWORD)).toBe(401);
    expect(await login2(restarted, NEW_PASSWORD)).toBe(200);
  });

  it('lets a new ADMIN_PASSWORD_HASH in the env file override a dashboard password', async () => {
    const DATA_DIR = path.join(tempDir(), 'data');
    const ctx = await setupLoggedIn({ DATA_DIR });
    expect((await call(ctx, 'POST', '/api/account/password', { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD })).statusCode).toBe(200);
    const resetPassword = 'reset dari server lewat env';
    const browser = new FakeBrowserDriver();
    const instance = await buildApp({
      config: testConfig(await hashPassword(resetPassword, { N: 1024 }), { DATA_DIR }),
      logger: silentLogger,
      browserDriver: browser,
      displayDriver: new FakeDisplayDriver(),
      startMonitor: false,
    });
    instances.push(instance);
    const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: resetPassword } });
    expect(res.statusCode).toBe(200);
    const fresh = { instance, browser, display: new FakeDisplayDriver(), cookie: cookieOf(res), csrf: res.json().csrfToken };
    expect((await call(fresh, 'GET', '/api/account')).json()).toMatchObject({ passwordSource: 'env', passwordChangedAt: null });
  });
});
