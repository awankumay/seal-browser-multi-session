import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type { ApiError } from '@seal-msb/shared';
import type { AppConfig } from './config.js';
import type { Logger } from './logger.js';
import { AdminSessionStore } from './auth/adminSessions.js';
import { adminSessionFromRaw, originMatches, registerAuth } from './auth/plugin.js';
import { authorize, ownsResource, type Action, type Principal } from './authz/policy.js';
import { BrowserRegistry } from './browser/registry.js';
import type { BrowserDriver } from './browser/types.js';
import type { DisplayDriver } from './display/types.js';
import { HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/accounts.js';
import { adminRoutes } from './routes/admin.js';
import { AccountError, AccountService } from './accounts/accounts.js';
import { HibpChecker, type BreachChecker } from './accounts/breach.js';
import { PasskeyService } from './accounts/passkeys.js';
import { SecretBox } from './accounts/totp.js';
import { PasswordHasher } from './accounts/passwordHash.js';
import { connectPostgres, migrate, rlsBypassed, type Db } from './db/db.js';
import { logMailer, smtpMailer, type Mailer } from './mail/mailer.js';
import type { SuperAdminPrincipal } from './auth/plugin.js';
import { sessionRoutes } from './routes/sessions.js';
import { systemRoutes } from './routes/system.js';
import { SessionError, SessionManager, type SessionErrorCode } from './sessions/manager.js';
import { SessionLogRegistry } from './sessions/sessionLogs.js';
import { SessionStore } from './sessions/store.js';
import { CgroupCpu } from './system/cgroupCpu.js';
import { CapacityManager } from './capacity/capacity.js';
import { SessionCgroups } from './capacity/sessionCgroups.js';
import { pgLogins } from './auth/pgLogins.js';
import { PlanError, PlanService } from './plans/plans.js';
import { planRoutes } from './routes/plans.js';
import { accountSelfRoutes } from './routes/accountSelf.js';
import { memberRoutes } from './routes/members.js';
import { VoucherService } from './plans/vouchers.js';
import { ResourceMonitor } from './system/resourceMonitor.js';
import { ViewerTokenStore } from './viewer/tokens.js';
import { VncProxy } from './viewer/vncProxy.js';

const SESSION_ERROR_STATUS: Record<SessionErrorCode, number> = {
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  LIMIT_REACHED: 409,
  INVALID: 400,
  CONFLICT: 409,
  START_FAILED: 500,
  CAPACITY: 409,
  PLAN_INACTIVE: 409,
};
const PLAN_ERROR_STATUS: Record<PlanError['code'], number> = { NOT_FOUND: 404, INVALID: 400, CONFLICT: 409 };

/** How often running SaaS sessions are checked for an expired or revoked slot. */
const SLOT_SWEEP_MS = 60_000;

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  displayDriver: DisplayDriver;
  browserDriver: BrowserDriver;
  /** Installed-browser lookup (tests pass one with a fake probe). */
  browsers?: BrowserRegistry;
  /** Disable the periodic sampler in unit tests. */
  startMonitor?: boolean;
  /** SaaS mode: database (tests pass PGlite); default connects to DATABASE_URL. */
  db?: Db;
  /** SaaS mode: outgoing mail (tests capture it). */
  mailer?: Mailer;
  /** Breached-password check (tests pass a fake; default HIBP when HIBP_ENABLED). */
  breachChecker?: BreachChecker | null;
}

const ACCOUNT_ERROR_STATUS: Record<AccountError['code'], number> = { INVALID_TOKEN: 400, EMAIL_TAKEN: 409, NOT_FOUND: 404, INVALID: 400, CONFLICT: 409, PASSWORD_BREACHED: 400, LOCKED: 429 };

export interface RoutePolicy {
  method: string;
  url: string;
  policy: Action;
}

export interface App {
  app: FastifyInstance;
  /** Every /api route with its declared authorization action. */
  routes: RoutePolicy[];
  manager: SessionManager;
  monitor: ResourceMonitor;
  proxy: VncProxy;
  adminSessions: AdminSessionStore;
  capacity: CapacityManager;
  /** Stop sessions whose slot expired or was revoked (runs every minute in SaaS mode). */
  sweepSlots(): Promise<void>;
  /** Graceful shutdown: close viewers, stop browsers (desired state kept), close HTTP. */
  close(): Promise<void>;
}

