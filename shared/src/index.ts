/**
 * Types and request schemas shared by the backend and the dashboard.
 * Nothing in here may reference Node or DOM APIs.
 */
import { z } from 'zod';

export const SESSION_STATES = ['STOPPED', 'STARTING', 'RUNNING', 'STOPPING', 'CRASHED', 'ERROR'] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export type SessionHealth = 'healthy' | 'degraded' | 'unhealthy' | 'unknown';

/** Session IDs become directory names and log labels, so keep them boring. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

export const sessionIdSchema = z.string().regex(SESSION_ID_PATTERN, 'Session ID must be 1-32 chars: letters, digits, "-" or "_", starting with a letter or digit');

/**
 * How Chromium is run for a session:
 * - playwright: controlled over --remote-debugging-pipe (navigate, page title, diagnostics)
 * - manual: a plain Chromium process with no automation channel, operated only by a
 *   person through the viewer. Some human-verification pages (e.g. Cloudflare Turnstile)
 *   refuse browsers that report themselves as automation-controlled.
 */
export const BROWSER_MODES = ['playwright', 'manual'] as const;
export type BrowserMode = (typeof BROWSER_MODES)[number];

/**
 * Which Chromium-based browser a session runs. All of them take the same command-line
 * switches, profile layout and X display; only the executable differs.
 * - chromium: the build Playwright installs (Chrome for Testing); always selectable.
 * - chrome: Google Chrome stable.
 * - brave: Brave Browser.
 * - opera: Opera; manual mode only (its Chromium lags behind what Playwright expects).
 */
export const BROWSER_KINDS = ['chromium', 'chrome', 'brave', 'opera'] as const;
export type BrowserKind = (typeof BROWSER_KINDS)[number];

export const BROWSER_NAMES: Record<BrowserKind, string> = {
  chromium: 'Chromium',
  chrome: 'Google Chrome',
  brave: 'Brave',
  opera: 'Opera',
};

export const createSessionSchema = z
  .object({
    id: sessionIdSchema,
    label: z.string().trim().min(1).max(64).optional(),
    /** Optional override of the start URL; must be on an allowed origin (checked server side). */
    startUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
    /** Start the browser automatically when the server boots. */
    autoStart: z.boolean().optional(),
    /** Defaults to BROWSER_MODE from the server configuration. */
    browserMode: z.enum(BROWSER_MODES).optional(),
    /** Defaults to DEFAULT_BROWSER from the server configuration. */
    browser: z.enum(BROWSER_KINDS).optional(),
    /** SaaS mode: the package slot this session runs in (required there, ignored in single mode). */
    planSlotId: z.uuid().optional(),
  })
  .strict();
export type CreateSessionRequest = z.infer<typeof createSessionSchema>;

export const updateSessionSchema = z
  .object({
    label: z.string().trim().min(1).max(64).optional(),
    startUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
    autoStart: z.boolean().optional(),
    /** Takes effect on the next start. */
    browserMode: z.enum(BROWSER_MODES).optional(),
    /** Takes effect on the next start; each browser keeps its own profile (login). */
    browser: z.enum(BROWSER_KINDS).optional(),
  })
  .strict();
export type UpdateSessionRequest = z.infer<typeof updateSessionSchema>;

export const loginSchema = z
  .object({
    /** Single mode: the admin user name. SaaS mode: the e-mail address. */
    username: z.string().min(1).max(254),
    password: z.string().min(1).max(256),
  })
  .strict();
export type LoginRequest = z.infer<typeof loginSchema>;

// ---------------------------------------------------------------- SaaS accounts

export const ROLES = ['owner', 'player', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export type UserStatus = 'pending' | 'active' | 'suspended';
export type DeployMode = 'single' | 'saas';

export const PASSWORD_MIN = 12;
const password = z.string().min(PASSWORD_MIN, `Password minimal ${PASSWORD_MIN} karakter`).max(256);
const email = z.email('E-mail tidak valid').max(254);
const token = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, 'Link tidak valid');

export const registerSchema = z
  .object({
    email,
    password,
    displayName: z.string().trim().min(1).max(80),
    tenantName: z.string().trim().min(1).max(80),
  })
  .strict();
export type RegisterRequest = z.infer<typeof registerSchema>;

