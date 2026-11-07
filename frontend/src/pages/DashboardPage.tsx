import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { SESSION_ID_PATTERN, type BrowserKind, type BrowserMode, type SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { formatBytes, formatDuration, gpuRenderingLabel, primaryGpu, sessionInitials } from '../format';
import { useAway, usePolling, useStoredState } from '../hooks';
import { previewPauseReason, toggleTile, type PauseReason, type TileOverride } from '../previewPause';
import { Link } from '../router';
import { SessionActions } from '../components/SessionActions';
import { BulkActions } from '../components/BulkActions';
import { LivePreview, type PreviewQuality } from '../components/LivePreview';
import { BrowserChip, BrowserModeField, BrowserPicker, ErrorBox, Meter, Spinner, StatusBadge, useToast } from '../components/ui';

export function DashboardPage() {
  const sessions = usePolling(() => api.sessions(), 3000);
  const resources = usePolling(() => api.resources(), 5000);
  const list = sessions.data?.sessions ?? [];
  const max = sessions.data?.max ?? 0;
  const r = resources.data;
  const gpu = r ? primaryGpu(r.gpu) : null;
  const [prefs, setPrefs] = useStoredState('msb.monitor', {
    layout: 'grid',
    focus: '',
    paused: false,
    quality: 'low' as PreviewQuality,
    tiles: {} as Record<string, TileOverride>,
    autoPause: true,
    sidePreviews: 'pause' as 'pause' | 'live',
  });
  const focusId = list.some((s) => s.id === prefs.focus) ? prefs.focus : list[0]?.id;
  const [streaming, setStreaming] = useState<Record<string, boolean>>({});
  const onStreaming = useCallback((id: string, on: boolean) => setStreaming((m) => (m[id] === on ? m : { ...m, [id]: on })), []);
  const running = list.filter((s) => s.state === 'RUNNING' && s.viewerAvailable);
  const streamCount = running.filter((s) => streaming[s.id]).length;
  // "Pause all"/"Resume all" is a reset: it drops the per-tile choices so every tile follows it
  const setAll = (paused: boolean) => setPrefs({ paused, tiles: {} });
  const [picked, setPicked] = useState<string[]>([]);
  const selected = picked.filter((id) => list.some((s) => s.id === id));
  const togglePick = (id: string, on: boolean) => setPicked((p) => (on ? [...p.filter((x) => x !== id), id] : p.filter((x) => x !== id)));

  return (
    <>
      <div className="page-head">
        <h1>Sessions</h1>
        <span className="muted">
          {list.filter((s) => s.state === 'RUNNING').length} running · {list.length}/{max || '–'} configured
        </span>
      </div>

      {r && (
        <section className="card resource-strip">
          <Meter label="CPU" percent={r.cpuPercent} />
          <Meter label={`Memory (${formatBytes(r.memory.totalBytes - r.memory.availableBytes)} / ${formatBytes(r.memory.totalBytes)})`} percent={r.memory.usedPercent} />
          {gpu?.busyPercent != null ? (
            <Meter label={`GPU · WebGL ${gpuRenderingLabel(r.gpu)}`} percent={gpu.busyPercent} />
          ) : (
            <div className="meter">
              <div className="meter-label">
                <span>GPU</span>
                <span>{gpu ? gpu.name : 'none'}</span>
              </div>
              <span className="small">WebGL: {gpuRenderingLabel(r.gpu)}</span>
            </div>
          )}
          {r.warnings.length > 0 && (
            <div className="alert alert-warn">
              {r.warnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
          )}
        </section>
      )}

      {sessions.loading && !sessions.data && <Spinner />}
      {sessions.error && <ErrorBox error={sessions.error} onRetry={() => void sessions.refresh()} />}

      {sessions.data && list.length === 0 && (
        <div className="card empty">
          <h2>No sessions yet</h2>
          <p className="muted">Create a session below. Each session gets its own browser profile, so logins and cookies never mix.</p>
        </div>
      )}

      {list.length > 0 && (
        <div className="wall-tools">
          <div className="seg" role="group" aria-label="Layout">
            <button type="button" aria-pressed={prefs.layout === 'grid'} onClick={() => setPrefs({ layout: 'grid' })}>
              Grid
            </button>
            <button type="button" aria-pressed={prefs.layout === 'focus'} onClick={() => setPrefs({ layout: 'focus' })}>
              Focus
            </button>
          </div>
          <label className="inline-field">
            Preview quality
            <select value={prefs.quality} onChange={(e) => setPrefs({ quality: e.target.value as PreviewQuality })}>
              <option value="low">Low (saves bandwidth)</option>
              <option value="medium">Medium</option>
            </select>
          </label>
          {prefs.layout === 'focus' && (
            <label className="inline-field">
              Side previews
              <select value={prefs.sidePreviews} onChange={(e) => setPrefs({ sidePreviews: e.target.value as 'pause' | 'live' })}>
                <option value="pause">Paused (lighter)</option>
                <option value="live">Live</option>
              </select>
            </label>
          )}
          <button type="button" className="btn btn-small" aria-pressed={prefs.paused} onClick={() => setAll(!prefs.paused)}>
            {prefs.paused ? '▶ Resume all previews' : '⏸ Pause all previews'}
          </button>
          <button
            type="button"
            className="btn btn-small"
            aria-pressed={prefs.autoPause}
            title="Close a preview while it is off screen or this tab is hidden; reopen it when it is visible again"
            onClick={() => setPrefs({ autoPause: !prefs.autoPause })}
          >
            Auto-pause: {prefs.autoPause ? 'on' : 'off'}
          </button>
          {running.length > 0 && (
            <span className="stream-count" title="Open preview streams on this page. A paused preview uses no VNC stream; the browser keeps running.">
              Streams {streamCount}/{running.length}
            </span>
          )}
        </div>
      )}

      {list.length > 1 && <BulkActions sessions={list} selected={selected} onSelect={setPicked} onChanged={() => void sessions.refresh()} />}

      <div className={`wall${prefs.layout === 'focus' ? ' wall-focus' : ''}`}>
        {list.map((s) => {
          const focus = prefs.layout === 'focus';
          const main = focus && s.id === focusId;
          return (
            <SessionTile
              key={s.id}
              s={s}
              className={focus ? (main ? 'tile-main' : 'tile-side') : ''}
              onFocus={main ? undefined : () => setPrefs({ layout: 'focus', focus: s.id })}
              override={prefs.tiles[s.id]}
              pauseAll={prefs.paused}
              side={focus && !main && prefs.sidePreviews === 'pause'}
              autoPause={prefs.autoPause}
              onTogglePause={(pausedNow) => setPrefs({ tiles: toggleTile(prefs.tiles, s.id, pausedNow) })}
              onStreaming={onStreaming}
              quality={prefs.quality}
              onChanged={() => void sessions.refresh()}
              selectable={list.length > 1}
              selected={selected.includes(s.id)}
              onSelect={(on) => togglePick(s.id, on)}
            />
          );
        })}
      </div>

      {sessions.data && list.length < max && <CreateSessionForm existing={list.map((s) => s.id)} onCreated={() => void sessions.refresh()} />}
      {sessions.data && list.length >= max && (
        <p className="muted small">Session limit reached (MAX_SESSIONS={max}). Raise it in the environment file after checking resources on the System page.</p>
      )}
    </>
  );
}

interface TileProps {
  s: SessionInfo;
  className: string;
  onFocus?: () => void;
  override?: TileOverride;
  pauseAll: boolean;
  side: boolean;
  autoPause: boolean;
  onTogglePause: (pausedNow: boolean) => void;
  onStreaming: (id: string, on: boolean) => void;
  quality: PreviewQuality;
  onChanged: () => void;
  selectable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
}

const PAUSE_TEXT: Record<PauseReason, string> = {
  manual: 'Preview paused',
  all: 'All previews paused',
  side: 'Side preview paused',
  auto: 'Paused while not visible',
};

function SessionTile({ s, className, onFocus, override, pauseAll, side, autoPause, onTogglePause, onStreaming, quality, onChanged, selectable, selected, onSelect }: TileProps) {
  const running = s.state === 'RUNNING';
  const canPreview = running && s.viewerAvailable;
  const screenRef = useRef<HTMLDivElement>(null);
  const away = useAway(screenRef, autoPause && canPreview);
  const reason = previewPauseReason({ override, pauseAll, side, away });
  const streamingNow = canPreview && reason === null;
  const [shot, setShot] = useState<{ url: string; at: Date; run: string | null } | null>(null);
  const keepSnapshot = useCallback((url: string) => setShot({ url, at: new Date(), run: s.startedAt }), [s.startedAt]);
  // a frame from before a restart would show a screen that no longer exists
  const snapshot = shot && shot.run === s.startedAt ? shot : null;

  useEffect(() => {
    onStreaming(s.id, streamingNow);
  }, [onStreaming, s.id, streamingNow]);
  useEffect(() => () => onStreaming(s.id, false), [onStreaming, s.id]);

  let screen;
  // a new key after a (re)start reconnects a preview that the previous browser run closed
  if (streamingNow) screen = <LivePreview key={`${quality}:${s.startedAt ?? ''}`} id={s.id} quality={quality} onSnapshot={keepSnapshot} />;
  else if (running && !s.viewerAvailable) screen = <p className="tile-msg">Remote viewer is not available; see session logs.</p>;
  else if (canPreview && reason)
    screen = (
      <div className="preview preview-paused">
        {snapshot && <img src={snapshot.url} alt="" className="preview-snapshot" />}
        <span className="preview-tag paused">PAUSED · {reason}</span>
        <div className="preview-msg">
          <strong>{PAUSE_TEXT[reason]}</strong>
          <span className="small">
            The browser keeps running.
            {snapshot ? ` Last frame ${snapshot.at.toLocaleTimeString()}.` : ''}
          </span>
          {reason !== 'auto' && (
            <button type="button" className="btn btn-small" onClick={() => onTogglePause(true)}>
              ▶ {reason === 'side' ? 'Show live' : 'Resume'}
            </button>
          )}
        </div>
      </div>
    );
  else if (s.state === 'STARTING' || s.state === 'STOPPING') screen = <p className="tile-msg">{s.state === 'STARTING' ? 'Starting…' : 'Stopping…'}</p>;
  else screen = <p className="tile-msg">{s.state === 'STOPPED' ? 'Stopped. The profile and logins are kept.' : 'Browser is not running.'}</p>;

  return (
    <article className={`tile state-${s.state.toLowerCase()} ${className}${selected ? ' tile-selected' : ''}`}>
      <header className="tile-head">
        {selectable && (
          <label className="tile-pick" title="Select for actions on several sessions">
            <input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select ${s.label}`} />
          </label>
        )}
        <span className="tile-id" aria-hidden="true" title={s.id}>
          {sessionInitials(s.id)}
        </span>
        <div className="tile-label">
          <Link to={`/sessions/${encodeURIComponent(s.id)}`} className="session-title">
            {s.label}
          </Link>
          <div className="muted small truncate" title={s.currentUrl ?? ''}>
            ID {s.id} · display :{s.display}
            {s.pageTitle ? ` · ${s.pageTitle}` : ''}
          </div>
        </div>
        <BrowserChip kind={s.browser} />
        <StatusBadge state={s.state} />
        {canPreview && (
          <button
            type="button"
            className="btn btn-small btn-icon"
            aria-pressed={reason !== null && reason !== 'auto'}
            aria-label={reason ? `Resume preview of ${s.label}` : `Pause preview of ${s.label}`}
            title={reason ? 'Resume preview' : 'Pause preview (the browser keeps running)'}
            onClick={() => onTogglePause(reason !== null)}
          >
            {reason ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M4.5 2.5v11l9-5.5z" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <rect x="3.5" y="2.5" width="3" height="11" rx="0.5" />
                <rect x="9.5" y="2.5" width="3" height="11" rx="0.5" />
              </svg>
            )}
          </button>
        )}
        {onFocus && (
          <button type="button" className="btn btn-small btn-icon" aria-label={`Show ${s.label} large`} title="Show large" onClick={onFocus}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
            </svg>
          </button>
        )}
      </header>
      <div ref={screenRef} className="tile-screen">
        {screen}
      </div>
      {s.lastError && <div className="alert alert-error small tile-alert">{s.lastError}</div>}
      <footer className="tile-foot">
        <span className="metric">CPU {s.resources ? `${s.resources.cpuPercent.toFixed(0)}%` : '–'}</span>
        <span className="metric">RAM {s.resources ? formatBytes(s.resources.memoryBytes) : '–'}</span>
        <span className="metric">up {formatDuration(s.uptimeSeconds)}</span>
        {s.crashCount > 0 && <span className="metric">crashes {s.crashCount}</span>}
        <SessionActions session={s} onChanged={onChanged} compact />
      </footer>
    </article>
  );
}

function suggestId(existing: string[]): string {
  for (const c of 'ABCDEFGH') if (!existing.includes(c)) return c;
  return '';
}

function CreateSessionForm({ existing, onCreated }: { existing: string[]; onCreated: () => void }) {
  const [id, setId] = useState(() => suggestId(existing));
  const [label, setLabel] = useState('');
  const [autoStart, setAutoStart] = useState(false);
  const [browserMode, setBrowserMode] = useState<BrowserMode | ''>('');
  const browsers = usePolling(() => api.browsers(), 60000);
  const [browserChoice, setBrowserChoice] = useState<BrowserKind | null>(null);
  const browser = browserChoice ?? browsers.data?.defaultBrowser ?? 'chromium';
  const browserModes = browsers.data?.browsers.find((b) => b.kind === browser)?.modes;
  const pickBrowser = (k: BrowserKind) => {
    setBrowserChoice(k);
    const modes = browsers.data?.browsers.find((b) => b.kind === k)?.modes ?? [];
    // A browser limited to one mode (Opera: manual) gets that mode explicitly.
    if (modes.length === 1) setBrowserMode(modes[0]!);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const valid = SESSION_ID_PATTERN.test(id) && !existing.includes(id);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await api.createSession({ id, label: label.trim() || undefined, autoStart, browserMode: browserMode || undefined, browser });
      toast('success', `Session ${id} created`);
      setId(suggestId([...existing, id]));
      setLabel('');
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card create-form" onSubmit={(e) => void submit(e)}>
      <h2>New session</h2>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-row">
        <label>
          ID
          <input value={id} onChange={(e) => setId(e.target.value)} maxLength={32} required aria-invalid={!valid} />
        </label>
        <label>
          Label (optional)
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} placeholder="e.g. Main account" />
        </label>
      </div>
      {browsers.data && <BrowserPicker browsers={browsers.data.browsers} value={browser} onChange={pickBrowser} />}
      <BrowserModeField value={browserMode} onChange={setBrowserMode} allowDefault={!browserModes || browserModes.length > 1} allowed={browserModes} />
      <label className="checkbox">
        <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
        Start automatically when the server boots
      </label>
      {!valid && id !== '' && <p className="field-error">{existing.includes(id) ? 'That ID is already used.' : 'Use 1–32 letters, digits, "-" or "_".'}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || !valid}>
        {busy ? 'Creating…' : 'Create session'}
      </button>
    </form>
  );
}
