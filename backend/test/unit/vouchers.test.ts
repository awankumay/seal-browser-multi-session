import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Db } from '../../src/db/db.js';
import { MemoryMailer } from '../../src/mail/mailer.js';
import { voucherKey } from '../../src/plans/vouchers.js';
import { FakeBrowserDriver, FakeDisplayDriver, SAAS_ENV, TEST_PASSWORD, pgliteDb, silentLogger, testConfig } from '../helpers/fakes.js';

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

const dbs: Db[] = [];
const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const d of dbs.splice(0)) await d.close();
});

interface Ctx {
  instance: App;
  mail: MemoryMailer;
  db: Db;
}
interface Who {
  cookie: string;
  csrf: string;
}
const NOBODY: Who = { cookie: '', csrf: '' };
const PW = 'a long enough password 1';

async function start(env: Record<string, string> = {}): Promise<Ctx> {
  const db = await pgliteDb();
  dbs.push(db);
  const mail = new MemoryMailer();
  const instance = await buildApp({
    // Public sign-up closed, as in production by default.
    config: testConfig(hash, { ...SAAS_ENV, REGISTRATION_ENABLED: 'false', LOGIN_RATE_LIMIT_MAX: '1000', ...env }),
    logger: silentLogger,
    browserDriver: new FakeBrowserDriver(),
    displayDriver: new FakeDisplayDriver(),
    startMonitor: false,
    db,
    mailer: mail,
  });
  apps.push(instance);
  return { instance, mail, db };
}

