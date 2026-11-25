import { useState, type FormEvent } from 'react';
import type { AuthStatus } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { Logo } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function LoginPage({ brand, onLoggedIn }: { brand: string; onLoggedIn: (status: AuthStatus) => void }) {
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
      onLoggedIn({ ...s, username: s.username ?? username });
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(
        ae.status === 429
          ? 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.'
          : ae.status === 401
            ? 'Username atau password salah.'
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
            <h1 className="m-0 text-[22px] font-semibold">Masuk ke {brand}</h1>
            <p className="m-0 mt-1 text-muted-foreground">Khusus administrator server ini.</p>
          </div>
        </div>
        <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="login-user">Username</Label>
            <Input id="login-user" name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="login-pass">Password</Label>
            <Input id="login-pass" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Masuk…' : 'Masuk'}
          </Button>
        </form>
        <p className="m-0 text-xs text-muted-foreground">Sesi browser tetap berjalan saat Anda keluar. Yang terputus hanya viewer yang sedang dibuka.</p>
      </main>
    </div>
  );
}
