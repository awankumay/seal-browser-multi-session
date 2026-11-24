import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Db } from '../../src/db/db.js';
import { MemoryMailer } from '../../src/mail/mailer.js';
import { FakeBrowserDriver, FakeDisplayDriver, SAAS_ENV, TEST_PASSWORD, pgliteDb, silentLogger, testConfig, waitFor } from '../helpers/fakes.js';

/** Super Admin credentials come from ADMIN_USERNAME / ADMIN_PASSWORD_HASH (TEST_PASSWORD). */
let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

interface Ctx {
  instance: App;
  mail: MemoryMailer;
  db: Db;
  display: FakeDisplayDriver;
  browser: FakeBrowserDriver;
}

const open: Array<{ instance: App; db: Db }> = [];
afterEach(async () => {
  while (open.length) {
    const o = open.pop()!;
    await o.instance.close();
    await o.db.close();
  }
});

async function setup(env: Record<string, string> = {}): Promise<Ctx> {
  const db = await pgliteDb();
  const mail = new MemoryMailer();
  const display = new FakeDisplayDriver();
  const browser = new FakeBrowserDriver();
  const instance = await buildApp({
    config: testConfig(hash, { ...SAAS_ENV, MAX_SESSIONS: '4', LOGIN_RATE_LIMIT_MAX: '1000', ...env }),
    logger: silentLogger,
    browserDriver: browser,
    displayDriver: display,
    startMonitor: false,
    db,
    mailer: mail,
  });
  open.push({ instance, db });
  return { instance, mail, db, display, browser };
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

/** Creates a session in the first free package slot of the caller's tenant (SaaS sessions need one). */
/** Session ids are made by the server in SaaS mode; tests name sessions by label and look the id up here. */
const sessionIds = new Map<string, string>();
const sid = (label: string) => sessionIds.get(label) ?? `missing-${label}`;

async function newSession(ctx: Ctx, who: Who, label: string, planSlotId?: string) {
  const r = await req(ctx, who, 'POST', '/api/sessions', { label, ...(planSlotId ? { planSlotId } : {}) });
  if (r.statusCode === 201) sessionIds.set(label, r.json().id);
  return r;
}

async function createSession(ctx: Ctx, who: Who, label: string) {
  const slots = (await req(ctx, who, 'GET', '/api/slots')).json().slots as Array<{ id: string; status: string; sessionId: string | null }>;
  const free = slots.find((s) => s.status === 'active' && !s.sessionId);
  return newSession(ctx, who, label, free?.id);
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
    expect((await req(ctx, NOBODY, 'GET', '/api/auth/config')).json()).toEqual({ mode: 'saas', registration: true });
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
    expect((await createSession(ctx, ana, 'A1')).statusCode).toBe(201);
    // customers are not operators
    expect((await req(ctx, ana, 'GET', '/api/system/resources')).statusCode).toBe(403);
  });

  it('answers registration of an existing e-mail exactly like a new one, and creates nothing', async () => {
    const ctx = await setup();
    const body = { email: 'ana@example.com', password: PW, displayName: 'Ana', tenantName: 'Guild' };
    const first = await req(ctx, NOBODY, 'POST', '/api/auth/register', body);
    const second = await req(ctx, NOBODY, 'POST', '/api/auth/register', { ...body, password: 'another password 22' });
    expect([first.statusCode, first.body]).toEqual([second.statusCode, second.body]);
    expect(ctx.mail.sent.at(-1)!.subject).toBe('Akun Guildbox sudah ada');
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
    expect((await createSession(ctx, ana, 'ana1')).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('ana1')}/start`)).statusCode).toBe(200);
    expect((await req(ctx, budi, 'GET', '/api/sessions')).json().sessions).toEqual([]);
    for (const [m, u] of [
      ['GET', `/api/sessions/${sid('ana1')}`],
      ['POST', `/api/sessions/${sid('ana1')}/stop`],
      ['POST', `/api/sessions/${sid('ana1')}/viewer-token`],
      ['GET', `/api/sessions/${sid('ana1')}/logs`],
    ] as const) {
      expect((await req(ctx, budi, m, u)).statusCode, `${m} ${u}`).toBe(404);
    }
  });
});

describe('SaaS: Super Admin', () => {
  it('lists users and tenants without any session detail', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    expect((await createSession(ctx, ana, 'secret-label-session')).statusCode).toBe(201);
    const admin = await adminLogin(ctx);
    const users = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users;
    expect(users).toHaveLength(1);
    expect(Object.keys(users[0]).sort()).toEqual(['createdAt', 'displayName', 'email', 'emailVerified', 'id', 'lastLoginAt', 'lockedUntil', 'mfaEnabled', 'role', 'status', 'tenantId', 'tenantName']);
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
    expect((await createSession(ctx, ana, 'ana1')).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('ana1')}/start`)).statusCode).toBe(200);
    const admin = await adminLogin(ctx);
    for (const r of ctx.instance.routes.filter((x) => !x.url.startsWith('/api/admin/') && x.policy !== 'public')) {
      const res = await req(ctx, admin, r.method, r.url.replace(':id', sid('ana1')).replace(':routine', 'page-availability'), r.method === 'POST' || r.method === 'PATCH' ? {} : undefined);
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
    expect((await createSession(ctx, cici, 'c1')).statusCode).toBe(403);
  });

  it('suspends a user: logs them out, stops their browsers, blocks login, and mails them', async () => {
    const ctx = await setup();
    const ana = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    expect((await createSession(ctx, ana, 'ana1')).statusCode).toBe(201);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('ana1')}/start`)).statusCode).toBe(200);
    const admin = await adminLogin(ctx);
    const id = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users[0].id;
    const res = await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { status: 'suspended' });
    expect(res.json().status).toBe('suspended');
    expect((await req(ctx, ana, 'GET', '/api/sessions')).statusCode).toBe(401);
    expect(ctx.instance.manager.get(sid('ana1')).state).toBe('STOPPED');
    const again = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: PW });
    expect(again.json().error).toBe('ACCOUNT_SUSPENDED');
    expect(ctx.mail.sent.at(-1)!.subject).toBe('Akun Guildbox ditangguhkan');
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

describe('SaaS: packages (slots) and capacity', () => {
  /** Test host (SAAS_ENV): 10 cores - 2 reserved = 8, 9216 - 3072 MB = 6144 MB, 1 GPU slot, overcommit 1.5. */
  async function tenantWithAdmin(ctx: Ctx, email = 'ana@example.com', name = 'Guild Ana') {
    const who = await registerAndVerify(ctx, email, name);
    const admin = await adminLogin(ctx);
    const tenantId = (await req(ctx, admin, 'GET', '/api/admin/tenants')).json().tenants.find((t: { name: string }) => t.name === name).id as string;
    return { who, admin, tenantId };
  }
  const grant = async (ctx: Ctx, admin: Who, tenantId: string, planId: string, days = 30) => {
    const r = await req(ctx, admin, 'POST', `/api/admin/tenants/${tenantId}/slots`, { planId, days });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const create = newSession;

  it('gives one Trial slot after verification; a session needs a free slot of its own tenant', async () => {
    const ctx = await setup();
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    const plans = (await req(ctx, ana, 'GET', '/api/plans')).json().plans as Array<{ id: string }>;
    expect(plans.map((p) => p.id)).toEqual(['trial', 'low', 'medium', 'high']);
    const slots = (await req(ctx, ana, 'GET', '/api/slots')).json().slots;
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ planId: 'trial', trial: true, status: 'active', sessionId: null });
    expect(new Date(slots[0].expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);

    const noSlot = await create(ctx, ana, 'a0');
    expect([noSlot.statusCode, noSlot.json().error]).toEqual([400, 'INVALID']);
    expect((await create(ctx, ana, 'a1', slots[0].id)).statusCode).toBe(201);
    expect((await create(ctx, ana, 'a2', slots[0].id)).json().error).toBe('CONFLICT');
    expect((await req(ctx, ana, 'GET', '/api/slots')).json().slots[0].sessionId).toBe(sid('a1'));
    expect(ctx.instance.manager.list().map((x) => x.label)).toEqual(['a1']);

    // Another tenant cannot use (or even see) Ana's slot.
    const budi = await registerAndVerify(ctx, 'budi@example.com', 'Guild Budi');
    const stolen = await create(ctx, budi, 'b1', slots[0].id);
    expect([stolen.statusCode, stolen.json().error]).toEqual([404, 'NOT_FOUND']);

    // The server names sessions: a customer cannot pick (or probe) an id, and the same label is fine in two tenants.
    expect(sid('a1')).toMatch(/^[0-9a-f]{32}$/);
    const budiSlot = (await req(ctx, budi, 'GET', '/api/slots')).json().slots[0].id;
    const probe = await req(ctx, budi, 'POST', '/api/sessions', { id: sid('a1'), label: 'a1', planSlotId: budiSlot });
    expect([probe.statusCode, probe.json().error]).toEqual([400, 'INVALID']);
    const same = await req(ctx, budi, 'POST', '/api/sessions', { label: 'a1', planSlotId: budiSlot });
    expect(same.statusCode, same.body).toBe(201);
    expect(same.json().id).not.toBe((await req(ctx, ana, 'GET', '/api/slots')).json().slots[0].sessionId);
    expect((await req(ctx, budi, 'GET', '/api/slots')).json().slots.map((s: { id: string }) => s.id)).not.toContain(slots[0].id);

    // Deleting the session frees the slot; the Super Admin sees "in use", never the session.
    const adminSlots = (await req(ctx, admin, 'GET', `/api/admin/tenants/${tenantId}/slots`)).json().slots;
    expect(adminSlots[0]).toMatchObject({ planId: 'trial', inUse: true });
    expect(JSON.stringify(adminSlots)).not.toContain(sid('a1'));
    expect((await req(ctx, ana, 'DELETE', `/api/sessions/${sid('a1')}`)).statusCode).toBe(200);
    expect((await req(ctx, ana, 'GET', '/api/slots')).json().slots[0].sessionId).toBeNull();
    expect((await req(ctx, admin, 'GET', '/api/admin/tenants')).json().tenants.find((t: { id: string }) => t.id === tenantId).activeSlots).toBe(1);
  });

  it('applies the package to the session: resolution, FPS and software/GPU WebGL', async () => {
    const ctx = await setup();
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    const trial = (await req(ctx, ana, 'GET', '/api/slots')).json().slots[0].id;
    const high = await grant(ctx, admin, tenantId, 'high');
    await create(ctx, ana, 'low1', trial);
    await create(ctx, ana, 'hi1', high);

    const low = await req(ctx, ana, 'POST', `/api/sessions/${sid('low1')}/start`);
    expect(low.json().spec).toMatchObject({ planId: 'trial', tier: 'low', render: 'software', width: 1280, height: 720, fps: 15 });
    const hi = await req(ctx, ana, 'POST', `/api/sessions/${sid('hi1')}/start`);
    expect(hi.json().spec).toMatchObject({ planId: 'high', tier: 'high', render: 'gpu', width: 1600, height: 900, fps: 30 });

    expect(ctx.display.started.map((d) => [d.sessionId, d.width, d.height, d.fps])).toEqual([
      [sid('low1'), 1280, 720, 15],
      [sid('hi1'), 1600, 900, 30],
    ]);
    // With a GPU on the host, software sessions are kept off it.
    expect(ctx.browser.launches.map((l) => [l.sessionId, l.webglMode])).toEqual([
      [sid('low1'), 'swiftshader'],
      [sid('hi1'), 'gpu'],
    ]);
    expect((await req(ctx, admin, 'GET', '/api/admin/capacity')).json()).toMatchObject({
      gpu: { slots: 1, used: 1 },
      running: { low: 1, medium: 0, high: 1 },
      cpu: { budgetCores: 8, reservedCores: 3.33 },
      memory: { budgetMb: 6144, reservedMb: 1024 + 2048 + 512 },
    });
    await req(ctx, ana, 'POST', `/api/sessions/${sid('hi1')}/stop`);
    expect((await req(ctx, admin, 'GET', '/api/admin/capacity')).json().gpu.used).toBe(0);
  });

  it('refuses High when the GPU is full, lets Medium fall back to software, and enforces the CPU budget', async () => {
    const ctx = await setup({ MAX_SESSIONS: '5', SLOT_OVERSELL: '2' });
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    const ids = [await grant(ctx, admin, tenantId, 'high'), await grant(ctx, admin, tenantId, 'high'), await grant(ctx, admin, tenantId, 'medium'), await grant(ctx, admin, tenantId, 'medium')];
    for (const [i, slot] of ids.entries()) expect((await create(ctx, ana, `s${i}`, slot)).statusCode).toBe(201);

    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('s0')}/start`)).statusCode).toBe(200);
    const full = await req(ctx, ana, 'POST', `/api/sessions/${sid('s1')}/start`);
    expect([full.statusCode, full.json().error]).toEqual([409, 'CAPACITY']);
    expect(full.json().message).toMatch(/Slot GPU untuk paket High sedang penuh/);
    // The message never mentions other tenants or sessions.
    expect(full.body).not.toMatch(/s0|Guild/);
    expect(ctx.instance.manager.get(sid('s1')).state).toBe('STOPPED');

    // Medium: GPU taken, so it runs in software (2 + 3 = 5 of 8 cores).
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('s2')}/start`)).json().spec).toMatchObject({ tier: 'medium', render: 'software' });
    // A second Medium would need 2 + 3 + 3 = 8 cores: still fits exactly...
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('s3')}/start`)).statusCode).toBe(200);
    await req(ctx, ana, 'POST', `/api/sessions/${sid('s3')}/stop`);
    // ...but not with a Trial (1.33 overcommitted) already running.
    const trial = (await req(ctx, ana, 'GET', '/api/slots')).json().slots.find((s: { trial: boolean }) => s.trial).id;
    await create(ctx, ana, 't1', trial);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('t1')}/start`)).statusCode).toBe(200);
    const cpuFull = await req(ctx, ana, 'POST', `/api/sessions/${sid('s3')}/start`);
    expect([cpuFull.statusCode, cpuFull.json().message]).toEqual([409, 'Server untuk paket Medium sedang penuh. Coba lagi beberapa menit lagi.']);

    // Freeing the GPU lets the waiting High start.
    await req(ctx, ana, 'POST', `/api/sessions/${sid('s0')}/stop`);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('s1')}/start`)).json().spec.render).toBe('gpu');
  });

  it('a crash releases the reservation', async () => {
    const ctx = await setup({ AUTO_RECOVERY: 'false' });
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    await create(ctx, ana, 'h1', await grant(ctx, admin, tenantId, 'high'));
    await req(ctx, ana, 'POST', `/api/sessions/${sid('h1')}/start`);
    ctx.browser.crash(sid('h1'));
    await waitFor(() => ctx.instance.capacity.status().gpu.used === 0);
    expect(ctx.instance.manager.get(sid('h1')).state).toBe('CRASHED');
  });

  it('revoking or expiring a slot stops its session and blocks the next start', async () => {
    const ctx = await setup();
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    const medium = await grant(ctx, admin, tenantId, 'medium');
    const trial = (await req(ctx, ana, 'GET', '/api/slots')).json().slots.find((s: { trial: boolean }) => s.trial).id;
    await create(ctx, ana, 'm1', medium);
    await create(ctx, ana, 't1', trial);
    await req(ctx, ana, 'POST', `/api/sessions/${sid('m1')}/start`);
    await req(ctx, ana, 'POST', `/api/sessions/${sid('t1')}/start`);

    expect((await req(ctx, admin, 'DELETE', `/api/admin/slots/${medium}`)).statusCode).toBe(200);
    expect(ctx.instance.manager.get(sid('m1')).state).toBe('STOPPED');
    const again = await req(ctx, ana, 'POST', `/api/sessions/${sid('m1')}/start`);
    expect([again.statusCode, again.json().error, again.json().message]).toEqual([409, 'PLAN_INACTIVE', 'Slot paket untuk sesi ini sudah dicabut']);

    await ctx.db.query("UPDATE slots SET expires_at = now() - interval '1 minute' WHERE id = $1", [trial]);
    await ctx.instance.sweepSlots();
    expect(ctx.instance.manager.get(sid('t1')).state).toBe('STOPPED');
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('t1')}/start`)).json().message).toBe('Masa paket untuk sesi ini sudah habis');
    expect((await req(ctx, ana, 'GET', '/api/slots')).json().slots.find((s: { id: string }) => s.id === trial).status).toBe('expired');

    // Extending an expired slot counts from now; changing the plan applies at the next start.
    const ext = await req(ctx, admin, 'PATCH', `/api/admin/slots/${trial}`, { planId: 'high', extendDays: 7 });
    expect(ext.json()).toMatchObject({ planId: 'high', status: 'active', trial: false });
    expect(new Date(ext.json().expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86400_000);
    expect((await req(ctx, ana, 'POST', `/api/sessions/${sid('t1')}/start`)).json().spec.tier).toBe('high');

    const actions = (await req(ctx, admin, 'GET', '/api/admin/logs')).json().entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['slot.trial', 'slot.grant', 'slot.revoke', 'slot.update']));
  });

  it('does not sell more slots than the node can run, and shows the quota per plan', async () => {
    const ctx = await setup();
    const { admin, tenantId } = await tenantWithAdmin(ctx);
    const trial = (await req(ctx, admin, 'GET', `/api/admin/tenants/${tenantId}/slots`)).json().slots[0].id;
    await grant(ctx, admin, tenantId, 'high');
    // The node has one GPU slot: a second High would never be able to run.
    const over = await req(ctx, admin, 'POST', `/api/admin/tenants/${tenantId}/slots`, { planId: 'high', days: 30 });
    expect([over.statusCode, over.json().error, over.json().message]).toEqual([409, 'CONFLICT', 'Kuota node untuk paket High sudah habis. Cabut slot lain, atau tambah kapasitas server.']);
    expect((await req(ctx, admin, 'PATCH', `/api/admin/slots/${trial}`, { planId: 'high' })).statusCode).toBe(409);

    const cap = (await req(ctx, admin, 'GET', '/api/admin/capacity')).json();
    const q = Object.fromEntries(cap.plans.map((p: { planId: string }) => [p.planId, p]));
    expect(q.high).toMatchObject({ sold: 1, maxPerNode: 1, sellable: 0 });
    expect(q.trial).toMatchObject({ sold: 1 });
    // Sold: High 2 cores + Trial 2/1.5 = 3.33 of 8; Medium needs 3 guaranteed cores, so one more fits.
    expect(q.medium).toMatchObject({ sellable: 1 });
    expect(cap).toMatchObject({ slotOversell: 1, gpu: { slots: 1, sold: 1 }, cpu: { soldCores: 3.33 } });

    // Revoking frees the quota.
    const slots = (await req(ctx, admin, 'GET', `/api/admin/tenants/${tenantId}/slots`)).json().slots;
    await req(ctx, admin, 'DELETE', `/api/admin/slots/${slots.find((s: { planId: string }) => s.planId === 'high').id}`);
    expect((await req(ctx, admin, 'POST', `/api/admin/tenants/${tenantId}/slots`, { planId: 'high', days: 30 })).statusCode).toBe(201);
  });

  it('validates admin input and keeps package routes out of reach of customers', async () => {
    const ctx = await setup();
    const { who: ana, admin, tenantId } = await tenantWithAdmin(ctx);
    expect((await req(ctx, admin, 'POST', `/api/admin/tenants/${tenantId}/slots`, { planId: 'gold', days: 30 })).statusCode).toBe(400);
    expect((await req(ctx, admin, 'POST', `/api/admin/tenants/${tenantId}/slots`, { planId: 'high', days: 0 })).statusCode).toBe(400);
    expect((await req(ctx, admin, 'POST', '/api/admin/tenants/00000000-0000-4000-8000-000000000000/slots', { planId: 'high', days: 1 })).statusCode).toBe(404);
    for (const [m, u] of [
      ['GET', '/api/admin/capacity'],
      ['GET', `/api/admin/tenants/${tenantId}/slots`],
      ['POST', `/api/admin/tenants/${tenantId}/slots`],
    ] as const) {
      expect((await req(ctx, ana, m, u, m === 'POST' ? { planId: 'high', days: 30 } : undefined)).statusCode, u).toBe(401);
    }
    // The Super Admin cookie does not reach customer package routes either.
    expect((await req(ctx, admin, 'GET', '/api/slots')).statusCode).toBe(401);
    // Trial is given once per tenant, not again on a second verification.
    expect((await ctx.db.query<{ n: number }>("SELECT count(*)::int AS n FROM slots WHERE trial")) [0]!.n).toBe(1);
  });
});

describe('SaaS: own account pages (Profil, Keamanan)', () => {
  const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
  const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

  async function loginWithAgent(ctx: Ctx, email: string, password: string, ua: string): Promise<Who> {
    const r = await ctx.instance.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'user-agent': ua }, payload: JSON.stringify({ username: email, password }) });
    expect(r.statusCode, r.body).toBe(200);
    return { cookie: cookieFrom(r, 'msb_sid'), csrf: r.json().csrfToken };
  }

  it('shows and edits the profile; only the owner renames the guild', async () => {
    const ctx = await setup();
    const owner = await registerAndVerify(ctx, 'dewi@example.com', 'Guild Dewi');
    const p = (await req(ctx, owner, 'GET', '/api/account/profile')).json();
    expect(p).toMatchObject({ email: 'dewi@example.com', displayName: 'Guild Dewi', tenantName: 'Guild Dewi', role: 'owner', passwordChangedAt: null, memberCount: 1 });

    const upd = await req(ctx, owner, 'PATCH', '/api/account/profile', { displayName: 'Dewi Lestari' });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().displayName).toBe('Dewi Lestari');
    expect((await req(ctx, owner, 'PATCH', '/api/account/profile', { displayName: '' })).statusCode).toBe(400);
    expect((await req(ctx, owner, 'PATCH', '/api/account/profile', { displayName: 'x', email: 'evil@example.com' })).statusCode).toBe(400);

    expect((await req(ctx, owner, 'PATCH', '/api/tenant', { name: 'Guild Lestari' })).statusCode).toBe(200);
    const me = (await req(ctx, owner, 'GET', '/api/auth/me')).json();
    expect(me).toMatchObject({ displayName: 'Dewi Lestari', tenantName: 'Guild Lestari', role: 'owner' });

    // A player of the same guild cannot rename it.
    expect((await req(ctx, owner, 'POST', '/api/members/invite', { email: 'budi@example.com', role: 'player' })).statusCode).toBe(201);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/accept-invite', { token: tokenOf(ctx.mail.lastLink('budi@example.com')), password: PW, displayName: 'Budi' })).statusCode).toBe(200);
    const budi = await login(ctx, 'budi@example.com', PW);
    expect((await req(ctx, budi, 'PATCH', '/api/tenant', { name: 'Guild Budi' })).statusCode).toBe(403);
    expect((await req(ctx, budi, 'GET', '/api/account/profile')).json()).toMatchObject({ tenantName: 'Guild Lestari', role: 'player', memberCount: 2 });
  });

  it('changes the password: checks the current one, refuses reuse, signs other devices out, mails a notice', async () => {
    const ctx = await setup();
    const a = await registerAndVerify(ctx, 'ana@example.com', 'Guild Ana');
    const other = await login(ctx, 'ana@example.com', PW);
    const NEW = 'another long password 22';

    expect((await req(ctx, a, 'POST', '/api/account/password', { currentPassword: 'wrong password!!', newPassword: NEW })).statusCode).toBe(400);
    expect((await req(ctx, a, 'POST', '/api/account/password', { currentPassword: PW, newPassword: PW })).statusCode).toBe(400);
    expect((await req(ctx, a, 'POST', '/api/account/password', { currentPassword: PW, newPassword: 'short' })).statusCode).toBe(400);
    const ok = await req(ctx, a, 'POST', '/api/account/password', { currentPassword: PW, newPassword: NEW });
    expect(ok.statusCode, ok.body).toBe(200);

    expect((await req(ctx, a, 'GET', '/api/account/profile')).json().passwordChangedAt).not.toBeNull();
    expect((await req(ctx, other, 'GET', '/api/account/profile')).statusCode).toBe(401);
    expect(ctx.mail.sent.at(-1)!.subject).toBe('Password Guildbox diubah');
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'ana@example.com', password: PW })).statusCode).toBe(401);
    await login(ctx, 'ana@example.com', NEW);

    const acts = (await req(ctx, a, 'GET', '/api/account/activity')).json().activity as Array<{ action: string; result: string }>;
    expect(acts[0]).toMatchObject({ action: 'auth.login', result: 'ok' });
    expect(acts.some((x) => x.action === 'auth.password_change' && x.result === 'ok')).toBe(true);
    expect(acts.some((x) => x.action === 'auth.password_change' && x.result === 'failed')).toBe(true);
    expect(JSON.stringify(acts)).not.toMatch(/ip|127\.0\.0\.1/);
  });

  it('lists the devices logged in and signs one or all others out, never another user', async () => {
    const ctx = await setup();
    await registerAndVerify(ctx, 'dewi@example.com', 'Guild Dewi');
    const phone = await loginWithAgent(ctx, 'dewi@example.com', PW, UA_IPHONE);
    const pc = await loginWithAgent(ctx, 'dewi@example.com', PW, UA_WIN);
    const budi = await registerAndVerify(ctx, 'budi@example.com', 'Guild Budi');

    const list = (await req(ctx, phone, 'GET', '/api/account/logins')).json().logins as Array<{ id: string; label: string; method: string; current: boolean }>;
    expect(list).toHaveLength(3);
    expect(list.find((l) => l.current)).toMatchObject({ label: 'Safari di iPhone', method: 'password' });
    const win = list.find((l) => l.label === 'Chrome di Windows')!;
    expect(win.id).toMatch(/^[0-9a-f]{16}$/);

    // Not the current login, not another user's login.
    expect((await req(ctx, phone, 'DELETE', `/api/account/logins/${list.find((l) => l.current)!.id}`)).statusCode).toBe(400);
    expect((await req(ctx, budi, 'DELETE', `/api/account/logins/${win.id}`)).statusCode).toBe(404);
    expect((await req(ctx, pc, 'GET', '/api/account/profile')).statusCode).toBe(200);

    expect((await req(ctx, phone, 'DELETE', `/api/account/logins/${win.id}`)).statusCode).toBe(200);
    expect((await req(ctx, pc, 'GET', '/api/account/profile')).statusCode).toBe(401);
    expect((await req(ctx, phone, 'GET', '/api/account/logins')).json().logins).toHaveLength(2);

    expect((await req(ctx, phone, 'POST', '/api/account/logins/revoke-others')).statusCode).toBe(200);
    expect((await req(ctx, phone, 'GET', '/api/account/logins')).json().logins).toHaveLength(1);
    expect((await req(ctx, budi, 'GET', '/api/account/profile')).statusCode).toBe(200);
  });
});
