import { useState } from 'react';
import type { SessionInfo } from '@seal-msb/shared';
import { api } from '../api';
import { useRouter } from '../router';
import { useConfirm, useToast } from './ui';

/** Start/Stop/Restart/Viewer buttons with confirmation for disruptive actions. */
export function SessionActions({ session, onChanged, compact }: { session: SessionInfo; onChanged: () => void; compact?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const { navigate } = useRouter();
  const s = session;
  const running = s.state === 'RUNNING';
  const transitional = s.state === 'STARTING' || s.state === 'STOPPING';

  const run = async (action: 'start' | 'stop' | 'restart') => {
    if (action !== 'start') {
      const ok = await confirm({
        title: `${action === 'stop' ? 'Stop' : 'Restart'} ${s.label}?`,
        message: `The browser window will close${action === 'restart' ? ' and reopen' : ''}. Unsaved game progress in this session may be lost. Other sessions are not affected.`,
        confirmLabel: action === 'stop' ? 'Stop session' : 'Restart session',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(action);
    try {
      await api.action(s.id, action);
      toast('success', `${s.label}: ${action} completed`);
    } catch (e) {
      toast('error', `${s.label}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <div className={`actions ${compact ? 'actions-compact' : ''}`}>
      {!running && (
        <button type="button" className="btn btn-primary" disabled={!!busy || transitional} onClick={() => void run('start')}>
          {busy === 'start' ? 'Starting…' : 'Start'}
        </button>
      )}
      {running && (
        <button type="button" className="btn btn-primary" disabled={!s.viewerAvailable} onClick={() => navigate(`/viewer/${encodeURIComponent(s.id)}`)}>
          Open viewer
        </button>
      )}
      {(running || s.state === 'CRASHED' || s.state === 'ERROR') && (
        <button type="button" className="btn" disabled={!!busy || transitional} onClick={() => void run('restart')}>
          {busy === 'restart' ? 'Restarting…' : 'Restart'}
        </button>
      )}
      {(running || s.state === 'CRASHED' || s.state === 'ERROR') && (
        <button type="button" className="btn btn-danger-outline" disabled={!!busy || transitional} onClick={() => void run('stop')}>
          {busy === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
      )}
    </div>
  );
}
