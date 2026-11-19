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

export type PageId = 'abc' | 'sym' | 'nav';
export const PAGES: { id: PageId; label: string }[] = [
  { id: 'abc', label: 'ABC' },
  { id: 'sym', label: '123 #+=' },
  { id: 'nav', label: 'Navigasi · F' },
];

/** Accepts page ids stored by older versions ("num" became "sym"). */
export function parsePage(v: unknown): PageId {
  if (v === 'num') return 'sym';
  return PAGES.some((p) => p.id === v) ? (v as PageId) : 'abc';
}

const keys = (...names: string[]): KeyCell[] => names.map((key) => ({ key }));
const letters = (s: string): KeyCell[] => keys(...s);
const SHIFT: KeyCell = { mod: 'Shift', label: 'Shift', grow: 1.5 };
const BACK: KeyCell = { key: 'Backspace', label: 'Hapus', grow: 1.5 };
const SPACE: KeyCell = { key: 'Space', label: 'spasi', grow: 4 };
const ENTER: KeyCell = { key: 'Enter', grow: 1.6 };

/** US QWERTY. A key's Shift character comes from hotkeys.ts (shiftedChar) and is drawn small in its corner. */
export const LAYOUTS: Record<PageId, KeyCell[][]> = {
  abc: [
    letters('QWERTYUIOP'),
    [...letters('ASDFGHJKL'), { key: 'Semicolon' }],
    [SHIFT, ...letters('ZXCVBNM'), BACK],
    [{ mod: 'Control', label: 'Ctrl', grow: 1.2 }, { mod: 'Alt', label: 'Alt', grow: 1.2 }, { key: 'Comma' }, SPACE, { key: 'Period' }, ENTER],
  ],
  sym: [
    letters('1234567890'),
    keys('Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Slash'),
    [SHIFT, { key: 'Tab', grow: 1.3 }, { key: 'Comma' }, { key: 'Period' }, BACK],
    [{ mod: 'Control', label: 'Ctrl', grow: 1.2 }, { mod: 'Alt', label: 'Alt', grow: 1.2 }, { key: 'Escape', label: 'Esc', grow: 1.2 }, SPACE, ENTER],
  ],
  nav: [
    [{ key: 'Escape', label: 'Esc' }, { key: 'Tab' }, { key: 'Home' }, { key: 'End' }, { key: 'PageUp', label: 'PgUp' }, { key: 'PageDown', label: 'PgDn' }],
    keys('F1', 'F2', 'F3', 'F4', 'F5', 'F6'),
    keys('F7', 'F8', 'F9', 'F10', 'F11', 'F12'),
    [{ key: 'Delete', label: 'Del' }, { key: 'ArrowLeft', label: '←' }, { key: 'ArrowUp', label: '↑' }, { key: 'ArrowDown', label: '↓' }, { key: 'ArrowRight', label: '→' }, ENTER],
  ],
};
