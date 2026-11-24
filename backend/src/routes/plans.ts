import type { FastifyInstance } from 'fastify';
import { claimVoucherSchema } from '@seal-msb/shared';
import { parseOrThrow } from '../errors.js';
import type { PlanService } from '../plans/plans.js';
import type { VoucherService } from '../plans/vouchers.js';

/** SaaS customer view of packages: the catalog, the tenant's own slots, and redeeming a voucher. */
export function planRoutes(app: FastifyInstance, plans: PlanService, vouchers: VoucherService): void {
  app.get('/api/plans', { config: { policy: 'plan.read' } }, async () => ({ plans: plans.catalog() }));
  app.get('/api/slots', { config: { policy: 'plan.read' } }, async (req) => ({ slots: await plans.listForTenant(req.adminSession!.principal.tenantId) }));
  // Rate limited so codes cannot be guessed by trying many.
  app.post('/api/vouchers/claim', { config: { policy: 'plan.claim', rateLimit: { max: 10, timeWindow: 15 * 60_000 } } }, async (req, reply) => {
    const slot = await vouchers.claim(parseOrThrow(claimVoucherSchema, req.body ?? {}).code, req.adminSession!.principal, req.ip);
    return reply.code(201).send(slot);
  });
}
