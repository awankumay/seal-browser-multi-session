import { connect } from 'node:net';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../../src/app.js';
import { AdminSessionStore } from '../../src/auth/adminSessions.js';
import { hashPassword } from '../../src/auth/password.js';
import { registerAuth } from '../../src/auth/plugin.js';
import { assertRoutePolicy, authorize, type Principal } from '../../src/authz/policy.js';
import { FakeBrowserDriver, FakeDisplayDriver, TEST_PASSWORD, silentLogger, testConfig } from '../helpers/fakes.js';

/**
 * Task list 1.18: a session of one tenant must be invisible to every other
 * tenant on every route. The matrix is built from the routes the app actually
 * registered, so a new route is covered without editing this file.
 */

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

const instances: App[] = [];
afterEach(async () => {
  while (instances.length) await instances.pop()!.close();
});

interface Login {
  cookie: string;
  csrf: string;
}

async function setup(): Promise<{ instance: App; owner: Login }> {
  const config = testConfig(hash, { MAX_SESSIONS: '4' });
  const instance = await buildApp({ config, logger: silentLogger, browserDriver: new FakeBrowserDriver(), displayDriver: new FakeDisplayDriver(), startMonitor: false });
  instances.push(instance);
  const res = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const c = res.cookies.find((x) => x.name === 'msb_sid')!;
  return { instance, owner: { cookie: `msb_sid=${c.value}`, csrf: res.json().csrfToken } };
}

/** A login for another principal, made the way a future multi-user login will make it. */
function loginAs(instance: App, principal: Principal): Login {
  const s = instance.adminSessions.create(principal.userId, principal);
  return { cookie: `msb_sid=${instance.app.signCookie(s.token)}`, csrf: s.csrfToken };
}

