import { useState, type FormEvent } from 'react';
import { SESSION_ID_PATTERN, type BrowserKind, type BrowserMode } from '@seal-msb/shared';
import { api } from '@/api';
import { usePolling } from '@/hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { BrowserModeField, BrowserPicker, Loading, useToast } from './common';

function suggestId(existing: string[]): string {
  for (const c of 'ABCDEFGH') if (!existing.includes(c)) return c;
  return '';
}

/** Why an ID cannot be used, or null when it can. */
export function idProblem(id: string, existing: string[]): string | null {
  if (!SESSION_ID_PATTERN.test(id)) return 'Gunakan 1 sampai 32 huruf, angka, "-" atau "_", diawali huruf atau angka.';
  if (existing.includes(id)) return `ID ${id} sudah dipakai sesi lain.`;
  return null;
}

/** "Sesi baru" side sheet. Mounted only while open, so every opening starts from a fresh form. */
export function CreateSessionSheet({ open, onOpenChange, existing, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; existing: string[]; onCreated: () => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby="new-session-desc">
        {open && <CreateSessionForm existing={existing} onDone={() => onOpenChange(false)} onCreated={onCreated} />}
      </SheetContent>
    </Sheet>
  );
}

function CreateSessionForm({ existing, onDone, onCreated }: { existing: string[]; onDone: () => void; onCreated: () => void }) {
  const [id, setId] = useState(() => suggestId(existing));
  const [label, setLabel] = useState('');
  const [autoStart, setAutoStart] = useState(false);
  const browsers = usePolling(() => api.browsers(), 60000);
  const settings = usePolling(() => api.settings(), 60000);
  const [browserChoice, setBrowserChoice] = useState<BrowserKind | null>(null);
  const [modeChoice, setModeChoice] = useState<BrowserMode | null>(null);
  const browser = browserChoice ?? browsers.data?.defaultBrowser ?? 'chromium';
  const modes = browsers.data?.browsers.find((b) => b.kind === browser)?.modes;
  const preferred = modeChoice ?? settings.data?.defaultBrowserMode ?? 'playwright';
  // a browser limited to one mode (Opera: manual) gets that mode
  const mode: BrowserMode = modes && !modes.includes(preferred) && modes[0] ? modes[0] : preferred;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const problem = idProblem(id, existing);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      await api.createSession({ id, label: label.trim() || undefined, autoStart, browserMode: mode, browser });
      toast('success', `Sesi ${id} dibuat`);
      onCreated();
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => void submit(e)}>
      <SheetHeader>
        <SheetTitle>Sesi baru</SheetTitle>
        <SheetDescription id="new-session-desc">Setiap sesi punya profil browser sendiri, jadi login dan cookie tidak tercampur.</SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-id">ID</Label>
            <Input
              id="new-id"
              className="font-mono"
              value={id}
              onChange={(e) => setId(e.target.value)}
              maxLength={32}
              required
              aria-invalid={!!problem}
              aria-describedby="new-id-msg"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-label">
              Label <span className="font-normal text-muted-foreground">(opsional)</span>
            </Label>
            <Input id="new-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} placeholder="mis. Akun utama" />
          </div>
          <div id="new-id-msg" className="col-span-full">
            {problem && id !== '' ? (
              <p role="alert" className="m-0 text-xs text-bad">
                {problem}
              </p>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">Huruf, angka, &quot;-&quot; atau &quot;_&quot;, maksimal 32 karakter. ID tidak bisa diubah setelah dibuat.</p>
            )}
          </div>
        </div>

        {browsers.data ? <BrowserPicker browsers={browsers.data.browsers} value={browser} onChange={setBrowserChoice} /> : <Loading label="Memuat daftar browser…" />}

        <BrowserModeField id="new-mode" value={mode} onChange={setModeChoice} allowed={modes} />

        <div className="flex items-start gap-3">
          <Switch id="new-auto" checked={autoStart} onCheckedChange={setAutoStart} aria-describedby="new-auto-help" />
          <div className="flex flex-col gap-1">
            <Label htmlFor="new-auto">Mulai otomatis saat server menyala</Label>
            <p id="new-auto-help" className="m-0 text-xs text-muted-foreground">
              Berguna untuk akun yang harus selalu online.
            </p>
          </div>
        </div>
      </div>

      <SheetFooter>
        <SheetClose asChild>
          <Button type="button" variant="outline">
            Batal
          </Button>
        </SheetClose>
        <Button type="submit" disabled={busy || !!problem}>
          {busy ? 'Membuat…' : 'Buat sesi'}
        </Button>
      </SheetFooter>
    </form>
  );
}
