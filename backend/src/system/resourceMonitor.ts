import { promises as fs } from 'node:fs';
import os from 'node:os';
import type { GpuDevice, GpuStatus, SessionGpuUsage, SystemResources } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { SessionManager } from '../sessions/manager.js';
import { GpuProbe, readDrmUsage } from './gpu.js';
import { collectProcessTree, getClockTicks, readMemAvailable, readPss, readSystemCpu, type CpuTimes } from '../util/procfs.js';

/**
 * Samples host and per-session resource usage on an interval. It only ever
 * stops *our own* sessions, and only when AUTO_STOP_ON_MEMORY_PERCENT is set.
 */
export class ResourceMonitor {
  private timer: NodeJS.Timeout | null = null;
  private lastCpu: CpuTimes | null = null;
  private cpuPercent = 0;
  private lastSessionTicks = new Map<string, { ticks: number; at: number }>();
  private highMemorySamples = 0;
  private lastSessionGpu = new Map<string, { engineNs: number; at: number }>();
  /** Sessions whose processes have submitted work to a GPU engine at least once. */
  private sessionsOnGpu = new Set<string>();
  private snapshot: SystemResources | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly manager: SessionManager,
    private readonly logger: Logger,
    private readonly gpuProbe: GpuProbe = new GpuProbe(),
  ) {}

  start(): void {
    void this.sample();
    this.timer = setInterval(() => void this.sample(), this.config.resources.sampleIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async current(): Promise<SystemResources> {
    return this.snapshot ?? (await this.sample());
  }

  async sample(): Promise<SystemResources> {
    const cpu = await readSystemCpu();
    if (cpu && this.lastCpu && cpu.total > this.lastCpu.total) {
      const total = cpu.total - this.lastCpu.total;
      const idle = cpu.idle - this.lastCpu.idle;
      this.cpuPercent = Math.max(0, Math.min(100, ((total - idle) / total) * 100));
    }
    if (cpu) this.lastCpu = cpu;

    await this.sampleSessions();

    const total = os.totalmem();
    const available = (await readMemAvailable()) ?? os.freemem();
    const usedPercent = ((total - available) / total) * 100;
    let disk: SystemResources['disk'] = null;
    try {
      const s = await fs.statfs(this.config.paths.data);
      disk = { path: this.config.paths.data, totalBytes: s.blocks * s.bsize, availableBytes: s.bavail * s.bsize };
    } catch {
      /* statfs unsupported */
    }

    const warnings: string[] = [];
    const { memoryWarnPercent, cpuWarnPercent, autoStopOnMemoryPercent } = this.config.resources;
    if (usedPercent >= memoryWarnPercent) warnings.push(`Memory usage ${usedPercent.toFixed(0)}% is above ${memoryWarnPercent}%`);
    if (this.cpuPercent >= cpuWarnPercent) warnings.push(`CPU usage ${this.cpuPercent.toFixed(0)}% is above ${cpuWarnPercent}%`);
    if (disk && disk.availableBytes < 2 * 1024 ** 3) warnings.push('Less than 2 GiB free disk space for browser profiles');

    if (autoStopOnMemoryPercent !== null && usedPercent >= autoStopOnMemoryPercent) {
      this.highMemorySamples += 1;
      if (this.highMemorySamples >= 3) {
        this.highMemorySamples = 0;
        await this.stopNewestSession(usedPercent);
      }
    } else {
      this.highMemorySamples = 0;
    }

    const gpu = await this.sampleGpu();
    if (gpu.rendering === 'software' && this.config.browser.webglMode === 'gpu') {
      warnings.push('WEBGL_MODE=gpu but no running session renders on the GPU; WebGL is falling back to the CPU');
    }

    const sessions = this.manager.list();
    this.snapshot = {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()} ${os.arch()}`,
      uptimeSeconds: Math.round(os.uptime()),
      loadAverage: os.loadavg() as [number, number, number],
      cpuCount: os.cpus().length,
      cpuPercent: Number(this.cpuPercent.toFixed(1)),
      memory: { totalBytes: total, availableBytes: available, usedPercent: Number(usedPercent.toFixed(1)) },
      disk,
      process: { rssBytes: process.memoryUsage().rss, uptimeSeconds: Math.round(process.uptime()) },
      sessions: { configured: sessions.length, running: sessions.filter((s) => s.state === 'RUNNING').length, max: this.config.maxSessions },
      gpu,
      warnings,
      sampledAt: new Date().toISOString(),
    };
    return this.snapshot;
  }

  private async sampleSessions(): Promise<void> {
    const ticksPerSec = getClockTicks();
    const running = new Set(this.manager.runningIds());
    for (const id of this.lastSessionTicks.keys()) if (!running.has(id)) this.lastSessionTicks.delete(id);
    for (const id of this.lastSessionGpu.keys()) if (!running.has(id)) this.lastSessionGpu.delete(id);
    for (const id of this.sessionsOnGpu) if (!running.has(id)) this.sessionsOnGpu.delete(id);
    await Promise.all(
      [...running].map(async (id) => {
        try {
          const tree = await collectProcessTree(this.manager.sessionPids(id));
          const ticks = tree.reduce((a, p) => a + p.cpuTicks, 0);
          const now = Date.now();
          const prev = this.lastSessionTicks.get(id);
          const cpuPercent = prev && now > prev.at ? ((ticks - prev.ticks) / ticksPerSec / ((now - prev.at) / 1000)) * 100 : 0;
          this.lastSessionTicks.set(id, { ticks, at: now });
          const rssBytes = tree.reduce((a, p) => a + p.rssBytes, 0);
          const pss = await Promise.all(tree.map((p) => readPss(p.pid)));
          const memoryBytes = pss.every((v) => v !== null) ? pss.reduce<number>((a, v) => a + (v ?? 0), 0) : rssBytes;
          const drm = await readDrmUsage(tree.map((p) => p.pid));
          let gpu: SessionGpuUsage | null = null;
          if (drm.deviceOpen) {
            const prevGpu = this.lastSessionGpu.get(id);
            const percent = prevGpu && now > prevGpu.at ? ((drm.engineNs - prevGpu.engineNs) / 1e6 / (now - prevGpu.at)) * 100 : 0;
            this.lastSessionGpu.set(id, { engineNs: drm.engineNs, at: now });
            if (drm.engineNs > 0) this.sessionsOnGpu.add(id);
            gpu = { percent: Number(Math.max(0, Math.min(100, percent)).toFixed(1)), memoryBytes: drm.memoryBytes };
          } else {
            this.lastSessionGpu.delete(id);
            if (drm.dxgOpen) {
              // WSL2: the GPU process holds /dev/dxg; there is no engine time or memory to read.
              this.sessionsOnGpu.add(id);
              gpu = { percent: null, memoryBytes: null };
            } else this.sessionsOnGpu.delete(id);
          }
          this.manager.setResources(id, {
            memoryBytes,
            rssBytes,
            cpuPercent: Number(Math.max(0, cpuPercent).toFixed(1)),
            processCount: tree.length,
            gpu,
          });
          await this.manager.refreshTitle(id);
        } catch (err) {
          this.logger.debug({ err, sessionId: id }, 'resource sample failed');
        }
      }),
    );
  }

  private async sampleGpu(): Promise<GpuStatus> {
    const webglMode = this.config.browser.webglMode;
    let devices: GpuDevice[] = [];
    let devDri = false;
    let wsl = { kernel: false, dxg: false, libs: false };
    try {
      [devices, devDri, wsl] = await Promise.all([this.gpuProbe.devices(), this.gpuProbe.devDriPresent(), this.gpuProbe.wsl()]);
    } catch (err) {
      this.logger.debug({ err }, 'GPU sample failed');
    }
    const running = this.manager.runningIds();
    let rendering: GpuStatus['rendering'] = 'unknown';
    if (running.length > 0) rendering = webglMode !== 'swiftshader' && this.sessionsOnGpu.size > 0 ? 'hardware' : 'software';

    const hints: string[] = [];
    const drmDevices = devices.filter((d) => d.renderNode !== null && d.id !== 'dxg');
    const dxg = devices.find((d) => d.id === 'dxg');
    const usable = devices.filter((d) => d.accessible);
    if (devices.length === 0 && wsl.kernel) {
      hints.push(
        'Running on WSL2 (Windows, Podman/Docker Desktop) but /dev/dxg is not here. The Windows GPU reaches a container only with "devices: /dev/dxg" and the volume /usr/lib/wsl:/usr/lib/wsl:ro (see the WSL block in compose.override.example.yaml). WebGL renders in software meanwhile.',
      );
    } else if (devices.length === 0) {
      hints.push('No GPU detected. WebGL renders in software (SwiftShader) on the CPU, so expect high CPU use per session.');
    } else if (dxg && !wsl.libs) {
      hints.push('/dev/dxg is mapped but /usr/lib/wsl/lib/libd3d12.so is missing. Mount the volume /usr/lib/wsl:/usr/lib/wsl:ro and set LD_LIBRARY_PATH=/usr/lib/wsl/lib.');
    } else if (drmDevices.length > 0 && !devDri) {
      hints.push(
        'A GPU is visible in /sys but /dev/dri is missing here. In container mode map it with "devices: /dev/dri" and add the render/video group IDs to group_add (see compose.override.example.yaml).',
      );
    } else {
      for (const d of drmDevices.filter((x) => !x.accessible)) {
        hints.push(
          `No read/write access to ${d.renderNode}. Standalone: sudo usermod -aG render,video <service user> and restart the service. Container: add the GID from "stat -c %g ${d.renderNode}" to group_add.`,
        );
      }
    }
    if (usable.length > 0 && webglMode !== 'gpu') {
      hints.push(`A usable GPU is present but WEBGL_MODE=${webglMode}. Set WEBGL_MODE=gpu and CHROMIUM_EXTRA_ARGS=--use-angle=gl-egl to render WebGL on the GPU.`);
    }
    if (dxg?.accessible && webglMode === 'gpu' && process.env.GALLIUM_DRIVER !== 'd3d12') {
      hints.push('WSL GPU: set GALLIUM_DRIVER=d3d12 and LD_LIBRARY_PATH=/usr/lib/wsl/lib so Mesa renders on /dev/dxg instead of llvmpipe.');
    }
    if (webglMode === 'gpu' && !this.config.browser.extraArgs.some((a) => a.startsWith('--use-angle='))) {
      hints.push('WEBGL_MODE=gpu without --use-angle=gl-egl: under Xvfb the default GLX path usually falls back to llvmpipe (CPU). Add it to CHROMIUM_EXTRA_ARGS.');
    }
    return { webglMode, devDri, devices, rendering, hints };
  }

  private async stopNewestSession(usedPercent: number): Promise<void> {
    const newest = this.manager
      .list()
      .filter((s) => s.state === 'RUNNING' && s.startedAt)
      .sort((a, b) => (b.startedAt! > a.startedAt! ? 1 : -1))[0];
    if (!newest) return;
    this.logger.warn({ sessionId: newest.id, usedPercent }, 'AUTO_STOP_ON_MEMORY_PERCENT reached; stopping newest session');
    await this.manager.stop(newest.id, `Auto-stop: host memory at ${usedPercent.toFixed(0)}%`).catch(() => undefined);
  }
}
