import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp, type App } from '../../src/app.js';
import { LOCK_AFTER_FAILURES } from '../../src/accounts/accounts.js';
import { base32Decode, base32Encode, currentStep, totpAt, verifyTotp } from '../../src/accounts/totp.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Db } from '../../src/db/db.js';
import { MemoryMailer } from '../../src/mail/mailer.js';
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

async function start(db?: Db, mail = new MemoryMailer()): Promise<Ctx> {
  const d = db ?? (await pgliteDb());
  if (!db) dbs.push(d);
  const instance = await buildApp({
    config: testConfig(hash, { ...SAAS_ENV, LOGIN_RATE_LIMIT_MAX: '1000' }),
    logger: silentLogger,
    browserDriver: new FakeBrowserDriver(),
    displayDriver: new FakeDisplayDriver(),
    startMonitor: false,
    db: d,
    mailer: mail,
  });
  apps.push(instance);
  return { instance, mail, db: d };
}

interface Who {
  cookie: string;
  csrf: string;
}
const NOBODY: Who = { cookie: '', csrf: '' };
const PW = 'a long enough password 1';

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

async function register(ctx: Ctx, email: string): Promise<Who> {
  await req(ctx, NOBODY, 'POST', '/api/auth/register', { email, password: PW, displayName: 'Dewi', tenantName: 'Guild Dewi' });
  await req(ctx, NOBODY, 'POST', '/api/auth/verify-email', { token: tokenOf(ctx.mail.lastLink(email)) });
  return login(ctx, email);
}

async function login(ctx: Ctx, email: string): Promise<Who> {
  const r = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: email, password: PW });
  expect(r.statusCode, r.body).toBe(200);
  return { cookie: cookieFrom(r, 'msb_sid'), csrf: r.json().csrfToken };
}

describe('TOTP', () => {
  it('matches the RFC 6238 test vector and refuses reused or far-off codes', () => {
    // RFC 6238 appendix B, SHA-1 secret "12345678901234567890", T = 59 s -> 94287082 (8 digits; 6-digit tail 287082).
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, 1)).toBe('287082');
    const now = 1_700_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(secret, totpAt(secret, step), now, null)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now, null)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step - 3), now, null)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now, null)).toBeNull();
  });
});

