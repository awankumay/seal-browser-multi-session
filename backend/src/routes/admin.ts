import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminCreateVoucherSchema, adminGrantSlotSchema, adminInviteSchema, adminUpdateVoucherSchema, adminUpdateSlotSchema, adminUpdateUserSchema, loginSchema, type AdminAuthStatus, type AdminTenant } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AccountService } from '../accounts/accounts.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import { safeEqual, verifyPassword } from '../auth/password.js';
import { adminCookieName, clearSessionCookie, setSessionCookie, type SuperAdminPrincipal } from '../auth/plugin.js';
import type { SessionManager } from '../sessions/manager.js';
import type { PlanService } from '../plans/plans.js';
import type { VoucherService } from '../plans/vouchers.js';

const userParams = z.object({ userId: z.uuid() }).strict();
const tenantParams = z.object({ tenantId: z.uuid() }).strict();
const slotParams = z.object({ slotId: z.uuid() }).strict();
const voucherParams = z.object({ voucherId: z.uuid() }).strict();
const usersQuery = z.object({ q: z.string().trim().max(100).optional() }).strict();
const logsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.number().int().positive().optional() }).strict();

/**
 * Super Admin realm (SaaS mode). Allowed: invite/create users, update users, send a
 * password-reset link, read the content-free audit log. There is no route here that
 * reaches a customer's browser session, profile or stream (docs/saas/plan-saas.md §4A).
 */
