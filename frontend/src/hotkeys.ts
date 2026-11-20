/**
 * Viewer shortcut buttons ("Tombol Pintas") and the key table shared with the
 * on-screen keyboard. One press sends one key, or one combination pressed
 * together, to the session in the viewer and nothing else. A button may be in
 * hold mode: the keys stay down while the finger stays on it, like a physical
 * key. The model has no repeat, delay, sequence, recording or multi-session
 * target on purpose: those would turn a button into a gameplay macro, which
 * this project does not provide (docs/security.md).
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
  Period: { sym: 0x2e, code: 'Period' },
  Comma: { sym: 0x2c, code: 'Comma' },
  Minus: { sym: 0x2d, code: 'Minus' },
  Slash: { sym: 0x2f, code: 'Slash' },
  Semicolon: { sym: 0x3b, code: 'Semicolon' },
  Quote: { sym: 0x27, code: 'Quote' },
  BracketLeft: { sym: 0x5b, code: 'BracketLeft' },
  BracketRight: { sym: 0x5d, code: 'BracketRight' },
  Backslash: { sym: 0x5c, code: 'Backslash' },
  Equal: { sym: 0x3d, code: 'Equal' },
  Backquote: { sym: 0x60, code: 'Backquote' },
};

/**
 * What a key types with Shift on a US QWERTY layout. x11vnc types exactly the
 * keysym it gets, so Shift+1 must be sent as "!" (and Shift+h as "H").
 */
const US_SHIFTED: Record<string, string> = {
  '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
  Minus: '_', Equal: '+', BracketLeft: '{', BracketRight: '}', Backslash: '|', Semicolon: ':', Quote: '"',
  Backquote: '~', Comma: '<', Period: '>', Slash: '?',
};

/** Character a printable key types with Shift held, e.g. "!" for 1; undefined for keys without one. */
export function shiftedChar(name: string): string | undefined {
  if (/^[A-Z]$/.test(name)) return name;
  return US_SHIFTED[name];
}
for (let i = 1; i <= 12; i++) KEYS[`F${i}`] = { sym: 0xffbd + i, code: `F${i}` };
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') KEYS[c] = { sym: c.toLowerCase().charCodeAt(0), code: `Key${c}` };
for (const d of '0123456789') KEYS[d] = { sym: d.charCodeAt(0), code: `Digit${d}` };

export const MODIFIERS = ['Control', 'Alt', 'Shift'] as const;
export type Modifier = (typeof MODIFIERS)[number];
/** Keys offered as the main key of a hotkey (everything except the modifiers). */
export const MAIN_KEYS = Object.keys(KEYS).filter((k) => !(MODIFIERS as readonly string[]).includes(k));

/** X11 keysym and DOM `code` of a key name, or undefined for an unknown name. */
export function keyDef(name: string): { sym: number; code: string } | undefined {
  return Object.hasOwn(KEYS, name) ? KEYS[name] : undefined;
}

export const MAX_HOTKEYS = 24;
/** At most this many non-modifier keys pressed together, e.g. W+D. */
export const MAX_MAIN_KEYS = 3;
const MAX_LABEL = 16;

export interface Hotkey {
  id: string;
  label: string;
  /** Modifiers first, then one to three main keys; all pressed together. */
  keys: string[];
  /** Ask for a second press within a short time before sending. */
  confirmTwice: boolean;
  /** Keep the keys down while the button is held instead of a quick tap. */
  hold: boolean;
}

const SHORT: Record<string, string> = {
  Control: 'Ctrl', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn', Delete: 'Del',
  Period: '.', Comma: ',', Minus: '-', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Equal: '=', Backquote: '`',
};

/** Human-readable combination, e.g. "Ctrl+V". */
export function comboText(keys: string[]): string {
  return keys.map((k) => SHORT[k] ?? k).join('+');
}

const RISKY = new Set(['F5', 'Control+R', 'Control+W', 'Alt+F4', 'Control+Shift+W', 'Control+Shift+Q']);
/** Combinations that reload or close the game page get a second-press guard by default. */
export function isRisky(keys: string[]): boolean {
  return RISKY.has(keys.join('+'));
}

const isModifier = (k: string) => (MODIFIERS as readonly string[]).includes(k);

/** Distinct modifiers followed by 1–3 distinct main keys. */
function validKeys(keys: string[]): boolean {
  const firstMain = keys.findIndex((k) => !isModifier(k));
  if (firstMain < 0) return false;
  const mods = keys.slice(0, firstMain);
  const mains = keys.slice(firstMain);
  return (
    mains.length <= MAX_MAIN_KEYS &&
    mains.every((k) => MAIN_KEYS.includes(k)) &&
    new Set(mains).size === mains.length &&
    new Set(mods).size === mods.length
  );
}

