import type { FastifyInstance } from 'fastify';
import type { BrowsersResponse, HealthResponse, PublicSettings } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import type { SessionManager } from '../sessions/manager.js';
import type { ResourceMonitor } from '../system/resourceMonitor.js';

export function systemRoutes(app: FastifyInstance, deps: { config: AppConfig; manager: SessionManager; monitor: ResourceMonitor }): void {
  const { config, manager, monitor } = deps;

  app.get('/api/health', { config: { policy: 'public', rateLimit: false } }, async (_req, reply) => {
    const sessions = manager.list();
    const crashed = sessions.filter((s) => s.state === 'CRASHED' || s.state === 'ERROR').length;
    const body: HealthResponse = {
      status: crashed > 0 ? 'degraded' : 'ok',
      version: config.version,
      uptimeSeconds: Math.round(process.uptime()),
      sessions: { total: sessions.length, running: sessions.filter((s) => s.state === 'RUNNING').length, crashed },
    };
    return reply.header('cache-control', 'no-store').send(body);
  });

  app.get('/api/system/resources', { config: { policy: 'system.read' } }, async () => monitor.current());

  const browsersBody = (): BrowsersResponse => {
    const sessions = manager.list();
    return {
      browsers: manager.browsers.list().map((b) => ({ ...b, sessions: sessions.filter((s) => s.browser === b.kind).map((s) => s.id) })),
      defaultBrowser: config.browser.defaultBrowser,
      scannedAt: manager.browsers.scannedAt?.toISOString() ?? null,
    };
  };
  app.get('/api/system/browsers', { config: { policy: 'system.read' } }, async () => browsersBody());
  app.post('/api/system/browsers/rescan', { config: { policy: 'system.manage' } }, async () => {
    await manager.browsers.scan();
    return browsersBody();
  });

  app.get('/api/settings', { config: { policy: 'self' } }, async (): Promise<PublicSettings> => ({
    gameUrl: config.gameUrl,
    allowedStartOrigins: config.allowedStartOrigins,
    maxSessions: config.maxSessions,
    screen: { width: config.display.width, height: config.display.height, depth: config.display.depth },
    timeouts: { browserStartMs: config.browser.startTimeoutMs, navigationMs: config.browser.navigationTimeoutMs, shutdownMs: config.browser.shutdownTimeoutMs },
    recovery: { enabled: config.recovery.enabled, maxAttempts: config.recovery.maxAttempts },
    resourceLimits: {
      memoryWarnPercent: config.resources.memoryWarnPercent,
      cpuWarnPercent: config.resources.cpuWarnPercent,
      autoStopOnMemoryPercent: config.resources.autoStopOnMemoryPercent,
    },
    automation: { enabled: config.automation.enabled, allowedRoutines: config.automation.allowedRoutines },
    windowManager: config.display.windowManager,
    chromiumSandbox: config.browser.sandbox,
    defaultBrowserMode: config.browser.defaultMode,
    defaultBrowser: config.browser.defaultBrowser,
    version: config.version,
  }));
}
