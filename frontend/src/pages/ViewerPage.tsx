import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon, KeyboardIcon, Maximize2Icon, MoveIcon, PauseIcon, PlayIcon, RotateCwIcon, XIcon } from 'lucide-react';
import { usePageHidden, usePolling, useStoredState } from '../hooks';
import { useRouter } from '../router';
import { Dot, SessionId, STATE_META } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { TrackpadPanel } from '../components/TrackpadPanel';
import { HotkeyBar } from '../components/HotkeyBar';
import { KeyboardPanel } from '../components/KeyboardPanel';
import { LivePreview, openRfb } from '../components/LivePreview';
import { StreamStatsOverlay } from '../components/StreamStats';
import { DirectTouchLayer, GameConnCard, GameHandle, GameMenu, GamePad, HoldKey, IOS, STANDALONE, useFullscreen, useMedia, useWakeLock } from '../components/GameControls';
import { lockLandscape, patchRects, setRotatedRoot, unlockOrientation } from '../rotation';
import { loadGameControl, loadGameFlag, saveGameControl, saveGameFlag, type GameControl, type GameLayout } from '../gameMode';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';
const CONN_TEXT: Record<ConnState, string> = { connecting: 'Menghubungkan…', connected: 'Terhubung', disconnected: 'Terputus', error: 'Terputus' };
const CONN_DOT: Record<ConnState, string> = { connecting: 'bg-warn', connected: 'bg-ok', disconnected: 'bg-idle', error: 'bg-bad' };

