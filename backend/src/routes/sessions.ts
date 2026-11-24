import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createSessionSchema, sessionIdSchema, updateSessionSchema, type StreamStats, type ViewerTokenResponse } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { SessionManager } from '../sessions/manager.js';
import type { SessionLogRegistry } from '../sessions/sessionLogs.js';
import type { CgroupCpu } from '../system/cgroupCpu.js';
import type { ViewerTokenStore } from '../viewer/tokens.js';
import type { VncProxy } from '../viewer/vncProxy.js';
import { ROUTINES, runRoutine } from '../automation/routines.js';
import type { Action } from '../authz/policy.js';
import type { PlanService } from '../plans/plans.js';

const policy = (p: Action) => ({ config: { policy: p } });
const HIDDEN_SERVER_STATS: StreamStats['server'] = { cpuPercent: null, cpuLimitCores: null, throttledPercent: null };

const idParams = z.object({ id: sessionIdSchema }).strict();
const logsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(200) }).strict();
const deleteQuery = z.object({ deleteProfile: z.enum(['true', 'false']).optional() }).strict();
const navigateBody = z.object({ url: z.url({ protocol: /^https?$/ }).max(2048).optional() }).strict();
const routineParams = z.object({ id: sessionIdSchema, routine: z.string().regex(/^[a-z0-9-]{1,64}$/) }).strict();

