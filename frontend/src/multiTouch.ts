/**
 * Gesture recognizer for "Sentuh langsung" (the finger on the game is the mouse).
 * VNC carries one pointer, so a second finger cannot be forwarded as a touch;
 * two-finger gestures are turned into what a desktop game understands:
 *
 *   1 finger              -> left button down where it lands, drag, up
 *   2 fingers pinch       -> mouse wheel at the pinch centre (spread = wheel up = zoom in)
 *   2 fingers up / down   -> mouse wheel (scroll bags, lists, menus), natural direction like the trackpad
 *   2 fingers left / right -> pan: right-button drag, middle-button drag or held arrow keys
 *   1 finger held still, the other dragged -> pan in any direction (up / down too)
 *
 * The left button goes down after a short wait (or as soon as the finger moves),
 * so a second finger landing right after the first cancels it instead of
 * clicking in the game. Pure (no DOM) so it can be unit-tested.
 */
export type PanMode = 'right' | 'middle' | 'arrows';
export const PAN_MODES: PanMode[] = ['right', 'middle', 'arrows'];
export const PAN_KEY = 'msb.viewer.panMode';

export function parsePanMode(v: unknown): PanMode {
  return v === 'middle' || v === 'arrows' ? v : 'right';
}

export function loadPanMode(): PanMode {
  try {
    return parsePanMode(localStorage.getItem(PAN_KEY));
  } catch {
    return 'right';
  }
}

export function savePanMode(m: PanMode): void {
  try {
    localStorage.setItem(PAN_KEY, m);
  } catch {
    /* storage unavailable */
  }
}

export interface MultiTouchHandlers {
  press(x: number, y: number): void;
  move(x: number, y: number): void;
  release(x: number, y: number): void;
  /** +1 = zoom in (wheel up), -1 = zoom out (wheel down). */
  zoom(steps: number, x: number, y: number): void;
  /** +1 = wheel down, -1 = wheel up. */
  scroll(steps: number, x: number, y: number): void;
  panStart(x: number, y: number): void;
  panMove(x: number, y: number, dx: number, dy: number): void;
  panEnd(): void;
}

export interface MultiTouchOptions {
  /** Wait this long for a second finger before pressing the left button. */
  pressDelayMs: number;
  /** A first finger moving this far presses at once (no lag on drags). */
  slopPx: number;
  /** Two fingers must move this far before the gesture counts as pinch or pan. */
  classifyPx: number;
  /** Change in finger distance per wheel step. */
  pinchStepPx: number;
  /** Two-finger vertical travel per wheel step (same as the trackpad). */
  scrollStepPx: number;
  /** Timer, injectable for tests. Returns a cancel function. */
  later: (fn: () => void, ms: number) => () => void;
}