type Panel = 'trackpad' | 'keyboard' | null;
/** noVNC JPEG quality (0-9) per choice: lower sends smaller frames, which arrive sooner over a slow or distant link. */
type Quality = 'high' | 'medium' | 'low';
const QUALITY_LEVEL: Record<Quality, number> = { high: 6, medium: 4, low: 2 };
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
  unlockOrientation();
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
  const [prefs, setPrefs] = useStoredState('msb.viewer', { rail: true, railOpen: true, railLive: false, hotkeys: COARSE_POINTER, stats: false, quality: 'high' as Quality });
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
        // rotated landscape (iPhone): noVNC must measure its screen and canvas unrotated
        patchRects(screenRef.current.firstElementChild, screenRef.current.querySelector('canvas'));
        rfb.scaleViewport = scale;
        rfb.clipViewport = !scale;
        rfb.dragViewport = false;
        rfb.resizeSession = false;
        rfb.focusOnClick = true;
        rfb.showDotCursor = true;
        rfb.qualityLevel = QUALITY_LEVEL[prefs.quality] ?? 6;
        rfb.compressionLevel = 2;
        rfb.background = '#0a0b0d';
        rfb.addEventListener('connect', () => {
          setConn('connected');
          rfb?.focus();
        });
        rfb.addEventListener('disconnect', (e) => {
          const clean = (e as CustomEvent<{ clean: boolean }>).detail?.clean;
          setConn(clean ? 'disconnected' : 'error');
          setMessage(clean ? 'Koneksi ditutup.' : 'Sesi mungkin berhenti, atau login dashboard sudah kedaluwarsa.');
        });
        rfb.addEventListener('securityfailure', () => {
          setConn('error');
          setMessage('Negosiasi keamanan VNC gagal.');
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

  // applied live: noVNC sends the new encoding list, the next frames use it
  useEffect(() => {
    if (rfbRef.current) rfbRef.current.qualityLevel = QUALITY_LEVEL[prefs.quality] ?? 6;
  }, [prefs.quality, conn]);

  /** Input segment: Mouse (no panel), Trackpad or Keyboard under the screen; remembered per device. */
  const choosePanel = (next: Panel) => {
    setPanel(next);
    try {
      localStorage.setItem(PANEL_KEY, next ?? 'none');
    } catch {
      /* storage unavailable */
    }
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
  const portraitPhone = !useMedia('(orientation: landscape)');
  // Landscape from a button, without the phone's auto-rotate: Android locks the screen, iPhone turns the view with CSS.
  const [wantLand, setWantLand] = useStoredState('msb.viewer.landscape', { on: false });
  const rotated = game && GAME_LAYOUT === 'touch' && wantLand.on && portraitPhone;
  const landscape = !portraitPhone || rotated;
  const rootRef = useRef<HTMLDivElement>(null);
  const wasFs = useRef(false);
  useWakeLock(game);

  const goLandscape = async () => {
    // Android Chrome: real lock (needs full screen); when refused, the CSS turn below takes over
    if (!IOS) await lockLandscape();
    setWantLand({ on: true });
  };
  const goPortrait = () => {
    setWantLand({ on: false });
    unlockOrientation();
  };

  useEffect(() => {
    setRotatedRoot(rotated ? rootRef.current : null);
    return () => setRotatedRoot(null);
  }, [rotated]);

  // After the phone turns (or the view is turned) some browsers report the new size late,
  // and iPhone Safari can keep the page scrolled or zoomed: fit the picture again once it settles.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const refit = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        window.scrollTo(0, 0);
        const rfb = rfbRef.current;
        if (!rfb) return;
        const fit = rfb.scaleViewport;
        rfb.scaleViewport = fit; // the setter measures the screen again
      }, 300);
    };
    refit();
    window.addEventListener('orientationchange', refit);
    window.visualViewport?.addEventListener('resize', refit);
    return () => {
      clearTimeout(t);
      window.removeEventListener('orientationchange', refit);
      window.visualViewport?.removeEventListener('resize', refit);
    };
  }, [rotated]);

  const enterGame = () => {
    saveGameFlag(true);
    setGame(true);
    setMenu(false);
    if (GAME_LAYOUT === 'touch' && wantLand.on && !IOS) void lockLandscape();
    else requestFs();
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
      orientation={
        touch
          ? {
              landscape,
              toggle: () => {
                setMenu(false);
                if (landscape) goPortrait();
                else void goLandscape();
              },
            }
          : undefined
      }
      stream={{ stats: prefs.stats, toggleStats: () => setPrefs({ stats: !prefs.stats }), quality: prefs.quality, onQuality: (q) => setPrefs({ quality: q }) }}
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
      {prefs.stats && <StreamStatsOverlay key={`${id}-${attempt}`} id={id} getRfb={getRfb} connected={conn === 'connected'} />}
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
          <Maximize2Icon aria-hidden="true" className="size-3.5" /> Ketuk untuk layar penuh lagi
        </button>
      )}
      {game && <GameConnCard conn={conn} message={message} onReconnect={reconnect} onExit={exitGame} />}
      {!game && lost && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/50 p-4">
          <div role="alert" className="flex max-w-[340px] flex-col items-center gap-2 rounded-xl border bg-card p-5 text-center">
            <strong>Koneksi ke viewer terputus</strong>
            <span className="text-[13px] text-muted-foreground">{message ?? 'Sesi mungkin berhenti, atau login dashboard sudah kedaluwarsa.'}</span>
            <div className="mt-1.5 flex flex-wrap justify-center gap-2">
              <Button onClick={reconnect}>Sambung ulang</Button>
              <Button variant="outline" onClick={() => navigate(`/sessions/${encodeURIComponent(id)}`)}>
                Ke detail sesi
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // One tree for both modes: the stage element (and the noVNC canvas inside it) must survive the switch.
  return (
    <div
      ref={rootRef}
      className={game ? `viewer viewer-game game-${GAME_LAYOUT}${sideCols ? ' game-landscape' : ''}${rotated ? ' viewer-rotated' : ''}` : 'viewer'}
      data-testid={game ? 'game-mode' : undefined}
    >
      {!game && (
        <header className="viewer-bar flex flex-wrap items-center gap-2.5 border-b bg-background px-3 py-2">
          <Button variant="ghost" onClick={() => navigate(`/sessions/${encodeURIComponent(id)}`)}>
            <ChevronLeftIcon data-icon="inline-start" />
            Detail sesi
          </Button>
          <Separator orientation="vertical" className="hidden sm:block" />
          <nav aria-label="Pindah sesi" className="flex flex-wrap gap-0.5">
            {all.map((s) => (
              <button
                key={s.id}
                type="button"
                className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-transparent px-2 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[current=page]:border-border aria-[current=page]:bg-card aria-[current=page]:text-foreground pointer-coarse:h-11"
                aria-current={s.id === id ? 'page' : undefined}
                disabled={s.state !== 'RUNNING' && s.id !== id}
                title={s.state === 'RUNNING' ? s.label : `${s.label}: ${STATE_META[s.state].label.toLowerCase()}`}
                onClick={() => s.id !== id && switchSession(s.id)}
              >
                <SessionId id={s.id} className="h-6 min-w-6 text-xs" />
                <span className={s.id === id ? 'hidden md:inline' : 'hidden 2xl:inline'}>{s.label}</span>
              </button>
            ))}
          </nav>
          <Badge className={`conn-${conn}`}>
            <Dot className={CONN_DOT[conn]} />
            {CONN_TEXT[conn]}
          </Badge>
          <span className="flex-1" />
          <div className="flex flex-wrap items-center gap-2">
            <span className="hidden text-xs text-muted-foreground 2xl:inline">Skala</span>
            <ToggleGroup type="single" value={scale ? 'fit' : 'one'} onValueChange={(v) => v && setScale(v === 'fit')} aria-label="Skala layar">
              <ToggleGroupItem value="fit">Pas layar</ToggleGroupItem>
              <ToggleGroupItem value="one">1:1</ToggleGroupItem>
            </ToggleGroup>
            <span className="hidden text-xs text-muted-foreground 2xl:inline">Input</span>
            <ToggleGroup type="single" value={panel ?? 'mouse'} onValueChange={(v) => v && choosePanel(v === 'mouse' ? null : (v as Panel))} aria-label="Panel input">
              <ToggleGroupItem value="mouse">Mouse</ToggleGroupItem>
              <ToggleGroupItem value="trackpad">Trackpad</ToggleGroupItem>
              <ToggleGroupItem value="keyboard">Keyboard</ToggleGroupItem>
            </ToggleGroup>
            <span className="hidden text-xs text-muted-foreground 2xl:inline">Kualitas</span>
            <ToggleGroup
              type="single"
              value={prefs.quality}
              onValueChange={(v) => v && setPrefs({ quality: v as Quality })}
              aria-label="Kualitas gambar stream"
              title="Kualitas lebih rendah = gambar lebih kecil, lebih lancar di koneksi lambat"
            >
              <ToggleGroupItem value="high">Tinggi</ToggleGroupItem>
              <ToggleGroupItem value="medium">Sedang</ToggleGroupItem>
              <ToggleGroupItem value="low">Hemat</ToggleGroupItem>
            </ToggleGroup>
            <Button variant="outline" aria-pressed={prefs.stats} title="FPS stream, ping, bandwidth dan CPU server di pojok layar" onClick={() => setPrefs({ stats: !prefs.stats })}>
              Statistik
            </Button>
            <Button variant="outline" aria-pressed={prefs.hotkeys} title="Tombol berlabel untuk kombinasi seperti Ctrl+V atau Alt+1, plus macro" onClick={() => setPrefs({ hotkeys: !prefs.hotkeys })}>
              Tombol pintas
            </Button>
            {wide && others.length > 0 && (
              <Button variant="outline" aria-pressed={prefs.rail} onClick={() => setPrefs({ rail: !prefs.rail })}>
                Sesi lain
              </Button>
            )}
            <Button onClick={enterGame} title="Hanya game di layar, kontrol kecil di tepi">
              <Maximize2Icon data-icon="inline-start" />
              Mode game
            </Button>
          </div>
        </header>
      )}
      <div className="viewer-row">
        {sideCols && (
          <div className="game-rail game-rail-left">
            <button type="button" className="game-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
              <EllipsisIcon aria-hidden="true" />
              {lost && <span className="game-dot" aria-label="Koneksi terputus" />}
            </button>
            {wantLand.on && (
              <button type="button" className="game-btn" aria-label="Kembali ke portrait" title="Kembali ke portrait" onClick={goPortrait}>
                <RotateCwIcon aria-hidden="true" className="-scale-x-100" />
              </button>
            )}
            <button type="button" className="game-btn" aria-pressed={pins} onClick={() => setPins((v) => !v)}>
              Pintas
            </button>
            <button type="button" className="game-btn" aria-pressed={ctl === 'keyboard'} aria-label="Keyboard" onClick={() => chooseCtl('keyboard')}>
              <KeyboardIcon aria-hidden="true" />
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
                  <EllipsisIcon aria-hidden="true" />
              {lost && <span className="game-dot" aria-label="Koneksi terputus" />}
                </button>
                <button type="button" className="game-btn game-btn-sq" aria-label="Landscape" title="Putar ke landscape (tanpa auto-rotate HP)" onClick={() => void goLandscape()}>
                  <RotateCwIcon aria-hidden="true" />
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
                    Ketuk tombol putar (di samping Menu) untuk layar game landscape yang lebih besar, tanpa menyalakan auto-rotate HP.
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
                  <button type="button" className="game-btn" aria-pressed={ctl === 'keyboard'} onClick={() => chooseCtl('keyboard')}>
                    Keyboard
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        {sideCols && (
          <div className="game-rail game-rail-right">
            <button type="button" className="game-btn" aria-pressed={ctl === 'trackpad'} title="Layar game jadi trackpad (kursor + Klik Kiri/Kanan)" onClick={() => chooseCtl('trackpad')}>
              <MoveIcon aria-hidden="true" />
              Pad
            </button>
            <div ref={setRightCol} className="game-col-mouse" />
            <HoldKey getRfb={getRfb} keyName="Space" label="Spasi" className="game-btn game-btn-big" />
          </div>
        )}
        {!game && showRail && !prefs.railOpen && (
          <aside aria-label="Sesi lain yang berjalan, dilipat" className="flex w-[52px] flex-none flex-col items-center gap-2.5 border-l bg-background py-2.5">
            <Button variant="ghost" size="icon" aria-expanded={false} aria-label="Buka panel sesi lain" title="Buka panel sesi lain" onClick={() => setPrefs({ railOpen: true })}>
              <ChevronLeftIcon />
            </Button>
            {others.map((s) => (
              <button
                key={s.id}
                type="button"
                className="relative cursor-pointer rounded-md"
                aria-label={`Pindah ke ${s.label}`}
                title={`Pindah ke ${s.label} (berjalan)`}
                onClick={() => switchSession(s.id)}
              >
                <SessionId id={s.id} className="h-8 min-w-8" />
                <Dot className="absolute -right-0.5 -top-0.5 bg-ok shadow-[0_0_0_2px_var(--background)]" />
              </button>
            ))}
          </aside>
        )}
        {!game && showRail && prefs.railOpen && (
          <aside aria-label="Sesi lain yang berjalan" className="flex w-[280px] flex-none flex-col gap-3 overflow-y-auto border-l bg-background p-3">
            <div className="flex items-center gap-2">
              <h2 className="m-0 flex-1 text-[13px] font-semibold">Sesi lain</h2>
              <Button variant="outline" size="sm" aria-pressed={prefs.railLive} onClick={() => setPrefs({ railLive: !prefs.railLive })}>
                {prefs.railLive ? <PauseIcon data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                {prefs.railLive ? 'Jeda pratinjau' : 'Pratinjau langsung'}
              </Button>
              <Button variant="ghost" size="icon-sm" aria-expanded={true} aria-label="Lipat panel sesi lain" title="Lipat panel sesi lain" onClick={() => setPrefs({ railOpen: false })}>
                <ChevronRightIcon />
              </Button>
            </div>
            {others.map((s) => (
              <div key={s.id} className="flex flex-col gap-2 rounded-lg border bg-card p-2">
                <button
                  type="button"
                  className="flex cursor-pointer items-center gap-2 rounded-md text-left font-medium hover:text-primary"
                  title={`Pindah ke ${s.label}`}
                  onClick={() => switchSession(s.id)}
                >
                  <SessionId id={s.id} />
                  <span className="flex-1 truncate">{s.label}</span>
                  <Dot className="bg-ok" />
                </button>
                <div className="relative aspect-video overflow-hidden rounded-md bg-screen">
                  {railStreams ? (
                    <LivePreview id={s.id} quality="low" />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-xs text-muted-foreground">Pratinjau dijeda. Browser tetap berjalan.</span>
                  )}
                </div>
              </div>
            ))}
            <p className="m-0 text-xs text-muted-foreground">Klik untuk pindah. Sesi yang tidak berjalan tidak tampil di sini.</p>
          </aside>
        )}
      </div>
      {!game && prefs.hotkeys && hotkeys(false)}
      {game && touch && menu && (
        <div className="game-backdrop" onClick={(e) => e.target === e.currentTarget && setMenu(false)}>
          <div className="game-pop" role="dialog" aria-modal="true" aria-label="Menu mode game">
            <button type="button" className="game-btn game-sheet-close" aria-label="Tutup menu" onClick={() => setMenu(false)}>
              <XIcon aria-hidden="true" className="size-4" />
            </button>
            {menuEl}
          </div>
        </div>
      )}
    </div>
  );
}
