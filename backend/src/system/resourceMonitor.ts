import { promises as fs } from 'node:fs';
import os from 'node:os';
import type { SystemResources } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { SessionManager } from '../sessions/manager.js';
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
  private snapshot: SystemResources | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly manager: SessionManager,
    private readonly logger: Logger,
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
      warnings,
      sampledAt: new Date().toISOString(),
    };
    return this.snapshot;
  }

  private async sampleSessions(): Promise<void> {
    const ticksPerSec = getClockTicks();
    const running = new Set(this.manager.runningIds());
    for (const id of this.lastSessionTicks.keys()) if (!running.has(id)) this.lastSessionTicks.delete(id);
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
          this.manager.setResources(id, {
            memoryBytes,
            rssBytes,
            cpuPercent: Number(Math.max(0, cpuPercent).toFixed(1)),
            processCount: tree.length,
          });
          await this.manager.refreshTitle(id);
        } catch (err) {
          this.logger.debug({ err, sessionId: id }, 'resource sample failed');
        }
      }),
    );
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
