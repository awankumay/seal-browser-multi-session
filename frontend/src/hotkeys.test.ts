import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, HeldKeys, comboText, isRisky, makeHotkey, parseHotkeys, sendHotkey } from './hotkeys';

describe('sendHotkey', () => {
  it('presses a combination once: modifiers down, key down, then release in reverse', () => {
    const calls: [number, string | null, boolean | undefined][] = [];
    sendHotkey({ sendKey: (s, c, d) => calls.push([s, c, d]) }, ['Control', 'V']);
    expect(calls).toEqual([
      [0xffe3, 'ControlLeft', true],
      [0x76, 'KeyV', true],
      [0x76, 'KeyV', false],
      [0xffe3, 'ControlLeft', false],
    ]);
  });

  it('sends upper-case letter keysyms together with Shift', () => {
    const calls: number[] = [];
    sendHotkey({ sendKey: (s, _c, d) => d && calls.push(s) }, ['Shift', 'H']);
    expect(calls).toEqual([0xffe1, 0x48]);
  });

  it('sends nothing for an unknown key', () => {
    const calls: unknown[] = [];
    sendHotkey({ sendKey: () => calls.push(1) }, ['Control', 'Nope']);
    expect(calls).toEqual([]);
  });

  it('maps F-keys and Escape to X11 keysyms', () => {
    const calls: number[] = [];
    sendHotkey({ sendKey: (s, _c, d) => d && calls.push(s) }, ['F5']);
    sendHotkey({ sendKey: (s, _c, d) => d && calls.push(s) }, ['Escape']);
    expect(calls).toEqual([0xffc2, 0xff1b]);
  });
});

describe('makeHotkey', () => {
  it('orders modifiers and names the combination when no label is given', () => {
    const h = makeHotkey('', ['Shift', 'Control'], ['S']);
    expect(h).toMatchObject({ label: 'Ctrl+Shift+S', keys: ['Control', 'Shift', 'S'], confirmTwice: false, hold: false });
  });

  it('builds a combination of several normal keys pressed together', () => {
    expect(makeHotkey('Diagonal', [], ['W', '', 'D'], { hold: true })).toMatchObject({ keys: ['W', 'D'], hold: true });
    expect(makeHotkey('x', [], ['W', 'W'])).toBe('Pilih setiap tombol sekali saja.');
    expect(makeHotkey('x', [], ['A', 'B', 'C', 'D'])).toMatch(/Maksimal 3/);
  });

  it('never makes a guarded key a hold button', () => {
    expect(makeHotkey('Reload', [], ['F5'], { hold: true })).toMatchObject({ confirmTwice: true, hold: false });
  });

  it('guards keys that reload or close the page', () => {
    expect(makeHotkey('Reload', [], ['F5'])).toMatchObject({ confirmTwice: true });
    expect(isRisky(['Control', 'W'])).toBe(true);
    expect(isRisky(['Control', 'V'])).toBe(false);
    expect(isRisky(['Alt', 'F4'])).toBe(true);
  });

  it('rejects a modifier as the main key', () => {
    expect(makeHotkey('x', [], ['Control'])).toBe('Pilih tombol.');
    expect(makeHotkey('x', ['Alt'], [''])).toBe('Pilih tombol.');
  });
});

describe('parseHotkeys', () => {
  it('keeps valid entries and drops unknown fields', () => {
    const out = parseHotkeys([{ id: 'a', label: 'Esc', keys: ['Escape'], confirmTwice: false, repeat: 50, intervalMs: 10, targets: ['A', 'B'], steps: [{ key: 'A', delayMs: 100 }] }]);
    expect(out).toEqual([{ id: 'a', label: 'Esc', keys: ['Escape'], confirmTwice: false, hold: false }]);
  });

  it('reads lists saved before hold mode existed, and multi-key combinations', () => {
    expect(parseHotkeys([{ id: 'w', label: 'WD', keys: ['Shift', 'W', 'D'], confirmTwice: false, hold: true }])).toEqual([
      { id: 'w', label: 'WD', keys: ['Shift', 'W', 'D'], confirmTwice: false, hold: true },
    ]);
    expect(parseHotkeys([{ id: 'f', label: 'F5', keys: ['F5'], confirmTwice: true, hold: true }])?.[0]?.hold).toBe(false);
  });

  it('drops entries with unknown keys, repeated keys, too many keys or misplaced modifiers', () => {
    expect(
      parseHotkeys([
        { id: 'a', label: 'x', keys: ['Hyper'], confirmTwice: false },
        { id: 'b', label: 'x', keys: ['A', 'A'], confirmTwice: false },
        { id: 'e', label: 'x', keys: ['A', 'B', 'C', 'D'], confirmTwice: false },
        { id: 'f', label: 'x', keys: ['A', 'Control'], confirmTwice: false },
        { id: 'g', label: 'x', keys: ['Control'], confirmTwice: false },
        { id: 'h', label: 'x', keys: ['A'], confirmTwice: false, hold: 'yes' },
        { id: 'c', label: 'x', keys: ['Control', 'Control', 'A'], confirmTwice: false },
        { id: 'd', label: 'x', keys: [], confirmTwice: false },
      ]),
    ).toEqual([]);
  });

  it('returns null for something that is not a list', () => {
    expect(parseHotkeys({})).toBeNull();
  });

  it('accepts the defaults', () => {
    expect(parseHotkeys(DEFAULT_HOTKEYS)).toEqual(DEFAULT_HOTKEYS);
    expect(comboText(['Control', 'ArrowUp'])).toBe('Ctrl+↑');
  });
});

describe('HeldKeys', () => {
  const sink = () => {
    const calls: string[] = [];
    return { calls, rfb: { sendKey: (s: number, _c: string | null, d?: boolean) => calls.push(`${d ? '+' : '-'}${s.toString(16)}`) } };
  };

  it('keeps a key down until the finger lifts', () => {
    const { calls, rfb } = sink();
    const held = new HeldKeys(() => rfb);
    held.down('p1', ['Space']);
    expect(calls).toEqual(['+20']);
    held.down('p1', ['Space']); // same finger again: ignored
    held.up('p1');
    held.up('p1');
    expect(calls).toEqual(['+20', '-20']);
  });

  it('releases a shared modifier only when the last finger lets go', () => {
    const { calls, rfb } = sink();
    const held = new HeldKeys(() => rfb);
    held.down('a', ['Shift', 'W']);
    held.down('b', ['Shift', 'D']);
    held.up('a');
    held.up('b');
    expect(calls).toEqual(['+ffe1', '+57', '+44', '-57', '-44', '-ffe1']);
  });

  it('lets go of everything on releaseAll and ignores unknown keys', () => {
    const { calls, rfb } = sink();
    const held = new HeldKeys(() => rfb);
    expect(held.down('x', ['Hyper'])).toBe(false);
    held.down('a', ['ArrowUp']);
    held.down('b', ['ArrowLeft']);
    held.releaseAll();
    expect(calls).toEqual(['+ff52', '+ff51', '-ff52', '-ff51']);
    expect(held.isDown('a')).toBe(false);
  });
});
