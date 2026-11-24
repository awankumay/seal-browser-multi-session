import { useEffect, useState, type ReactElement } from 'react';
import { api, setUnauthenticatedHandler } from './api';
import { matchPath, useRouter } from './router';
import { Layout, type AccountSummary } from './components/Layout';
import { ErrorAlert, Loading } from './components/common';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { SessionPage } from './pages/SessionPage';
import { ViewerPage } from './pages/ViewerPage';
import { SystemPage } from './pages/SystemPage';
import { AcceptInvitePage, ForgotPasswordPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from './pages/AccountPages';
import { AdminApp } from './pages/AdminPage';
import { PlansPage } from './pages/PlansPage';
import { AccountSecurityPage } from './pages/AccountSecurityPage';
import { MembersPage } from './pages/MembersPage';
import { ProfilePage } from './pages/ProfilePage';
import { StepUpDialog } from './components/StepUpDialog';
import { DeployModeContext, appName } from './deployMode';
import type { AuthStatus, DeployMode, Role } from '@seal-msb/shared';

const PUBLIC_PAGES: Record<string, () => ReactElement> = {
  '/verify-email': VerifyEmailPage,
  '/forgot-password': ForgotPasswordPage,
  '/reset-password': ResetPasswordPage,
  '/accept-invite': AcceptInvitePage,
};

export function App() {
  const [user, setUser] = useState<string | null>(null);
  const [mode, setMode] = useState<DeployMode>('single');
  const [registration, setRegistration] = useState(false);
  const [role, setRole] = useState<Role | null>(null);
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [checking, setChecking] = useState(true);
  const [bootError, setBootError] = useState<Error | null>(null);
  const { path, navigate } = useRouter();
  const applyMe = (s: AuthStatus) => {
    setRole(s.role ?? null);
    setAccount(s.authenticated && s.role ? { email: s.username ?? '', displayName: s.displayName ?? '', tenantName: s.tenantName ?? '', role: s.role } : null);
  };

  useEffect(() => {
    document.title = appName(mode);
  }, [mode]);

  useEffect(() => {
    setUnauthenticatedHandler(() => setUser(null));
    Promise.all([api.authConfig().catch(() => ({ mode: 'single' as const, registration: false })), api.me()])
      .then(([c, s]) => {
        setMode(c.mode);
        setRegistration(c.registration === true);
        setUser(s.authenticated ? (s.username ?? 'admin') : null);
        applyMe(s);
      })
      .catch((e: Error) => setBootError(e))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <Loading label="Menghubungkan…" />;
  if (bootError)
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorAlert title="Server tidak bisa dihubungi" error={bootError} onRetry={() => window.location.reload()} />
      </div>
    );

  if (mode === 'saas') {
    // The Super Admin console has its own login and never shares the customer's.
    if (path === '/admin' || path.startsWith('/admin/')) return <AdminApp />;
    // Public sign-up can be closed (REGISTRATION_ENABLED=false): then /register does not exist.
    const Public = path === '/register' && registration ? RegisterPage : PUBLIC_PAGES[path];
    if (Public) return <Public />;
  }

  if (!user) {
    return (
      <LoginPage
        mode={mode}
        registration={registration}
        onLoggedIn={(u) => {
          setUser(u);
          void api
            .me()
            .then(applyMe)
            .catch(() => undefined);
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
  if (viewerId)
    return (
      <DeployModeContext.Provider value={mode}>
        <ViewerPage key={viewerId} id={viewerId} />
      </DeployModeContext.Provider>
    );

  let page;
  if (sessionId) page = <SessionPage key={sessionId} id={sessionId} />;
  // Settings became the Konfigurasi tab of Sistem; the old address still works.
  else if (mode === 'saas' && (path === '/system' || path === '/settings')) page = <ErrorAlert error="Halaman Sistem hanya untuk operator server." />;
  else if (mode === 'saas' && path === '/plans') page = <PlansPage canClaim={role === 'owner'} />;
  else if (mode === 'saas' && path === '/members') page = role === 'owner' ? <MembersPage /> : <ErrorAlert error="Halaman Anggota hanya untuk owner tenant." />;
  else if (mode === 'saas' && (path === '/account' || path === '/account/security')) page = <AccountSecurityPage />;
  else if (mode === 'saas' && path === '/account/profile') page = <ProfilePage onChanged={(p) => setAccount((a) => (a ? { ...a, displayName: p.displayName, tenantName: p.tenantName } : a))} />;
  else if (path === '/settings') page = <SystemPage key="config" initialTab="config" />;
  else if (path === '/system') page = <SystemPage key="status" />;
  else if (path === '/' || path === '/login') page = <DashboardPage />;
  else page = <ErrorAlert error="Halaman tidak ditemukan." />;

  return (
    <DeployModeContext.Provider value={mode}>
      <Layout username={user} brand={appName(mode)} account={mode === 'saas' ? account : null} onLoggedOut={() => setUser(null)} showSystem={mode === 'single'} showPlans={mode === 'saas'} showMembers={mode === 'saas' && role === 'owner'}>
        {page}
        {mode === 'saas' && <StepUpDialog />}
      </Layout>
    </DeployModeContext.Provider>
  );
}
