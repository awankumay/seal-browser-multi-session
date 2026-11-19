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

/** Pause between sessions so several Chromium starts do not hit the CPU at once. */
export const BULK_STEP_DELAY_MS = 3000;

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

export interface BulkRunOptions {
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onStep?: (outcome: BulkOutcome) => void;
}

/**
 * Run one action over the given sessions one at a time (never in parallel),
 * with a pause between the sessions that actually ran. Ineligible sessions are
 * skipped and a failure does not stop the rest.
 */
export async function runBulk<T extends SessionLike & { id: string }>(
  action: BulkAction,
  sessions: T[],
  exec: (s: T) => Promise<unknown>,
  opts: BulkRunOptions = {},
): Promise<BulkOutcome[]> {
  const delay = opts.delayMs ?? BULK_STEP_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const out: BulkOutcome[] = [];
  let ran = 0;
  for (const s of sessions) {
    let o: BulkOutcome;
    if (!canRun(action, s)) {
      o = { id: s.id, status: 'skipped' };
    } else {
      if (ran > 0 && delay > 0) await sleep(delay);
      ran++;
      try {
        await exec(s);
        o = { id: s.id, status: 'done' };
      } catch (e) {
        o = { id: s.id, status: 'failed', error: (e as Error).message };
      }
    }
    out.push(o);
    opts.onStep?.(o);
  }
  return out;
}

/** One-line result for a toast, e.g. "Restart: 2 berhasil, 1 dilewati". */
export function summarize(action: BulkAction, outcomes: BulkOutcome[]): string {
  const n = (st: BulkOutcome['status']) => outcomes.filter((o) => o.status === st).length;
  const parts = [`${n('done')} berhasil`];
  if (n('failed')) parts.push(`${n('failed')} gagal`);
  if (n('skipped')) parts.push(`${n('skipped')} dilewati`);
  return `${BULK_LABEL[action]}: ${parts.join(', ')}`;
}
