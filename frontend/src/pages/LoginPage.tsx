import { useState, type FormEvent } from 'react';
import { api, ApiRequestError } from '../api';

export function LoginPage({ onLoggedIn }: { onLoggedIn: (username: string) => void }) {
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
      setError(ae.status === 429 ? 'Too many login attempts. Wait a few minutes and try again.' : ae.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={(e) => void submit(e)}>
        <img src="/favicon.svg" alt="" width={48} height={48} />
        <h1>Seal Miriel Sessions</h1>
        <p className="muted">Administrator login</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <label>
          Username
          <input name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
