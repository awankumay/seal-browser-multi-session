import type { FastifyInstance } from 'fastify';
import { loginSchema, type AuthConfig, type AuthStatus } from '@seal-msb/shared';
import type { AccountService } from '../accounts/accounts.js';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { clearSessionCookie, setSessionCookie } from '../auth/plugin.js';
import { safeEqual, verifyPassword } from '../auth/password.js';
import { DEFAULT_TENANT } from '../authz/policy.js';

export function authRoutes(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, accounts: AccountService | null): void {
  app.get('/api/auth/config', { config: { policy: 'public' } }, async (): Promise<AuthConfig> => ({ mode: config.mode }));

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
          if (r.reason === 'EMAIL_NOT_VERIFIED') throw new HttpError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your e-mail address first (check your inbox)');
          throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
        }
        if (req.adminSession) store.destroy(req.adminSession.id);
        const session = store.create(r.email, r.principal);
        setSessionCookie(reply, config, session.id);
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
      setSessionCookie(reply, config, session.id);
      req.log.info({ ip: req.ip }, 'admin login');
      const res: AuthStatus = { authenticated: true, username: session.username, csrfToken: session.csrfToken };
      return res;
    },
  );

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
