import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Db } from '../../src/db/db.js';
import { MemoryMailer } from '../../src/mail/mailer.js';
import { FakeBrowserDriver, FakeDisplayDriver, SAAS_ENV, TEST_PASSWORD, pgliteDb, silentLogger, testConfig } from '../helpers/fakes.js';

/** Super Admin credentials come from ADMIN_USERNAME / ADMIN_PASSWORD_HASH (TEST_PASSWORD). */
let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

interface Ctx {
  instance: App;
  mail: MemoryMailer;
  db: Db;
}

const open: Array<{ instance: App; db: Db }> = [];
afterEach(async () => {
  while (open.length) {
    const o = open.pop()!;
    await o.instance.close();
    await o.db.close();
  }
});

async function setup(): Promise<Ctx> {
  const db = await pgliteDb();
  const mail = new MemoryMailer();
  const instance = await buildApp({
    config: testConfig(hash, { ...SAAS_ENV, MAX_SESSIONS: '4', LOGIN_RATE_LIMIT_MAX: '1000' }),
    logger: silentLogger,
    browserDriver: new FakeBrowserDriver(),
    displayDriver: new FakeDisplayDriver(),
    startMonitor: false,
    db,
    mailer: mail,
  });
  open.push({ instance, db });
  return { instance, mail, db };
}

interface Who {
  cookie: string;
  csrf: string;
}
const NOBODY: Who = { cookie: '', csrf: '' };

