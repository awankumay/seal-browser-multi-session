import { useState, type FormEvent, type ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { BROWSER_NAMES, type BrowserKind, type SessionInfo, type SessionLogEntry } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { cn } from '@/lib/utils';
import { formatBytes, formatClock, formatDuration, formatPercent, formatRelative, formatTime } from '@/format';
import { usePolling } from '@/hooks';
import { Link, useRouter } from '@/router';
import { canStop, useSessionAction } from '@/components/SessionActions';
import { BrowserModeField, BrowserPicker, Dot, ErrorAlert, Loading, SessionId, StatusBadge, browserName, browserVersion, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type Tab = 'overview' | 'log' | 'settings' | 'diag';

export function SessionPage({ id }: { id: string }) {
  const session = usePolling(() => api.session(id), 3000, [id]);
  const logs = usePolling(() => api.logs(id, 200), 4000, [id]);
  const browsers = usePolling(() => api.browsers(), 60000);
  const [tab, setTab] = useState<Tab>('overview');
  const s = session.data;
  const refresh = () => void session.refresh();

  if (session.error && (session.error as ApiRequestError).status === 404) return <ErrorAlert error={`Sesi ${id} tidak ada.`} />;
  if (!s) return session.error ? <ErrorAlert title="Detail sesi tidak bisa dimuat" error={session.error} onRetry={refresh} /> : <Loading />;
  const version = browsers.data?.browsers.find((b) => b.kind === s.browser);

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-[13px] text-muted-foreground">
        <Link to="/" className="text-primary">
          Sesi
        </Link>{' '}
        <span aria-hidden="true">/</span> <span className="font-mono">{s.id}</span>
      </nav>

      <div className="flex flex-wrap items-center gap-3.5">
        <SessionId id={s.id} />
        <div className="min-w-[220px] flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="m-0 text-2xl font-semibold">{s.label}</h1>
            <StatusBadge state={s.state} />
          </div>
          <p className="m-0 mt-0.5 text-[13px] text-muted-foreground">
            {browserName(s.browser)}
            {version ? ` ${browserVersion(version) ?? ''}` : ''} · {s.browserMode === 'manual' ? 'Manual' : 'Playwright'} · display <span className="font-mono">:{s.display}</span> · aktif{' '}
            <span className="font-mono">{formatDuration(s.uptimeSeconds)}</span>
          </p>
        </div>
        <HeaderActions s={s} onChanged={refresh} />
      </div>

      {s.lastError && (s.state === 'CRASHED' || s.state === 'ERROR') && <ErrorAlert title={s.state === 'CRASHED' ? 'Browser crash' : 'Browser error'} error={s.lastError} />}

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList aria-label="Bagian sesi">
          <TabsTrigger value="overview">Ringkasan</TabsTrigger>
          <TabsTrigger value="log">Log</TabsTrigger>
          <TabsTrigger value="settings">Pengaturan</TabsTrigger>
          <TabsTrigger value="diag">Diagnostik</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Overview s={s} logs={logs.data?.entries ?? []} onAllLogs={() => setTab('log')} />
        </TabsContent>
        <TabsContent value="log">
          <LogTab entries={logs.data?.entries ?? []} error={logs.error} />
        </TabsContent>
        <TabsContent value="settings">
          <SessionSettings key={s.id} session={s} onSaved={refresh} />
          <SessionExtensions session={s} onSaved={refresh} />
          <DangerZone session={s} />
        </TabsContent>
        <TabsContent value="diag">
          <Diagnostics session={s} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function HeaderActions({ s, onChanged }: { s: SessionInfo; onChanged: () => void }) {
  const { navigate } = useRouter();
  const { busy, run } = useSessionAction(s, onChanged);
  const transitional = s.state === 'STARTING' || s.state === 'STOPPING';
  return (
    <div className="flex flex-wrap gap-2">
      {canStop(s) && (
        <Button variant="outline" disabled={!!busy || transitional} onClick={() => void run('restart')}>
          {busy === 'restart' ? 'Restart…' : 'Restart'}
        </Button>
      )}
      {canStop(s) && (
        <Button variant="danger" disabled={!!busy || transitional} onClick={() => void run('stop')}>
          {busy === 'stop' ? 'Menghentikan…' : 'Stop'}
        </Button>
      )}
      {s.state === 'RUNNING' ? (
        <Button disabled={!s.viewerAvailable} onClick={() => navigate(`/viewer/${encodeURIComponent(s.id)}`)}>
          Buka viewer
        </Button>
      ) : (
        !canStop(s) && (
          <Button disabled={!!busy || transitional} onClick={() => void run('start')}>
            {busy === 'start' ? 'Memulai…' : 'Mulai'}
          </Button>
        )
      )}
    </div>
  );
}

/** Two-column key/value list used by every card. */
function KV({ rows }: { rows: [ReactNode, ReactNode, string?][] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
      {rows.map(([k, v, title], i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="m-0 min-w-0 truncate" title={title}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono">{children}</span>;
const Dim = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>;

function Overview({ s, logs, onAllLogs }: { s: SessionInfo; logs: SessionLogEntry[]; onAllLogs: () => void }) {
  const r = s.resources;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))] gap-4">
      <Card>
        <CardTitle>Halaman saat ini</CardTitle>
        <KV
          rows={[
            ['URL', <Mono key="u">{s.currentUrl ?? '–'}</Mono>, s.currentUrl ?? undefined],
            ['Judul', s.pageTitle ?? '–'],
            ['Aktivitas', formatRelative(s.lastActivityAt)],
          ]}
        />
        {s.state === 'RUNNING' && s.controllable && <NavigateHome session={s} />}
        {s.state === 'RUNNING' && !s.controllable && <p className="m-0 text-xs text-muted-foreground">Mode Manual: halaman tidak bisa dibuka dari dashboard. Tekan F5 di viewer untuk memuat ulang.</p>}
      </Card>

      <Card>
        <CardTitle>Sumber daya</CardTitle>
        <KV
          rows={[
            ['CPU', r ? <><Mono>{formatPercent(r.cpuPercent, 1)}</Mono> <Dim>dari satu core</Dim></> : '–'],
            ['Memori', r ? <><Mono>{formatBytes(r.memoryBytes)}</Mono> <Dim>· {r.processCount} proses</Dim></> : '–'],
            [
              'GPU',
              !r ? '–' : r.gpu?.percent != null ? <><Mono>{formatPercent(r.gpu.percent)}</Mono> <Dim>· {formatBytes(r.gpu.memoryBytes ?? 0)} VRAM</Dim></> : r.gpu ? <Dim>Dipakai (GPU WSL, persentase tidak tersedia)</Dim> : <Dim>Tidak dipakai (WebGL software di CPU)</Dim>,
            ],
          ]}
        />
      </Card>

      <Card>
        <CardTitle>Riwayat</CardTitle>
        <KV
          rows={[
            ['Dibuat', <Mono key="c">{formatTime(s.createdAt)}</Mono>],
            ['Dimulai', <Mono key="s">{formatTime(s.startedAt)}</Mono>],
            ['Berhenti terakhir', <Mono key="t">{formatTime(s.stoppedAt)}</Mono>],
            ['Crash / restart', <><Mono>{s.crashCount}</Mono> / <Mono>{s.restartCount}</Mono></>],
            ['Recovery otomatis', <><Mono>{s.recoveryAttempts}</Mono> percobaan</>],
            ['Kesehatan', s.health],
          ]}
        />
      </Card>

      <Card className="col-span-full">
        <CardHeader>
          <CardTitle>Log terbaru</CardTitle>
          <Button variant="outline" size="sm" onClick={onAllLogs}>
            Lihat semua log
          </Button>
        </CardHeader>
        <LogLines entries={logs.slice(-5)} />
      </Card>
    </div>
  );
}

const LEVEL_COLOR: Record<SessionLogEntry['level'], string> = { debug: 'text-muted-foreground', info: 'text-ok', warn: 'text-warn', error: 'text-bad' };

function LogLines({ entries, className }: { entries: SessionLogEntry[]; className?: string }) {
  if (entries.length === 0) return <p className="m-0 text-[13px] text-muted-foreground">Belum ada entri log.</p>;
  return (
    <div role="log" className={cn('grid grid-cols-[auto_auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-xs', className)}>
      {[...entries].reverse().map((e, i) => (
        <div key={`${e.time}-${i}`} className="contents" data-level={e.level}>
          <span className="text-muted-foreground">{formatClock(e.time)}</span>
          <span className={LEVEL_COLOR[e.level]}>{e.level}</span>
          <span className="break-words">{e.message}</span>
        </div>
      ))}
    </div>
  );
}

function LogTab({ entries, error }: { entries: SessionLogEntry[]; error: Error | null }) {
  const [q, setQ] = useState('');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const needle = q.trim().toLowerCase();
  const shown = entries.filter((e) => (!onlyProblems || e.level === 'warn' || e.level === 'error') && (!needle || e.message.toLowerCase().includes(needle)));
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" placeholder="Cari di log" aria-label="Cari di log" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-[200px] flex-1" />
        <Label className="font-normal text-muted-foreground">
          <Checkbox checked={onlyProblems} onCheckedChange={(v) => setOnlyProblems(v === true)} />
          Hanya warn dan error
        </Label>
        <Badge>
          <Dot className={error ? 'bg-bad' : 'bg-ok'} />
          {error ? 'Gagal memuat' : 'Diperbarui tiap 4 s'}
        </Badge>
      </div>
      {error && <ErrorAlert error={error} />}
      <div className="max-h-[520px] overflow-auto rounded-lg border bg-background p-3">
        <LogLines entries={shown} />
      </div>
    </Card>
  );
}

function NavigateHome({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          api
            .navigate(session.id)
            .then(() => toast('success', 'Halaman awal dibuka lagi'))
            .catch((e: Error) => toast('error', e.message))
            .finally(() => setBusy(false));
        }}
      >
        Buka lagi halaman awal
      </Button>
    </div>
  );
}

function SessionExtensions({ session, onSaved }: { session: SessionInfo; onSaved: () => void }) {
  const list = usePolling(() => api.extensions(), 30000);
  // The saved choice, shown until the next session poll catches up.
  const [saved, setSaved] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const items = list.data?.extensions;
  const on = saved ?? session.extensions;

  const toggle = async (id: string, name: string, v: boolean) => {
    setBusy(true);
    try {
      const r = await api.updateSession(session.id, { extensions: v ? [...on, id] : on.filter((e) => e !== id) });
      setSaved(r.extensions);
      toast('success', `${name} ${v ? 'dinyalakan' : 'dimatikan'} untuk sesi ini. ${canStop(r) ? 'Restart sesi untuk menerapkannya.' : 'Berlaku saat sesi dimulai.'}`);
      onSaved();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardTitle>Extension</CardTitle>
      <CardDescription>Hanya untuk sesi ini. Perubahan langsung disimpan dan berlaku setelah sesi di-Start atau Restart.</CardDescription>
      {list.error && !items && <ErrorAlert error={list.error} onRetry={() => void list.refresh()} />}
      {!items && !list.error && <Loading />}
      {items?.length === 0 && (
        <p className="m-0 text-[13px] text-muted-foreground">
          Belum ada extension terpasang. Upload di{' '}
          <Link to="/system" className="text-primary">
            Sistem
          </Link>{' '}
          → Extension.
        </p>
      )}
      {items?.map((x) => (
        <div key={x.id} className="flex items-center gap-3">
          <Switch id={`ext-${x.id}`} checked={on.includes(x.id)} disabled={busy} onCheckedChange={(v) => void toggle(x.id, x.name, v)} />
          <Label htmlFor={`ext-${x.id}`}>
            {x.name} <span className="font-mono text-xs font-normal text-muted-foreground">v{x.version}</span>
          </Label>
        </div>
      ))}
    </Card>
  );
}

function SessionSettings({ session, onSaved }: { session: SessionInfo; onSaved: () => void }) {
  const [label, setLabel] = useState(session.label);
  const [startUrl, setStartUrl] = useState(session.startUrl);
  const [autoStart, setAutoStart] = useState(session.autoStart);
  const [browserMode, setBrowserMode] = useState(session.browserMode);
  const [browser, setBrowser] = useState<BrowserKind>(session.browser);
  const browsers = usePolling(() => api.browsers(), 60000);
  const modes = browsers.data?.browsers.find((b) => b.kind === browser)?.modes;
  const pickBrowser = (k: BrowserKind) => {
    setBrowser(k);
    const m = browsers.data?.browsers.find((b) => b.kind === k)?.modes ?? [];
    if (!m.includes(browserMode) && m[0]) setBrowserMode(m[0]);
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateSession(session.id, { label, startUrl, autoStart, browserMode, ...(browser !== session.browser ? { browser } : {}) });
      toast('success', 'Pengaturan disimpan');
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)}>
      <Card className="gap-4">
        <CardTitle>Pengaturan sesi</CardTitle>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="set-label">Label</Label>
            <Input id="set-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} required />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="set-url">URL awal</Label>
            <Input id="set-url" className="font-mono" value={startUrl} onChange={(e) => setStartUrl(e.target.value)} type="url" required />
            <p className="m-0 text-xs text-muted-foreground">Hanya origin di ALLOWED_START_ORIGINS yang diterima.</p>
          </div>
        </div>
        <div className="max-w-[560px]">{browsers.data ? <BrowserPicker browsers={browsers.data.browsers} value={browser} onChange={pickBrowser} /> : <Loading label="Memuat daftar browser…" />}</div>
        {browser !== session.browser && (
          <Alert variant="warning" className="max-w-[720px]">
            <TriangleAlertIcon />
            <AlertDescription>
              Ganti browser berarti profil baru: login game tidak ikut pindah, jadi login lagi lewat viewer setelah start berikutnya. Profil {BROWSER_NAMES[session.browser]} tetap
              tersimpan dan kembali dipakai jika Anda beralih lagi.
            </AlertDescription>
          </Alert>
        )}
        <BrowserModeField id="set-mode" value={browserMode} onChange={setBrowserMode} allowed={modes} />
        <div className="flex items-center gap-3">
          <Switch id="set-auto" checked={autoStart} onCheckedChange={setAutoStart} />
          <Label htmlFor="set-auto">Mulai otomatis saat server menyala</Label>
        </div>
        <p className="m-0 text-xs text-muted-foreground">URL awal, browser, dan mode dipakai pada start berikutnya.</p>
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Menyimpan…' : 'Simpan perubahan'}
          </Button>
        </div>
      </Card>
    </form>
  );
}

