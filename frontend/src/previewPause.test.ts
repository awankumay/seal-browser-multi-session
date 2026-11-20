import { describe, expect, it } from 'vitest';
import { previewPauseReason, toggleTile } from './previewPause';

const base = { pauseAll: false, side: false, away: false };

describe('previewPauseReason', () => {
  it('streams by default', () => {
    expect(previewPauseReason(base)).toBeNull();
  });

  it('a manual pause beats everything', () => {
    expect(previewPauseReason({ ...base, override: 'paused', pauseAll: true, side: true, away: true })).toBe('manual');
  });

  it('follows the toolbar when the tile has no override', () => {
    expect(previewPauseReason({ ...base, pauseAll: true })).toBe('all');
    expect(previewPauseReason({ ...base, side: true })).toBe('side');
    expect(previewPauseReason({ ...base, pauseAll: true, side: true })).toBe('all');
  });

  it('an explicit resume overrides pause-all and side, but not being off screen', () => {
    expect(previewPauseReason({ ...base, override: 'live', pauseAll: true, side: true })).toBeNull();
    expect(previewPauseReason({ ...base, override: 'live', away: true })).toBe('auto');
  });

  it('pauses automatically while away', () => {
    expect(previewPauseReason({ ...base, away: true })).toBe('auto');
  });
});

describe('toggleTile', () => {
  it('pauses a streaming tile and resumes a paused one', () => {
    expect(toggleTile({}, 'A', false)).toEqual({ A: 'paused' });
    expect(toggleTile({ A: 'paused', B: 'paused' }, 'A', true)).toEqual({ A: 'live', B: 'paused' });
  });
});
