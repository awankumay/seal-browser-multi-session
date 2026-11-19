import { useState } from 'react';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '@/api';
import { useConfirm, useToast } from './common';

export type SessionAction = 'start' | 'stop' | 'restart';

const DONE: Record<SessionAction, string> = { start: 'mulai selesai', stop: 'stop selesai', restart: 'restart selesai' };

/** Start/Stop/Restart with a confirmation for the actions that close the browser window. */
export function useSessionAction(s: Pick<SessionInfo, 'id' | 'label'>, onChanged: () => void) {
  const [busy, setBusy] = useState<SessionAction | null>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const run = async (action: SessionAction) => {
    if (action !== 'start') {
      const ok = await confirm({
        title: `${action === 'stop' ? 'Stop' : 'Restart'} sesi ${s.label}?`,
        message: `Jendela browser ditutup${action === 'restart' ? ' lalu dibuka lagi' : ''}. Progres game yang belum tersimpan bisa hilang. Sesi lain tidak terpengaruh.`,
        confirmLabel: action === 'stop' ? 'Stop sesi' : 'Restart sesi',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(action);
    try {
      await api.action(s.id, action);
      toast('success', `${s.label}: ${DONE[action]}`);
    } catch (e) {
      toast('error', `${s.label}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  return { busy, run };
}

export function canStop(s: Pick<SessionInfo, 'state'>): boolean {
  return s.state === 'RUNNING' || s.state === 'CRASHED' || s.state === 'ERROR';
}