export const tokenSchema = z.object({ token }).strict();
export const forgotPasswordSchema = z.object({ email }).strict();
export const resetPasswordSchema = z.object({ token, password }).strict();
/** Second login step: the challenge from /api/auth/login and a TOTP or recovery code. */
export const loginMfaSchema = z.object({ mfaToken: z.string().min(20).max(100), code: z.string().trim().min(6).max(20) }).strict();
export const mfaCodeSchema = z.object({ code: z.string().trim().min(6).max(20) }).strict();
export interface MfaStatus {
  enabled: boolean;
  recoveryCodesLeft: number;
}
export interface MfaSetup {
  secret: string;
  /** otpauth:// URI for the QR code. */
  uri: string;
}
// ---------------------------------------------------------------- Passkeys and step-up

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** A WebAuthn response from the browser; checked in full by the server's WebAuthn library. */
const webauthnResponse = z.looseObject({ id: z.string().min(1).max(1024), type: z.literal('public-key') });
const flowId = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);
export const passkeyRegisterSchema = z.object({ flowId, name: z.string().trim().max(60).optional(), response: webauthnResponse }).strict();
export const passkeyVerifySchema = z.object({ flowId, response: webauthnResponse }).strict();

/** How this login can prove its owner again before a sensitive action. */
export interface StepUpInfo {
  /** 'password' for accounts without 2FA, 'code' (TOTP or recovery) with it; 'passkey' when one is registered. */
  methods: Array<'password' | 'code' | 'passkey'>;
  /** Still inside the window from the last check. */
  fresh: boolean;
}
export const stepUpSchema = z
  .object({ password: z.string().min(1).max(256).optional(), code: z.string().trim().min(6).max(20).optional() })
  .strict()
  .refine((v) => (v.password === undefined) !== (v.code === undefined), 'Isi password atau kode');

export const acceptInviteSchema = z.object({ token, password, displayName: z.string().trim().min(1).max(80) }).strict();

export const adminInviteSchema = z
  .object({
    email,
    role: z.enum(ROLES),
    displayName: z.string().trim().max(80).optional(),
    tenantId: z.uuid().optional(),
    tenantName: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.tenantId) !== Boolean(v.tenantName), 'Pilih tenant yang ada atau isi nama tenant baru (salah satu)');
export type AdminInviteRequest = z.infer<typeof adminInviteSchema>;

