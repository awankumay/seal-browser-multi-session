export interface DisplayStartOptions {
  sessionId: string;
  displayNumber: number;
  width: number;
  height: number;
  depth: number;
  /** Cap on frames per second sent to viewers (package setting); absent = x11vnc default. */
  fps?: number;
  /** Private per-session runtime directory (mode 0700). */
  runtimeDir: string;
  timeoutMs: number;
}

export interface DisplayEvents {
  /** The X server itself died; the session cannot continue. */
  onFatalExit(reason: string): void;
  /** Non-fatal component messages (window manager, VNC server restarts). */
  onLog(level: 'info' | 'warn' | 'error', message: string): void;
}

export interface DisplayHandle {
  /** Environment for programs that should draw on this display. */
  env: { DISPLAY: string; XAUTHORITY: string };
  /** Unix socket of the VNC server, or null when the viewer is unavailable. */
  vncSocketPath(): string | null;
  pids(): number[];
  stop(): Promise<void>;
}

export interface DisplayDriver {
  start(opts: DisplayStartOptions, events: DisplayEvents): Promise<DisplayHandle>;
}
