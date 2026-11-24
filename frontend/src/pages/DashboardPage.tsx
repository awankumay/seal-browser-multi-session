import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDownIcon, EllipsisIcon, Maximize2Icon, PauseIcon, PlayIcon, PlusIcon, TriangleAlertIcon } from 'lucide-react';
import type { SessionInfo, SystemResources } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { cn } from '@/lib/utils';
import { formatBytes, formatBytesPair, formatClock, formatDuration, primaryGpu } from '@/format';
import { useAway, usePolling, useStoredState } from '@/hooks';
import { previewPauseReason, toggleTile, type PauseReason, type TileOverride } from '@/previewPause';
import { saveGameFlag } from '@/gameMode';
import { Link, useRouter } from '@/router';
import { BulkActions } from '@/components/BulkActions';
import { CreateSessionSheet } from '@/components/CreateSessionSheet';
import { LivePreview, type PreviewQuality } from '@/components/LivePreview';
import { useSessionAction } from '@/components/SessionActions';
import { useMedia } from '@/components/GameControls';
import { useDeployMode } from '@/deployMode';
import { RENDER_LABEL, TIER_LABEL } from '@/plans';
import { Dot, ErrorAlert, Meter, SessionId, StatusBadge, browserName, meterTone } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

const FS_SUPPORTED = typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;

const sessionPath = (id: string) => `/sessions/${encodeURIComponent(id)}`;
const viewerPath = (id: string) => `/viewer/${encodeURIComponent(id)}`;

