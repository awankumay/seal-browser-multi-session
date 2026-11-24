import { useState, type FormEvent } from 'react';
import { api, ApiRequestError } from '@/api';
import type { DeployMode } from '@seal-msb/shared';
import { Logo } from '@/components/common';
import { appName } from '@/deployMode';
import { Link } from '@/router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FingerprintIcon } from 'lucide-react';
import { passkeyErrorText, passkeysSupported, signInWithPasskey } from '@/passkey';

export function LoginPage({ onLoggedIn, mode = 'single', registration = false }: { onLoggedIn: (username: string) => void; mode?: DeployMode; registration?: boolean }) {
  const saas = mode === 'saas';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Set once the password was right and the account has two-step verification. */
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const explain = (ae: ApiRequestError) =>
    ae.code === 'ACCOUNT_LOCKED'
      ? 'Terlalu banyak percobaan yang salah. Akun ini dikunci 15 menit.'
      : ae.status === 429
        ? 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.'
        : ae.code === 'MFA_INVALID'
          ? 'Kode salah. Cek jam di HP Anda, atau pakai salah satu kode cadangan.'
          : ae.code === 'MFA_EXPIRED'
            ? 'Langkah verifikasi kedaluwarsa. Masukkan password lagi.'
            : ae.status === 401
              ? saas
                ? 'E-mail atau password salah.'
                : 'Username atau password salah.'
              : ae.code === 'EMAIL_NOT_VERIFIED'
                ? 'E-mail belum diverifikasi. Buka link di e-mail pendaftaran Anda.'
                : ae.code === 'ACCOUNT_SUSPENDED'
                  ? 'Akun ini ditangguhkan. Hubungi administrator.'
                  : ae.message;

  const withPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await signInWithPasskey();
      onLoggedIn(s.username ?? '');
    } catch (err) {
      if (err instanceof ApiRequestError) setError(err.code === 'PASSKEY_INVALID' ? 'Passkey tidak dikenal di akun mana pun, atau sudah dihapus.' : explain(err));
      else setError(passkeyErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.loginMfa(mfaToken, code);
      setPassword('');
      onLoggedIn(s.username ?? username);
    } catch (err) {
      const ae = err as ApiRequestError;
      if (ae.code === 'MFA_EXPIRED' || ae.code === 'ACCOUNT_LOCKED') {
        setMfaToken(null);
        setCode('');
      }
      setError(explain(ae));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api.login(username, password);
      if (s.mfaRequired && s.mfaToken) {
        setMfaToken(s.mfaToken);
        setCode('');
        return;
      }
      setPassword('');
      onLoggedIn(s.username ?? username);
    } catch (err) {
      setError(explain(err as ApiRequestError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <main className="flex w-full max-w-[360px] flex-col gap-5">
        <div className="flex flex-col items-start gap-3">
          <Logo size={36} />
          <div>
            <h1 className="m-0 text-[22px] font-semibold">Masuk ke {appName(mode)}</h1>
            <p className="m-0 mt-1 text-muted-foreground">{saas ? 'Sesi browser Anda hanya bisa dilihat oleh akun Anda.' : 'Khusus administrator server ini.'}</p>
          </div>
        </div>
        {mfaToken ? (
          <form className="flex flex-col gap-3.5" onSubmit={(e) => void submitCode(e)}>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="login-code">Kode verifikasi (6 digit dari aplikasi authenticator)</Label>
              <Input
                id="login-code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                autoFocus
                className="font-mono tracking-widest"
              />
              <p className="m-0 text-xs text-muted-foreground">Kehilangan HP? Masukkan salah satu kode cadangan (contoh: abcde-fghij).</p>
            </div>
            <Button type="submit" disabled={busy || code.trim().length < 6}>
              {busy ? 'Memeriksa…' : 'Verifikasi'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setMfaToken(null);
                setError(null);
              }}
            >
              Kembali
            </Button>
          </form>
        ) : (
        <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="login-user">{saas ? 'E-mail' : 'Username'}</Label>
            <Input id="login-user" name="username" type={saas ? 'email' : 'text'} autoComplete={saas ? 'email' : 'username'} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="login-pass">Password</Label>
            <Input id="login-pass" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Masuk…' : 'Masuk'}
          </Button>
          {saas && passkeysSupported() && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void withPasskey()}>
              <FingerprintIcon data-icon="inline-start" />
              Masuk dengan passkey
            </Button>
          )}
        </form>
        )}
        {saas && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            {registration ? (
              <Link to="/register" className="text-primary">
                Daftar akun baru
              </Link>
            ) : (
              <span className="text-muted-foreground">Belum punya akun? Minta undangan ke admin.</span>
            )}
            <Link to="/forgot-password" className="text-primary">
              Lupa password?
            </Link>
          </div>
        )}
        <p className="m-0 text-xs text-muted-foreground">Sesi browser tetap berjalan saat Anda keluar. Yang terputus hanya viewer yang sedang dibuka.</p>
      </main>
    </div>
  );
}
