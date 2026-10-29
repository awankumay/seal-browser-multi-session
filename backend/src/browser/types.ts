import type { Page } from 'playwright';
import type { BrowserMode } from '@seal-msb/shared';

export interface BrowserLaunchOptions {
  sessionId: string;
  mode: BrowserMode;
  profileDir: string;
  startUrl: string;
  env: Record<string, string>;
  width: number;
  height: number;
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
