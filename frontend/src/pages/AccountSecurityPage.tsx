import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { FingerprintIcon, KeyRoundIcon, LaptopIcon, LockIcon, MonitorIcon, MoreHorizontalIcon, SmartphoneIcon } from 'lucide-react';
import QRCode from 'qrcode';
import type { AccountActivity, AccountProfile, LoginDevice, MfaSetup, MfaStatus, Passkey } from '@seal-msb/shared';
import { addPasskey, passkeyErrorText, passkeysSupported } from '@/passkey';
import { api, ApiRequestError } from '@/api';
import { cn } from '@/lib/utils';
import { AccountShell, Panel } from '@/components/AccountShell';
import { ErrorAlert, Loading, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

// ------------------------------------------------------------------ time text

const hm = (d: Date) => d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "Hari ini 11.20", "Kemarin 09.05", "24 Nov 2026, 11.20". */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return `Hari ini ${hm(d)}`;
  if (sameDay(d, new Date(now.getTime() - 86400_000))) return `Kemarin ${hm(d)}`;
  return `${d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}, ${hm(d)}`;
}

/** "aktif sekarang", "terakhir aktif 5 menit lalu". */
export function lastActive(iso: string, now = Date.now()): string {
  const min = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (min < 2) return 'aktif sekarang';
  if (min < 60) return `terakhir aktif ${min} menit lalu`;
  if (min < 48 * 60) return `terakhir aktif ${Math.floor(min / 60)} jam lalu`;
  return `terakhir aktif ${Math.floor(min / 1440)} hari lalu`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

const METHOD_TEXT: Record<NonNullable<LoginDevice['method']>, string> = { password: 'Masuk dengan password', code: 'Masuk dengan password + kode', passkey: 'Masuk dengan passkey' };

export function activityText(a: AccountActivity): string {
  const failed = a.result !== 'ok';
  switch (a.action) {
    case 'auth.login':
      return a.result === 'failed' ? 'Percobaan masuk dengan password salah' : a.result === 'denied' ? 'Percobaan masuk ditolak' : 'Masuk ke akun';
    case 'auth.locked':
      return 'Login dikunci 15 menit karena banyak percobaan salah';
    case 'auth.password_change':
      return failed ? 'Gagal ganti password: password lama salah' : 'Password diubah';
    case 'auth.password_reset':
      return 'Password diatur ulang lewat e-mail';
    case 'mfa.enable':
      return 'Verifikasi 2 langkah diaktifkan';
    case 'mfa.disable':
      return 'Verifikasi 2 langkah dimatikan';
    case 'mfa.admin_reset':
      return 'Verifikasi 2 langkah direset oleh admin';
    case 'mfa.recovery_code_used':
      return 'Kode cadangan dipakai untuk masuk';
    case 'passkey.add':
      return 'Passkey ditambahkan';
    case 'passkey.remove':
      return 'Passkey dihapus';
    case 'auth.logins_revoked':
      return 'Perangkat lain dikeluarkan';
    default:
      return a.action;
  }
}

const errorText = (err: unknown) => {
  if (err instanceof ApiRequestError) {
    if (err.status === 429) return 'Terlalu banyak percobaan. Tunggu beberapa menit.';
    if (err.code === 'STEP_UP_REQUIRED') return 'Konfirmasi dibatalkan.';
    return err.message;
  }
  return passkeyErrorText(err);
};

// ------------------------------------------------------------------ page

/** SaaS: how this account signs in, where it is signed in, and what happened lately. */
export function AccountSecurityPage() {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [mfa, setMfa] = useState<MfaStatus | null>(null);
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [logins, setLogins] = useState<LoginDevice[] | null>(null);
  const [activity, setActivity] = useState<AccountActivity[] | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);

  const load = () =>
    Promise.all([api.profile(), api.mfaStatus(), api.passkeys(), api.logins(), api.activity()])
      .then(([p, m, k, l, a]) => {
        setProfile(p);
        setMfa(m);
        setPasskeys(k.passkeys);
        setLogins(l.logins);
        setActivity(a.activity);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e));
  useEffect(() => {
    void load();
  }, []);

  const ready = profile && mfa && passkeys && logins && activity;
  return (
    <AccountShell title="Keamanan" description="Atur cara masuk dan lihat perangkat yang sedang memakai akun Anda.">
      {loadError && <ErrorAlert title="Status keamanan tidak bisa dimuat" error={loadError} onRetry={() => void load()} />}
      {!ready && !loadError && <Loading />}
      {ready && (
        <>
          <ScoreCard
            mfa={mfa.enabled}
            passkeys={passkeys.length}
            onEnableMfa={() => {
              document.getElementById('mfa-row')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              document.getElementById('mfa-start')?.click();
            }}
          />
          <Panel title="Cara masuk" id="ways-h">
            <PasswordRow changedAt={profile.passwordChangedAt} createdAt={profile.createdAt} onChanged={() => void load()} />
            <MfaRow status={mfa} onChanged={() => void load()} />
            <PasskeyRow list={passkeys} onChanged={() => void load()} />
          </Panel>
          <DevicesPanel logins={logins} onChanged={() => void load()} />
          <Panel title="Aktivitas terakhir" id="activity-h">
            {activity.length === 0 ? (
              <p className="m-0 px-4 py-4 text-[13px] text-muted-foreground sm:px-5">Belum ada aktivitas.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0" data-testid="activity">
                {activity.map((a, i) => (
                  <li key={i} className="flex flex-col gap-0.5 border-b px-4 py-3 last:border-0 sm:flex-row sm:gap-6 sm:px-5">
                    <span className="shrink-0 text-[13px] text-muted-foreground sm:w-[150px]">{when(a.at)}</span>
                    <span className={cn('text-sm', a.result !== 'ok' && 'text-bad')}>{activityText(a)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </AccountShell>
  );
}

function ScoreCard({ mfa, passkeys, onEnableMfa }: { mfa: boolean; passkeys: number; onEnableMfa: () => void }) {
  const checks = [
    { label: 'Password', ok: true },
    { label: 'Verifikasi 2 langkah', ok: mfa },
    { label: passkeys > 0 ? `${passkeys} passkey` : 'Passkey', ok: passkeys > 0 },
  ];
  const score = checks.filter((c) => c.ok).length;
  const level = score === 3 ? 'Kuat' : score === 2 ? 'Baik' : 'Dasar';
  const tone = score === 3 ? 'bg-ok' : score === 2 ? 'bg-ok' : 'bg-primary';
  return (
    <section className="flex flex-col gap-3.5 rounded-xl border bg-card px-4 py-4 sm:px-5" aria-label="Perlindungan akun">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-base font-semibold">Perlindungan akun: {level}</span>
        <span className="text-[13px] text-muted-foreground">{score} dari 3 aktif</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5" aria-hidden="true">
        {checks.map((c, i) => (
          <div key={i} className={cn('h-1.5 rounded-full', i < score ? tone : 'bg-muted')} />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1.5 p-0 text-[13px]">
        {checks.map((c) => (
          <li key={c.label} className={c.ok ? 'text-ok' : 'text-muted-foreground'}>
            {c.ok ? '✓' : '○'} {c.label}
          </li>
        ))}
      </ul>
      {!mfa ? (
        <div className="flex flex-col gap-3 border-t pt-3.5 sm:flex-row sm:items-center">
          <p className="m-0 flex-1 text-[13px] text-primary">Aktifkan verifikasi 2 langkah supaya password saja tidak cukup untuk masuk.</p>
          <Button className="h-11 sm:h-9" onClick={onEnableMfa}>
            Aktifkan 2 langkah
          </Button>
        </div>
      ) : passkeys === 0 ? (
        <p className="m-0 border-t pt-3.5 text-[13px] text-muted-foreground">Tambahkan passkey agar bisa masuk dengan sidik jari atau wajah, tanpa mengetik password.</p>
      ) : null}
    </section>
  );
}

function Row({ icon, title, sub, action, children, id }: { icon: ReactNode; title: string; sub: ReactNode; action?: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div id={id} className="flex flex-col gap-3 border-b px-4 py-4 last:border-0 sm:px-5">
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

// ------------------------------------------------------------------ password

function PasswordRow({ changedAt, createdAt, onChanged }: { changedAt: string | null; createdAt: string; onChanged: () => void }) {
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
      await api.changePassword(current, next);
      setOpen(false);
      reset();
      toast('success', 'Password diubah. Perangkat lain sudah dikeluarkan.');
      onChanged();
    } catch (err) {
      setError(err instanceof ApiRequestError && err.code === 'VALIDATION_FAILED' ? 'Password baru minimal 12 karakter.' : errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row
      icon={<LockIcon />}
      title="Password"
      sub={`${changedAt ? `Diubah ${day(changedAt)}` : `Dibuat ${day(createdAt)}`} · dicek terhadap daftar password bocor`}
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
              <DialogDescription>Setelah diubah, semua perangkat lain keluar otomatis dan Anda mendapat e-mail pemberitahuan.</DialogDescription>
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

// ------------------------------------------------------------------ two-step verification

function MfaRow({ status, onChanged }: { status: MfaStatus; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<(MfaSetup & { qr: string }) | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    run(async () => {
      const s = await api.mfaSetup();
      setSetup({ ...s, qr: await QRCode.toDataURL(s.uri, { margin: 1, width: 200 }) });
      setCode('');
      setOpen(true);
    });

  const enable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.mfaEnable(code.trim());
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode('');
      setOpen(false);
      onChanged();
    });
  };
  const disable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.mfaDisable(code.trim());
      setCode('');
      setCodes(null);
      setOpen(false);
      onChanged();
    });
  };
  const close = () => {
    setSetup(null);
    setCode('');
    setError(null);
    setOpen(false);
  };

  return (
    <Row
      id="mfa-row"
      icon={<SmartphoneIcon />}
      title="Verifikasi 2 langkah"
      sub={status.enabled ? <span className="text-ok">Aktif · sisa {status.recoveryCodesLeft} kode cadangan</span> : 'Belum aktif · kode 6 digit dari aplikasi authenticator saat masuk'}
      action={
        !open &&
        (status.enabled ? (
          <Button variant="outline" size="sm" className="pointer-coarse:h-10" onClick={() => setOpen(true)}>
            Matikan
          </Button>
        ) : (
          <Button id="mfa-start" size="sm" className="pointer-coarse:h-10" disabled={busy} onClick={() => void start()}>
            Aktifkan
          </Button>
        ))
      }
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {codes && (
        <div className="flex flex-col gap-2 rounded-lg border border-primary/40 bg-primary/10 p-3">
          <p className="m-0 text-[13px] font-medium">Simpan kode cadangan ini sekarang. Masing-masing bisa dipakai sekali bila HP Anda hilang. Kode ini tidak akan ditampilkan lagi.</p>
          <ul className="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-[13px]" data-testid="recovery-codes">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
              Salin semua
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCodes(null)}>
              Sudah saya simpan
            </Button>
          </div>
        </div>
      )}
      {open && setup && (
        <form className="flex flex-col gap-3 rounded-lg border p-3.5 sm:ml-9" onSubmit={enable}>
          <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px]">
            <li>Buka Google Authenticator, Microsoft Authenticator, Aegis, atau 1Password, lalu pindai kode QR ini.</li>
            <li>Masukkan 6 digit yang muncul di aplikasi.</li>
          </ol>
          <img src={setup.qr} alt="Kode QR verifikasi 2 langkah" width={180} height={180} className="rounded-md bg-white p-1" />
          <p className="m-0 text-xs text-muted-foreground">
            Tidak bisa memindai? Masukkan kunci ini: <span className="select-all break-all font-mono text-foreground">{setup.secret}</span>
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mfa-code">Kode dari aplikasi</Label>
            <Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-[200px] font-mono tracking-widest" required />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || code.trim().length !== 6}>
              Aktifkan
            </Button>
            <Button type="button" variant="ghost" onClick={close}>
              Batal
            </Button>
          </div>
        </form>
      )}
      {open && status.enabled && (
        <form className="flex flex-col gap-3 rounded-lg border p-3.5 sm:ml-9" onSubmit={disable}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mfa-off">Masukkan kode dari aplikasi atau kode cadangan untuk mematikan</Label>
            <Input id="mfa-off" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-[240px] font-mono" required />
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant="destructive" disabled={busy || code.trim().length < 6}>
              Matikan verifikasi 2 langkah
            </Button>
            <Button type="button" variant="ghost" onClick={close}>
              Batal
            </Button>
          </div>
        </form>
      )}
    </Row>
  );
}

// ------------------------------------------------------------------ passkeys

function PasskeyRow({ list, onChanged }: { list: Passkey[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  const supported = passkeysSupported();
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p: Passkey) => {
    if (await confirm({ title: `Hapus passkey "${p.name}"?`, message: 'Perangkat itu tidak bisa dipakai untuk masuk lagi.', confirmLabel: 'Hapus', danger: true })) await run(() => api.removePasskey(p.id));
  };
  return (
    <Row
      icon={<FingerprintIcon />}
      title="Passkey"
      sub={list.length ? <span className="text-ok">{list.length} aktif · masuk dengan sidik jari, wajah, atau PIN</span> : 'Masuk dengan sidik jari, wajah, atau PIN perangkat. Tanpa password dan kode.'}
      action={
        supported && (
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-10"
            onClick={() => {
              setName('');
              setError(null);
              setAdding(true);
            }}
          >
            + Tambah
          </Button>
        )
      }
    >
      {!supported && <p className="m-0 text-[13px] text-muted-foreground sm:ml-9">Browser ini belum mendukung passkey.</p>}
      {error && !adding && !renaming && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {list.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0 sm:ml-9" data-testid="passkeys">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-2.5 rounded-lg border py-1.5 pl-3 pr-1.5">
              <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{p.name}</span>
                <span className="text-xs text-muted-foreground">
                  Dibuat {day(p.createdAt)} · {p.lastUsedAt ? `dipakai ${when(p.lastUsedAt).toLowerCase()}` : 'belum pernah dipakai masuk'}
                </span>
              </div>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-10" aria-label={`Opsi passkey ${p.name}`}>
                    <MoreHorizontalIcon />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-44 gap-0.5 p-1">
                  <Button
                    variant="ghost"
                    className="justify-start"
                    onClick={() => {
                      setName(p.name);
                      setError(null);
                      setRenaming(p);
                    }}
                  >
                    Ganti nama
                  </Button>
                  <Button variant="ghost" className="justify-start text-bad hover:text-bad" disabled={busy} onClick={() => void remove(p)}>
                    Hapus
                  </Button>
                </PopoverContent>
              </Popover>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={adding || renaming !== null} onOpenChange={(o) => !o && (setAdding(false), setRenaming(null))}>
        <DialogContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                const ok = renaming ? await run(() => api.renamePasskey(renaming.id, name.trim())) : await run(() => addPasskey(name.trim() || undefined));
                if (ok) {
                  setAdding(false);
                  setRenaming(null);
                }
              })();
            }}
          >
            <DialogHeader>
              <DialogTitle>{renaming ? 'Ganti nama passkey' : 'Tambah passkey'}</DialogTitle>
              <DialogDescription>{renaming ? 'Beri nama yang mudah dikenali, mis. perangkat pemiliknya.' : 'Browser akan meminta sidik jari, wajah, atau PIN perangkat ini. Passkey hanya bekerja di situs ini.'}</DialogDescription>
            </DialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="passkey-name">{renaming ? 'Nama' : 'Nama perangkat (opsional)'}</Label>
              <Input id="passkey-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Mis. Laptop Dewi" required={renaming !== null} />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => (setAdding(false), setRenaming(null))}>
                Batal
              </Button>
              <Button type="submit" disabled={busy || (renaming !== null && !name.trim())}>
                {renaming ? 'Simpan' : busy ? 'Menunggu perangkat…' : 'Lanjut'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Row>
  );
}

// ------------------------------------------------------------------ devices

function deviceIcon(label: string) {
  if (/iPhone|Android/.test(label)) return <SmartphoneIcon />;
  if (/macOS|Windows|Linux|ChromeOS/.test(label)) return <LaptopIcon />;
  return <MonitorIcon />;
}

function DevicesPanel({ logins, onChanged }: { logins: LoginDevice[]; onChanged: () => void }) {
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
    if (await confirm({ title: `Keluarkan ${others.length} perangkat lain?`, message: 'Perangkat itu perlu masuk lagi. Viewer yang terbuka di sana akan terputus, sesi browser tetap berjalan.', confirmLabel: 'Keluarkan', danger: true }))
      await run(() => api.revokeOtherLogins(), 'Perangkat lain sudah dikeluarkan.');
  };
  // Current login first, then the newest.
  const sorted = [...logins].sort((a, b) => Number(b.current) - Number(a.current));
  return (
    <Panel
      title="Perangkat yang sedang masuk"
      id="devices-h"
      description="Tidak kenal salah satunya? Keluarkan, lalu ganti password."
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
                {l.method ? `${METHOD_TEXT[l.method]} · ` : ''}
                {l.current ? 'aktif sekarang' : lastActive(l.lastSeenAt)}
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