export function sessionRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; manager: SessionManager; logs: SessionLogRegistry; tokens: ViewerTokenStore; proxy: VncProxy; cgroupCpu: CgroupCpu; plans?: PlanService | null },
): void {
  const { config, manager, logs, tokens, proxy, cgroupCpu, plans } = deps;
  const id = (params: unknown) => parseOrThrow(idParams, params).id;
  // Ownership is already checked by the auth hook (other tenants' sessions answer 404 there);
  // this only covers a session deleted between that check and the handler.
  const requireExists = (sid: string) => {
    if (!manager.has(sid)) throw new HttpError(404, 'NOT_FOUND', `Session ${sid} not found`);
    return sid;
  };

  app.get('/api/sessions', policy('session.list'), async (req) => ({ sessions: manager.listForTenant(req.adminSession!.principal.tenantId), max: config.maxSessions }));

  app.post('/api/sessions', policy('session.create'), async (req, reply) => {
    const body = parseOrThrow(createSessionSchema, req.body ?? {});
    const { tenantId, userId } = req.adminSession!.principal;
    if (!plans) {
      const { planSlotId: _ignored, id: sid, ...rest } = body;
      if (!sid) throw new HttpError(400, 'INVALID', 'Session ID is required');
      return reply.code(201).send(await manager.create({ ...rest, id: sid }, { tenantId, userId }));
    }
    // SaaS: the server picks the id, so ids never collide between customers and a taken
    // id cannot reveal that another customer has a session by that name.
    if (body.id !== undefined) throw new HttpError(400, 'INVALID', 'Session ID is assigned by the server; send only a label');
    const sid = randomUUID().replace(/-/g, '');
    // Every session runs in one of the tenant's package slots.
    await plans.bind(tenantId, body.planSlotId, sid);
    try {
      return reply.code(201).send(await manager.create({ ...body, id: sid }, { tenantId, userId }));
    } catch (err) {
      await plans.unbind(sid);
      throw err;
    }
  });

  app.get('/api/sessions/:id', policy('session.read'), async (req) => manager.get(requireExists(id(req.params))));

  app.patch('/api/sessions/:id', policy('session.update'), async (req) => {
    const sid = requireExists(id(req.params));
    return manager.update(sid, parseOrThrow(updateSessionSchema, req.body ?? {}));
  });

  // Deleting a session deletes its browser profile (game login): a sensitive action.
  app.delete('/api/sessions/:id', { config: { policy: 'session.delete', stepUp: true } }, async (req) => {
    const sid = requireExists(id(req.params));
    const q = parseOrThrow(deleteQuery, req.query ?? {});
    const out = await manager.remove(sid, { deleteProfile: q.deleteProfile === 'true' });
    // The slot becomes free for a new session.
    await plans?.unbind(sid);
    return out;
  });

  app.post('/api/sessions/:id/start', policy('session.control'), async (req) => manager.start(requireExists(id(req.params))));
  app.post('/api/sessions/:id/stop', policy('session.control'), async (req) => manager.stop(requireExists(id(req.params))));
  app.post('/api/sessions/:id/restart', policy('session.control'), async (req) => manager.restart(requireExists(id(req.params))));

  app.post('/api/sessions/:id/navigate', policy('session.control'), async (req) => {
    const sid = requireExists(id(req.params));
    const body = parseOrThrow(navigateBody, req.body ?? {});
    return manager.navigate(sid, body.url);
  });

  app.get('/api/sessions/:id/logs', policy('session.logs'), async (req) => {
    const sid = requireExists(id(req.params));
    const q = parseOrThrow(logsQuery, req.query ?? {});
    return { sessionId: sid, entries: logs.get(sid, q.limit) };
  });

  app.post('/api/sessions/:id/viewer-token', policy('session.view'), async (req): Promise<ViewerTokenResponse> => {
    const sid = requireExists(id(req.params));
    if (!manager.vncSocketPath(sid)) throw new HttpError(409, 'VIEWER_UNAVAILABLE', 'Session is not running or its remote viewer is not available');
    const login = req.adminSession!;
    const t = tokens.issue(sid, { loginId: login.id, tenantId: login.principal.tenantId, userId: login.principal.userId });
    return { token: t.token, expiresAt: new Date(t.expiresAt).toISOString(), path: `/api/sessions/${encodeURIComponent(sid)}/vnc?token=${t.token}` };
  });

  app.get('/api/sessions/:id/stream-stats', { config: { policy: 'session.view', rateLimit: false } }, async (req, reply) => {
    const sid = requireExists(id(req.params));
    // Container/host CPU is host-wide data: operators only.
    const body: StreamStats = { viewer: proxy.viewerStats(sid, req.adminSession!.id), server: req.adminSession!.principal.operator ? await cgroupCpu.read() : HIDDEN_SERVER_STATS };
    return reply.header('cache-control', 'no-store').send(body);
  });

  app.get('/api/automation/routines', policy('automation.read'), async () => ({
    enabled: config.automation.enabled,
    routines: ROUTINES.map((r) => ({ name: r.name, description: r.description, enabled: config.automation.enabled && config.automation.allowedRoutines.includes(r.name) })),
  }));

  app.post('/api/sessions/:id/automation/:routine', policy('session.automation'), async (req) => {
    const p = parseOrThrow(routineParams, req.params);
    requireExists(p.id);
    const routine = ROUTINES.find((r) => r.name === p.routine);
    if (!routine) throw new HttpError(404, 'NOT_FOUND', 'Unknown routine');
    if (!config.automation.enabled || !config.automation.allowedRoutines.includes(routine.name)) {
      throw new HttpError(403, 'AUTOMATION_DISABLED', 'This routine is disabled. Enable it with AUTOMATION_ENABLED and AUTOMATION_ALLOWED_ROUTINES.');
    }
    const browser = manager.browser(p.id);
    if (!browser) throw new HttpError(409, 'NOT_RUNNING', 'Session is not running');
    if (!browser.controllable) throw new HttpError(409, 'NOT_CONTROLLABLE', 'Diagnostic routines need browser mode "playwright"');
    const info = manager.get(p.id);
    const result = await runRoutine(routine, { newPage: () => browser.newPage(), startUrl: info.startUrl, navigationTimeoutMs: config.browser.navigationTimeoutMs });
    logs.log(p.id, result.ok ? 'info' : 'warn', `Automation routine ${routine.name} ${result.ok ? 'passed' : 'failed'} in ${result.durationMs} ms`);
    return result;
  });
}