/** Build a hotkey from editor input, or explain why it is not allowed. */
export function makeHotkey(label: string, mods: Modifier[], mainKeys: string[], opts: { confirmTwice?: boolean; hold?: boolean } = {}): Hotkey | string {
  const mains = mainKeys.filter((k) => k !== '');
  if (mains.length === 0 || !mains.every((k) => MAIN_KEYS.includes(k))) return 'Pilih tombol.';
  if (new Set(mains).size !== mains.length) return 'Pilih setiap tombol sekali saja.';
  if (mains.length > MAX_MAIN_KEYS) return `Maksimal ${MAX_MAIN_KEYS} tombol ditambah Ctrl/Alt/Shift.`;
  const keys = [...MODIFIERS.filter((m) => mods.includes(m)), ...mains];
  const text = label.trim().slice(0, MAX_LABEL) || comboText(keys);
  const confirmTwice = opts.confirmTwice ?? isRisky(keys);
  // a guarded key is always a tap: holding F5 must not become "press twice by holding"
  return { id: `${keys.join('+')}-${Date.now().toString(36)}`, label: text, keys, confirmTwice, hold: !confirmTwice && (opts.hold ?? false) };
}

function valid(h: unknown): h is Omit<Hotkey, 'hold'> & { hold?: boolean } {
  if (!h || typeof h !== 'object') return false;
  const o = h as Record<string, unknown>;
  if (typeof o.id !== 'string' || typeof o.label !== 'string' || typeof o.confirmTwice !== 'boolean' || !Array.isArray(o.keys)) return false;
  if (o.hold !== undefined && typeof o.hold !== 'boolean') return false;
  const keys = o.keys as unknown[];
  if (keys.length < 1 || keys.length > MODIFIERS.length + MAX_MAIN_KEYS || !keys.every((k) => typeof k === 'string')) return false;
  return validKeys(keys as string[]);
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
    .map((h) => ({ id: h.id, label: h.label.slice(0, MAX_LABEL), keys: [...h.keys], confirmTwice: h.confirmTwice, hold: !h.confirmTwice && (h.hold ?? false) }));
}

/** Single keys (Esc, Space, arrows, ...) live on the on-screen keyboard; the shortcut row keeps combinations. */
export const DEFAULT_HOTKEYS: Hotkey[] = [
  { id: 'paste', label: 'Ctrl+V', keys: ['Control', 'V'], confirmTwice: false, hold: false },
  { id: 'f5', label: 'F5', keys: ['F5'], confirmTwice: true, hold: false },
];

export interface KeySink {
  sendKey(keysym: number, code: string | null, down?: boolean): void;
}

/**
 * Key definitions for a combination. With Shift in it, printable keys use the
 * shifted keysym like a physical US keyboard does: x11vnc types exactly the
 * keysym it gets, so Shift plus a lower-case "h" would still type "h", and
 * Shift plus "1" would type "1" instead of "!".
 */
function defsOf(keys: string[]): { sym: number; code: string }[] | null {
  const shifted = keys.includes('Shift');
  const defs = keys
    .map((k) => {
      const d = keyDef(k);
      const up = shifted ? shiftedChar(k) : undefined;
      return d && up ? { sym: up.charCodeAt(0), code: d.code } : d;
    })
    .filter((d): d is { sym: number; code: string } => !!d);
  return defs.length === keys.length ? defs : null;
}

/** Press every key of the combination in order, then release them in reverse. Once. */
export function sendHotkey(rfb: KeySink, keys: string[]): void {
  const defs = defsOf(keys);
  if (!defs) return;
  for (const d of defs) rfb.sendKey(d.sym, d.code, true);
  for (const d of [...defs].reverse()) rfb.sendKey(d.sym, d.code, false);
}

/**
 * Keys held by on-screen buttons. `down` presses a combination and keeps it
 * down until `up` with the same id; a key shared by two held buttons (Shift on
 * two fingers) is released only when the last one lets go. Nothing is ever
 * sent on a timer: every key event follows a finger going down or up.
 */
export class HeldKeys {
  private presses = new Map<string, string[]>();
  private count = new Map<string, number>();

  constructor(private readonly sink: () => KeySink | null) {}

  down(id: string, keys: string[]): boolean {
    if (this.presses.has(id)) return false;
    const defs = defsOf(keys);
    const rfb = this.sink();
    if (!defs || !rfb) return false;
    keys.forEach((k, i) => {
      const n = this.count.get(k) ?? 0;
      if (n === 0) rfb.sendKey(defs[i]!.sym, defs[i]!.code, true);
      this.count.set(k, n + 1);
    });
    this.presses.set(id, keys);
    return true;
  }

  up(id: string): void {
    const keys = this.presses.get(id);
    if (!keys) return;
    this.presses.delete(id);
    const rfb = this.sink();
    for (const k of [...keys].reverse()) {
      const n = (this.count.get(k) ?? 1) - 1;
      if (n > 0) {
        this.count.set(k, n);
        continue;
      }
      this.count.delete(k);
      const d = defsOf(keys)?.[keys.indexOf(k)];
      if (rfb && d) rfb.sendKey(d.sym, d.code, false);
    }
  }

  /** Let go of everything, e.g. when the panel closes or the page is hidden. */
  releaseAll(): void {
    for (const id of [...this.presses.keys()]) this.up(id);
  }

  isDown(id: string): boolean {
    return this.presses.has(id);
  }
}
