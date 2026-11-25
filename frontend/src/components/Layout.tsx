import { useState, type ReactNode } from 'react';
import { ChevronDownIcon, ChevronRightIcon, LogOutIcon, ShieldIcon, UserIcon } from 'lucide-react';
import { Link, useRouter } from '@/router';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { useMediaQuery } from '@/hooks';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Logo, useConfirm } from './common';

const navLink =
  'inline-flex h-8 items-center justify-center rounded-md px-3 font-medium text-muted-foreground no-underline hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground pointer-coarse:h-10';

/** Who is logged in: the single administrator of this server. */
export interface AccountSummary {
  username: string;
  /** Optional name set on Profil; the username is shown when empty. */
  displayName: string;
}

/** "Dewi Lestari" → "DL", "admin" → "AD". */
export function initials(name: string): string {
  const words = name.trim().split(/[\s@._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words.length > 1 ? (words[1]?.[0] ?? '') : (words[0]?.[1] ?? ''))).toUpperCase();
}

export function Avatar({ name, size = 'md', className }: { name: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-semibold text-primary',
        size === 'sm' && 'size-8 text-xs',
        size === 'md' && 'size-11 text-sm',
        size === 'lg' && 'size-16 text-xl',
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

export function Layout({ children, brand, account, onLoggedOut }: { children: ReactNode; brand: string; account: AccountSummary; onLoggedOut: () => void }) {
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
      <header className="sticky top-0 z-40 flex flex-wrap items-center gap-x-6 gap-y-2 border-b bg-background/95 px-4 py-2.5 backdrop-blur sm:px-6">
        <Link to="/" active={false} className="flex min-w-0 items-center gap-2.5 font-semibold text-foreground no-underline">
          <Logo />
          <span className="truncate">{brand}</span>
        </Link>
        <nav aria-label="Utama" className="order-3 grid basis-full grid-cols-2 gap-1 sm:order-none sm:flex sm:flex-1 sm:basis-auto">
          <Link to="/" active={onSessions} className={navLink}>
            Sesi
          </Link>
          <Link to="/system" active={onSystem} className={navLink}>
            Sistem
          </Link>
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <AccountMenu account={account} onLogout={() => void logout()} />
        </div>
      </header>
      <main className={cn('mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-4 px-4 pb-10 pt-4 sm:px-6 sm:pt-6')}>{children}</main>
    </div>
  );
}

/** Avatar button: a dropdown on wide screens, a bottom sheet on phones. */
function AccountMenu({ account, onLogout }: { account: AccountSummary; onLogout: () => void }) {
  const wide = useMediaQuery('(min-width: 640px)');
  const [open, setOpen] = useState(false);
  const name = account.displayName || account.username;

  const body = (
    <>
      <div className="flex items-center gap-3 border-b px-1 pb-3.5">
        <Avatar name={name} className="size-12 text-base" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="truncate font-semibold">{name}</div>
          {account.displayName && <div className="truncate text-[13px] text-muted-foreground">Masuk sebagai {account.username}</div>}
          <div className="mt-1 flex flex-wrap gap-1.5">
            <span className="rounded-md bg-primary/15 px-2 py-0.5 text-xs text-primary">Administrator</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">Standalone</span>
          </div>
        </div>
      </div>
      <nav aria-label="Akun" className="flex flex-col" onClickCapture={() => setOpen(false)}>
        <MenuLink to="/account/profile" icon={<UserIcon />} label="Profil" />
        <MenuLink to="/account/security" icon={<ShieldIcon />} label="Keamanan" />
      </nav>
      <Button
        variant="outline"
        className="h-11 border-bad-border text-bad hover:bg-bad/10 hover:text-bad"
        onClick={() => {
          setOpen(false);
          onLogout();
        }}
      >
        <LogOutIcon />
        Keluar
      </Button>
    </>
  );

  const trigger = (
    <button
      type="button"
      aria-label={`Akun: ${name}`}
      className="flex h-11 items-center gap-2.5 rounded-lg border border-transparent bg-transparent p-0 text-left text-foreground hover:bg-muted sm:border-border sm:py-1 sm:pl-1 sm:pr-2.5 aria-expanded:border-primary"
      aria-expanded={open}
      onClick={wide ? undefined : () => setOpen(true)}
    >
      <Avatar name={name} size="sm" className="max-sm:size-11 max-sm:text-sm" />
      <span className="hidden flex-col leading-tight sm:flex">
        <span className="max-w-[160px] truncate text-[13px] font-semibold">{name}</span>
        <span className="max-w-[160px] truncate text-xs text-muted-foreground">Administrator</span>
      </span>
      <ChevronDownIcon className="hidden size-4 text-muted-foreground sm:block" />
    </button>
  );

  if (wide)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent align="end" className="flex w-[300px] flex-col gap-2 p-3" aria-label="Akun">
          {body}
        </PopoverContent>
      </Popover>
    );
  return (
    <>
      {trigger}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="gap-2 px-4 pb-7 pt-5">
          <SheetTitle className="sr-only">Akun</SheetTitle>
          <SheetDescription className="sr-only">Profil, keamanan, dan keluar</SheetDescription>
          {body}
        </SheetContent>
      </Sheet>
    </>
  );
}

function MenuLink({ to, icon, label }: { to: string; icon: ReactNode; label: string }) {
  return (
    <Link
      to={to}
      className="flex h-12 items-center gap-3 rounded-md px-2 text-foreground no-underline hover:bg-muted aria-[current=page]:bg-muted [&>svg:first-child]:size-[18px] [&>svg:first-child]:text-muted-foreground"
    >
      {icon}
      <span className="flex-1">{label}</span>
      <ChevronRightIcon className="size-4 text-muted-foreground" />
    </Link>
  );
}
