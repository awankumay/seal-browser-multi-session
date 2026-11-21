import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { StreamStats } from '@seal-msb/shared';

interface Sample {
  at: number;
  usageUsec: number;
  periods: number;
  throttled: number;
}

/**
 * CPU use and throttling of this container, from its cgroup v2 files. Inside a
 * container /sys/fs/cgroup is the container's own cgroup. When the container hits
 * its `cpus:` limit every process in it (browsers, Xvfb, x11vnc, this backend) is
 * paused until the next period, which shows up as a stuttering stream.
 */
export class CgroupCpu {
  private last: Sample | null = null;
  private result: StreamStats['server'] = { cpuPercent: null, cpuLimitCores: null, throttledPercent: null };

  constructor(private readonly dir = '/sys/fs/cgroup') {}

  /** Usage since the previous call; calls closer than 1 s apart reuse the previous answer. */
  async read(): Promise<StreamStats['server']> {
    const now = Date.now();
    if (this.last && now - this.last.at < 1000) return this.result;
    let stat: string;
    let max: string;
    try {
      [stat, max] = await Promise.all([fs.readFile(path.join(this.dir, 'cpu.stat'), 'utf8'), fs.readFile(path.join(this.dir, 'cpu.max'), 'utf8')]);
    } catch {
      return this.result;
    }
    const field = (name: string) => Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(stat)?.[1] ?? NaN);
    const cur: Sample = { at: now, usageUsec: field('usage_usec'), periods: field('nr_periods'), throttled: field('nr_throttled') };
    const [quota, period] = max.trim().split(/\s+/);
    const cpuLimitCores = quota && quota !== 'max' && Number(period) > 0 ? Math.round((Number(quota) / Number(period)) * 100) / 100 : null;
    const prev = this.last;
    this.last = cur;
    if (!prev || !Number.isFinite(cur.usageUsec)) {
      this.result = { ...this.result, cpuLimitCores };
      return this.result;
    }
    const periods = cur.periods - prev.periods;
    this.result = {
      cpuPercent: Math.round(((cur.usageUsec - prev.usageUsec) / ((now - prev.at) * 1000)) * 100),
      cpuLimitCores,
      throttledPercent: cpuLimitCores !== null && periods > 0 ? Math.round(((cur.throttled - prev.throttled) / periods) * 100) : cpuLimitCores === null ? null : 0,
    };
    return this.result;
  }
}
