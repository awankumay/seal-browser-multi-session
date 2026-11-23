import type { FastifyInstance } from 'fastify';
import { loginSchema, type AuthStatus } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { clearSessionCookie, setSessionCookie } from '../auth/plugin.js';
import { safeEqual, verifyPassword } from '../auth/password.js';
import { DEFAULT_TENANT } from '../authz/policy.js';

export function authRoutes(app: FastifyInstance, config: AppConfig, store: AdminSessionStore): void {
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
    return { authenticated: true, username: req.adminSession.username, csrfToken: req.adminSession.csrfToken };
  });
}