describe('SaaS: account security', () => {
  it('keeps customers and the Super Admin logged in across a restart, storing only hashes', async () => {
    const a = await start();
    const dewi = await register(a, 'dewi@example.com');
    const adm = await req(a, NOBODY, 'POST', '/api/admin/auth/login', { username: 'admin', password: TEST_PASSWORD });
    const admin = { cookie: cookieFrom(adm, 'msb_adm'), csrf: adm.json().csrfToken as string };
    await new Promise((r) => setTimeout(r, 50));
    const raw = decodeURIComponent(dewi.cookie.split('=')[1]!).split('.')[0]!;
    const stored = JSON.stringify(await a.db.query('SELECT * FROM login_sessions'));
    expect(stored).not.toContain(raw);

    await a.instance.close();
    apps.splice(apps.indexOf(a.instance), 1);
    const b = await start(a.db, a.mail);
    const me = (await req(b, dewi, 'GET', '/api/auth/me')).json();
    expect(me).toMatchObject({ authenticated: true, username: 'dewi@example.com', csrfToken: dewi.csrf });
    expect((await req(b, dewi, 'GET', '/api/sessions')).statusCode).toBe(200);
    expect((await req(b, admin, 'GET', '/api/admin/users')).statusCode).toBe(200);

    // Logging out removes the stored login too.
    expect((await req(b, dewi, 'POST', '/api/auth/logout')).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect((await b.db.query("SELECT 1 FROM login_sessions WHERE realm = 'customer'")).length).toBe(0);
  });

  it('locks an account after repeated failures, even for the right password, and tells the owner', async () => {
    const ctx = await start();
    await register(ctx, 'dewi@example.com');
    for (let i = 0; i < LOCK_AFTER_FAILURES; i += 1) {
      expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: 'wrong password!!' })).statusCode).toBe(401);
    }
    const locked = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe('ACCOUNT_LOCKED');
    expect(ctx.mail.sent.at(-1)?.subject).toMatch(/dikunci/);
    // Unknown e-mails never lock or answer differently from a wrong password.
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'nobody@example.com', password: PW })).statusCode).toBe(401);

    await ctx.db.query("UPDATE users SET locked_until = now() - interval '1 second'");
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW })).statusCode).toBe(200);
  });

  it('enrols TOTP, then asks for a code at login; recovery codes work once; the admin can reset it', async () => {
    const ctx = await start();
    const dewi = await register(ctx, 'dewi@example.com');
    const other = await login(ctx, 'dewi@example.com');
    expect((await req(ctx, dewi, 'GET', '/api/account/mfa')).json()).toEqual({ enabled: false, recoveryCodesLeft: 0 });

    const setup = (await req(ctx, dewi, 'POST', '/api/account/mfa/setup')).json() as { secret: string; uri: string };
    expect(setup.uri).toMatch(/^otpauth:\/\/totp\/Seal%20MSB%3Adewi%40example.com\?secret=/);
    // The secret is stored encrypted.
    expect(JSON.stringify(await ctx.db.query('SELECT totp_secret FROM users'))).not.toContain(setup.secret);
    expect((await req(ctx, dewi, 'POST', '/api/account/mfa/enable', { code: '000000' })).statusCode).toBe(400);
    const code = () => totpAt(setup.secret, currentStep(Date.now()));
    const enabled = await req(ctx, dewi, 'POST', '/api/account/mfa/enable', { code: code() });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const recovery = enabled.json().recoveryCodes as string[];
    expect(recovery).toHaveLength(10);
    // The other device that logged in with the password alone is signed out; this one stays.
    expect((await req(ctx, other, 'GET', '/api/auth/me')).json().authenticated).toBe(false);
    expect((await req(ctx, dewi, 'GET', '/api/auth/me')).json().authenticated).toBe(true);

    // Password alone is no longer a login.
    const step1 = await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW });
    expect(step1.json()).toMatchObject({ authenticated: false, mfaRequired: true });
    expect(step1.cookies.find((c) => c.name === 'msb_sid')).toBeUndefined();
    const mfaToken = step1.json().mfaToken as string;
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken, code: '123456' })).statusCode).toBe(401);
    // The code used to enable is spent: a fresh login with a recovery code instead.
    const ok = await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken, code: recovery[0]!.toUpperCase() });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ authenticated: true, username: 'dewi@example.com' });
    // A finished challenge and a used recovery code cannot be used again.
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken, code: recovery[1]! })).statusCode).toBe(401);
    const again = (await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW })).json().mfaToken as string;
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken: again, code: recovery[0]! })).statusCode).toBe(401);
    expect((await req(ctx, dewi, 'GET', '/api/account/mfa')).json()).toEqual({ enabled: true, recoveryCodesLeft: 9 });

    // The Super Admin sees only that MFA is on, and can turn it off; the user is told by e-mail.
    const adm = await req(ctx, NOBODY, 'POST', '/api/admin/auth/login', { username: 'admin', password: TEST_PASSWORD });
    const admin = { cookie: cookieFrom(adm, 'msb_adm'), csrf: adm.json().csrfToken as string };
    const users = (await req(ctx, admin, 'GET', '/api/admin/users')).json().users as Array<{ id: string; mfaEnabled: boolean }>;
    expect(users[0]!.mfaEnabled).toBe(true);
    expect(JSON.stringify(users)).not.toContain(setup.secret);
    expect((await req(ctx, admin, 'POST', `/api/admin/users/${users[0]!.id}/mfa-reset`)).statusCode).toBe(200);
    expect(ctx.mail.sent.at(-1)?.subject).toMatch(/2 langkah/);
    expect((await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW })).json().authenticated).toBe(true);
  });

  it('gives a challenge only five tries', async () => {
    const ctx = await start();
    const dewi = await register(ctx, 'dewi@example.com');
    const { secret } = (await req(ctx, dewi, 'POST', '/api/account/mfa/setup')).json() as { secret: string };
    await req(ctx, dewi, 'POST', '/api/account/mfa/enable', { code: totpAt(secret, currentStep(Date.now())) });
    const mfaToken = (await req(ctx, NOBODY, 'POST', '/api/auth/login', { username: 'dewi@example.com', password: PW })).json().mfaToken as string;
    for (let i = 0; i < 5; i += 1) expect((await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken, code: '000000' })).statusCode).toBe(401);
    const r = await req(ctx, NOBODY, 'POST', '/api/auth/login/mfa', { mfaToken, code: totpAt(secret, currentStep(Date.now()) + 1) });
    expect(r.json().error).toBe('MFA_EXPIRED');
  });
});
