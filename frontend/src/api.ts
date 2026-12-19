import type {
  AdminAccount,
  AdminLogin,
  ApiError,
  AuthStatus,
  AutomationResult,
  AutomationRoutineInfo,
  BrowsersResponse,
  CreateSessionRequest,
  ExtensionInfo,
  ExtensionsResponse,
  ExtensionTelegramRequest,
  HealthResponse,
  PublicSettings,
  SessionInfo,
  SessionLogEntry,
  StreamStats,
  SystemResources,
  UpdateSessionRequest,
  ViewerTokenResponse,
} from '@seal-msb/shared';

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

/** The CSRF token lives only in memory; it is re-fetched from /api/auth/me after a reload. */
let csrfToken: string | null = null;
let onUnauthenticated: (() => void) | null = null;

export function setUnauthenticatedHandler(fn: () => void): void {
  onUnauthenticated = fn;
}

async function request<T>(method: string, path: string, body?: unknown, raw?: { contentType: string; data: Blob }): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  // Always typed: a proxy (Cloudflare) may forward a bodyless POST as chunked, which Fastify
  // rejects with 415 when there is no content type. An empty JSON body parses as no body.
  if (method !== 'GET') headers['content-type'] = raw?.contentType ?? 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  let res: Response;
  try {
    const payload = raw ? raw.data : body === undefined ? undefined : JSON.stringify(body);
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiRequestError(0, 'NETWORK', 'Cannot reach the server. Check your connection.');
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    // e.g. an HTML error page from the reverse proxy (413 Request Entity Too Large).
    data = { error: 'HTTP_ERROR', message: res.status === 413 ? 'File terlalu besar untuk server/reverse proxy' : `Request failed (${res.status})` };
  }
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiError>;
    if (res.status === 401 && path !== '/api/auth/login') {
      csrfToken = null;
      onUnauthenticated?.();
    }
    throw new ApiRequestError(res.status, err.error ?? 'HTTP_ERROR', err.message ?? `Request failed (${res.status})`, err.details);
  }
  return data as T;
}

export const api = {
  async me(): Promise<AuthStatus> {
    const s = await request<AuthStatus>('GET', '/api/auth/me');
    csrfToken = s.csrfToken ?? null;
    return s;
  },
  async login(username: string, password: string): Promise<AuthStatus> {
    const s = await request<AuthStatus>('POST', '/api/auth/login', { username, password });
    csrfToken = s.csrfToken ?? null;
    return s;
  },
  async logout(): Promise<void> {
    await request('POST', '/api/auth/logout');
    csrfToken = null;
  },
  account: () => request<AdminAccount>('GET', '/api/account'),
  updateProfile: (displayName: string) => request<AdminAccount>('PATCH', '/api/account', { displayName }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<AdminAccount & { signedOut: number }>('POST', '/api/account/password', { currentPassword, newPassword }),
  logins: () => request<{ logins: AdminLogin[] }>('GET', '/api/account/logins'),
  revokeLogin: (id: string) => request<{ ok: true }>('DELETE', `/api/account/logins/${encodeURIComponent(id)}`),
  revokeOtherLogins: () => request<{ signedOut: number }>('POST', '/api/account/logins/revoke-others'),
  health: () => request<HealthResponse>('GET', '/api/health'),
  sessions: () => request<{ sessions: SessionInfo[]; max: number }>('GET', '/api/sessions'),
  session: (id: string) => request<SessionInfo>('GET', `/api/sessions/${encodeURIComponent(id)}`),
  createSession: (req: CreateSessionRequest) => request<SessionInfo>('POST', '/api/sessions', req),
  updateSession: (id: string, req: UpdateSessionRequest) => request<SessionInfo>('PATCH', `/api/sessions/${encodeURIComponent(id)}`, req),
  deleteSession: (id: string, deleteProfile: boolean) =>
    request<{ profileMovedTo: string | null }>('DELETE', `/api/sessions/${encodeURIComponent(id)}?deleteProfile=${deleteProfile}`),
  action: (id: string, action: 'start' | 'stop' | 'restart') => request<SessionInfo>('POST', `/api/sessions/${encodeURIComponent(id)}/${action}`),
  navigate: (id: string, url?: string) => request<SessionInfo>('POST', `/api/sessions/${encodeURIComponent(id)}/navigate`, url ? { url } : {}),
  logs: (id: string, limit = 200) => request<{ entries: SessionLogEntry[] }>('GET', `/api/sessions/${encodeURIComponent(id)}/logs?limit=${limit}`),
  streamStats: (id: string) => request<StreamStats>('GET', `/api/sessions/${encodeURIComponent(id)}/stream-stats`),
  viewerToken: (id: string) => request<ViewerTokenResponse>('POST', `/api/sessions/${encodeURIComponent(id)}/viewer-token`),
  resources: () => request<SystemResources>('GET', '/api/system/resources'),
  settings: () => request<PublicSettings>('GET', '/api/settings'),
  browsers: () => request<BrowsersResponse>('GET', '/api/system/browsers'),
  rescanBrowsers: () => request<BrowsersResponse>('POST', '/api/system/browsers/rescan'),
  extensions: () => request<ExtensionsResponse>('GET', '/api/extensions'),
  uploadExtension: (file: Blob) => request<{ extension: ExtensionInfo; updated: boolean }>('POST', '/api/extensions', undefined, { contentType: 'application/zip', data: file }),
  deleteExtension: (id: string) => request<{ ok: true }>('DELETE', `/api/extensions/${encodeURIComponent(id)}`),
  saveExtensionTelegram: (req: ExtensionTelegramRequest) => request<ExtensionsResponse>('PUT', '/api/extension-config/telegram', req),
  clearExtensionTelegram: () => request<ExtensionsResponse>('DELETE', '/api/extension-config/telegram'),
  routines: () => request<{ enabled: boolean; routines: AutomationRoutineInfo[] }>('GET', '/api/automation/routines'),
  runRoutine: (id: string, routine: string) => request<AutomationResult>('POST', `/api/sessions/${encodeURIComponent(id)}/automation/${routine}`),
};
