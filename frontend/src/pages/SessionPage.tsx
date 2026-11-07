import { useState, type FormEvent } from 'react';
import { BROWSER_NAMES, type BrowserKind, type SessionInfo } from '@seal-msb/shared';
import { api, ApiRequestError } from '../api';
import { formatBytes, formatDuration, formatRelative, formatTime } from '../format';
import { usePolling } from '../hooks';
import { useRouter } from '../router';
import { SessionActions } from '../components/SessionActions';
import { BrowserChip, BrowserModeField, BrowserPicker, ErrorBox, Spinner, StatusBadge, useConfirm, useToast } from '../components/ui';

export function SessionPage({ id }: { id: string }) {
  const session = usePolling(() => api.session(id), 3000, [id]);
  const logs = usePolling(() => api.logs(id, 200), 4000, [id]);
  const s = session.data;

  if (session.error && (session.error as ApiRequestError).status === 404) return <ErrorBox error={`Session ${id} does not exist.`} />;
  if (!s) return session.error ? <ErrorBox error={session.error} onRetry={() => void session.refresh()} /> : <Spinner />;

  return (
    <>
      <div className="page-head">
        <h1>{s.label}</h1>
        <StatusBadge state={s.state} />
      </div>
      <div className="two-col">
        <section className="card">
          <h2>Status</h2>
          <dl className="kv">
            <dt>Session ID</dt>
            <dd>{s.id}</dd>
            <dt>Health</dt>
            <dd>{s.health}</dd>
            <dt>Display</dt>
            <dd>:{s.display}</dd>
            <dt>Browser</dt>
            <dd>
              <BrowserChip kind={s.browser} />
            </dd>
            <dt>Browser mode</dt>
            <dd>{s.browserMode === 'manual' ? 'Manual (plain browser, no automation)' : 'Playwright'}</dd>
            <dt>Created</dt>
            <dd>{formatTime(s.createdAt)}</dd>
            <dt>Started</dt>
            <dd>{formatTime(s.startedAt)}</dd>
            <dt>Uptime</dt>
            <dd>{formatDuration(s.uptimeSeconds)}</dd>
            <dt>Last activity</dt>
            <dd>{formatRelative(s.lastActivityAt)}</dd>
            <dt>Last stopped</dt>
            <dd>{formatTime(s.stoppedAt)}</dd>
            <dt>Current page</dt>
            <dd className="truncate" title={s.currentUrl ?? ''}>
              {s.currentUrl ?? '–'}
            </dd>
            <dt>Title</dt>
            <dd className="truncate">{s.pageTitle ?? '–'}</dd>
            <dt>Memory</dt>
            <dd>{s.resources ? `${formatBytes(s.resources.memoryBytes)} (${s.resources.processCount} processes)` : '–'}</dd>
            <dt>CPU</dt>
            <dd>{s.resources ? `${s.resources.cpuPercent.toFixed(1)}% of one core` : '–'}</dd>
            <dt>GPU</dt>
            <dd>
              {!s.resources
                ? '–'
                : s.resources.gpu
                  ? `${s.resources.gpu.percent.toFixed(1)}% busy, ${formatBytes(s.resources.gpu.memoryBytes)} GPU memory`
                  : 'Not used (WebGL in software on the CPU)'}
            </dd>
            <dt>Crashes</dt>
            <dd>{s.crashCount}</dd>
            <dt>Restarts</dt>
            <dd>{s.restartCount}</dd>
            <dt>Recovery attempts</dt>
            <dd>{s.recoveryAttempts}</dd>
          </dl>
          {s.lastError && <div className="alert alert-error">{s.lastError}</div>}
          <SessionActions session={s} onChanged={() => void session.refresh()} />
          {s.state === 'RUNNING' && s.controllable && <NavigateHome session={s} />}
        </section>
        <section className="card">
          <h2>Logs</h2>
          {logs.error && <ErrorBox error={logs.error} />}
          <div className="logbox" role="log">
            {(logs.data?.entries ?? []).length === 0 && <div className="muted">No log entries.</div>}
            {[...(logs.data?.entries ?? [])].reverse().map((e, i) => (
              <div key={`${e.time}-${i}`} className={`log log-${e.level}`}>
                <time>{new Date(e.time).toLocaleTimeString()}</time> <span className="log-level">{e.level}</span> {e.message}
              </div>
            ))}
          </div>
        </section>
      </div>
      <SessionSettings key={s.id} session={s} onSaved={() => void session.refresh()} />
      <Automation session={s} />
      <DangerZone session={s} />
    </>
  );
}

function NavigateHome({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <p>
      <button
        type="button"
        className="btn btn-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          api
            .navigate(session.id)
            .then(() => toast('success', 'Opened the start page'))
            .catch((e: Error) => toast('error', e.message))
            .finally(() => setBusy(false));
        }}
      >
        Go to start page
      </button>
    </p>
  );
}

