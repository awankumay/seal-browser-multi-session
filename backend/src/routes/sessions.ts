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

const idParams = z.object({ id: sessionIdSchema }).strict();
const logsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(200) }).strict();
const deleteQuery = z.object({ deleteProfile: z.enum(['true', 'false']).optional() }).strict();
const navigateBody = z.object({ url: z.url({ protocol: /^https?$/ }).max(2048).optional() }).strict();
const routineParams = z.object({ id: sessionIdSchema, routine: z.string().regex(/^[a-z0-9-]{1,64}$/) }).strict();

export function sessionRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; manager: SessionManager; logs: SessionLogRegistry; tokens: ViewerTokenStore; proxy: VncProxy; cgroupCpu: CgroupCpu },
): void {
  const { config, manager, logs, tokens, proxy, cgroupCpu } = deps;
  const id = (params: unknown) => parseOrThrow(idParams, params).id;
  const requireExists = (sid: string) => {
    if (!manager.has(sid)) throw new HttpError(404, 'NOT_FOUND', `Session ${sid} not found`);
    return sid;
  };

  app.get('/api/sessions', async () => ({ sessions: manager.list(), max: config.maxSessions }));

  app.post('/api/sessions', async (req, reply) => {
    const body = parseOrThrow(createSessionSchema, req.body ?? {});
    const info = await manager.create(body);
    return reply.code(201).send(info);
  });

  app.get('/api/sessions/:id', async (req) => manager.get(requireExists(id(req.params))));

  app.patch('/api/sessions/:id', async (req) => {
    const sid = requireExists(id(req.params));
    return manager.update(sid, parseOrThrow(updateSessionSchema, req.body ?? {}));
  });

  app.delete('/api/sessions/:id', async (req) => {
    const sid = requireExists(id(req.params));
    const q = parseOrThrow(deleteQuery, req.query ?? {});
    return manager.remove(sid, { deleteProfile: q.deleteProfile === 'true' });
  });

  app.post('/api/sessions/:id/start', async (req) => manager.start(requireExists(id(req.params))));
  app.post('/api/sessions/:id/stop', async (req) => manager.stop(requireExists(id(req.params))));
  app.post('/api/sessions/:id/restart', async (req) => manager.restart(requireExists(id(req.params))));

  app.post('/api/sessions/:id/navigate', async (req) => {
    const sid = requireExists(id(req.params));
    const body = parseOrThrow(navigateBody, req.body ?? {});
    return manager.navigate(sid, body.url);
  });

  app.get('/api/sessions/:id/logs', async (req) => {
    const sid = requireExists(id(req.params));
    const q = parseOrThrow(logsQuery, req.query ?? {});
    return { sessionId: sid, entries: logs.get(sid, q.limit) };
  });

  app.post('/api/sessions/:id/viewer-token', async (req): Promise<ViewerTokenResponse> => {
    const sid = requireExists(id(req.params));
    if (!manager.vncSocketPath(sid)) throw new HttpError(409, 'VIEWER_UNAVAILABLE', 'Session is not running or its remote viewer is not available');
    const t = tokens.issue(sid, req.adminSession!.id);
    return { token: t.token, expiresAt: new Date(t.expiresAt).toISOString(), path: `/api/sessions/${encodeURIComponent(sid)}/vnc?token=${t.token}` };
  });

  app.get('/api/sessions/:id/stream-stats', { config: { rateLimit: false } }, async (req, reply) => {
    const sid = requireExists(id(req.params));
    const body: StreamStats = { viewer: proxy.viewerStats(sid, req.adminSession!.id), server: await cgroupCpu.read() };
    return reply.header('cache-control', 'no-store').send(body);
  });

  app.get('/api/automation/routines', async () => ({
    enabled: config.automation.enabled,
    routines: ROUTINES.map((r) => ({ name: r.name, description: r.description, enabled: config.automation.enabled && config.automation.allowedRoutines.includes(r.name) })),
  }));

  app.post('/api/sessions/:id/automation/:routine', async (req) => {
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
