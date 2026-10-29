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
}

export interface SessionInfo {
  id: string;
  label: string;
  state: SessionState;
  health: SessionHealth;
  startUrl: string;
  autoStart: boolean;
  browserMode: BrowserMode;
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
  warnings: string[];
  sampledAt: string;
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
  version: string;
}

export interface ViewerTokenResponse {
  token: string;
  expiresAt: string;
  /** Relative WebSocket path; the client builds the absolute ws(s):// URL. */
  path: string;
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
