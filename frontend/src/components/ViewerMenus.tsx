import { useState, type ReactElement, type ReactNode } from 'react';
import type { SessionInfo } from '@seal-msb/shared';
import { ChevronDownIcon, ListIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SessionId, STATE_META } from '@/components/common';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

/** Phones get a bottom sheet (in thumb reach), wider screens a popover under the button. */
const NARROW = window.matchMedia?.('(max-width: 767px)').matches ?? false;

export function MenuOverlay({ trigger, title, children, align = 'end' }: { trigger: ReactElement; title: string; children: (close: () => void) => ReactNode; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  if (NARROW) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent side="bottom" aria-describedby={undefined} className="gap-1 overflow-y-auto px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
          <div className="mx-auto mb-1 h-1 w-9 rounded bg-border" aria-hidden="true" />
          <SheetTitle className="text-[15px]">{title}</SheetTitle>
          {children(close)}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} aria-label={title} className="w-[320px] gap-0 px-3.5 pb-3.5 pt-2">
        {children(close)}
      </PopoverContent>
    </Popover>
  );
}

export type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';
const CONN_TEXT: Record<ConnState, string> = { connecting: 'Menghubungkan…', connected: 'Terhubung', disconnected: 'Terputus', error: 'Terputus' };
const CONN_DOT: Record<ConnState, string> = { connecting: 'bg-warn', connected: 'bg-ok', disconnected: 'bg-idle', error: 'bg-bad' };

/** Chip with a status dot in its corner. */
function ChipDot({ id, label, dot, className }: { id: string; label?: string; dot: string; className?: string }) {
  return (
    <span className="relative inline-flex shrink-0">
      <SessionId id={id} label={label} className={cn('h-6 min-w-6 text-xs', className)} />
      <span className={cn('absolute -bottom-1 -right-1 size-2.5 rounded-full border-2 border-card', dot)} aria-hidden="true" />
    </span>
  );
}

/**
 * One button with the open session's name and connection state; it opens the
 * list of all sessions (name + state) to switch to another one.
 */
export function SessionSwitcher({
  sessions,
  currentId,
  conn,
  onSwitch,
  onDetail,
}: {
  sessions: SessionInfo[];
  currentId: string;
  conn: ConnState;
  onSwitch: (id: string) => void;
  onDetail: () => void;
}) {
  const current = sessions.find((s) => s.id === currentId);
  const label = current?.label ?? currentId;
  return (
    <MenuOverlay
      title="Pindah sesi"
      align="start"
      trigger={
        <button
          type="button"
          aria-label={`Pindah sesi. Dibuka: ${label}, ${CONN_TEXT[conn].toLowerCase()}`}
          className={`conn-${conn} inline-flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-md border bg-card pl-1.5 pr-2 text-[13.5px] font-medium hover:bg-muted pointer-coarse:h-10`}
        >
          <ChipDot id={currentId} label={current?.label} dot={CONN_DOT[conn]} />
          <span className="min-w-0 truncate">{label}</span>
          <span className="hidden text-xs font-normal text-muted-foreground lg:inline">{CONN_TEXT[conn]}</span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      }
    >
      {(close) => (
        <div className="flex flex-col gap-0.5 pt-1" role="list">
          {sessions.map((s) => {
            const isCurrent = s.id === currentId;
            const running = s.state === 'RUNNING';
            return (
              <button
                key={s.id}
                type="button"
                role="listitem"
                aria-current={isCurrent ? 'page' : undefined}
                disabled={!running && !isCurrent}
                onClick={() => {
                  close();
                  if (!isCurrent) onSwitch(s.id);
                }}
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-1.5 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 aria-[current=page]:bg-pick-bg"
              >
                <ChipDot id={s.id} label={s.label} dot={isCurrent ? CONN_DOT[conn] : STATE_META[s.state].dot} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{s.label}</span>
                  <small className="block text-xs text-muted-foreground">
                    {isCurrent ? CONN_TEXT[conn] : running ? 'Berjalan' : `${STATE_META[s.state].label} · jalankan dari Detail sesi`}
                  </small>
                </span>
                {isCurrent && <span className="text-xs text-primary">Dibuka</span>}
              </button>
            );
          })}
          <div className="my-1.5 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              close();
              onDetail();
            }}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1.5 text-left text-sm hover:bg-muted"
          >
            <ListIcon className="size-[18px] text-muted-foreground" aria-hidden="true" />
            Detail sesi {label}
          </button>
        </div>
      )}
    </MenuOverlay>
  );
}