export async function buildApp(deps: AppDeps): Promise<App> {
  const { config, logger } = deps;

  const store = new SessionStore(config.paths.state);
  await store.load();
  const logs = new SessionLogRegistry(path.join(config.paths.logs, 'sessions'), logger);
  await logs.init();
  const browsers = deps.browsers ?? new BrowserRegistry(config.browser);
  const found = await browsers.scan();
  logger.info({ browsers: found.filter((b) => b.path).map((b) => `${b.kind}=${b.path}`) }, 'browsers detected');

  // SaaS mode: customer accounts live in PostgreSQL; the env admin becomes the Super Admin.
  let db: Db | null = null;
  let accounts: AccountService | null = null;
  let superAdmins: AdminSessionStore<SuperAdminPrincipal> | undefined;
  let passkeys: PasskeyService | null = null;
  if (config.mode === 'saas') {
    db = deps.db ?? connectPostgres(config.saas.databaseUrl!);
    const applied = await migrate(db);
    if (applied) logger.info({ applied }, 'database migrations applied');
    if (await rlsBypassed(db)) logger.warn('the database role is a superuser or has BYPASSRLS, so row-level security between tenants is not enforced; use a normal role (docs/saas/dev-saas.md)');
    const mailer = deps.mailer ?? (config.saas.smtpUrl ? smtpMailer(config.saas.smtpUrl, config.saas.mailFrom) : logMailer(logger));
    accounts = new AccountService({ db, hasher: new PasswordHasher(config.saas.pepper, config.saas.argon2MemoryKib), mailer, publicUrl: config.saas.publicUrl, logger, secrets: new SecretBox(config.saas.pepper), breach: deps.breachChecker !== undefined ? deps.breachChecker : config.saas.hibp.enabled ? new HibpChecker(config.saas.hibp.url, logger) : null });
    passkeys = new PasskeyService({ db, accounts, publicUrl: config.saas.publicUrl });
    const persistError = (err: Error) => logger.error({ err: err.message }, 'could not save a login to the database');
    superAdmins = new AdminSessionStore<SuperAdminPrincipal>(config.auth.sessionTtlMs, Date.now, pgLogins<SuperAdminPrincipal>(db, 'superadmin'), persistError);
    await superAdmins.load();
  }
  const capacity = new CapacityManager(config.capacity);
  const plans =
    db && accounts
      ? new PlanService({
          db,
          plans: config.plans,
          capacity,
          // Session containers get their limits from the container engine.
          cgroups: config.capacity.cgroupRoot && config.sessionRuntime === 'process' ? new SessionCgroups(config.capacity.cgroupRoot, logger) : null,
          accounts,
          trialHours: config.saas.trialHours,
          logger,
        })
      : null;

  const manager = new SessionManager({ config, store, logs, displayDriver: deps.displayDriver, browserDriver: deps.browserDriver, browsers, logger, ...(plans ? { gate: plans } : {}) });
  await manager.init();
  const monitor = new ResourceMonitor(config, manager, logger);
  // SaaS: customer logins survive a restart (PostgreSQL); single mode keeps them in memory.
  const adminSessions = db
    ? new AdminSessionStore<Principal>(config.auth.sessionTtlMs, Date.now, pgLogins<Principal>(db, 'customer'), (err) => logger.error({ err: err.message }, 'could not save a login to the database'))
    : new AdminSessionStore<Principal>(config.auth.sessionTtlMs);
  const restored = await adminSessions.load();
  if (restored) logger.info({ restored }, 'logins restored');
  const tokens = new ViewerTokenStore(config.viewer.tokenTtlMs);

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    // The dashboard polls every few seconds; per-request lines are replaced by the audit hook below.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
    bodyLimit: 16 * 1024,
    requestTimeout: 120_000,
  });

  // Accept action POSTs with an empty JSON body (e.g. /start) instead of failing with 400.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new HttpError(400, 'BAD_JSON', 'Request body is not valid JSON'), undefined);
    }
  });

  await app.register(cookie, { secret: config.auth.sessionSecret, hook: 'onRequest' });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.auth.cookieSecure ? [] : null,
      },
    },
    strictTransportSecurity: config.auth.cookieSecure ? { maxAge: 15552000, includeSubDomains: false } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, { global: true, max: config.auth.apiRateLimitPerMinute, timeWindow: 60_000 });

  // Every /api route registered below must declare a policy (see authz/policy.ts); collected for tests.
  const routes: RoutePolicy[] = [];
  app.addHook('onRoute', (r) => {
    if (!r.url.startsWith('/api/')) return;
    for (const method of Array.isArray(r.method) ? r.method : [r.method]) routes.push({ method, url: r.url, policy: r.config?.policy as Action });
  });
  registerAuth(app, config, adminSessions, { sessionTenant: (id) => manager.tenantOf(id), superAdmins, ...(accounts ? { stepUpMs: config.saas.stepUpMs } : {}) });

  // Audit log: every state-changing call and every failure; routine polling only at debug.
  app.addHook('onResponse', async (req, reply) => {
    const entry = { method: req.method, path: req.url.split('?')[0], status: reply.statusCode, ms: Math.round(reply.elapsedTime), ip: req.ip };
    if (reply.statusCode >= 400) req.log.warn(entry, 'request failed');
    else if (req.method !== 'GET' && req.method !== 'HEAD') req.log.info(entry, 'request');
    else req.log.debug(entry, 'request');
  });

  app.setErrorHandler((err: FastifyError | HttpError | SessionError, req, reply) => {
    let status = 500;
    let body: ApiError = { error: 'INTERNAL', message: 'Internal server error' };
    if (err instanceof HttpError) {
      status = err.statusCode;
      body = { error: err.code, message: err.message, details: err.details };
    } else if (err instanceof AccountError) {
      status = ACCOUNT_ERROR_STATUS[err.code];
      body = { error: err.code, message: err.message };
    } else if (err instanceof PlanError) {
      status = PLAN_ERROR_STATUS[err.code];
      body = { error: err.code, message: err.message };
    } else if (err instanceof SessionError) {
      status = SESSION_ERROR_STATUS[err.code];
      body = { error: err.code, message: err.message };
    } else if ((err as FastifyError).statusCode === 429) {
      status = 429;
      body = { error: 'RATE_LIMITED', message: 'Too many requests; try again later' };
    } else if ((err as FastifyError).validation || (err as FastifyError).code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || (err as FastifyError).statusCode === 400) {
      status = (err as FastifyError).statusCode ?? 400;
      body = { error: 'BAD_REQUEST', message: err.message };
    } else if ((err as FastifyError).statusCode && (err as FastifyError).statusCode! < 500) {
      status = (err as FastifyError).statusCode!;
      body = { error: 'BAD_REQUEST', message: err.message };
    }
    if (status >= 500) req.log.error({ err }, 'request failed');
    void reply.code(status).header('cache-control', 'no-store').send(body);
  });

  const proxy = new VncProxy(
    manager,
    tokens,
    {
      holderFromRequest: (req) => {
        const login = adminSessionFromRaw(app, config, adminSessions, req);
        return login ? { loginId: login.id, tenantId: login.principal.tenantId, userId: login.principal.userId } : null;
      },
      mayView: (holder, sessionId) => {
        const login = adminSessions.byId(holder.loginId);
        if (!login || login.principal.tenantId !== holder.tenantId || login.principal.userId !== holder.userId) return false;
        return ownsResource(login.principal, manager.tenantOf(sessionId)) && authorize(login.principal, 'session.view');
      },
      originAllowed: (req) => {
        const origin = req.headers.origin;
        // Browsers always send Origin on WebSocket upgrades; require it.
        return typeof origin === 'string' && originMatches(origin, req.headers.host);
      },
    },
    logger,
  );

  authRoutes(app, config, adminSessions, accounts, passkeys);
  if (db && accounts && superAdmins && plans) {
    accountRoutes(app, config, accounts, adminSessions, plans);
    const vouchers = new VoucherService({ db, plans, accounts });
    adminRoutes(app, { config, accounts, superAdmins, logins: adminSessions, manager, plans, vouchers });
    planRoutes(app, plans, vouchers);
    memberRoutes(app, accounts, adminSessions);
    accountSelfRoutes(app, config, accounts, adminSessions);
  }
  sessionRoutes(app, { config, manager, logs, tokens, proxy, cgroupCpu: new CgroupCpu(), plans });
  systemRoutes(app, { config, manager, monitor });

  const dist = config.paths.frontendDist;
  if (dist && existsSync(path.join(dist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: false,
      index: ['index.html'],
      maxAge: '1h',
      // index.html names the hashed bundle of the current build, so a cached copy keeps the
      // previous release on screen after a deploy. maxAge would override a reply header here.
      setHeaders: (reply, file) => {
        if (path.basename(file) === 'index.html') reply.header('cache-control', 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Not found' } satisfies ApiError);
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'NOT_FOUND', message: 'Not found' } satisfies ApiError));
    if (dist) logger.warn({ dist }, 'FRONTEND_DIST has no index.html; dashboard will not be served');
  }

  adminSessions.onDestroy((sid) => {
    proxy.closeAdmin(sid);
    tokens.revokeForLogin(sid);
  });
  app.server.on('upgrade', (req, socket, head) => {
    // An exception here is outside Fastify and would kill the process before any auth check.
    socket.on('error', () => socket.destroy());
    let status = '404 Not Found';
    try {
      if (proxy.handleUpgrade(req, socket, head)) return;
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'malformed upgrade request');
      status = '400 Bad Request';
    }
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  });

  if (deps.startMonitor !== false) monitor.start();

  // SaaS: stop sessions whose package slot expired or was revoked.
  const sweepSlots = async () => {
    if (!plans) return;
    for (const id of await plans.inactiveSessionIds(manager.runningIds())) {
      await manager.stop(id, 'Masa paket habis').catch(() => undefined);
    }
  };
  const slotSweep = plans && deps.startMonitor !== false ? setInterval(() => void sweepSlots().catch((err: Error) => logger.warn({ err: err.message }, 'slot sweep failed')), SLOT_SWEEP_MS) : null;
  slotSweep?.unref();

  let closed = false;
  return {
    app,
    routes,
    manager,
    monitor,
    proxy,
    adminSessions,
    capacity,
    sweepSlots,
    close: async () => {
      if (closed) return;
      closed = true;
      if (slotSweep) clearInterval(slotSweep);
      monitor.stop();
      proxy.closeAll();
      await manager.shutdown();
      await app.close();
      await logs.close();
      if (db && !deps.db) await db.close();
    },
  };
}
