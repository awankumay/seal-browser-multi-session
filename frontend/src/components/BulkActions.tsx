import { useState } from 'react';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { BULK_ACTIONS, BULK_LABEL, BULK_STEP_DELAY_MS, canRun, needsConfirm, runBulk, summarize, type BulkAction } from '../sessionBulk';
import { useConfirm, useToast } from './ui';

function exec(action: BulkAction, s: SessionInfo): Promise<unknown> {
  return action === 'reload' ? api.navigate(s.id) : api.action(s.id, action);
}

/** Selection bar for running one session action over several sessions in turn. */
export function BulkActions({
  sessions,
  selected,
  onSelect,
  onChanged,
}: {
  sessions: SessionInfo[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<{ action: BulkAction; step: number; total: number } | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const chosen = sessions.filter((s) => selected.includes(s.id));
  const allSelected = sessions.length > 0 && chosen.length === sessions.length;

  const run = async (action: BulkAction) => {
    const targets = chosen.filter((s) => canRun(action, s));
    if (targets.length === 0) return;
    if (needsConfirm(action)) {
      const names = targets.length === 1 ? (targets[0]?.label ?? '1 session') : `${targets.length} sessions`;
      const ok = await confirm({
        title: `${BULK_LABEL[action]} ${names}?`,
        message:
          `The browser window will close${action === 'restart' ? ' and reopen' : ''}. Unsaved game progress in ${targets.length === 1 ? 'this session' : 'these sessions'} may be lost. ` +
          (targets.length > 1 ? `Sessions are handled one at a time, ${BULK_STEP_DELAY_MS / 1000} s apart. ` : '') +
          'Sessions that are not selected are not affected.',
        confirmLabel: `${BULK_LABEL[action]} ${targets.length === 1 ? 'session' : `${targets.length} sessions`}`,
        danger: true,
      });
      if (!ok) return;
    }
    let step = 0;
    setBusy({ action, step: 0, total: targets.length });
    try {
      const out = await runBulk(action, chosen, (s) => exec(action, s), {
        onStep: (o) => {
          if (o.status !== 'skipped') setBusy({ action, step: ++step, total: targets.length });
          if (o.status === 'failed') toast('error', `${sessions.find((s) => s.id === o.id)?.label ?? o.id}: ${o.error}`);
          onChanged();
        },
      });
      const failed = out.some((o) => o.status === 'failed');
      toast(failed ? 'error' : 'success', summarize(action, out));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <div className="bulk-bar" role="region" aria-label="Actions for selected sessions">
      <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => onSelect(allSelected ? [] : sessions.map((s) => s.id))}>
        {allSelected ? 'Clear selection' : 'Select all'}
      </button>
      <span className="bulk-count" aria-live="polite">
        {busy ? `${BULK_LABEL[busy.action]} ${Math.max(busy.step, 1)}/${busy.total}…` : `${chosen.length} selected`}
      </span>
      <span className="bulk-spacer" />
      {BULK_ACTIONS.map((a) => {
        const n = chosen.filter((s) => canRun(a, s)).length;
        const hint =
          a === 'reload' && chosen.some((s) => s.state === 'RUNNING' && !s.controllable)
            ? 'Reload opens the start URL again. Not available in manual browser mode; press F5 in the viewer instead.'
            : a === 'reload'
              ? 'Open the start URL again'
              : undefined;
        return (
          <button
            key={a}
            type="button"
            className={`btn btn-small${a === 'stop' ? ' btn-danger-outline' : ''}`}
            disabled={!!busy || n === 0}
            title={hint}
            onClick={() => void run(a)}
          >
            {BULK_LABEL[a]}
            {n > 0 && chosen.length > 1 ? ` (${n})` : ''}
          </button>
        );
      })}
    </div>
  );
}
