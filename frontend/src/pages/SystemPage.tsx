import { api } from '../api';
import { formatBytes, formatDuration } from '../format';
import { usePolling } from '../hooks';
import { ErrorBox, Meter, Spinner, StatusBadge } from '../components/ui';

export function SystemPage() {
  const res = usePolling(() => api.resources(), 5000);
  const sessions = usePolling(() => api.sessions(), 5000);
  const health = usePolling(() => api.health(), 10000);
  const r = res.data;
  if (!r) return res.error ? <ErrorBox error={res.error} onRetry={() => void res.refresh()} /> : <Spinner />;
  const running = (sessions.data?.sessions ?? []).filter((s) => s.state === 'RUNNING');
  const perSession = running.length ? running.reduce((a, s) => a + (s.resources?.memoryBytes ?? 0), 0) / running.length : null;

  return (
    <>
      <div className="page-head">
        <h1>System status</h1>
        <span className={`badge ${health.data?.status === 'ok' ? 'badge-running' : 'badge-error'}`}>{health.data?.status ?? '…'}</span>
      </div>
      {r.warnings.length > 0 && (
        <div className="alert alert-warn">
          {r.warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      )}
      <div className="two-col">
        <section className="card">
          <h2>Host</h2>
          <Meter label="CPU" percent={r.cpuPercent} />
          <Meter label="Memory" percent={r.memory.usedPercent} />
          {r.disk && <Meter label="Disk (data)" percent={((r.disk.totalBytes - r.disk.availableBytes) / r.disk.totalBytes) * 100} />}
          <dl className="kv">
            <dt>Hostname</dt>
            <dd>{r.hostname}</dd>
            <dt>Platform</dt>
            <dd>{r.platform}</dd>
            <dt>CPU cores</dt>
            <dd>{r.cpuCount}</dd>
            <dt>Load average</dt>
            <dd>{r.loadAverage.map((l) => l.toFixed(2)).join(' / ')}</dd>
            <dt>Memory</dt>
            <dd>
              {formatBytes(r.memory.totalBytes - r.memory.availableBytes)} used of {formatBytes(r.memory.totalBytes)}
            </dd>
            <dt>Disk free</dt>
            <dd>{r.disk ? formatBytes(r.disk.availableBytes) : '–'}</dd>
            <dt>Host uptime</dt>
            <dd>{formatDuration(r.uptimeSeconds)}</dd>
            <dt>Service uptime</dt>
            <dd>{formatDuration(r.process.uptimeSeconds)}</dd>
            <dt>Service memory</dt>
            <dd>{formatBytes(r.process.rssBytes)}</dd>
            <dt>Version</dt>
            <dd>{health.data?.version ?? '–'}</dd>
          </dl>
        </section>
        <section className="card">
          <h2>Sessions</h2>
          <p className="muted">
            {r.sessions.running} running, {r.sessions.configured} configured, limit {r.sessions.max}.
            {perSession !== null && ` Average ${formatBytes(perSession)} per running session.`}
          </p>
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>State</th>
                <th>Memory</th>
                <th>CPU</th>
                <th>Uptime</th>
                <th>Crashes</th>
              </tr>
            </thead>
            <tbody>
              {(sessions.data?.sessions ?? []).map((s) => (
                <tr key={s.id}>
                  <td>{s.id}</td>
                  <td>
                    <StatusBadge state={s.state} />
                  </td>
                  <td>{formatBytes(s.resources?.memoryBytes)}</td>
                  <td>{s.resources ? `${s.resources.cpuPercent.toFixed(0)}%` : '–'}</td>
                  <td>{formatDuration(s.uptimeSeconds)}</td>
                  <td>{s.crashCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">CPU is a percentage of one core. Sampled every few seconds from /proc.</p>
        </section>
      </div>
    </>
  );
}
