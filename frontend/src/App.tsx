import { useEffect, useState } from 'react';
import { api, setUnauthenticatedHandler } from './api';
import { matchPath, useRouter } from './router';
import { Layout, type AccountSummary } from './components/Layout';
import { ErrorAlert, Loading } from './components/common';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { SessionPage } from './pages/SessionPage';
import { ViewerPage } from './pages/ViewerPage';
import { SystemPage } from './pages/SystemPage';
import { ProfilePage } from './pages/ProfilePage';
import { AccountSecurityPage } from './pages/AccountSecurityPage';

const DEFAULT_APP_NAME = 'Seal Miriel Sessions';

export function App() {
  const [user, setUser] = useState<AccountSummary | null>(null);
  const [appName, setAppName] = useState(DEFAULT_APP_NAME);
  const [checking, setChecking] = useState(true);
  const [bootError, setBootError] = useState<Error | null>(null);
  const { path, navigate } = useRouter();

  useEffect(() => {
    setUnauthenticatedHandler(() => setUser(null));
    api
      .me()
      .then((s) => {
        if (s.appName) setAppName(s.appName);
        setUser(s.authenticated ? { username: s.username ?? 'admin', displayName: s.displayName ?? '' } : null);
      })
      .catch((e: Error) => setBootError(e))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    document.title = appName;
  }, [appName]);

  if (checking) return <Loading label="Menghubungkan…" />;
  if (bootError)
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorAlert title="Server tidak bisa dihubungi" error={bootError} onRetry={() => window.location.reload()} />
      </div>
    );

  if (!user) {
    return (
      <LoginPage
        brand={appName}
        onLoggedIn={(s) => {
          setUser({ username: s.username ?? 'admin', displayName: s.displayName ?? '' });
          if (path === '/login') navigate('/', { replace: true });
        }}
      />
    );
  }

  let viewerId: string | undefined;
  let sessionId: string | undefined;
  const viewer = matchPath('/viewer/:id', path);
  const session = matchPath('/sessions/:id', path);
  if (viewer) viewerId = viewer.id;
  if (session) sessionId = session.id;

  // The viewer is full-screen without the dashboard chrome to maximise space on phones.
  if (viewerId) return <ViewerPage key={viewerId} id={viewerId} />;

  let page;
  if (sessionId) page = <SessionPage key={sessionId} id={sessionId} />;
  // Settings became the Konfigurasi tab of Sistem; the old address still works.
  else if (path === '/settings') page = <SystemPage key="config" initialTab="config" />;
  else if (path === '/system') page = <SystemPage key="status" />;
  else if (path === '/account/profile') page = <ProfilePage onChanged={(a) => setUser({ username: a.username, displayName: a.displayName })} />;
  else if (path === '/account/security' || path === '/account') page = <AccountSecurityPage />;
  else if (path === '/' || path === '/login') page = <DashboardPage />;
  else page = <ErrorAlert error="Halaman tidak ditemukan." />;

  return (
    <Layout brand={appName} account={user} onLoggedOut={() => setUser(null)}>
      {page}
    </Layout>
  );
}
