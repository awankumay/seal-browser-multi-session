import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ShieldCheckIcon, UserPlusIcon } from 'lucide-react';
import { ROLES, type AdminAuditEntry, type AdminSlot, type AdminTenant, type AdminUser, type CapacityStatus, type Plan, type Role } from '@seal-msb/shared';
import { SLOT_STATUS, TIER_CLASS, TIER_LABEL, planSpec, remaining } from '@/plans';
import { Meter } from '@/components/common';
import { adminApi, ApiRequestError } from '@/api';
import { ErrorAlert, Loading, Logo, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AuthShell, Field } from './AccountPages';
import { VouchersTab } from './AdminVouchers';

/**
 * Super Admin console (SaaS mode). It can invite and update users, send a password-reset
 * link and read the audit log. It has no access to customers' browser sessions.
 */
export function AdminApp() {
  const [user, setUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    adminApi
      .me()
      .then((s) => setUser(s.authenticated ? (s.username ?? 'admin') : null))
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);
  if (checking) return <Loading label="Menghubungkan…" />;
  if (!user) return <AdminLogin onLoggedIn={setUser} />;
  return <AdminConsole username={user} onLoggedOut={() => setUser(null)} />;
}

function AdminLogin({ onLoggedIn }: { onLoggedIn: (u: string) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await adminApi.login(username, password);
      onLoggedIn(s.username ?? username);
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.status === 401 ? 'Username atau password salah.' : ae.status === 429 ? 'Terlalu banyak percobaan. Tunggu beberapa menit.' : ae.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell title="Masuk Super Admin" subtitle="Kelola pengguna dan log. Tidak ada akses ke sesi browser pelanggan.">
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Field id="adm-user" label="Username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        <Field id="adm-pass" label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <Button type="submit" disabled={busy}>
          {busy ? 'Masuk…' : 'Masuk'}
        </Button>
      </form>
    </AuthShell>
  );
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', player: 'Player', viewer: 'Viewer' };
const STATUS: Record<AdminUser['status'], { label: string; cls: string }> = {
  active: { label: 'Aktif', cls: 'border-ok/40 text-ok' },
  pending: { label: 'Menunggu', cls: 'text-muted-foreground' },
  suspended: { label: 'Ditangguhkan', cls: 'border-bad-border text-bad' },
};

function AdminConsole({ username, onLoggedOut }: { username: string; onLoggedOut: () => void }) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [tenants, setTenants] = useState<AdminTenant[] | null>(null);
  const [logs, setLogs] = useState<AdminAuditEntry[] | null>(null);
  const [capacity, setCapacity] = useState<CapacityStatus | null>(null);
  const [slotsFor, setSlotsFor] = useState<AdminTenant | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [q, setQ] = useState('');
  const [inviting, setInviting] = useState(false);
  const [tab, setTab] = useState('users');
  const confirm = useConfirm();
  const toast = useToast();

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((k) => k + 1), []);
  useEffect(() => {
    let live = true;
    Promise.all([adminApi.users(q || undefined), adminApi.tenants()])
      .then(([u, t]) => {
        if (!live) return;
        setUsers(u.users);
        setTenants(t.tenants);
        setError(null);
      })
      .catch((err: ApiRequestError) => {
        if (!live) return;
        if (err.status === 401) onLoggedOut();
        else setError(err);
      });
    return () => {
      live = false;
    };
  }, [q, reloadKey, onLoggedOut]);
  const openTab = (v: string) => {
    setTab(v);
    if (v === 'logs')
      adminApi
        .logs(200)
        .then((r) => setLogs(r.entries))
        .catch((e: Error) => setError(e));
    if (v === 'capacity')
      adminApi
        .capacity()
        .then(setCapacity)
        .catch((e: Error) => setError(e));
  };

  const logout = async () => {
    await adminApi.logout().catch(() => undefined);
    onLoggedOut();
  };

  const toggleSuspend = async (u: AdminUser) => {
    const suspend = u.status !== 'suspended';
    const ok = await confirm({
      title: suspend ? `Tangguhkan ${u.email}?` : `Aktifkan kembali ${u.email}?`,
      message: suspend ? 'Pengguna langsung keluar dari semua perangkat dan sesi browser miliknya dihentikan. Anda tidak melihat isi sesinya.' : 'Pengguna bisa masuk lagi.',
      confirmLabel: suspend ? 'Tangguhkan' : 'Aktifkan',
      danger: suspend,
    });
    if (!ok) return;
    try {
      await adminApi.updateUser(u.id, { status: suspend ? 'suspended' : 'active' });
      toast('success', suspend ? 'Pengguna ditangguhkan.' : 'Pengguna aktif kembali.');
      load();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  const sendReset = async (u: AdminUser) => {
    const ok = await confirm({
      title: `Kirim link reset ke ${u.email}?`,
      message: 'Link dikirim ke e-mail pengguna (berlaku 30 menit). Anda tidak melihat atau menentukan password-nya.',
      confirmLabel: 'Kirim link',
    });
    if (!ok) return;
    try {
      await adminApi.sendReset(u.id);
      toast('success', 'Link reset sudah dikirim ke e-mail pengguna.');
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  const resendInvite = async (u: AdminUser) => {
    try {
      await adminApi.resendInvite(u.id);
      toast('success', `Undangan baru dikirim ke ${u.email}. Link lama tidak berlaku lagi.`);
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  const resetMfa = async (u: AdminUser) => {
    const ok = await confirm({
      title: `Matikan verifikasi 2 langkah ${u.email}?`,
      message: 'Lakukan hanya bila pengguna kehilangan HP dan kode cadangannya, setelah identitasnya dipastikan. Pengguna diberi tahu lewat e-mail.',
      confirmLabel: 'Matikan',
    });
    if (!ok) return;
    try {
      await adminApi.resetMfa(u.id);
      toast('success', 'Verifikasi 2 langkah dimatikan. Pengguna sudah diberi tahu.');
      load();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 flex items-center gap-3 border-b bg-background/95 px-4 py-2.5 backdrop-blur sm:px-6">
        <Logo />
        <span className="font-semibold">Super Admin</span>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden text-[13px] text-muted-foreground sm:inline">{username}</span>
          <Button variant="outline" size="sm" onClick={() => void logout()}>
            Keluar
          </Button>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-4 px-4 pb-10 pt-4 sm:px-6 sm:pt-6">
        <Alert>
          <ShieldCheckIcon />
          <AlertDescription>Super Admin hanya bisa mengelola akun, paket, dan membaca log. Sesi browser, layar, dan profil pelanggan tidak bisa dibuka dari sini.</AlertDescription>
        </Alert>
        {error && <ErrorAlert error={error} onRetry={load} />}
        <Tabs value={tab} onValueChange={openTab}>
          <div className="flex flex-wrap items-center gap-2">
            <TabsList>
              <TabsTrigger value="users">Pengguna</TabsTrigger>
              <TabsTrigger value="tenants">Tenant</TabsTrigger>
              <TabsTrigger value="vouchers">Voucher</TabsTrigger>
              <TabsTrigger value="capacity">Kapasitas</TabsTrigger>
              <TabsTrigger value="logs">Log</TabsTrigger>
            </TabsList>
            <Button className="ml-auto" onClick={() => setInviting(true)}>
              <UserPlusIcon data-icon="inline-start" />
              Undang pengguna
            </Button>
          </div>

          <TabsContent value="users" className="flex flex-col gap-3">
            <Input placeholder="Cari e-mail, nama, atau tenant…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" aria-label="Cari pengguna" />
            {!users ? (
              <Loading />
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Pengguna</TableHead>
                      <TableHead>Tenant</TableHead>
                      <TableHead>Peran</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Login terakhir</TableHead>
                      <TableHead className="text-right">Aksi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="text-muted-foreground">
                          Belum ada pengguna.
                        </TableCell>
                      </TableRow>
                    )}
                    {users.map((u) => (
                      <TableRow key={u.id}>
                        <TableCell>
                          <div className="font-medium">{u.displayName || '–'}</div>
                          <div className="text-xs text-muted-foreground">{u.email}</div>
                        </TableCell>
                        <TableCell>{u.tenantName ?? '–'}</TableCell>
                        <TableCell>{u.role ? ROLE_LABEL[u.role] : '–'}</TableCell>
                        <TableCell>
                          <Badge className={STATUS[u.status].cls}>{STATUS[u.status].label}</Badge>
                          {!u.emailVerified && u.status !== 'pending' && <div className="text-xs text-muted-foreground">E-mail belum diverifikasi</div>}
                          {u.mfaEnabled && <div className="text-xs text-emerald-600 dark:text-emerald-400">2 langkah aktif</div>}
                          {u.lockedUntil && <div className="text-xs text-red-600 dark:text-red-400">Login dikunci sampai {fmt(u.lockedUntil)}</div>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-[13px]">{fmt(u.lastLoginAt)}</TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-2">
                            {u.status === 'pending' ? (
                              <Button size="sm" variant="outline" onClick={() => void resendInvite(u)}>
                                Kirim ulang undangan
                              </Button>
                            ) : (
                              <Button size="sm" variant="outline" disabled={u.status !== 'active'} onClick={() => void sendReset(u)}>
                                Kirim link reset
                              </Button>
                            )}
                            {u.mfaEnabled && (
                              <Button size="sm" variant="outline" onClick={() => void resetMfa(u)}>
                                Matikan 2 langkah
                              </Button>
                            )}
                            <Button size="sm" variant={u.status === 'suspended' ? 'outline' : 'danger'} disabled={u.status === 'pending'} onClick={() => void toggleSuspend(u)}>
                              {u.status === 'suspended' ? 'Aktifkan' : 'Tangguhkan'}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="tenants">
            {!tenants ? (
              <Loading />
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Tenant</TableHead>
                      <TableHead>Anggota</TableHead>
                      <TableHead>Slot paket aktif</TableHead>
                      <TableHead>Jumlah sesi</TableHead>
                      <TableHead>Dibuat</TableHead>
                      <TableHead className="text-right">Aksi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tenants.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell className="font-medium">{t.name}</TableCell>
                        <TableCell>{t.memberCount}</TableCell>
                        <TableCell>{t.activeSlots}</TableCell>
                        <TableCell>{t.sessionCount}</TableCell>
                        <TableCell className="whitespace-nowrap text-[13px]">{fmt(t.createdAt)}</TableCell>
                        <TableCell className="text-right">
                          <Button size="sm" variant="outline" onClick={() => setSlotsFor(t)}>
                            Kelola paket
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Hanya jumlah sesi yang ditampilkan, tanpa nama, isi, atau status sesi.</p>
          </TabsContent>

          <TabsContent value="vouchers">{tab === 'vouchers' && <VouchersTab onUnauthorized={onLoggedOut} />}</TabsContent>

          <TabsContent value="capacity">{!capacity ? <Loading /> : <CapacityView c={capacity} onRefresh={() => openTab('capacity')} />}</TabsContent>

          <TabsContent value="logs">
            {!logs ? (
              <Loading />
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Waktu</TableHead>
                      <TableHead>Pelaku</TableHead>
                      <TableHead>Aksi</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Hasil</TableHead>
                      <TableHead>IP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="whitespace-nowrap text-[13px]">{fmt(e.at)}</TableCell>
                        <TableCell className="text-[13px]">
                          {e.actorType === 'superadmin' ? (
                            `Super Admin (${e.actor ?? '?'})`
                          ) : (
                            <>
                              {e.actorType === 'user' ? 'Pengguna' : e.actorType === 'anonymous' ? 'Anonim' : 'Sistem'}
                              {e.actor ? <span className="text-muted-foreground"> {e.actor.slice(0, 8)}…</span> : null}
                            </>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{e.action}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{e.target ? e.target.replace(/^(user:[0-9a-f]{8})[0-9a-f-]+$/, '$1…') : '–'}</TableCell>
                        <TableCell>
                          <Badge className={e.result === 'ok' ? 'border-ok/40 text-ok' : 'border-bad-border text-bad'}>{e.result}</Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{e.ip ?? '–'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Log tidak berisi isi layar, ketikan, URL, password, atau label sesi.</p>
          </TabsContent>
        </Tabs>
      </main>
      {slotsFor && (
        <SlotsDialog
          tenant={slotsFor}
          onClose={() => {
            setSlotsFor(null);
            load();
          }}
        />
      )}
      {inviting && (
        <InviteDialog
          tenants={tenants ?? []}
          onClose={() => setInviting(false)}
          onInvited={() => {
            setInviting(false);
            toast('success', 'Undangan terkirim ke e-mail pengguna.');
            load();
          }}
        />
      )}
    </div>
  );
}

const NEW_TENANT = '__new__';

/** Mounted only while open, so every invite starts with an empty form. */
function InviteDialog({ tenants, onClose, onInvited }: { tenants: AdminTenant[]; onClose: () => void; onInvited: () => void }) {
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('owner');
  const [tenant, setTenant] = useState(NEW_TENANT);
  const [tenantName, setTenantName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.invite({ email, role, ...(displayName ? { displayName } : {}), ...(tenant === NEW_TENANT ? { tenantName } : { tenantId: tenant }) });
      onInvited();
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.code === 'EMAIL_TAKEN' ? 'E-mail ini sudah terdaftar.' : ae.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Undang pengguna</DialogTitle>
          <DialogDescription>Pengguna menerima link undangan dan membuat password sendiri. Anda tidak pernah mengetahui password-nya.</DialogDescription>
        </DialogHeader>
        <form id="invite-form" className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Field id="inv-email" label="E-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          <Field id="inv-name" label="Nama (opsional)" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inv-tenant">Tenant</Label>
            <Select value={tenant} onValueChange={setTenant}>
              <SelectTrigger id="inv-tenant">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NEW_TENANT}>+ Tenant baru</SelectItem>
                {tenants.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {tenant === NEW_TENANT && <Field id="inv-tenant-name" label="Nama tenant baru" value={tenantName} onChange={(e) => setTenantName(e.target.value)} required maxLength={80} />}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inv-role">Peran</Label>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger id="inv-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="m-0 text-xs text-muted-foreground">Owner: kelola sesi. Player: main dan start/stop. Viewer: hanya menonton.</p>
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" form="invite-form" disabled={busy}>
            {busy ? 'Mengirim…' : 'Kirim undangan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CapacityView({ c, onRefresh }: { c: CapacityStatus; onRefresh: () => void }) {
  const pct = (used: number, total: number) => (total > 0 ? Math.min(100, Math.round((used / total) * 100)) : used > 0 ? 100 : 0);
  const n = (v: number) => (Math.round(v * 10) / 10).toLocaleString('id-ID');
  const k = c.slotOversell;
  const rows = [
    { label: 'CPU', unit: 'core', budget: c.cpu.budgetCores, running: c.cpu.reservedCores, sold: c.cpu.soldCores },
    { label: 'RAM', unit: 'GB', budget: c.memory.budgetMb / 1024, running: c.memory.reservedMb / 1024, sold: c.memory.soldMb / 1024 },
    { label: 'Slot GPU', unit: '', budget: c.gpu.slots, running: c.gpu.used, sold: c.gpu.sold },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {rows.map((r) => (
          <div key={r.label} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
            <span className="font-medium">{r.label}</span>
            <Meter label="Terjual (slot aktif)" value={`${n(r.sold)} / ${n(r.budget * k)} ${r.unit}`.trim()} percent={pct(r.sold, r.budget * k)} />
            <Meter label="Dipakai sesi berjalan" value={`${n(r.running)} / ${n(r.budget)} ${r.unit}`.trim()} percent={pct(r.running, r.budget)} />
          </div>
        ))}
      </div>

      <section aria-labelledby="quota-h" className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 id="quota-h" className="m-0 text-base font-semibold">
            Kuota node per paket
          </h2>
          <Button size="sm" variant="outline" className="ml-auto" onClick={onRefresh}>
            Muat ulang
          </Button>
        </div>
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Paket</TableHead>
                <TableHead className="text-right">Slot terjual</TableHead>
                <TableHead className="text-right">Sedang berjalan</TableHead>
                <TableHead className="text-right">Maks per node</TableHead>
                <TableHead className="text-right">Sisa bisa dijual</TableHead>
                <TableHead className="text-right">Bisa start sekarang</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.plans.map((p) => (
                <TableRow key={p.planId}>
                  <TableCell>
                    <span className="font-medium">{p.name}</span> {p.name !== TIER_LABEL[p.tier] && <Badge className={TIER_CLASS[p.tier]}>{TIER_LABEL[p.tier]}</Badge>}
                  </TableCell>
                  <TableCell className="text-right font-mono">{p.sold}</TableCell>
                  <TableCell className="text-right font-mono">{p.running}</TableCell>
                  <TableCell className="text-right font-mono">{p.maxPerNode}</TableCell>
                  <TableCell className="text-right">
                    <Badge className={p.sellable === 0 ? 'border-bad-border text-bad' : p.sellable <= 1 ? 'border-warn-border text-warn' : 'border-ok/40 text-ok'}>
                      <span className="font-mono">{p.sellable}</span>
                      {p.sellable === 0 && ' · penuh'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono">{p.startableNow}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <p className="m-0 text-xs text-muted-foreground">
        Slot hanya bisa ditambah selama masih ada sisa kuota, jadi node tidak menjual lebih dari yang bisa ia jalankan
        {k > 1 ? ` (SLOT_OVERSELL=${k}: slot terjual boleh sampai ${k}× kapasitas, dengan anggapan tidak semua pelanggan online bersamaan)` : ' (semua slot terjual bisa berjalan bersamaan)'}. Trial otomatis tetap diberikan dan ikut dihitung. Paket Low/Trial dihitung CPU-nya dibagi {c.overcommitRatio}; Medium dihitung tanpa GPU karena bisa turun ke CPU.{' '}
        {c.cgroupEnforced ? 'Batas CPU/RAM per sesi ditegakkan lewat cgroup.' : 'Batas per sesi belum ditegakkan (SESSION_CGROUP_ROOT belum diatur); jatah hanya dihitung saat start.'} Tidak ada informasi tenant atau isi sesi di sini.
      </p>
    </div>
  );
}

/** Grant, change, extend and revoke a tenant's package slots. Shows "in use", never which session. */
function SlotsDialog({ tenant, onClose }: { tenant: AdminTenant; onClose: () => void }) {
  const [slots, setSlots] = useState<AdminSlot[] | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [quota, setQuota] = useState<Map<string, number>>(new Map());
  const [planId, setPlanId] = useState('');
  const [days, setDays] = useState('30');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const confirm = useConfirm();
  const toast = useToast();
  useEffect(() => {
    let live = true;
    Promise.all([adminApi.tenantSlots(tenant.id), adminApi.plans(), adminApi.capacity()])
      .then(([s, p, c]) => {
        if (!live) return;
        setSlots(s.slots);
        setPlans(p.plans);
        setQuota(new Map(c.plans.map((q) => [q.planId, q.sellable])));
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [tenant.id, reloadKey]);
  const reload = () => setReloadKey((k) => k + 1);
  const choice = planId || plans.find((p) => !p.trial)?.id || '';
  const left = quota.get(choice);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast('success', done);
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const grant = (e: FormEvent) => {
    e.preventDefault();
    void run(() => adminApi.grantSlot(tenant.id, { planId: choice, days: Number(days) }), 'Slot paket ditambahkan.');
  };
  const revoke = async (s: AdminSlot) => {
    const ok = await confirm({
      title: `Cabut slot ${s.plan?.name ?? s.planId}?`,
      message: s.inUse ? 'Sesi yang memakai slot ini langsung dihentikan. Profil browser tetap tersimpan. Anda tidak melihat sesi mana yang dihentikan.' : 'Slot tidak bisa dipakai lagi.',
      confirmLabel: 'Cabut',
      danger: true,
    });
    if (ok) void run(() => adminApi.revokeSlot(s.id), 'Slot dicabut.');
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Paket {tenant.name}</DialogTitle>
          <DialogDescription>Satu slot menjalankan satu sesi dengan spek paketnya. Perubahan paket berlaku saat sesi dimulai berikutnya.</DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!slots ? (
          <Loading />
        ) : (
          <div className="max-h-[45vh] overflow-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Paket</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Berlaku sampai</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {slots.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground">
                      Belum ada slot.
                    </TableCell>
                  </TableRow>
                )}
                {slots.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="flex items-center gap-1.5 font-medium">
                        {s.plan?.name ?? s.planId}
                        {s.plan && s.plan.name !== TIER_LABEL[s.plan.tier] && <Badge className={TIER_CLASS[s.plan.tier]}>{TIER_LABEL[s.plan.tier]}</Badge>}
                      </div>
                      {s.plan && <div className="text-xs text-muted-foreground">{planSpec(s.plan)}</div>}
                    </TableCell>
                    <TableCell>
                      <Badge className={SLOT_STATUS[s.status].cls}>{SLOT_STATUS[s.status].label}</Badge>
                      {s.status === 'active' && <div className="text-xs text-muted-foreground">{s.inUse ? 'Dipakai' : 'Belum dipakai'}</div>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-[13px]">
                      {fmt(s.expiresAt)}
                      {s.status === 'active' && <div className="text-xs text-muted-foreground">{remaining(s.expiresAt)}</div>}
                    </TableCell>
                    <TableCell>
                      {s.status !== 'revoked' && (
                        <div className="flex flex-wrap justify-end gap-2">
                          <Select value="" onValueChange={(v) => void run(() => adminApi.updateSlot(s.id, { planId: v }), 'Paket slot diganti.')}>
                            <SelectTrigger size="sm" aria-label="Ganti paket" disabled={busy}>
                              <SelectValue placeholder="Ganti paket" />
                            </SelectTrigger>
                            <SelectContent>
                              {plans
                                .filter((p) => p.id !== s.planId && !p.trial)
                                .map((p) => (
                                  <SelectItem key={p.id} value={p.id} disabled={quota.get(p.id) === 0}>
                                    {p.name}
                                    {quota.get(p.id) === 0 ? ' (kuota habis)' : ''}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => adminApi.updateSlot(s.id, { extendDays: 30 }), 'Slot diperpanjang 30 hari.')}>
                            +30 hari
                          </Button>
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => void revoke(s)}>
                            Cabut
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <form className="flex flex-wrap items-end gap-3" onSubmit={grant}>
          <div className="flex min-w-[160px] flex-1 flex-col gap-1.5">
            <Label htmlFor="slot-plan">Tambah slot</Label>
            <Select value={choice} onValueChange={setPlanId}>
              <SelectTrigger id="slot-plan">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name === TIER_LABEL[p.tier] ? p.name : `${p.name} (${TIER_LABEL[p.tier]})`} · sisa {quota.get(p.id) ?? '?'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex w-28 flex-col gap-1.5">
            <Label htmlFor="slot-days">Lama (hari)</Label>
            <Input id="slot-days" type="number" min={1} max={366} value={days} onChange={(e) => setDays(e.target.value)} required />
          </div>
          <Button type="submit" disabled={busy || !choice || left === 0}>
            Tambah
          </Button>
          {left === 0 && <p className="m-0 basis-full text-xs text-bad">Kuota node untuk paket ini habis. Cabut slot lain atau tambah kapasitas server.</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Selesai
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