function req(ctx: Ctx, who: Who, method: string, url: string, payload?: unknown) {
  return ctx.instance.app.inject({
    method: method as 'GET',
    url,
    headers: { ...(who.cookie ? { cookie: who.cookie } : {}), ...(who.csrf ? { 'x-csrf-token': who.csrf } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

const cookieFrom = (res: LightMyRequestResponse, name: string) => `${name}=${res.cookies.find((x) => x.name === name)!.value}`;
const tokenOf = (link: string | null) => new URL(link!).searchParams.get('token')!;

async function adminLogin(ctx: Ctx): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/admin/auth/login', { username: 'admin', password: TEST_PASSWORD });
  return { cookie: cookieFrom(r, 'msb_adm'), csrf: r.json().csrfToken };
}

async function login(ctx: Ctx, email: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: email, password: PW });
  expect(r.statusCode, r.body).toBe(200);
  return { cookie: cookieFrom(r, 'msb_sid'), csrf: r.json().csrfToken };
}

async function acceptLatest(ctx: Ctx, email: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/accept-invite', { token: tokenOf(ctx.mail.lastLink(email)), password: PW, displayName: email.split('@')[0] });
  expect(r.statusCode, r.body).toBe(200);
  return login(ctx, email);
}

/** The Super Admin invites a customer as owner of a new tenant; the customer accepts and logs in. */
async function customer(ctx: Ctx, admin: Who, email: string): Promise<Who> {
  const r = await req(ctx, admin, 'POST', '/api/admin/users/invite', { email, role: 'owner', tenantName: `Guild ${email}` });
  expect(r.statusCode, r.body).toBe(201);
  return acceptLatest(ctx, email);
}

async function voucher(ctx: Ctx, admin: Who, body: Record<string, unknown>) {
  const r = await req(ctx, admin, 'POST', '/api/admin/vouchers', { planId: 'trial', durationHours: 24, maxClaims: 50, ...body });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string; code: string; state: string; claimed: number };
}

describe('SaaS: registration closed, customers start from a voucher', () => {
  it('hides sign-up, then an invited owner redeems a voucher once', async () => {
    const ctx = await start();
    expect((await req(ctx, NOBODY, 'GET', '/api/auth/config')).json()).toEqual({ mode: 'saas', registration: false });
    const reg = await req(ctx, NOBODY, 'POST', '/api/auth/register', { email: 'x@example.com', password: PW, displayName: 'X', tenantName: 'X' });
    expect(reg.statusCode).toBe(404);
    expect(reg.json().error).toBe('REGISTRATION_CLOSED');

    const admin = await adminLogin(ctx);
    const v = await voucher(ctx, admin, { code: 'trial-50' });
    expect(v).toMatchObject({ code: 'TRIAL-50', state: 'active', claimed: 0 });
    // The same code with other dashes or case is the same code.
    expect((await req(ctx, admin, 'POST', '/api/admin/vouchers', { code: 'TRIAL50', planId: 'low', durationHours: 1, maxClaims: 1 })).statusCode).toBe(409);
    // A random code when none is given.
    expect((await voucher(ctx, admin, { maxClaims: 1 })).code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const dewi = await customer(ctx, admin, 'dewi@example.com');
    expect((await req(ctx, dewi, 'GET', '/api/slots')).json().slots).toEqual([]);
    expect((await req(ctx, dewi, 'POST', '/api/vouchers/claim', { code: 'NOPE-NOPE' })).json().error).toBe('VOUCHER_INVALID');
    const claimed = await req(ctx, dewi, 'POST', '/api/vouchers/claim', { code: 'trial50' });
    expect(claimed.statusCode, claimed.body).toBe(201);
    expect(claimed.json()).toMatchObject({ planId: 'trial', status: 'active', trial: true, sessionId: null });
    const hours = (new Date(claimed.json().expiresAt).getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    // The slot runs a session like any other.
    const s = await req(ctx, dewi, 'POST', '/api/sessions', { id: 'main', label: 'Main', planSlotId: claimed.json().id });
    expect(s.statusCode, s.body).toBe(201);

    // Once per user.
    const again = await req(ctx, dewi, 'POST', '/api/vouchers/claim', { code: 'TRIAL-50' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('VOUCHER_ALREADY_CLAIMED');
    expect((await req(ctx, dewi, 'GET', '/api/slots')).json().slots).toHaveLength(1);

    // Once per tenant too: another member of Dewi's tenant cannot claim it again.
    expect((await req(ctx, dewi, 'POST', '/api/members/invite', { email: 'adik@example.com', role: 'owner' })).statusCode).toBe(201);
    const adik = await acceptLatest(ctx, 'adik@example.com');
    expect((await req(ctx, adik, 'POST', '/api/vouchers/claim', { code: 'TRIAL-50' })).json().error).toBe('VOUCHER_ALREADY_CLAIMED');

    const list = (await req(ctx, admin, 'GET', '/api/admin/vouchers')).json().vouchers as Array<{ id: string; claimed: number }>;
    expect(list.find((x) => x.id === v.id)!.claimed).toBe(1);
    const claims = (await req(ctx, admin, 'GET', `/api/admin/vouchers/${v.id}/claims`)).json().claims;
    expect(claims).toMatchObject([{ email: 'dewi@example.com', tenantName: 'Guild dewi@example.com' }]);
    // Logs never hold the code someone typed.
    expect(JSON.stringify(await ctx.db.query('SELECT * FROM audit_log'))).not.toMatch(/NOPE/);
  });

  it('stops at the claim limit, and refuses disabled or expired codes', async () => {
    const ctx = await start();
    const admin = await adminLogin(ctx);
    // Too short: codes are at least 4 characters.
    expect((await req(ctx, admin, 'POST', '/api/admin/vouchers', { code: 'DUO', planId: 'low', durationHours: 48, maxClaims: 2 })).statusCode).toBe(400);
    const duo = await voucher(ctx, admin, { code: 'DUO-1', planId: 'low', durationHours: 48, maxClaims: 2 });
    const a = await customer(ctx, admin, 'a@example.com');
    const b = await customer(ctx, admin, 'b@example.com');
    const c = await customer(ctx, admin, 'c@example.com');
    const results = await Promise.all([a, b, c].map((w) => req(ctx, w, 'POST', '/api/vouchers/claim', { code: 'duo-1' })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json().error).toBe('VOUCHER_USED_UP');
    const after = (await req(ctx, admin, 'GET', '/api/admin/vouchers')).json().vouchers.find((x: { id: string }) => x.id === duo.id);
    expect(after).toMatchObject({ claimed: 2, state: 'used_up' });
    // The limit cannot drop below what was already claimed.
    expect((await req(ctx, admin, 'PATCH', `/api/admin/vouchers/${duo.id}`, { maxClaims: 1 })).statusCode).toBe(400);

    const off = await voucher(ctx, admin, { code: 'OFF-1' });
    expect((await req(ctx, admin, 'PATCH', `/api/admin/vouchers/${off.id}`, { status: 'disabled' })).json().state).toBe('disabled');
    expect((await req(ctx, a, 'POST', '/api/vouchers/claim', { code: 'OFF-1' })).json().error).toBe('VOUCHER_INVALID');

    const old = await voucher(ctx, admin, { code: 'OLD-1', validUntil: new Date(Date.now() + 60_000).toISOString() });
    await ctx.db.query("UPDATE vouchers SET valid_until = now() - interval '1 second' WHERE id = $1", [old.id]);
    expect((await req(ctx, a, 'POST', '/api/vouchers/claim', { code: 'OLD-1' })).json().error).toBe('VOUCHER_EXPIRED');
    expect(voucherKey('ab-c d')).toBe('ABCD');
  });

  it('refuses a paid package when the server is full, without using up the claim', async () => {
    const ctx = await start({ GPU_SESSION_SLOTS: '0' });
    const admin = await adminLogin(ctx);
    await voucher(ctx, admin, { code: 'HIGH-1', planId: 'high' });
    const a = await customer(ctx, admin, 'a@example.com');
    const r = await req(ctx, a, 'POST', '/api/vouchers/claim', { code: 'HIGH-1' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('CAPACITY_FULL');
    expect((await req(ctx, admin, 'GET', '/api/admin/vouchers')).json().vouchers[0].claimed).toBe(0);
  });
});

describe('SaaS: an owner manages their own members', () => {
  it('invites, resends, changes roles and removes members of their tenant only', async () => {
    const ctx = await start();
    const admin = await adminLogin(ctx);
    const dewi = await customer(ctx, admin, 'dewi@example.com');
    const rudi = await customer(ctx, admin, 'rudi@example.com');

    expect((await req(ctx, dewi, 'POST', '/api/members/invite', { email: 'pemain@example.com', role: 'player' })).statusCode).toBe(201);
    const firstLink = ctx.mail.lastLink('pemain@example.com');
    const members = (await req(ctx, dewi, 'GET', '/api/members')).json().members as Array<{ id: string; email: string; role: string; status: string; self: boolean }>;
    expect(members.map((m) => [m.email, m.role, m.status, m.self])).toEqual([
      ['dewi@example.com', 'owner', 'active', true],
      ['pemain@example.com', 'player', 'pending', false],
    ]);
    const pemainId = members[1]!.id;
    // Another owner cannot see or touch Dewi's members.
    expect((await req(ctx, rudi, 'GET', '/api/members')).json().members).toHaveLength(1);
    expect((await req(ctx, rudi, 'PATCH', `/api/members/${pemainId}`, { role: 'owner' })).statusCode).toBe(404);
    expect((await req(ctx, rudi, 'DELETE', `/api/members/${pemainId}`)).statusCode).toBe(404);
    expect((await req(ctx, rudi, 'POST', `/api/members/${pemainId}/resend-invite`)).statusCode).toBe(404);

    // A new link replaces the old one.
    expect((await req(ctx, dewi, 'POST', `/api/members/${pemainId}/resend-invite`)).statusCode).toBe(200);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/accept-invite', { token: tokenOf(firstLink), password: PW, displayName: 'P' })).statusCode).toBe(400);
    const pemain = await acceptLatest(ctx, 'pemain@example.com');
    expect((await req(ctx, pemain, 'GET', '/api/auth/me')).json()).toMatchObject({ role: 'player' });
    // Players cannot manage members or redeem vouchers.
    expect((await req(ctx, pemain, 'GET', '/api/members')).statusCode).toBe(403);
    expect((await req(ctx, pemain, 'POST', '/api/vouchers/claim', { code: 'ABCD-EFGH' })).statusCode).toBe(403);

    // The owner cannot change or remove themself here.
    const selfId = members[0]!.id;
    expect((await req(ctx, dewi, 'PATCH', `/api/members/${selfId}`, { role: 'viewer' })).statusCode).toBe(400);
    expect((await req(ctx, dewi, 'DELETE', `/api/members/${selfId}`)).statusCode).toBe(400);

    // A role change logs the member out so the new role applies at once.
    expect((await req(ctx, dewi, 'PATCH', `/api/members/${pemainId}`, { role: 'viewer' })).statusCode).toBe(200);
    expect((await req(ctx, pemain, 'GET', '/api/auth/me')).json().authenticated).toBe(false);
    const viewer = await login(ctx, 'pemain@example.com');
    expect((await req(ctx, viewer, 'GET', '/api/auth/me')).json().role).toBe('viewer');

    expect((await req(ctx, dewi, 'DELETE', `/api/members/${pemainId}`)).statusCode).toBe(200);
    expect((await req(ctx, viewer, 'GET', '/api/auth/me')).json().authenticated).toBe(false);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'pemain@example.com', password: PW })).statusCode).toBe(401);
    expect(ctx.mail.sent.at(-1)?.subject).toMatch(/dicabut/);

    // The Super Admin can resend an invite too, but only to someone who has not accepted.
    expect((await req(ctx, admin, 'POST', '/api/admin/users/invite', { email: 'baru@example.com', role: 'owner', tenantName: 'Baru' })).statusCode).toBe(201);
    const users = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users as Array<{ id: string; email: string }>;
    const baru = users.find((u) => u.email === 'baru@example.com')!;
    const sent = ctx.mail.sent.length;
    expect((await req(ctx, admin, 'POST', `/api/admin/users/${baru.id}/resend-invite`)).statusCode).toBe(200);
    expect(ctx.mail.sent.length).toBe(sent + 1);
    const dewiId = users.find((u) => u.email === 'dewi@example.com')!.id;
    expect((await req(ctx, admin, 'POST', `/api/admin/users/${dewiId}/resend-invite`)).statusCode).toBe(400);
  });
});
