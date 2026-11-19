import { describe, expect, it } from 'vitest';
import { MAIN_KEYS, shiftedChar } from './hotkeys';
import { LAYOUTS, NO_STICKY, parsePage, activeModifiers, afterKey, tapModifier } from './keyboard';

describe('sticky modifiers', () => {
  it('cycles off → next key → locked → off', () => {
    let s = tapModifier(NO_STICKY, 'Shift');
    expect(s.Shift).toBe(1);
    s = tapModifier(s, 'Shift');
    expect(s.Shift).toBe(2);
    expect(tapModifier(s, 'Shift').Shift).toBe(0);
  });

  it('switches "next key only" off after a key and keeps locked ones', () => {
    const s = tapModifier(tapModifier(tapModifier(NO_STICKY, 'Shift'), 'Control'), 'Control');
    expect(activeModifiers(s)).toEqual(['Control', 'Shift']);
    expect(afterKey(s)).toEqual({ Control: 2, Alt: 0, Shift: 0 });
  });
});

describe('layouts', () => {
  it('only use keys the sender knows', () => {
    for (const rows of Object.values(LAYOUTS))
      for (const row of rows) for (const c of row) if ('key' in c) expect(MAIN_KEYS).toContain(c.key);
  });

  it('put Space on the typing pages and Shift where a key has a Shift character', () => {
    for (const page of ['abc', 'sym'] as const) {
      const cells = LAYOUTS[page].flat();
      expect(cells.some((c) => 'key' in c && c.key === 'Space')).toBe(true);
      expect(cells.some((c) => 'mod' in c && c.mod === 'Shift')).toBe(true);
    }
  });

  it('cover every US QWERTY symbol', () => {
    const typed = new Set<string>();
    for (const rows of Object.values(LAYOUTS))
      for (const row of rows)
        for (const c of row)
          if ('key' in c) {
            const up = shiftedChar(c.key);
            if (up) typed.add(up);
          }
    for (const ch of '!@#$%^&*()_+{}|:"~<>?') expect(typed).toContain(ch);
  });

  it('reads old stored page ids', () => {
    expect(parsePage('num')).toBe('sym');
    expect(parsePage('nav')).toBe('nav');
    expect(parsePage('x')).toBe('abc');
  });
});
