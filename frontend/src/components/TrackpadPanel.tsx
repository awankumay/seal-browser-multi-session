import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { InfoIcon } from 'lucide-react';
import { RemoteMouse } from '../remoteMouse';
import { toView } from '../rotation';
import type { MouseButtonName } from '../trackpad';

const SPEEDS = [0.75, 1, 1.5, 2, 3];
const SPEED_KEY = 'msb.viewer.trackpadSpeed';

function loadSpeed(): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

/**
 * Virtual mouse for one viewer stage: the finger on a trackpad surface moves a
 * cursor drawn over the remote screen. Used by the trackpad panel and by the
 * full-screen game mode, which turns the game picture itself into the pad.
 */
export function useRemoteMouse(stageRef: RefObject<HTMLDivElement | null>, cursorRef: RefObject<HTMLDivElement | null>) {
  const [speed, setSpeed] = useState(loadSpeed);
  const [held, setHeld] = useState(0);
  const mouseRef = useRef<RemoteMouse | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const cursor = cursorRef.current;
    if (!stage || !cursor) return;
    const mouse = new RemoteMouse(stage, cursor, setHeld);
    mouse.speed = speed;
    mouseRef.current = mouse;
    // While noVNC holds a (synthetic) button it shows a full-screen capture layer;
    // let touches through it so the trackpad keeps working during a drag.
    document.body.classList.add('trackpad-on');
    // Keep the cursor inside the picture when the stage resizes or rotates.
    const ro = new ResizeObserver(() => {
      if (mouse.hasCursor()) mouse.refresh();
    });
    ro.observe(stage);
    return () => {
      ro.disconnect();
      document.body.classList.remove('trackpad-on');
      mouse.dispose();
      mouseRef.current = null;
    };
    // speed is applied live below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageRef, cursorRef]);

  useEffect(() => {
    if (mouseRef.current) mouseRef.current.speed = speed;
  }, [speed]);

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] ?? 1;
    setSpeed(next);
    try {
      localStorage.setItem(SPEED_KEY, String(next));
    } catch {
      /* storage unavailable */
    }
  };

  return { mouseRef, held, speed, cycleSpeed };
}

/** The touch area: drag = move the cursor, tap = click, two fingers = right click / scroll. */
export function TrackpadSurface({
  mouseRef,
  speed,
  onSpeed,
  className = 'trackpad-surface',
  children,
}: {
  mouseRef: RefObject<RemoteMouse | null>;
  speed: number;
  onSpeed: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={className}
      data-testid="trackpad-surface"
      aria-label="Trackpad: geser untuk menggerakkan kursor, ketuk untuk klik"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        mouseRef.current?.refresh();
        const p = toView(e.clientX, e.clientY);
        mouseRef.current?.gestures.down(e.pointerId, p.x, p.y, e.timeStamp);
      }}
      onPointerMove={(e) => {
        // rotated landscape: a swipe along the screen must move the cursor along the turned picture
        const p = toView(e.clientX, e.clientY);
        mouseRef.current?.gestures.move(e.pointerId, p.x, p.y, e.timeStamp);
      }}
      onPointerUp={(e) => mouseRef.current?.gestures.up(e.pointerId, e.timeStamp)}
      onPointerCancel={(e) => mouseRef.current?.gestures.cancel(e.pointerId)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
      <button type="button" className="trackpad-speed" onPointerDown={(e) => e.stopPropagation()} onClick={onSpeed} title="Kecepatan kursor">
        {speed}×
      </button>
    </div>
  );
}

/**
 * Laptop-style touchpad for phones: the finger moves a cursor drawn over the
 * remote screen instead of clicking where it lands, with Klik Kiri / Klik
 * Kanan buttons below it.
 */
const HINT_KEY = 'msb.viewer.trackpadHint';
/** The how-to line shows the first 3 times the trackpad opens; after that an ⓘ button brings it back. */
function shouldShowHint(): boolean {
  try {
    const n = Number(localStorage.getItem(HINT_KEY)) || 0;
    localStorage.setItem(HINT_KEY, String(n + 1));
    return n < 3;
  } catch {
    return true;
  }
}

export function TrackpadPanel({
  stageRef,
  cursorRef,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  cursorRef: RefObject<HTMLDivElement | null>;
}) {
  const { mouseRef, held, speed, cycleSpeed } = useRemoteMouse(stageRef, cursorRef);
  const [hint, setHint] = useState(shouldShowHint);
  return (
    <div className="trackpad" data-testid="trackpad">
      <TrackpadSurface mouseRef={mouseRef} speed={speed} onSpeed={cycleSpeed}>
        {hint ? (
          <span className="trackpad-hint">
            Geser = kursor · ketuk = klik · 2 jari = klik kanan / scroll
          </span>
        ) : (
          <button type="button" className="trackpad-info" aria-label="Cara pakai trackpad" title="Cara pakai trackpad" onPointerDown={(e) => e.stopPropagation()} onClick={() => setHint(true)}>
            <InfoIcon aria-hidden="true" className="size-4" />
          </button>
        )}
      </TrackpadSurface>
      <div className="trackpad-buttons">
        <MouseButton name="left" label="Klik Kiri" held={Boolean(held & 1)} mouseRef={mouseRef} />
        <MouseButton name="right" label="Klik Kanan" held={Boolean(held & 2)} mouseRef={mouseRef} />
      </div>
    </div>
  );
}

/** Press = button down, release = button up, so it can be held while dragging on the pad. */
export function MouseButton({
  name,
  label,
  held,
  mouseRef,
  className = 'btn',
}: {
  name: MouseButtonName;
  label: string;
  held: boolean;
  mouseRef: RefObject<RemoteMouse | null>;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`${className}${held ? ' held' : ''}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        mouseRef.current?.press(name, true);
      }}
      onPointerUp={() => mouseRef.current?.press(name, false)}
      onPointerCancel={() => mouseRef.current?.press(name, false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          mouseRef.current?.click(name);
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}