const DEFAULTS: MultiTouchOptions = {
  pressDelayMs: 70,
  slopPx: 8,
  classifyPx: 14,
  pinchStepPx: 36,
  scrollStepPx: 18,
  later: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

type State = 'idle' | 'pending' | 'single' | 'two' | 'pinch' | 'pan' | 'scroll' | 'done';

interface Pt {
  x: number;
  y: number;
}

export class MultiTouchGestures {
  private readonly opts: MultiTouchOptions;
  private readonly pts = new Map<number, Pt>();
  private state: State = 'idle';
  private first: Pt = { x: 0, y: 0 };
  private cancelTimer: (() => void) | null = null;
  private pair: [number, number] | null = null;
  private startDist = 0;
  private baseDist = 0;
  private startMid: Pt = { x: 0, y: 0 };
  private lastMid: Pt = { x: 0, y: 0 };
  private startPts = new Map<number, Pt>();
  private scrollAcc = 0;
  /** Anchor pan: the finger that moves (the other one rests); null = both move, pan follows their centre. */
  private panId: number | null = null;
  private lastPan: Pt = { x: 0, y: 0 };
  /** Fingers that reported a move since the two-finger gesture began. */
  private readonly reported = new Set<number>();

  constructor(
    private readonly h: MultiTouchHandlers,
    opts: Partial<MultiTouchOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  get current(): State {
    return this.state;
  }

  down(id: number, x: number, y: number): void {
    this.pts.set(id, { x, y });
    if (this.state === 'idle' && this.pts.size === 1) {
      this.state = 'pending';
      this.first = { x, y };
      this.cancelTimer = this.opts.later(() => {
        this.cancelTimer = null;
        if (this.state === 'pending') this.pressNow();
      }, this.opts.pressDelayMs);
      return;
    }
    if ((this.state === 'pending' || this.state === 'single') && this.pts.size === 2) {
      this.stopTimer();
      if (this.state === 'single') {
        const p = this.firstFinger();
        this.h.release(p.x, p.y);
      }
      const ids = [...this.pts.keys()];
      this.pair = [ids[0]!, ids[1]!];
      this.state = 'two';
      const { dist, mid } = this.measure();
      this.startDist = this.baseDist = dist;
      this.startMid = this.lastMid = mid;
      this.reported.clear();
      this.startPts = new Map(this.pair.map((i) => [i, { ...this.pts.get(i)! }]));
    }
    // a third finger, or fingers landing after a two-finger gesture: ignored
  }

  move(id: number, x: number, y: number): void {
    const p = this.pts.get(id);
    if (!p) return;
    p.x = x;
    p.y = y;
    switch (this.state) {
      case 'pending':
        if (Math.hypot(x - this.first.x, y - this.first.y) >= this.opts.slopPx) {
          this.stopTimer();
          this.pressNow();
          this.h.move(x, y);
        }
        return;
      case 'single':
        this.h.move(x, y);
        return;
      case 'two':
      case 'pinch':
      case 'pan':
      case 'scroll':
        if (this.pair?.includes(id)) {
          this.reported.add(id);
          this.twoMove();
        }
        return;
      default:
    }
  }

  up(id: number): void {
    this.lift(id, false);
  }

  /** The browser took the touch away (system gesture, alert): never click for it. */
  cancel(id: number): void {
    this.lift(id, true);
  }

  /** Let go of anything still held (unmount, window blur). */
  reset(): void {
    this.stopTimer();
    if (this.state === 'single') this.h.release(this.first.x, this.first.y);
    if (this.state === 'pan') this.h.panEnd();
    this.pts.clear();
    this.pair = null;
    this.state = 'idle';
  }

  private lift(id: number, cancelled: boolean): void {
    const p = this.pts.get(id);
    if (!p) return;
    this.pts.delete(id);
    switch (this.state) {
      case 'pending':
        this.stopTimer();
        if (!cancelled) {
          // a quick tap: press and release now
          this.h.press(this.first.x, this.first.y);
          this.h.release(p.x, p.y);
        }
        break;
      case 'single':
        this.h.release(p.x, p.y);
        break;
      case 'two':
      case 'pinch':
      case 'pan':
      case 'scroll':
        if (!this.pair?.includes(id)) return;
        if (this.state === 'pan') this.h.panEnd();
        this.pair = null;
        this.state = 'done';
        break;
      default:
    }
    if (this.pts.size === 0) this.state = 'idle';
    else if (this.state !== 'done') this.state = 'done';
  }

  private pressNow(): void {
    this.state = 'single';
    this.h.press(this.first.x, this.first.y);
  }

  private stopTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private firstFinger(): Pt {
    return this.pts.values().next().value ?? this.first;
  }

  private measure(): { dist: number; mid: Pt } {
    const [a, b] = this.pair!.map((i) => this.pts.get(i)!) as [Pt, Pt];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  /**
   * Fingers report one at a time, so a fast two-finger swipe briefly looks like
   * one finger moving alone. Decide from both fingers' own travel:
   *   same direction  -> scroll (mostly up/down) or pan (mostly sideways)
   *   opposite        -> pinch
   *   one finger rests, the other moves -> pan following the moving finger.
   *     The resting finger must have reported a move (so it is really still,
   *     not just late), or the moving one must go much further.
   */
  private classify(dist: number): { kind: 'pinch' | 'pan' | 'scroll'; mover?: number } | null {
    const [ia, ib] = this.pair!;
    const [a, b] = [ia, ib].map((i) => {
      const p = this.pts.get(i)!;
      const s = this.startPts.get(i)!;
      return { x: p.x - s.x, y: p.y - s.y };
    }) as [Pt, Pt];
    const ma = Math.hypot(a.x, a.y);
    const mb = Math.hypot(b.x, b.y);
    const spread = Math.abs(dist - this.startDist);
    const c = this.opts.classifyPx;
    if (Math.min(ma, mb) >= c / 2) {
      const cos = (a.x * b.x + a.y * b.y) / (ma * mb);
      if (cos > 0.5 && (ma + mb) / 2 >= c) return { kind: Math.abs(a.y + b.y) > Math.abs(a.x + b.x) ? 'scroll' : 'pan' };
      if (cos < 0 && spread >= c) return { kind: 'pinch' };
      return null;
    }
    const [mover, rest, moved] = ma >= mb ? [ia, ib, ma] : [ib, ia, mb];
    if (moved >= c * 3 || (moved >= c && this.reported.has(rest))) return { kind: 'pan', mover };
    return null;
  }

  private twoMove(): void {
    const { dist, mid } = this.measure();
    if (this.state === 'two') {
      const got = this.classify(dist);
      if (!got) return;
      this.state = got.kind;
      if (got.kind === 'pan') {
        this.panId = got.mover ?? null;
        const from = this.panId === null ? this.startMid : this.startPts.get(this.panId)!;
        this.lastPan = from;
        this.h.panStart(from.x, from.y);
      }
      if (got.kind === 'scroll') this.scrollAcc = 0;
    }
    if (this.state === 'pinch') {
      const step = this.opts.pinchStepPx;
      while (Math.abs(dist - this.baseDist) >= step) {
        const dir = dist > this.baseDist ? 1 : -1;
        this.h.zoom(dir, mid.x, mid.y);
        this.baseDist += dir * step;
      }
    } else if (this.state === 'scroll') {
      const step = this.opts.scrollStepPx;
      this.scrollAcc += mid.y - this.lastMid.y;
      while (Math.abs(this.scrollAcc) >= step) {
        const down = this.scrollAcc > 0; // fingers moving down = content down = wheel up
        this.h.scroll(down ? -1 : 1, mid.x, mid.y);
        this.scrollAcc += down ? -step : step;
      }
    } else {
      const at = this.panId === null ? mid : { ...this.pts.get(this.panId)! };
      if (at.x !== this.lastPan.x || at.y !== this.lastPan.y) this.h.panMove(at.x, at.y, at.x - this.lastPan.x, at.y - this.lastPan.y);
      this.lastPan = at;
    }
    this.lastMid = mid;
  }
}

/**
 * Pan with arrow keys: holds Left or Right once the fingers travel that way,
 * switching when they turn back, released when they lift. Only the horizontal
 * axis: in many games the Up / Down arrows walk the character.
 */
export class ArrowPan {
  private acc = 0;
  private held: 'ArrowLeft' | 'ArrowRight' | null = null;

  constructor(
    private readonly key: (name: 'ArrowLeft' | 'ArrowRight', down: boolean) => void,
    private readonly thresholdPx = 10,
  ) {}

  move(dx: number): void {
    // capped at the threshold so a turn back reacts quickly
    this.acc = Math.max(-this.thresholdPx, Math.min(this.thresholdPx, this.acc + dx));
    const want = this.acc >= this.thresholdPx ? 'ArrowRight' : this.acc <= -this.thresholdPx ? 'ArrowLeft' : this.held;
    if (want === this.held) return;
    if (this.held) this.key(this.held, false);
    this.held = want;
    if (want) this.key(want, true);
  }

  end(): void {
    if (this.held) this.key(this.held, false);
    this.held = null;
    this.acc = 0;
  }
}
