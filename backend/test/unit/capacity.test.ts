import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CapacityManager } from '../../src/capacity/capacity.js';
import { SessionCgroups, descendants } from '../../src/capacity/sessionCgroups.js';
import { DEFAULT_PLANS, loadConfig } from '../../src/config.js';
import { silentLogger, tempDir } from '../helpers/fakes.js';

const plan = (id: string) => DEFAULT_PLANS.find((p) => p.id === id)!;
const cfg = { cpuCores: 6, memoryMb: 8192, reservedCpu: 2, reservedMemoryMb: 4096, gpuSlots: 0, gpuMemoryMb: 512, overcommit: 2, slotOversell: 1, cgroupRoot: null };

describe('CapacityManager', () => {
  it('overcommits only non-guaranteed plans and never memory', () => {
    const c = new CapacityManager(cfg);
    // Low: 2 cores counted as 1 with overcommit 2; 4 cores budget -> four Low sessions by CPU, memory allows 4 x 1024.
    for (const id of ['a', 'b', 'c', 'd']) expect(c.reserve(id, plan('low')).render).toBe('software');
    expect(() => c.reserve('e', plan('low'))).toThrow(/penuh/);
    c.release('a');
    // Medium is guaranteed: 3 full cores do not fit next to 3 Low (3 counted).
    expect(() => c.reserve('m', plan('medium'))).toThrow(/Medium sedang penuh/);
    expect(c.status()).toMatchObject({ cpu: { budgetCores: 4, reservedCores: 3 }, memory: { budgetMb: 4096, reservedMb: 3072 }, running: { low: 3 } });
  });

  it('without GPU slots, High is refused and Medium runs in software', () => {
    const c = new CapacityManager({ ...cfg, cpuCores: 20, memoryMb: 32768 });
    expect(() => c.reserve('h', plan('high'))).toThrow(/Slot GPU/);
    expect(c.reserve('m', plan('medium')).render).toBe('software');
    expect(c.specOf('h')).toBeNull();
  });

  it('reserving again for the same session replaces its reservation', () => {
    const c = new CapacityManager({ ...cfg, gpuSlots: 1 });
    c.reserve('x', plan('high'));
    c.reserve('x', plan('high'));
    expect(c.status().gpu.used).toBe(1);
  });
});

describe('node quota (slots sold vs capacity)', () => {
  const plans = DEFAULT_PLANS.filter((p) => !p.trial);
  const node = { ...cfg, cpuCores: 10, memoryMb: 16384, gpuSlots: 2 }; // 8 cores, 12 GB, 2 GPU

  it('reports per plan how many fit, are sold, and can still be sold', () => {
    const c = new CapacityManager(node);
    const sold = new Map([
      ['high', 1],
      ['low', 2],
    ]);
    const q = Object.fromEntries(c.status(plans, sold).plans.map((p) => [p.planId, p]));
    expect(q.high).toMatchObject({ sold: 1, maxPerNode: 2, sellable: 1, startableNow: 2 });
    expect(q.medium).toMatchObject({ sold: 0, maxPerNode: 2, sellable: 1 });
    // Low is overcommitted (2 cores counted as 1): 8 per node, 4 left after 2 + High's 2 cores.
    expect(q.low).toMatchObject({ sold: 2, maxPerNode: 8, sellable: 4 });
    expect(c.status(plans, sold)).toMatchObject({ cpu: { soldCores: 4 }, memory: { soldMb: 2560 + 2048 }, gpu: { sold: 1 } });
    expect(c.sellable(plan('high'), plans, new Map([['high', 2]]))).toBe(0);
  });

  it('SLOT_OVERSELL allows selling more slots than can run at once', () => {
    const c = new CapacityManager({ ...node, slotOversell: 2 });
    expect(c.sellable(plan('high'), plans, new Map([['high', 2]]))).toBe(2);
    // Starting is still limited by the real node.
    c.reserve('a', plan('high'));
    c.reserve('b', plan('high'));
    expect(() => c.reserve('c', plan('high'))).toThrow(/Slot GPU/);
  });
});

describe('SessionCgroups', () => {
  it('writes the limits and moves the processes and their children', async () => {
    const root = tempDir('cg-');
    const proc = tempDir('proc-');
    // 10 -> 11 -> 12 (renderer under zygote), 20 unrelated; command names with spaces and parentheses.
    for (const [pid, ppid, comm] of [
      [10, 1, 'chrome'],
      [11, 10, 'chrome (zygote)'],
      [12, 11, 'Web Content'],
      [20, 1, 'nginx'],
    ] as const) {
      mkdirSync(path.join(proc, String(pid)));
      writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (${comm}) S ${ppid} 0 0`);
    }
    expect((await descendants([10], proc)).sort()).toEqual([10, 11, 12]);

    const cg = new SessionCgroups(root, silentLogger, proc);
    await cg.apply('s1', { planId: 'low', tier: 'low', render: 'software', cpuCores: 1.5, memoryMb: 1024, width: 1280, height: 720, fps: 15, guaranteed: false }, [10]);
    const dir = path.join(root, 'msb-s1');
    expect(readFileSync(path.join(dir, 'cpu.max'), 'utf8')).toBe('150000 100000');
    expect(readFileSync(path.join(dir, 'cpu.weight'), 'utf8')).toBe('50');
    expect(readFileSync(path.join(dir, 'memory.max'), 'utf8')).toBe(String(1024 * 1048576));
    expect(readFileSync(path.join(root, 'cgroup.subtree_control'), 'utf8')).toBe('+cpu +memory +pids');
    // A regular file keeps only the last write; on cgroupfs every write moves one process.
    expect(['10', '11', '12']).toContain(readFileSync(path.join(dir, 'cgroup.procs'), 'utf8'));
  });
});

describe('plans configuration', () => {
  const base = { ADMIN_USERNAME: 'a', ADMIN_PASSWORD_HASH: 'scrypt:1024:8:1:AAAA:AAAA', SESSION_SECRET: 'x'.repeat(40), DEPLOY_MODE: 'saas', DATABASE_URL: 'postgres://x', PUBLIC_URL: 'https://x', PASSWORD_PEPPER: 'p'.repeat(40), NODE_ENV: 'test' };

  it('uses the built-in plans by default and reads PLANS_FILE when set', () => {
    expect(loadConfig(base).plans.map((p) => p.id)).toEqual(['trial', 'low', 'medium', 'high']);
    const file = path.join(tempDir(), 'plans.json');
    writeFileSync(file, JSON.stringify([{ id: 'vip', name: 'VIP', tier: 'high', cpuCores: 4, memoryMb: 4096, gpu: 'required', width: 1920, height: 1080, fps: 60, guaranteed: true }]));
    expect(loadConfig({ ...base, PLANS_FILE: file }).plans).toEqual([expect.objectContaining({ id: 'vip', trial: false })]);
  });

  it('rejects an invalid PLANS_FILE', () => {
    const file = path.join(tempDir(), 'plans.json');
    writeFileSync(file, JSON.stringify([{ id: 'Bad Id', name: 'x' }]));
    expect(() => loadConfig({ ...base, PLANS_FILE: file })).toThrow(/PLANS_FILE/);
    expect(() => loadConfig({ ...base, PLANS_FILE: '/nonexistent.json' })).toThrow(/cannot read/);
  });
});
