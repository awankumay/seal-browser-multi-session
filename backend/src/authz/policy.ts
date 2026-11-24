/**
 * Authorization model (SaaS foundation, task list 1.14).
 *
 * Every /api route declares exactly one action in its route config
 * (`{ config: { policy: 'session.read' } }`); a route without one makes the
 * server refuse to start. Actions on one session ("resource actions") are only
 * allowed on routes under /api/sessions/:id, and the ownership check for them
 * runs in a shared hook, never in the handler, so a new route cannot forget it.
 */

/** Every login belongs to exactly one tenant; legacy single-admin data lives in this one. */
export const DEFAULT_TENANT = 'default';

export type Role = 'owner' | 'player' | 'viewer';

export interface Principal {
  tenantId: string;
  userId: string;
  role: Role;
  /** Operators see host-wide data (/api/system/*). Customers never do. */
  operator: boolean;
}

export const ACTIONS = [
  /** No login needed. */
  'public',
  /** Any logged-in principal, on its own login only (logout, settings). */
  'self',
  'session.list',
  'session.create',
  'session.read',
  'session.update',
  'session.delete',
  'session.control',
  'session.view',
  'session.logs',
  'session.automation',
  'automation.read',
  /** The tenant's own package slots and the plan catalog. */
  'plan.read',
  /** Redeem a voucher code into a new slot for the tenant. */
  'plan.claim',
  /** List, invite, change and remove the tenant's own members. */
  'member.manage',
  'system.read',
  'system.manage',
  /** Super Admin realm (/api/admin/*): a separate login that never reaches customer sessions. */
  'admin.self',
  'admin.users.read',
  'admin.users.write',
  'admin.logs.read',
  /** Host capacity in numbers only (no tenant or session detail). */
  'admin.capacity.read',
] as const;
export type Action = (typeof ACTIONS)[number];

/** Actions that target one session; their route must carry the :id parameter. */
export const RESOURCE_ACTIONS: ReadonlySet<Action> = new Set([
  'session.read',
  'session.update',
  'session.delete',
  'session.control',
  'session.view',
  'session.logs',
  'session.automation',
]);

const ROLE_ACTIONS: Record<Role, ReadonlySet<Action>> = {
  owner: new Set(['self', 'session.list', 'session.create', 'session.read', 'session.update', 'session.delete', 'session.control', 'session.view', 'session.logs', 'session.automation', 'automation.read', 'plan.read', 'plan.claim', 'member.manage']),
  player: new Set(['self', 'session.list', 'session.read', 'session.control', 'session.view', 'session.logs', 'automation.read', 'plan.read']),
  viewer: new Set(['self', 'session.list', 'session.read', 'session.view', 'plan.read']),
};

const OPERATOR_ACTIONS: ReadonlySet<Action> = new Set(['system.read', 'system.manage']);

/** Super Admin permissions. Deliberately no session.* action: see docs/saas/plan-saas.md §4A. */
export const ADMIN_ACTIONS: ReadonlySet<Action> = new Set(['admin.self', 'admin.users.read', 'admin.users.write', 'admin.logs.read', 'admin.capacity.read']);

export function isAction(value: unknown): value is Action {
  return typeof value === 'string' && (ACTIONS as readonly string[]).includes(value);
}

/** May this principal perform the action at all (before looking at a specific resource)? */
export function authorize(p: Principal | null, action: Action): boolean {
  if (action === 'public') return true;
  if (!p) return false;
  if (ADMIN_ACTIONS.has(action)) return false; // customer logins never get admin actions
  if (OPERATOR_ACTIONS.has(action)) return p.operator;
  return ROLE_ACTIONS[p.role].has(action);
}

/** Resource check: a session is visible only inside its own tenant. */
export function ownsResource(p: Principal, resourceTenantId: string | null): boolean {
  return resourceTenantId !== null && resourceTenantId === p.tenantId;
}

/**
 * Registration-time check. Throws for an /api route without a valid policy, a
 * resource action on a route without :id, or a session route with :id whose
 * action would skip the ownership check.
 */
export function assertRoutePolicy(method: string, url: string, policy: unknown): void {
  if (!url.startsWith('/api/')) return;
  const where = `${method} ${url}`;
  if (!isAction(policy)) throw new Error(`Route ${where} has no valid authorization policy (config.policy)`);
  const adminRoute = url.startsWith('/api/admin/');
  if (adminRoute && policy !== 'public' && !ADMIN_ACTIONS.has(policy)) throw new Error(`Route ${where} is in the Super Admin realm but uses customer action ${policy}`);
  if (!adminRoute && ADMIN_ACTIONS.has(policy)) throw new Error(`Route ${where} uses admin action ${policy} outside /api/admin/`);
  const scoped = url.startsWith('/api/sessions/:id');
  if (RESOURCE_ACTIONS.has(policy) && !scoped) throw new Error(`Route ${where} uses resource action ${policy} but has no /api/sessions/:id parameter`);
  if (scoped && !RESOURCE_ACTIONS.has(policy)) throw new Error(`Route ${where} targets one session but its policy ${policy} skips the ownership check`);
}
