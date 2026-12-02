import { describe, expect, it } from 'vitest';
import { canRun, needsConfirm, runBulk, summarize } from './sessionBulk';

const s = (id: string, state: string, controllable = true) => ({ id, state, controllable }) as { id: string; state: 'RUNNING'; controllable: boolean };

describe('canRun', () => {
  it('starts only sessions that are not running', () => {
    expect(canRun('start', s('A', 'STOPPED'))).toBe(true);
    expect(canRun('start', s('A', 'CRASHED'))).toBe(true);
    expect(canRun('start', s('A', 'RUNNING'))).toBe(false);
    expect(canRun('start', s('A', 'STARTING'))).toBe(false);
  });

  it('reloads only running sessions with an automation channel', () => {
    expect(canRun('reload', s('A', 'RUNNING'))).toBe(true);
    expect(canRun('reload', s('A', 'RUNNING', false))).toBe(false);
    expect(canRun('reload', s('A', 'STOPPED'))).toBe(false);
  });

  it('stops and restarts running or failed sessions, never transitional ones', () => {
    for (const a of ['stop', 'restart'] as const) {
      expect(canRun(a, s('A', 'RUNNING'))).toBe(true);
      expect(canRun(a, s('A', 'ERROR'))).toBe(true);
      expect(canRun(a, s('A', 'STOPPED'))).toBe(false);
      expect(canRun(a, s('A', 'STOPPING'))).toBe(false);
    }
  });

  it('asks for confirmation only for disruptive actions', () => {
    expect(needsConfirm('stop')).toBe(true);
    expect(needsConfirm('restart')).toBe(true);
    expect(needsConfirm('start')).toBe(false);
    expect(needsConfirm('reload')).toBe(false);
  });
});

describe('runBulk', () => {
  it('sends every eligible session at once and skips the rest', async () => {
    const started: string[] = [];
    const release: Array<() => void> = [];
    const exec = (x: { id: string }) => {
      started.push(x.id);
      return new Promise<void>((r) => release.push(r));
    };
    const steps: string[] = [];
    const run = runBulk('stop', [s('A', 'RUNNING'), s('B', 'STOPPED'), s('C', 'RUNNING')], exec, (o) => steps.push(`${o.id}:${o.status}`));
    // both requests are out before either one answers (a sleeping phone tab cannot hold back C)
    await Promise.resolve();
    expect(started).toEqual(['A', 'C']);
    release.forEach((r) => r());
    const out = await run;
    expect(out.map((o) => o.status)).toEqual(['done', 'skipped', 'done']);
    expect(steps.sort()).toEqual(['A:done', 'B:skipped', 'C:done']);
  });

  it('keeps going after a failure and reports it', async () => {
    const out = await runBulk('stop', [s('A', 'RUNNING'), s('B', 'RUNNING')], async (x) => {
      if (x.id === 'A') throw new Error('boom');
    });
    expect(out).toEqual([
      { id: 'A', status: 'failed', error: 'boom' },
      { id: 'B', status: 'done' },
    ]);
    expect(summarize('stop', out)).toBe('Stop: 1 berhasil, 1 gagal');
  });
});
