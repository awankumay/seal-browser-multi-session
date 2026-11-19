/**
 * Stand-in for `react-remove-scroll-bar` (used by Radix dialogs, sheets and
 * selects to lock page scroll). The original injects a <style> tag, which the
 * server's Content-Security-Policy (style-src 'self') blocks. This version only
 * sets the same `data-scroll-locked` attribute on <body>; the matching rule is
 * static CSS in index.css. Wired up as a Vite alias.
 */
import { useEffect } from 'react';

export const zeroRightClassName = 'right-scroll-bar-position';
export const fullWidthClassName = 'width-before-scroll-bar';
export const noScrollbarsClassName = 'with-scroll-bars-hidden';
export const removedBarSizeVariable = '--removed-body-scroll-bar-size';
const lockAttribute = 'data-scroll-locked';

const count = () => {
  const n = parseInt(document.body.getAttribute(lockAttribute) || '0', 10);
  return Number.isFinite(n) ? n : 0;
};

export function RemoveScrollBar(_props: { noRelative?: boolean; noImportant?: boolean; gapMode?: 'margin' | 'padding' }): null {
  useEffect(() => {
    document.body.setAttribute(lockAttribute, String(count() + 1));
    return () => {
      const next = count() - 1;
      if (next <= 0) document.body.removeAttribute(lockAttribute);
      else document.body.setAttribute(lockAttribute, String(next));
    };
  }, []);
  return null;
}

export function getGapWidth(): { left: number; top: number; right: number; gap: number } {
  return { left: 0, top: 0, right: 0, gap: 0 };
}
