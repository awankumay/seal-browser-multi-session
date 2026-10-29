import { useEffect, useState } from 'react';
import { api, setUnauthenticatedHandler } from './api';
import { matchPath, useRouter } from './router';
import { Layout } from './components/Layout';
import { ErrorBox, Spinner } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { SessionPage } from './pages/SessionPage';
import { ViewerPage } from './pages/ViewerPage';
import { SettingsPage } from './pages/SettingsPage';
import { SystemPage } from './pages/SystemPage';

export function App() {
  const [user, setUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [bootError, setBootError] = useState<Error | null>(null);
  const { path, navigate } = useRouter();

  useEffect(() => {
    setUnauthenticatedHandler(() => setUser(null));
    api
      .me()
      .then((s) => setUser(s.authenticated ? (s.username ?? 'admin') : null))
      .catch((e: Error) => setBootError(e))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <Spinner label="Connecting…" />;
  if (bootError) return <ErrorBox error={bootError} onRetry={() => window.location.reload()} />;

  if (!user) {
    return (
      <LoginPage
        onLoggedIn={(u) => {
          setUser(u);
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
  else if (path === '/settings') page = <SettingsPage />;
  else if (path === '/system') page = <SystemPage />;
  else if (path === '/' || path === '/login') page = <DashboardPage />;
  else page = <ErrorBox error="Page not found" />;

  return (
    <Layout username={user} onLoggedOut={() => setUser(null)}>
      {page}
    </Layout>
  );
}
