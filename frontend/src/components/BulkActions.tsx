import { useState } from 'react';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '@/api';
import { BULK_ACTIONS, BULK_LABEL, BULK_STEP_DELAY_MS, canRun, needsConfirm, runBulk, summarize, type BulkAction } from '@/sessionBulk';
import { Button } from '@/components/ui/button';
import { useConfirm, useToast } from './common';

function exec(action: BulkAction, s: SessionInfo): Promise<unknown> {
  return action === 'reload' ? api.navigate(s.id) : api.action(s.id, action);
}

const TITLE: Partial<Record<BulkAction, string>> = {
  reload: 'Buka lagi URL awal',
};

/** Shown only while sessions are selected: runs one action over them, one at a time. */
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
      const names = targets.length === 1 ? `sesi ${targets[0]?.label ?? ''}` : `${targets.length} sesi`;
      const ok = await confirm({
        title: `${BULK_LABEL[action]} ${names}?`,
        message:
          `Jendela browser ditutup${action === 'restart' ? ' lalu dibuka lagi' : ''}. Progres game yang belum tersimpan bisa hilang. ` +
          (targets.length > 1 ? `Sesi diproses satu per satu, berjarak ${BULK_STEP_DELAY_MS / 1000} detik. ` : '') +
          'Sesi yang tidak dipilih tidak terpengaruh.',
        confirmLabel: `${BULK_LABEL[action]} ${targets.length === 1 ? 'sesi' : `${targets.length} sesi`}`,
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
    <div role="region" aria-label="Aksi untuk sesi terpilih" className="flex flex-wrap items-center gap-2 rounded-xl border border-warn-border bg-pick-bg py-2 pl-3.5 pr-2">
      <span className="font-medium tnum" aria-live="polite">
        {busy ? (
          `${BULK_LABEL[busy.action]} ${Math.max(busy.step, 1)}/${busy.total}…`
        ) : (
          <>
            <span className="font-mono">{chosen.length}</span> sesi dipilih
          </>
        )}
      </span>
      <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => onSelect(allSelected ? [] : sessions.map((s) => s.id))}>
        {allSelected ? 'Batal pilih' : 'Pilih semua'}
      </Button>
      {!allSelected && (
        <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => onSelect([])}>
          Batal pilih
        </Button>
      )}
      <span className="flex-1" />
      {BULK_ACTIONS.map((a) => {
        const n = chosen.filter((s) => canRun(a, s)).length;
        const hint =
          a === 'reload' && chosen.some((s) => s.state === 'RUNNING' && !s.controllable)
            ? 'Muat ulang membuka lagi URL awal. Tidak tersedia di mode Manual; tekan F5 di viewer.'
            : n === 0
              ? `Tidak ada sesi terpilih yang bisa di-${BULK_LABEL[a].toLowerCase()}`
              : TITLE[a];
        return (
          <Button key={a} variant={a === 'stop' ? 'danger' : 'outline'} size="sm" disabled={!!busy || n === 0} title={hint} onClick={() => void run(a)}>
            {BULK_LABEL[a]}
            {n > 0 && chosen.length > 1 ? ` (${n})` : ''}
          </Button>
        );
      })}
    </div>
  );
}
