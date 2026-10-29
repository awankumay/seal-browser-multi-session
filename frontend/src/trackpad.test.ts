import { describe, expect, it } from 'vitest';
import { TrackpadGestures, accelerate, type TrackpadHandlers } from './trackpad';

function recorder() {
  const events: string[] = [];
  let moved = { dx: 0, dy: 0 };
  const h: TrackpadHandlers = {
    move: (dx, dy) => {
      moved = { dx: moved.dx + dx, dy: moved.dy + dy };
    },
    click: (b) => events.push(`click:${b}`),
    button: (d) => events.push(d ? 'down' : 'up'),
    scroll: (s) => events.push(`scroll:${s}`),
  };
  return { events, h, moved: () => moved };
}

describe('trackpad gestures', () => {
  it('moves relatively with one finger and does not click after a stroke', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 100, 100, 0);
    g.move(1, 130, 90, 50);
    g.move(1, 160, 80, 100);
    g.up(1, 120);
    expect(r.moved()).toEqual({ dx: 60, dy: -20 });
    expect(r.events).toEqual([]);
  });

  it('turns a short one-finger tap into a left click', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 50, 50, 0);
    g.move(1, 52, 51, 40);
    g.up(1, 90);
    expect(r.events).toEqual(['click:left']);
  });

  it('treats a long press without movement as no click', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 50, 50, 0);
    g.up(1, 900);
    expect(r.events).toEqual([]);
  });

  it('turns a two-finger tap into a right click', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 50, 50, 0);
    g.down(2, 90, 50, 20);
    g.up(1, 100);
    g.up(2, 110);
    expect(r.events).toEqual(['click:right']);
  });

  it('scrolls with two fingers in the natural direction and suppresses the right click', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h, { tapMaxMs: 10_000, tapSlopPx: 1000 });
    g.down(1, 50, 200, 0);
    g.down(2, 90, 200, 0);
    // both fingers move up 40px -> content moves up -> wheel down
    g.move(1, 50, 160, 30);
    g.move(2, 90, 160, 30);
    g.up(1, 60);
    g.up(2, 60);
    expect(r.events).toEqual(['scroll:1', 'scroll:1']);
    expect(r.moved()).toEqual({ dx: 0, dy: 0 });
  });

  it('tap then tap-hold-drag holds the left button while moving', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 50, 50, 0);
    g.up(1, 80);
    g.down(1, 50, 50, 200);
    expect(g.isDragging).toBe(true);
    g.move(1, 100, 50, 260);
    g.up(1, 600);
    expect(r.events).toEqual(['click:left', 'down', 'up']);
    expect(r.moved()).toEqual({ dx: 50, dy: 0 });
    // The drag consumed the double-tap window: the next tap is a plain click.
    g.down(1, 0, 0, 700);
    g.up(1, 750);
    expect(r.events.at(-1)).toBe('click:left');
    expect(g.isDragging).toBe(false);
  });

  it('two slow taps are two clicks, not a drag', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 0, 0, 0);
    g.up(1, 50);
    g.down(1, 0, 0, 1000);
    g.up(1, 1050);
    expect(r.events).toEqual(['click:left', 'click:left']);
  });

  it('releases a held drag when the pointer is cancelled', () => {
    const r = recorder();
    const g = new TrackpadGestures(r.h);
    g.down(1, 0, 0, 0);
    g.up(1, 50);
    g.down(1, 0, 0, 100);
    g.cancel(1);
    expect(r.events).toEqual(['click:left', 'down', 'up']);
  });
});

describe('accelerate', () => {
  it('keeps slow strokes near the base speed and boosts fast ones', () => {
    expect(accelerate(10, 0, 1000, 1).dx).toBeCloseTo(10.08);
    expect(accelerate(100, 0, 10, 1).dx).toBeCloseTo(260);
    expect(accelerate(10, 0, 1000, 2).dx).toBeCloseTo(20.16);
  });
});
