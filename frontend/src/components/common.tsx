import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertCircleIcon, RotateCwIcon } from 'lucide-react';
import { BROWSER_NAMES, type BrowserKind, type BrowserMode, type InstalledBrowser, type SessionState } from '@seal-msb/shared';
import { cn } from '@/lib/utils';
import { sessionInitials } from '@/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// ------------------------------------------------------------------ identity and status

/** Four squares, two filled: the product mark from the redesign canvas. */
export function Logo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden="true" className={className}>
      <rect x="1" y="1" width="9" height="9" rx="2" fill="var(--primary)" />
      <rect x="12" y="1" width="9" height="9" rx="2" fill="none" stroke="var(--primary)" strokeWidth="1.5" />
      <rect x="1" y="12" width="9" height="9" rx="2" fill="none" stroke="var(--primary)" strokeWidth="1.5" />
      <rect x="12" y="12" width="9" height="9" rx="2" fill="var(--primary)" />
    </svg>
  );
}

/** Amber-outlined session ID square: the identity motif reused in tiles, tabs, rails and tables. */
/** Ids made by the server (SaaS) are random, so the badge then shows the initials of the session name. */
const SERVER_ID = /^[0-9a-f]{32}$/;

export function SessionId({ id, label, className }: { id: string; label?: string; className?: string }) {
  const short = label && SERVER_ID.test(id) ? label : id;
  return (
    <span
      title={`ID ${id}`}
      className={cn(
        'inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md border border-primary px-1 font-mono text-[13px] font-medium text-primary',
        className,
      )}
    >
      {sessionInitials(short)}
    </span>
  );
}

export const STATE_META: Record<SessionState, { label: string; dot: string }> = {
  RUNNING: { label: 'Berjalan', dot: 'bg-ok' },
  STARTING: { label: 'Memulai', dot: 'bg-warn' },
  STOPPING: { label: 'Menghentikan', dot: 'bg-warn' },
  STOPPED: { label: 'Berhenti', dot: 'bg-idle' },
  CRASHED: { label: 'Crash', dot: 'bg-bad' },
  ERROR: { label: 'Error', dot: 'bg-bad' },
};

export function Dot({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('size-[7px] shrink-0 rounded-full', className)} />;
}

export function StatusBadge({ state, className }: { state: SessionState; className?: string }) {
  const m = STATE_META[state];
  return (
    <Badge className={className} data-state={state}>
      <Dot className={m.dot} />
      {m.label}
    </Badge>
  );
}

// ------------------------------------------------------------------ meters, loading, errors

export function meterTone(p: number): string {
  return p >= 90 ? 'bg-bad' : p >= 75 ? 'bg-warn' : 'bg-ok';
}

