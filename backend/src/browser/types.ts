import type { Page } from 'playwright';

export interface BrowserLaunchOptions {
  sessionId: string;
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
