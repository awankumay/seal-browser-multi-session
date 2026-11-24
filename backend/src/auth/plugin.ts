import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { SESSION_ID_PATTERN } from '@seal-msb/shared';
import { ADMIN_ACTIONS, assertRoutePolicy, authorize, ownsResource, RESOURCE_ACTIONS, type Action } from '../authz/policy.js';
import type { AdminSession, AdminSessionStore } from './adminSessions.js';
import { safeEqual } from './password.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Customer (or single-mode admin) login. Never set on /api/admin/* requests. */
    adminSession: AdminSession | null;
    /** Super Admin login (SaaS mode). Only set on /api/admin/* requests. */
    superAdmin: AdminSession<SuperAdminPrincipal> | null;
  }
  interface FastifyContextConfig {
    /** Authorization action for this route; required on every /api route. */
    policy?: Action;
    /** Sensitive action: the login must have proved its owner recently (SaaS; see STEP_UP_MINUTES). */
    stepUp?: boolean;
  }
}

/** The Super Admin realm has no tenant and no role: its only permissions are ADMIN_ACTIONS. */
export interface SuperAdminPrincipal {
  userId: string;
}

export interface AuthDeps {
  /** SaaS mode only: Super Admin logins, kept apart from customer logins. */
  superAdmins?: AdminSessionStore<SuperAdminPrincipal>;
  /** Tenant that owns a session, or null when the session does not exist. */
  sessionTenant(sessionId: string): string | null;
  /** SaaS: how recent the last password/code/passkey check must be for a stepUp route. */
  stepUpMs?: number;
}

/** Answer for a session the caller may not see: the same as for one that does not exist. */
export function notFound(id: string): HttpError {
  return new HttpError(404, 'NOT_FOUND', `Session ${id} not found`);
}

export function cookieName(config: AppConfig): string {
  // The __Host- prefix makes browsers refuse the cookie unless Secure, Path=/ and no Domain.
  return config.auth.cookieSecure ? '__Host-msb_sid' : 'msb_sid';
}

export function adminCookieName(config: AppConfig): string {
  return config.auth.cookieSecure ? '__Host-msb_adm' : 'msb_adm';
}

function checkCsrf(req: FastifyRequest, expected: string): void {
  if (SAFE_METHODS.has(req.method)) return;
  const token = req.headers['x-csrf-token'];
  if (typeof token !== 'string' || !safeEqual(token, expected)) throw new HttpError(403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Same-origin check: if a browser sent Origin, it must match the Host we are served on. */
export function originMatches(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function registerAuth(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, deps: AuthDeps): void {
  const name = cookieName(config);
  app.decorateRequest('adminSession', null);
  app.decorateRequest('superAdmin', null);
  const adminName = adminCookieName(config);

  // Deny by default: a route without a policy (or with one that skips the ownership check) fails at registration.
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const m of methods) assertRoutePolicy(m, route.url, route.config?.policy);
  });

  const readCookie = <P extends { userId: string }>(req: FastifyRequest, cookie: string, from: AdminSessionStore<P>) => {
    const raw = req.cookies[cookie];
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    return unsigned.valid ? from.get(unsigned.value) : null;
  };

  app.addHook('onRequest', async (req: FastifyRequest) => {
    const url = req.routeOptions.url ?? req.url;
    // Two realms that never mix: the admin cookie is only read on /api/admin/*, the customer cookie everywhere else.
    const adminRealm = url.startsWith('/api/admin/');
    if (adminRealm) req.superAdmin = deps.superAdmins ? readCookie(req, adminName, deps.superAdmins) : null;
    else req.adminSession = readCookie(req, name, store);
    if (!url.startsWith('/api/')) return;

    if (!SAFE_METHODS.has(req.method) && !originMatches(req.headers.origin, req.host)) {
      throw new HttpError(403, 'ORIGIN_MISMATCH', 'Cross-origin request rejected');
    }
    // Unmatched /api URLs have no policy: they need a login too, then answer 404.
    const policy = req.routeOptions.config?.policy;
    if (policy === 'public') return;

    if (adminRealm) {
      if (!req.superAdmin) throw new HttpError(401, 'UNAUTHENTICATED', 'Super Admin login required');
      checkCsrf(req, req.superAdmin.csrfToken);
      if (policy && !ADMIN_ACTIONS.has(policy)) throw new HttpError(403, 'FORBIDDEN', 'Not allowed for the Super Admin');
      return;
    }

    if (!req.adminSession) throw new HttpError(401, 'UNAUTHENTICATED', 'Login required');
    checkCsrf(req, req.adminSession.csrfToken);
    if (!policy) return;
    const principal = req.adminSession.principal;
    if (RESOURCE_ACTIONS.has(policy)) {
      // Ownership first: another tenant's session answers 404 whatever the role, so its existence does not leak.
      const sid = (req.params as Record<string, unknown> | undefined)?.id;
      // A malformed id cannot name any session; the handler's validation answers 400.
      if (typeof sid === 'string' && SESSION_ID_PATTERN.test(sid) && !ownsResource(principal, deps.sessionTenant(sid))) throw notFound(sid);
    }
    if (!authorize(principal, policy)) throw new HttpError(403, 'FORBIDDEN', 'Your role does not allow this action');
    if (req.routeOptions.config?.stepUp && deps.stepUpMs && Date.now() - req.adminSession.verifiedAt > deps.stepUpMs) {
      throw new HttpError(403, 'STEP_UP_REQUIRED', 'Konfirmasi dulu bahwa ini Anda');
    }
  });
}

export function setSessionCookie(reply: FastifyReply, config: AppConfig, sessionId: string, cookie = cookieName(config)): void {
  reply.setCookie(cookie, sessionId, {
    path: '/',
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'strict',
    signed: true,
    maxAge: Math.floor(config.auth.sessionTtlMs / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply, config: AppConfig, cookie = cookieName(config)): void {
  reply.clearCookie(cookie, { path: '/', secure: config.auth.cookieSecure, sameSite: 'strict', httpOnly: true });
}

/** Cookie auth for raw HTTP upgrade requests (WebSocket viewer). */
export function adminSessionFromRaw(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, req: IncomingMessage): AdminSession | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const raw = app.parseCookie(header)[cookieName(config)];
  if (!raw) return null;
  const unsigned = app.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  return store.get(unsigned.value);
}
