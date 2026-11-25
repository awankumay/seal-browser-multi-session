import type { FastifyInstance } from 'fastify';
import { changePasswordSchema, loginSchema, updateProfileSchema, type AdminLogin, type AuthStatus } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { clearSessionCookie, setSessionCookie } from '../auth/plugin.js';
import { hashPassword, safeEqual, verifyPassword } from '../auth/password.js';
import type { AdminAccountStore } from '../auth/adminAccount.js';
import { deviceLabel } from '../auth/device.js';

export function authRoutes(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, account: AdminAccountStore): void {
  const status = (s: { username: string; csrfToken: string }): AuthStatus => ({
    authenticated: true,
    username: s.username,
    csrfToken: s.csrfToken,
    appName: config.appName,
    displayName: account.displayName() || undefined,
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs },
      },
    },
    async (req, reply) => {
      const body = parseOrThrow(loginSchema, req.body);
      // Always run the KDF so response time does not reveal whether the username exists.
      const passwordOk = await verifyPassword(body.password, account.passwordHash());
      const userOk = safeEqual(body.username, config.auth.username);
      if (!passwordOk || !userOk) {
        req.log.warn({ ip: req.ip }, 'failed admin login');
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }
      if (req.adminSession) store.destroy(req.adminSession.id);
      const session = store.create(config.auth.username, deviceLabel(req.headers['user-agent']));
      setSessionCookie(reply, config, session.id);
      req.log.info({ ip: req.ip }, 'admin login');
      return status(session);
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.adminSession) store.destroy(req.adminSession.id);
    clearSessionCookie(reply, config);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req): Promise<AuthStatus> => {
    if (!req.adminSession) return { authenticated: false, appName: config.appName };
    return status(req.adminSession);
  });

  // ---- Profil & Keamanan for the single administrator

  app.get('/api/account', async () => account.summary());

  app.patch('/api/account', async (req) => {
    const body = parseOrThrow(updateProfileSchema, req.body);
    await account.setDisplayName(body.displayName);
    return account.summary();
  });

  app.post(
    '/api/account/password',
    { config: { rateLimit: { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs } } },
    async (req) => {
      const body = parseOrThrow(changePasswordSchema, req.body);
      if (!(await verifyPassword(body.currentPassword, account.passwordHash()))) {
        req.log.warn({ ip: req.ip }, 'admin password change: wrong current password');
        throw new HttpError(400, 'WRONG_PASSWORD', 'Password saat ini salah');
      }
      await account.setPasswordHash(await hashPassword(body.newPassword));
      const signedOut = store.destroyAllExcept(req.adminSession!.id);
      req.log.info({ ip: req.ip, signedOut }, 'admin password changed');
      return { ...account.summary(), signedOut };
    },
  );

  app.get('/api/account/logins', async (req): Promise<{ logins: AdminLogin[] }> => ({
    logins: store
      .list()
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((s) => ({
        id: s.publicId,
        label: s.device,
        createdAt: new Date(s.createdAt).toISOString(),
        lastSeenAt: new Date(s.lastSeenAt).toISOString(),
        current: s.id === req.adminSession!.id,
      })),
  }));

  app.post('/api/account/logins/revoke-others', async (req) => {
    const signedOut = store.destroyAllExcept(req.adminSession!.id);
    req.log.info({ ip: req.ip, signedOut }, 'admin signed out other logins');
    return { signedOut };
  });

  app.delete<{ Params: { id: string } }>('/api/account/logins/:id', async (req) => {
    if (req.params.id === req.adminSession!.publicId) throw new HttpError(400, 'CURRENT_LOGIN', 'Pakai Keluar untuk perangkat ini');
    if (!store.destroyPublic(req.params.id)) throw new HttpError(404, 'NOT_FOUND', 'Login tidak ditemukan');
    return { ok: true };
  });
}
