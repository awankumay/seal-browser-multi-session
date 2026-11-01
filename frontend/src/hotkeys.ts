/**
 * Viewer hotkeys: on-screen buttons for keys that are hard to press from a
 * phone. One press sends one key, or one combination pressed together, to the
 * session in the viewer and nothing else. The model has no repeat, delay,
 * sequence or multi-session target on purpose: those would turn a hotkey into
 * a gameplay macro, which this project does not provide (docs/security.md).
 */

/** X11 keysym and DOM `code` for every key a hotkey may use. */
const KEYS: Record<string, { sym: number; code: string }> = {
  Escape: { sym: 0xff1b, code: 'Escape' },
  Enter: { sym: 0xff0d, code: 'Enter' },
  Tab: { sym: 0xff09, code: 'Tab' },
  Space: { sym: 0x20, code: 'Space' },
  Backspace: { sym: 0xff08, code: 'Backspace' },
  Delete: { sym: 0xffff, code: 'Delete' },
  ArrowUp: { sym: 0xff52, code: 'ArrowUp' },
  ArrowDown: { sym: 0xff54, code: 'ArrowDown' },
  ArrowLeft: { sym: 0xff51, code: 'ArrowLeft' },
  ArrowRight: { sym: 0xff53, code: 'ArrowRight' },
  PageUp: { sym: 0xff55, code: 'PageUp' },
  PageDown: { sym: 0xff56, code: 'PageDown' },
  Home: { sym: 0xff50, code: 'Home' },
  End: { sym: 0xff57, code: 'End' },
  Control: { sym: 0xffe3, code: 'ControlLeft' },
  Alt: { sym: 0xffe9, code: 'AltLeft' },
  Shift: { sym: 0xffe1, code: 'ShiftLeft' },
};
for (let i = 1; i <= 12; i++) KEYS[`F${i}`] = { sym: 0xffbd + i, code: `F${i}` };
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') KEYS[c] = { sym: c.toLowerCase().charCodeAt(0), code: `Key${c}` };
for (const d of '0123456789') KEYS[d] = { sym: d.charCodeAt(0), code: `Digit${d}` };

export const MODIFIERS = ['Control', 'Alt', 'Shift'] as const;
export type Modifier = (typeof MODIFIERS)[number];
/** Keys offered as the main key of a hotkey (everything except the modifiers). */
export const MAIN_KEYS = Object.keys(KEYS).filter((k) => !(MODIFIERS as readonly string[]).includes(k));

export const MAX_HOTKEYS = 24;
const MAX_LABEL = 16;

export interface Hotkey {
  id: string;
  label: string;
  /** Modifiers first, then exactly one main key; pressed together once. */
  keys: string[];
  /** Ask for a second press within a short time before sending. */
  confirmTwice: boolean;
}

const SHORT: Record<string, string> = { Control: 'Ctrl', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn', Delete: 'Del' };

/** Human-readable combination, e.g. "Ctrl+V". */
export function comboText(keys: string[]): string {
  return keys.map((k) => SHORT[k] ?? k).join('+');
}

const RISKY = new Set(['F5', 'Control+R', 'Control+W', 'Alt+F4', 'Control+Shift+W', 'Control+Shift+Q']);
/** Combinations that reload or close the game page get a second-press guard by default. */
export function isRisky(keys: string[]): boolean {
  return RISKY.has(keys.join('+'));
}

/** Build a hotkey from editor input, or explain why it is not allowed. */
export function makeHotkey(label: string, mods: Modifier[], key: string, confirmTwice?: boolean): Hotkey | string {
  if (!MAIN_KEYS.includes(key)) return 'Pick a key.';
  const keys = [...MODIFIERS.filter((m) => mods.includes(m)), key];
  const text = label.trim().slice(0, MAX_LABEL) || comboText(keys);
  return { id: `${keys.join('+')}-${Date.now().toString(36)}`, label: text, keys, confirmTwice: confirmTwice ?? isRisky(keys) };
}

function valid(h: unknown): h is Hotkey {
  if (!h || typeof h !== 'object') return false;
  const o = h as Record<string, unknown>;
  if (typeof o.id !== 'string' || typeof o.label !== 'string' || typeof o.confirmTwice !== 'boolean' || !Array.isArray(o.keys)) return false;
  const keys = o.keys as unknown[];
  if (keys.length < 1 || keys.length > 4 || !keys.every((k) => typeof k === 'string')) return false;
  const main = keys[keys.length - 1] as string;
  const mods = keys.slice(0, -1) as string[];
  return MAIN_KEYS.includes(main) && mods.every((m) => (MODIFIERS as readonly string[]).includes(m)) && new Set(mods).size === mods.length;
}

/**
 * Read a stored hotkey list. Anything that does not match the model (unknown
 * keys, extra fields such as a repeat count) is dropped, so editing storage
 * by hand cannot add behaviour the UI does not offer.
 */
export function parseHotkeys(raw: unknown): Hotkey[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter(valid)
    .slice(0, MAX_HOTKEYS)
    .map((h) => ({ id: h.id, label: h.label.slice(0, MAX_LABEL), keys: [...h.keys], confirmTwice: h.confirmTwice }));
}

export const DEFAULT_HOTKEYS: Hotkey[] = [
  { id: 'esc', label: 'Esc', keys: ['Escape'], confirmTwice: false },
  { id: 'enter', label: 'Enter', keys: ['Enter'], confirmTwice: false },
  { id: 'tab', label: 'Tab', keys: ['Tab'], confirmTwice: false },
  { id: 'space', label: 'Space', keys: ['Space'], confirmTwice: false },
  { id: 'up', label: '↑', keys: ['ArrowUp'], confirmTwice: false },
  { id: 'down', label: '↓', keys: ['ArrowDown'], confirmTwice: false },
  { id: 'left', label: '←', keys: ['ArrowLeft'], confirmTwice: false },
  { id: 'right', label: '→', keys: ['ArrowRight'], confirmTwice: false },
  { id: 'paste', label: 'Ctrl+V', keys: ['Control', 'V'], confirmTwice: false },
  { id: 'f5', label: 'F5', keys: ['F5'], confirmTwice: true },
];

export interface KeySink {
  sendKey(keysym: number, code: string | null, down?: boolean): void;
}

/** Press every key of the combination in order, then release them in reverse. Once. */
export function sendHotkey(rfb: KeySink, keys: string[]): void {
  const defs = keys.map((k) => KEYS[k]).filter((d): d is { sym: number; code: string } => !!d);
  if (defs.length !== keys.length) return;
  for (const d of defs) rfb.sendKey(d.sym, d.code, true);
  for (const d of [...defs].reverse()) rfb.sendKey(d.sym, d.code, false);
}
