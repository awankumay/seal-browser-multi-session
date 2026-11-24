import type { Page } from 'playwright';
import type { BrowserKind, BrowserMode, SessionSpec } from '@seal-msb/shared';

export interface BrowserLaunchOptions {
  sessionId: string;
  /** Owner of the session: its profile key and (session containers) its pod UID are per tenant. */
  tenantId?: string;
  mode: BrowserMode;
  /** Which browser to start; executablePath is resolved by the BrowserRegistry. */
  browser?: BrowserKind;
  /** Executable to start. Absent: CHROMIUM_EXECUTABLE_PATH or Playwright's bundled Chromium. */
  executablePath?: string;
  profileDir: string;
  startUrl: string;
  env: Record<string, string>;
  width: number;
  height: number;
  /** Per-session override of WEBGL_MODE (package render class). */
  webglMode?: 'auto' | 'swiftshader' | 'gpu';
  /** Package resources (SaaS); session containers turn them into CPU/memory limits. */
  spec?: SessionSpec | null;
  startTimeoutMs: number;
  navigationTimeoutMs: number;
}

export interface BrowserEvents {
  /** Fired once when the browser goes away without stop() being called. */
  onUnexpectedClose(reason: string): void;
  onNavigate(url: string): void;
  onLog(level: 'info' | 'warn' | 'error', message: string): void;
}

export interface BrowserHandle {
  /** False when there is no automation channel (manual mode): navigate/newPage reject. */
  readonly controllable: boolean;
  pid(): number | null;
  currentUrl(): string | null;
  title(): Promise<string | null>;
  navigate(url: string): Promise<void>;
  /** Open a throwaway tab in the same profile (used by approved automation routines). */
  newPage(): Promise<Page>;
  close(timeoutMs: number): Promise<void>;
}

export interface BrowserDriver {
  launch(opts: BrowserLaunchOptions, events: BrowserEvents): Promise<BrowserHandle>;
}
