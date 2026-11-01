import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { keysymForChar, sessionInitials } from '../format';
import { usePageHidden, usePolling, useStoredState } from '../hooks';
import { useRouter } from '../router';
import { StatusBadge } from '../components/ui';
import { TrackpadPanel } from '../components/TrackpadPanel';
import { HotkeyBar } from '../components/HotkeyBar';
import { LivePreview, openRfb } from '../components/LivePreview';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

const XK_BACKSPACE = 0xff08;
const XK_RETURN = 0xff0d;
const TRACKPAD_KEY = 'msb.viewer.trackpad';
const COARSE_POINTER = window.matchMedia?.('(pointer: coarse)').matches ?? false;

/** Trackpad mode is remembered per device; phones/tablets start with it on. */
function initialTrackpad(): boolean {
  try {
    const v = localStorage.getItem(TRACKPAD_KEY);
    if (v === '1' || v === '0') return v === '1';
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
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
  const kbdRef = useRef<HTMLTextAreaElement>(null);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [message, setMessage] = useState<string | null>(null);
  const [scale, setScale] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [showText, setShowText] = useState(false);
  const [text, setText] = useState('');
  const [trackpad, setTrackpad] = useState(initialTrackpad);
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

  const sendText = useCallback((value: string) => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    for (const ch of value) {
      const sym = keysymForChar(ch);
      if (sym !== null) rfb.sendKey(sym, null);
    }
  }, []);

  // On-screen keyboard bridge for Android/iOS: a hidden textarea receives IME input.
  const onBeforeInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ev = e.nativeEvent as InputEvent;
    const rfb = rfbRef.current;
    if (!rfb) return;
    if (ev.inputType === 'deleteContentBackward') rfb.sendKey(XK_BACKSPACE, 'Backspace');
    else if (ev.inputType === 'insertLineBreak' || ev.inputType === 'insertParagraph') rfb.sendKey(XK_RETURN, 'Enter');
    else if (ev.data) sendText(ev.data);
    e.preventDefault();
  };

  const toggleTrackpad = () => {
    setTrackpad((on) => {
      try {
        localStorage.setItem(TRACKPAD_KEY, on ? '0' : '1');
      } catch {
        /* storage unavailable */
      }
      return !on;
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
            className={`btn btn-small${trackpad ? ' btn-primary' : ''}`}
            aria-pressed={trackpad}
            onClick={toggleTrackpad}
            title="Kontrol mouse lewat trackpad (untuk HP)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="2" y="2" width="12" height="9" rx="1.5" />
              <path d="M2 13.5h12" />
            </svg>
            Trackpad
          </button>
          <button type="button" className="btn btn-small" onClick={() => kbdRef.current?.focus()} title="Show on-screen keyboard">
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
            title="On-screen buttons for Esc, arrows, F-keys and shortcuts"
            onClick={() => setPrefs({ hotkeys: !prefs.hotkeys })}
          >
            Hotkeys
          </button>
          <button type="button" className="btn btn-small" onClick={() => setShowText((v) => !v)}>
            Send text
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
      {showText && (
        <form
          className="viewer-text"
          onSubmit={(e) => {
            e.preventDefault();
            sendText(text);
            setText('');
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Text to type into the remote browser" autoComplete="off" />
          <button type="submit" className="btn btn-small btn-primary">
            Type
          </button>
          <button type="button" className="btn btn-small" onClick={() => rfbRef.current?.sendKey(XK_RETURN, 'Enter')}>
            Enter
          </button>
        </form>
      )}
      {message && <div className={`alert ${conn === 'error' ? 'alert-error' : 'alert-warn'} viewer-msg`}>{message}</div>}
      <textarea
        ref={kbdRef}
        className="kbd-capture"
        aria-label="On-screen keyboard input"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onBeforeInput={onBeforeInput}
        onChange={(e) => (e.target.value = '')}
      />
      <div className="viewer-row">
      <div className={`viewer-body${trackpad ? ' with-trackpad' : ''}`}>
        <div ref={stageRef} className="viewer-stage">
          <div ref={screenRef} className="viewer-screen" data-testid="viewer-screen" />
          <div ref={cursorRef} className="tp-cursor" hidden aria-hidden="true">
            <svg width="18" height="24" viewBox="0 0 18 24">
              <path d="M1 1 L1 19 L6 14.5 L9.5 22.5 L13 21 L9.5 13.5 L16 13.5 Z" fill="#fff" stroke="#000" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
          </div>
        </div>
        {trackpad && conn === 'connected' && <TrackpadPanel key={`${id}-${attempt}`} stageRef={stageRef} cursorRef={cursorRef} />}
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
