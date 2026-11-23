import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SessionSpec } from '@seal-msb/shared';
import type { Logger } from '../logger.js';

const PERIOD_US = 100_000;

/** Children of the given processes, read from /proc (procRoot is replaceable in tests). */
export async function descendants(roots: number[], procRoot = '/proc'): Promise<number[]> {
  const parent = new Map<number, number>();
  let entries: string[];
  try {
    entries = await fs.readdir(procRoot);
  } catch {
    return roots;
  }
  await Promise.all(
    entries
      .filter((e) => /^\d+$/.test(e))
      .map(async (e) => {
        try {
          const stat = await fs.readFile(path.join(procRoot, e, 'stat'), 'utf8');
          // Field 4 (ppid) follows the ")" that closes the command name, which may contain spaces.
          const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
          parent.set(Number(e), ppid);
        } catch {
          /* exited */
        }
      }),
  );
  const out = new Set(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of parent) {
      if (!out.has(pid) && out.has(ppid)) {
        out.add(pid);
        grew = true;
      }
    }
  }
  return [...out];
}

/**
 * Hard per-session limits (docs/saas/infra-capacity.md §3.5) in a delegated cgroup v2
 * subtree: SESSION_CGROUP_ROOT must be writable by the service user (systemd
 * `Delegate=yes`, or a container with its own cgroup namespace). Without it the
 * plan's share is only counted at admission, not enforced.
 */
export class SessionCgroups {
  constructor(
    private readonly root: string,
    private readonly logger: Logger,
    private readonly procRoot = '/proc',
  ) {}

  private dir(sessionId: string) {
    return path.join(this.root, `msb-${sessionId}`);
  }

  /** Create or update the session's cgroup and move its processes (and their children) into it. */
  async apply(sessionId: string, spec: SessionSpec, pids: number[]): Promise<void> {
    const dir = this.dir(sessionId);
    try {
      await fs.writeFile(path.join(this.root, 'cgroup.subtree_control'), '+cpu +memory +pids').catch(() => undefined);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'cpu.max'), `${Math.round(spec.cpuCores * PERIOD_US)} ${PERIOD_US}`);
      // Under contention guaranteed plans win; overcommitted plans give way first.
      await fs.writeFile(path.join(dir, 'cpu.weight'), spec.guaranteed ? '200' : '50');
      await fs.writeFile(path.join(dir, 'memory.max'), String(spec.memoryMb * 1048576));
      await fs.writeFile(path.join(dir, 'memory.high'), String(Math.floor(spec.memoryMb * 0.9) * 1048576));
      await fs.writeFile(path.join(dir, 'pids.max'), '1024');
      for (const pid of await descendants(pids, this.procRoot)) {
        await fs.writeFile(path.join(dir, 'cgroup.procs'), String(pid)).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn({ sessionId, err: (err as Error).message }, 'could not apply session cgroup limits');
    }
  }

  /** Remove the session's cgroup once its processes are gone. */
  async remove(sessionId: string): Promise<void> {
    await fs.rmdir(this.dir(sessionId)).catch(() => undefined);
  }
}
