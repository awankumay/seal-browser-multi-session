import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CgroupCpu } from '../../src/system/cgroupCpu.js';
import { tempDir } from '../helpers/fakes.js';

function write(dir: string, usageUsec: number, periods: number, throttled: number, max = '400000 100000'): void {
  writeFileSync(path.join(dir, 'cpu.stat'), `usage_usec ${usageUsec}\nuser_usec 1\nsystem_usec 1\nnr_periods ${periods}\nnr_throttled ${throttled}\nthrottled_usec 0\n`);
  writeFileSync(path.join(dir, 'cpu.max'), `${max}\n`);
}

describe('CgroupCpu', () => {
  afterEach(() => vi.useRealTimers());

  it('reports usage, limit and throttled share between two reads', async () => {
    vi.useFakeTimers({ now: 0 });
    const dir = tempDir();
    const cpu = new CgroupCpu(dir);
    write(dir, 0, 0, 0);
    expect(await cpu.read()).toEqual({ cpuPercent: null, cpuLimitCores: 4, throttledPercent: null });
    vi.setSystemTime(2000);
    write(dir, 6_000_000, 20, 5); // 6 s of CPU in 2 s = 3 cores; 5 of 20 periods throttled
    expect(await cpu.read()).toEqual({ cpuPercent: 300, cpuLimitCores: 4, throttledPercent: 25 });
    vi.setSystemTime(2500);
    write(dir, 9_000_000, 30, 30);
    expect((await cpu.read()).cpuPercent).toBe(300); // under 1 s: previous answer
  });

  it('has no limit or throttling when cpu.max is unlimited, and nulls without cgroup files', async () => {
    vi.useFakeTimers({ now: 0 });
    const dir = tempDir();
    const cpu = new CgroupCpu(dir);
    write(dir, 0, 0, 0, 'max 100000');
    await cpu.read();
    vi.setSystemTime(1000);
    write(dir, 500_000, 0, 0, 'max 100000');
    expect(await cpu.read()).toEqual({ cpuPercent: 50, cpuLimitCores: null, throttledPercent: null });
    expect(await new CgroupCpu(path.join(dir, 'missing')).read()).toEqual({ cpuPercent: null, cpuLimitCores: null, throttledPercent: null });
  });
});
