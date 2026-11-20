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
  it('runs eligible sessions one at a time with a pause between them', async () => {
    const log: string[] = [];
    const sleep = async (ms: number) => void log.push(`sleep ${ms}`);
    let active = 0;
    const exec = async (x: { id: string }) => {
      active++;
      expect(active).toBe(1);
      log.push(`run ${x.id}`);
      await Promise.resolve();
      active--;
    };
    const out = await runBulk('restart', [s('A', 'RUNNING'), s('B', 'STOPPED'), s('C', 'RUNNING')], exec, { delayMs: 3000, sleep });
    expect(log).toEqual(['run A', 'sleep 3000', 'run C']);
    expect(out.map((o) => o.status)).toEqual(['done', 'skipped', 'done']);
  });

  it('keeps going after a failure and reports it', async () => {
    const out = await runBulk(
      'stop',
      [s('A', 'RUNNING'), s('B', 'RUNNING')],
      async (x) => {
        if (x.id === 'A') throw new Error('boom');
      },
      { delayMs: 0 },
    );
    expect(out).toEqual([
      { id: 'A', status: 'failed', error: 'boom' },
      { id: 'B', status: 'done' },
    ]);
    expect(summarize('stop', out)).toBe('Stop: 1 berhasil, 1 gagal');
  });
});
