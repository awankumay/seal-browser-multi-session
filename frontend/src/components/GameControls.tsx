import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { SessionInfo } from '@seal-msb/shared';
import { HeldKeys, type KeySink } from '../hotkeys';
import { sessionInitials } from '../format';
import { HANDLE_KEY, handleXY, isTap, parseHandle, snapHandle, type HandlePos } from '../gameMode';
import { MouseButton, TrackpadSurface, useRemoteMouse } from './TrackpadPanel';
import { toView } from '../rotation';
import { ArrowPan, MultiTouchGestures, type PanMode } from '../multiTouch';

/** True while the media query matches; follows rotation. */
export function useMedia(query: string): boolean {
  const mq = useMemo(() => window.matchMedia?.(query), [query]);
  const [match, setMatch] = useState(() => mq?.matches ?? false);
  useEffect(() => {
    if (!mq) return;
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [mq]);
  return match;
}

/** True while the page is in browser full screen. */
export function useFullscreen(): boolean {
  const [fs, setFs] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  return fs;
}

interface WakeLockSentinelLike {
  release(): Promise<void>;
}
type WakeNavigator = Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };

/** Keep the phone screen on while `active`; the browser drops the lock when the tab hides, so take it again on return. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    const wl = (navigator as WakeNavigator).wakeLock;
    if (!active || !wl) return;
    let lock: WakeLockSentinelLike | null = null;
    let done = false;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      wl.request('screen')
        .then((l) => {
          if (done) void l.release().catch(() => undefined);
          else lock = l;
        })
        .catch(() => undefined);
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}

/** A key that stays down while the finger stays on it (Spasi for jumping, attacking…). */
export function HoldKey({ getRfb, keyName, label, className = 'game-btn' }: { getRfb: () => KeySink | null; keyName: string; label: string; className?: string }) {
  const held = useMemo(() => new HeldKeys(getRfb), [getRfb]);
  const [down, setDown] = useState(false);
  useEffect(() => {
    const release = () => {
      held.releaseAll();
      setDown(false);
    };
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('blur', release);
      held.releaseAll();
    };
  }, [held]);
  const press = (id: string) => held.down(id, [keyName]) && setDown(true);
  const release = (id: string) => {
    held.up(id);
    setDown(false);
  };
  return (
    <button
      type="button"
      className={`${className}${down ? ' held' : ''}`}
      data-key={keyName}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        press(`p${e.pointerId}`);
      }}
      onPointerUp={(e) => release(`p${e.pointerId}`)}
      onPointerCancel={(e) => release(`p${e.pointerId}`)}
      onLostPointerCapture={(e) => release(`p${e.pointerId}`)}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          press('kbd');
        }
      }}
      onKeyUp={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          release('kbd');
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}

/**
 * Phone in landscape: the game picture itself becomes the trackpad, and the
 * Klik Kiri / Klik Kanan buttons go into the side column.
 */
export function GamePad({
  stageRef,
  cursorRef,
  buttonsIn,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  cursorRef: RefObject<HTMLDivElement | null>;
  buttonsIn: HTMLElement | null;
}) {
  const { mouseRef, held, speed, cycleSpeed } = useRemoteMouse(stageRef, cursorRef);
  return (
    <>
      <TrackpadSurface mouseRef={mouseRef} speed={speed} onSpeed={cycleSpeed} className="game-pad" />
      {buttonsIn &&
        createPortal(
          <>
            <MouseButton name="right" label="Klik Kanan" held={Boolean(held & 2)} mouseRef={mouseRef} className="game-btn" />
            <MouseButton name="left" label="Klik Kiri" held={Boolean(held & 1)} mouseRef={mouseRef} className="game-btn game-btn-big" />
          </>,
          buttonsIn,
        )}
    </>
  );
}

export interface GameMenuProps {
  sessions: SessionInfo[];
  currentId: string;
  onSession: (id: string) => void;
  /** The shared viewer settings list (ViewerSettings). */
  children: ReactNode;
  onExit: () => void;
}

/** Everything that the hidden viewer bar used to hold. On phones it opens as a bottom sheet. */
export function GameMenu({ sessions, currentId, onSession, children, onExit }: GameMenuProps) {
  return (
    <div className="game-menu" aria-label="Menu mode game">
      <h2 className="game-menu-title">Menu mode game</h2>
      <div className="game-menu-label">Pindah sesi</div>
      <div className="game-menu-sessions">
        {sessions.map((s) => {
          const current = s.id === currentId;
          return (
            <button
              key={s.id}
              type="button"
              aria-current={current ? 'page' : undefined}
              className="game-menu-session"
              disabled={s.state !== 'RUNNING' && !current}
              title={s.state === 'RUNNING' ? s.label : `${s.label}: ${s.state === 'STARTING' ? 'memulai' : 'tidak berjalan'}`}
              onClick={() => !current && onSession(s.id)}
            >
              <span className="game-chip">{sessionInitials(s.id)}</span>
              <span className="game-menu-name">{s.label}</span>
              {current && <span className="game-menu-now">sekarang</span>}
            </button>
          );
        })}
      </div>
      {children}
      {IOS && !STANDALONE && (
        <p className="game-menu-tip">
          iPhone: Safari tidak punya layar penuh untuk halaman web. Ketuk <b>Bagikan</b>, lalu <b>Tambahkan ke Layar Utama</b>, dan buka dashboard dari ikon itu agar bar
          Safari hilang (login sekali lagi).
        </p>
      )}
      <button type="button" className="game-btn game-btn-exit" onClick={onExit}>
        Keluar dari mode game
      </button>
    </div>
  );
}

