import { describe, expect, it } from 'vitest';
import { ArrowPan, MultiTouchGestures, parsePanMode, type MultiTouchHandlers } from './multiTouch';

function setup() {
  const events: string[] = [];
  let fire: (() => void) | null = null;
  const h: MultiTouchHandlers = {
    press: (x, y) => events.push(`press ${x},${y}`),
    move: (x, y) => events.push(`move ${x},${y}`),
    release: (x, y) => events.push(`release ${x},${y}`),
    zoom: (s, x, y) => events.push(`zoom ${s} @${x},${y}`),
    scroll: (s) => events.push(`scroll ${s}`),
    panStart: (x, y) => events.push(`panStart ${x},${y}`),
    panMove: (x, y, dx, dy) => events.push(`pan ${dx},${dy}`),
    panEnd: () => events.push('panEnd'),
  };
  const g = new MultiTouchGestures(h, {
    later: (fn) => {
      fire = fn;
      return () => {
        fire = null;
      };
    },
  });
  return { g, events, tick: () => fire?.() };
}

describe('MultiTouchGestures: one finger', () => {
  it('presses after the wait, drags, releases', () => {
    const { g, events, tick } = setup();
    g.down(1, 10, 10);
    expect(events).toEqual([]);
    tick();
    g.move(1, 12, 11);
    g.up(1);
    expect(events).toEqual(['press 10,10', 'move 12,11', 'release 12,11']);
    expect(g.current).toBe('idle');
  });

  it('presses at once when the finger moves before the wait ends', () => {
    const { g, events } = setup();
    g.down(1, 10, 10);
    g.move(1, 30, 10);
    expect(events).toEqual(['press 10,10', 'move 30,10']);
  });

  it('a quick tap clicks', () => {
    const { g, events } = setup();
    g.down(1, 5, 5);
    g.up(1);
    expect(events).toEqual(['press 5,5', 'release 5,5']);
  });

  it('a cancelled touch never clicks', () => {
    const { g, events } = setup();
    g.down(1, 5, 5);
    g.cancel(1);
    expect(events).toEqual([]);
    expect(g.current).toBe('idle');
  });
});

describe('MultiTouchGestures: two fingers', () => {
  it('a second finger before the wait cancels the click', () => {
    const { g, events, tick } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    tick();
    g.up(1);
    g.up(2);
    expect(events).toEqual([]);
  });

  it('a second finger after the press releases the button first', () => {
    const { g, events, tick } = setup();
    g.down(1, 100, 100);
    tick();
    g.down(2, 200, 100);
    expect(events).toEqual(['press 100,100', 'release 100,100']);
  });

  it('spreading the fingers zooms in, pinching zooms out, at the centre', () => {
    const { g, events } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.move(1, 60, 100);
    g.move(2, 240, 100); // distance 100 -> 180: two 36 px steps
    expect(events).toEqual(['zoom 1 @150,100', 'zoom 1 @150,100']);
    events.length = 0;
    g.move(2, 110, 100); // 180 -> 50
    expect(events.filter((e) => e.startsWith('zoom -1')).length).toBe(3);
    expect(events.every((e) => e.startsWith('zoom -1'))).toBe(true);
  });

  it('dragging both fingers the same way pans, and lifting ends it', () => {
    const { g, events } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.move(1, 130, 100);
    g.move(2, 230, 100);
    g.move(1, 160, 100);
    g.up(1);
    g.move(2, 400, 100); // the finger left behind does nothing
    g.up(2);
    expect(events).toEqual(['panStart 150,100', 'pan 30,0', 'pan 15,0', 'panEnd']);
    expect(g.current).toBe('idle');
  });

  it('a fast swipe reported one finger at a time is a pan, not a pinch', () => {
    const { g, events } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.move(1, 135, 100); // finger 2 has not reported yet: distance shrank by 35
    g.move(2, 235, 100);
    expect(events[0]).toBe('panStart 150,100');
    expect(events.some((e) => e.startsWith('zoom'))).toBe(false);
  });

  it('two fingers up / down together scroll (natural direction), no pan', () => {
    const { g, events } = setup();
    g.down(1, 100, 300);
    g.down(2, 200, 300);
    for (let y = 290; y >= 200; y -= 10) {
      g.move(1, 100, y);
      g.move(2, 200, y);
    }
    // fingers travelled 100 px up: wheel down, one step per 18 px after the 14 px decision
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e === 'scroll 1')).toBe(true);
    events.length = 0;
    for (let y = 210; y <= 300; y += 10) {
      g.move(1, 100, y);
      g.move(2, 200, y);
    }
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e === 'scroll -1')).toBe(true);
    g.up(1);
    g.up(2);
    expect(events.includes('panEnd')).toBe(false);
  });

  it('one finger resting, the other dragged up, pans along with the moving finger', () => {
    const { g, events } = setup();
    g.down(1, 100, 300);
    g.down(2, 200, 300);
    g.move(1, 101, 300); // the resting finger jitters: it is there, just not moving
    for (let y = 290; y >= 240; y -= 10) g.move(2, 200, y);
    g.up(1);
    expect(events[0]).toBe('panStart 200,300');
    const moves = events.filter((e) => e.startsWith('pan ')).map((e) => e.slice(4).split(',').map(Number));
    expect(moves.every(([dx]) => dx === 0)).toBe(true);
    expect(moves.reduce((sum, [, dy]) => sum + dy!, 0)).toBe(-60);
    expect(events.some((e) => e.startsWith('scroll') || e.startsWith('zoom'))).toBe(false);
    expect(events.at(-1)).toBe('panEnd');
  });

  it('small jitter is neither pinch nor pan', () => {
    const { g, events } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.move(1, 104, 103);
    g.up(1);
    g.up(2);
    expect(events).toEqual([]);
  });

  it('a third finger is ignored; reset lets go of a pan', () => {
    const { g, events } = setup();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.down(3, 300, 300);
    g.move(3, 0, 0);
    g.move(1, 140, 110);
    g.move(2, 240, 110);
    g.reset();
    expect(events[0]).toBe('panStart 150,100');
    expect(events.at(-1)).toBe('panEnd');
    expect(g.current).toBe('idle');
  });
});

describe('ArrowPan', () => {
  it('holds the arrow of the travel direction and switches on a turn back', () => {
    const keys: string[] = [];
    const a = new ArrowPan((k, d) => keys.push(`${k}:${d ? 'down' : 'up'}`), 10);
    a.move(4);
    expect(keys).toEqual([]);
    a.move(8);
    a.move(30);
    a.move(-15);
    a.move(-10);
    a.end();
    expect(keys).toEqual(['ArrowRight:down', 'ArrowRight:up', 'ArrowLeft:down', 'ArrowLeft:up']);
  });
});

it('parsePanMode falls back to right-button drag', () => {
  expect(parsePanMode('arrows')).toBe('arrows');
  expect(parsePanMode('x')).toBe('right');
  expect(parsePanMode(null)).toBe('right');
});
