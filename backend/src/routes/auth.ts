import type { FastifyInstance } from 'fastify';
import { loginMfaSchema, loginSchema, mfaCodeSchema, type AuthConfig, type AuthStatus, type MfaSetup, type MfaStatus } from '@seal-msb/shared';
import type { AccountService } from '../accounts/accounts.js';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { clearSessionCookie, setSessionCookie } from '../auth/plugin.js';
import { safeEqual, verifyPassword } from '../auth/password.js';
import { DEFAULT_TENANT } from '../authz/policy.js';
import { MfaChallenges } from '../auth/mfaChallenges.js';

export function authRoutes(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, accounts: AccountService | null): void {
  const challenges = new MfaChallenges();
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
        const session = store.create(r.email, r.principal);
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
      const session = store.create(config.auth.username, { tenantId: DEFAULT_TENANT, userId: config.auth.username, role: 'owner', operator: true });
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
      const session = store.create(c.email, c.principal);
      setSessionCookie(reply, config, session.token);
      const res: AuthStatus = { authenticated: true, username: session.username, csrfToken: session.csrfToken, role: c.principal.role };
      return res;
    });

    // Two-step verification, managed by each user for their own account.
    app.get('/api/account/mfa', { config: { policy: 'self' } }, async (req): Promise<MfaStatus> => accounts.mfaStatus(req.adminSession!.principal.userId));
    app.post('/api/account/mfa/setup', { config: { policy: 'self' } }, async (req): Promise<MfaSetup> => accounts.mfaSetup(req.adminSession!.principal.userId, req.ip));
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

  app.post('/api/auth/logout', { config: { policy: 'self' } }, async (req, reply) => {
    if (req.adminSession) store.destroy(req.adminSession.id);
    clearSessionCookie(reply, config);
    return { ok: true };
  });

  app.get('/api/auth/me', { config: { policy: 'public' } }, async (req): Promise<AuthStatus> => {
    if (!req.adminSession) return { authenticated: false };
    const s = req.adminSession;
    return { authenticated: true, username: s.username, csrfToken: s.csrfToken, ...(config.mode === 'saas' ? { role: s.principal.role } : {}) };
  });
}
