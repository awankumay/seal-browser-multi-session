import { useState, type FormEvent, type ReactNode } from 'react';
import { PackageIcon, TicketIcon } from 'lucide-react';
import type { Plan, PlanSlot } from '@seal-msb/shared';
import { api, type ApiRequestError } from '@/api';
import { usePolling } from '@/hooks';
import { SLOT_STATUS, memText, planSpec, remaining, timeLeft } from '@/plans';
import { Link } from '@/router';
import { cn } from '@/lib/utils';
import { CreateSessionSheet } from '@/components/CreateSessionSheet';
import { ErrorAlert, Loading } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const until = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** SaaS: the tenant's package slots, a voucher field, and the package comparison. */
export function PlansPage({ canClaim = false }: { canClaim?: boolean }) {
  const slots = usePolling(() => api.slots(), 15000);
  const plans = usePolling(() => api.plans(), 300000);
  const sessions = usePolling(() => api.sessions(), 15000);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const labels = new Map((sessions.data?.sessions ?? []).map((s) => [s.id, s.label]));
  const list = slots.data?.slots ?? [];
  const active = list.filter((s) => s.status === 'active');
  const used = active.filter((s) => s.sessionId).length;
  const soonest = [...active].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0];
  const sessionOf = (s: PlanSlot) => (s.sessionId ? (labels.get(s.sessionId) ?? s.sessionId) : null);

  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-[26px]">Paket</h1>
          <p className="m-0 text-[13px] text-muted-foreground sm:text-sm">Satu slot menjalankan satu sesi browser dengan spesifikasi paketnya.</p>
        </div>
        {canClaim && <VoucherForm onClaimed={() => void slots.refresh()} />}
      </div>

      {slots.error && <ErrorAlert title="Slot paket tidak bisa dimuat" error={slots.error} onRetry={() => void slots.refresh()} />}
      {!slots.data && !slots.error && <Loading />}

      {slots.data && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Stat label="Slot aktif" value={String(active.length)} />
          <Stat label="Dipakai sesi" value={String(used)} hint={`dari ${active.length}`} />
          <Stat className="col-span-2 md:col-span-1" label="Berakhir paling cepat" value={soonest ? remaining(soonest.expiresAt).replace(' lagi', '') : '–'} hint={soonest ? `· ${until(soonest.expiresAt)}` : undefined} tone={soonest && timeLeft(soonest.startsAt, soonest.expiresAt) < 0.2 ? 'warn' : undefined} />
        </div>
      )}

      {slots.data && list.length === 0 && (
        <Alert>
          <PackageIcon />
          <AlertDescription>{canClaim ? 'Belum ada slot paket aktif. Masukkan kode voucher di atas untuk mulai, atau hubungi admin.' : 'Belum ada slot paket aktif. Minta owner guild Anda menambah paket.'}</AlertDescription>
        </Alert>
      )}

      {list.length > 0 && (
        <section aria-labelledby="slots-h" className="flex flex-col gap-3">
          <h2 id="slots-h" className="m-0 text-base font-semibold">
            Slot Anda
          </h2>
          <div className="hidden rounded-xl border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Paket</TableHead>
                  <TableHead>Spesifikasi</TableHead>
                  <TableHead>Dipakai oleh</TableHead>
                  <TableHead className="w-[220px]">Masa berlaku</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((s) => (
                  <TableRow key={s.id} data-slot={s.id}>
                    <TableCell>
                      <PlanName slot={s} />
                    </TableCell>
                    <TableCell className="text-[13px] text-muted-foreground">{s.plan ? planSpec(s.plan) : '–'}</TableCell>
                    <TableCell>
                      <UsedBy slot={s} label={sessionOf(s)} onCreate={() => setCreatingIn(s.id)} />
                    </TableCell>
                    <TableCell>
                      <TimeLeft slot={s} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge className={SLOT_STATUS[s.status].cls}>{SLOT_STATUS[s.status].label}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-col gap-3 md:hidden">
            {list.map((s) => (
              <article key={s.id} data-slot={s.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <PlanName slot={s} />
                  <Badge className={SLOT_STATUS[s.status].cls}>{SLOT_STATUS[s.status].label}</Badge>
                </div>
                {s.plan && <p className="m-0 text-[13px] text-muted-foreground">{planSpec(s.plan)}</p>}
                <TimeLeft slot={s} />
                <div className="flex items-center justify-between gap-2 border-t pt-3 text-[13px]">
                  <span className="text-muted-foreground">Dipakai oleh</span>
                  <UsedBy slot={s} label={sessionOf(s)} onCreate={() => setCreatingIn(s.id)} />
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {plans.data && <Compare plans={plans.data.plans.filter((p) => !p.trial)} current={active.map((s) => s.plan?.tier).filter(Boolean) as string[]} trial={active.some((s) => s.trial)} />}

      <CreateSessionSheet
        open={creatingIn !== null}
        onOpenChange={(o) => !o && setCreatingIn(null)}
        slotId={creatingIn ?? undefined}
        existing={(sessions.data?.sessions ?? []).map((s) => s.id)}
        onCreated={() => {
          void slots.refresh();
          void sessions.refresh();
        }}
      />
    </div>
  );
}

function Stat({ label, value, hint, tone, className }: { label: string; value: string; hint?: string; tone?: 'warn'; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-1 rounded-xl border bg-card px-4 py-3.5', className)}>
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <span className={cn('text-2xl font-semibold tabular-nums', tone === 'warn' && 'text-primary')}>{value}</span>
        {hint && <span className="text-[13px] text-muted-foreground">{hint}</span>}
      </span>
    </div>
  );
}

function PlanName({ slot }: { slot: PlanSlot }) {
  return (
    <span className="flex items-center gap-2">
      <span className="font-semibold">{slot.plan?.name ?? slot.planId}</span>
      {slot.trial && !/trial/i.test(slot.plan?.name ?? '') && <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">Trial</span>}
    </span>
  );
}

function UsedBy({ slot, label, onCreate }: { slot: PlanSlot; label: string | null; onCreate: () => void }) {
  if (slot.sessionId)
    return (
      <Link to={`/sessions/${encodeURIComponent(slot.sessionId)}`} className="font-medium text-primary no-underline hover:underline">
        {label}
      </Link>
    );
  if (slot.status !== 'active') return <span className="text-muted-foreground">–</span>;
  return (
    <Button size="sm" variant="outline" className="pointer-coarse:h-10" onClick={onCreate}>
      Buat sesi
    </Button>
  );
}

function TimeLeft({ slot }: { slot: PlanSlot }) {
  const left = slot.status === 'active' ? timeLeft(slot.startsAt, slot.expiresAt) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between gap-2 text-[13px]">
        <span className={cn('font-medium', left < 0.2 ? 'text-primary' : 'text-foreground')}>{slot.status === 'active' ? remaining(slot.expiresAt) : SLOT_STATUS[slot.status].label}</span>
        <span className="text-muted-foreground">sampai {until(slot.expiresAt)}</span>
      </div>
      <div className="h-1.5 rounded-full bg-muted" aria-hidden="true">
        <div className={cn('h-1.5 rounded-full', left < 0.2 ? 'bg-primary' : 'bg-ok')} style={{ width: `${Math.round(left * 100)}%` }} />
      </div>
    </div>
  );
}

const GPU: Record<Plan['gpu'], string> = { none: 'CPU', preferred: 'GPU bila tersedia', required: 'GPU dijamin' };
const ROWS: Array<[string, (p: Plan) => ReactNode]> = [
  ['CPU', (p) => `${p.cpuCores} core`],
  ['Memori', (p) => memText(p.memoryMb)],
  ['Grafis', (p) => GPU[p.gpu]],
  ['Layar', (p) => `${p.width}×${p.height}`],
  ['Frame rate maks', (p) => `${p.fps} fps`],
  ['Jatah CPU saat server ramai', (p) => (p.guaranteed ? <span className="text-ok">Dijamin</span> : 'Berbagi')],
];

/** Package comparison: a table on wide screens, one package at a time on phones. */
function Compare({ plans, current, trial }: { plans: Plan[]; current: string[]; trial: boolean }) {
  const [pick, setPick] = useState<string | null>(null);
  if (!plans.length) return null;
  const shown = plans.find((p) => p.id === pick) ?? plans.find((p) => !current.includes(p.tier)) ?? plans[0]!;
  const mine = (p: Plan) => current.includes(p.tier);
  return (
    <section aria-labelledby="compare-h" className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id="compare-h" className="m-0 text-base font-semibold">
          Bandingkan paket
        </h2>
        <p className="m-0 text-[13px] text-muted-foreground">Untuk menambah slot atau upgrade, hubungi admin. Pembayaran online menyusul.</p>
      </div>
      <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[28%]" />
              {plans.map((p) => (
                <TableHead key={p.id} className={cn('py-3', mine(p) && 'bg-primary/10')}>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[15px] font-semibold text-foreground">{p.name}</span>
                    <span className={cn('text-xs font-normal', mine(p) ? 'text-primary' : 'text-muted-foreground')}>{mine(p) ? `Paket Anda${trial ? ' (Trial)' : ''}` : p.gpu === 'required' ? 'Paling lancar' : 'Untuk main harian'}</span>
                  </span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {ROWS.map(([label, cell]) => (
              <TableRow key={label}>
                <TableCell className="text-[13px] text-muted-foreground">{label}</TableCell>
                {plans.map((p) => (
                  <TableCell key={p.id} className={cn('text-[13px]', mine(p) && 'bg-primary/10')}>
                    {cell(p)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-3 md:hidden">
        <div role="tablist" aria-label="Paket" className="grid gap-1 rounded-lg border bg-card p-1" style={{ gridTemplateColumns: `repeat(${plans.length}, minmax(0, 1fr))` }}>
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === shown.id}
              onClick={() => setPick(p.id)}
              className="h-10 rounded-md border-0 bg-transparent text-sm text-muted-foreground aria-selected:bg-muted aria-selected:font-semibold aria-selected:text-foreground"
            >
              {p.name}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="rounded-xl border bg-card px-4 py-1">
          {mine(shown) && <div className="border-b py-2.5 text-[13px] text-primary">Paket Anda{trial ? ' (Trial)' : ''}</div>}
          {ROWS.map(([label, cell]) => (
            <div key={label} className="flex justify-between gap-3 border-b py-3 text-sm last:border-0">
              <span className="text-muted-foreground">{label}</span>
              <span className="text-right">{cell(shown)}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const CLAIM_ERROR: Record<string, string> = {
  VOUCHER_INVALID: 'Kode voucher tidak ditemukan atau sudah tidak berlaku.',
  VOUCHER_EXPIRED: 'Masa klaim voucher ini sudah lewat.',
  VOUCHER_USED_UP: 'Kuota voucher ini sudah habis.',
  VOUCHER_ALREADY_CLAIMED: 'Voucher ini sudah pernah Anda klaim.',
};

function VoucherForm({ onClaimed }: { onClaimed: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<PlanSlot | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await api.claimVoucher(code.trim()));
      setCode('');
      onClaimed();
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.status === 429 ? 'Terlalu banyak percobaan. Tunggu 15 menit lalu coba lagi.' : ae.code === 'VALIDATION_FAILED' ? 'Kode voucher 4-32 huruf atau angka.' : (CLAIM_ERROR[ae.code] ?? ae.message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex w-full flex-col gap-2 rounded-xl border bg-card p-3 md:w-[420px] md:border-0 md:bg-transparent md:p-0" aria-label="Klaim voucher">
      <label htmlFor="voucher-code" className="flex items-center gap-2 text-sm font-medium md:sr-only">
        <TicketIcon className="size-4 text-primary" />
        Punya kode voucher?
      </label>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <TicketIcon className="pointer-events-none absolute left-3 top-1/2 hidden size-4 -translate-y-1/2 text-muted-foreground md:block" />
          <Input
            id="voucher-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Kode voucher, mis. ABCD-EFGH"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="h-11 font-mono uppercase placeholder:font-sans placeholder:normal-case md:h-10 md:pl-9"
            required
          />
        </div>
        <Button type="submit" className="h-11 md:h-10" disabled={busy || code.trim().length < 4}>
          {busy ? 'Memeriksa…' : 'Klaim'}
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {done && (
        <Alert>
          <AlertDescription>
            Berhasil. Slot {done.plan?.name ?? done.planId} aktif sampai {until(done.expiresAt)}. Buat sesi dari slot itu di bawah.
          </AlertDescription>
        </Alert>
      )}
    </form>
  );
}
