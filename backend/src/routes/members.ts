import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberInviteSchema, memberUpdateSchema } from '@seal-msb/shared';
import { parseOrThrow } from '../errors.js';
import type { AccountService } from '../accounts/accounts.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';

const userParams = z.object({ userId: z.uuid() }).strict();

/** SaaS: a tenant owner manages the tenant's own members. Every call is limited to the caller's tenant. */
export function memberRoutes(app: FastifyInstance, accounts: AccountService, logins: AdminSessionStore): void {
  const me = (req: { adminSession: { principal: { tenantId: string; userId: string } } | null }) => req.adminSession!.principal;

  app.get('/api/members', { config: { policy: 'member.manage' } }, async (req) => ({ members: await accounts.listMembers(me(req).tenantId, me(req).userId) }));

  app.post('/api/members/invite', { config: { policy: 'member.manage', stepUp: true } }, async (req, reply) => {
    const body = parseOrThrow(memberInviteSchema, req.body ?? {});
    const p = me(req);
    const user = await accounts.invite({ ...body, tenantId: p.tenantId }, { name: p.userId, ip: req.ip, type: 'user' });
    return reply.code(201).send({ id: user.id });
  });

  app.post('/api/members/:userId/resend-invite', { config: { policy: 'member.manage' } }, async (req) => {
    const p = me(req);
    await accounts.resendInvite(parseOrThrow(userParams, req.params).userId, { name: p.userId, ip: req.ip, type: 'user' }, p.tenantId);
    return { ok: true };
  });

  app.patch('/api/members/:userId', { config: { policy: 'member.manage', stepUp: true } }, async (req) => {
    const { userId } = parseOrThrow(userParams, req.params);
    const p = me(req);
    await accounts.setMemberRole(p.tenantId, userId, parseOrThrow(memberUpdateSchema, req.body ?? {}).role, { userId: p.userId, ip: req.ip });
    // The new role applies from the next login: log the member out now.
    logins.destroyForUser(userId);
    return { ok: true };
  });

  app.delete('/api/members/:userId', { config: { policy: 'member.manage', stepUp: true } }, async (req) => {
    const { userId } = parseOrThrow(userParams, req.params);
    const p = me(req);
    await accounts.removeMember(p.tenantId, userId, { userId: p.userId, ip: req.ip });
    logins.destroyForUser(userId);
    return { ok: true };
  });
}
