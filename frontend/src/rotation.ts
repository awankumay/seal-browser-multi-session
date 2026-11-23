/**
 * Landscape without the phone's auto-rotate.
 *
 * Android Chrome can lock the screen to landscape once the page is in browser
 * full screen. iPhone Safari cannot, so there the viewer turns itself 90° with
 * CSS while the phone stays in portrait ("rotated" mode).
 *
 * In rotated mode the browser still reports touches and element boxes in
 * screen coordinates, while noVNC and our touch layers need the viewer's own
 * (unrotated) coordinates. This module converts between the two: `toView()`
 * for a touch point and `viewRect()` for an element. When nothing is rotated
 * both are the identity, so callers use them unconditionally.
 */

let root: HTMLElement | null = null;

/** The element turned by `transform: translateX(<width>) rotate(90deg)` with origin top-left, or null. */
export function setRotatedRoot(el: HTMLElement | null): void {
  root = el;
}

export function isRotated(): boolean {
  return root !== null;
}

const nativeRect = (el: Element): DOMRect => Element.prototype.getBoundingClientRect.call(el);

/** A touch/mouse point in screen coordinates → the viewer's own coordinates. */
export function toView(clientX: number, clientY: number): { x: number; y: number } {
  if (!root) return { x: clientX, y: clientY };
  const r = nativeRect(root);
  // the view's x axis runs down the screen, its y axis runs right-to-left
  return { x: clientY - r.top, y: r.right - clientX };
}

/** An element's box in the viewer's own coordinates (what getBoundingClientRect would say without the rotation). */
export function viewRect(el: Element): DOMRect {
  const b = nativeRect(el);
  if (!root) return b;
  const r = nativeRect(root);
  return new DOMRect(b.top - r.top, r.right - b.right, b.height, b.width);
}

/**
 * noVNC reads getBoundingClientRect() of its canvas (mouse position) and of its
 * screen element (fit-to-screen scale). Route both through viewRect() so a
 * rotated viewer still scales and clicks right.
 */
export function patchRects(...els: (Element | null | undefined)[]): void {
  for (const el of els) if (el) el.getBoundingClientRect = () => viewRect(el);
}

export type ScreenOrientationLock = ScreenOrientation & { lock?: (o: 'landscape' | 'portrait') => Promise<void> };

/** Real screen-orientation lock (Android Chrome, in full screen). Resolves false when the browser refuses. */
export async function lockLandscape(): Promise<boolean> {
  const so = screen.orientation as ScreenOrientationLock | undefined;
  if (!so?.lock) return false;
  try {
    if (!document.fullscreenElement && typeof document.documentElement.requestFullscreen === 'function') {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
    // a lock that never settles must not leave the button dead: fall back to the CSS turn
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500));
    const lock = so.lock('landscape');
    lock.catch(() => undefined); // may still reject after the timeout
    await Promise.race([lock, timeout]);
    return true;
  } catch {
    return false;
  }
}

export function unlockOrientation(): void {
  try {
    (screen.orientation as ScreenOrientationLock | undefined)?.unlock?.();
  } catch {
    /* not locked */
  }
}