function Diagnostics({ session }: { session: SessionInfo }) {
  const routines = usePolling(() => api.routines(), 60000);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Card>
      <CardTitle>Rutin diagnostik</CardTitle>
      <CardDescription>Hanya rutin yang disetujui. Gameplay tidak pernah diotomasi. Tidak tersedia di mode Manual.</CardDescription>
      {!session.controllable && <Alert><AlertDescription>Sesi ini memakai mode Manual, jadi rutin diagnostik tidak bisa dijalankan.</AlertDescription></Alert>}
      {routines.data && !routines.data.enabled && (
        <Alert>
          <AlertDescription>Otomasi dimatikan (AUTOMATION_ENABLED=false).</AlertDescription>
        </Alert>
      )}
      {!routines.data && (routines.error ? <ErrorAlert error={routines.error} /> : <Loading />)}
      <ul className="m-0 flex list-none flex-col p-0">
        {(routines.data?.routines ?? []).map((r) => (
          <li key={r.name} className="flex items-center gap-3 border-t py-3">
            <div className="flex-1">
              <div className="font-mono font-medium">{r.name}</div>
              <div className="text-[13px] text-muted-foreground">{r.description}</div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={!r.enabled || !session.controllable || session.state !== 'RUNNING' || !!busy}
              onClick={() => {
                setBusy(r.name);
                api
                  .runRoutine(session.id, r.name)
                  .then((res) => setResult(JSON.stringify(res, null, 2)))
                  .catch((e: Error) => setResult(e.message))
                  .finally(() => setBusy(null));
              }}
            >
              {busy === r.name ? 'Berjalan…' : 'Jalankan'}
            </Button>
          </li>
        ))}
      </ul>
      {result && <pre className="m-0 max-h-[300px] overflow-auto rounded-lg border bg-background p-3 font-mono text-xs">{result}</pre>}
    </Card>
  );
}

