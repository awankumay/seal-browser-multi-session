import { useState } from 'react';
import { api } from '../api';
import { BROWSER_NAMES, type BrowsersResponse, type GpuDevice, type GpuStatus } from '@seal-msb/shared';
import { formatBytes, formatDuration, gpuRenderingLabel } from '../format';
import { usePolling } from '../hooks';
import { BrowserMark, ErrorBox, Meter, Spinner, StatusBadge, useToast } from '../components/ui';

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
        <GpuCard gpu={r.gpu} />
        <BrowsersCard />
        <section className="card span-all">
          <h2>Sessions</h2>
          <p className="muted">
            {r.sessions.running} running, {r.sessions.configured} configured, limit {r.sessions.max}.
            {perSession !== null && ` Average ${formatBytes(perSession)} per running session.`}
          </p>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Browser</th>
                  <th>State</th>
                  <th>Memory</th>
                  <th>CPU</th>
                  <th>GPU</th>
                  <th>Uptime</th>
                  <th>Crashes</th>
                </tr>
              </thead>
              <tbody>
                {(sessions.data?.sessions ?? []).map((s) => (
                  <tr key={s.id}>
                    <td>{s.id}</td>
                    <td>{BROWSER_NAMES[s.browser]}</td>
                    <td>
                      <StatusBadge state={s.state} />
                    </td>
                    <td>{formatBytes(s.resources?.memoryBytes)}</td>
                    <td>{s.resources ? `${s.resources.cpuPercent.toFixed(0)}%` : '–'}</td>
                    <td title={s.resources?.gpu ? `${formatBytes(s.resources.gpu.memoryBytes)} GPU memory` : 'No GPU device open: WebGL on CPU'}>
                      {!s.resources ? '–' : s.resources.gpu ? `${s.resources.gpu.percent.toFixed(0)}%` : 'CPU'}
                    </td>
                    <td>{formatDuration(s.uptimeSeconds)}</td>
                    <td>{s.crashCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            CPU is a percentage of one core. GPU is the render engine busy time of the session&apos;s processes; &quot;CPU&quot; means no GPU device is open, so
            WebGL runs in software. Sampled every few seconds from /proc.
          </p>
        </section>
      </div>
    </>
  );
}

function BrowsersCard() {
  const browsers = usePolling(() => api.browsers(), 30000);
  const [scanned, setScanned] = useState<BrowsersResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const data = scanned ?? browsers.data;
  const rescan = () => {
    setBusy(true);
    api
      .rescanBrowsers()
      .then((d) => {
        setScanned(d);
        void browsers.refresh();
        toast('success', 'Browser list updated');
      })
      .catch((e: Error) => toast('error', e.message))
      .finally(() => setBusy(false));
  };
  return (
    <section className="card span-all">
      <div className="page-head">
        <h2>Browsers</h2>
        <button type="button" className="btn btn-small" disabled={busy} onClick={rescan}>
          {busy ? 'Scanning…' : 'Re-scan'}
        </button>
      </div>
      {browsers.error && !data && <ErrorBox error={browsers.error} />}
      {data && (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Browser</th>
                <th>Version</th>
                <th>Path</th>
                <th>Modes</th>
                <th>Sessions</th>
              </tr>
            </thead>
            <tbody>
              {data.browsers.map((b) => (
                <tr key={b.kind}>
                  <td>
                    <span className="bchip">
                      <BrowserMark kind={b.kind} />
                      {b.name}
                    </span>
                    {b.kind === data.defaultBrowser && <span className="muted small"> default</span>}
                  </td>
                  <td>{b.version ?? (b.available ? 'unknown' : '–')}</td>
                  <td>{b.path ? <code>{b.path}</code> : <span className="muted">not installed</span>}</td>
                  <td>{b.modes.join(', ')}</td>
                  <td>{b.sessions.length ? b.sessions.join(', ') : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">
        Install another browser on the server with <code>sudo scripts/install-browser.sh chrome|brave|opera</code> (container: build with{' '}
        <code>EXTRA_BROWSERS</code>), then press Re-scan. Each browser keeps its own profile per session.
        {data?.scannedAt && ` Last scan ${new Date(data.scannedAt).toLocaleTimeString()}.`}
      </p>
    </section>
  );
}

function GpuCard({ gpu }: { gpu: GpuStatus }) {
  const tone = gpu.rendering === 'hardware' ? 'badge-running' : gpu.rendering === 'software' ? 'badge-starting' : 'badge-stopped';
  return (
    <section className="card">
      <div className="page-head">
        <h2>GPU</h2>
        <span className={`badge ${tone}`}>WebGL: {gpuRenderingLabel(gpu)}</span>
      </div>
      {gpu.devices.length === 0 && <p className="muted">No GPU detected on this host.</p>}
      {gpu.devices.map((d) => (
        <GpuDeviceView key={d.id} device={d} />
      ))}
      <dl className="kv">
        <dt>WEBGL_MODE</dt>
        <dd>{gpu.webglMode}</dd>
        <dt>/dev/dri</dt>
        <dd>{gpu.devDri ? 'present' : 'not available here'}</dd>
      </dl>
      {gpu.hints.length > 0 && (
        <ul className="muted small hint-list">
          {gpu.hints.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function GpuDeviceView({ device: d }: { device: GpuDevice }) {
  const sensors = [
    d.temperatureC !== null && `${d.temperatureC.toFixed(0)} °C`,
    d.powerWatts !== null && `${d.powerWatts.toFixed(1)} W`,
    d.clockMHz !== null && (d.clockMaxMHz ? `${d.clockMHz} / ${d.clockMaxMHz} MHz` : `${d.clockMHz} MHz`),
  ].filter(Boolean);
  return (
    <div className="gpu-device">
      <div className="gpu-name">
        <strong>{d.name}</strong>
        <span className={`badge ${d.accessible ? 'badge-running' : 'badge-stopped'}`}>{d.accessible ? 'usable' : 'no access'}</span>
      </div>
      {d.busyPercent !== null && <Meter label="Utilisation" percent={d.busyPercent} />}
      {d.vram && <Meter label={`VRAM (${formatBytes(d.vram.usedBytes)} / ${formatBytes(d.vram.totalBytes)})`} percent={(d.vram.usedBytes / d.vram.totalBytes) * 100} />}
      {d.gtt && <Meter label={`GTT (${formatBytes(d.gtt.usedBytes)} / ${formatBytes(d.gtt.totalBytes)})`} percent={(d.gtt.usedBytes / d.gtt.totalBytes) * 100} />}
      <dl className="kv">
        <dt>Driver</dt>
        <dd>{d.driver ?? '–'}</dd>
        <dt>Device</dt>
        <dd>{[d.renderNode, d.pciId, d.pciSlot].filter(Boolean).join(' · ') || '–'}</dd>
        {sensors.length > 0 && (
          <>
            <dt>Sensors</dt>
            <dd>{sensors.join(' · ')}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