function SessionSettings({ session, onSaved }: { session: SessionInfo; onSaved: () => void }) {
  const [label, setLabel] = useState(session.label);
  const [startUrl, setStartUrl] = useState(session.startUrl);
  const [autoStart, setAutoStart] = useState(session.autoStart);
  const [browserMode, setBrowserMode] = useState(session.browserMode);
  const [browser, setBrowser] = useState<BrowserKind>(session.browser);
  const browsers = usePolling(() => api.browsers(), 60000);
  const modes = browsers.data?.browsers.find((b) => b.kind === browser)?.modes;
  const pickBrowser = (k: BrowserKind) => {
    setBrowser(k);
    const m = browsers.data?.browsers.find((b) => b.kind === k)?.modes ?? [];
    if (!m.includes(browserMode) && m[0]) setBrowserMode(m[0]);
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateSession(session.id, { label, startUrl, autoStart, browserMode, ...(browser !== session.browser ? { browser } : {}) });
      toast('success', 'Settings saved');
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={(e) => void submit(e)}>
      <h2>Session settings</h2>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-row">
        <label>
          Label
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} required />
        </label>
        <label>
          Start URL
          <input value={startUrl} onChange={(e) => setStartUrl(e.target.value)} type="url" required />
        </label>
      </div>
      {browsers.data && <BrowserPicker browsers={browsers.data.browsers} value={browser} onChange={pickBrowser} />}
      {browser !== session.browser && (
        <div className="alert alert-warn">
          {BROWSER_NAMES[browser]} uses its own profile: cookies and the game login do not move over, so log in again in the viewer after the next start. The{' '}
          {BROWSER_NAMES[session.browser]} profile stays on disk; switching back restores it.
        </div>
      )}
      <BrowserModeField value={browserMode} onChange={(m) => m && setBrowserMode(m)} allowed={modes} />
      <label className="checkbox">
        <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
        Start automatically when the server boots
      </label>
      <p className="muted small">The start URL, browser and browser mode are used on the next start. Only origins listed in ALLOWED_START_ORIGINS are accepted.</p>
      <button type="submit" className="btn" disabled={busy}>
        Save
      </button>
    </form>
  );
}

function Automation({ session }: { session: SessionInfo }) {
  const routines = usePolling(() => api.routines(), 60000);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!routines.data) return null;
  return (
    <section className="card">
      <h2>Diagnostics (approved test routines)</h2>
      {!session.controllable && <p className="muted">Not available in manual browser mode.</p>}
      {!routines.data.enabled && <p className="muted">Automation is disabled (AUTOMATION_ENABLED=false). Only diagnostic routines exist; gameplay is never automated.</p>}
      <ul className="routine-list">
        {routines.data.routines.map((r) => (
          <li key={r.name}>
            <div>
              <strong>{r.name}</strong>
              <div className="muted small">{r.description}</div>
            </div>
            <button
              type="button"
              className="btn btn-small"
              disabled={!r.enabled || !session.controllable || session.state !== 'RUNNING' || !!busy}
              onClick={() => {
                setBusy(r.name);
                api
                  .runRoutine(session.id, r.name)
                  .then((res) => setResult(JSON.stringify(res, null, 2)))
                  .catch((e: Error) => setResult(e.message))
                  .finally(() => setBusy(null));
              }}
            >
              {busy === r.name ? 'Running…' : 'Run'}
            </button>
          </li>
        ))}
      </ul>
      {result && <pre className="result">{result}</pre>}
    </section>
  );
}

function DangerZone({ session }: { session: SessionInfo }) {
  const confirm = useConfirm();
  const toast = useToast();
  const { navigate } = useRouter();
  const stopped = ['STOPPED', 'ERROR', 'CRASHED'].includes(session.state);
  const remove = async (deleteProfile: boolean) => {
    const ok = await confirm({
      title: `Delete session ${session.id}?`,
      message: deleteProfile
        ? 'The session is removed and its browser profile (logins, cookies, storage) is moved to data/trash on the server. You will need to log in to the game again.'
        : 'The session is removed from the dashboard. Its browser profile stays on disk and is reused if you create a session with the same ID.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSession(session.id, deleteProfile);
      toast('success', `Session ${session.id} deleted`);
      navigate('/');
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };
  return (
    <section className="card danger-zone">
      <h2>Delete</h2>
      {!stopped && <p className="muted">Stop the session before deleting it.</p>}
      <div className="actions">
        <button type="button" className="btn btn-danger-outline" disabled={!stopped} onClick={() => void remove(false)}>
          Delete, keep profile
        </button>
        <button type="button" className="btn btn-danger" disabled={!stopped} onClick={() => void remove(true)}>
          Delete and move profile to trash
        </button>
      </div>
    </section>
  );
}
