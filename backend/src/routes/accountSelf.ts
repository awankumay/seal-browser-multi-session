import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { changePasswordSchema, tenantRenameSchema, updateProfileSchema, type AccountProfile, type LoginDevice } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AccountService } from '../accounts/accounts.js';
import { publicLoginId, type AdminSessionStore } from '../auth/adminSessions.js';

const loginParams = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).strict();

/** SaaS: the logged-in user's own Profil and Keamanan pages. Every call acts on the caller only. */
export function accountSelfRoutes(app: FastifyInstance, config: AppConfig, accounts: AccountService, logins: AdminSessionStore): void {
  const limited = { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs };
  const me = (req: { adminSession: { principal: { tenantId: string; userId: string } } | null }) => req.adminSession!.principal;

  app.get('/api/account/profile', { config: { policy: 'self' } }, async (req): Promise<AccountProfile> => accounts.profile(me(req).userId));

  app.patch('/api/account/profile', { config: { policy: 'self' } }, async (req): Promise<AccountProfile> => {
    const p = me(req);
    await accounts.updateDisplayName(p.userId, p.tenantId, parseOrThrow(updateProfileSchema, req.body ?? {}).displayName, req.ip);
    return accounts.profile(p.userId);
  });

  // Only the owner may rename the guild (tenant).
  app.patch('/api/tenant', { config: { policy: 'member.manage' } }, async (req) => {
    const p = me(req);
    await accounts.renameTenant(p.tenantId, parseOrThrow(tenantRenameSchema, req.body ?? {}).name, { userId: p.userId, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/account/password', { config: { policy: 'self', rateLimit: limited } }, async (req) => {
    const s = req.adminSession!;
    const body = parseOrThrow(changePasswordSchema, req.body ?? {});
    await accounts.changePassword(s.principal.userId, body.currentPassword, body.newPassword, req.ip);
    // Whoever knew the old password is now signed out everywhere else.
    logins.destroyOthers(s.principal.userId, s.id);
    logins.markVerified(s.id);
    return { ok: true };
  });

  app.get('/api/account/logins', { config: { policy: 'self' } }, async (req): Promise<{ logins: LoginDevice[] }> => {
    const s = req.adminSession!;
    return {
      logins: logins.listForUser(s.principal.userId).map((l) => ({
        id: publicLoginId(l.id),
        label: l.device?.label ?? 'Perangkat tidak dikenal',
        method: l.device?.method ?? null,
        createdAt: new Date(l.createdAt).toISOString(),
        lastSeenAt: new Date(l.lastSeenAt).toISOString(),
        current: l.id === s.id,
      })),
    };
  });

  app.delete('/api/account/logins/:id', { config: { policy: 'self' } }, async (req) => {
    const s = req.adminSession!;
    const { id } = parseOrThrow(loginParams, req.params);
    if (id === publicLoginId(s.id)) throw new HttpError(400, 'CURRENT_LOGIN', 'Ini perangkat yang sedang Anda pakai. Gunakan Keluar.');
    if (!logins.destroyForUserById(s.principal.userId, id)) throw new HttpError(404, 'NOT_FOUND', 'Login tidak ditemukan');
    await accounts.audit({ tenantId: s.principal.tenantId, actorType: 'user', actor: s.principal.userId, action: 'auth.logins_revoked', target: `user:${s.principal.userId}`, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/account/logins/revoke-others', { config: { policy: 'self' } }, async (req) => {
    const s = req.adminSession!;
    logins.destroyOthers(s.principal.userId, s.id);
    await accounts.audit({ tenantId: s.principal.tenantId, actorType: 'user', actor: s.principal.userId, action: 'auth.logins_revoked', target: `user:${s.principal.userId}`, ip: req.ip });
    return { ok: true };
  });

  app.get('/api/account/activity', { config: { policy: 'self' } }, async (req) => ({ activity: await accounts.activity(me(req).userId) }));
}
