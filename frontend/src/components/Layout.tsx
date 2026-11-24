import type { ReactNode } from 'react';
import { Link, useRouter } from '@/router';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Logo, useConfirm } from './common';

const navLink =
  'inline-flex h-8 items-center rounded-md px-3 font-medium text-muted-foreground no-underline hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground pointer-coarse:h-11';

export function Layout({
  children,
  username,
  onLoggedOut,
  showSystem = true,
  showPlans = false,
  showMembers = false,
}: {
  children: ReactNode;
  username: string;
  onLoggedOut: () => void;
  showSystem?: boolean;
  showPlans?: boolean;
  showMembers?: boolean;
}) {
  const confirm = useConfirm();
  const { navigate, path } = useRouter();
  const logout = async () => {
    if (
      !(await confirm({
        title: 'Keluar dari dashboard?',
        message: 'Viewer yang sedang terbuka akan terputus. Sesi browser tetap berjalan.',
        confirmLabel: 'Keluar',
      }))
    )
      return;
    await api.logout().catch(() => undefined);
    onLoggedOut();
    navigate('/login', { replace: true });
  };
  const onSessions = path === '/' || path === '/login' || path.startsWith('/sessions/');
  const onSystem = path === '/system' || path === '/settings';
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-background/95 px-4 py-2.5 backdrop-blur sm:px-6">
        <Link to="/" active={false} className="flex items-center gap-2.5 font-semibold text-foreground no-underline">
          <Logo />
          Seal Miriel Sessions
        </Link>
        <nav aria-label="Utama" className="order-3 flex basis-full gap-1 sm:order-none sm:basis-auto sm:flex-1">
          <Link to="/" active={onSessions} className={navLink}>
            Sesi
          </Link>
          {showPlans && (
            <Link to="/plans" active={path === '/plans'} className={navLink}>
              Paket
            </Link>
          )}
          {showMembers && (
            <Link to="/members" active={path === '/members'} className={navLink}>
              Anggota
            </Link>
          )}
          {showPlans && (
            <Link to="/account" active={path === '/account'} className={navLink}>
              Keamanan
            </Link>
          )}
          {showSystem && (
            <Link to="/system" active={onSystem} className={navLink}>
              Sistem
            </Link>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden text-[13px] text-muted-foreground sm:inline">{username}</span>
          <Button variant="outline" size="sm" onClick={() => void logout()}>
            Keluar
          </Button>
        </div>
      </header>
      <main className={cn('mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-4 px-4 pb-10 pt-4 sm:px-6 sm:pt-6')}>{children}</main>
    </div>
  );
}
