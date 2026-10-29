import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { BrowserMode, SessionState } from '@seal-msb/shared';

export function StatusBadge({ state }: { state: SessionState }) {
  return <span className={`badge badge-${state.toLowerCase()}`}>{state}</span>;
}

/** Browser mode picker; allowDefault adds "server default" (BROWSER_MODE) as the empty choice. */
export function BrowserModeField<T extends BrowserMode | ''>({ value, onChange, allowDefault = false }: { value: T; onChange: (v: T) => void; allowDefault?: boolean }) {
  return (
    <label>
      Browser mode
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {allowDefault && <option value="">Server default (BROWSER_MODE)</option>}
        <option value="playwright">Playwright (navigate, diagnostics)</option>
        <option value="manual">Manual (plain Chromium, for logins with human verification)</option>
      </select>
      <span className="muted small">Manual runs Chromium without an automation channel; you operate it only through the viewer.</span>
    </label>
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
