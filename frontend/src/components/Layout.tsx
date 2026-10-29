import type { ReactNode } from 'react';
import { Link, useRouter } from '../router';
import { api } from '../api';
import { useConfirm } from './ui';

export function Layout({ children, username, onLoggedOut }: { children: ReactNode; username: string; onLoggedOut: () => void }) {
  const confirm = useConfirm();
  const { navigate } = useRouter();
  const logout = async () => {
    if (!(await confirm({ title: 'Log out?', message: 'Open remote viewers will be disconnected. Browser sessions keep running.', confirmLabel: 'Log out' }))) return;
    await api.logout().catch(() => undefined);
    onLoggedOut();
    navigate('/login', { replace: true });
  };
  return (
    <div className="layout">
      <header className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>Seal Miriel Sessions</span>
        </Link>
        <nav className="nav">
          <Link to="/">Dashboard</Link>
          <Link to="/system">System</Link>
          <Link to="/settings">Settings</Link>
        </nav>
        <div className="topbar-user">
          <span className="muted hide-sm">{username}</span>
          <button type="button" className="btn btn-small" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <main className="content">{children}</main>
    </div>
  );
}