export function DashboardPage() {
  const sessions = usePolling(() => api.sessions(), 3000);
  const saas = useDeployMode() === 'saas';
  // Host-wide numbers are for operators; SaaS customers see their package slots instead.
  const resources = usePolling(() => (saas ? Promise.resolve(null) : api.resources()), 5000);
  const slots = usePolling(() => (saas ? api.slots() : Promise.resolve(null)), 15000);
  const freeSlots = (slots.data?.slots ?? []).filter((s) => s.status === 'active' && !s.sessionId).length;
  const list = sessions.data?.sessions ?? [];
  const max = sessions.data?.max ?? 0;
  const [prefs, setPrefs] = useStoredState('msb.monitor', {
    layout: 'grid',
    focus: '',
    paused: false,
    quality: 'low' as PreviewQuality,
    tiles: {} as Record<string, TileOverride>,
    autoPause: true,
    sidePreviews: 'pause' as 'pause' | 'live',
  });
  const phone = useMedia('(max-width: 639px)');
  const focusId = list.some((s) => s.id === prefs.focus) ? prefs.focus : list[0]?.id;
  const [streaming, setStreaming] = useState<Record<string, boolean>>({});
  const onStreaming = useCallback((id: string, on: boolean) => setStreaming((m) => (m[id] === on ? m : { ...m, [id]: on })), []);
  const previewable = list.filter((s) => s.state === 'RUNNING' && s.viewerAvailable);
  const streamCount = previewable.filter((s) => streaming[s.id]).length;
  // "Jeda semua" / "Lanjutkan semua" is a reset: it drops the per-tile choices so every tile follows it
  const setAll = (paused: boolean) => setPrefs({ paused, tiles: {} });
  const [picked, setPicked] = useState<string[]>([]);
  const selected = picked.filter((id) => list.some((s) => s.id === id));
  const togglePick = (id: string, on: boolean) => setPicked((p) => (on ? [...p.filter((x) => x !== id), id] : p.filter((x) => x !== id)));
  const [creating, setCreating] = useState(false);
  const running = list.filter((s) => s.state === 'RUNNING').length;
  const full = saas ? !!slots.data && freeSlots === 0 : !!sessions.data && list.length >= max;
  const refresh = () => void sessions.refresh();
  const focus = prefs.layout === 'focus' && !phone;

  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[200px] flex-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-2xl">Sesi</h1>
          {sessions.data && saas && (
            <p className="m-0 mt-0.5 text-[13px] text-muted-foreground sm:text-sm">
              <span className="font-mono">{running}</span> berjalan, <span className="font-mono">{freeSlots}</span> slot paket kosong ·{' '}
              <Link to="/plans" className="text-primary">
                {slots.data && slots.data.slots.length === 0 ? 'Klaim voucher di Paket' : 'Lihat paket'}
              </Link>
            </p>
          )}
          {sessions.data && !saas && (
            <p className="m-0 mt-0.5 text-[13px] text-muted-foreground sm:text-sm">
              <span className="font-mono">{running}</span> berjalan, <span className="font-mono">{list.length}</span> dari <span className="font-mono">{max}</span> slot terpakai
            </p>
          )}
        </div>
        <Button onClick={() => setCreating(true)} disabled={full} title={full ? (saas ? 'Tidak ada slot paket kosong' : `Batas sesi tercapai (MAX_SESSIONS=${max})`) : undefined}>
          <PlusIcon data-icon="inline-start" />
          Sesi baru
        </Button>
      </div>

      {resources.data && <ResourceCard r={resources.data} />}

      {sessions.loading && !sessions.data && <WallSkeleton />}
      {sessions.error && (
        <ErrorAlert
          title="Daftar sesi tidak bisa dimuat"
          error={`${sessions.error.message} Sesi yang sedang berjalan tidak terpengaruh.`}
          detail={`GET /api/sessions${sessions.error instanceof ApiRequestError && sessions.error.status ? ` · ${sessions.error.status}` : ''}`}
          onRetry={refresh}
        />
      )}

      {sessions.data && list.length === 0 && <EmptyState onCreate={() => setCreating(true)} />}

      {list.length > 0 && !phone && (
        <div className="flex flex-wrap items-center gap-2.5">
          <ToggleGroup type="single" value={prefs.layout} onValueChange={(v) => v && setPrefs({ layout: v })} aria-label="Tata letak">
            <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
            <ToggleGroupItem value="focus">Fokus</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <span id="quality-l">Kualitas</span>
            <Select value={prefs.quality} onValueChange={(v) => setPrefs({ quality: v as PreviewQuality })}>
              <SelectTrigger size="sm" aria-labelledby="quality-l">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="low">Rendah, hemat bandwidth</SelectItem>
                <SelectItem value="medium">Sedang</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <PreviewMenu prefs={prefs} setAll={setAll} setPrefs={setPrefs} />
          <span className="flex-1" />
          {previewable.length > 0 && (
            <Badge className="stream-count tnum" title="Stream VNC yang terbuka di halaman ini. Pratinjau yang dijeda tidak memakai stream; browser tetap berjalan.">
              <Dot className={streamCount > 0 ? 'bg-ok' : 'bg-idle'} />
              Stream{' '}
              <span className="font-mono">
                {streamCount}/{previewable.length}
              </span>
            </Badge>
          )}
        </div>
      )}

      {selected.length > 0 && <BulkActions sessions={list} selected={selected} onSelect={setPicked} onChanged={refresh} />}

      {phone ? (
        <PhoneWall list={list} quality={prefs.quality} selectable={list.length > 1} selected={selected} onSelect={togglePick} onChanged={refresh} />
      ) : (
        <div className={cn('grid gap-4', focus ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(min(100%,400px),1fr))]')}>
          {list.map((s) => {
            const main = focus && s.id === focusId;
            return (
              <SessionTile
                key={s.id}
                s={s}
                main={main}
                onFocus={main ? undefined : () => setPrefs({ layout: 'focus', focus: s.id })}
                override={prefs.tiles[s.id]}
                pauseAll={prefs.paused}
                side={focus && !main && prefs.sidePreviews === 'pause'}
                autoPause={prefs.autoPause}
                onTogglePause={(pausedNow) => setPrefs({ tiles: toggleTile(prefs.tiles, s.id, pausedNow) })}
                onStreaming={onStreaming}
                quality={prefs.quality}
                onChanged={refresh}
                selectable={list.length > 1}
                selected={selected.includes(s.id)}
                onSelect={(on) => togglePick(s.id, on)}
              />
            );
          })}
        </div>
      )}

      {full && !saas && list.length > 0 && (
        <p className="m-0 text-[13px] text-muted-foreground">
          Batas sesi tercapai (MAX_SESSIONS={max}). Naikkan di file environment setelah mengecek sumber daya di halaman{' '}
          <Link to="/system" className="text-primary">
            Sistem
          </Link>
          .
        </p>
      )}
      {phone && list.length > 1 && (
        <p className="m-0 text-[13px] text-muted-foreground">
          Di HP, hanya sesi teratas yang menampilkan pratinjau langsung agar kuota dan baterai tetap hemat. Ketuk nama sesi untuk detail.
        </p>
      )}

      <CreateSessionSheet
        open={creating}
        onOpenChange={setCreating}
        existing={list.map((s) => s.id)}
        onCreated={() => {
          refresh();
          void slots.refresh();
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------ host resources

function ResourceCard({ r }: { r: SystemResources }) {
  const gpu = primaryGpu(r.gpu);
  const memUsed = r.memory.totalBytes - r.memory.availableBytes;
  const gpuLabel = r.gpu.rendering === 'hardware' ? 'GPU, WebGL hardware' : r.gpu.rendering === 'software' ? 'GPU, WebGL software' : 'GPU';
  return (
    <section aria-label="Sumber daya host" className="rounded-xl border bg-card px-3 py-3 sm:px-4">
      {/* phone: three compact columns */}
      <div className="grid grid-cols-3 gap-3 sm:hidden">
        <MiniStat label="CPU" percent={r.cpuPercent} />
        <MiniStat label="Memori" percent={r.memory.usedPercent} />
        {gpu?.busyPercent != null ? <MiniStat label="GPU" percent={gpu.busyPercent} /> : <MiniStat label="GPU" text={r.gpu.rendering === 'hardware' ? 'HW' : 'CPU'} />}
      </div>
      <div className="hidden flex-wrap items-center gap-x-8 gap-y-3 sm:flex">
        <Meter className="min-w-[200px] flex-1" label="CPU" percent={r.cpuPercent} />
        <Meter
          className="min-w-[200px] flex-1"
          label={
            <>
              Memori <span className="font-mono">{formatBytesPair(memUsed, r.memory.totalBytes)}</span>
            </>
          }
          percent={r.memory.usedPercent}
        />
        {gpu?.busyPercent != null ? (
          <Meter className="min-w-[200px] flex-1" label={gpuLabel} percent={gpu.busyPercent} />
        ) : (
          <div className="flex min-w-[200px] flex-1 justify-between gap-3 text-[13px]">
            <span className="text-muted-foreground">{gpuLabel}</span>
            <span className="truncate">{gpu ? gpu.name : 'tidak ada GPU'}</span>
          </div>
        )}
        <Link to="/system" className="whitespace-nowrap text-[13px] text-primary">
          Detail sistem
        </Link>
      </div>
      {r.warnings.length > 0 && (
        <Alert variant="warning" className="mt-3">
          <TriangleAlertIcon />
          <AlertDescription>
            {r.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function MiniStat({ label, percent, text }: { label: string; percent?: number; text?: string }) {
  const p = Math.max(0, Math.min(100, percent ?? 0));
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('font-mono', percent != null && p >= 75 && 'text-warn')}>{text ?? `${p.toFixed(0)}%`}</span>
      {percent != null && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <span className={cn('block h-full rounded-full', meterTone(p))} style={{ width: `${p}%` }} />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ toolbar

type Prefs = { paused: boolean; autoPause: boolean; sidePreviews: 'pause' | 'live' };

function PreviewMenu({ prefs, setAll, setPrefs }: { prefs: Prefs; setAll: (paused: boolean) => void; setPrefs: (p: Partial<Prefs>) => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          Pratinjau
          {prefs.paused && <Dot className="bg-primary" />}
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Pengaturan pratinjau">
        <Button variant="outline" size="sm" className="justify-start" aria-pressed={prefs.paused} onClick={() => setAll(!prefs.paused)}>
          {prefs.paused ? <PlayIcon data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
          {prefs.paused ? 'Lanjutkan semua pratinjau' : 'Jeda semua pratinjau'}
        </Button>
        <div className="flex items-start gap-2.5">
          <Checkbox id="auto-pause" className="mt-0.5" checked={prefs.autoPause} onCheckedChange={(v) => setPrefs({ autoPause: v === true })} />
          <Label htmlFor="auto-pause" className="flex-col items-start gap-1 font-normal leading-snug">
            Jeda otomatis saat tidak terlihat
            <span className="text-muted-foreground">Stream ditutup saat tile keluar layar atau tab disembunyikan.</span>
          </Label>
        </div>
        <div className="flex flex-col gap-1.5">
          <span id="side-l" className="text-[13px]">
            Pratinjau samping (mode Fokus)
          </span>
          <Select value={prefs.sidePreviews} onValueChange={(v) => setPrefs({ sidePreviews: v as 'pause' | 'live' })}>
            <SelectTrigger size="sm" aria-labelledby="side-l" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pause">Dijeda, lebih ringan</SelectItem>
              <SelectItem value="live">Langsung</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ------------------------------------------------------------------ states

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <Card className="items-center gap-2.5 px-6 py-12 text-center">
      <svg width="40" height="40" viewBox="0 0 22 22" aria-hidden="true">
        <rect x="1" y="1" width="9" height="9" rx="2" fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" />
        <rect x="12" y="1" width="9" height="9" rx="2" fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" />
        <rect x="1" y="12" width="9" height="9" rx="2" fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" />
        <rect x="12" y="12" width="9" height="9" rx="2" fill="none" stroke="var(--primary)" strokeWidth="1.2" strokeDasharray="2 2" />
      </svg>
      <h2 className="m-0 text-[17px] font-semibold">Belum ada sesi</h2>
      <p className="m-0 max-w-[340px] text-muted-foreground">Satu sesi menjalankan satu browser dengan profil sendiri. Buat sesi, lalu login ke game lewat viewer.</p>
      <Button className="mt-1.5" onClick={onCreate}>
        Buat sesi pertama
      </Button>
    </Card>
  );
}

function WallSkeleton() {
  return (
    <div role="status" aria-label="Memuat daftar sesi" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,400px),1fr))] gap-4">
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-3 rounded-xl border bg-card p-3">
          <div className="flex items-center gap-2.5">
            <Skeleton className="size-7" />
            <Skeleton className="h-3.5 flex-1" />
            <Skeleton className="h-5 w-16" />
          </div>
          <Skeleton className="aspect-video w-full" />
          <div className="flex gap-2.5">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3 w-16" />
            <span className="flex-1" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ tiles

interface TileProps {
  s: SessionInfo;
  main: boolean;
  onFocus?: () => void;
  override?: TileOverride;
  pauseAll: boolean;
  side: boolean;
  autoPause: boolean;
  onTogglePause: (pausedNow: boolean) => void;
  onStreaming: (id: string, on: boolean) => void;
  quality: PreviewQuality;
  onChanged: () => void;
  selectable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
}

const PAUSE_TEXT: Record<PauseReason, string> = {
  manual: 'Pratinjau dijeda',
  all: 'Semua pratinjau dijeda',
  side: 'Pratinjau samping dijeda',
  auto: 'Dijeda saat tidak terlihat',
};

function Centered({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center', className)}>{children}</div>;
}

function SessionTile({ s, main, onFocus, override, pauseAll, side, autoPause, onTogglePause, onStreaming, quality, onChanged, selectable, selected, onSelect }: TileProps) {
  const running = s.state === 'RUNNING';
  const canPreview = running && s.viewerAvailable;
  const screenRef = useRef<HTMLDivElement>(null);
  const away = useAway(screenRef, autoPause && canPreview);
  const reason = previewPauseReason({ override, pauseAll, side, away });
  const streamingNow = canPreview && reason === null;
  const [shot, setShot] = useState<{ url: string; at: Date; run: string | null } | null>(null);
  const keepSnapshot = useCallback((url: string) => setShot({ url, at: new Date(), run: s.startedAt }), [s.startedAt]);
  // a frame from before a restart would show a screen that no longer exists
  const snapshot = shot && shot.run === s.startedAt ? shot : null;
  const { navigate } = useRouter();
  const action = useSessionAction(s, onChanged);

  useEffect(() => {
    onStreaming(s.id, streamingNow);
  }, [onStreaming, s.id, streamingNow]);
  useEffect(() => () => onStreaming(s.id, false), [onStreaming, s.id]);

  let screen: ReactNode;
  // a new key after a (re)start reconnects a preview that the previous browser run closed
  if (streamingNow)
    screen = (
      <>
        <LivePreview key={`${quality}:${s.startedAt ?? ''}`} id={s.id} quality={quality} onSnapshot={keepSnapshot} />
        <Button variant="outline" size="sm" className="absolute right-2.5 top-2.5 bg-background/85" aria-label={`Jeda pratinjau ${s.label}`} title="Jeda pratinjau (browser tetap berjalan)" onClick={() => onTogglePause(false)}>
          <PauseIcon data-icon="inline-start" />
          Jeda
        </Button>
      </>
    );
  else if (running && !s.viewerAvailable)
    screen = (
      <Centered className="text-[13px] text-muted-foreground">
        Viewer jarak jauh tidak tersedia; lihat{' '}
        <Link to={sessionPath(s.id)} className="text-primary">
          log sesi
        </Link>
        .
      </Centered>
    );
  else if (canPreview && reason)
    screen = (
      <>
        {snapshot && <img src={snapshot.url} alt="" className="preview-snapshot absolute inset-0 size-full object-contain brightness-50 grayscale-[0.8]" />}
        <Centered className="gap-2 bg-[rgba(10,11,13,0.72)]">
          <strong data-reason={reason}>{PAUSE_TEXT[reason]}</strong>
          <span className="max-w-[34ch] text-[13px] text-muted-foreground">
            Browser tetap berjalan.
            {snapshot && (
              <>
                {' '}
                Frame terakhir <span className="font-mono">{formatClock(snapshot.at)}</span>.
              </>
            )}
          </span>
          {reason !== 'auto' && (
            <Button variant="outline" size="sm" onClick={() => onTogglePause(true)}>
              <PlayIcon data-icon="inline-start" />
              {reason === 'side' ? 'Tampilkan langsung' : 'Lanjutkan pratinjau'}
            </Button>
          )}
        </Centered>
      </>
    );
  else if (s.state === 'STARTING' || s.state === 'STOPPING')
    screen = (
      <Centered className="flex-row gap-2.5 text-muted-foreground">
        <Dot className="bg-warn" />
        {s.state === 'STARTING' ? 'Browser sedang dibuka, biasanya kurang dari 20 detik.' : 'Browser sedang ditutup…'}
      </Centered>
    );
  else if (s.state === 'CRASHED' || s.state === 'ERROR')
    screen = (
      <div role="alert" className="absolute inset-0 flex flex-col justify-center gap-1.5 bg-bad-bg p-5">
        <strong className="text-bad">{s.state === 'CRASHED' ? 'Browser crash' : 'Browser error'}</strong>
        {s.lastError && <span className="line-clamp-3 text-[13px]">{s.lastError}</span>}
        <Link to={sessionPath(s.id)} className="text-[13px] text-primary">
          Lihat log sesi
        </Link>
      </div>
    );
  else
    screen = (
      <Centered>
        <span>Sesi berhenti</span>
        <span className="text-[13px] text-muted-foreground">Profil dan login tetap tersimpan.</span>
      </Centered>
    );

  return (
    <article
      data-session={s.id}
      className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card', selected && 'border-pick', main && 'col-span-full')}
    >
      <header className="flex items-center gap-2.5 px-3 py-2.5">
        {selectable && <Checkbox checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Pilih ${s.label}`} className="pointer-coarse:size-5" />}
        <SessionId id={s.id} label={s.label} />
        <div className="min-w-0 flex-1">
          <Link to={sessionPath(s.id)} className="font-semibold text-foreground no-underline hover:underline">
            {s.label}
          </Link>
          <div className="truncate text-xs text-muted-foreground" title={s.currentUrl ?? undefined}>
            {s.spec ? (
              <>
                Paket {TIER_LABEL[s.spec.tier]} · {RENDER_LABEL[s.spec.render]} · <span className="font-mono">{s.spec.fps} fps</span>
              </>
            ) : (
              <>
                {browserName(s.browser)} · {s.browserMode === 'manual' ? 'Manual' : 'Playwright'} · <span className="font-mono">:{s.display}</span>
              </>
            )}
            {s.pageTitle ? ` · ${s.pageTitle}` : ''}
          </div>
        </div>
        <StatusBadge state={s.state} />
        {onFocus && canPreview && (
          <Button variant="ghost" size="icon-sm" aria-label={`Tampilkan ${s.label} besar`} title="Tampilkan besar" onClick={onFocus}>
            <Maximize2Icon />
          </Button>
        )}
      </header>

      <div ref={screenRef} className={cn('relative border-y bg-screen', main ? 'aspect-[16/8]' : 'aspect-video')}>
        {screen}
      </div>

      <footer className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-3 py-2.5 text-xs">
        <span className="text-muted-foreground">
          CPU <span className="font-mono text-foreground">{s.resources ? `${s.resources.cpuPercent.toFixed(0)}%` : '–'}</span>
        </span>
        <span className="text-muted-foreground">
          RAM <span className="font-mono text-foreground">{s.resources ? formatBytes(s.resources.memoryBytes) : '–'}</span>
        </span>
        <span className="text-muted-foreground">
          Aktif <span className="font-mono text-foreground">{formatDuration(s.uptimeSeconds)}</span>
        </span>
        {s.crashCount > 0 && (
          <span className="text-muted-foreground">
            Crash <span className="font-mono text-foreground">{s.crashCount}</span>
          </span>
        )}
        <span className="flex-1" />
        {running && (
          <Button size="sm" disabled={!s.viewerAvailable} onClick={() => navigate(viewerPath(s.id))}>
            Buka viewer
          </Button>
        )}
        {s.state === 'STOPPED' && (
          <Button size="sm" disabled={!!action.busy} onClick={() => void action.run('start')}>
            {action.busy === 'start' ? 'Memulai…' : 'Mulai'}
          </Button>
        )}
        {(s.state === 'CRASHED' || s.state === 'ERROR') && (
          <Button size="sm" disabled={!!action.busy} onClick={() => void action.run('restart')}>
            {action.busy === 'restart' ? 'Restart…' : 'Restart'}
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" asChild>
          <Link to={sessionPath(s.id)} aria-label={`Detail dan aksi lain untuk ${s.label}`} title="Detail sesi">
            <EllipsisIcon />
          </Link>
        </Button>
      </footer>
    </article>
  );
}

// ------------------------------------------------------------------ phone

/** Phones: one live preview (the first running session), the rest as compact rows. */
function PhoneWall({
  list,
  quality,
  selectable,
  selected,
  onSelect,
  onChanged,
}: {
  list: SessionInfo[];
  quality: PreviewQuality;
  selectable: boolean;
  selected: string[];
  onSelect: (id: string, on: boolean) => void;
  onChanged: () => void;
}) {
  const top = list.find((s) => s.state === 'RUNNING' && s.viewerAvailable);
  const rest = list.filter((s) => s !== top);
  return (
    <>
      {top && <PhoneTop s={top} quality={quality} selectable={selectable} selected={selected.includes(top.id)} onSelect={(on) => onSelect(top.id, on)} />}
      {rest.length > 0 && (
        <ul aria-label={top ? 'Sesi lain' : 'Sesi'} className="m-0 flex list-none flex-col gap-2 p-0">
          {rest.map((s) => (
            <PhoneRow key={s.id} s={s} selectable={selectable} selected={selected.includes(s.id)} onSelect={(on) => onSelect(s.id, on)} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </>
  );
}

/** "Main" on a phone opens the viewer straight in game mode; full screen must be asked for inside the tap. */
function usePlay() {
  const { navigate } = useRouter();
  return (id: string) => {
    saveGameFlag(true);
    if (FS_SUPPORTED && !document.fullscreenElement) void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
    navigate(viewerPath(id));
  };
}

function PhoneTop({ s, quality, selectable, selected, onSelect }: { s: SessionInfo; quality: PreviewQuality; selectable: boolean; selected: boolean; onSelect: (on: boolean) => void }) {
  const play = usePlay();
  const ref = useRef<HTMLDivElement>(null);
  const away = useAway(ref, true);
  return (
    <article data-session={s.id} className={cn('overflow-hidden rounded-xl border bg-card', selected && 'border-pick')}>
      <div ref={ref} className="relative aspect-video border-b bg-screen">
        {away ? (
          <Centered className="text-[13px] text-muted-foreground">Pratinjau dijeda saat tidak terlihat.</Centered>
        ) : (
          <LivePreview key={`${quality}:${s.startedAt ?? ''}`} id={s.id} quality={quality} />
        )}
      </div>
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        {selectable && <Checkbox checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Pilih ${s.label}`} className="size-5" />}
        <SessionId id={s.id} label={s.label} />
        <div className="min-w-0 flex-1">
          <Link to={sessionPath(s.id)} className="font-semibold text-foreground no-underline">
            {s.label}
          </Link>
          <div className="truncate text-xs text-muted-foreground">
            {browserName(s.browser)} · CPU <span className="font-mono">{s.resources ? `${s.resources.cpuPercent.toFixed(0)}%` : '–'}</span> ·{' '}
            <span className="font-mono">{s.resources ? formatBytes(s.resources.memoryBytes) : '–'}</span>
          </div>
        </div>
        <Button onClick={() => play(s.id)}>Main</Button>
      </div>
    </article>
  );
}

function PhoneRow({ s, selectable, selected, onSelect, onChanged }: { s: SessionInfo; selectable: boolean; selected: boolean; onSelect: (on: boolean) => void; onChanged: () => void }) {
  const play = usePlay();
  const action = useSessionAction(s, onChanged);
  const bad = s.state === 'CRASHED' || s.state === 'ERROR';
  const meta = s.state === 'RUNNING' ? (s.viewerAvailable ? 'Berjalan · pratinjau dijeda' : 'Berjalan · viewer tidak tersedia') : bad ? (s.recoveryAttempts > 0 ? 'Crash, recovery gagal' : s.state === 'CRASHED' ? 'Crash' : 'Error') : null;
  return (
    <li data-session={s.id} className={cn('flex flex-col gap-2 rounded-xl border bg-card px-3 py-2.5', bad && 'border-bad-border', selected && 'border-pick')}>
      <div className="flex items-center gap-2.5">
        {selectable && <Checkbox checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Pilih ${s.label}`} className="size-5" />}
        <SessionId id={s.id} label={s.label} />
        <div className="min-w-0 flex-1">
          <Link to={sessionPath(s.id)} className="font-semibold text-foreground no-underline">
            {s.label}
          </Link>
          <div className={cn('flex items-center gap-1.5 text-xs', bad ? 'text-bad' : 'text-muted-foreground')}>
            {meta ? (
              <>
                <Dot className={bad ? 'bg-bad' : 'bg-ok'} />
                {meta}
              </>
            ) : (
              <StatusLine state={s.state} />
            )}
          </div>
        </div>
        {s.state === 'RUNNING' && (
          <Button variant="outline" disabled={!s.viewerAvailable} onClick={() => play(s.id)}>
            Main
          </Button>
        )}
        {(s.state === 'STARTING' || s.state === 'STOPPING') && (
          <Button variant="outline" disabled>
            Main
          </Button>
        )}
        {s.state === 'STOPPED' && (
          <Button variant="outline" disabled={!!action.busy} onClick={() => void action.run('start')}>
            {action.busy === 'start' ? 'Memulai…' : 'Mulai'}
          </Button>
        )}
        {bad && (
          <Button variant="outline" disabled={!!action.busy} onClick={() => void action.run('restart')}>
            Restart
          </Button>
        )}
      </div>
      {bad && (
        <Link to={sessionPath(s.id)} className="text-[13px] text-primary">
          Lihat penyebab di log
        </Link>
      )}
    </li>
  );
}

function StatusLine({ state }: { state: SessionInfo['state'] }) {
  return (
    <>
      <Dot className={state === 'STOPPED' ? 'bg-idle' : 'bg-warn'} />
      {state === 'STOPPED' ? 'Berhenti' : state === 'STARTING' ? 'Memulai' : 'Menghentikan'}
    </>
  );
}

