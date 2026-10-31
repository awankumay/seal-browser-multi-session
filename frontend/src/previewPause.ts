/**
 * Why a dashboard preview stream is closed. Pausing only closes the view-only
 * noVNC connection; the session's browser keeps running.
 *  - manual: the operator paused this tile
 *  - all:    "Pause all previews" is on
 *  - side:   a small tile in the Focus layout while side previews are set to pause
 *  - auto:   the tile is off screen or the dashboard tab is hidden
 */
export type PauseReason = 'manual' | 'all' | 'side' | 'auto';

/** Per-session operator choice; absent means "follow the toolbar". */
export type TileOverride = 'paused' | 'live';

export interface PauseInputs {
  override?: TileOverride;
  pauseAll: boolean;
  side: boolean;
  away: boolean;
}

/** Explicit per-tile choices win over the toolbar; nothing streams while nobody can see it. */
export function previewPauseReason({ override, pauseAll, side, away }: PauseInputs): PauseReason | null {
  if (override === 'paused') return 'manual';
  if (override !== 'live') {
    if (pauseAll) return 'all';
    if (side) return 'side';
  }
  if (away) return 'auto';
  return null;
}

/** New overrides after the tile's pause button was pressed. */
export function toggleTile(overrides: Record<string, TileOverride>, id: string, pausedNow: boolean): Record<string, TileOverride> {
  return { ...overrides, [id]: pausedNow ? 'live' : 'paused' };
}