function loadHandle(): HandlePos {
  try {
    const raw = localStorage.getItem(HANDLE_KEY);
    return parseHandle(raw ? JSON.parse(raw) : null);
  } catch {
    return parseHandle(null);
  }
}

/**
 * Desktop: one faint round button over the game. Drag it to either side edge
 * (the spot is remembered), click it for the menu.
 */
export function GameHandle({ open, onToggle, alert, children }: { open: boolean; onToggle: () => void; alert: boolean; children?: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<HandlePos>(loadHandle);
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const start = useRef<{ x: number; y: number; left: number; top: number; id: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [{ W, H }, setSize] = useState({ W: 0, H: 0 });

  useEffect(() => {
    const area = ref.current?.parentElement;
    if (!area) return;
    const ro = new ResizeObserver(() => setSize({ W: area.clientWidth, H: area.clientHeight }));
    ro.observe(area);
    return () => ro.disconnect();
  }, []);

  const xy = drag ?? handleXY(pos, W, H);
  const menuTop = Math.max(8, Math.min(xy.top - 12, H - 560));
  const menuStyle = {
    top: menuTop,
    maxHeight: H - menuTop - 8,
    ...(pos.side === 'right' ? { right: W - xy.left + 8 } : { left: xy.left + 52 }),
  };

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`game-handle${open ? ' open' : ''}`}
        style={{ left: xy.left, top: xy.top }}
        aria-label="Menu kontrol"
        aria-expanded={open}
        title="Menu (seret untuk memindahkan)"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, y: e.clientY, left: xy.left, top: xy.top, id: e.pointerId, moved: false };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || s.id !== e.pointerId) return;
          const dx = e.clientX - s.x;
          const dy = e.clientY - s.y;
          if (!s.moved && isTap(dx, dy)) return;
          s.moved = true;
          setDrag({ left: s.left + dx, top: s.top + dy });
        }}
        onPointerUp={(e) => {
          const s = start.current;
          start.current = null;
          if (!s || s.id !== e.pointerId || !s.moved || !drag) return;
          dragged.current = true;
          const next = snapHandle(drag.left, drag.top, W, H);
          setPos(next);
          setDrag(null);
          try {
            localStorage.setItem(HANDLE_KEY, JSON.stringify(next));
          } catch {
            /* storage unavailable */
          }
        }}
        onPointerCancel={() => {
          start.current = null;
          setDrag(null);
        }}
        onClick={(e) => {
          // a drag ends with a click event too; only a tap or the keyboard opens the menu
          const wasDrag = dragged.current;
          dragged.current = false;
          if (wasDrag && e.detail !== 0) return;
          onToggle();
        }}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="5" r="1.6" />
          <circle cx="13" cy="5" r="1.6" />
          <circle cx="5" cy="13" r="1.6" />
          <circle cx="13" cy="13" r="1.6" />
          <circle cx="9" cy="9" r="1.6" />
        </svg>
        {alert && <span className="game-dot" aria-label="Koneksi terputus" />}
      </button>
      {open && (
        <div className="game-pop game-pop-anchored" style={menuStyle}>
          {children}
        </div>
      )}
    </>
  );
}

/** Connection state over the game, because the bar that normally shows it is hidden. */
export function GameConnCard({ conn, message, onReconnect, onExit }: { conn: string; message: string | null; onReconnect: () => void; onExit: () => void }) {
  if (conn === 'connected') return null;
  if (conn === 'connecting') return <div className="game-toast">Menghubungkan…</div>;
  return (
    <div className="game-card" role="alert">
      <b>Koneksi terputus</b>
      <span className="small muted">{message ?? 'Browser di server tetap berjalan.'}</span>
      <div className="game-card-row">
        <button type="button" className="btn btn-small btn-primary" onClick={onReconnect}>
          Sambungkan lagi
        </button>
        <button type="button" className="btn btn-small" onClick={onExit}>
          Keluar
        </button>
      </div>
    </div>
  );
}

