import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { PASSWORD_MIN } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { Link } from '@/router';
import { Logo } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Public SaaS pages (register, verify, forgot/reset password, accept invite). */

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <main className="flex w-full max-w-[380px] flex-col gap-5">
        <div className="flex flex-col items-start gap-3">
          <Logo size={36} />
          <div>
            <h1 className="m-0 text-[22px] font-semibold">{title}</h1>
            {subtitle && <p className="m-0 mt-1 text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        {children}
        {footer && <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">{footer}</div>}
      </main>
    </div>
  );
}

export function Field({ id, label, hint, ...rest }: { id: string; label: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...rest} />
      {hint && <p className="m-0 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function errorText(err: unknown): string {
  const e = err as ApiRequestError;
  if (e.status === 429) return 'Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.';
  if (e.code === 'INVALID_TOKEN') return 'Link tidak valid, sudah dipakai, atau kedaluwarsa. Minta link baru.';
  if (e.code === 'BAD_REQUEST' && /Password minimal/.test(e.message)) return `Password minimal ${PASSWORD_MIN} karakter.`;
  return e.message;
}

function Problem({ error }: { error: string | null }) {
  return error ? (
    <Alert variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null;
}

function Done({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** Reads ?token= once and removes it from the address bar and history. */
function useLinkToken(): string {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  return token;
}

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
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
  return { busy, error, submit };
}

const toLogin = (
  <Link to="/login" className="text-primary">
    Kembali ke halaman masuk
  </Link>
);

export function RegisterPage() {
  const [form, setForm] = useState({ email: '', password: '', displayName: '', tenantName: '' });
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const { busy, error, submit } = useSubmit(async () => {
    await api.register(form);
    setDone(true);
  });
  return (
    <AuthShell title="Daftar akun baru" subtitle="Satu akun = satu tenant. Sesi browser Anda tidak bisa dilihat pengguna lain." footer={toLogin}>
      {done ? (
        <Done>
          Cek e-mail <b>{form.email}</b> dan buka link verifikasi (berlaku 24 jam). Setelah itu Anda bisa masuk.
        </Done>
      ) : (
        <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          <Problem error={error} />
          <Field id="reg-name" label="Nama Anda" autoComplete="name" value={form.displayName} onChange={set('displayName')} required maxLength={80} />
          <Field id="reg-tenant" label="Nama tenant / guild" value={form.tenantName} onChange={set('tenantName')} required maxLength={80} />
          <Field id="reg-email" label="E-mail" type="email" autoComplete="email" value={form.email} onChange={set('email')} required />
          <Field id="reg-pass" label="Password" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} required minLength={PASSWORD_MIN} hint={`Minimal ${PASSWORD_MIN} karakter. Jangan pakai password akun game Anda.`} />
          <Button type="submit" disabled={busy}>
            {busy ? 'Mendaftar…' : 'Daftar'}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const token = useLinkToken();
  const [state, setState] = useState<'busy' | 'ok' | 'error'>('busy');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api
      .verifyEmail(token)
      .then(() => setState('ok'))
      .catch((err) => {
        setError(errorText(err));
        setState('error');
      });
  }, [token]);
  return (
    <AuthShell title="Verifikasi e-mail" footer={toLogin}>
      {state === 'busy' && <p className="m-0 text-muted-foreground">Memeriksa link…</p>}
      {state === 'ok' && <Done>E-mail sudah terverifikasi. Silakan masuk.</Done>}
      {state === 'error' && <Problem error={error} />}
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, submit } = useSubmit(async () => {
    await api.forgotPassword(email);
    setDone(true);
  });
  return (
    <AuthShell title="Lupa password" subtitle="Kami kirim link untuk membuat password baru." footer={toLogin}>
      {done ? (
        <Done>Jika ada akun dengan e-mail itu, link reset sudah dikirim (berlaku 30 menit).</Done>
      ) : (
        <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          <Problem error={error} />
          <Field id="forgot-email" label="E-mail" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          <Button type="submit" disabled={busy}>
            {busy ? 'Mengirim…' : 'Kirim link reset'}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

function NewPasswordForm({ submitLabel, withName, onSubmit }: { submitLabel: string; withName?: boolean; onSubmit: (password: string, name: string) => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [name, setName] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const { busy, error, submit } = useSubmit(() => onSubmit(password, name));
  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        setMismatch(password !== confirm);
        if (password === confirm) void submit();
      }}
    >
      <Problem error={mismatch ? 'Kedua password tidak sama.' : error} />
      {withName && <Field id="np-name" label="Nama Anda" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />}
      <Field id="np-pass" label="Password baru" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={PASSWORD_MIN} hint={`Minimal ${PASSWORD_MIN} karakter.`} />
      <Field id="np-confirm" label="Ulangi password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      <Button type="submit" disabled={busy}>
        {busy ? 'Menyimpan…' : submitLabel}
      </Button>
    </form>
  );
}

export function ResetPasswordPage() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  return (
    <AuthShell title="Buat password baru" subtitle="Semua perangkat yang sedang login akan keluar." footer={toLogin}>
      {done ? (
        <Done>Password sudah diganti. Silakan masuk dengan password baru.</Done>
      ) : (
        <NewPasswordForm
          submitLabel="Simpan password"
          onSubmit={async (password) => {
            await api.resetPassword(token, password);
            setDone(true);
          }}
        />
      )}
    </AuthShell>
  );
}

export function AcceptInvitePage() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  return (
    <AuthShell title="Terima undangan" subtitle="Buat password Anda sendiri. Administrator tidak pernah mengetahuinya." footer={toLogin}>
      {done ? (
        <Done>Akun aktif. Silakan masuk.</Done>
      ) : (
        <NewPasswordForm
          withName
          submitLabel="Aktifkan akun"
          onSubmit={async (password, name) => {
            await api.acceptInvite(token, password, name);
            setDone(true);
          }}
        />
      )}
    </AuthShell>
  );
}