export const adminUpdateUserSchema = z
  .object({
    displayName: z.string().trim().max(80).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .strict();
export type AdminUpdateUserRequest = z.infer<typeof adminUpdateUserSchema>;

// ---------------------------------------------------------------- SaaS packages (plans) and slots

export const PLAN_TIERS = ['low', 'medium', 'high'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];
/** none: always software WebGL; preferred: GPU when a GPU slot is free; required: refuse to start without one. */
export type PlanGpu = 'none' | 'preferred' | 'required';
export type RenderClass = 'gpu' | 'software';

/** A package: the resources one session gets. Sold as slots (one running session per slot). */
export interface Plan {
  id: string;
  name: string;
  tier: PlanTier;
  cpuCores: number;
  memoryMb: number;
  gpu: PlanGpu;
  width: number;
  height: number;
  fps: number;
  /** Guaranteed: admitted only when its full share is free. Otherwise the host may overcommit it. */
  guaranteed: boolean;
  /** Given automatically once per tenant after e-mail verification. */
  trial: boolean;
}

export type SlotStatus = 'active' | 'expired' | 'revoked';

export interface PlanSlot {
  id: string;
  planId: string;
  /** Null when the plan was removed from the catalog. */
  plan: Plan | null;
  status: SlotStatus;
  trial: boolean;
  startsAt: string;
  expiresAt: string;
  /** Session bound to this slot, if any (customer view only; the Super Admin never gets it). */
  sessionId: string | null;
}

/** Super Admin view of a slot: no session id or label. */
export type AdminSlot = Omit<PlanSlot, 'sessionId'> & { inUse: boolean };

export const adminGrantSlotSchema = z
  .object({
    planId: z.string().regex(/^[a-z0-9-]{1,32}$/),
    days: z.number().int().min(1).max(366),
  })
  .strict();
export type AdminGrantSlotRequest = z.infer<typeof adminGrantSlotSchema>;

export const adminUpdateSlotSchema = z
  .object({
    planId: z.string().regex(/^[a-z0-9-]{1,32}$/).optional(),
    extendDays: z.number().int().min(1).max(366).optional(),
  })
  .strict()
  .refine((v) => v.planId !== undefined || v.extendDays !== undefined, 'Isi paket baru atau tambahan hari');
export type AdminUpdateSlotRequest = z.infer<typeof adminUpdateSlotSchema>;

// ---------------------------------------------------------------- Vouchers

/** Letters, digits and dashes; compared without dashes or case. */
export const VOUCHER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{3,31}$/;
const voucherCode = z.string().trim().regex(VOUCHER_CODE_PATTERN, 'Kode voucher 4-32 huruf, angka, atau tanda -');

export const adminCreateVoucherSchema = z
  .object({
    /** Leave out to get a random code. */
    code: voucherCode.optional(),
    planId: z.string().regex(/^[a-z0-9-]{1,32}$/),
    durationHours: z.number().int().min(1).max(24 * 366),
    maxClaims: z.number().int().min(1).max(100_000),
    /** Last moment the code can be claimed. */
    validUntil: z.iso.datetime({ offset: true }).optional(),
    note: z.string().trim().max(200).optional(),
  })
  .strict();
export type AdminCreateVoucherRequest = z.infer<typeof adminCreateVoucherSchema>;

export const adminUpdateVoucherSchema = z
  .object({
    status: z.enum(['active', 'disabled']).optional(),
    maxClaims: z.number().int().min(1).max(100_000).optional(),
    validUntil: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Tidak ada perubahan');
export type AdminUpdateVoucherRequest = z.infer<typeof adminUpdateVoucherSchema>;

export const claimVoucherSchema = z.object({ code: voucherCode }).strict();

export type VoucherState = 'active' | 'disabled' | 'expired' | 'used_up';

export interface AdminVoucher {
  id: string;
  code: string;
  planId: string;
  planName: string | null;
  durationHours: number;
  maxClaims: number;
  claimed: number;
  validUntil: string | null;
  status: 'active' | 'disabled';
  /** Status with expiry and quota applied. */
  state: VoucherState;
  note: string;
  createdAt: string;
}

export interface AdminVoucherClaim {
  email: string | null;
  tenantName: string | null;
  claimedAt: string;
  slotExpiresAt: string | null;
}

// ---------------------------------------------------------------- Tenant members (owner)

export interface TenantMember {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: UserStatus;
  lastLoginAt: string | null;
  /** The caller's own row. */
  self: boolean;
}

export const memberInviteSchema = z
  .object({
    email,
    role: z.enum(ROLES),
    displayName: z.string().trim().max(80).optional(),
  })
  .strict();
export type MemberInviteRequest = z.infer<typeof memberInviteSchema>;

export const memberUpdateSchema = z.object({ role: z.enum(ROLES) }).strict();

/** What a running session actually got from its plan. */
export interface SessionSpec {
  planId: string;
  tier: PlanTier;
  render: RenderClass;
  cpuCores: number;
  memoryMb: number;
  width: number;
  height: number;
  fps: number;
  guaranteed: boolean;
}

/** Per-plan quota of this node: how many slots are sold, running, and still fit. */
export interface PlanQuota {
  planId: string;
  name: string;
  tier: PlanTier;
  /** Active slots of this plan (all tenants). */
  sold: number;
  running: number;
  /** Slots of only this plan that would fit on an empty node (with SLOT_OVERSELL). */
  maxPerNode: number;
  /** More slots of this plan that can still be sold without overselling the node. */
  sellable: number;
  /** More sessions of this plan that could start right now. */
  startableNow: number;
}

/** Host capacity in numbers only (Super Admin): no tenant, session or screen information. */
export interface CapacityStatus {
  cpu: { budgetCores: number; reservedCores: number; soldCores: number };
  memory: { budgetMb: number; reservedMb: number; soldMb: number };
  gpu: { slots: number; used: number; sold: number };
  running: Record<PlanTier, number>;
  plans: PlanQuota[];
  overcommitRatio: number;
  /** Sold slots may use up to budget x this (1 = every sold slot can run at the same time). */
  slotOversell: number;
  cgroupEnforced: boolean;
}

export interface AuthConfig {
  mode: DeployMode;
  /** SaaS: whether public sign-up (/register) is open. */
  registration?: boolean;
}

export interface AdminAuthStatus {
  authenticated: boolean;
  username?: string;
  csrfToken?: string;
}

/** What the Super Admin sees about a user: no browser sessions, no profile data. */
export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  status: UserStatus;
  emailVerified: boolean;
  tenantId: string | null;
  tenantName: string | null;
  role: Role | null;
  createdAt: string;
  lastLoginAt: string | null;
  /** Whether two-step verification is on (the admin can turn it off for a user who lost it). */
  mfaEnabled: boolean;
  /** Login locked after too many failures, until this time. */
  lockedUntil: string | null;
}

export interface AdminTenant {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  createdAt: string;
  memberCount: number;
  /** Package slots that are active now. */
  activeSlots: number;
  /** Count only: the Super Admin never sees which sessions or what they show. */
  sessionCount: number;
}

/** Content-free audit record: who did what to which account, never screen, keys or URLs. */
export interface AdminAuditEntry {
  id: number;
  at: string;
  tenantId: string | null;
  actorType: 'user' | 'superadmin' | 'system' | 'anonymous';
  actor: string | null;
  action: string;
  target: string | null;
  ip: string | null;
  result: 'ok' | 'denied' | 'failed';
}

export interface ResourceUsage {
  /**
   * Memory attributable to the session in bytes: sum of PSS (shared pages split
   * between processes) when /proc/<pid>/smaps_rollup is readable, otherwise RSS.
   */
  memoryBytes: number;
  /** Plain sum of RSS; overstates usage because Chromium processes share pages. */
  rssBytes: number;
  /** CPU percentage of one core, averaged since the previous sample. */
  cpuPercent: number;
  processCount: number;
  /**
   * GPU use of the session's processes from DRM fdinfo, or null when no process
   * has a /dev/dri device open (WebGL then runs in software on the CPU).
   */
  gpu: SessionGpuUsage | null;
}

export interface SessionGpuUsage {
  /** Render engine busy time as a percentage of one GPU, averaged since the previous sample. */
  percent: number;
  /** GPU memory (VRAM + GTT) held by the session's processes, in bytes. */
  memoryBytes: number;
}

export interface SessionInfo {
  id: string;
  label: string;
  state: SessionState;
  health: SessionHealth;
  startUrl: string;
  autoStart: boolean;
  browserMode: BrowserMode;
  browser: BrowserKind;
  /** False in manual mode: navigate and diagnostics are not available. */
  controllable: boolean;
  /** X display number used for this session (e.g. 101 -> ":101"). */
  display: number;
  createdAt: string;
  startedAt: string | null;
  stoppedAt: string | null;
  lastActivityAt: string | null;
  currentUrl: string | null;
  pageTitle: string | null;
  lastError: string | null;
  restartCount: number;
  crashCount: number;
  recoveryAttempts: number;
  uptimeSeconds: number | null;
  resources: ResourceUsage | null;
  viewerAvailable: boolean;
  /** SaaS mode: package slot of this session. */
  planSlotId: string | null;
  /** While running in SaaS mode: what the session got from its package. */
  spec: SessionSpec | null;
}

export interface SessionLogEntry {
  time: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
}

export interface SystemResources {
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  loadAverage: [number, number, number];
  cpuCount: number;
  cpuPercent: number;
  memory: { totalBytes: number; availableBytes: number; usedPercent: number };
  disk: { path: string; totalBytes: number; availableBytes: number } | null;
  process: { rssBytes: number; uptimeSeconds: number };
  sessions: { configured: number; running: number; max: number };
  gpu: GpuStatus;
  warnings: string[];
  sampledAt: string;
}

export type GpuVendor = 'amd' | 'intel' | 'nvidia' | 'other';

export interface GpuDevice {
  /** DRM card name (card0) or nvidiaN for devices only seen by nvidia-smi. */
  id: string;
  vendor: GpuVendor;
  /** PCI vendor:device, e.g. "1002:1681". */
  pciId: string | null;
  name: string;
  driver: string | null;
  pciSlot: string | null;
  /** e.g. /dev/dri/renderD128 */
  renderNode: string | null;
  /** The render node exists here and the service user can open it. */
  accessible: boolean;
  /** Averaged over a short burst; at a low clock (see clockMHz) a high value is not saturation. */
  busyPercent: number | null;
  vram: { usedBytes: number; totalBytes: number } | null;
  /** System memory mapped for the GPU; the main pool of integrated GPUs. */
  gtt: { usedBytes: number; totalBytes: number } | null;
  temperatureC: number | null;
  powerWatts: number | null;
  clockMHz: number | null;
  /** Highest shader clock level; the GPU raises its clock towards this under load. */
  clockMaxMHz: number | null;
}

export interface GpuStatus {
  /** WEBGL_MODE from the configuration. */
  webglMode: 'auto' | 'swiftshader' | 'gpu';
  /** /dev/dri exists in this environment (host, or container with the device mapped). */
  devDri: boolean;
  devices: GpuDevice[];
  /**
   * How running sessions render, measured from their open GPU devices:
   * hardware = at least one session uses the GPU, software = none does,
   * unknown = no session is running.
   */
  rendering: 'hardware' | 'software' | 'unknown';
  /** Human-readable setup hints (missing device mapping, permissions, WEBGL_MODE). */
  hints: string[];
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSeconds: number;
  sessions: { total: number; running: number; crashed: number };
}

export interface AuthStatus {
  authenticated: boolean;
  username?: string;
  csrfToken?: string;
  /** SaaS mode: the caller's tenant and role. */
  tenantName?: string;
  role?: Role;
  /** SaaS: the password was right and a second step is needed; send mfaToken with the code to /api/auth/login/mfa. */
  mfaRequired?: boolean;
  mfaToken?: string;
}

export interface PublicSettings {
  gameUrl: string;
  allowedStartOrigins: string[];
  maxSessions: number;
  screen: { width: number; height: number; depth: number };
  timeouts: { browserStartMs: number; navigationMs: number; shutdownMs: number };
  recovery: { enabled: boolean; maxAttempts: number };
  resourceLimits: { memoryWarnPercent: number; cpuWarnPercent: number; autoStopOnMemoryPercent: number | null };
  automation: { enabled: boolean; allowedRoutines: string[] };
  windowManager: string;
  chromiumSandbox: boolean;
  defaultBrowserMode: BrowserMode;
  defaultBrowser: BrowserKind;
  version: string;
}

export interface InstalledBrowser {
  kind: BrowserKind;
  name: string;
  /** Executable found and runnable. Chromium is always selectable (Playwright reports a missing build at start). */
  available: boolean;
  /** First line of `<executable> --version`, or null when it could not be read. */
  version: string | null;
  /** Resolved executable path, or null when none of the known locations exists. */
  path: string | null;
  /** Browser modes this browser may run in. */
  modes: BrowserMode[];
  /** Sessions configured to use this browser. */
  sessions: string[];
}

export interface BrowsersResponse {
  browsers: InstalledBrowser[];
  defaultBrowser: BrowserKind;
  scannedAt: string | null;
}

export interface ViewerTokenResponse {
  token: string;
  expiresAt: string;
  /** Relative WebSocket path; the client builds the absolute ws(s):// URL. */
  path: string;
}

/** Live numbers for the viewer's stats overlay (GET /api/sessions/:id/stream-stats). */
export interface StreamStats {
  /** This login's open viewer connection to the session; null when none is open yet. */
  viewer: {
    /** WebSocket ping→pong round trip through the tunnel, including any queued stream data; null until the first pong. */
    rttMs: number | null;
    /** Stream data the backend sent to this viewer, averaged over the last ping interval. */
    sentKbps: number;
  } | null;
  /** The seal-msb container (cgroup v2); fields are null when the cgroup files are not readable. */
  server: {
    /** CPU used by the whole container, in percent of one core (400 = four cores busy). */
    cpuPercent: number | null;
    /** CPU limit (`cpus:` in compose) in cores; null when unlimited. */
    cpuLimitCores: number | null;
    /** Share of scheduler periods in which the container hit its CPU limit and was paused. */
    throttledPercent: number | null;
  };
}

export interface AutomationRoutineInfo {
  name: string;
  description: string;
  enabled: boolean;
}

export interface AutomationResult {
  routine: string;
  ok: boolean;
  startedAt: string;
  durationMs: number;
  details: Record<string, unknown>;
}

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}
