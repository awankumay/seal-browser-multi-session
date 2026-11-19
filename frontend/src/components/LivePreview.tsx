import { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { api } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dot } from './common';

export type PreviewQuality = 'low' | 'medium';

/** Opens a noVNC connection with a fresh single-use viewer ticket for this login. */
export async function openRfb(target: HTMLElement, id: string, isCancelled: () => boolean): Promise<RFB | null> {
  const t = await api.viewerToken(id);
  if (isCancelled()) return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new RFB(target, `${proto}//${window.location.host}${t.path}`, { shared: true });
}

/** Small view-only live stream of one session; input never reaches the remote browser. */
export function LivePreview({ id, quality, onSnapshot }: { id: string; quality: PreviewQuality; onSnapshot?: (dataUrl: string) => void }) {
  const screenRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(false);
  const snapshotRef = useRef(onSnapshot);
  useEffect(() => {
    snapshotRef.current = onSnapshot;
  });

  useEffect(() => {
    let cancelled = false;
    let rfb: RFB | null = null;
    let connected = false;
    const target = screenRef.current;
    (async () => {
      try {
        if (!target) return;
        rfb = await openRfb(target, id, () => cancelled);
        if (!rfb) return;
        rfb.viewOnly = true;
        rfb.focusOnClick = false;
        rfb.scaleViewport = true;
        rfb.showDotCursor = false;
        rfb.qualityLevel = quality === 'low' ? 2 : 5;
        rfb.compressionLevel = 9;
        rfb.background = '#0a0b0d';
        rfb.addEventListener('connect', () => {
          connected = true;
          setLive(true);
        });
        rfb.addEventListener('disconnect', (e) => {
          if (!cancelled) setFailed((e as CustomEvent<{ clean: boolean }>).detail?.clean ? 'Pratinjau ditutup.' : 'Koneksi pratinjau terputus.');
        });
      } catch (e) {
        if (!cancelled) setFailed((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
      // keep the last frame so a paused tile still shows what the session looked like
      const canvas = connected ? target?.querySelector('canvas') : null;
      if (canvas && canvas.width > 0 && snapshotRef.current) {
        try {
          snapshotRef.current(canvas.toDataURL('image/jpeg', 0.7));
        } catch {
          /* canvas unreadable */
        }
      }
      try {
        rfb?.disconnect();
      } catch {
        /* already closed */
      }
    };
  }, [id, quality, attempt]);

  return (
    <div className="absolute inset-0">
      <div ref={screenRef} className="preview-screen size-full overflow-hidden pointer-events-none" aria-label={`Pratinjau langsung sesi ${id}`} role="img" />
      {failed ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-[13px] text-muted-foreground">
          <span>{failed}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFailed(null);
              setLive(false);
              setAttempt((a) => a + 1);
            }}
          >
            Sambung ulang pratinjau
          </Button>
        </div>
      ) : (
        <Badge variant="overlay" className="preview-tag absolute left-2.5 top-2.5" data-live={live || undefined}>
          <Dot className={live ? 'bg-ok' : 'bg-warn'} />
          {live ? 'Langsung' : 'Menghubungkan…'}
        </Badge>
      )}
    </div>
  );
}
