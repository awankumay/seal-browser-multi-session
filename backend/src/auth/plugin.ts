import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import type { AdminSession, AdminSessionStore } from './adminSessions.js';
import { safeEqual } from './password.js';

declare module 'fastify' {
  interface FastifyRequest {
    adminSession: AdminSession | null;
  }
}

export function cookieName(config: AppConfig): string {
  // The __Host- prefix makes browsers refuse the cookie unless Secure, Path=/ and no Domain.
  return config.auth.cookieSecure ? '__Host-msb_sid' : 'msb_sid';
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_ROUTES = new Set(['/api/health', '/api/auth/login', '/api/auth/me']);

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

export function registerAuth(app: FastifyInstance, config: AppConfig, store: AdminSessionStore): void {
  const name = cookieName(config);
  app.decorateRequest('adminSession', null);

  app.addHook('onRequest', async (req: FastifyRequest) => {
    const raw = req.cookies[name];
    if (raw) {
      const unsigned = req.unsignCookie(raw);
      req.adminSession = unsigned.valid ? store.get(unsigned.value) : null;
    }
    const url = req.routeOptions.url ?? req.url;
    if (!url.startsWith('/api/')) return;

    if (!SAFE_METHODS.has(req.method) && !originMatches(req.headers.origin, req.host)) {
      throw new HttpError(403, 'ORIGIN_MISMATCH', 'Cross-origin request rejected');
    }
    if (PUBLIC_ROUTES.has(url)) return;
    if (!req.adminSession) throw new HttpError(401, 'UNAUTHENTICATED', 'Login required');
    if (!SAFE_METHODS.has(req.method)) {
      const token = req.headers['x-csrf-token'];
      if (typeof token !== 'string' || !safeEqual(token, req.adminSession.csrfToken)) {
        throw new HttpError(403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
      }
    }
  });
}

export function setSessionCookie(reply: FastifyReply, config: AppConfig, sessionId: string): void {
  reply.setCookie(cookieName(config), sessionId, {
    path: '/',
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'strict',
    signed: true,
    maxAge: Math.floor(config.auth.sessionTtlMs / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply, config: AppConfig): void {
  reply.clearCookie(cookieName(config), { path: '/', secure: config.auth.cookieSecure, sameSite: 'strict', httpOnly: true });
}

/** Cookie auth for raw HTTP upgrade requests (WebSocket viewer). */
export function adminSessionFromRaw(app: FastifyInstance, config: AppConfig, store: AdminSessionStore, req: IncomingMessage): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const raw = app.parseCookie(header)[cookieName(config)];
  if (!raw) return null;
  const unsigned = app.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  return store.get(unsigned.value)?.id ?? null;
}
