import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { ManagedProcess } from '../util/managedProcess.js';
import { isAlive } from '../util/procfs.js';
import { pathExists } from '../util/fsx.js';
import { sleep, withTimeout } from '../util/time.js';
import type { DisplayDriver, DisplayEvents, DisplayHandle, DisplayStartOptions } from './types.js';

const execFileAsync = promisify(execFile);
const MAX_VNC_RESTARTS = 5;

/**
 * One private X server per session:
 *   Xvfb :N (no TCP, MIT-MAGIC-COOKIE auth) + optional window manager
 *   + x11vnc listening ONLY on a unix socket inside a 0700 directory.
 * The backend is the only process that can reach that socket and bridges
 * it to authenticated WebSocket viewers.
 */
export class XvfbDisplayDriver implements DisplayDriver {
  constructor(private readonly config: AppConfig['display']) {}

  async start(opts: DisplayStartOptions, events: DisplayEvents): Promise<DisplayHandle> {
    const display = `:${opts.displayNumber}`;
    await fs.mkdir(opts.runtimeDir, { recursive: true, mode: 0o700 });
    await fs.chmod(opts.runtimeDir, 0o700);
    const xauthority = path.join(opts.runtimeDir, 'Xauthority');
    const vncSocket = path.join(opts.runtimeDir, 'vnc.sock');
    if (Buffer.byteLength(vncSocket) > 100) {
      throw new Error(`VNC socket path is too long for a unix socket (${vncSocket}); set RUNTIME_DIR to a short path such as /run/seal-msb`);
    }
    await fs.rm(vncSocket, { force: true });
    await this.clearStaleLock(opts.displayNumber);

    // Fresh MIT-MAGIC-COOKIE every start: only holders of this file can draw on / read the display.
    await fs.rm(xauthority, { force: true });
    await fs.writeFile(xauthority, '', { mode: 0o600 });
    const cookie = randomBytes(16).toString('hex');
    try {
      await execFileAsync(this.config.xauthPath, ['-f', xauthority, 'add', display, '.', cookie]);
    } catch (err) {
      throw new Error(`xauth failed (is the "xauth" package installed?): ${(err as Error).message}`, { cause: err });
    }
    const env = { DISPLAY: display, XAUTHORITY: xauthority };
    const childEnv = { ...process.env, ...env };

    const xvfb = new ManagedProcess(
      'Xvfb',
      this.config.xvfbPath,
      [display, '-screen', '0', `${opts.width}x${opts.height}x${opts.depth}`, '-nolisten', 'tcp', '-auth', xauthority, '-dpi', '96', '+extension', 'RANDR', '-displayfd', '3'],
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] },
    );
    let stopping = false;
    const processes: ManagedProcess[] = [xvfb];

    const stopAll = async () => {
      stopping = true;
      for (const p of [...processes].reverse()) await p.stop(3000);
      await fs.rm(vncSocket, { force: true });
    };

    try {
      await withTimeout(this.waitForXvfb(xvfb), opts.timeoutMs, `Xvfb did not start on ${display} within ${opts.timeoutMs} ms`);
    } catch (err) {
      await stopAll();
      throw new Error(`${(err as Error).message}${xvfb.stderr() ? ` (${xvfb.stderr()})` : ''}`, { cause: err });
    }

    void xvfb.exited.then(({ code, signal }) => {
      if (!stopping) events.onFatalExit(`X server ${display} exited (code=${code}, signal=${signal}) ${xvfb.stderr()}`.trim());
    });

    if (this.config.windowManager !== 'none') {
      // xfwm4 needs xfconfd, which is D-Bus activated: give each display its own private session bus.
      const [cmd, args] =
        this.config.windowManager === 'xfwm4'
          ? ['dbus-run-session', ['--', 'xfwm4', '--compositor=off', '--sm-client-disable']]
          : [this.config.windowManager, [] as string[]];
      const wm = new ManagedProcess(this.config.windowManager, cmd, args, { env: childEnv });
      processes.push(wm);
      void wm.exited.then(({ code }) => {
        if (!stopping) events.onLog('warn', `Window manager ${this.config.windowManager} exited (code=${code}) ${wm.stderr()}`.trim());
      });
    }

    let vnc: ManagedProcess | null = null;
    let vncReady = false;
    let vncRestarts = 0;
    const startVnc = async (): Promise<void> => {
      await fs.rm(vncSocket, { force: true });
      vncReady = false;
      const p = new ManagedProcess(
        'x11vnc',
        this.config.x11vncPath,
        ['-display', display, '-auth', xauthority, '-rfbport', '0', '-unixsock', vncSocket, '-forever', '-shared', '-nopw', '-quiet', '-noxdamage', '-nobell', '-norc', ...(opts.fps ? ['-wait', String(Math.max(5, Math.round(1000 / opts.fps))), '-defer', String(Math.max(5, Math.round(1000 / opts.fps)))] : [])],
        { env: childEnv },
      );
      vnc = p;
      processes.push(p);
      let becameReady = false;
      void p.exited.then(({ code }) => {
        const idx = processes.indexOf(p);
        if (idx >= 0) processes.splice(idx, 1);
        vncReady = false;
        // Failures during startup are reported by the caller; only respawn a server that was working.
        if (stopping || !becameReady) return;
        if (vncRestarts >= MAX_VNC_RESTARTS) {
          events.onLog('error', `VNC server exited (code=${code}) and the restart limit was reached; viewer unavailable. ${p.stderr()}`.trim());
          return;
        }
        vncRestarts += 1;
        events.onLog('warn', `VNC server exited (code=${code}); restarting (${vncRestarts}/${MAX_VNC_RESTARTS}). ${p.stderr()}`.trim());
        void sleep(1000).then(() => (stopping ? undefined : startVnc().catch((e: Error) => events.onLog('error', e.message))));
      });
      const deadline = Date.now() + opts.timeoutMs;
      while (Date.now() < deadline) {
        if (!p.running) throw new Error(`x11vnc exited during startup: ${p.stderr() || 'no output'}`);
        if (await pathExists(vncSocket)) {
          await fs.chmod(vncSocket, 0o600).catch(() => undefined);
          vncReady = true;
          becameReady = true;
          return;
        }
        await sleep(100);
      }
      throw new Error(`x11vnc did not create its socket within ${opts.timeoutMs} ms`);
    };

    try {
      await startVnc();
    } catch (err) {
      // The browser can still run without a viewer; report and continue.
      events.onLog('error', `Remote viewer could not start: ${(err as Error).message}`);
    }

    return {
      env,
      vncSocketPath: () => (vncReady && vnc?.running ? vncSocket : null),
      pids: () => processes.map((p) => p.pid).filter((p): p is number => typeof p === 'number'),
      stop: stopAll,
    };
  }

  private async waitForXvfb(xvfb: ManagedProcess): Promise<void> {
    const fd3 = xvfb.child.stdio[3] as NodeJS.ReadableStream | null;
    await new Promise<void>((resolve, reject) => {
      fd3?.once('data', () => resolve());
      void xvfb.exited.then(({ code }) => reject(new Error(`Xvfb exited during startup (code=${code})`)));
    });
  }

  /** Remove /tmp/.X<N>-lock left by a crashed X server; refuse if the owner is alive. */
  private async clearStaleLock(n: number): Promise<void> {
    const lock = `/tmp/.X${n}-lock`;
    const sock = `/tmp/.X11-unix/X${n}`;
    let content: string;
    try {
      content = await fs.readFile(lock, 'utf8');
    } catch {
      return;
    }
    const pid = Number(content.trim());
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) {
      throw new Error(`X display :${n} is already in use by PID ${pid}. Change DISPLAY_BASE or stop that process.`);
    }
    await fs.rm(lock, { force: true });
    await fs.rm(sock, { force: true });
  }
}
