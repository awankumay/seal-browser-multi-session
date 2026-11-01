import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, comboText, isRisky, makeHotkey, parseHotkeys, sendHotkey } from './hotkeys';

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
    const h = makeHotkey('', ['Shift', 'Control'], 'S');
    expect(h).toMatchObject({ label: 'Ctrl+Shift+S', keys: ['Control', 'Shift', 'S'], confirmTwice: false });
  });

  it('guards keys that reload or close the page', () => {
    expect(makeHotkey('Reload', [], 'F5')).toMatchObject({ confirmTwice: true });
    expect(isRisky(['Control', 'W'])).toBe(true);
    expect(isRisky(['Control', 'V'])).toBe(false);
    expect(isRisky(['Alt', 'F4'])).toBe(true);
  });

  it('rejects a modifier as the main key', () => {
    expect(makeHotkey('x', [], 'Control')).toBe('Pick a key.');
  });
});

describe('parseHotkeys', () => {
  it('keeps valid entries and drops unknown fields', () => {
    const out = parseHotkeys([{ id: 'a', label: 'Esc', keys: ['Escape'], confirmTwice: false, repeat: 50, intervalMs: 10, targets: ['A', 'B'] }]);
    expect(out).toEqual([{ id: 'a', label: 'Esc', keys: ['Escape'], confirmTwice: false }]);
  });

  it('drops entries with unknown keys, two main keys or duplicated modifiers', () => {
    expect(
      parseHotkeys([
        { id: 'a', label: 'x', keys: ['Hyper'], confirmTwice: false },
        { id: 'b', label: 'x', keys: ['A', 'B'], confirmTwice: false },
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
