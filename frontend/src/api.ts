import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
import type {
  AccountActivity,
  AccountProfile,
  LoginDevice,
  Passkey,
  StepUpInfo,
  AdminCreateVoucherRequest,
  AdminUpdateVoucherRequest,
  AdminVoucher,
  AdminVoucherClaim,
  MemberInviteRequest,
  Role,
  TenantMember,
  MfaSetup,
  MfaStatus,
  AdminAuditEntry,
  AdminAuthStatus,
  AdminGrantSlotRequest,
  AdminSlot,
  AdminUpdateSlotRequest,
  CapacityStatus,
  Plan,
  PlanSlot,
  AdminInviteRequest,
  AdminTenant,
  AdminUpdateUserRequest,
  AdminUser,
  AuthConfig,
  RegisterRequest,
  ApiError,
  AuthStatus,
  AutomationResult,
  AutomationRoutineInfo,
  BrowsersResponse,
  CreateSessionRequest,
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
/** Super Admin realm has its own login and CSRF token (SaaS mode). */
let adminCsrfToken: string | null = null;
let onUnauthenticated: (() => void) | null = null;

export function setUnauthenticatedHandler(fn: () => void): void {
  onUnauthenticated = fn;
}

/** Asks the user to confirm it is them (password, code or passkey); resolves false when cancelled. */
let onStepUp: (() => Promise<boolean>) | null = null;
export function setStepUpHandler(fn: (() => Promise<boolean>) | null): void {
  onStepUp = fn;
}

async function request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  // Always typed: a proxy (Cloudflare) may forward a bodyless POST as chunked, which Fastify
  // rejects with 415 when there is no content type. An empty JSON body parses as no body.
  if (method !== 'GET') headers['content-type'] = 'application/json';
  const adminRealm = path.startsWith('/api/admin/');
  const csrf = adminRealm ? adminCsrfToken : csrfToken;
  if (method !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiRequestError(0, 'NETWORK', 'Cannot reach the server. Check your connection.');
  }
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiError>;
    if (res.status === 401 && !adminRealm && !path.startsWith('/api/auth/login')) {
      csrfToken = null;
      onUnauthenticated?.();
    }
    // A sensitive action after a while: confirm it is still the owner, then try once more.
    if (res.status === 403 && err.error === 'STEP_UP_REQUIRED' && onStepUp && !retried && (await onStepUp())) return request<T>(method, path, body, true);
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
  /** Second login step (SaaS, two-step verification on). */
  async loginMfa(mfaToken: string, code: string): Promise<AuthStatus> {
    const s = await request<AuthStatus>('POST', '/api/auth/login/mfa', { mfaToken, code });
    csrfToken = s.csrfToken ?? null;
    return s;
  },
  mfaStatus: () => request<MfaStatus>('GET', '/api/account/mfa'),
  mfaSetup: () => request<MfaSetup>('POST', '/api/account/mfa/setup'),
  mfaEnable: (code: string) => request<{ recoveryCodes: string[] }>('POST', '/api/account/mfa/enable', { code }),
  mfaDisable: (code: string) => request<{ ok: true }>('POST', '/api/account/mfa/disable', { code }),
  // Passkeys and step-up (SaaS)
  passkeys: () => request<{ passkeys: Passkey[] }>('GET', '/api/account/passkeys'),
  passkeyRegisterOptions: () => request<{ flowId: string; options: PublicKeyCredentialCreationOptionsJSON }>('POST', '/api/account/passkeys/options'),
  addPasskey: (flowId: string, response: RegistrationResponseJSON, name?: string) => request<Passkey>('POST', '/api/account/passkeys', { flowId, response, ...(name ? { name } : {}) }),
  renamePasskey: (id: string, name: string) => request<{ ok: true }>('PATCH', `/api/account/passkeys/${encodeURIComponent(id)}`, { name }),
  profile: () => request<AccountProfile>('GET', '/api/account/profile'),
  updateProfile: (displayName: string) => request<AccountProfile>('PATCH', '/api/account/profile', { displayName }),
  renameTenant: (name: string) => request<{ ok: true }>('PATCH', '/api/tenant', { name }),
  changePassword: (currentPassword: string, newPassword: string) => request<{ ok: true }>('POST', '/api/account/password', { currentPassword, newPassword }),
  logins: () => request<{ logins: LoginDevice[] }>('GET', '/api/account/logins'),
  revokeLogin: (id: string) => request<{ ok: true }>('DELETE', `/api/account/logins/${encodeURIComponent(id)}`),
  revokeOtherLogins: () => request<{ ok: true }>('POST', '/api/account/logins/revoke-others'),
  activity: () => request<{ activity: AccountActivity[] }>('GET', '/api/account/activity'),
  removePasskey: (id: string) => request<{ ok: true }>('DELETE', `/api/account/passkeys/${encodeURIComponent(id)}`),
  passkeyLoginOptions: () => request<{ flowId: string; options: PublicKeyCredentialRequestOptionsJSON }>('POST', '/api/auth/passkey/options'),
  async passkeyLogin(flowId: string, response: AuthenticationResponseJSON): Promise<AuthStatus> {
    const s = await request<AuthStatus>('POST', '/api/auth/passkey/login', { flowId, response });
    csrfToken = s.csrfToken ?? null;
    return s;
  },
  stepUpInfo: () => request<StepUpInfo>('GET', '/api/account/step-up'),
  stepUp: (input: { password: string } | { code: string }) => request<{ ok: true }>('POST', '/api/account/step-up', input),
  stepUpPasskeyOptions: () => request<{ flowId: string; options: PublicKeyCredentialRequestOptionsJSON }>('POST', '/api/account/step-up/passkey/options'),
  stepUpPasskey: (flowId: string, response: AuthenticationResponseJSON) => request<{ ok: true }>('POST', '/api/account/step-up/passkey', { flowId, response }),
  async logout(): Promise<void> {
    await request('POST', '/api/auth/logout');
    csrfToken = null;
  },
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
  routines: () => request<{ enabled: boolean; routines: AutomationRoutineInfo[] }>('GET', '/api/automation/routines'),
  runRoutine: (id: string, routine: string) => request<AutomationResult>('POST', `/api/sessions/${encodeURIComponent(id)}/automation/${routine}`),
  // SaaS packages
  plans: () => request<{ plans: Plan[] }>('GET', '/api/plans'),
  slots: () => request<{ slots: PlanSlot[] }>('GET', '/api/slots'),
  claimVoucher: (code: string) => request<PlanSlot>('POST', '/api/vouchers/claim', { code }),
  // SaaS tenant members (owner)
  members: () => request<{ members: TenantMember[] }>('GET', '/api/members'),
  inviteMember: (req: MemberInviteRequest) => request<{ id: string }>('POST', '/api/members/invite', req),
  resendMemberInvite: (id: string) => request<{ ok: true }>('POST', `/api/members/${encodeURIComponent(id)}/resend-invite`),
  setMemberRole: (id: string, role: Role) => request<{ ok: true }>('PATCH', `/api/members/${encodeURIComponent(id)}`, { role }),
  removeMember: (id: string) => request<{ ok: true }>('DELETE', `/api/members/${encodeURIComponent(id)}`),

  // SaaS self-service (public)
  authConfig: () => request<AuthConfig>('GET', '/api/auth/config'),
  register: (req: RegisterRequest) => request<{ ok: true }>('POST', '/api/auth/register', req),
  verifyEmail: (token: string) => request<{ ok: true }>('POST', '/api/auth/verify-email', { token }),
  forgotPassword: (email: string) => request<{ ok: true }>('POST', '/api/auth/forgot-password', { email }),
  resetPassword: (token: string, password: string) => request<{ ok: true }>('POST', '/api/auth/reset-password', { token, password }),
  acceptInvite: (token: string, password: string, displayName: string) => request<{ ok: true }>('POST', '/api/auth/accept-invite', { token, password, displayName }),
};

