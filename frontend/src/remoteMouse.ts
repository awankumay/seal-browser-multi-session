import { viewRect } from './rotation';
import { TrackpadGestures, accelerate, clamp, type MouseButtonName } from './trackpad';

const BUTTON_BIT: Record<MouseButtonName, number> = { left: 1, right: 2 };
const BUTTON_INDEX: Record<MouseButtonName, number> = { left: 0, right: 2 };
const WHEEL_STEP = 50; // noVNC sends one wheel click per 50px of deltaY

/**
 * Virtual mouse over the noVNC canvas for trackpad mode. It keeps a cursor
 * position (drawn by `cursor` over the remote screen) and delivers input as
 * synthetic mouse/wheel events on noVNC's canvas, so noVNC does the scaling
 * and the VNC encoding exactly as for a real mouse.
 */
export class RemoteMouse {
  speed = 1;
  readonly gestures: TrackpadGestures;
  private pos: { x: number; y: number } | null = null;
  private held = 0;

  constructor(
    private readonly stage: HTMLElement,
    private readonly cursor: HTMLElement,
    private readonly onHeld: (mask: number) => void,
  ) {
    this.gestures = new TrackpadGestures({
      move: (dx, dy, dt) => this.moveBy(dx, dy, dt),
      click: (b) => this.click(b),
      button: (down) => this.press('left', down),
      scroll: (steps) => this.scroll(steps),
    });
  }

  press(name: MouseButtonName, down: boolean): void {
    const bit = BUTTON_BIT[name];
    if (down === Boolean(this.held & bit)) return;
    this.held = down ? this.held | bit : this.held & ~bit;
    this.onHeld(this.held);
    this.dispatch(down ? 'mousedown' : 'mouseup', BUTTON_INDEX[name]);
  }

  click(name: MouseButtonName): void {
    this.press(name, true);
    this.press(name, false);
  }

  releaseAll(): void {
    this.press('left', false);
    this.press('right', false);
  }

  /** Re-clamp the cursor after the picture moved or resized; shows it on first use. */
  refresh(): { clientX: number; clientY: number } | null {
    const b = this.bounds();
    if (!b) return null;
    const p = this.pos ?? { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
    this.pos = { x: clamp(p.x, b.left, b.right), y: clamp(p.y, b.top, b.bottom) };
    this.cursor.style.transform = `translate(${this.pos.x}px, ${this.pos.y}px)`;
    this.cursor.hidden = false;
    return { clientX: b.stage.left + this.pos.x, clientY: b.stage.top + this.pos.y };
  }

  hasCursor(): boolean {
    return this.pos !== null;
  }

  dispose(): void {
    this.releaseAll();
    this.cursor.hidden = true;
  }

  private canvas(): HTMLCanvasElement | null {
    return this.stage.querySelector('canvas');
  }

  /** Where the cursor may go: the visible part of the canvas, in stage coordinates. */
  private bounds() {
    const c = this.canvas();
    if (!c) return null;
    const s = viewRect(this.stage);
    const r = viewRect(c);
    const left = Math.max(r.left, s.left) - s.left;
    const top = Math.max(r.top, s.top) - s.top;
    const right = Math.min(r.right, s.right) - s.left - 1;
    const bottom = Math.min(r.bottom, s.bottom) - s.top - 1;
    if (right <= left || bottom <= top) return null;
    return { left, top, right, bottom, stage: s };
  }

  private moveBy(dx: number, dy: number, dt: number): void {
    if (!this.refresh() || !this.pos) return;
    const a = accelerate(dx, dy, dt, this.speed);
    this.pos = { x: this.pos.x + a.dx, y: this.pos.y + a.dy };
    this.dispatch('mousemove');
  }

  private scroll(steps: number): void {
    const c = this.canvas();
    const at = this.refresh();
    if (!c || !at) return;
    c.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: steps * WHEEL_STEP, deltaMode: 0, buttons: this.held, bubbles: true, cancelable: true }));
  }

  private dispatch(type: 'mousedown' | 'mouseup' | 'mousemove', button = 0): void {
    const c = this.canvas();
    const at = this.refresh();
    if (!c || !at) return;
    // bubbles: noVNC releases its mouse capture from a window-level mouseup listener
    c.dispatchEvent(new MouseEvent(type, { ...at, button, buttons: this.held, bubbles: true, cancelable: true, view: window }));
  }
}
