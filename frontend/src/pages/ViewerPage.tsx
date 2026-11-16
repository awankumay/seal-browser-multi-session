import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { sessionInitials } from '../format';
import { usePageHidden, usePolling, useStoredState } from '../hooks';
import { useRouter } from '../router';
import { StatusBadge } from '../components/ui';
import { TrackpadPanel } from '../components/TrackpadPanel';
import { HotkeyBar } from '../components/HotkeyBar';
import { KeyboardPanel } from '../components/KeyboardPanel';
import { LivePreview, openRfb } from '../components/LivePreview';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

type Panel = 'trackpad' | 'keyboard' | null;
const PANEL_KEY = 'msb.viewer.panel';
const OLD_TRACKPAD_KEY = 'msb.viewer.trackpad';
const COARSE_POINTER = window.matchMedia?.('(pointer: coarse)').matches ?? false;

/** The panel under the screen is remembered per device; phones/tablets start with the trackpad. */
function initialPanel(): Panel {
  try {
    const v = localStorage.getItem(PANEL_KEY);
    if (v === 'trackpad' || v === 'keyboard' || v === 'none') return v === 'none' ? null : v;
    const old = localStorage.getItem(OLD_TRACKPAD_KEY);
    if (old === '1' || old === '0') return old === '1' ? 'trackpad' : null;
  } catch {
    /* storage unavailable */
  }
  return COARSE_POINTER ? 'trackpad' : null;
}

/**
 * Interactive remote view of one session's private X display (noVNC).
 * Each connection uses a fresh single-use ticket bound to this login.
 */
