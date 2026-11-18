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
import { DirectTouchLayer, GameConnCard, GameHandle, GameMenu, GamePad, HoldKey, IOS, STANDALONE, useFullscreen, useMedia, useWakeLock } from '../components/GameControls';
import { loadGameControl, loadGameFlag, saveGameControl, saveGameFlag, type GameControl, type GameLayout } from '../gameMode';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

type Panel = 'trackpad' | 'keyboard' | null;
const PANEL_KEY = 'msb.viewer.panel';
const OLD_TRACKPAD_KEY = 'msb.viewer.trackpad';
const COARSE_POINTER = window.matchMedia?.('(pointer: coarse)').matches ?? false;
const GAME_LAYOUT: GameLayout = COARSE_POINTER ? 'touch' : 'desk';
const FS_SUPPORTED = typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;

type KeyboardLockNavigator = Navigator & { keyboard?: { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void } };

/** Leave browser full screen and forget game mode for this tab; `popHistory` drops the Back-button entry. */
function leaveGame(popHistory: boolean) {
  saveGameFlag(false);
  (navigator as KeyboardLockNavigator).keyboard?.unlock?.();
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  if (popHistory && (window.history.state as { msbGame?: boolean } | null)?.msbGame) window.history.back();
}

function requestFs() {
  if (!FS_SUPPORTED || document.fullscreenElement) return;
  void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
}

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

  // ---- full-screen game mode: only the game, small controls around it ----
  const [game, setGame] = useState(loadGameFlag);
  const [menu, setMenu] = useState(false);
  const [pins, setPins] = useState(false);
  const [rightCol, setRightCol] = useState<HTMLDivElement | null>(null);
  const [fsHint, setFsHint] = useState(false);
  // phones: how a finger on the game acts (direct touch by default; trackpad / keyboard on request)
  const [ctl, setCtl] = useState<GameControl>(loadGameControl);
  const [iosHint, setIosHint] = useState(false);
  const isFs = useFullscreen();
  const landscape = useMedia('(orientation: landscape)');
  const wasFs = useRef(false);
  useWakeLock(game);

  const enterGame = () => {
    saveGameFlag(true);
    setGame(true);
    setMenu(false);
    requestFs();
    if (IOS && !STANDALONE) {
      setIosHint(true);
      setTimeout(() => setIosHint(false), 8000);
    }
  };
  const exitGame = () => {
    leaveGame(true);
    setGame(false);
    setMenu(false);
  };

  // Back button / back gesture leaves game mode instead of the viewer.
  useEffect(() => {
    if (!game) return;
    if (!(window.history.state as { msbGame?: boolean } | null)?.msbGame) window.history.pushState({ msbGame: true }, '');
    const onPop = () => {
      if ((window.history.state as { msbGame?: boolean } | null)?.msbGame) return;
      leaveGame(false);
      setGame(false);
      setMenu(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [game]);

  // Desktop: Esc reaches the game (hold Esc to leave full screen, Chrome/Edge) and
  // leaving browser full screen leaves game mode. Phones stay in game mode and offer to go back.
  useEffect(() => {
    if (!game) return;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      if (document.fullscreenElement) {
        wasFs.current = true;
        setFsHint(false);
        if (GAME_LAYOUT === 'desk') void (navigator as KeyboardLockNavigator).keyboard?.lock?.(['Escape'])?.catch(() => undefined);
        return;
      }
      if (!wasFs.current) return;
      wasFs.current = false;
      if (GAME_LAYOUT === 'desk') {
        leaveGame(true);
        setGame(false);
        setMenu(false);
        return;
      }
      setFsHint(true);
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => setFsHint(false), 6000);
    };
    wasFs.current = !!document.fullscreenElement;
    if (wasFs.current) sync();
    document.addEventListener('fullscreenchange', sync);
    return () => {
      clearTimeout(hintTimer);
      document.removeEventListener('fullscreenchange', sync);
    };
  }, [game]);

  const switchSession = (sid: string) => navigate(`/viewer/${encodeURIComponent(sid)}`, { replace: game });
  const touch = GAME_LAYOUT === 'touch';
  const sideCols = game && touch && landscape;
  const chooseCtl = (c: GameControl) => {
    const next = ctl === c && c !== 'direct' ? 'direct' : c;
    setCtl(next);
    saveGameControl(next);
  };
  const menuEl = (
    <GameMenu
      sessions={all.length ? all : current ? [current] : []}
      currentId={id}
      onSession={(sid) => {
        setMenu(false);
        switchSession(sid);
      }}
      scale={scale}
      onScale={() => setScale((v) => !v)}
      pins={touch && !landscape ? undefined : { on: pins, toggle: () => setPins((v) => !v) }}
      fullscreen={{ supported: FS_SUPPORTED, on: isFs, enter: requestFs }}
      onExit={exitGame}
    />
  );
  const reconnect = () => {
    setConn('connecting');
    setMessage(null);
    setAttempt((a) => a + 1);
  };
  const lost = conn !== 'connected' && conn !== 'connecting';
  const hotkeys = (compact: boolean) => <HotkeyBar getRfb={getRfb} sessionLabel={current?.label ?? id} disabled={conn !== 'connected'} compact={compact} />;

  const stage = (
    <div ref={stageRef} className="viewer-stage">
      <div ref={screenRef} className="viewer-screen" data-testid="viewer-screen" />
      <div ref={cursorRef} className="tp-cursor" hidden aria-hidden="true">
        <svg width="18" height="24" viewBox="0 0 18 24">
          <path d="M1 1 L1 19 L6 14.5 L9.5 22.5 L13 21 L9.5 13.5 L16 13.5 Z" fill="#fff" stroke="#000" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      </div>
      {game && sideCols && ctl === 'trackpad' && conn === 'connected' && (
        <GamePad key={`${id}-${attempt}`} stageRef={stageRef} cursorRef={cursorRef} buttonsIn={rightCol} />
      )}
      {game && touch && ctl !== 'trackpad' && conn === 'connected' && <DirectTouchLayer stageRef={stageRef} />}
      {game && !touch && (
        <GameHandle open={menu} onToggle={() => setMenu((v) => !v)} alert={lost}>
          {menuEl}
        </GameHandle>
      )}
      {game && (pins || (sideCols && ctl === 'keyboard')) && (!touch || landscape) && (
        <div className="game-float">
          {sideCols && ctl === 'keyboard' && conn === 'connected' && <KeyboardPanel key={`${id}-${attempt}`} getRfb={getRfb} />}
          {pins && hotkeys(true)}
        </div>
      )}
      {game && iosHint && !fsHint && (
        <button type="button" className="game-toast game-toast-btn" onClick={() => setMenu(true)}>
          iPhone: layar penuh lewat “Tambahkan ke Layar Utama” (ketuk)
        </button>
      )}
      {game && fsHint && (
        <button type="button" className="game-toast game-toast-btn" onClick={requestFs}>
          ⛶ Ketuk untuk layar penuh lagi
        </button>
      )}
      {game && <GameConnCard conn={conn} message={message} onReconnect={reconnect} onExit={exitGame} />}
    </div>
  );

  // One tree for both modes: the stage element (and the noVNC canvas inside it) must survive the switch.
  return (
    <div
      className={game ? `viewer viewer-game game-${GAME_LAYOUT}${sideCols ? ' game-landscape' : ''}` : 'viewer'}
      data-testid={game ? 'game-mode' : undefined}
    >
      {!game && (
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
                onClick={() => s.id !== id && switchSession(s.id)}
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
            <button type="button" className="btn btn-small" onClick={enterGame} title="Hanya game di layar, tanpa menu">
              ⛶ Layar Penuh
            </button>
            {wide && others.length > 0 && (
              <button type="button" className="btn btn-small" aria-pressed={prefs.rail} onClick={() => setPrefs({ rail: !prefs.rail })}>
                Other sessions
              </button>
            )}
            {lost && (
              <button type="button" className="btn btn-small btn-primary" onClick={reconnect}>
                Reconnect
              </button>
            )}
          </div>
        </div>
      )}
      {!game && message && <div className={`alert ${conn === 'error' ? 'alert-error' : 'alert-warn'} viewer-msg`}>{message}</div>}
      <div className="viewer-row">
        {sideCols && (
          <div className="game-rail game-rail-left">
            <button type="button" className="game-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
              ⋯{lost && <span className="game-dot" aria-label="Koneksi terputus" />}
            </button>
            <button type="button" className="game-btn" aria-pressed={pins} onClick={() => setPins((v) => !v)}>
              Pintas
            </button>
            <button type="button" className="game-btn" aria-pressed={ctl === 'keyboard'} aria-label="Keyboard" onClick={() => chooseCtl('keyboard')}>
              ⌨
            </button>
          </div>
        )}
        <div className={`viewer-body${!game && panel ? ' with-panel' : ''}`}>
          {stage}
          {!game && panel === 'trackpad' && conn === 'connected' && <TrackpadPanel key={`${id}-${attempt}`} stageRef={stageRef} cursorRef={cursorRef} />}
          {!game && panel === 'keyboard' && conn === 'connected' && <KeyboardPanel key={`${id}-${attempt}`} getRfb={getRfb} />}
          {game && touch && !landscape && (
            <div className="game-dock">
              <div className="game-dock-row">
                <button type="button" className="game-btn game-btn-sq" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
                  ⋯{lost && <span className="game-dot" aria-label="Koneksi terputus" />}
                </button>
                {hotkeys(true)}
              </div>
              <div className="game-dock-panel">
                {conn === 'connected' && ctl === 'keyboard' && <KeyboardPanel key={`${id}-${attempt}`} getRfb={getRfb} />}
                {conn === 'connected' && ctl === 'trackpad' && <TrackpadPanel key={`${id}-${attempt}`} stageRef={stageRef} cursorRef={cursorRef} />}
                {ctl === 'direct' && (
                  <p className="game-dock-hint">
                    <b>Sentuh langsung:</b> sentuh dan geser di layar game, seperti main di HP. Kontrol sentuh bawaan game ikut jari Anda.
                    <br />
                    Putar HP ke lanskap untuk layar game yang lebih besar.
                  </p>
                )}
              </div>
              <div className="game-dock-row">
                <HoldKey getRfb={getRfb} keyName="Space" label="Spasi" className="game-btn game-btn-wide" />
                <div className="game-seg" role="group" aria-label="Kontrol">
                  <button type="button" className="game-btn" aria-pressed={ctl === 'direct'} onClick={() => chooseCtl('direct')}>
                    Sentuh
                  </button>
                  <button type="button" className="game-btn" aria-pressed={ctl === 'trackpad'} onClick={() => chooseCtl('trackpad')}>
                    Trackpad
                  </button>
                  <button type="button" className="game-btn" aria-pressed={ctl === 'keyboard'} aria-label="Keyboard" onClick={() => chooseCtl('keyboard')}>
                    ⌨
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        {sideCols && (
          <div className="game-rail game-rail-right">
            <button type="button" className="game-btn" aria-pressed={ctl === 'trackpad'} title="Layar game jadi trackpad (kursor + Klik Kiri/Kanan)" onClick={() => chooseCtl('trackpad')}>
              ✥ Pad
            </button>
            <div ref={setRightCol} className="game-col-mouse" />
            <HoldKey getRfb={getRfb} keyName="Space" label="Spasi" className="game-btn game-btn-big" />
          </div>
        )}
        {!game && showRail && (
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
                {railStreams ? <LivePreview id={s.id} quality="low" /> : <div className="rail-paused">Preview paused. The browser keeps running.</div>}
              </div>
            ))}
          </aside>
        )}
      </div>
      {!game && prefs.hotkeys && hotkeys(false)}
      {game && touch && menu && (
        <div className="game-backdrop" onClick={(e) => e.target === e.currentTarget && setMenu(false)}>
          <div className="game-pop">{menuEl}</div>
        </div>
      )}
    </div>
  );
}