function req(ctx: Ctx, who: Who, method: string, url: string, payload?: unknown) {
  return ctx.instance.app.inject({
    method: method as 'GET',
    url,
    headers: { ...(who.cookie ? { cookie: who.cookie } : {}), ...(who.csrf ? { 'x-csrf-token': who.csrf } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function cookieFrom(res: LightMyRequestResponse, name: string): string {
  const c = res.cookies.find((x) => x.name === name);
  if (!c) throw new Error(`no ${name} cookie`);
  return `${name}=${c.value}`;
}

const tokenOf = (link: string | null) => new URL(link!).searchParams.get('token')!;
const PW = 'a long enough password 1';

async function registerAndVerify(ctx: Ctx, email: string, tenantName: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/register', { email, password: PW, displayName: tenantName, tenantName });
  expect(r.statusCode).toBe(202);
  expect((await req(ctx, NOBODY, 'POST', '/api/auth/verify-email', { token: tokenOf(ctx.mail.lastLink(email)) })).statusCode).toBe(200);
  return login(ctx, email, PW);
}

async function login(ctx: Ctx, email: string, password: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: email, password });
  expect(r.statusCode, r.body).toBe(200);
  return { cookie: cookieFrom(r, 'msb_sid'), csrf: r.json().csrfToken };
}

async function adminLogin(ctx: Ctx): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/admin/auth/login', { username: 'admin', password: TEST_PASSWORD });
  expect(r.statusCode).toBe(200);
  return { cookie: cookieFrom(r, 'msb_adm'), csrf: r.json().csrfToken };
}

describe('SaaS: registration and login', () => {
  it('registers a tenant, requires e-mail verification, then logs in as owner', async () => {
    const ctx = await setup();
    expect((await req(ctx, NOBODY, 'GET', '/api/auth/config')).json()).toEqual({ mode: 'saas' });
    const r = await req(ctx, NOBODY, 'POST', '/api/auth/register', { email: 'Ana@Example.com', password: PW, displayName: 'Ana', tenantName: 'Guild Ana' });
    expect(r.statusCode).toBe(202);
    const link = ctx.mail.lastLink('ana@example.com');
    expect(link).toMatch(/^https:\/\/msb\.test\/verify-email\?token=[\w-]{40,}$/);

    const early = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: PW });
    expect(early.statusCode).toBe(403);
    expect(early.json().error).toBe('EMAIL_NOT_VERIFIED');

    expect((await req(ctx, NOBODY, 'POST', '/api/auth/verify-email', { token: tokenOf(link) })).statusCode).toBe(200);
    // single use
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/verify-email', { token: tokenOf(link) })).json().error).toBe('INVALID_TOKEN');

    const ana = await login(ctx, 'ANA@example.com', PW);
    const me = (await req(ctx, ana, 'GET', '/api/auth/me')).json();
    expect(me).toMatchObject({ authenticated: true, username: 'ana@example.com', role: 'owner' });
    expect((await req(ctx, ana, 'POST', '/api/sessions', { id: 'A1' })).statusCode).toBe(201);
    // customers are not operators
    expect((await req(ctx, ana, 'GET', '/api/system/resources')).statusCode).toBe(403);
  });

  it('answers registration of an existing e-mail exactly like a new one, and creates nothing', async () => {
    const ctx = await setup();
    const body = { email: 'ana@example.com', password: PW, displayName: 'Ana', tenantName: 'Guild' };
    const first = await req(ctx, NOBODY, 'POST', '/api/auth/register', body);
    const second = await req(ctx, NOBODY, 'POST', '/api/auth/register', { ...body, password: 'another password 22' });
    expect([first.statusCode, first.body]).toEqual([second.statusCode, second.body]);
    expect(ctx.mail.sent.at(-1)!.subject).toBe('Akun Seal MSB sudah ada');
    expect((await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n).toBe(1);
  });

  it('gives the same error for a wrong password and an unknown e-mail', async () => {
    const ctx = await setup();
    await registerAndVerify(ctx, 'ana@example.com', 'Guild');
    const a = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: 'wrong password!!' });
    const b = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'nobody@example.com', password: PW });
    expect([a.statusCode, a.body]).toEqual([b.statusCode, b.body]);
    expect(a.statusCode).toBe(401);
  });

  it('does not accept the Super Admin on the customer login', async () => {
    const ctx = await setup();
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'admin', password: TEST_PASSWORD })).statusCode).toBe(401);
  });

  it('stores argon2id hashes with a pepper, never the password', async () => {
    const ctx = await setup();
    await registerAndVerify(ctx, 'ana@example.com', 'Guild');
    const [row] = await ctx.db.query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(row!.password_hash).toMatch(/^\$argon2id\$/);
    const dump = JSON.stringify(await ctx.db.query('SELECT * FROM users')) + JSON.stringify(await ctx.db.query('SELECT * FROM audit_log')) + JSON.stringify(await ctx.db.query('SELECT * FROM auth_tokens'));
    expect(dump).not.toContain(PW);
    // tokens are stored hashed: the mailed token never appears in the database
    expect(dump).not.toContain(tokenOf(ctx.mail.lastLink('ana@example.com')));
  });
});

describe('SaaS: password reset', () => {
  it('resets via a single-use link and logs out every device', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild');
    const unknown = await req(ctx, NOBODY, 'POST', '/api/auth/forgot-password', { email: 'nobody@example.com' });
    const known = await req(ctx, NOBODY, 'POST', '/api/auth/forgot-password', { email: 'ana@example.com' });
    expect([unknown.statusCode, unknown.body]).toEqual([known.statusCode, known.body]);
    const link = ctx.mail.lastLink('ana@example.com')!;
    expect(link).toMatch(/\/reset-password\?token=/);

    const NEW = 'a brand new password 9';
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/reset-password', { token: tokenOf(link), password: NEW })).statusCode).toBe(200);
    expect((await req(ctx, ana, 'GET', '/api/sessions')).statusCode).toBe(401);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/reset-password', { token: tokenOf(link), password: NEW })).json().error).toBe('INVALID_TOKEN');
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: PW })).statusCode).toBe(401);
    await login(ctx, 'ana@example.com', NEW);
  });

  it('rejects short passwords', async () => {
    const ctx = await setup();
    const r = await req(ctx, NOBODY, 'POST', '/api/auth/register', { email: 'a@example.com', password: 'short', displayName: 'A', tenantName: 'T' });
    expect(r.statusCode).toBe(400);
  });
});