export function ViewerPage({ id }: { id: string }) {
  const screenRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [message, setMessage] = useState<string | null>(null);
  const [scale, setScale] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const { navigate } = useRouter();
  const sessions = usePolling(() => api.sessions(), 5000);
  const current: SessionInfo | undefined = sessions.data?.sessions.find((s) => s.id === id);
  const all = sessions.data?.sessions ?? [];
  const others = all.filter((s) => s.id !== id && s.state === 'RUNNING' && s.viewerAvailable);
  // rail previews start paused: while one session is being played, the others rarely need a live stream
  const [prefs, setPrefs] = useStoredState('msb.viewer', { rail: true, railLive: false, hotkeys: COARSE_POINTER });
  const getRfb = useCallback(() => rfbRef.current, []);
  const pageHidden = usePageHidden();
  const railStreams = prefs.railLive && !pageHidden;
  // ponytail: width read once per render, no resize listener; rail streams only start on wide screens
  const wide = window.matchMedia?.('(min-width: 901px)').matches ?? true;
  const showRail = prefs.rail && wide && others.length > 0;

  useEffect(() => {
    let cancelled = false;
    let rfb: RFB | null = null;
    (async () => {
      try {
        if (!screenRef.current) return;
        rfb = await openRfb(screenRef.current, id, () => cancelled);
        if (!rfb) return;
        rfb.scaleViewport = scale;
        rfb.clipViewport = !scale;
        rfb.dragViewport = false;
        rfb.resizeSession = false;
        rfb.focusOnClick = true;
        rfb.showDotCursor = true;
        rfb.qualityLevel = 6;
        rfb.compressionLevel = 2;
        rfb.background = '#0b0f17';
        rfb.addEventListener('connect', () => {
          setConn('connected');
          rfb?.focus();
        });
        rfb.addEventListener('disconnect', (e) => {
          const clean = (e as CustomEvent<{ clean: boolean }>).detail?.clean;
          setConn(clean ? 'disconnected' : 'error');
          setMessage(clean ? 'Disconnected.' : 'Connection lost. The session may have stopped or your login expired.');
        });
        rfb.addEventListener('securityfailure', () => {
          setConn('error');
          setMessage('VNC security negotiation failed.');
        });
        rfbRef.current = rfb;
      } catch (e) {
        if (!cancelled) {
          setConn('error');
          setMessage((e as Error).message);
        }
      }
    })();
    return () => {
      cancelled = true;
      rfbRef.current = null;
      try {
        rfb?.disconnect();
      } catch {
        /* already closed */
      }
    };
    // scale is applied live below; reconnect only on id/attempt change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, attempt]);

  useEffect(() => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    rfb.scaleViewport = scale;
    rfb.clipViewport = !scale;
    rfb.dragViewport = !scale;
  }, [scale, conn]);

  /** Toolbar buttons: tap a panel to show it, tap it again to hide it. */
  const togglePanel = (p: Exclude<Panel, null>) => {
    setPanel((cur) => {
      const next = cur === p ? null : p;
      try {
        localStorage.setItem(PANEL_KEY, next ?? 'none');
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  };

  const fullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => undefined);
  };

  return (
    <div className="viewer">
      <div className="viewer-bar">
        <button type="button" className="btn btn-small" onClick={() => navigate(`/sessions/${encodeURIComponent(id)}`)}>
          ← Back
        </button>
        <nav className="viewer-tabs" aria-label="Sessions">
          {all.map((s) => (
            <button
              key={s.id}
              type="button"
              className="viewer-tab"
              aria-current={s.id === id ? 'page' : undefined}
              disabled={s.state !== 'RUNNING' && s.id !== id}
              title={s.state === 'RUNNING' ? s.label : `${s.label} is ${s.state.toLowerCase()}`}
              onClick={() => s.id !== id && navigate(`/viewer/${encodeURIComponent(s.id)}`)}
            >
              <span className="tile-id-sm">{sessionInitials(s.id)}</span>
              <span className="hide-sm">{s.label}</span>
            </button>
          ))}
        </nav>
        {current && <StatusBadge state={current.state} />}
        <span className={`conn conn-${conn}`}>{conn}</span>
        <div className="viewer-tools">
          <button
            type="button"
            className={`btn btn-small${panel === 'trackpad' ? ' btn-primary' : ''}`}
            aria-pressed={panel === 'trackpad'}
            onClick={() => togglePanel('trackpad')}
            title="Kontrol mouse lewat trackpad (untuk HP)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="2" y="2" width="12" height="9" rx="1.5" />
              <path d="M2 13.5h12" />
            </svg>
            Trackpad
          </button>
          <button
            type="button"
            className={`btn btn-small${panel === 'keyboard' ? ' btn-primary' : ''}`}
            aria-pressed={panel === 'keyboard'}
            onClick={() => togglePanel('keyboard')}
            title="Keyboard di layar: Spasi, tahan tombol, Ctrl/Alt/Shift"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="1.5" y="4" width="13" height="8" rx="1" />
              <path d="M4 7h1M7 7h1M10 7h1M5 9.5h6" />
            </svg>
            Keyboard
          </button>
          <button
            type="button"
            className={`btn btn-small${prefs.hotkeys ? ' btn-primary' : ''}`}
            aria-pressed={prefs.hotkeys}
            title="Tombol berlabel untuk kombinasi seperti Ctrl+V atau Alt+1"
            onClick={() => setPrefs({ hotkeys: !prefs.hotkeys })}
          >
            Tombol Pintas
          </button>
          <button type="button" className="btn btn-small" onClick={() => setScale((v) => !v)}>
            {scale ? '1:1' : 'Fit'}
          </button>
          <button type="button" className="btn btn-small hide-sm" onClick={fullscreen}>
            Fullscreen
          </button>
          {wide && others.length > 0 && (
            <button type="button" className="btn btn-small" aria-pressed={prefs.rail} onClick={() => setPrefs({ rail: !prefs.rail })}>
              Other sessions
            </button>
          )}
          {conn !== 'connected' && conn !== 'connecting' && (
            <button type="button" className="btn btn-small btn-primary" onClick={() => {
                setConn('connecting');
                setMessage(null);
                setAttempt((a) => a + 1);
              }}>
              Reconnect
            </button>
          )}
        </div>
      </div>
      {message && <div className={`alert ${conn === 'error' ? 'alert-error' : 'alert-warn'} viewer-msg`}>{message}</div>}
      <div className="viewer-row">
      <div className={`viewer-body${panel ? ' with-panel' : ''}`}>
        <div ref={stageRef} className="viewer-stage">
          <div ref={screenRef} className="viewer-screen" data-testid="viewer-screen" />
          <div ref={cursorRef} className="tp-cursor" hidden aria-hidden="true">
            <svg width="18" height="24" viewBox="0 0 18 24">
              <path d="M1 1 L1 19 L6 14.5 L9.5 22.5 L13 21 L9.5 13.5 L16 13.5 Z" fill="#fff" stroke="#000" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
          </div>
        </div>
        {panel === 'trackpad' && conn === 'connected' && <TrackpadPanel key={`${id}-${attempt}`} stageRef={stageRef} cursorRef={cursorRef} />}
        {panel === 'keyboard' && conn === 'connected' && <KeyboardPanel key={`${id}-${attempt}`} getRfb={getRfb} />}
      </div>
      {showRail && (
        <aside className="viewer-rail" aria-label="Other running sessions">
          <div className="rail-head">
            <h2 className="muted small">Other sessions</h2>
            <button type="button" className="btn btn-small" aria-pressed={!prefs.railLive} onClick={() => setPrefs({ railLive: !prefs.railLive })}>
              {prefs.railLive ? '⏸ Pause previews' : '▶ Live previews'}
            </button>
          </div>
          {others.map((s) => (
            <div key={s.id} className="rail-item">
              <button type="button" className="rail-item-head" onClick={() => navigate(`/viewer/${encodeURIComponent(s.id)}`)}>
                <span className="tile-id-sm">{sessionInitials(s.id)}</span>
                <span className="truncate">Switch to {s.label}</span>
              </button>
              {railStreams ? (
                <LivePreview id={s.id} quality="low" />
              ) : (
                <div className="rail-paused">Preview paused. The browser keeps running.</div>
              )}
            </div>
          ))}
        </aside>
      )}
      </div>
      {prefs.hotkeys && <HotkeyBar getRfb={getRfb} sessionLabel={current?.label ?? id} disabled={conn !== 'connected'} />}
    </div>
  );
}
