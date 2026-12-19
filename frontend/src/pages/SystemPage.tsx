import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { BROWSER_NAMES, extensionTelegramSchema, type BrowsersResponse, type ExtensionsResponse, type GpuDevice, type GpuStatus, type PublicSettings, type SessionInfo, type SystemResources } from '@seal-msb/shared';
import { api } from '@/api';
import { formatBytes, formatBytesPair, formatClock, formatDuration, gpuRenderingLabel } from '@/format';
import { usePolling } from '@/hooks';
import { Link } from '@/router';
import { Dot, ErrorAlert, Loading, Meter, SessionId, StatusBadge, browserVersion, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type Tab = 'status' | 'browsers' | 'extensions' | 'config';

export function SystemPage({ initialTab = 'status' }: { initialTab?: Tab }) {
  const health = usePolling(() => api.health(), 10000);
  const [tab, setTab] = useState<Tab>(initialTab);
  const ok = health.data?.status === 'ok';
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 flex-1 text-2xl font-semibold">Sistem</h1>
        {health.data && (
          <Badge>
            <Dot className={ok ? 'bg-ok' : 'bg-warn'} />
            {ok ? 'Layanan sehat' : 'Layanan terganggu'}
          </Badge>
        )}
        {health.data && <span className="font-mono text-[13px] text-muted-foreground">v{health.data.version}</span>}
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList aria-label="Bagian sistem">
          <TabsTrigger value="status">Status</TabsTrigger>
          <TabsTrigger value="browsers">Browser</TabsTrigger>
          <TabsTrigger value="extensions">Extension</TabsTrigger>
          <TabsTrigger value="config">Konfigurasi</TabsTrigger>
        </TabsList>
        <TabsContent value="status">
          <StatusTab />
        </TabsContent>
        <TabsContent value="browsers">
          <BrowsersTab />
        </TabsContent>
        <TabsContent value="extensions">
          <ExtensionsTab />
        </TabsContent>
        <TabsContent value="config">
          <ConfigTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="m-0 min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Mono = ({ children, className }: { children: ReactNode; className?: string }) => <span className={`font-mono ${className ?? ''}`}>{children}</span>;

// ------------------------------------------------------------------ status

function StatusTab() {
  const res = usePolling(() => api.resources(), 5000);
  const sessions = usePolling(() => api.sessions(), 5000);
  const r = res.data;
  if (!r) return res.error ? <ErrorAlert title="Status host tidak bisa dimuat" error={res.error} onRetry={() => void res.refresh()} /> : <Loading />;
  const list = sessions.data?.sessions ?? [];
  const running = list.filter((s) => s.state === 'RUNNING');
  const perSession = running.length ? running.reduce((a, s) => a + (s.resources?.memoryBytes ?? 0), 0) / running.length : null;
  return (
    <>
      {r.warnings.length > 0 && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {r.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
            {perSession !== null && <p>Rata-rata satu sesi berjalan memakai {formatBytes(perSession)}.</p>}
          </AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-4">
        <HostCard r={r} />
        <GpuCard gpu={r.gpu} />
      </div>
      <SessionUsage r={r} list={list} perSession={perSession} />
    </>
  );
}

function HostCard({ r }: { r: SystemResources }) {
  const memUsed = r.memory.totalBytes - r.memory.availableBytes;
  return (
    <Card>
      <CardTitle>Host</CardTitle>
      <Meter label={`CPU, ${r.cpuCount} core`} percent={r.cpuPercent} />
      <Meter
        label={
          <>
            Memori <Mono>{formatBytesPair(memUsed, r.memory.totalBytes)}</Mono>
          </>
        }
        percent={r.memory.usedPercent}
      />
      {r.disk && (
        <Meter
          label={
            <>
              Disk data, sisa <Mono>{formatBytes(r.disk.availableBytes)}</Mono>
            </>
          }
          percent={((r.disk.totalBytes - r.disk.availableBytes) / r.disk.totalBytes) * 100}
        />
      )}
      <KV
        rows={[
          ['Hostname', <Mono key="h">{r.hostname}</Mono>],
          ['Platform', <Mono key="p">{r.platform}</Mono>],
          ['Load average', <Mono key="l">{r.loadAverage.map((l) => l.toFixed(2).replace('.', ',')).join(' / ')}</Mono>],
          ['Uptime host / layanan', <Mono key="u">{`${formatDuration(r.uptimeSeconds)} / ${formatDuration(r.process.uptimeSeconds)}`}</Mono>],
          ['Memori layanan', <Mono key="m">{formatBytes(r.process.rssBytes)}</Mono>],
        ]}
      />
    </Card>
  );
}

function GpuCard({ gpu }: { gpu: GpuStatus }) {
  const dot = gpu.rendering === 'hardware' ? 'bg-ok' : gpu.rendering === 'software' ? 'bg-warn' : 'bg-idle';
  return (
    <Card>
      <CardHeader>
        <CardTitle>GPU</CardTitle>
        <Badge>
          <Dot className={dot} />
          {gpuRenderingLabel(gpu)}
        </Badge>
      </CardHeader>
      {gpu.devices.length === 0 && <p className="m-0 text-[13px] text-muted-foreground">Tidak ada GPU terdeteksi di host ini.</p>}
      {gpu.devices.map((d) => (
        <GpuDeviceView key={d.id} device={d} />
      ))}
      <KV
        rows={[
          ['WEBGL_MODE', <Mono key="w">{gpu.webglMode}</Mono>],
          ['/dev/dri', gpu.devDri ? 'ada' : 'tidak tersedia di sini'],
        ]}
      />
      {gpu.hints.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
          {gpu.hints.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function GpuDeviceView({ device: d }: { device: GpuDevice }) {
  const sensors = [
    d.temperatureC !== null && `${d.temperatureC.toFixed(0)} °C`,
    d.powerWatts !== null && `${d.powerWatts.toFixed(1).replace('.', ',')} W`,
    d.clockMHz !== null && (d.clockMaxMHz ? `${d.clockMHz} / ${d.clockMaxMHz} MHz` : `${d.clockMHz} MHz`),
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-3.5 border-b pb-3.5">
      <div className="flex items-center gap-2">
        <strong className="flex-1">{d.name}</strong>
        <Badge>{d.accessible ? 'bisa dipakai' : 'tanpa akses'}</Badge>
      </div>
      {d.busyPercent !== null && <Meter label="Utilisasi" percent={d.busyPercent} />}
      {d.vram && (
        <Meter
          label={
            <>
              VRAM <Mono>{`${formatBytes(d.vram.usedBytes)} / ${formatBytes(d.vram.totalBytes)}`}</Mono>
            </>
          }
          percent={(d.vram.usedBytes / d.vram.totalBytes) * 100}
        />
      )}
      {d.gtt && (
        <Meter
          label={
            <>
              GTT <Mono>{`${formatBytes(d.gtt.usedBytes)} / ${formatBytes(d.gtt.totalBytes)}`}</Mono>
            </>
          }
          percent={(d.gtt.usedBytes / d.gtt.totalBytes) * 100}
        />
      )}
      <KV
        rows={[
          ['Driver', <Mono key="d">{d.driver ?? '–'}</Mono>],
          ['Device', <Mono key="v">{[d.renderNode, d.pciId, d.pciSlot].filter(Boolean).join(' · ') || '–'}</Mono>],
          ...(sensors.length ? ([['Sensor', <Mono key="s">{sensors.join(' · ')}</Mono>]] as [ReactNode, ReactNode][]) : []),
        ]}
      />
    </div>
  );
}

function SessionUsage({ r, list, perSession }: { r: SystemResources; list: SessionInfo[]; perSession: number | null }) {
  return (
    <Card>
      <CardHeader className="items-baseline">
        <CardTitle>Pemakaian per sesi</CardTitle>
        <span className="text-[13px] text-muted-foreground">
          <Mono>{r.sessions.running}</Mono> berjalan, <Mono>{r.sessions.configured}</Mono> dikonfigurasi, batas <Mono>{r.sessions.max}</Mono>
          {perSession !== null && (
            <>
              , rata-rata <Mono>{formatBytes(perSession)}</Mono> per sesi
            </>
          )}
        </span>
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Sesi</TableHead>
            <TableHead>Browser</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Memori</TableHead>
            <TableHead className="text-right">CPU</TableHead>
            <TableHead className="text-right">GPU</TableHead>
            <TableHead className="text-right">Aktif</TableHead>
            <TableHead className="text-right">Crash</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map((s) => {
            const res = s.resources;
            return (
              <TableRow key={s.id}>
                <TableCell>
                  <Link to={`/sessions/${encodeURIComponent(s.id)}`} className="inline-flex items-center gap-2 text-foreground no-underline hover:underline">
                    <SessionId id={s.id} />
                    {s.label}
                  </Link>
                </TableCell>
                <TableCell>{BROWSER_NAMES[s.browser]}</TableCell>
                <TableCell>
                  <StatusBadge state={s.state} />
                </TableCell>
                <TableCell className="text-right font-mono">{res ? formatBytes(res.memoryBytes) : <span className="text-muted-foreground">-</span>}</TableCell>
                <TableCell className="text-right font-mono">{res ? `${res.cpuPercent.toFixed(0)}%` : <span className="text-muted-foreground">-</span>}</TableCell>
                <TableCell className="text-right font-mono" title={res?.gpu ? (res.gpu.memoryBytes != null ? `${formatBytes(res.gpu.memoryBytes)} memori GPU` : 'GPU WSL: persentase dan memori tidak tersedia') : res ? 'Tidak ada device GPU terbuka, WebGL berjalan di CPU' : undefined}>
                  {!res ? <span className="text-muted-foreground">-</span> : res.gpu ? (res.gpu.percent != null ? `${res.gpu.percent.toFixed(0)}%` : 'GPU') : 'CPU'}
                </TableCell>
                <TableCell className="text-right font-mono">{s.uptimeSeconds != null ? formatDuration(s.uptimeSeconds) : <span className="text-muted-foreground">-</span>}</TableCell>
                <TableCell className={`text-right font-mono ${s.crashCount > 0 ? 'text-bad' : ''}`}>{s.crashCount}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="m-0 text-xs text-muted-foreground">
        CPU dihitung per satu core. GPU berisi &quot;CPU&quot; jika sesi tidak membuka device GPU, artinya WebGL berjalan di software. Disampel tiap beberapa detik dari /proc.
      </p>
    </Card>
  );
}

// ------------------------------------------------------------------ browsers

function BrowsersTab() {
  const browsers = usePolling(() => api.browsers(), 30000);
  const [scanned, setScanned] = useState<BrowsersResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const data = scanned ?? browsers.data;
  const rescan = () => {
    setBusy(true);
    api
      .rescanBrowsers()
      .then((d) => {
        setScanned(d);
        void browsers.refresh();
        toast('success', 'Daftar browser diperbarui');
      })
      .catch((e: Error) => toast('error', e.message))
      .finally(() => setBusy(false));
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Browser terpasang</CardTitle>
        {data?.scannedAt && (
          <span className="text-[13px] text-muted-foreground">
            Pindai terakhir <Mono>{formatClock(data.scannedAt)}</Mono>
          </span>
        )}
        <Button variant="outline" disabled={busy} onClick={rescan}>
          {busy ? 'Memindai…' : 'Pindai ulang'}
        </Button>
      </CardHeader>
      {browsers.error && !data && <ErrorAlert error={browsers.error} />}
      {!data && !browsers.error && <Loading />}
      {data && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Browser</TableHead>
              <TableHead>Versi</TableHead>
              <TableHead>Path</TableHead>
              <TableHead>Mode</TableHead>
              <TableHead>Dipakai sesi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.browsers.map((b) => (
              <TableRow key={b.kind}>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5">
                    {b.name}
                    {b.kind === data.defaultBrowser && <Badge variant="secondary">bawaan</Badge>}
                  </span>
                </TableCell>
                <TableCell className="font-mono" title={b.version ?? undefined}>
                  {b.available ? (browserVersion(b) ?? 'tidak diketahui') : '–'}
                </TableCell>
                <TableCell className="font-mono text-muted-foreground">{b.path ?? 'belum terpasang'}</TableCell>
                <TableCell>{b.modes.map((m) => (m === 'manual' ? 'Manual' : 'Playwright')).join(', ')}</TableCell>
                <TableCell className="font-mono">{b.sessions.length ? b.sessions.join(', ') : '–'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <CardDescription>
        Pasang browser lain di server dengan <code>sudo scripts/install-browser.sh chrome|brave|opera</code> (container: build dengan <code>EXTRA_BROWSERS</code>), lalu tekan Pindai ulang.
        Setiap browser punya profil sendiri per sesi.
      </CardDescription>
    </Card>
  );
}

// ------------------------------------------------------------------ extensions

function ExtensionsTab() {
  const list = usePolling(() => api.extensions(), 30000);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const data = list.data;

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      toast('success', await fn());
      await list.refresh();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    if (data && file.size > data.maxUploadBytes) {
      toast('error', `File lebih besar dari ${formatBytes(data.maxUploadBytes)}`);
      return;
    }
    void run(async () => {
      const r = await api.uploadExtension(file);
      return `${r.extension.name} ${r.extension.version} ${r.updated ? 'diperbarui. Berlaku setelah sesi yang memakainya di-Restart.' : 'terpasang. Nyalakan di Pengaturan tiap sesi.'}`;
    });
  };

  const remove = async (id: string, name: string) => {
    const ok = await confirm({
      title: `Hapus extension ${name}?`,
      message: 'File extension dihapus dari server. Sesi yang sedang berjalan tetap memakainya sampai di-Restart. Pengaturan extension di tiap profil sesi tidak ikut dihapus.',
      confirmLabel: 'Hapus',
      danger: true,
    });
    if (ok) void run(async () => (await api.deleteExtension(id), `${name} dihapus`));
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Extension browser</CardTitle>
          <input ref={fileRef} type="file" accept=".zip,application/zip" className="hidden" aria-label="Pilih file ZIP extension" onChange={(e) => upload(e.target.files?.[0])} />
          <Button disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? 'Memproses…' : 'Upload ZIP'}
          </Button>
        </CardHeader>
        <CardDescription>
          Upload extension (Manifest V3, paket Chrome/Brave dalam .zip). Di sini extension hanya dipasang di server; nyalakan atau matikan per sesi di halaman
          sesi → Pengaturan → Extension. Upload ulang dengan nama yang sama memperbarui extension dan pengaturannya di tiap sesi tetap tersimpan.
        </CardDescription>
        {list.error && !data && <ErrorAlert error={list.error} onRetry={() => void list.refresh()} />}
        {!data && !list.error && <Loading />}
        {data && data.extensions.length === 0 && <p className="m-0 text-[13px] text-muted-foreground">Belum ada extension. Upload file .zip extension untuk memasangnya di server.</p>}
        {data && data.extensions.length > 0 && (
          <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-md border border-border p-0">
            {data.extensions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
                <div className="min-w-0 flex-1 basis-[260px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{x.name}</span>
                    <Badge variant="secondary" className="font-mono">
                      v{x.version}
                    </Badge>
                  </div>
                  {x.description && <div className="text-[12px] text-muted-foreground">{x.description}</div>}
                  <div className="break-all font-mono text-[11px] text-muted-foreground" title="Folder di server (untuk Load unpacked manual)">
                    {x.path} · diperbarui {new Date(x.updatedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}
                  </div>
                </div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(x.id, x.name)}>
                  Hapus
                </Button>
              </li>
            ))}
          </ul>
        )}
        <CardDescription>
          Berlaku untuk Chromium (bawaan), Brave, dan Opera. Google Chrome versi 137 ke atas mengabaikan pemasangan otomatis: pasang manual lewat <code>chrome://extensions</code> → Load
          unpacked → folder di atas. Firefox tidak dipakai sebagai browser sesi, jadi paket <code>-firefox.zip</code> ditolak.
        </CardDescription>
      </Card>
      {data && <ExtensionTelegram data={data} onSaved={() => void list.refresh()} />}
    </div>
  );
}

function ExtensionTelegram({ data, onSaved }: { data: ExtensionsResponse; onSaved: () => void }) {
  const saved = data.telegram;
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState(saved?.chatId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();

  const run = async (fn: () => Promise<ExtensionsResponse>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      setToken('');
      setChatId(r.telegram?.chatId ?? '');
      toast('success', `${done} Restart sesi yang sedang berjalan untuk menerapkannya.`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const req = extensionTelegramSchema.safeParse({ chatId, ...(token.trim() ? { token } : {}) });
    if (!req.success) {
      setError(req.error.issues.map((i) => i.message).join('. '));
      return;
    }
    void run(() => api.saveExtensionTelegram(req.data), 'Telegram global disimpan.');
  };

  const clear = async () => {
    const ok = await confirm({
      title: 'Hapus Telegram global?',
      message: 'Token dihapus dari server, dan dari sesi yang masih memakainya saat sesi itu di-Restart. Token yang diisi sendiri di popup extension tidak terpengaruh.',
      confirmLabel: 'Hapus',
      danger: true,
    });
    if (ok) void run(() => api.clearExtensionTelegram(), 'Telegram global dihapus.');
  };

  return (
    <form onSubmit={submit}>
      <Card className="gap-4">
        <CardTitle>Notifikasi Telegram (global)</CardTitle>
        <CardDescription>
          Dipakai sebagai bawaan oleh extension di semua sesi. Tiap sesi tetap bisa diubah lewat popup extension → Notifikasi, sampai pengaturan global ini disimpan lagi.
        </CardDescription>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!data.extensions.some((x) => x.serverConfig) && (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>Belum ada extension terpasang yang membaca pengaturan ini. Untuk Seal Extension, upload versi 0.11.0 atau lebih baru.</AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="tg-token">Bot Token</Label>
            <Input
              id="tg-token"
              type="password"
              autoComplete="new-password"
              className="font-mono"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={saved ? '••••••••' : '123456789:AA…'}
              required={!saved}
            />
            <p className="m-0 text-xs text-muted-foreground">
              {saved ? `Tersimpan untuk bot ${saved.botId}. Kosongkan jika tidak ingin menggantinya.` : 'Buat bot di @BotFather dengan /newbot, lalu kirim /start ke bot itu.'}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="tg-chat">Chat ID</Label>
            <Input id="tg-chat" className="font-mono" value={chatId} onChange={(e) => setChatId(e.target.value)} placeholder="123456789" />
            <p className="m-0 text-xs text-muted-foreground">Tujuan pesan. Jika kosong, notifikasi baru aktif setelah Chat ID diisi di popup extension tiap sesi.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? 'Menyimpan…' : 'Simpan'}
          </Button>
          {saved && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void clear()}>
              Hapus
            </Button>
          )}
        </div>
      </Card>
    </form>
  );
}

// ------------------------------------------------------------------ configuration

function ConfigTab() {
  const s = usePolling(() => api.settings(), 30000);
  if (!s.data) return s.error ? <ErrorAlert error={s.error} onRetry={() => void s.refresh()} /> : <Loading />;
  const c: PublicSettings = s.data;
  const sec = (ms: number) => `${ms / 1000} s`;
  return (
    <Card>
      <CardTitle>Konfigurasi aktif</CardTitle>
      <CardDescription>
        Hanya baca. Nilai berasal dari file environment server, misalnya <code>/etc/seal-msb/seal-msb.env</code>. Ubah file itu lalu restart layanan. Password dan secret tidak pernah
        ditampilkan.
      </CardDescription>
      {!c.chromiumSandbox && (
        <Alert variant="destructive">
          <AlertDescription>Sandbox Chromium nonaktif. Aktifkan lagi di produksi (lihat docs/security.md).</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))] gap-4">
        <div className="flex flex-col gap-2.5">
          <h3 className="m-0 text-[13px] font-semibold text-muted-foreground">Sesi dan browser</h3>
          <KV
            rows={[
              ['Game URL', <Mono key="g">{c.gameUrl}</Mono>],
              ['Origin yang diizinkan', <Mono key="o">{c.allowedStartOrigins.join(', ')}</Mono>],
              ['Maks. sesi', <Mono key="m">{c.maxSessions}</Mono>],
              ['Layar', <Mono key="l">{`${c.screen.width}×${c.screen.height}×${c.screen.depth}`}</Mono>],
              ['Window manager', <Mono key="w">{c.windowManager}</Mono>],
              ['Browser bawaan', `${BROWSER_NAMES[c.defaultBrowser]}, mode ${c.defaultBrowserMode === 'manual' ? 'Manual' : 'Playwright'}`],
              ['Sandbox Chromium', c.chromiumSandbox ? 'aktif' : <span className="text-bad">nonaktif</span>],
            ]}
          />
        </div>
        <div className="flex flex-col gap-2.5">
          <h3 className="m-0 text-[13px] font-semibold text-muted-foreground">Timeout dan batas</h3>
          <KV
            rows={[
              ['Start / navigasi / shutdown', <Mono key="t">{`${sec(c.timeouts.browserStartMs)} / ${sec(c.timeouts.navigationMs)} / ${sec(c.timeouts.shutdownMs)}`}</Mono>],
              ['Recovery otomatis', c.recovery.enabled ? <>aktif, maks. <Mono>{c.recovery.maxAttempts}</Mono> percobaan</> : 'nonaktif'],
              ['Peringatan memori / CPU', <Mono key="w">{`${c.resourceLimits.memoryWarnPercent}% / ${c.resourceLimits.cpuWarnPercent}%`}</Mono>],
              ['Auto-stop memori', c.resourceLimits.autoStopOnMemoryPercent === null ? 'nonaktif' : <Mono>{`${c.resourceLimits.autoStopOnMemoryPercent}%`}</Mono>],
              ['Otomasi', c.automation.enabled ? <>aktif: <Mono>{c.automation.allowedRoutines.join(', ') || 'tanpa rutin'}</Mono></> : 'nonaktif'],
              ['Versi', <Mono key="v">{c.version}</Mono>],
            ]}
          />
        </div>
      </div>
    </Card>
  );
}
