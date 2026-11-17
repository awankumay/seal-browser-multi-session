import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_EVENTS, MacroRecorder, makeMacro, macroSummary, parseMacros, playMacro, type Macro } from './macro';

describe('MacroRecorder', () => {
  it('stamps events from the first one and thins out fast mouse moves', () => {
    let now = 1000;
    const rec = new MacroRecorder(() => now);
    rec.pointer(10, 10, 0);
    now += 10;
    rec.pointer(11, 10, 0); // too close to the previous move: dropped
    now += 5;
    rec.pointer(11, 10, 1); // button change is always kept
    now += 100;
    rec.key(0x20, true);
    rec.key(0x20, false);
    expect(rec.events).toEqual([
      { t: 0, x: 10, y: 10, m: 0 },
      { t: 15, x: 11, y: 10, m: 1 },
      { t: 115, k: 0x20, d: 1 },
      { t: 115, k: 0x20, d: 0 },
    ]);
  });

  it('stops collecting when full', () => {
    const rec = new MacroRecorder(() => 0);
    for (let i = 0; i < MAX_EVENTS + 5; i++) rec.key(0x61, i % 2 === 0);
    expect(rec.events).toHaveLength(MAX_EVENTS);
    expect(rec.full).toBe(true);
  });
});

describe('parseMacros', () => {
  it('keeps valid macros and drops extra fields such as repeat or targets', () => {
    const out = parseMacros([{ id: 'a', label: 'Buka tas', repeat: 99, targets: ['A', 'B'], events: [{ t: 0, k: 0x69, d: 1, extra: 1 }, { t: 40, k: 0x69, d: 0 }] }]);
    expect(out).toEqual([{ id: 'a', label: 'Buka tas', events: [{ t: 0, k: 0x69, d: 1 }, { t: 40, k: 0x69, d: 0 }] }]);
  });

  it('drops empty, unsorted or malformed recordings', () => {
    expect(
      parseMacros([
        { id: 'a', label: 'x', events: [] },
        { id: 'b', label: 'x', events: [{ t: 50, k: 1, d: 1 }, { t: 10, k: 1, d: 0 }] },
        { id: 'c', label: 'x', events: [{ t: 0, x: -1, y: 0, m: 0 }] },
        { id: 'd', label: 'x', events: [{ t: 0, k: 1, d: 2 }] },
        'nope',
      ]),
    ).toEqual([]);
    expect(parseMacros({})).toEqual([]);
  });
});

describe('makeMacro / macroSummary', () => {
  it('names an unnamed recording and counts presses and clicks', () => {
    const m = makeMacro('  ', [{ t: 0, x: 5, y: 5, m: 1 }, { t: 80, x: 5, y: 5, m: 0 }, { t: 1200, k: 0x31, d: 1 }, { t: 1250, k: 0x31, d: 0 }], 3) as Macro;
    expect(m.label).toBe('Macro 3');
    expect(macroSummary(m)).toBe('2 aksi · 1,3 s');
    expect(makeMacro('x', [], 1)).toMatch(/Belum ada/);
  });
});

describe('playMacro', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const macro: Macro = {
    id: 'm',
    label: 'm',
    events: [
      { t: 0, x: 100, y: 50, m: 1 },
      { t: 50, x: 100, y: 50, m: 0 },
      { t: 100, k: 0x31, d: 1 },
      { t: 300, k: 0x31, d: 0 },
    ],
  };

  it('plays every event once at its recorded time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const sent: string[] = [];
    const sink = { key: (k: number, d: boolean) => sent.push(`k${k.toString(16)}${d ? '+' : '-'}`), pointer: (x: number, y: number, m: number) => sent.push(`p${x},${y},${m}`) };
    const done = playMacro(sink, macro, new AbortController().signal);
    expect(sent).toEqual(['p100,50,1']);
    await vi.advanceTimersByTimeAsync(120);
    expect(sent).toEqual(['p100,50,1', 'p100,50,0', 'k31+']);
    await vi.advanceTimersByTimeAsync(200);
    await expect(done).resolves.toBe(true);
    expect(sent).toEqual(['p100,50,1', 'p100,50,0', 'k31+', 'k31-']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(4); // once, no repeat
  });

  it('releases held keys and buttons when stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const sent: string[] = [];
    const sink = { key: (k: number, d: boolean) => sent.push(`k${k.toString(16)}${d ? '+' : '-'}`), pointer: (x: number, y: number, m: number) => sent.push(`p${x},${y},${m}`) };
    const ctrl = new AbortController();
    const held: Macro = { id: 'h', label: 'h', events: [{ t: 0, x: 1, y: 2, m: 1 }, { t: 0, k: 0xff52, d: 1 }, { t: 2000, k: 0xff52, d: 0 }] };
    const done = playMacro(sink, held, ctrl.signal);
    await vi.advanceTimersByTimeAsync(100);
    ctrl.abort();
    await expect(done).resolves.toBe(false);
    expect(sent).toEqual(['p1,2,1', 'kff52+', 'kff52-', 'p1,2,0']);
  });
});
