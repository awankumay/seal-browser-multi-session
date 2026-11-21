import { useEffect, useState } from 'react';
import type RFB from '@novnc/novnc';
import type { StreamStats } from '@seal-msb/shared';
import { api } from '../api';

type FlipDisplay = { flip: (fromQueue?: boolean) => void };

/**
 * Counts screen updates that reach this browser. noVNC calls Display.flip() once at
 * the end of every framebuffer update (queued replays pass fromQueue=true and are
 * skipped), so flips per second is the frame rate of the stream, not of the game.
 */
function useStreamFps(getRfb: () => RFB | null, active: boolean): number | null {
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const display = (getRfb() as unknown as { _display?: FlipDisplay } | null)?._display;
    if (!display || typeof display.flip !== 'function') return;
    const original = display.flip;
    let frames = 0;
    display.flip = function (this: FlipDisplay, fromQueue?: boolean) {
      if (!fromQueue) frames += 1;
      return original.call(this, fromQueue);
    };
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      setFps(Math.round((frames * 1000) / (now - last)));
      frames = 0;
      last = now;
    }, 1000);
    return () => {
      clearInterval(timer);
      display.flip = original;
      setFps(null);
    };
  }, [getRfb, active]);
  return fps;
}

function useServerStats(id: string, active: boolean): StreamStats | null {
  const [stats, setStats] = useState<StreamStats | null>(null);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = () =>
      api
        .streamStats(id)
        .then((s) => !stop && setStats(s))
        .catch(() => undefined);
    void tick();
    const timer = setInterval(tick, 2000);
    return () => {
      stop = true;
      clearInterval(timer);
      setStats(null);
    };
  }, [id, active]);
  return stats;
}

const tone = (bad: boolean, warn: boolean) => (bad ? 'stats-bad' : warn ? 'stats-warn' : undefined);

/** Small overlay on the game: stream FPS, round trip, bandwidth and the container's CPU. */
export function StreamStatsOverlay({ id, getRfb, connected }: { id: string; getRfb: () => RFB | null; connected: boolean }) {
  const fps = useStreamFps(getRfb, connected);
  const stats = useServerStats(id, connected);
  if (!connected) return null;
  const rtt = stats?.viewer?.rttMs ?? null;
  const kbps = stats?.viewer?.sentKbps ?? null;
  const srv = stats?.server;
  const cores = srv?.cpuPercent != null ? srv.cpuPercent / 100 : null;
  const throttled = srv?.throttledPercent ?? null;
  return (
    <div className="stream-stats" role="status" aria-label="Statistik stream" data-testid="stream-stats">
      <span className={fps === null ? undefined : tone(fps < 8, fps < 15)} title="Gambar yang sampai ke browser ini per detik (bukan FPS di dalam game)">
        Stream <b>{fps ?? '–'}</b> fps
      </span>
      <span className={rtt === null ? undefined : tone(rtt > 250, rtt > 120)} title="Waktu bolak-balik browser ⇄ seal-msb lewat tunnel, termasuk antrean gambar">
        Ping <b>{rtt ?? '–'}</b> ms
      </span>
      <span title="Data stream yang dikirim seal-msb ke browser ini">
        <b>{kbps === null ? '–' : (kbps / 1000).toFixed(1)}</b> Mbps
      </span>
      <span className={cores === null ? undefined : tone(false, srv?.cpuLimitCores != null && cores > srv.cpuLimitCores * 0.85)} title="CPU yang dipakai seluruh container seal-msb (semua sesi)">
        CPU <b>{cores === null ? '–' : cores.toFixed(1)}</b>
        {srv?.cpuLimitCores != null ? `/${srv.cpuLimitCores}` : ''} core
      </span>
      {throttled !== null && (
        <span className={tone(throttled >= 25, throttled >= 5)} title="Persentase waktu container ditahan karena mencapai batas CPU; di atas 0% gambar dan game bisa tersendat">
          Throttle <b>{throttled}</b>%
        </span>
      )}
    </div>
  );
}
