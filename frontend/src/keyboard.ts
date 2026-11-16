/**
 * On-screen keyboard for phones. Keys are sent with the same keysym + code
 * path as the shortcut buttons, so Space, Backspace and held keys reach the
 * game as real key presses (a phone's own keyboard sends composed text, which
 * loses them).
 */
import type { Modifier } from './hotkeys';

/** Off, on for the next key only, or locked on until tapped again. */
export type StickyState = 0 | 1 | 2;
export type Sticky = Record<Modifier, StickyState>;

export const NO_STICKY: Sticky = { Control: 0, Alt: 0, Shift: 0 };

/** One tap: off → next key → locked → off. */
export function tapModifier(s: Sticky, m: Modifier): Sticky {
  return { ...s, [m]: ((s[m] + 1) % 3) as StickyState };
}

/** Modifiers that go down with the next key, in the fixed Ctrl, Alt, Shift order. */
export function activeModifiers(s: Sticky): Modifier[] {
  return (['Control', 'Alt', 'Shift'] as const).filter((m) => s[m] !== 0);
}

/** After a key press, "next key only" modifiers switch off; locked ones stay. */
export function afterKey(s: Sticky): Sticky {
  return { Control: s.Control === 2 ? 2 : 0, Alt: s.Alt === 2 ? 2 : 0, Shift: s.Shift === 2 ? 2 : 0 };
}

/** A key on the layout: a key name from hotkeys.ts, a sticky modifier, or a gap. */
export type KeyCell = { key: string; label?: string; grow?: number } | { mod: Modifier; label: string; grow?: number } | { gap: number };

export type PageId = 'abc' | 'num' | 'nav';
export const PAGES: { id: PageId; label: string }[] = [
  { id: 'abc', label: 'ABC' },
  { id: 'num', label: '123 · F' },
  { id: 'nav', label: 'Navigasi' },
];

const letters = (s: string): KeyCell[] => [...s].map((c) => ({ key: c }));
const BOTTOM: KeyCell[] = [
  { mod: 'Control', label: 'Ctrl' },
  { mod: 'Alt', label: 'Alt' },
  { key: 'Escape', label: 'Esc' },
  { key: 'Space', label: 'spasi', grow: 4 },
  { key: 'Period', label: '.' },
  { key: 'Enter', label: '⏎', grow: 1.5 },
];

export const LAYOUTS: Record<PageId, KeyCell[][]> = {
  abc: [
    letters('QWERTYUIOP'),
    [{ gap: 0.5 }, ...letters('ASDFGHJKL'), { gap: 0.5 }],
    [{ mod: 'Shift', label: '⇧', grow: 1.5 }, ...letters('ZXCVBNM'), { key: 'Backspace', label: '⌫', grow: 1.5 }],
    BOTTOM,
  ],
  num: [
    letters('1234567890'),
    ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'].map((k) => ({ key: k })),
    ['F7', 'F8', 'F9', 'F10', 'F11', 'F12'].map((k) => ({ key: k })),
    [{ key: 'Minus', label: '-' }, { key: 'Slash', label: '/' }, { key: 'Comma', label: ',' }, { key: 'Space', label: 'spasi', grow: 4 }, { key: 'Backspace', label: '⌫', grow: 1.5 }],
  ],
  nav: [
    [{ key: 'Escape', label: 'Esc' }, { key: 'Tab' }, { key: 'Home' }, { key: 'End' }, { key: 'PageUp', label: 'PgUp' }, { key: 'Delete', label: 'Del' }],
    [{ gap: 2 }, { key: 'ArrowUp', label: '↑' }, { gap: 2 }, { key: 'PageDown', label: 'PgDn' }],
    [{ gap: 1 }, { key: 'ArrowLeft', label: '←' }, { key: 'ArrowDown', label: '↓' }, { key: 'ArrowRight', label: '→' }, { gap: 1 }, { key: 'Enter', label: '⏎' }],
    [{ mod: 'Control', label: 'Ctrl' }, { mod: 'Alt', label: 'Alt' }, { mod: 'Shift', label: '⇧' }, { key: 'Space', label: 'spasi', grow: 3 }],
  ],
};
