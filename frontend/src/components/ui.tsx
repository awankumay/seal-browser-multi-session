import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BROWSER_NAMES, type BrowserKind, type BrowserMode, type InstalledBrowser, type SessionState } from '@seal-msb/shared';

export function StatusBadge({ state }: { state: SessionState }) {
  return <span className={`badge badge-${state.toLowerCase()}`}>{state}</span>;
}

/**
 * Browser mode picker; allowDefault adds "server default" (BROWSER_MODE) as the empty choice.
 * `allowed` disables modes the selected browser cannot run in (Opera: manual only).
 */
export function BrowserModeField<T extends BrowserMode | ''>({
  value,
  onChange,
  allowDefault = false,
  allowed,
}: {
  value: T;
  onChange: (v: T) => void;
  allowDefault?: boolean;
  allowed?: BrowserMode[];
}) {
  const ok = (m: BrowserMode) => !allowed || allowed.includes(m);
  return (
    <label>
      Browser mode
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {allowDefault && <option value="">Server default (BROWSER_MODE)</option>}
        <option value="playwright" disabled={!ok('playwright')}>
          Playwright (navigate, diagnostics){ok('playwright') ? '' : ' – not available for this browser'}
        </option>
        <option value="manual" disabled={!ok('manual')}>
          Manual (plain browser, for logins with human verification)
        </option>
      </select>
      <span className="muted small">Manual runs the browser without an automation channel; you operate it only through the viewer.</span>
    </label>
  );
}

const BROWSER_SHORT: Record<BrowserKind, string> = { chromium: 'Cr', chrome: 'Gc', brave: 'Br', opera: 'Op' };

/** Small logo-like square for a browser (letters, no brand artwork). */
export function BrowserMark({ kind }: { kind: BrowserKind }) {
  return (
    <span className={`bmark bmark-${kind}`} aria-hidden="true">
      {BROWSER_SHORT[kind]}
    </span>
  );
}

export function BrowserChip({ kind }: { kind: BrowserKind }) {
  return (
    <span className="bchip" title={`Browser: ${BROWSER_NAMES[kind]}`}>
      <BrowserMark kind={kind} />
      {BROWSER_NAMES[kind]}
    </span>
  );
}

const BROWSER_HINTS: Partial<Record<BrowserKind, string>> = {
  brave: 'If the game does not load, turn Shields off for the game site in the viewer (lion icon in the address bar).',
  opera: 'Manual mode only. Login with human verification and WebGL are not yet verified on the server.',
  chrome: 'Google Chrome stable, with proprietary media codecs.',
};

/** Radio cards for choosing the browser of a session. Browsers that are not installed are shown disabled. */
export function BrowserPicker({ browsers, value, onChange }: { browsers: InstalledBrowser[]; value: BrowserKind; onChange: (v: BrowserKind) => void }) {
  const current = browsers.find((b) => b.kind === value);
  const hint = BROWSER_HINTS[value];
  return (
    <fieldset className="bpicker">
      <legend>Browser</legend>
      <div className="bgrid">
        {browsers.map((b) => (
          <label key={b.kind} className={`bopt${b.available ? '' : ' bopt-off'}${b.kind === value ? ' bopt-on' : ''}`} title={b.available ? (b.path ?? undefined) : 'Not installed on the server'}>
            <input type="radio" name="browser" value={b.kind} checked={b.kind === value} disabled={!b.available} onChange={() => onChange(b.kind)} />
            <BrowserMark kind={b.kind} />
            <span className="bopt-meta">
              <span className="bopt-name">{b.name}</span>
              <span className="bopt-ver">{b.available ? (b.version ?? 'version unknown') : 'Not installed'}</span>
              {b.available && !b.modes.includes('playwright') && <span className="bopt-ver">Manual mode only</span>}
            </span>
          </label>
        ))}
      </div>
      {current && !current.available && <p className="field-error">{current.name} is not installed; see the System page.</p>}
      {hint && <p className="muted small">{hint}</p>}
    </fieldset>
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="spinner" role="status" aria-live="polite">
      <span className="spinner-dot" aria-hidden="true" />
      {label}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: Error | string; onRetry?: () => void }) {
  return (
    <div className="alert alert-error" role="alert">
      <span>{typeof error === 'string' ? error : error.message}</span>
      {onRetry && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Meter({ percent, label }: { percent: number; label: string }) {
  const p = Math.max(0, Math.min(100, percent));
  const tone = p >= 90 ? 'danger' : p >= 75 ? 'warn' : 'ok';
  return (
    <div className="meter" aria-label={label}>
      <div className="meter-label">
        <span>{label}</span>
        <span>{p.toFixed(0)}%</span>
      </div>
      <div className="meter-track">
        <div className={`meter-fill meter-${tone}`} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ confirm dialog

interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<ConfirmFn>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const confirm = useCallback<ConfirmFn>((opts) => new Promise((resolve) => setState({ ...opts, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  useEffect(() => {
    if (!state) return;
    confirmBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        <div className="modal-backdrop" onClick={() => close(false)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="confirm-title">{state.title}</h2>
            <div className="modal-body">{state.message}</div>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => close(false)}>
                Cancel
              </button>
              <button type="button" ref={confirmBtn} className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => close(true)}>
                {state.confirmLabel ?? 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

// ------------------------------------------------------------------ toasts

interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  text: string;
}
type ToastFn = (kind: Toast['kind'], text: string) => void;
const ToastContext = createContext<ToastFn>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const push = useCallback<ToastFn>((kind, text) => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastFn {
  return useContext(ToastContext);
}
