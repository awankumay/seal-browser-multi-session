import type { SessionInfo } from '@seal-msb/shared';

/**
 * Session actions that can run on several selected sessions at once.
 * These are admin actions on the browser process or its start page only; they
 * never send input to the game (see docs/security.md, "Automation policy").
 */
export type BulkAction = 'start' | 'reload' | 'restart' | 'stop';

export const BULK_ACTIONS: BulkAction[] = ['start', 'reload', 'restart', 'stop'];

export const BULK_LABEL: Record<BulkAction, string> = {
  start: 'Mulai',
  reload: 'Muat ulang',
  restart: 'Restart',
  stop: 'Stop',
};

type SessionLike = Pick<SessionInfo, 'state' | 'controllable'>;

/** Whether `action` makes sense for a session in its current state. */
export function canRun(action: BulkAction, s: SessionLike): boolean {
  switch (action) {
    case 'start':
      return s.state === 'STOPPED' || s.state === 'CRASHED' || s.state === 'ERROR';
    case 'reload':
      // manual mode has no automation channel, so the server cannot navigate it
      return s.state === 'RUNNING' && s.controllable;
    case 'restart':
    case 'stop':
      return s.state === 'RUNNING' || s.state === 'CRASHED' || s.state === 'ERROR';
  }
}

/** Disruptive actions close the browser window and need a confirmation. */
export function needsConfirm(action: BulkAction): boolean {
  return action === 'restart' || action === 'stop';
}

export interface BulkOutcome {
  id: string;
  status: 'done' | 'failed' | 'skipped';
  error?: string;
}

/**
 * Send the action for every eligible session at once and wait for all of them.
 * The requests leave the browser right away, so the server finishes the whole
 * batch even if this tab is closed or a phone puts it to sleep; the server
 * spaces the browser launches itself (BOOT_START_STAGGER_MS). Ineligible
 * sessions are skipped and a failure does not affect the rest.
 */
export async function runBulk<T extends SessionLike & { id: string }>(
  action: BulkAction,
  sessions: T[],
  exec: (s: T) => Promise<unknown>,
  onStep?: (outcome: BulkOutcome) => void,
): Promise<BulkOutcome[]> {
  return Promise.all(
    sessions.map(async (s): Promise<BulkOutcome> => {
      let o: BulkOutcome;
      if (!canRun(action, s)) {
        o = { id: s.id, status: 'skipped' };
      } else {
        try {
          await exec(s);
          o = { id: s.id, status: 'done' };
        } catch (e) {
          o = { id: s.id, status: 'failed', error: (e as Error).message };
        }
      }
      onStep?.(o);
      return o;
    }),
  );
}

/** One-line result for a toast, e.g. "Restart: 2 berhasil, 1 dilewati". */
export function summarize(action: BulkAction, outcomes: BulkOutcome[]): string {
  const n = (st: BulkOutcome['status']) => outcomes.filter((o) => o.status === st).length;
  const parts = [`${n('done')} berhasil`];
  if (n('failed')) parts.push(`${n('failed')} gagal`);
  if (n('skipped')) parts.push(`${n('skipped')} dilewati`);
  return `${BULK_LABEL[action]}: ${parts.join(', ')}`;
}
