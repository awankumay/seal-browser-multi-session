import { useState, type FormEvent } from 'react';
import { SESSION_ID_PATTERN, type BrowserMode } from '@seal-msb/shared';
import { api } from '../api';
import { formatBytes, formatDuration, formatRelative } from '../format';
import { usePolling } from '../hooks';
import { Link } from '../router';
import { SessionActions } from '../components/SessionActions';
import { BrowserModeField, ErrorBox, Meter, Spinner, StatusBadge, useToast } from '../components/ui';

export function DashboardPage() {
  const sessions = usePolling(() => api.sessions(), 3000);
  const resources = usePolling(() => api.resources(), 5000);
  const list = sessions.data?.sessions ?? [];
  const max = sessions.data?.max ?? 0;
  const r = resources.data;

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

      <div className="grid">
        {list.map((s) => (
          <article key={s.id} className={`card session-card state-${s.state.toLowerCase()}`}>
            <header className="session-card-head">
              <div>
                <Link to={`/sessions/${encodeURIComponent(s.id)}`} className="session-title">
                  {s.label}
                </Link>
                <div className="muted small">
                  ID {s.id} · display :{s.display}
                </div>
              </div>
              <StatusBadge state={s.state} />
            </header>
            <dl className="kv">
              <dt>Uptime</dt>
              <dd>{formatDuration(s.uptimeSeconds)}</dd>
              <dt>Last activity</dt>
              <dd>{formatRelative(s.lastActivityAt)}</dd>
              <dt>Page</dt>
              <dd className="truncate" title={s.currentUrl ?? ''}>
                {s.pageTitle || s.currentUrl || '–'}
              </dd>
              <dt>Resources</dt>
              <dd>{s.resources ? `${formatBytes(s.resources.memoryBytes)} · ${s.resources.cpuPercent.toFixed(0)}% CPU` : '–'}</dd>
              <dt>Crashes / restarts</dt>
              <dd>
                {s.crashCount} / {s.restartCount}
              </dd>
            </dl>
            {s.lastError && <div className="alert alert-error small">{s.lastError}</div>}
            {s.state === 'RUNNING' && !s.viewerAvailable && <div className="alert alert-warn small">Remote viewer is not available; see session logs.</div>}
            <SessionActions session={s} onChanged={() => void sessions.refresh()} />
          </article>
        ))}
      </div>

      {sessions.data && list.length < max && <CreateSessionForm existing={list.map((s) => s.id)} onCreated={() => void sessions.refresh()} />}
      {sessions.data && list.length >= max && (
        <p className="muted small">Session limit reached (MAX_SESSIONS={max}). Raise it in the environment file after checking resources on the System page.</p>
      )}
    </>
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