function call(instance: App, who: Login, method: string, url: string, payload?: unknown) {
  return instance.app.inject({
    method: method as 'GET',
    url,
    headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

const OTHER_TENANT: Principal = { tenantId: 'tenant-b', userId: 'bob', role: 'owner', operator: false };

const fill = (url: string, id: string) => url.replace(':id', id).replace(':routine', 'page-availability');
/** Delete last, so the owner's sanity pass keeps the session for the other routes. */
const order = (m: string) => (m === 'DELETE' ? 1 : 0);

describe('tenant isolation: route matrix', () => {
  it('covers every session route, and another tenant gets 404 on all of them', async () => {
    const { instance, owner } = await setup();
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    expect((await call(instance, owner, 'POST', '/api/sessions/A/start')).json().state).toBe('RUNNING');
    const bob = loginAs(instance, OTHER_TENANT);

    const scoped = instance.routes.filter((r) => r.url.includes(':id'));
    // Guard against the matrix silently shrinking (e.g. routes moved under another prefix).
    expect(scoped.length).toBeGreaterThanOrEqual(12);

    for (const r of scoped) {
      const res = await call(instance, bob, r.method, fill(r.url, 'A'), r.method === 'POST' || r.method === 'PATCH' ? {} : undefined);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(404);
      if (r.method !== 'HEAD') expect(res.json(), `${r.method} ${r.url}`).toEqual({ error: 'NOT_FOUND', message: 'Session A not found' });
    }
    // Same answer as for a session that does not exist at all, so existence does not leak.
    expect((await call(instance, bob, 'GET', '/api/sessions/nope')).json()).toEqual({ error: 'NOT_FOUND', message: 'Session nope not found' });

    // Nothing changed for the owner: still running, still listed.
    expect((await call(instance, owner, 'GET', '/api/sessions/A')).json().state).toBe('RUNNING');

    // Sanity: the owner reaches every one of those routes (none answers 404), so the matrix tests real handlers.
    for (const r of [...scoped].sort((a, b) => order(a.method) - order(b.method))) {
      if (r.method === 'DELETE') await call(instance, owner, 'POST', '/api/sessions/A/stop');
      const res = await call(instance, owner, r.method, fill(r.url, 'A'), r.method === 'POST' || r.method === 'PATCH' ? {} : undefined);
      expect(res.statusCode, `${r.method} ${r.url}`).not.toBe(404);
    }
  });

  it('lists only the caller tenant sessions', async () => {
    const { instance, owner } = await setup();
    const bob = loginAs(instance, OTHER_TENANT);
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    expect((await call(instance, bob, 'POST', '/api/sessions', { id: 'B1' })).statusCode).toBe(201);
    expect((await call(instance, owner, 'GET', '/api/sessions')).json().sessions.map((s: { id: string }) => s.id)).toEqual(['A']);
    expect((await call(instance, bob, 'GET', '/api/sessions')).json().sessions.map((s: { id: string }) => s.id)).toEqual(['B1']);
    // and each can work on its own session
    expect((await call(instance, bob, 'POST', '/api/sessions/B1/start')).json().state).toBe('RUNNING');
    expect((await call(instance, owner, 'GET', '/api/sessions/B1')).statusCode).toBe(404);
  });

  it('keeps host-wide data away from non-operators', async () => {
    const { instance, owner } = await setup();
    const bob = loginAs(instance, OTHER_TENANT);
    for (const [method, url] of [
      ['GET', '/api/system/resources'],
      ['GET', '/api/system/browsers'],
      ['POST', '/api/system/browsers/rescan'],
    ] as const) {
      expect((await call(instance, bob, method, url)).statusCode, url).toBe(403);
      expect((await call(instance, owner, method, url)).statusCode, url).toBe(200);
    }
    expect((await call(instance, bob, 'POST', '/api/sessions', { id: 'B1' })).statusCode).toBe(201);
    const stats = await call(instance, bob, 'GET', '/api/sessions/B1/stream-stats');
    expect(stats.statusCode).toBe(200);
    expect(stats.json().server).toEqual({ cpuPercent: null, cpuLimitCores: null, throttledPercent: null });
  });
});

describe('tenant isolation: roles inside a tenant', () => {
  it('a viewer can watch but not control or change', async () => {
    const { instance, owner } = await setup();
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    expect((await call(instance, owner, 'POST', '/api/sessions/A/start')).statusCode).toBe(200);
    const viewer = loginAs(instance, { tenantId: 'default', userId: 'vera', role: 'viewer', operator: false });
    expect((await call(instance, viewer, 'GET', '/api/sessions/A')).statusCode).toBe(200);
    expect((await call(instance, viewer, 'POST', '/api/sessions/A/viewer-token')).statusCode).toBe(200);
    for (const [method, url, body] of [
      ['POST', '/api/sessions/A/stop', undefined],
      ['PATCH', '/api/sessions/A', { label: 'x' }],
      ['DELETE', '/api/sessions/A', undefined],
      ['POST', '/api/sessions', { id: 'V' }],
      ['GET', '/api/sessions/A/logs', undefined],
    ] as const) {
      const res = await call(instance, viewer, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error).toBe('FORBIDDEN');
    }
  });

  it('checks ownership before role, so a foreign session answers 404 even when the role would also deny', async () => {
    const { instance, owner } = await setup();
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    const foreignViewer = loginAs(instance, { tenantId: 'tenant-b', userId: 'vic', role: 'viewer', operator: false });
    expect((await call(instance, foreignViewer, 'POST', '/api/sessions/A/start')).statusCode).toBe(404);
  });
});

describe('tenant isolation: viewer WebSocket', () => {
  function upgrade(port: number, target: string, cookieHeader: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () =>
        s.write(
          `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: ${cookieHeader}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        ),
      );
      let data = '';
      s.on('data', (d) => (data += d.toString()));
      s.on('close', () => resolve(data));
      s.on('error', reject);
    });
  }

  it("rejects another tenant's login even with a valid ticket for the session", async () => {
    const { instance, owner } = await setup();
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    expect((await call(instance, owner, 'POST', '/api/sessions/A/start')).statusCode).toBe(200);
    await instance.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = instance.app.server.address() as { port: number };
    const bob = loginAs(instance, OTHER_TENANT);

    const stolen = (await call(instance, owner, 'POST', '/api/sessions/A/viewer-token')).json().path as string;
    expect(await upgrade(port, stolen, bob.cookie)).toMatch(/^HTTP\/1\.1 403 /);

    // The owner passes every check; the fake display has no real VNC socket, hence 502.
    const own = (await call(instance, owner, 'POST', '/api/sessions/A/viewer-token')).json().path as string;
    expect(await upgrade(port, own, owner.cookie)).toMatch(/^HTTP\/1\.1 502 /);
  });

  it('re-checks ownership at connect time, not only when the ticket was issued', async () => {
    const { instance, owner } = await setup();
    expect((await call(instance, owner, 'POST', '/api/sessions', { id: 'A' })).statusCode).toBe(201);
    expect((await call(instance, owner, 'POST', '/api/sessions/A/start')).statusCode).toBe(200);
    await instance.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = instance.app.server.address() as { port: number };
    const path = (await call(instance, owner, 'POST', '/api/sessions/A/viewer-token')).json().path as string;
    // Simulate the session moving to another tenant between ticket and connect.
    await instance.manager['deps'].store.update('A', { tenantId: 'tenant-b' });
    expect(await upgrade(port, path, owner.cookie)).toMatch(/^HTTP\/1\.1 403 /);
  });
});

describe('route policy enforcement', () => {
  it('refuses routes without a valid policy or with a policy that would skip the ownership check', () => {
    expect(() => assertRoutePolicy('GET', '/api/new-thing', undefined)).toThrow(/no valid authorization policy/);
    expect(() => assertRoutePolicy('GET', '/api/new-thing', 'admin')).toThrow(/no valid authorization policy/);
    expect(() => assertRoutePolicy('GET', '/api/sessions/:id/secret', 'session.list')).toThrow(/skips the ownership check/);
    expect(() => assertRoutePolicy('GET', '/api/other', 'session.read')).toThrow(/no \/api\/sessions\/:id/);
    expect(() => assertRoutePolicy('GET', '/api/sessions/:id/thing', 'session.read')).not.toThrow();
    expect(() => assertRoutePolicy('GET', '/index.html', undefined)).not.toThrow();
  });

  it('makes registering an /api route without a policy fail', async () => {
    const app = Fastify();
    await app.register(cookie, { secret: 'x'.repeat(48) });
    registerAuth(app, testConfig(hash), new AdminSessionStore(1000), { sessionTenant: () => null });
    expect(() => app.get('/api/forgot-policy', async () => 'oops')).toThrow(/no valid authorization policy/);
    await app.close();
  });

  it('gives operator-only actions to operators only', () => {
    const base: Principal = { tenantId: 't', userId: 'u', role: 'owner', operator: false };
    expect(authorize(base, 'system.read')).toBe(false);
    expect(authorize({ ...base, operator: true }, 'system.read')).toBe(true);
    expect(authorize(null, 'session.list')).toBe(false);
    expect(authorize(null, 'public')).toBe(true);
  });
});
