import type { ReactNode } from 'react';
import { PackageIcon, ShieldIcon, UserIcon } from 'lucide-react';
import { Link } from '@/router';

const ITEMS = [
  { to: '/account/profile', label: 'Profil', short: 'Profil', icon: UserIcon },
  { to: '/account/security', label: 'Keamanan', short: 'Keamanan', icon: ShieldIcon },
  { to: '/plans', label: 'Paket & voucher', short: 'Paket', icon: PackageIcon },
];

/** Account pages: a side menu on wide screens, a tab strip on phones. */
export function AccountShell({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-5 lg:flex-row lg:gap-12 lg:pt-4">
      <aside className="lg:w-[220px] lg:shrink-0">
        <div className="hidden px-3 pb-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground lg:block">Akun</div>
        <nav aria-label="Menu akun" className="grid grid-cols-3 gap-1 rounded-lg border bg-card p-1 lg:flex lg:flex-col lg:border-0 lg:bg-transparent lg:p-0">
          {ITEMS.map(({ to, label, short, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              className="flex h-10 items-center justify-center gap-2.5 rounded-md px-3 text-[13px] text-muted-foreground no-underline hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground lg:justify-start lg:text-sm [&[aria-current=page]>svg]:text-primary"
            >
              <Icon className="hidden size-4 lg:block" />
              <span className="lg:hidden">{short}</span>
              <span className="max-lg:hidden">{label}</span>
            </Link>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-[26px]">{title}</h1>
          <p className="m-0 text-[13px] text-muted-foreground sm:text-sm">{description}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A titled card section used across the account pages. */
export function Panel({ title, description, action, children, id }: { title?: string; description?: ReactNode; action?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="rounded-xl border bg-card" aria-labelledby={title && id ? id : undefined}>
      {(title || action) && (
        <div className="flex flex-wrap items-start gap-3 border-b px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {title && (
              <h2 id={id} className="m-0 text-base font-semibold">
                {title}
              </h2>
            )}
            {description && <p className="m-0 text-[13px] text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
