import { useEffect, useRef, useState, type RefObject } from 'react';
import { RemoteMouse } from '../remoteMouse';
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
 * Laptop-style touchpad for phones: the finger moves a cursor drawn over the
 * remote screen instead of clicking where it lands, with Klik Kiri / Klik
 * Kanan buttons below it.
 */
export function TrackpadPanel({
  stageRef,
  cursorRef,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  cursorRef: RefObject<HTMLDivElement | null>;
}) {
  const [speed, setSpeed] = useState(loadSpeed);
  const [held, setHeld] = useState(0);
  const mouseRef = useRef<RemoteMouse | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const cursor = cursorRef.current;
    if (!stage || !cursor) return;
    const mouse = new RemoteMouse(stage, cursor, setHeld);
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

  return (
    <div className="trackpad" data-testid="trackpad">
      <div
        className="trackpad-surface"
        data-testid="trackpad-surface"
        aria-label="Trackpad: geser untuk menggerakkan kursor, ketuk untuk klik"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          mouseRef.current?.refresh();
          mouseRef.current?.gestures.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
        }}
        onPointerMove={(e) => mouseRef.current?.gestures.move(e.pointerId, e.clientX, e.clientY, e.timeStamp)}
        onPointerUp={(e) => mouseRef.current?.gestures.up(e.pointerId, e.timeStamp)}
        onPointerCancel={(e) => mouseRef.current?.gestures.cancel(e.pointerId)}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="trackpad-hint">
          Geser = gerak kursor · Ketuk = klik
          <br />2 jari: ketuk = klik kanan, geser = scroll
          <br />Ketuk 2× lalu tahan = drag
        </span>
        <button type="button" className="trackpad-speed" onPointerDown={(e) => e.stopPropagation()} onClick={cycleSpeed} title="Kecepatan kursor">
          {speed}×
        </button>
      </div>
      <div className="trackpad-buttons">
        <MouseButton name="left" label="Klik Kiri" held={Boolean(held & 1)} mouseRef={mouseRef} />
        <MouseButton name="right" label="Klik Kanan" held={Boolean(held & 2)} mouseRef={mouseRef} />
      </div>
    </div>
  );
}

/** Press = button down, release = button up, so it can be held while dragging on the pad. */
function MouseButton({
  name,
  label,
  held,
  mouseRef,
}: {
  name: MouseButtonName;
  label: string;
  held: boolean;
  mouseRef: RefObject<RemoteMouse | null>;
}) {
  return (
    <button
      type="button"
      className={`btn${held ? ' held' : ''}`}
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