/** Super Admin API (SaaS mode). Nothing here can reach a customer's browser session. */
export const adminApi = {
  async me(): Promise<AdminAuthStatus> {
    const s = await request<AdminAuthStatus>('GET', '/api/admin/auth/me');
    adminCsrfToken = s.csrfToken ?? null;
    return s;
  },
  async login(username: string, password: string): Promise<AdminAuthStatus> {
    const s = await request<AdminAuthStatus>('POST', '/api/admin/auth/login', { username, password });
    adminCsrfToken = s.csrfToken ?? null;
    return s;
  },
  async logout(): Promise<void> {
    await request('POST', '/api/admin/auth/logout');
    adminCsrfToken = null;
  },
  users: (q?: string) => request<{ users: AdminUser[] }>('GET', `/api/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  tenants: () => request<{ tenants: AdminTenant[] }>('GET', '/api/admin/tenants'),
  invite: (req: AdminInviteRequest) => request<AdminUser>('POST', '/api/admin/users/invite', req),
  updateUser: (id: string, req: AdminUpdateUserRequest) => request<AdminUser>('PATCH', `/api/admin/users/${encodeURIComponent(id)}`, req),
  sendReset: (id: string) => request<{ ok: true }>('POST', `/api/admin/users/${encodeURIComponent(id)}/password-reset`),
  resetMfa: (id: string) => request<{ ok: true }>('POST', `/api/admin/users/${encodeURIComponent(id)}/mfa-reset`),
  resendInvite: (id: string) => request<{ ok: true }>('POST', `/api/admin/users/${encodeURIComponent(id)}/resend-invite`),
  vouchers: () => request<{ vouchers: AdminVoucher[] }>('GET', '/api/admin/vouchers'),
  createVoucher: (req: AdminCreateVoucherRequest) => request<AdminVoucher>('POST', '/api/admin/vouchers', req),
  updateVoucher: (id: string, req: AdminUpdateVoucherRequest) => request<AdminVoucher>('PATCH', `/api/admin/vouchers/${encodeURIComponent(id)}`, req),
  voucherClaims: (id: string) => request<{ claims: AdminVoucherClaim[] }>('GET', `/api/admin/vouchers/${encodeURIComponent(id)}/claims`),
  logs: (limit = 100) => request<{ entries: AdminAuditEntry[] }>('GET', `/api/admin/logs?limit=${limit}`),
  plans: () => request<{ plans: Plan[] }>('GET', '/api/admin/plans'),
  tenantSlots: (tenantId: string) => request<{ slots: AdminSlot[] }>('GET', `/api/admin/tenants/${encodeURIComponent(tenantId)}/slots`),
  grantSlot: (tenantId: string, req: AdminGrantSlotRequest) => request<AdminSlot>('POST', `/api/admin/tenants/${encodeURIComponent(tenantId)}/slots`, req),
  updateSlot: (slotId: string, req: AdminUpdateSlotRequest) => request<AdminSlot>('PATCH', `/api/admin/slots/${encodeURIComponent(slotId)}`, req),
  revokeSlot: (slotId: string) => request<{ ok: true }>('DELETE', `/api/admin/slots/${encodeURIComponent(slotId)}`),
  capacity: () => request<CapacityStatus>('GET', '/api/admin/capacity'),
};