describe('SaaS: two registered tenants never see each other', () => {
  it('isolates sessions between real accounts', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    const budi = await registerAndVerify(ctx, 'budi@example.com', 'Guild Budi');
    expect((await req(ctx, ana, 'POST', '/api/sessions', { id: 'ana1' })).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', '/api/sessions/ana1/start')).statusCode).toBe(200);
    expect((await req(ctx, budi, 'GET', '/api/sessions')).json().sessions).toEqual([]);
    for (const [m, u] of [
      ['GET', '/api/sessions/ana1'],
      ['POST', '/api/sessions/ana1/stop'],
      ['POST', '/api/sessions/ana1/viewer-token'],
      ['GET', '/api/sessions/ana1/logs'],
    ] as const) {
      expect((await req(ctx, budi, m, u)).statusCode, `${m} ${u}`).toBe(404);
    }
  });
});

describe('SaaS: Super Admin', () => {
  it('lists users and tenants without any session detail', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    expect((await req(ctx, ana, 'POST', '/api/sessions', { id: 'secret-label-session' })).statusCode).toBe(201);
    const admin = await adminLogin(ctx);
    const users = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users;
    expect(users).toHaveLength(1);
    expect(Object.keys(users[0]).sort()).toEqual(['createdAt', 'displayName', 'email', 'emailVerified', 'id', 'lastLoginAt', 'role', 'status', 'tenantId', 'tenantName']);
    const tenants = (await req(ctx, admin, 'GET', '/api/admin/tenants')).json().tenants;
    expect(tenants[0]).toMatchObject({ name: 'Guild Ana', memberCount: 1, sessionCount: 1 });
    const everything = JSON.stringify(users) + JSON.stringify(tenants) + (await req(ctx, admin, 'GET', '/api/admin/logs')).body;
    expect(everything).not.toContain('secret-label-session');
    expect(everything).not.toContain('password_hash');
    expect(everything).not.toContain('$argon2');
  });

  it('cannot reach customer sessions or viewers, and customers cannot reach the admin API', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    expect((await req(ctx, ana, 'POST', '/api/sessions', { id: 'ana1' })).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', '/api/sessions/ana1/start')).statusCode).toBe(200);
    const admin = await adminLogin(ctx);
    for (const r of ctx.instance.routes.filter((x) => !x.url.startsWith('/api/admin/') && x.policy !== 'public')) {
      const res = await req(ctx, admin, r.method, r.url.replace(':id', 'ana1').replace(':routine', 'page-availability'), r.method === 'POST' || r.method === 'PATCH' ? {} : undefined);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
    for (const r of ctx.instance.routes.filter((x) => x.url.startsWith('/api/admin/') && x.policy !== 'public')) {
      const res = await req(ctx, ana, r.method, r.url.replace(':userId', '00000000-0000-4000-8000-000000000000'), r.method === 'POST' || r.method === 'PATCH' ? {} : undefined);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
    // No admin route even names a session.
    expect(ctx.instance.routes.filter((x) => x.url.startsWith('/api/admin/') && /session/.test(x.url))).toEqual([]);
  });

  it('invites a user who sets their own password through the link', async () => {
    const ctx = await setup();
    const admin = await adminLogin(ctx);
    const inv = await req(ctx, admin, 'POST', '/api/admin/users/invite', { email: 'cici@example.com', role: 'player', tenantName: 'Guild Cici', displayName: 'Cici' });
    expect(inv.statusCode).toBe(201);
    expect(inv.json()).toMatchObject({ email: 'cici@example.com', status: 'pending', role: 'player', tenantName: 'Guild Cici' });
    expect(inv.body).not.toMatch(/token|password/i);
    const link = ctx.mail.lastLink('cici@example.com')!;
    expect(link).toMatch(/\/accept-invite\?token=/);
    expect((await req(ctx, admin, 'POST', '/api/admin/users/invite', { email: 'cici@example.com', role: 'player', tenantName: 'X' })).statusCode).toBe(409);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/accept-invite', { token: tokenOf(link), password: PW, displayName: 'Cici' })).statusCode).toBe(200);
    const cici = await login(ctx, 'cici@example.com', PW);
    expect((await req(ctx, cici, 'GET', '/api/auth/me')).json().role).toBe('player');
    // a player cannot create sessions
    expect((await req(ctx, cici, 'POST', '/api/sessions', { id: 'c1' })).statusCode).toBe(403);
  });

  it('suspends a user: logs them out, stops their browsers, blocks login, and mails them', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    expect((await req(ctx, ana, 'POST', '/api/sessions', { id: 'ana1' })).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', '/api/sessions/ana1/start')).statusCode).toBe(200);
    const admin = await adminLogin(ctx);
    const id = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users[0].id;
    const res = await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { status: 'suspended' });
    expect(res.json().status).toBe('suspended');
    expect((await req(ctx, ana, 'GET', '/api/sessions')).statusCode).toBe(401);
    expect(ctx.instance.manager.get('ana1').state).toBe('STOPPED');
    const again = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: PW });
    expect(again.json().error).toBe('ACCOUNT_SUSPENDED');
    expect(ctx.mail.sent.at(-1)!.subject).toBe('Akun Seal MSB ditangguhkan');
    expect((await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { status: 'active' })).json().status).toBe('active');
    await login(ctx, 'ana@example.com', PW);
  });

  it('sends a reset link to the user; there is no way for the admin to set or see a password', async () => {
    const ctx = await setup();
    await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    const admin = await adminLogin(ctx);
    const id = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users[0].id;
    const before = ctx.mail.sent.length;
    const r = await req(ctx, admin, 'POST', `/api/admin/users/${id}/password-reset`);
    expect(r.statusCode).toBe(202);
    expect(r.body).toBe('{"ok":true}');
    expect(ctx.mail.sent.length).toBe(before + 1);
    expect(ctx.mail.sent.at(-1)!.to).toBe('ana@example.com');
    // A password in the update body is rejected by the strict schema.
    expect((await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { password: 'set by admin 12345' })).statusCode).toBe(400);
    expect((await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { email: 'other@example.com' })).statusCode).toBe(400);
  });

  it('keeps a content-free audit log of logins and admin actions', async () => {
    const ctx = await setup();
    await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: 'typo password!!' });
    const admin = await adminLogin(ctx);
    const entries = (await req(ctx, admin, 'GET', '/api/admin/logs')).json().entries as Array<{ action: string; result: string }>;
    const actions = entries.map((e) => `${e.action}:${e.result}`);
    expect(actions).toEqual(expect.arrayContaining(['auth.register:ok', 'auth.verify_email:ok', 'auth.login:ok', 'auth.login:failed', 'admin.login:ok']));
    const raw = JSON.stringify(entries);
    expect(raw).not.toContain('typo password');
    expect(raw).not.toContain('ana@example.com'); // users appear as user:<id>
  });

  it('requires the admin CSRF token and the admin login', async () => {
    const ctx = await setup();
    expect((await req(ctx, NOBODY, 'GET', '/api/admin/users')).statusCode).toBe(401);
    const admin = await adminLogin(ctx);
    const noCsrf = await req(ctx, { cookie: admin.cookie, csrf: '' }, 'POST', '/api/admin/users/invite', { email: 'x@example.com', role: 'owner', tenantName: 'T' });
    expect(noCsrf.statusCode).toBe(403);
    expect((await req(ctx, admin, 'POST', '/api/admin/auth/logout')).statusCode).toBe(200);
    expect((await req(ctx, admin, 'GET', '/api/admin/users')).statusCode).toBe(401);
  });
});
