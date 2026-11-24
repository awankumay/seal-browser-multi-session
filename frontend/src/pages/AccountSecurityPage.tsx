import { useEffect, useState, type FormEvent } from 'react';
import { FingerprintIcon, ShieldCheckIcon, ShieldIcon } from 'lucide-react';
import QRCode from 'qrcode';
import type { MfaSetup, MfaStatus, Passkey } from '@seal-msb/shared';
import { addPasskey, passkeyErrorText, passkeysSupported } from '@/passkey';
import { useConfirm } from '@/components/common';
import { api, ApiRequestError } from '@/api';
import { ErrorAlert, Loading } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** SaaS: the user's own two-step verification (TOTP). */
export function AccountSecurityPage() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [setup, setSetup] = useState<(MfaSetup & { qr: string }) | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [disabling, setDisabling] = useState(false);

  const load = () =>
    api
      .mfaStatus()
      .then((s) => {
        setStatus(s);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e));
  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.status === 429 ? 'Terlalu banyak percobaan. Tunggu beberapa menit.' : ae.message);
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const s = await api.mfaSetup();
      setSetup({ ...s, qr: await QRCode.toDataURL(s.uri, { margin: 1, width: 200 }) });
      setCode('');
    });

  const enable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.mfaEnable(code.trim());
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode('');
      await load();
    });
  };

  const disable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.mfaDisable(code.trim());
      setDisabling(false);
      setCode('');
      setCodes(null);
      await load();
    });
  };

  return (
    <>
      <div>
        <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-2xl">Keamanan akun</h1>
        <p className="m-0 mt-0.5 text-[13px] text-muted-foreground sm:text-sm">Lindungi akun dengan verifikasi 2 langkah (kode dari HP) atau passkey, supaya password saja tidak cukup untuk masuk.</p>
      </div>

      {loadError && <ErrorAlert title="Status keamanan tidak bisa dimuat" error={loadError} onRetry={() => void load()} />}
      {!status && !loadError && <Loading />}

      {status && (
        <section className="flex max-w-xl flex-col gap-4 rounded-xl border bg-card p-4 sm:p-5">
          <div className="flex items-center gap-2.5">
            {status.enabled ? <ShieldCheckIcon className="size-5 text-emerald-500" /> : <ShieldIcon className="size-5 text-muted-foreground" />}
            <h2 className="m-0 text-base font-semibold">Verifikasi 2 langkah</h2>
            <Badge className={`ml-auto ${status.enabled ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : ''}`} {...(status.enabled ? {} : { variant: 'secondary' as const })}>
              {status.enabled ? 'Aktif' : 'Belum aktif'}
            </Badge>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {codes && (
            <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="m-0 text-[13px] font-medium">Simpan kode cadangan ini sekarang. Masing-masing bisa dipakai sekali bila HP Anda hilang. Kode ini tidak akan ditampilkan lagi.</p>
              <ul className="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-[13px]" data-testid="recovery-codes">
                {codes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <Button size="sm" variant="outline" className="self-start" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
                Salin semua
              </Button>
            </div>
          )}

          {!status.enabled && !setup && (
            <>
              <p className="m-0 text-[13px] text-muted-foreground">Pakai aplikasi authenticator seperti Google Authenticator, Microsoft Authenticator, Aegis, atau 1Password.</p>
              <Button className="self-start" disabled={busy} onClick={() => void start()}>
                Aktifkan verifikasi 2 langkah
              </Button>
            </>
          )}

          {setup && (
            <form className="flex flex-col gap-3" onSubmit={enable}>
              <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px]">
                <li>Buka aplikasi authenticator, pilih tambah akun, lalu pindai kode QR ini.</li>
                <li>Masukkan 6 digit yang muncul di aplikasi.</li>
              </ol>
              <img src={setup.qr} alt="Kode QR verifikasi 2 langkah" width={200} height={200} className="rounded-md bg-white p-1" />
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
                <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
                  Batal
                </Button>
              </div>
            </form>
          )}

          {status.enabled && !disabling && (
            <>
              <p className="m-0 text-[13px] text-muted-foreground">
                Sisa kode cadangan: <span className="font-mono text-foreground">{status.recoveryCodesLeft}</span>. Perangkat lain yang login tanpa kode sudah dikeluarkan saat fitur ini diaktifkan.
              </p>
              <Button variant="outline" className="self-start" onClick={() => setDisabling(true)}>
                Matikan
              </Button>
            </>
          )}

          {status.enabled && disabling && (
            <form className="flex flex-col gap-3" onSubmit={disable}>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mfa-off">Masukkan kode dari aplikasi atau kode cadangan untuk mematikan</Label>
                <Input id="mfa-off" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-[240px] font-mono" required />
              </div>
              <div className="flex gap-2">
                <Button type="submit" variant="destructive" disabled={busy || code.trim().length < 6}>
                  Matikan verifikasi 2 langkah
                </Button>
                <Button type="button" variant="ghost" onClick={() => setDisabling(false)}>
                  Batal
                </Button>
              </div>
            </form>
          )}
        </section>
      )}

      <PasskeySection />
    </>
  );
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : 'belum pernah');

/** Passkeys: sign in with the phone's or laptop's fingerprint, face or PIN instead of a password. */
function PasskeySection() {
  const [list, setList] = useState<Passkey[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  const supported = passkeysSupported();
  const load = () =>
    api
      .passkeys()
      .then((r) => setList(r.passkeys))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof ApiRequestError ? (err.code === 'STEP_UP_REQUIRED' ? 'Konfirmasi dibatalkan.' : err.message) : passkeyErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p: Passkey) => {
    if (await confirm({ title: `Hapus passkey "${p.name}"?`, message: 'Perangkat itu tidak bisa dipakai untuk masuk lagi.', confirmLabel: 'Hapus', danger: true })) await run(() => api.removePasskey(p.id));
  };
  return (
    <section className="flex max-w-xl flex-col gap-3 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="passkey-h">
      <div className="flex items-center gap-2.5">
        <FingerprintIcon className={`size-5 ${list?.length ? 'text-emerald-500' : 'text-muted-foreground'}`} />
        <h2 id="passkey-h" className="m-0 text-base font-semibold">
          Passkey
        </h2>
      </div>
      <p className="m-0 text-[13px] text-muted-foreground">Masuk dengan sidik jari, wajah, atau PIN HP/laptop, tanpa password dan tanpa kode. Passkey hanya bekerja di situs ini, jadi tidak bisa dicuri lewat situs palsu.</p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {list && list.length > 0 && (
        <ul className="m-0 flex list-none flex-col divide-y rounded-lg border p-0" data-testid="passkeys">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{p.name}</div>
                <div className="text-xs text-muted-foreground">Dipakai terakhir: {fmt(p.lastUsedAt)}</div>
              </div>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(p)}>
                Hapus
              </Button>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await addPasskey(name.trim() || undefined);
              setName('');
            });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="passkey-name">Nama perangkat (opsional)</Label>
            <Input id="passkey-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Mis. HP Dewi" className="w-[220px]" />
          </div>
          <Button type="submit" disabled={busy}>
            Tambah passkey
          </Button>
        </form>
      ) : (
        <p className="m-0 text-[13px] text-muted-foreground">Browser ini belum mendukung passkey.</p>
      )}
    </section>
  );
}