function DangerZone({ session }: { session: SessionInfo }) {
  const confirm = useConfirm();
  const toast = useToast();
  const { navigate } = useRouter();
  const stopped = ['STOPPED', 'ERROR', 'CRASHED'].includes(session.state);
  const remove = async (deleteProfile: boolean) => {
    const ok = await confirm({
      title: `Hapus sesi ${session.label}?`,
      message: deleteProfile
        ? 'Sesi dihapus dan profil browsernya (login, cookie, storage) dipindahkan ke data/trash di server. Anda perlu login ke game lagi.'
        : 'Sesi dihapus dari dashboard. Profil browsernya tetap di disk dan dipakai lagi jika Anda membuat sesi dengan ID yang sama.',
      confirmLabel: 'Hapus sesi',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSession(session.id, deleteProfile);
      toast('success', `Sesi ${session.id} dihapus`);
      navigate('/');
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };
  return (
    <Card className="border-bad-border">
      <CardTitle className="text-bad">Hapus sesi</CardTitle>
      <CardDescription>
        {stopped ? 'Pilih apakah profil browser (login, cookie, storage) ikut dibuang.' : 'Stop sesi dulu sebelum menghapus. Pilih apakah profil browser (login, cookie, storage) ikut dibuang.'}
      </CardDescription>
      <CardContent className="flex-row flex-wrap gap-2">
        <Button variant="danger" disabled={!stopped} onClick={() => void remove(false)}>
          Hapus, simpan profil
        </Button>
        <Button variant="destructive" disabled={!stopped} onClick={() => void remove(true)}>
          Hapus dan pindahkan profil ke trash
        </Button>
      </CardContent>
    </Card>
  );
}
