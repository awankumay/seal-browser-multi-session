/**
 * Record & replay ("Macro") for the viewer. While recording, every key and
 * mouse event the viewer sends to the session is captured with its time.
 * Pressing a macro button plays the recording back once, to the session in
 * the viewer only. There is no loop, schedule or "play on all sessions": the
 * user presses the button for every replay (docs/security.md).
 */

/** A key going down or up (X11 keysym), or the pointer at framebuffer x/y with a button mask. */
export type MacroEvent = { t: number; k: number; d: 0 | 1 } | { t: number; x: number; y: number; m: number };

export interface Macro {
  id: string;
  label: string;
  events: MacroEvent[];
}

export const MAX_MACROS = 12;
export const MAX_EVENTS = 3000;
export const MAX_RECORD_MS = 120_000;
/** Mouse moves closer together than this (with no button change) are dropped. */
const MOVE_GAP_MS = 25;
const MAX_LABEL = 16;

/** Collects events with times relative to the first one. */
export class MacroRecorder {
  private start: number | null = null;
  private lastMove = -Infinity;
  private lastMask = 0;
  readonly events: MacroEvent[] = [];

  constructor(private readonly now: () => number = () => performance.now()) {}

  get full(): boolean {
    return this.events.length >= MAX_EVENTS || this.elapsed() >= MAX_RECORD_MS;
  }

  elapsed(): number {
    return this.start === null ? 0 : this.now() - this.start;
  }

  key(keysym: number, down: boolean): void {
    if (this.full) return;
    this.events.push({ t: this.stamp(), k: keysym, d: down ? 1 : 0 });
  }

  pointer(x: number, y: number, mask: number): void {
    if (this.full) return;
    const t = this.stamp();
    if (mask === this.lastMask && t - this.lastMove < MOVE_GAP_MS) return;
    this.lastMove = t;
    this.lastMask = mask;
    this.events.push({ t, x, y, m: mask });
  }

  private stamp(): number {
    const n = this.now();
    if (this.start === null) this.start = n;
    return Math.round(n - this.start);
  }
}

export function macroDuration(m: Pick<Macro, 'events'>): number {
  return m.events.length ? m.events[m.events.length - 1]!.t : 0;
}

/** "12 aksi · 3,4 s" */
export function macroSummary(m: Pick<Macro, 'events'>): string {
  const actions = m.events.filter((e) => ('k' in e ? e.d === 1 : false) || ('m' in e && e.m !== 0)).length;
  return `${actions} aksi · ${(macroDuration(m) / 1000).toFixed(1).replace('.', ',')} s`;
}

export function makeMacro(label: string, events: MacroEvent[], n: number): Macro | string {
  if (events.length === 0) return 'Belum ada aksi yang terekam.';
  return { id: `macro-${Date.now().toString(36)}`, label: label.trim().slice(0, MAX_LABEL) || `Macro ${n}`, events };
}

const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function validEvent(e: unknown): e is MacroEvent {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  if (!int(o.t, 0, MAX_RECORD_MS)) return false;
  if ('k' in o) return int(o.k, 1, 0x1ffffff) && (o.d === 0 || o.d === 1);
  return int(o.x, 0, 16384) && int(o.y, 0, 16384) && int(o.m, 0, 0x7fff);
}

/** Read a stored macro list; malformed entries and extra fields (repeat, targets, ...) are dropped. */
export function parseMacros(raw: unknown): Macro[] {
  if (!Array.isArray(raw)) return [];
  const out: Macro[] = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const o = m as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.label !== 'string' || !Array.isArray(o.events)) continue;
    const events = o.events as unknown[];
    if (events.length === 0 || events.length > MAX_EVENTS || !events.every(validEvent)) continue;
    const sorted = events.every((e, i) => i === 0 || (e as MacroEvent).t >= (events[i - 1] as MacroEvent).t);
    if (!sorted) continue;
    out.push({
      id: o.id,
      label: o.label.slice(0, MAX_LABEL),
      events: events.map((e) => ('k' in e ? { t: e.t, k: e.k, d: e.d } : { t: e.t, x: e.x, y: e.y, m: e.m })),
    });
    if (out.length >= MAX_MACROS) break;
  }
  return out;
}

export interface MacroSink {
  key(keysym: number, down: boolean): void;
  pointer(x: number, y: number, mask: number): void;
}

/**
 * Play a macro once with its recorded timing. Resolves true when it finished,
 * false when it was stopped. Keys and buttons still down when it ends or is
 * stopped are released, so nothing stays stuck on the remote side.
 */
export function playMacro(sink: MacroSink, macro: Macro, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const keysDown = new Set<number>();
    let last = { x: 0, y: 0, m: 0 };
    let i = 0;
    let handle: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const begin = performance.now();

    const finish = (completed: boolean) => {
      if (done) return;
      done = true;
      if (handle !== null) clearTimeout(handle);
      signal.removeEventListener('abort', onAbort);
      for (const k of keysDown) sink.key(k, false);
      if (last.m !== 0) sink.pointer(last.x, last.y, 0);
      resolve(completed);
    };
    const onAbort = () => finish(false);

    const step = () => {
      try {
        advance();
      } catch {
        finish(false);
      }
    };
    const advance = () => {
      handle = null;
      const elapsed = performance.now() - begin;
      while (i < macro.events.length && macro.events[i]!.t <= elapsed) {
        const e = macro.events[i++]!;
        if ('k' in e) {
          sink.key(e.k, e.d === 1);
          if (e.d === 1) keysDown.add(e.k);
          else keysDown.delete(e.k);
        } else {
          sink.pointer(e.x, e.y, e.m);
          last = { x: e.x, y: e.y, m: e.m };
        }
      }
      if (i >= macro.events.length) {
        finish(true);
        return;
      }
      handle = setTimeout(step, Math.max(0, macro.events[i]!.t - (performance.now() - begin)));
    };

    if (signal.aborted) return finish(false);
    signal.addEventListener('abort', onAbort);
    step();
  });
}
