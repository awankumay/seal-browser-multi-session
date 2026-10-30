import { useState, type FormEvent } from 'react';
import { SESSION_ID_PATTERN, type BrowserMode, type SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { formatBytes, formatDuration, gpuRenderingLabel, primaryGpu, sessionInitials } from '../format';
import { usePolling, useStoredState } from '../hooks';
import { Link } from '../router';
import { SessionActions } from '../components/SessionActions';
import { LivePreview, type PreviewQuality } from '../components/LivePreview';
import { BrowserModeField, ErrorBox, Meter, Spinner, StatusBadge, useToast } from '../components/ui';

export function DashboardPage() {
  const sessions = usePolling(() => api.sessions(), 3000);
  const resources = usePolling(() => api.resources(), 5000);
  const list = sessions.data?.sessions ?? [];
  const max = sessions.data?.max ?? 0;
  const r = resources.data;
  const gpu = r ? primaryGpu(r.gpu) : null;
  const [prefs, setPrefs] = useStoredState('msb.monitor', { layout: 'grid', focus: '', paused: false, quality: 'low' as PreviewQuality });
  const focusId = list.some((s) => s.id === prefs.focus) ? prefs.focus : list[0]?.id;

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
          <button type="button" className="btn btn-small" aria-pressed={prefs.paused} onClick={() => setPrefs({ paused: !prefs.paused })}>
            {prefs.paused ? 'Resume previews' : 'Pause previews'}
          </button>
        </div>
      )}

      <div className={`wall${prefs.layout === 'focus' ? ' wall-focus' : ''}`}>
        {list.map((s) => {
          const main = prefs.layout === 'focus' && s.id === focusId;
          return (
            <SessionTile
              key={s.id}
              s={s}
              className={prefs.layout === 'focus' ? (main ? 'tile-main' : 'tile-side') : ''}
              onFocus={main ? undefined : () => setPrefs({ layout: 'focus', focus: s.id })}
              paused={prefs.paused}
              quality={prefs.quality}
              onChanged={() => void sessions.refresh()}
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
  paused: boolean;
  quality: PreviewQuality;
  onChanged: () => void;
}

function SessionTile({ s, className, onFocus, paused, quality, onChanged }: TileProps) {
  const running = s.state === 'RUNNING';
  let screen;
  if (running && s.viewerAvailable && !paused) screen = <LivePreview key={quality} id={s.id} quality={quality} />;
  else if (running && !s.viewerAvailable) screen = <p className="tile-msg">Remote viewer is not available; see session logs.</p>;
  else if (running) screen = <p className="tile-msg">Preview paused. The browser keeps running.</p>;
  else if (s.state === 'STARTING' || s.state === 'STOPPING') screen = <p className="tile-msg">{s.state === 'STARTING' ? 'Starting…' : 'Stopping…'}</p>;
  else screen = <p className="tile-msg">{s.state === 'STOPPED' ? 'Stopped. The profile and logins are kept.' : 'Browser is not running.'}</p>;

  return (
    <article className={`tile state-${s.state.toLowerCase()} ${className}`}>
      <header className="tile-head">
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
        <StatusBadge state={s.state} />
        {onFocus && (
          <button type="button" className="btn btn-small btn-icon" aria-label={`Show ${s.label} large`} title="Show large" onClick={onFocus}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
            </svg>
          </button>
        )}
      </header>
      <div className="tile-screen">{screen}</div>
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
      await api.createSession({ id, label: label.trim() || undefined, autoStart, browserMode: browserMode || undefined });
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
      <BrowserModeField value={browserMode} onChange={setBrowserMode} allowDefault />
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
