import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { keysymForChar } from '../format';
import { usePolling } from '../hooks';
import { useRouter } from '../router';
import { StatusBadge } from '../components/ui';
import { TrackpadPanel } from '../components/TrackpadPanel';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

const XK_BACKSPACE = 0xff08;
const XK_RETURN = 0xff0d;
const TRACKPAD_KEY = 'msb.viewer.trackpad';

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
  const switchable = (sessions.data?.sessions ?? []).filter((s) => s.state === 'RUNNING');

  useEffect(() => {
    let cancelled = false;
    let rfb: RFB | null = null;
    (async () => {
      try {
        const t = await api.viewerToken(id);
        if (cancelled || !screenRef.current) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        rfb = new RFB(screenRef.current, `${proto}//${window.location.host}${t.path}`, { shared: true });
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
        <label className="viewer-select">
          <span className="sr-only">Session</span>
          <select value={id} onChange={(e) => navigate(`/viewer/${encodeURIComponent(e.target.value)}`)}>
            {!switchable.some((s) => s.id === id) && <option value={id}>{id}</option>}
            {switchable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({s.id})
              </option>
            ))}
          </select>
        </label>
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
            🖱 Trackpad
          </button>
          <button type="button" className="btn btn-small" onClick={() => kbdRef.current?.focus()} title="Show on-screen keyboard">
            ⌨ Keyboard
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
    </div>
  );
}
