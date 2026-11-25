import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { KeyRoundIcon, LaptopIcon, LockIcon, MonitorIcon, SmartphoneIcon } from 'lucide-react';
import type { AdminAccount, AdminLogin } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { AccountShell, Panel } from '@/components/AccountShell';
import { ErrorAlert, Loading, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** "aktif sekarang", "terakhir aktif 5 menit lalu". */
export function lastActive(iso: string, now = Date.now()): string {
  const min = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (min < 2) return 'aktif sekarang';
  if (min < 60) return `terakhir aktif ${min} menit lalu`;
  if (min < 48 * 60) return `terakhir aktif ${Math.floor(min / 60)} jam lalu`;
  return `terakhir aktif ${Math.floor(min / 1440)} hari lalu`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
const hm = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

const errorText = (err: unknown) => {
  if (err instanceof ApiRequestError) {
    if (err.status === 429) return 'Terlalu banyak percobaan. Tunggu beberapa menit.';
    if (err.code === 'WRONG_PASSWORD') return 'Password saat ini salah.';
    if (err.code === 'VALIDATION_FAILED') return 'Password baru minimal 12 karakter.';
  }
  return (err as Error).message;
};

/** Standalone: change the admin password and see which browsers are logged in. */
export function AccountSecurityPage() {
  const [account, setAccount] = useState<AdminAccount | null>(null);
  const [logins, setLogins] = useState<AdminLogin[] | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);

  const load = () =>
    Promise.all([api.account(), api.logins()])
      .then(([a, l]) => {
        setAccount(a);
        setLogins(l.logins);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e));
  useEffect(() => {
    void load();
  }, []);

  return (
    <AccountShell title="Keamanan" description="Ganti password administrator dan lihat perangkat yang sedang masuk.">
      {loadError && <ErrorAlert title="Status keamanan tidak bisa dimuat" error={loadError} onRetry={() => void load()} />}
      {!(account && logins) && !loadError && <Loading />}
      {account && logins && (
        <>
          <Panel title="Cara masuk" id="ways-h">
            <PasswordRow account={account} onChanged={() => void load()} />
          </Panel>
          <DevicesPanel logins={logins} onChanged={() => void load()} />
          <Panel title="Lupa password?" id="forgot-h">
            <div className="flex items-start gap-3.5 px-4 py-4 text-[13px] text-muted-foreground sm:px-5">
              <KeyRoundIcon className="mt-0.5 size-5 shrink-0" />
              <p className="m-0">
                Atur password baru dari server: menu <strong className="text-foreground">Ganti password admin</strong> di installer Windows/macOS, atau buat hash baru dengan{' '}
                <code>npm run hash-password</code> lalu isi <code>ADMIN_PASSWORD_HASH</code> di file env dan restart. Password dari file env selalu menggantikan password yang
                diubah di halaman ini.
              </p>
            </div>
          </Panel>
        </>
      )}
    </AccountShell>
  );
}

function Row({ icon, title, sub, action, children }: { icon: ReactNode; title: string; sub: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b px-4 py-4 last:border-0 sm:px-5">
      <div className="flex items-center gap-3.5">
        <span className="text-muted-foreground [&>svg]:size-5">{icon}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15px] font-medium">{title}</span>
          <span className="text-[13px] text-muted-foreground">{sub}</span>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function PasswordRow({ account, onChanged }: { account: AdminAccount; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const reset = () => {
    setCurrent('');
    setNext('');
    setAgain('');
    setError(null);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setError('Password baru dan ulangannya tidak sama.');
    setBusy(true);
    setError(null);
    try {
      const res = await api.changePassword(current, next);
      setOpen(false);
      reset();
      toast('success', res.signedOut > 0 ? `Password diubah. ${res.signedOut} perangkat lain sudah dikeluarkan.` : 'Password diubah.');
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const sub =
    account.passwordSource === 'dashboard' && account.passwordChangedAt
      ? `Diubah ${day(account.passwordChangedAt)}, ${hm(account.passwordChangedAt)} dari dashboard`
      : 'Dari file env server (password saat instalasi)';
  return (
    <Row
      icon={<LockIcon />}
      title="Password"
      sub={sub}
      action={
        <Button variant="outline" size="sm" className="pointer-coarse:h-10" onClick={() => setOpen(true)}>
          <span className="sm:hidden">Ubah</span>
          <span className="max-sm:hidden">Ubah password</span>
        </Button>
      }
    >
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent>
          <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
            <DialogHeader>
              <DialogTitle>Ubah password</DialogTitle>
              <DialogDescription>Setelah diubah, perangkat lain yang sedang masuk akan keluar otomatis. Sesi browser tetap berjalan.</DialogDescription>
            </DialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-current">Password saat ini</Label>
              <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-new">Password baru</Label>
              <Input id="pw-new" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
              <span className="text-xs text-muted-foreground">Minimal 12 karakter. Kalimat pendek lebih mudah diingat.</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-again">Ulangi password baru</Label>
              <Input id="pw-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={busy || !current || next.length < 12 || !again}>
                {busy ? 'Menyimpan…' : 'Simpan password'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Row>
  );
}

function deviceIcon(label: string) {
  if (/iPhone|Android/.test(label)) return <SmartphoneIcon />;
  if (/macOS|Windows|Linux|ChromeOS/.test(label)) return <LaptopIcon />;
  return <MonitorIcon />;
}

function DevicesPanel({ logins, onChanged }: { logins: AdminLogin[]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const others = logins.filter((l) => !l.current);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast('success', done);
      onChanged();
    } catch (err) {
      toast('error', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const revokeAll = async () => {
    if (
      await confirm({
        title: `Keluarkan ${others.length} perangkat lain?`,
        message: 'Perangkat itu perlu masuk lagi. Viewer yang terbuka di sana akan terputus, sesi browser tetap berjalan.',
        confirmLabel: 'Keluarkan',
        danger: true,
      })
    )
      await run(() => api.revokeOtherLogins(), 'Perangkat lain sudah dikeluarkan.');
  };
  const sorted = [...logins].sort((a, b) => Number(b.current) - Number(a.current));
  return (
    <Panel
      title="Perangkat yang sedang masuk"
      id="devices-h"
      description="Tidak kenal salah satunya? Keluarkan, lalu ganti password. Restart server juga mengeluarkan semua perangkat."
      action={
        others.length > 0 && (
          <Button variant="outline" size="sm" className="border-bad-border text-bad hover:bg-bad/10 hover:text-bad max-sm:hidden" disabled={busy} onClick={() => void revokeAll()}>
            Keluarkan semua yang lain
          </Button>
        )
      }
    >
      <ul className="m-0 flex list-none flex-col p-0" data-testid="devices">
        {sorted.map((l) => (
          <li key={l.id} className="flex items-center gap-3.5 border-b px-4 py-3.5 last:border-0 sm:px-5">
            <span className="text-muted-foreground [&>svg]:size-5">{deviceIcon(l.label)}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-2 text-[15px] font-medium">
                {l.label}
                {l.current && <span className="rounded-md bg-primary/15 px-2 py-0.5 text-xs font-normal text-primary">Perangkat ini</span>}
              </span>
              <span className="text-[13px] text-muted-foreground">
                Masuk {day(l.createdAt)}, {hm(l.createdAt)} · {l.current ? 'aktif sekarang' : lastActive(l.lastSeenAt)}
              </span>
            </div>
            {!l.current && (
              <Button variant="outline" size="sm" className="pointer-coarse:h-10" disabled={busy} onClick={() => void run(() => api.revokeLogin(l.id), `${l.label} sudah dikeluarkan.`)}>
                Keluarkan
              </Button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <div className="border-t p-4 sm:hidden">
          <Button variant="outline" className="h-11 w-full border-bad-border text-bad hover:bg-bad/10 hover:text-bad" disabled={busy} onClick={() => void revokeAll()}>
            Keluarkan semua perangkat lain
          </Button>
        </div>
      )}
    </Panel>
  );
}
