import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';

/** Linux /proc helpers used for resource monitoring and orphan detection. */

let clockTicks: number | null = null;
export function getClockTicks(): number {
  if (clockTicks === null) {
    try {
      clockTicks = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100;
    } catch {
      clockTicks = 100;
    }
  }
  return clockTicks;
}

let pageSize: number | null = null;
export function getPageSize(): number {
  if (pageSize === null) {
    try {
      pageSize = Number(execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8' }).trim()) || 4096;
    } catch {
      pageSize = 4096;
    }
  }
  return pageSize;
}

export interface ProcStat {
  pid: number;
  ppid: number;
  /** utime + stime in clock ticks */
  cpuTicks: number;
  rssBytes: number;
}

export async function readProcStat(pid: number): Promise<ProcStat | null> {
  try {
    const raw = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
    // comm (field 2) may contain spaces/parens; parse after the last ')'.
    const rest = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    // rest[0] is field 3 (state); ppid field 4 -> rest[1]; utime 14 -> rest[11]; stime 15 -> rest[12]; rss 24 -> rest[21]
    return {
      pid,
      ppid: Number(rest[1]),
      cpuTicks: Number(rest[11]) + Number(rest[12]),
      rssBytes: Number(rest[21]) * getPageSize(),
    };
  } catch {
    return null;
  }
}

/** Proportional set size in bytes, or null when smaps_rollup is not readable. */
export async function readPss(pid: number): Promise<number | null> {
  try {
    const raw = await fs.readFile(`/proc/${pid}/smaps_rollup`, 'utf8');
    const m = /^Pss:\s+(\d+) kB/m.exec(raw);
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

export async function listPids(): Promise<number[]> {
  try {
    const entries = await fs.readdir('/proc');
    return entries.filter((e) => /^\d+$/.test(e)).map(Number);
  } catch {
    return [];
  }
}

export async function readCmdline(pid: number): Promise<string[]> {
  try {
    const raw = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
    return raw.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

/** Return the given roots plus all of their descendants. */
export async function collectProcessTree(roots: number[]): Promise<ProcStat[]> {
  if (roots.length === 0) return [];
  const all = (await Promise.all((await listPids()).map(readProcStat))).filter((s): s is ProcStat => s !== null);
  const children = new Map<number, ProcStat[]>();
  for (const s of all) {
    const list = children.get(s.ppid) ?? [];
    list.push(s);
    children.set(s.ppid, list);
  }
  const byPid = new Map(all.map((s) => [s.pid, s]));
  const result: ProcStat[] = [];
  const seen = new Set<number>();
  const queue = [...roots];
  while (queue.length) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const stat = byPid.get(pid);
    if (stat) result.push(stat);
    for (const c of children.get(pid) ?? []) queue.push(c.pid);
  }
  return result;
}

/** Find the main Chromium process that uses the given user-data-dir. */
export async function findProcessesByArg(arg: string): Promise<number[]> {
  const pids = await listPids();
  const found: number[] = [];
  await Promise.all(
    pids.map(async (pid) => {
      const cmd = await readCmdline(pid);
      if (cmd.includes(arg) && !cmd.some((c) => c.startsWith('--type='))) found.push(pid);
    }),
  );
  return found;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface CpuTimes {
  idle: number;
  total: number;
}

export async function readSystemCpu(): Promise<CpuTimes | null> {
  try {
    const line = (await fs.readFile('/proc/stat', 'utf8')).split('\n')[0] ?? '';
    const nums = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (nums[3] ?? 0) + (nums[4] ?? 0);
    const total = nums.reduce((a, b) => a + b, 0);
    return { idle, total };
  } catch {
    return null;
  }
}

export async function readMemAvailable(): Promise<number | null> {
  try {
    const raw = await fs.readFile('/proc/meminfo', 'utf8');
    const m = /^MemAvailable:\s+(\d+) kB/m.exec(raw);
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}
