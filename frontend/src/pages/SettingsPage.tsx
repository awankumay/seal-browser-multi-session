import { BROWSER_NAMES } from '@seal-msb/shared';
import { api } from '../api';
import { usePolling } from '../hooks';
import { ErrorBox, Spinner } from '../components/ui';

/** Read-only view of the effective configuration (secrets are never sent to the browser). */
export function SettingsPage() {
  const s = usePolling(() => api.settings(), 30000);
  if (!s.data) return s.error ? <ErrorBox error={s.error} /> : <Spinner />;
  const c = s.data;
  const rows: [string, string][] = [
    ['Game URL', c.gameUrl],
    ['Allowed start origins', c.allowedStartOrigins.join(', ')],
    ['Max sessions', String(c.maxSessions)],
    ['Screen', `${c.screen.width}×${c.screen.height}×${c.screen.depth}`],
    ['Window manager', c.windowManager],
    ['Chromium sandbox', c.chromiumSandbox ? 'enabled' : 'DISABLED'],
    ['Default browser', `${BROWSER_NAMES[c.defaultBrowser]} (DEFAULT_BROWSER)`],
    ['Default browser mode', c.defaultBrowserMode],
    ['Browser start timeout', `${c.timeouts.browserStartMs / 1000} s`],
    ['Navigation timeout', `${c.timeouts.navigationMs / 1000} s`],
    ['Shutdown timeout', `${c.timeouts.shutdownMs / 1000} s`],
    ['Automatic recovery', c.recovery.enabled ? `enabled, up to ${c.recovery.maxAttempts} attempts` : 'disabled'],
    ['Memory warning', `${c.resourceLimits.memoryWarnPercent}%`],
    ['CPU warning', `${c.resourceLimits.cpuWarnPercent}%`],
    ['Auto-stop on memory', c.resourceLimits.autoStopOnMemoryPercent === null ? 'disabled' : `${c.resourceLimits.autoStopOnMemoryPercent}%`],
    ['Automation', c.automation.enabled ? `enabled: ${c.automation.allowedRoutines.join(', ') || 'no routines'}` : 'disabled'],
    ['Version', c.version],
  ];
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <section className="card">
        <p className="muted">
          These values come from the server environment file (for example <code>/etc/seal-msb/seal-msb.env</code>). Edit that file and restart the service to change them. Passwords and secrets are never shown here.
        </p>
        <dl className="kv kv-wide">
          {rows.map(([k, v]) => (
            <div key={k} className="kv-row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {!c.chromiumSandbox && <div className="alert alert-warn">The Chromium sandbox is disabled. Re-enable it in production (see docs/security.md).</div>}
      </section>
    </>
  );
}