/** Label left, value right, thin bar below. */
export function Meter({ label, value, percent, className }: { label: ReactNode; value?: ReactNode; percent: number; className?: string }) {
  const p = Math.max(0, Math.min(100, percent));
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex justify-between gap-3 text-[13px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono tnum">{value ?? `${p.toFixed(0)}%`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={typeof label === 'string' ? label : undefined}>
        <span className={cn('block h-full rounded-full transition-[width] duration-500', meterTone(p))} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

export function Loading({ label = 'Memuat…' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center justify-center gap-2.5 p-6 text-muted-foreground">
      <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      {label}
    </div>
  );
}

export function ErrorAlert({ title, error, detail, onRetry, className }: { title?: string; error: Error | string; detail?: string; onRetry?: () => void; className?: string }) {
  const message = typeof error === 'string' ? error : error.message;
  return (
    <Alert variant="destructive" className={className}>
      <AlertCircleIcon />
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription>
        <p className={title ? 'text-muted-foreground' : undefined}>{message}</p>
        {detail && <p className="font-mono text-xs text-muted-foreground">{detail}</p>}
        {onRetry && (
          <div className="mt-2">
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Coba lagi
            </Button>
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

// ------------------------------------------------------------------ browser choice

const BROWSER_NOTES: Record<BrowserKind, string> = {
  chromium: 'Bawaan server',
  chrome: 'Dengan codec media proprietary',
  brave: 'Shields bisa memblokir game',
  opera: 'Hanya mode Manual',
};

const BROWSER_HINTS: Partial<Record<BrowserKind, string>> = {
  brave: 'Jika game tidak termuat, matikan Shields untuk situs game lewat viewer (ikon singa di address bar).',
  opera: 'Login dengan verifikasi manusia dan WebGL belum diverifikasi di server.',
};

export function browserVersion(b: Pick<InstalledBrowser, 'version'>): string | null {
  return b.version?.match(/\d+(\.\d+)?/)?.[0] ?? null;
}

/** Radio cards for the browser of a session. Browsers that are not installed are shown disabled. */
export function BrowserPicker({ browsers, value, onChange }: { browsers: InstalledBrowser[]; value: BrowserKind; onChange: (v: BrowserKind) => void }) {
  const current = browsers.find((b) => b.kind === value);
  const hint = BROWSER_HINTS[value];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-2 text-[13px] font-medium">Browser</legend>
      <RadioGroup value={value} onValueChange={(v) => onChange(v as BrowserKind)} aria-label="Browser">
        {browsers.map((b) => (
          <Label
            key={b.kind}
            title={b.available ? (b.path ?? undefined) : 'Belum terpasang di server'}
            className={cn(
              'cursor-pointer gap-2.5 rounded-lg border bg-background px-3 py-2.5 font-normal leading-normal has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
              b.kind === value && 'border-pick bg-pick-bg',
              !b.available && 'cursor-not-allowed opacity-50',
            )}
          >
            <RadioGroupItem value={b.kind} disabled={!b.available} aria-label={b.name} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">{b.name}</span>
              <span className="text-xs text-muted-foreground">{b.available ? BROWSER_NOTES[b.kind] : 'Belum terpasang'}</span>
            </span>
            <span className="font-mono text-xs text-muted-foreground">{b.available ? (browserVersion(b) ?? '') : ''}</span>
          </Label>
        ))}
      </RadioGroup>
      {current && !current.available && <p className="m-0 text-xs text-bad">{current.name} belum terpasang; lihat halaman Sistem.</p>}
      {hint && <p className="m-0 text-xs text-muted-foreground">{hint}</p>}
    </fieldset>
  );
}

/** Playwright / Manual segmented control; modes the browser cannot run in are disabled (Opera: manual only). */
export function BrowserModeField({ value, onChange, allowed, id = 'browser-mode' }: { value: BrowserMode; onChange: (v: BrowserMode) => void; allowed?: BrowserMode[]; id?: string }) {
  const ok = (m: BrowserMode) => !allowed || allowed.includes(m);
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="text-[13px] font-medium">
        Mode browser
      </span>
      <ToggleGroup type="single" value={value} onValueChange={(v) => v && onChange(v as BrowserMode)} aria-labelledby={id} className="self-start">
        <ToggleGroupItem value="playwright" disabled={!ok('playwright')}>
          Playwright
        </ToggleGroupItem>
        <ToggleGroupItem value="manual" disabled={!ok('manual')}>
          Manual
        </ToggleGroupItem>
      </ToggleGroup>
      <p className="m-0 text-xs text-muted-foreground">
        {value === 'manual'
          ? 'Browser biasa tanpa kanal otomasi. Pakai ini untuk login dengan verifikasi manusia. Dioperasikan hanya lewat viewer.'
          : 'Bisa membuka halaman awal dan menjalankan rutin diagnostik dari dashboard.'}
      </p>
    </div>
  );
}

export function browserName(kind: BrowserKind): string {
  return BROWSER_NAMES[kind];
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
  const confirm = useCallback<ConfirmFn>((opts) => new Promise((resolve) => setState({ ...opts, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog open={!!state} onOpenChange={(open) => !open && close(false)}>
        {state && (
          <AlertDialogContent>
            <AlertDialogTitle>{state.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>{state.message}</div>
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => close(false)}>Batal</AlertDialogCancel>
              <AlertDialogAction variant={state.danger ? 'destructive' : 'default'} onClick={() => close(true)}>
                {state.confirmLabel ?? 'Lanjutkan'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

// ------------------------------------------------------------------ toasts
// Hand-rolled instead of sonner: sonner injects a <style> tag, which the
// server's Content-Security-Policy (style-src 'self') blocks.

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
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-end gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'pointer-events-auto flex w-full max-w-[340px] items-start gap-2.5 rounded-xl border bg-card px-3.5 py-3 text-[13px] shadow-2xl animate-in fade-in-0 slide-in-from-bottom-2',
              t.kind === 'error' && 'border-bad-border',
            )}
          >
            <Dot className={cn('mt-1.5', t.kind === 'error' ? 'bg-bad' : t.kind === 'success' ? 'bg-ok' : 'bg-primary')} />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastFn {
  return useContext(ToastContext);
}
