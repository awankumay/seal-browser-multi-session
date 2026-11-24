import type { FastifyInstance } from 'fastify';
import { loginMfaSchema, loginSchema, mfaCodeSchema, passkeyRegisterSchema, passkeyRenameSchema, passkeyVerifySchema, stepUpSchema, type AuthConfig, type AuthStatus, type MfaSetup, type MfaStatus, type StepUpInfo } from '@seal-msb/shared';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import type { PasskeyService } from '../accounts/passkeys.js';
import type { AccountService } from '../accounts/accounts.js';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { clearSessionCookie, setSessionCookie } from '../auth/plugin.js';
import { safeEqual, verifyPassword } from '../auth/password.js';
import { DEFAULT_TENANT } from '../authz/policy.js';
import { MfaChallenges } from '../auth/mfaChallenges.js';
import { deviceLabel } from '../auth/device.js';

const passkeyParams = z.object({ credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/) }).strict();

export function authRoutes(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, accounts: AccountService | null, passkeys: PasskeyService | null = null): void {
  const challenges = new MfaChallenges();
  const device = (req: { headers: { 'user-agent'?: string } }, method: 'password' | 'code' | 'passkey') => ({ label: deviceLabel(req.headers['user-agent']), method });
  const loginLimit = { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs };
  app.get('/api/auth/config', { config: { policy: 'public' } }, async (): Promise<AuthConfig> => ({ mode: config.mode, ...(config.mode === 'saas' ? { registration: config.saas.registration } : {}) }));

  app.post(
    '/api/auth/login',
    {
      config: {
        policy: 'public',
        rateLimit: { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs },
      },
    },
    async (req, reply) => {
      const body = parseOrThrow(loginSchema, req.body);
      if (accounts) {
        // SaaS: customer accounts from the database. The env admin is the Super Admin and logs in at /api/admin/auth/login.
        const r = await accounts.login(body.username, body.password, req.ip);
        if (!r.ok) {
          if (r.reason === 'INVALID_CREDENTIALS') throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid e-mail or password');
          if (r.reason === 'LOCKED') throw new HttpError(429, 'ACCOUNT_LOCKED', 'Too many failed attempts: this account is locked for 15 minutes');
          if (r.reason === 'EMAIL_NOT_VERIFIED') throw new HttpError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your e-mail address first (check your inbox)');
          throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
        }
        if (r.mfaRequired) {
          const res: AuthStatus = { authenticated: false, mfaRequired: true, mfaToken: challenges.create(r.principal, r.email) };
          return res;
        }
        if (req.adminSession) store.destroy(req.adminSession.id);
        const session = store.create(r.email, r.principal, device(req, 'password'));
        setSessionCookie(reply, config, session.token);
        const res: AuthStatus = { authenticated: true, username: session.username, csrfToken: session.csrfToken, role: r.principal.role };
        return res;
      }
      // Always run the KDF so response time does not reveal whether the username exists.
      const passwordOk = await verifyPassword(body.password, config.auth.passwordHash);
      const userOk = safeEqual(body.username, config.auth.username);
      if (!passwordOk || !userOk) {
        req.log.warn({ ip: req.ip }, 'failed admin login');
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }
      if (req.adminSession) store.destroy(req.adminSession.id);
      // Single-admin mode: the one admin owns the default tenant and operates the host.
      const session = store.create(config.auth.username, { tenantId: DEFAULT_TENANT, userId: config.auth.username, role: 'owner', operator: true }, device(req, 'password'));
      setSessionCookie(reply, config, session.token);
      req.log.info({ ip: req.ip }, 'admin login');
      const res: AuthStatus = { authenticated: true, username: session.username, csrfToken: session.csrfToken };
      return res;
    },
  );

  if (accounts) {
    app.post('/api/auth/login/mfa', { config: { policy: 'public', rateLimit: loginLimit } }, async (req, reply) => {
      const body = parseOrThrow(loginMfaSchema, req.body ?? {});
      const c = challenges.attempt(body.mfaToken);
      if (!c) throw new HttpError(401, 'MFA_EXPIRED', 'Login step expired: enter your password again');
      const r = await accounts.mfaVerify(c.principal.userId, body.code, req.ip);
      if (r === 'locked') {
        challenges.done(body.mfaToken);
        throw new HttpError(429, 'ACCOUNT_LOCKED', 'Too many failed attempts: this account is locked for 15 minutes');
      }
      if (r !== 'ok') throw new HttpError(401, 'MFA_INVALID', 'Wrong code');
      challenges.done(body.mfaToken);
      await accounts.finishLogin(c.principal.userId, c.principal.tenantId, req.ip);
      if (req.adminSession) store.destroy(req.adminSession.id);
      const session = store.create(c.email, c.principal, device(req, 'code'));
      setSessionCookie(reply, config, session.token);
      const res: AuthStatus = { authenticated: true, username: session.username, csrfToken: session.csrfToken, role: c.principal.role };
      return res;
    });

    // Two-step verification, managed by each user for their own account.
    app.get('/api/account/mfa', { config: { policy: 'self' } }, async (req): Promise<MfaStatus> => accounts.mfaStatus(req.adminSession!.principal.userId));
    app.post('/api/account/mfa/setup', { config: { policy: 'self', stepUp: true } }, async (req): Promise<MfaSetup> => accounts.mfaSetup(req.adminSession!.principal.userId, req.ip));
    app.post('/api/account/mfa/enable', { config: { policy: 'self', rateLimit: loginLimit } }, async (req) => {
      const s = req.adminSession!;
      const recoveryCodes = await accounts.mfaEnable(s.principal.userId, parseOrThrow(mfaCodeSchema, req.body ?? {}).code, req.ip);
      // Other devices logged in with the password alone are signed out.
      store.destroyOthers(s.principal.userId, s.id);
      return { recoveryCodes };
    });
    app.post('/api/account/mfa/disable', { config: { policy: 'self', rateLimit: loginLimit } }, async (req) => {
      await accounts.mfaDisable(req.adminSession!.principal.userId, parseOrThrow(mfaCodeSchema, req.body ?? {}).code, req.ip);
      return { ok: true };
    });
  }

  if (accounts && passkeys) {
    const loggedIn = (reply: Parameters<typeof setSessionCookie>[0], req: { adminSession: { id: string } | null; headers: { 'user-agent'?: string } }, email: string, principal: Parameters<typeof store.create>[1]): AuthStatus => {
      if (req.adminSession) store.destroy(req.adminSession.id);
      const session = store.create(email, principal, device(req, 'passkey'));
      setSessionCookie(reply, config, session.token);
      return { authenticated: true, username: session.username, csrfToken: session.csrfToken, role: principal.role };
    };

    // Passwordless sign-in with a passkey (discoverable credential: the passkey names the account).
    app.post('/api/auth/passkey/options', { config: { policy: 'public', rateLimit: loginLimit } }, async () => passkeys.authenticationOptions(null));
    app.post('/api/auth/passkey/login', { config: { policy: 'public', rateLimit: loginLimit } }, async (req, reply) => {
      const body = parseOrThrow(passkeyVerifySchema, req.body ?? {});
      const userId = await passkeys.authenticate(body.flowId, body.response as unknown as AuthenticationResponseJSON, null).catch(async (err: Error) => {
        await accounts.audit({ actorType: 'anonymous', action: 'auth.passkey_login', ip: req.ip, result: 'failed' });
        throw new HttpError(401, 'PASSKEY_INVALID', err.message);
      });
      const r = await accounts.passkeyLogin(userId, req.ip);
      if (!r.ok) throw new HttpError(403, r.reason === 'EMAIL_NOT_VERIFIED' ? 'EMAIL_NOT_VERIFIED' : 'ACCOUNT_SUSPENDED', 'This account cannot log in');
      return loggedIn(reply, req, r.email, r.principal);
    });

    app.get('/api/account/passkeys', { config: { policy: 'self' } }, async (req) => ({ passkeys: await passkeys.list(req.adminSession!.principal.userId) }));
    app.post('/api/account/passkeys/options', { config: { policy: 'self', stepUp: true } }, async (req) => passkeys.registrationOptions(req.adminSession!.principal.userId, req.adminSession!.username));
    app.post('/api/account/passkeys', { config: { policy: 'self', stepUp: true } }, async (req, reply) => {
      const body = parseOrThrow(passkeyRegisterSchema, req.body ?? {});
      return reply.code(201).send(await passkeys.register(req.adminSession!.principal.userId, body.flowId, body.response as unknown as RegistrationResponseJSON, body.name ?? '', req.ip));
    });
    app.patch('/api/account/passkeys/:credentialId', { config: { policy: 'self' } }, async (req) => {
      await passkeys.rename(req.adminSession!.principal.userId, parseOrThrow(passkeyParams, req.params).credentialId, parseOrThrow(passkeyRenameSchema, req.body ?? {}).name);
      return { ok: true };
    });
    app.delete('/api/account/passkeys/:credentialId', { config: { policy: 'self', stepUp: true } }, async (req) => {
      await passkeys.remove(req.adminSession!.principal.userId, parseOrThrow(passkeyParams, req.params).credentialId, req.ip);
      return { ok: true };
    });

    // Step-up: prove it is still the owner before a sensitive action.
    app.get('/api/account/step-up', { config: { policy: 'self' } }, async (req): Promise<StepUpInfo> => {
      const s = req.adminSession!;
      const methods: StepUpInfo['methods'] = [(await accounts.hasTotp(s.principal.userId)) ? 'code' : 'password'];
      if ((await passkeys.count(s.principal.userId)) > 0) methods.push('passkey');
      return { methods, fresh: Date.now() - s.verifiedAt <= config.saas.stepUpMs };
    });
    app.post('/api/account/step-up', { config: { policy: 'self', rateLimit: loginLimit } }, async (req) => {
      const s = req.adminSession!;
      const body = parseOrThrow(stepUpSchema, req.body ?? {});
      const totp = await accounts.hasTotp(s.principal.userId);
      // With 2FA on, the password alone is not enough: a stolen password must not unlock sensitive actions.
      if (totp) {
        if (body.code === undefined) throw new HttpError(400, 'CODE_REQUIRED', 'Masukkan kode dari aplikasi authenticator');
        const r = await accounts.mfaVerify(s.principal.userId, body.code, req.ip);
        if (r === 'locked') throw new HttpError(429, 'ACCOUNT_LOCKED', 'Terlalu banyak percobaan. Coba lagi nanti.');
        if (r !== 'ok') throw new HttpError(401, 'MFA_INVALID', 'Kode salah');
      } else {
        if (body.password === undefined) throw new HttpError(400, 'PASSWORD_REQUIRED', 'Masukkan password Anda');
        await accounts.confirmPassword(s.principal.userId, body.password, req.ip);
      }
      store.markVerified(s.id);
      return { ok: true };
    });
    app.post('/api/account/step-up/passkey/options', { config: { policy: 'self', rateLimit: loginLimit } }, async (req) => passkeys.authenticationOptions(req.adminSession!.principal.userId));
    app.post('/api/account/step-up/passkey', { config: { policy: 'self', rateLimit: loginLimit } }, async (req) => {
      const s = req.adminSession!;
      const body = parseOrThrow(passkeyVerifySchema, req.body ?? {});
      await passkeys.authenticate(body.flowId, body.response as unknown as AuthenticationResponseJSON, s.principal.userId);
      await accounts.audit({ tenantId: s.principal.tenantId, actorType: 'user', actor: s.principal.userId, action: 'auth.step_up', target: `user:${s.principal.userId}`, ip: req.ip });
      store.markVerified(s.id);
      return { ok: true };
    });
  }

  app.post('/api/auth/logout', { config: { policy: 'self' } }, async (req, reply) => {
    if (req.adminSession) store.destroy(req.adminSession.id);
    clearSessionCookie(reply, config);
    return { ok: true };
  });

  app.get('/api/auth/me', { config: { policy: 'public' } }, async (req): Promise<AuthStatus> => {
    if (!req.adminSession) return { authenticated: false };
    const s = req.adminSession;
    if (config.mode !== 'saas' || !accounts) return { authenticated: true, username: s.username, csrfToken: s.csrfToken };
    const p = await accounts.profile(s.principal.userId).catch(() => null);
    return { authenticated: true, username: s.username, csrfToken: s.csrfToken, role: s.principal.role, ...(p ? { displayName: p.displayName, tenantName: p.tenantName } : {}) };
  });
}
