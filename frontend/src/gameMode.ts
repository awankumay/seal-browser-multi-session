/**
 * Full-screen game mode for the viewer: the screen shows only the game, with
 * small controls around it (phones) or one floating button (desktop).
 */

/** Phones and tablets get fixed buttons beside the game; mouse users get a floating button. */
export type GameLayout = 'touch' | 'desk';

export const GAME_KEY = 'msb.viewer.game';
export const HANDLE_KEY = 'msb.viewer.gameHandle';
export const HANDLE_SIZE = 44;

/** Where the floating button sits: stuck to the left or right edge, at a fraction of the height. */
export interface HandlePos {
  side: 'left' | 'right';
  y: number;
}

export const DEFAULT_HANDLE: HandlePos = { side: 'right', y: 0.3 };

export function parseHandle(raw: unknown): HandlePos {
  if (!raw || typeof raw !== 'object') return DEFAULT_HANDLE;
  const r = raw as Record<string, unknown>;
  const side = r.side === 'left' || r.side === 'right' ? r.side : DEFAULT_HANDLE.side;
  const y = typeof r.y === 'number' && Number.isFinite(r.y) ? clamp01(r.y) : DEFAULT_HANDLE.y;
  return { side, y };
}

/**
 * Snap a dropped button to the nearest side edge. `x`/`y` are the button's
 * top-left corner inside an area of `width` x `height`.
 */
export function snapHandle(x: number, y: number, width: number, height: number, size = HANDLE_SIZE): HandlePos {
  const side = x + size / 2 < width / 2 ? 'left' : 'right';
  const room = Math.max(1, height - size);
  return { side, y: clamp01(y / room) };
}

/** Pixel position of the button inside the area, kept clear of the edges by `margin`. */
export function handleXY(pos: HandlePos, width: number, height: number, size = HANDLE_SIZE, margin = 8): { left: number; top: number } {
  const left = pos.side === 'left' ? margin : Math.max(margin, width - size - margin);
  const top = Math.min(Math.max(margin, pos.y * (height - size)), Math.max(margin, height - size - margin));
  return { left, top };
}

/** A press that moved less than this is a tap (opens the menu), not a drag. */
export function isTap(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < 6;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Game mode is remembered for this tab, so switching sessions (which remounts the viewer) keeps it. */
export function loadGameFlag(): boolean {
  try {
    return sessionStorage.getItem(GAME_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveGameFlag(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(GAME_KEY, '1');
    else sessionStorage.removeItem(GAME_KEY);
  } catch {
    /* storage unavailable */
  }
}
