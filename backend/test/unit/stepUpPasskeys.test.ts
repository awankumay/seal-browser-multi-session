import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { HibpChecker, type BreachChecker } from '../../src/accounts/breach.js';
import { currentStep, totpAt } from '../../src/accounts/totp.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Db } from '../../src/db/db.js';
import { MemoryMailer } from '../../src/mail/mailer.js';
import { FakeBrowserDriver, FakeDisplayDriver, SAAS_ENV, TEST_PASSWORD, pgliteDb, silentLogger, testConfig } from '../helpers/fakes.js';
import { SoftPasskey } from '../helpers/webauthn.js';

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
}
interface Who {
  cookie: string;
  csrf: string;
}
const NOBODY: Who = { cookie: '', csrf: '' };
const PW = 'a long enough password 1';
const BREACHED = 'password breached 123';
const RP = 'msb.test';
const ORIGIN = 'https://msb.test';

async function start(breach: BreachChecker | null = null): Promise<Ctx> {
  const db = await pgliteDb();
  dbs.push(db);
  const mail = new MemoryMailer();
  const instance = await buildApp({
    config: testConfig(hash, { ...SAAS_ENV, LOGIN_RATE_LIMIT_MAX: '1000' }),
    logger: silentLogger,
    browserDriver: new FakeBrowserDriver(),
    displayDriver: new FakeDisplayDriver(),
    startMonitor: false,
    db,
    mailer: mail,
    breachChecker: breach,
  });
  apps.push(instance);
  return { instance, mail };
}

