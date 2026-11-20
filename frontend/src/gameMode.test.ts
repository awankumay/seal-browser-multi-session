import { describe, expect, it } from 'vitest';
import { DEFAULT_HANDLE, HANDLE_SIZE, handleXY, isTap, parseGameControl, parseHandle, snapHandle } from './gameMode';

describe('floating game button', () => {
  it('reads a stored position and falls back on bad data', () => {
    expect(parseHandle({ side: 'left', y: 0.5 })).toEqual({ side: 'left', y: 0.5 });
    expect(parseHandle({ side: 'up', y: 2 })).toEqual({ side: DEFAULT_HANDLE.side, y: 1 });
    expect(parseHandle(null)).toEqual(DEFAULT_HANDLE);
    expect(parseHandle({ side: 'right', y: 'x' })).toEqual({ side: 'right', y: DEFAULT_HANDLE.y });
  });

  it('snaps to the nearer side edge', () => {
    expect(snapHandle(100, 0, 1000, 600).side).toBe('left');
    expect(snapHandle(600, 0, 1000, 600).side).toBe('right');
    expect(snapHandle(0, 600 - HANDLE_SIZE, 1000, 600).y).toBe(1);
    expect(snapHandle(0, -50, 1000, 600).y).toBe(0);
  });

  it('places the button inside the area', () => {
    expect(handleXY({ side: 'left', y: 0 }, 1000, 600)).toEqual({ left: 8, top: 8 });
    expect(handleXY({ side: 'right', y: 1 }, 1000, 600)).toEqual({ left: 1000 - HANDLE_SIZE - 8, top: 600 - HANDLE_SIZE - 8 });
  });

  it('tells a tap from a drag', () => {
    expect(isTap(2, 3)).toBe(true);
    expect(isTap(10, 0)).toBe(false);
  });
});

describe('phone control mode', () => {
  it('defaults to direct touch', () => {
    expect(parseGameControl(null)).toBe('direct');
    expect(parseGameControl('bogus')).toBe('direct');
    expect(parseGameControl('trackpad')).toBe('trackpad');
    expect(parseGameControl('keyboard')).toBe('keyboard');
  });
});