export function adminRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; accounts: AccountService; superAdmins: AdminSessionStore<SuperAdminPrincipal>; logins: AdminSessionStore; manager: SessionManager; plans: PlanService; vouchers: VoucherService },
): void {
  const { config, accounts, superAdmins, logins, manager, plans, vouchers } = deps;
  const cookie = adminCookieName(config);
  const actor = (req: { superAdmin: { username: string } | null; ip: string }) => ({ name: req.superAdmin!.username, ip: req.ip });

  app.post(
    '/api/admin/auth/login',
    { config: { policy: 'public', rateLimit: { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs } } },
    async (req, reply): Promise<AdminAuthStatus> => {
      const body = parseOrThrow(loginSchema, req.body);
      const passwordOk = await verifyPassword(body.password, config.auth.passwordHash);
      const userOk = safeEqual(body.username, config.auth.username);
      if (!passwordOk || !userOk) {
        await accounts.audit({ actorType: 'anonymous', action: 'admin.login', ip: req.ip, result: 'failed' });
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }
      if (req.superAdmin) superAdmins.destroy(req.superAdmin.id);
      const s = superAdmins.create(config.auth.username, { userId: config.auth.username });
      setSessionCookie(reply, config, s.token, cookie);
      await accounts.audit({ actorType: 'superadmin', actor: s.username, action: 'admin.login', ip: req.ip });
      return { authenticated: true, username: s.username, csrfToken: s.csrfToken };
    },
  );

  app.get('/api/admin/auth/me', { config: { policy: 'public' } }, async (req): Promise<AdminAuthStatus> =>
    req.superAdmin ? { authenticated: true, username: req.superAdmin.username, csrfToken: req.superAdmin.csrfToken } : { authenticated: false },
  );

  app.post('/api/admin/auth/logout', { config: { policy: 'admin.self' } }, async (req, reply) => {
    if (req.superAdmin) superAdmins.destroy(req.superAdmin.id);
    clearSessionCookie(reply, config, cookie);
    return { ok: true };
  });

  app.get('/api/admin/users', { config: { policy: 'admin.users.read' } }, async (req) => ({ users: await accounts.listUsers(parseOrThrow(usersQuery, req.query ?? {}).q) }));

  app.get('/api/admin/tenants', { config: { policy: 'admin.users.read' } }, async () => {
    const slots = await plans.activeCounts();
    const tenants: AdminTenant[] = (await accounts.listTenants()).map((t) => ({ ...t, activeSlots: slots.get(t.id) ?? 0, sessionCount: manager.listForTenant(t.id).length }));
    return { tenants };
  });

  app.post('/api/admin/users/invite', { config: { policy: 'admin.users.write' } }, async (req, reply) => {
    const user = await accounts.invite(parseOrThrow(adminInviteSchema, req.body ?? {}), actor(req));
    return reply.code(201).send(user);
  });

  app.patch('/api/admin/users/:userId', { config: { policy: 'admin.users.write' } }, async (req) => {
    const { userId } = parseOrThrow(userParams, req.params);
    const patch = parseOrThrow(adminUpdateUserSchema, req.body ?? {});
    const user = await accounts.updateUser(userId, patch, actor(req));
    if (patch.status === 'suspended') {
      // Log the user out everywhere and stop their browsers, without anyone looking at them.
      logins.destroyForUser(userId);
      for (const id of manager.idsOwnedBy(userId)) await manager.stop(id).catch(() => undefined);
    }
    return user;
  });

  app.post('/api/admin/users/:userId/password-reset', { config: { policy: 'admin.users.write' } }, async (req, reply) => {
    await accounts.adminSendReset(parseOrThrow(userParams, req.params).userId, actor(req));
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/admin/users/:userId/resend-invite', { config: { policy: 'admin.users.write' } }, async (req) => {
    await accounts.resendInvite(parseOrThrow(userParams, req.params).userId, actor(req));
    return { ok: true };
  });

  // Vouchers: one code, one package and duration, redeemable by up to maxClaims customers (once each).
  app.get('/api/admin/vouchers', { config: { policy: 'admin.users.read' } }, async () => ({ vouchers: await vouchers.list() }));

  app.post('/api/admin/vouchers', { config: { policy: 'admin.users.write' } }, async (req, reply) => {
    return reply.code(201).send(await vouchers.create(parseOrThrow(adminCreateVoucherSchema, req.body ?? {}), actor(req)));
  });

  app.patch('/api/admin/vouchers/:voucherId', { config: { policy: 'admin.users.write' } }, async (req) => {
    const { voucherId } = parseOrThrow(voucherParams, req.params);
    return vouchers.update(voucherId, parseOrThrow(adminUpdateVoucherSchema, req.body ?? {}), actor(req));
  });

  app.get('/api/admin/vouchers/:voucherId/claims', { config: { policy: 'admin.users.read' } }, async (req) => ({
    claims: await vouchers.claims(parseOrThrow(voucherParams, req.params).voucherId),
  }));

  app.post('/api/admin/users/:userId/mfa-reset', { config: { policy: 'admin.users.write' } }, async (req) => {
    await accounts.adminResetMfa(parseOrThrow(userParams, req.params).userId, actor(req));
    return { ok: true };
  });

  // Packages: the Super Admin grants, changes and revokes slots. Slots never reveal sessions.
  app.get('/api/admin/plans', { config: { policy: 'admin.users.read' } }, async () => ({ plans: plans.catalog() }));

  app.get('/api/admin/tenants/:tenantId/slots', { config: { policy: 'admin.users.read' } }, async (req) => ({
    slots: await plans.listForAdmin(parseOrThrow(tenantParams, req.params).tenantId),
  }));

  app.post('/api/admin/tenants/:tenantId/slots', { config: { policy: 'admin.users.write' } }, async (req, reply) => {
    const { tenantId } = parseOrThrow(tenantParams, req.params);
    const body = parseOrThrow(adminGrantSlotSchema, req.body ?? {});
    const slot = await plans.grant(tenantId, body.planId, body.days * 24 * 3600_000, { actorType: 'superadmin', actor: req.superAdmin!.username, ip: req.ip });
    return reply.code(201).send(slot);
  });

  app.patch('/api/admin/slots/:slotId', { config: { policy: 'admin.users.write' } }, async (req) => {
    const { slotId } = parseOrThrow(slotParams, req.params);
    return plans.update(slotId, parseOrThrow(adminUpdateSlotSchema, req.body ?? {}), actor(req));
  });

  app.delete('/api/admin/slots/:slotId', { config: { policy: 'admin.users.write' } }, async (req) => {
    const sessionId = await plans.revoke(parseOrThrow(slotParams, req.params).slotId, actor(req));
    // Stop the browser that used the slot, without the Super Admin learning which one it was.
    if (sessionId && manager.has(sessionId)) await manager.stop(sessionId, 'Slot paket dicabut').catch(() => undefined);
    return { ok: true };
  });

  app.get('/api/admin/capacity', { config: { policy: 'admin.capacity.read' } }, async () => plans.capacityStatus());

  app.get('/api/admin/logs', { config: { policy: 'admin.logs.read' } }, async (req) => {
    const q = parseOrThrow(logsQuery, req.query ?? {});
    await accounts.audit({ actorType: 'superadmin', actor: req.superAdmin!.username, action: 'admin.logs_viewed', ip: req.ip });
    return { entries: await accounts.listAudit(q.limit, q.before) };
  });
}
