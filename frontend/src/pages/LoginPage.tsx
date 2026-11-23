import { useState, type FormEvent } from 'react';
import { api, ApiRequestError } from '@/api';
import type { DeployMode } from '@seal-msb/shared';
import { Logo } from '@/components/common';
import { Link } from '@/router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function LoginPage({ onLoggedIn, mode = 'single' }: { onLoggedIn: (username: string) => void; mode?: DeployMode }) {
  const saas = mode === 'saas';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api.login(username, password);
      setPassword('');
      onLoggedIn(s.username ?? username);
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(
        ae.status === 429
          ? 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.'
          : ae.status === 401
            ? saas
              ? 'E-mail atau password salah.'
              : 'Username atau password salah.'
            : ae.code === 'EMAIL_NOT_VERIFIED'
              ? 'E-mail belum diverifikasi. Buka link di e-mail pendaftaran Anda.'
              : ae.code === 'ACCOUNT_SUSPENDED'
                ? 'Akun ini ditangguhkan. Hubungi administrator.'
                : ae.message,
      );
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
            <h1 className="m-0 text-[22px] font-semibold">Masuk ke Seal Miriel Sessions</h1>
            <p className="m-0 mt-1 text-muted-foreground">{saas ? 'Sesi browser Anda hanya bisa dilihat oleh akun Anda.' : 'Khusus administrator server ini.'}</p>
          </div>
        </div>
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
        </form>
        {saas && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            <Link to="/register" className="text-primary">
              Daftar akun baru
            </Link>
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
