import { describe, expect, it } from 'vitest';
import { MAIN_KEYS } from './hotkeys';
import { LAYOUTS, NO_STICKY, activeModifiers, afterKey, tapModifier } from './keyboard';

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

  it('put Space on every page', () => {
    for (const rows of Object.values(LAYOUTS)) expect(rows.flat().some((c) => 'key' in c && c.key === 'Space')).toBe(true);
  });
});
