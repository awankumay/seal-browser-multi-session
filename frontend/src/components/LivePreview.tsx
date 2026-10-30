import { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { api } from '../api';

export type PreviewQuality = 'low' | 'medium';

/** Opens a noVNC connection with a fresh single-use viewer ticket for this login. */
export async function openRfb(target: HTMLElement, id: string, isCancelled: () => boolean): Promise<RFB | null> {
  const t = await api.viewerToken(id);
  if (isCancelled()) return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new RFB(target, `${proto}//${window.location.host}${t.path}`, { shared: true });
}

/** Small view-only live stream of one session; input never reaches the remote browser. */
export function LivePreview({ id, quality }: { id: string; quality: PreviewQuality }) {
  const screenRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let rfb: RFB | null = null;
    (async () => {
      try {
        if (!screenRef.current) return;
        rfb = await openRfb(screenRef.current, id, () => cancelled);
        if (!rfb) return;
        rfb.viewOnly = true;
        rfb.focusOnClick = false;
        rfb.scaleViewport = true;
        rfb.showDotCursor = false;
        rfb.qualityLevel = quality === 'low' ? 2 : 5;
        rfb.compressionLevel = 9;
        rfb.background = '#0a0b0d';
        rfb.addEventListener('connect', () => setLive(true));
        rfb.addEventListener('disconnect', (e) => {
          if (!cancelled) setFailed((e as CustomEvent<{ clean: boolean }>).detail?.clean ? 'Preview closed.' : 'Preview connection lost.');
        });
      } catch (e) {
        if (!cancelled) setFailed((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
      try {
        rfb?.disconnect();
      } catch {
        /* already closed */
      }
    };
  }, [id, quality, attempt]);

  return (
    <div className="preview">
      <div ref={screenRef} className="preview-screen" aria-label={`Live preview of session ${id}`} role="img" />
      {failed ? (
        <div className="preview-msg">
          <span>{failed}</span>
          <button type="button" className="btn btn-small" onClick={() => {
              setFailed(null);
              setLive(false);
              setAttempt((a) => a + 1);
            }}
          >
            Reconnect preview
          </button>
        </div>
      ) : (
        <span className="preview-tag">{live ? `LIVE · ${quality}` : 'Connecting…'}</span>
      )}
    </div>
  );
}
