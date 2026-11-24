import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FingerprintIcon, ShieldCheckIcon } from 'lucide-react';
import type { StepUpInfo } from '@seal-msb/shared';
import { api, setStepUpHandler, type ApiRequestError } from '@/api';
import { passkeyErrorText, passkeysSupported, stepUpWithPasskey } from '@/passkey';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * SaaS: shown when the server answers STEP_UP_REQUIRED (delete a session, manage members,
 * add a passkey or 2FA after a while). After a correct answer the action is retried.
 */
export function StepUpDialog() {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<StepUpInfo | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setStepUpHandler(
      () =>
        new Promise<boolean>((resolve) => {
          resolver.current = resolve;
          setValue('');
          setError(null);
          setInfo(null);
          setOpen(true);
          api
            .stepUpInfo()
            .then(setInfo)
            .catch((e: Error) => setError(e.message));
        }),
    );
    return () => setStepUpHandler(null);
  }, []);

  const finish = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  const code = info?.methods.includes('code') ?? false;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      finish(true);
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.status === 429 ? 'Terlalu banyak percobaan. Tunggu beberapa menit.' : ae.status ? ae.message : passkeyErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.stepUp(code ? { code: value.trim() } : { password: value }));
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && finish(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheckIcon className="size-5 text-primary" />
            Konfirmasi bahwa ini Anda
          </DialogTitle>
          <DialogDescription>Aksi ini penting, jadi kami minta konfirmasi sekali lagi. Setelah itu Anda tidak ditanya lagi selama beberapa menit.</DialogDescription>
        </DialogHeader>
        <form id="step-up-form" className="flex flex-col gap-3" onSubmit={submit}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {info?.methods.includes('passkey') && passkeysSupported() && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void run(stepUpWithPasskey)}>
              <FingerprintIcon data-icon="inline-start" />
              Pakai passkey
            </Button>
          )}
          {info && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="step-up-value">{code ? 'Kode dari aplikasi authenticator (atau kode cadangan)' : 'Password Anda'}</Label>
              <Input
                id="step-up-value"
                type={code ? 'text' : 'password'}
                inputMode={code ? 'numeric' : undefined}
                autoComplete={code ? 'one-time-code' : 'current-password'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className={code ? 'max-w-[220px] font-mono tracking-widest' : undefined}
                autoFocus
                required
              />
            </div>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => finish(false)}>
            Batal
          </Button>
          <Button type="submit" form="step-up-form" disabled={busy || !info || !value}>
            {busy ? 'Memeriksa…' : 'Konfirmasi'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
