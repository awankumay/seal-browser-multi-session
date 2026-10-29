/**
 * Touchpad-style gesture recognizer for the viewer's trackpad mode.
 * Pure (no DOM) so it can be unit-tested: feed it pointer positions and
 * timestamps, it calls back with relative moves, clicks, button holds and
 * scroll steps.
 *
 *   1 finger drag              -> move(dx, dy, dt)
 *   1 finger tap               -> click('left')
 *   tap, then tap-hold + drag  -> button(true) ... button(false)  (drag)
 *   2 finger tap               -> click('right')
 *   2 finger drag (vertical)   -> scroll(+1 down / -1 up), natural direction
 */
export type MouseButtonName = 'left' | 'right';

export interface TrackpadHandlers {
  move(dx: number, dy: number, dtMs: number): void;
  click(button: MouseButtonName): void;
  button(down: boolean): void;
  scroll(steps: number): void;
}

export interface TrackpadOptions {
  tapMaxMs: number;
  tapSlopPx: number;
  doubleTapMs: number;
  scrollStepPx: number;
}

const DEFAULTS: TrackpadOptions = { tapMaxMs: 250, tapSlopPx: 10, doubleTapMs: 300, scrollStepPx: 18 };

interface Pt {
  x: number;
  y: number;
}

export class TrackpadGestures {
  private readonly opts: TrackpadOptions;
  private readonly pts = new Map<number, Pt>();
  private startT = 0;
  private lastT = 0;
  private travelled = 0;
  private maxFingers = 0;
  private lastTapT = -Infinity;
  private dragging = false;
  private scrollAcc = 0;
  private scrolled = false;

  constructor(
    private readonly h: TrackpadHandlers,
    opts: Partial<TrackpadOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  get isDragging(): boolean {
    return this.dragging;
  }

  down(id: number, x: number, y: number, t: number): void {
    if (this.pts.size === 0) {
      this.startT = t;
      this.travelled = 0;
      this.maxFingers = 0;
      this.scrollAcc = 0;
      this.scrolled = false;
      if (t - this.lastTapT < this.opts.doubleTapMs) {
        this.dragging = true;
        this.h.button(true);
      }
    } else if (this.dragging) {
      // A second finger during a tap-drag ends the drag instead of becoming a gesture.
      this.endDrag();
    }
    this.pts.set(id, { x, y });
    this.maxFingers = Math.max(this.maxFingers, this.pts.size);
    this.lastT = t;
  }

  move(id: number, x: number, y: number, t: number): void {
    const p = this.pts.get(id);
    if (!p) return;
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    this.travelled += Math.hypot(dx, dy);
    const dt = t - this.lastT;
    this.lastT = t;
    if (this.pts.size === 1 && this.maxFingers === 1) {
      this.h.move(dx, dy, dt);
    } else if (this.pts.size === 2) {
      // Each finger reports separately; halve so two fingers count as one stroke.
      this.scrollAcc += dy / 2;
      while (Math.abs(this.scrollAcc) >= this.opts.scrollStepPx) {
        const up = this.scrollAcc > 0; // fingers moving down = content up = wheel up
        this.h.scroll(up ? -1 : 1);
        this.scrollAcc += up ? -this.opts.scrollStepPx : this.opts.scrollStepPx;
        this.scrolled = true;
      }
    }
  }

  up(id: number, t: number): void {
    if (!this.pts.delete(id) || this.pts.size > 0) return;
    const tap = t - this.startT <= this.opts.tapMaxMs && this.travelled < this.opts.tapSlopPx;
    if (this.dragging) {
      this.endDrag();
      // tap-tap = double click: the button(true)/button(false) pair is the second click.
      this.lastTapT = -Infinity;
      return;
    }
    if (tap && this.maxFingers >= 2 && !this.scrolled) {
      this.h.click('right');
      this.lastTapT = -Infinity;
    } else if (tap && this.maxFingers === 1) {
      this.h.click('left');
      this.lastTapT = t;
    } else {
      this.lastTapT = -Infinity;
    }
  }

  cancel(id: number): void {
    this.pts.delete(id);
    if (this.pts.size === 0) {
      if (this.dragging) this.endDrag();
      this.lastTapT = -Infinity;
    }
  }

  private endDrag(): void {
    this.dragging = false;
    this.h.button(false);
  }
}

/** Pointer-speed acceleration: slow strokes stay precise, quick flicks cross the screen. */
export function accelerate(dx: number, dy: number, dtMs: number, speed: number): { dx: number; dy: number } {
  const v = Math.hypot(dx, dy) / Math.max(dtMs, 1); // px per ms
  const f = speed * (1 + Math.min(v, 2) * 0.8);
  return { dx: dx * f, dy: dy * f };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
