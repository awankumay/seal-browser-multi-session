import { chownSync, promises as fs, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { SessionSpec } from "@seal-msb/shared";
import type { AppConfig } from "../config.js";
import {
  buildChromiumArgs,
  clearRestorableTabs,
  clearStaleProfileLock,
} from "../browser/playwrightBrowser.js";
import type {
  BrowserDriver,
  BrowserEvents,
  BrowserHandle,
  BrowserLaunchOptions,
} from "../browser/types.js";
import type {
  DisplayDriver,
  DisplayEvents,
  DisplayHandle,
  DisplayStartOptions,
} from "../display/types.js";
import { VaultKeyWrapper } from "./keyWrappers.js";
import { ProfileVault } from "./profileVault.js";
import { TenantUids } from "./tenantUids.js";
import { ManagedProcess, waitForSpawn } from "../util/managedProcess.js";
import { pathExists } from "../util/fsx.js";
import { safeUrl } from "../util/redact.js";
import { sleep } from "../util/time.js";

const execFileAsync = promisify(execFile);

/** Paths inside the session pod (deploy/session/Dockerfile). */
const POD_PROFILE = "/profile";
const POD_RUNTIME = "/run/session";
const PIDS_MAX = 1024;
/** Pod user when the backend runs as root and SESSION_CONTAINER_USER is unset. */
const ROOT_FALLBACK_UID = 10001;

export type ContainerConfig = AppConfig["container"];

/** Name of a session's container; session ids are already limited to [a-z0-9-]. */
export const containerName = (sessionId: string) => `msb-${sessionId}`;

export interface RunArgsInput {
  sessionId: string;
  profileDir: string;
  runtimeDir: string;
  width: number;
  height: number;
  depth: number;
  fps?: number;
  /** Package resources; null = no plan (single mode): only the pids limit applies. */
  spec: SessionSpec | null;
  user: string;
  /** Group id of /dev/dri render nodes on the host, when the session renders on the GPU. */
  gpuGroup?: number;
  chromiumArgs: string[];
}

/**
 * `docker run` arguments for one session pod (docs/saas/task-list-saas.md 2.1, 2.3, 2.5).
 * The container gets no capabilities, cannot gain privileges, has a read-only root,
 * and sees only this session's profile and runtime directories.
 */
export function buildRunArgs(cfg: ContainerConfig, i: RunArgsInput): string[] {
  const args = [
    "run",
    "--rm",
    "--name",
    containerName(i.sessionId),
    "--label",
    `seal-msb.session=${i.sessionId}`,
    "--user",
    i.user,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=512m,mode=1777",
    "--shm-size",
    "256m",
    "--ipc",
    "private",
    "--pids-limit",
    String(PIDS_MAX),
    "--network",
    cfg.network,
  ];
  if (cfg.ociRuntime) args.push("--runtime", cfg.ociRuntime);
  if (cfg.seccompProfile)
    args.push("--security-opt", `seccomp=${cfg.seccompProfile}`);
  if (i.spec) {
    const mem = `${i.spec.memoryMb}m`;
    // Under contention guaranteed plans win; overcommitted plans give way first.
    args.push(
      "--cpus",
      String(i.spec.cpuCores),
      "--memory",
      mem,
      "--memory-swap",
      mem,
      "--cpu-shares",
      i.spec.guaranteed ? "2048" : "512",
    );
    if (i.spec.render === "gpu") {
      args.push("--device", "/dev/dri");
      if (i.gpuGroup !== undefined)
        args.push("--group-add", String(i.gpuGroup));
    }
  }
  args.push(
    "-v",
    `${i.profileDir}:${POD_PROFILE}:rw`,
    "-v",
    `${i.runtimeDir}:${POD_RUNTIME}:rw`,
  );
  args.push(
    "-e",
    `MSB_WIDTH=${i.width}`,
    "-e",
    `MSB_HEIGHT=${i.height}`,
    "-e",
    `MSB_DEPTH=${i.depth}`,
  );
  if (i.fps) args.push("-e", `MSB_FPS=${i.fps}`);
  args.push(cfg.image, ...i.chromiumArgs);
  return args;
}

/** Chromium arguments inside the pod: manual mode, profile at /profile, the container is the sandbox. */
export function podChromiumArgs(
  browser: AppConfig["browser"],
  opts: Pick<
    BrowserLaunchOptions,
    "width" | "height" | "webglMode" | "startUrl"
  >,
  egressProxy?: string,
): string[] {
  const args = buildChromiumArgs(browser, opts);
  args.push(
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  );
  args.push(`--user-data-dir=${POD_PROFILE}`);
  // The profile may live on a tmpfs (encrypted profiles): keep the HTTP cache bounded.
  args.push("--disk-cache-size=104857600");
  // Chromium's own sandbox needs user namespaces, which the default seccomp profile and
  // no-new-privileges refuse; the pod (no capabilities, own namespaces) takes its place.
  args.push("--no-sandbox");
  if (egressProxy) {
    // The pod network has no route out: everything goes through the allowlist proxy.
    // Chromium sends host names to the proxy, so no DNS is needed inside the pod.
    args.push(
      `--proxy-server=${egressProxy}`,
      "--proxy-bypass-list=<-loopback>",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    );
  }
  args.push(opts.startUrl);
  return args;
}

interface Pending {
  opts: DisplayStartOptions;
  events: DisplayEvents;
  proc: ManagedProcess | null;
  hostPid: number | null;
  ready: boolean;
  stopping: boolean;
  stopped: Promise<void> | null;
  /** Plaintext profile of this run (runtime dir, tmpfs) when profiles are encrypted. */
  workDir: string | null;
  sessionDir: string | null;
  sealTimer: NodeJS.Timeout | null;
  tenantId: string;
}

/**
 * SESSION_RUNTIME=container: each session runs in its own container (session pod)
 * holding Xvfb, the window manager, x11vnc and Chromium. The backend only reaches the
 * pod through the VNC unix socket in the session's runtime directory.
 *
 * The manager starts a display, then a browser. Here the display step only prepares
 * the directories and the browser step starts the whole pod, so both drivers share state.
 */
export class ContainerSessionDriver {
  private readonly pods = new Map<string, Pending>();
  private readonly vault: ProfileVault | null;
  private readonly tenantUids: TenantUids | null;
  readonly display: DisplayDriver;
  readonly browser: BrowserDriver;

  constructor(
    private readonly cfg: ContainerConfig,
    private readonly appConfig: Pick<AppConfig, "browser">,
    private readonly run: (args: string[]) => Promise<string> = async (args) =>
      (await execFileAsync(cfg.cli, args, { timeout: 30_000 })).stdout,
  ) {
    // With Vault, PROFILE_MASTER_KEY (if still set) only opens profiles sealed before the move.
    this.vault = cfg.vault
      ? new ProfileVault(new VaultKeyWrapper(cfg.vault), cfg.profileKey ? [cfg.profileKey] : [])
      : cfg.profileKey
        ? new ProfileVault(cfg.profileKey)
        : null;
    if (cfg.tenantUidBase > 0) assertCanChown(cfg.tenantUidBase);
    this.tenantUids =
      cfg.tenantUidBase > 0 ? new TenantUids(cfg.tenantUidBase, cfg.tenantUidFile) : null;
    this.display = { start: (o, e) => this.prepare(o, e) };
    this.browser = { launch: (o, e) => this.launch(o, e) };
  }

  /** Startup check: the profile key (master key or Vault) can wrap and unwrap. Null when profiles are not encrypted. */
  async checkProfileKeys(): Promise<string | null> {
    return this.vault ? this.vault.selfTest() : null;
  }

  /**
   * uid:gid the pod runs as: the tenant's own UID (SESSION_TENANT_UID_BASE), else
   * SESSION_CONTAINER_USER, else the backend's own user (10001 when that is root).
   */
  private user(tenantId: string): { uid: number; gid: number } {
    if (this.tenantUids) {
      const id = this.tenantUids.uidFor(tenantId);
      return { uid: id, gid: id };
    }
    const [u, g] = this.cfg.user.split(":").map(Number);
    if (u !== undefined && Number.isInteger(u) && u > 0)
      return { uid: u, gid: Number.isInteger(g) && g! > 0 ? g! : u };
    const uid = process.getuid?.() ?? 0;
    // Never run a pod as root, even when the backend is.
    if (uid === 0) return { uid: ROOT_FALLBACK_UID, gid: ROOT_FALLBACK_UID };
    return { uid, gid: process.getgid?.() ?? uid };
  }

  private async prepare(
    opts: DisplayStartOptions,
    events: DisplayEvents,
  ): Promise<DisplayHandle> {
    await fs.mkdir(opts.runtimeDir, { recursive: true, mode: 0o700 });
    await fs.chmod(opts.runtimeDir, 0o700);
    const sock = path.join(opts.runtimeDir, "vnc.sock");
    await fs.rm(sock, { force: true });
    // A pod left over from a crashed backend would hold the profile.
    await this.run(["rm", "-f", containerName(opts.sessionId)]).catch(
      () => undefined,
    );
    const pod: Pending = {
      opts,
      events,
      proc: null,
      hostPid: null,
      ready: false,
      stopping: false,
      stopped: null,
      workDir: null,
      sessionDir: null,
      sealTimer: null,
      tenantId: "default",
    };
    this.pods.set(opts.sessionId, pod);
    return {
      env: { DISPLAY: ":99", XAUTHORITY: "" },
      vncSocketPath: () => (pod.ready && pod.proc?.running ? sock : null),
      pids: () => (pod.hostPid ? [pod.hostPid] : []),
      stop: () =>
        this.stopPod(
          opts.sessionId,
          pod,
          this.appConfig.browser.shutdownTimeoutMs,
        ),
    };
  }

  private async launch(
    opts: BrowserLaunchOptions,
    events: BrowserEvents,
  ): Promise<BrowserHandle> {
    const pod = this.pods.get(opts.sessionId);
    if (!pod) throw new Error("Session pod was not prepared");
    if ((opts.browser ?? "chromium") !== "chromium")
      throw new Error("Only Chromium runs in session containers");
    if (opts.mode === "playwright")
      events.onLog(
        "info",
        "Session containers run the browser in manual mode (no automation channel)",
      );

    pod.tenantId = opts.tenantId ?? "default";
    const { uid, gid } = this.user(pod.tenantId);
    let profileDir = opts.profileDir;
    if (this.vault) {
      // Only the sealed file is on disk; the plaintext profile lives in the runtime dir.
      pod.sessionDir = path.dirname(opts.profileDir);
      pod.workDir = path.join(pod.opts.runtimeDir, "profile");
      await this.vault.open(pod.sessionDir, opts.profileDir, pod.workDir, pod.tenantId);
      profileDir = pod.workDir;
    }
    await fs.mkdir(profileDir, { recursive: true, mode: 0o700 });
    await clearStaleProfileLock(profileDir, events);
    await clearRestorableTabs(profileDir);
    if (this.tenantUids || (process.getuid?.() ?? -1) === 0) {
      await chownTree(profileDir, uid, gid);
      await fs.chown(pod.opts.runtimeDir, uid, gid);
    }

    const spec = opts.spec ?? null;
    const gpuGroup = spec?.render === "gpu" ? await renderGroup() : undefined;
    const args = buildRunArgs(this.cfg, {
      sessionId: opts.sessionId,
      profileDir: path.resolve(profileDir),
      runtimeDir: path.resolve(pod.opts.runtimeDir),
      width: opts.width,
      height: opts.height,
      depth: pod.opts.depth,
      ...(pod.opts.fps ? { fps: pod.opts.fps } : {}),
      spec,
      user: `${uid}:${gid}`,
      ...(gpuGroup !== undefined ? { gpuGroup } : {}),
      chromiumArgs: podChromiumArgs(
        this.appConfig.browser,
        opts,
        this.cfg.egressProxy,
      ),
    });

    const proc = new ManagedProcess(
      `pod:${opts.sessionId}`,
      this.cfg.cli,
      args,
      { env: process.env },
    );
    pod.proc = proc;
    await waitForSpawn(proc);
    const sock = path.join(pod.opts.runtimeDir, "vnc.sock");
    const deadline = Date.now() + opts.startTimeoutMs;
    while (Date.now() < deadline && proc.running && !(await pathExists(sock)))
      await sleep(150);
    if (!proc.running)
      throw new Error(
        `Session container exited during startup: ${proc.stderr() || "no output"}`,
      );
    if (!(await pathExists(sock))) {
      await this.stopPod(opts.sessionId, pod, 3000);
      throw new Error(
        `Session container did not start its display within ${opts.startTimeoutMs} ms`,
      );
    }
    pod.ready = true;
    pod.hostPid = await this.run([
      "inspect",
      "-f",
      "{{.State.Pid}}",
      containerName(opts.sessionId),
    ])
      .then((out) => Number(out.trim()) || null)
      .catch(() => null);

    if (this.vault && this.cfg.sealIntervalMs > 0) {
      // A periodic sealed copy limits what a backend crash or power loss can lose.
      pod.sealTimer = setInterval(() => {
        if (pod.workDir && pod.sessionDir && !pod.stopping)
          void this.vault!.seal(pod.sessionDir, pod.workDir, pod.tenantId).catch((err: Error) =>
            events.onLog("warn", `Periodic profile seal failed: ${err.message}`),
          );
      }, this.cfg.sealIntervalMs);
      pod.sealTimer.unref();
    }

    void proc.exited.then(({ code }) => {
      pod.ready = false;
      if (pod.stopping) return;
      events.onUnexpectedClose(
        `Browser closed unexpectedly (container exit ${code}) ${proc.stderr()}`.trim(),
      );
    });
    events.onLog(
      "info",
      `Session container started (${spec ? `${spec.cpuCores} CPU, ${spec.memoryMb} MB` : "no package limits"}) at ${safeUrl(opts.startUrl)}`,
    );

    const unsupported = (what: string) =>
      Promise.reject(
        new Error(`${what} is not available in a session container`),
      );
    return {
      controllable: false,
      pid: () => pod.hostPid,
      currentUrl: () => null,
      title: async () => null,
      navigate: () => unsupported("Navigate"),
      newPage: () => unsupported("Opening a tab"),
      close: (timeoutMs) => this.stopPod(opts.sessionId, pod, timeoutMs),
    };
  }

  /** Ask the pod to quit (Chromium gets SIGINT and saves cookies), then remove it. */
  private stopPod(
    sessionId: string,
    pod: Pending,
    timeoutMs: number,
  ): Promise<void> {
    // The manager stops the browser and then the display: both mean the same pod.
    pod.stopped ??= this.removePod(sessionId, pod, timeoutMs);
    return pod.stopped;
  }

  private async removePod(
    sessionId: string,
    pod: Pending,
    timeoutMs: number,
  ): Promise<void> {
    pod.stopping = true;
    pod.ready = false;
    if (pod.sealTimer) clearInterval(pod.sealTimer);
    const name = containerName(sessionId);
    if (pod.proc?.running) {
      await this.run([
        "stop",
        "-t",
        String(Math.max(1, Math.ceil(timeoutMs / 1000))),
        name,
      ]).catch(() => undefined);
      await Promise.race([pod.proc.exited, sleep(5000)]);
    }
    await this.run(["rm", "-f", name]).catch(() => undefined);
    if (pod.proc?.running) await pod.proc.stop(1000);
    await fs.rm(path.join(pod.opts.runtimeDir, "vnc.sock"), { force: true });
    if (this.vault && pod.workDir && pod.sessionDir) {
      try {
        await this.vault.seal(pod.sessionDir, pod.workDir, pod.tenantId);
        await fs.rm(pod.workDir, { recursive: true, force: true });
      } catch (err) {
        // Keep the plaintext copy: the next start seals it before anything else.
        pod.events.onLog("error", `Profile could not be sealed: ${(err as Error).message}`);
      }
    }
    if (this.pods.get(sessionId) === pod) this.pods.delete(sessionId);
  }
}

/** Per-tenant UIDs need root or CAP_CHOWN + CAP_FOWNER; find out at startup, not at the first start. */
function assertCanChown(uid: number): void {
  const probe = path.join(os.tmpdir(), `msb-chown-${process.pid}`);
  writeFileSync(probe, "");
  try {
    chownSync(probe, uid, uid);
  } catch {
    throw new Error(
      "SESSION_TENANT_UID_BASE needs the backend to run as root or with CAP_CHOWN and CAP_FOWNER: it hands each tenant's files to that tenant's UID",
    );
  } finally {
    rmSync(probe, { force: true });
  }
}

async function chownTree(dir: string, uid: number, gid: number): Promise<void> {
  await fs.chown(dir, uid, gid);
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await chownTree(p, uid, gid);
    else await fs.lchown(p, uid, gid).catch(() => undefined);
  }
}

/** Group that owns the first render node, so the pod user may open it. */
async function renderGroup(): Promise<number | undefined> {
  try {
    const nodes = (await fs.readdir("/dev/dri")).filter((n) =>
      n.startsWith("renderD"),
    );
    if (!nodes[0]) return undefined;
    return (await fs.stat(path.join("/dev/dri", nodes[0]))).gid;
  } catch {
    return undefined;
  }
}
