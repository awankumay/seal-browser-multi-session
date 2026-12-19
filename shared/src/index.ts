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

/** Folder name of an uploaded extension (derived from its manifest name). */
export const extensionIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);

/** Default Telegram settings handed to extensions that support them (System → Extension). */
export const extensionTelegramSchema = z
  .object({
    /** Bot token from @BotFather; absent keeps the saved one. */
    token: z
      .string()
      .trim()
      .regex(/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/, 'Format Bot Token tidak valid (contoh: 123456789:AA…)')
      .optional(),
    /** Empty: each session keeps the chat set in the extension's popup. */
    chatId: z
      .string()
      .trim()
      .regex(/^(-?\d{1,20}|@[A-Za-z0-9_]{4,32})?$/, 'Chat ID harus angka (boleh diawali -) atau @namachannel'),
  })
  .strict();
export type ExtensionTelegramRequest = z.infer<typeof extensionTelegramSchema>;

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
    /** IDs of the installed extensions turned on for this session (replaces the list); takes effect on the next start. */
    extensions: z.array(extensionIdSchema).max(20).optional(),
  })
  .strict();
export type UpdateSessionRequest = z.infer<typeof updateSessionSchema>;

export const loginSchema = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(256),
  })
  .strict();
export type LoginRequest = z.infer<typeof loginSchema>;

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
  /**
   * Render engine busy time as a percentage of one GPU, averaged since the previous sample.
   * Null on WSL2 (/dev/dxg), which exposes no per-process GPU accounting.
   */
  percent: number | null;
  /** GPU memory (VRAM + GTT) held by the session's processes, in bytes; null on WSL2. */
  memoryBytes: number | null;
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
  /** IDs of the installed extensions this session loads at its next start. */
  extensions: string[];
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
  /** Product name for the header and login page (APP_NAME). */
  appName?: string;
  /** Name shown on the avatar; falls back to the username. */
  displayName?: string;
}

/** The single administrator's account as shown on Profil and Keamanan. */
export interface AdminAccount {
  username: string;
  displayName: string;
  /** null while the password still comes from ADMIN_PASSWORD_HASH as installed. */
  passwordChangedAt: string | null;
  /** 'env': ADMIN_PASSWORD_HASH from the env file; 'dashboard': changed in Keamanan. */
  passwordSource: 'env' | 'dashboard';
}

/** One dashboard login (browser) of the administrator. */
export interface AdminLogin {
  id: string;
  /** Coarse "Chrome di Windows" label; the full user agent and IP are not kept. */
  label: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export const updateProfileSchema = z.object({ displayName: z.string().trim().max(80) }).strict();
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(12).max(256),
  })
  .strict();
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;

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

/** An uploaded, unpacked browser extension; each session turns it on for itself (Standalone). */
export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  installedAt: string;
  updatedAt: string;
  fileCount: number;
  sizeBytes: number;
  /** Folder on the server, for "Load unpacked" by hand where the flag is not honored. */
  path: string;
  /** Its ZIP ships server-config.json, so it receives the global settings (Telegram). */
  serverConfig: boolean;
}

/** The saved global Telegram settings. The token itself is never sent back, only the bot's public ID. */
export interface ExtensionTelegramInfo {
  botId: string;
  chatId: string;
}

export interface ExtensionsResponse {
  extensions: ExtensionInfo[];
  /** Null while no global token is saved. */
  telegram: ExtensionTelegramInfo | null;
  maxUploadBytes: number;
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
