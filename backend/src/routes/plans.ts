import type { FastifyInstance } from 'fastify';
import type { PlanService } from '../plans/plans.js';

/** SaaS customer view of packages: the catalog and the tenant's own slots. */
export function planRoutes(app: FastifyInstance, plans: PlanService): void {
  app.get('/api/plans', { config: { policy: 'plan.read' } }, async () => ({ plans: plans.catalog() }));
  app.get('/api/slots', { config: { policy: 'plan.read' } }, async (req) => ({ slots: await plans.listForTenant(req.adminSession!.principal.tenantId) }));
}