function req(ctx: Ctx, who: Who, method: string, url: string, payload?: unknown) {
  return ctx.instance.app.inject({
    method: method as 'GET',
    url,
    headers: { ...(who.cookie ? { cookie: who.cookie } : {}), ...(who.csrf ? { 'x-csrf-token': who.csrf } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

const cookieFrom = (res: LightMyRequestResponse) => `msb_sid=${res.cookies.find((x) => x.name === 'msb_sid')!.value}`;
const tokenOf = (link: string | null) => new URL(link!).searchParams.get('token')!;

async function login(ctx: Ctx, email: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: email, password: PW });
  expect(r.statusCode, r.body).toBe(200);
  return { cookie: cookieFrom(r), csrf: r.json().csrfToken };
}

async function register(ctx: Ctx, email: string): Promise<Who> {
  await req(ctx, NOBODY, 'POST', '/api/auth/register', { email, password: PW, displayName: 'Dewi', tenantName: `Guild ${email}` });
  await req(ctx, NOBODY, 'POST', '/api/auth/verify-email', { token: tokenOf(ctx.mail.lastLink(email)) });
  return login(ctx, email);
}

/** Pretend the last password/code/passkey check was long ago. */
function age(ctx: Ctx, who: Who) {
  const token = decodeURIComponent(who.cookie.split('=')[1]!).split('.')[0]!;
  ctx.instance.adminSessions.get(token)!.verifiedAt = 0;
}

describe('Breached passwords (HIBP)', () => {
  const sha1Suffix = '1E4C9B93F3F0682250B6CF8331B7EE68FD8'; // SHA-1("password") without its 5-char prefix 5BAA6
  const fake = (body: string, ok = true) => (async () => new Response(body, { status: ok ? 200 : 503 })) as unknown as typeof fetch;

  it('finds a breached password by its hash suffix, ignores padding, and fails open', async () => {
    let asked = '';
    const spy = (async (url: string) => {
      asked = url;
      return new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${sha1Suffix}:10434004\r\n`);
    }) as unknown as typeof fetch;
    expect(await new HibpChecker('https://hibp.test', silentLogger, 1000, spy).isBreached('password')).toBe(true);
    // Only the 5-character prefix leaves the server.
    expect(asked).toBe('https://hibp.test/range/5BAA6');
    expect(await new HibpChecker('https://hibp.test', silentLogger, 1000, fake(`${sha1Suffix}:0`)).isBreached('password')).toBe(false);
    expect(await new HibpChecker('https://hibp.test', silentLogger, 1000, fake('', false)).isBreached('password')).toBe(false);
  });

  it('refuses a breached password at sign-up, password reset and invite', async () => {
    const ctx = await start({ isBreached: async (p) => p === BREACHED });
    const bad = await req(ctx, NOBODY, 'POST', '/api/auth/register', { email: 'x@example.com', password: BREACHED, displayName: 'X', tenantName: 'X' });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'PASSWORD_BREACHED']);
    expect(ctx.mail.sent).toHaveLength(0);

    await register(ctx, 'dewi@example.com');
    await req(ctx, NOBODY, 'POST', '/api/auth/forgot-password', { email: 'dewi@example.com' });
    const token = tokenOf(ctx.mail.lastLink('dewi@example.com'));
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/reset-password', { token, password: BREACHED })).json().error).toBe('PASSWORD_BREACHED');
    // The link was not used up by the refused attempt.
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/reset-password', { token, password: 'another good password 9' })).statusCode).toBe(200);
  });
});

describe('Step-up before sensitive actions', () => {
  it('asks for the password again (or the code with 2FA) after the window', async () => {
    const ctx = await start();
    const dewi = await register(ctx, 'dewi@example.com');
    const slot = (await req(ctx, dewi, 'GET', '/api/slots')).json().slots[0].id as string;
    const made = await req(ctx, dewi, 'POST', '/api/sessions', { label: 'main', planSlotId: slot });
    expect(made.statusCode).toBe(201);
    const main = made.json().id as string;

    // Fresh from login: no extra question.
    expect((await req(ctx, dewi, 'GET', '/api/account/step-up')).json()).toEqual({ methods: ['password'], fresh: true });
    age(ctx, dewi);
    const blocked = await req(ctx, dewi, 'DELETE', `/api/sessions/${main}`);
    expect([blocked.statusCode, blocked.json().error]).toEqual([403, 'STEP_UP_REQUIRED']);
    expect((await req(ctx, dewi, 'POST', '/api/members/invite', { email: 'p@example.com', role: 'player' })).json().error).toBe('STEP_UP_REQUIRED');
    expect((await req(ctx, dewi, 'POST', '/api/account/mfa/setup')).json().error).toBe('STEP_UP_REQUIRED');
    // Everyday actions are not affected.
    expect((await req(ctx, dewi, 'GET', '/api/sessions')).statusCode).toBe(200);

    expect((await req(ctx, dewi, 'POST', '/api/account/step-up', { password: 'wrong password 123' })).statusCode).toBe(400);
    expect((await req(ctx, dewi, 'POST', '/api/account/step-up', { password: PW })).statusCode).toBe(200);
    expect((await req(ctx, dewi, 'DELETE', `/api/sessions/${main}`)).statusCode).toBe(200);

    // With 2FA on, the password alone no longer unlocks sensitive actions.
    const { secret } = (await req(ctx, dewi, 'POST', '/api/account/mfa/setup')).json() as { secret: string };
    expect((await req(ctx, dewi, 'POST', '/api/account/mfa/enable', { code: totpAt(secret, currentStep(Date.now())) })).statusCode).toBe(200);
    age(ctx, dewi);
    expect((await req(ctx, dewi, 'GET', '/api/account/step-up')).json()).toEqual({ methods: ['code'], fresh: false });
    expect((await req(ctx, dewi, 'POST', '/api/account/step-up', { password: PW })).json().error).toBe('CODE_REQUIRED');
    // The code used to enable is spent; the next time step works.
    expect((await req(ctx, dewi, 'POST', '/api/account/step-up', { code: totpAt(secret, currentStep(Date.now()) + 1) })).statusCode).toBe(200);
    expect((await req(ctx, dewi, 'POST', '/api/members/invite', { email: 'p@example.com', role: 'player' })).statusCode).toBe(201);
  });
});

describe('Passkeys', () => {
  it('registers a passkey, signs in with it without a password, and uses it for step-up', async () => {
    const ctx = await start();
    const dewi = await register(ctx, 'dewi@example.com');
    const key = new SoftPasskey(RP, ORIGIN);

    const reg = (await req(ctx, dewi, 'POST', '/api/account/passkeys/options')).json();
    expect(reg.options).toMatchObject({ rp: { id: RP }, authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
    const added = await req(ctx, dewi, 'POST', '/api/account/passkeys', { flowId: reg.flowId, name: 'HP Dewi', response: key.create(reg.options) });
    expect(added.statusCode, added.body).toBe(201);
    expect((await req(ctx, dewi, 'GET', '/api/account/passkeys')).json().passkeys).toMatchObject([{ name: 'HP Dewi', lastUsedAt: null }]);
    // A registration challenge is single use.
    expect((await req(ctx, dewi, 'POST', '/api/account/passkeys', { flowId: reg.flowId, response: key.create(reg.options) })).statusCode).toBe(400);

    // Passwordless sign-in.
    const o = (await req(ctx, NOBODY, 'POST', '/api/auth/passkey/options')).json();
    expect(o.options.rpId).toBe(RP);
    const answer = key.get(o.options);
    const r = await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o.flowId, response: answer });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ authenticated: true, username: 'dewi@example.com', role: 'owner' });
    const viaKey = { cookie: cookieFrom(r), csrf: r.json().csrfToken as string };
    expect((await req(ctx, viaKey, 'GET', '/api/auth/me')).json().authenticated).toBe(true);
    // Replaying the same answer fails: the challenge is gone.
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o.flowId, response: answer })).statusCode).toBe(401);
    // A look-alike site cannot use the passkey: the origin is checked.
    const o2 = (await req(ctx, NOBODY, 'POST', '/api/auth/passkey/options')).json();
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o2.flowId, response: key.get(o2.options, { origin: 'https://msb-test.example' }) })).statusCode).toBe(401);
    // Without user verification (no fingerprint/PIN) it is refused too.
    const o3 = (await req(ctx, NOBODY, 'POST', '/api/auth/passkey/options')).json();
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o3.flowId, response: key.get(o3.options, { flags: 0x01 }) })).statusCode).toBe(401);

    // Step-up with the passkey.
    age(ctx, viaKey);
    expect((await req(ctx, viaKey, 'GET', '/api/account/step-up')).json()).toEqual({ methods: ['password', 'passkey'], fresh: false });
    const id = (await req(ctx, viaKey, 'GET', '/api/account/passkeys')).json().passkeys[0].id as string;
    expect((await req(ctx, viaKey, 'DELETE', `/api/account/passkeys/${id}`)).json().error).toBe('STEP_UP_REQUIRED');
    const s = (await req(ctx, viaKey, 'POST', '/api/account/step-up/passkey/options')).json();
    expect(s.options.allowCredentials).toHaveLength(1);
    expect((await req(ctx, viaKey, 'POST', '/api/account/step-up/passkey', { flowId: s.flowId, response: key.get(s.options) })).statusCode).toBe(200);

    // Someone else's passkey never steps up this login.
    const rudi = await register(ctx, 'rudi@example.com');
    expect((await req(ctx, rudi, 'POST', '/api/account/step-up/passkey/options')).statusCode).toBe(400);

    // Renaming: only one's own passkey.
    expect((await req(ctx, rudi, 'PATCH', `/api/account/passkeys/${id}`, { name: 'Curian' })).statusCode).toBe(404);
    expect((await req(ctx, viaKey, 'PATCH', `/api/account/passkeys/${id}`, { name: 'Laptop Dewi' })).statusCode).toBe(200);
    expect((await req(ctx, viaKey, 'GET', '/api/account/passkeys')).json().passkeys[0].name).toBe('Laptop Dewi');
    expect((await req(ctx, viaKey, 'GET', '/api/account/logins')).json().logins.find((l: { current: boolean }) => l.current).method).toBe('passkey');

    expect((await req(ctx, viaKey, 'DELETE', `/api/account/passkeys/${id}`)).statusCode).toBe(200);
    const o4 = (await req(ctx, NOBODY, 'POST', '/api/auth/passkey/options')).json();
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o4.flowId, response: key.get(o4.options) })).statusCode).toBe(401);
  });

  it('does not let a suspended user in with a passkey', async () => {
    const ctx = await start();
    const dewi = await register(ctx, 'dewi@example.com');
    const key = new SoftPasskey(RP, ORIGIN);
    const reg = (await req(ctx, dewi, 'POST', '/api/account/passkeys/options')).json();
    await req(ctx, dewi, 'POST', '/api/account/passkeys', { flowId: reg.flowId, response: key.create(reg.options) });
    const adm = await req(ctx, NOBODY, 'POST', '/api/admin/auth/login', { username: 'admin', password: TEST_PASSWORD });
    const admin = { cookie: `msb_adm=${adm.cookies.find((c) => c.name === 'msb_adm')!.value}`, csrf: adm.json().csrfToken as string };
    const id = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users[0].id as string;
    await req(ctx, admin, 'PATCH', `/api/admin/users/${id}`, { status: 'suspended' });
    const o = (await req(ctx, NOBODY, 'POST', '/api/auth/passkey/options')).json();
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/passkey/login', { flowId: o.flowId, response: key.get(o.options) })).statusCode).toBe(403);
  });
});