/**
 * "Sentuh langsung": the finger is the mouse. Touching the game presses the
 * left button right there, dragging moves with the button held, lifting
 * releases it. Unlike noVNC's own touch handling there is no 50 px dead zone
 * before a drag starts, so the game's own on-screen trackpad / joystick
 * follows the finger. VNC carries a single pointer, so two fingers become
 * mouse input: pinch = wheel (zoom), two fingers up/down = wheel (scroll), one finger resting + the other dragged = pan (see multiTouch.ts).
 */
/** Mouse / wheel / key output for the Sentuh langsung gestures, on noVNC's canvas. */
function directTouch(stage: () => HTMLElement | null, getRfb: () => KeySink | null, getMode: () => PanMode): MultiTouchGestures {
  const held = new HeldKeys(getRfb);
  const arrows = new ArrowPan((k, down) => (down ? held.down(k, [k]) : held.up(k)));
  let panButton = 0;
  let panAt = { x: 0, y: 0 };
  const canvas = () => stage()?.querySelector('canvas') ?? null;
  const mouse = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number, button: number, buttons: number) => {
    // rotated landscape: noVNC reads the canvas box unrotated, so hand it the point in the same space
    const p = toView(x, y);
    canvas()?.dispatchEvent(new MouseEvent(type, { clientX: p.x, clientY: p.y, button, buttons, bubbles: true, cancelable: true, view: window }));
  };
  const g = new MultiTouchGestures({
    press: (x, y) => {
      mouse('mousemove', x, y, 0, 0);
      mouse('mousedown', x, y, 0, 1);
    },
    move: (x, y) => mouse('mousemove', x, y, 0, 1),
    release: (x, y) => mouse('mouseup', x, y, 0, 0),
    zoom: (steps, x, y) => {
      const p = toView(x, y);
      // noVNC sends one wheel click per 50 px; wheel up (negative) = zoom in
      canvas()?.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, deltaY: -steps * 50, deltaMode: 0, bubbles: true, cancelable: true }));
    },
    scroll: (steps, x, y) => {
      const p = toView(x, y);
      canvas()?.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, deltaY: steps * 50, deltaMode: 0, bubbles: true, cancelable: true }));
    },
    panStart: (x, y) => {
      const mode = getMode();
      if (mode === 'arrows') return;
      // browser button numbers: middle = 1 (buttons 4), right = 2 (buttons 2)
      panButton = mode === 'middle' ? 4 : 2;
      panAt = { x, y };
      mouse('mousemove', x, y, 0, 0);
      mouse('mousedown', x, y, mode === 'middle' ? 1 : 2, panButton);
    },
    panMove: (x, y, dx) => {
      panAt = { x, y };
      if (panButton) mouse('mousemove', x, y, 0, panButton);
      else arrows.move(dx);
    },
    panEnd: () => {
      arrows.end();
      held.releaseAll();
      if (panButton) mouse('mouseup', panAt.x, panAt.y, panButton === 4 ? 1 : 2, 0);
      panButton = 0;
    },
  });
  return g;
}

export function DirectTouchLayer({ stageRef, getRfb, panMode }: { stageRef: RefObject<HTMLDivElement | null>; getRfb: () => KeySink | null; panMode: PanMode }) {
  const modeRef = useRef(panMode);
  const gRef = useRef<MultiTouchGestures | null>(null);
  useEffect(() => {
    modeRef.current = panMode;
  }, [panMode]);

  useEffect(() => {
    const g = directTouch(() => stageRef.current, getRfb, () => modeRef.current);
    gRef.current = g;
    document.body.classList.add('trackpad-on');
    const off = () => g.reset();
    // iPhone Safari: a pinch must zoom the game, not the dashboard page
    const noPageZoom = (e: Event) => e.preventDefault();
    window.addEventListener('blur', off);
    document.addEventListener('gesturestart', noPageZoom);
    return () => {
      window.removeEventListener('blur', off);
      document.removeEventListener('gesturestart', noPageZoom);
      g.reset();
      gRef.current = null;
      document.body.classList.remove('trackpad-on');
    };
  }, [stageRef, getRfb]);

  return (
    <div
      className="game-direct"
      data-testid="direct-touch"
      aria-label="Sentuh langsung: sentuh dan geser di layar game, cubit untuk zoom, dua jari atas bawah untuk scroll, tahan satu jari dan geser jari lain untuk menggeser view"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        gRef.current?.down(e.pointerId, e.clientX, e.clientY);
      }}
      onPointerMove={(e) => gRef.current?.move(e.pointerId, e.clientX, e.clientY)}
      onPointerUp={(e) => gRef.current?.up(e.pointerId)}
      onPointerCancel={(e) => gRef.current?.cancel(e.pointerId)}
      onLostPointerCapture={(e) => gRef.current?.up(e.pointerId)}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

/** iPhone/iPad Safari: no full screen for web pages; "Tambahkan ke Layar Utama" opens the dashboard without Safari's bars. */
export const IOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
export const STANDALONE =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  (window.matchMedia?.('(display-mode: fullscreen), (display-mode: standalone)').matches ?? false);
