import { useState, type FormEvent } from 'react';
import { PackageIcon, TicketIcon } from 'lucide-react';
import type { PlanSlot } from '@seal-msb/shared';
import { api, type ApiRequestError } from '@/api';
import { usePolling } from '@/hooks';
import { SLOT_STATUS, TIER_CLASS, TIER_LABEL, planSpec, remaining } from '@/plans';
import { Link } from '@/router';
import { CreateSessionSheet } from '@/components/CreateSessionSheet';
import { ErrorAlert, Loading } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const fmt = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

/** SaaS: the tenant's package slots and the package catalog. */
export function PlansPage({ canClaim = false }: { canClaim?: boolean }) {
  const slots = usePolling(() => api.slots(), 15000);
  const plans = usePolling(() => api.plans(), 300000);
  const sessions = usePolling(() => api.sessions(), 15000);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const labels = new Map((sessions.data?.sessions ?? []).map((s) => [s.id, s.label]));
  const list = slots.data?.slots ?? [];

  return (
    <>
      <div>
        <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-2xl">Paket</h1>
        <p className="m-0 mt-0.5 text-[13px] text-muted-foreground sm:text-sm">Satu slot paket menjalankan satu sesi browser dengan spek paketnya.</p>
      </div>

      {canClaim && <VoucherForm onClaimed={() => void slots.refresh()} />}

      {slots.error && <ErrorAlert title="Slot paket tidak bisa dimuat" error={slots.error} onRetry={() => void slots.refresh()} />}
      {!slots.data && !slots.error && <Loading />}

      {slots.data && list.length === 0 && (
        <Alert>
          <PackageIcon />
          <AlertDescription>{canClaim ? 'Belum ada slot paket aktif. Masukkan kode voucher di atas untuk mulai, atau hubungi admin.' : 'Belum ada slot paket aktif. Minta owner tenant Anda menambah paket.'}</AlertDescription>
        </Alert>
      )}

      {list.length > 0 && (
        <section aria-labelledby="slots-h" className="flex flex-col gap-3">
          <h2 id="slots-h" className="m-0 text-base font-semibold">
            Slot Anda
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((s) => (
              <SlotCard key={s.id} slot={s} sessionLabel={s.sessionId ? (labels.get(s.sessionId) ?? s.sessionId) : null} onCreate={() => setCreatingIn(s.id)} />
            ))}
          </div>
        </section>
      )}

      {plans.data && (
        <section aria-labelledby="catalog-h" className="flex flex-col gap-3">
          <h2 id="catalog-h" className="m-0 text-base font-semibold">
            Pilihan paket
          </h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {plans.data.plans
              .filter((p) => !p.trial)
              .map((p) => (
                <div key={p.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-semibold">{p.name}</span>
                    {p.name !== TIER_LABEL[p.tier] && <Badge className={TIER_CLASS[p.tier]}>{TIER_LABEL[p.tier]}</Badge>}
                  </div>
                  <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
                    <li>
                      <span className="font-mono">{p.cpuCores}</span> core CPU, <span className="font-mono">{p.memoryMb >= 1024 ? `${Math.round((p.memoryMb / 1024) * 10) / 10} GB` : `${p.memoryMb} MB`}</span> RAM
                    </li>
                    <li>{p.gpu === 'required' ? 'Grafis di GPU (dijamin)' : p.gpu === 'preferred' ? 'Grafis di GPU bila tersedia, selain itu CPU' : 'Grafis di CPU'}</li>
                    <li>
                      Layar <span className="font-mono">{p.width}×{p.height}</span>, maks <span className="font-mono">{p.fps}</span> fps
                    </li>
                    <li className="text-muted-foreground">{p.guaranteed ? 'Jatah CPU dijamin' : 'CPU berbagi saat server ramai'}</li>
                  </ul>
                </div>
              ))}
          </div>
          <p className="m-0 text-xs text-muted-foreground">Untuk menambah slot atau upgrade paket, hubungi admin. Pembayaran online menyusul.</p>
        </section>
      )}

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
    </>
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
    <form onSubmit={(e) => void submit(e)} className="flex max-w-xl flex-col gap-2.5 rounded-xl border bg-card p-4" aria-labelledby="voucher-h">
      <div className="flex items-center gap-2">
        <TicketIcon className="size-5 text-primary" />
        <h2 id="voucher-h" className="m-0 text-base font-semibold">
          Punya kode voucher?
        </h2>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="voucher-code" className="text-[13px] font-normal text-muted-foreground">
          Masukkan kodenya untuk menambah satu slot paket. Satu voucher hanya bisa diklaim sekali per akun.
        </Label>
        <div className="flex gap-2">
          <Input id="voucher-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH-JKLM" autoComplete="off" autoCapitalize="characters" spellCheck={false} className="max-w-[260px] font-mono uppercase" required />
          <Button type="submit" disabled={busy || code.trim().length < 4}>
            {busy ? 'Memeriksa…' : 'Klaim'}
          </Button>
        </div>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {done && (
        <Alert>
          <AlertDescription>
            Berhasil. Slot paket {done.plan?.name ?? done.planId} aktif sampai {fmt(done.expiresAt)}. Buat sesi dari slot itu di bawah.
          </AlertDescription>
        </Alert>
      )}
    </form>
  );
}

function SlotCard({ slot, sessionLabel, onCreate }: { slot: PlanSlot; sessionLabel: string | null; onCreate: () => void }) {
  const st = SLOT_STATUS[slot.status];
  return (
    <article data-slot={slot.id} className="flex flex-col gap-2.5 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-semibold">{slot.plan?.name ?? slot.planId}</span>
        {slot.plan && slot.plan.name !== TIER_LABEL[slot.plan.tier] && <Badge className={TIER_CLASS[slot.plan.tier]}>{TIER_LABEL[slot.plan.tier]}</Badge>}
        <Badge className={`ml-auto ${st.cls}`}>{st.label}</Badge>
      </div>
      {slot.plan && <p className="m-0 text-[13px] text-muted-foreground">{planSpec(slot.plan)}</p>}
      <p className="m-0 text-[13px]">
        Berlaku sampai {fmt(slot.expiresAt)} <span className="text-muted-foreground">({remaining(slot.expiresAt)})</span>
      </p>
      <div className="mt-auto flex items-center gap-2 border-t pt-2.5 text-[13px]">
        {slot.sessionId ? (
          <>
            <span className="text-muted-foreground">Dipakai</span>
            <Link to={`/sessions/${encodeURIComponent(slot.sessionId)}`} className="font-medium text-primary">
              {sessionLabel}
            </Link>
          </>
        ) : (
          <>
            <span className="text-muted-foreground">Belum dipakai</span>
            <Button size="sm" variant="outline" className="ml-auto" disabled={slot.status !== 'active'} onClick={onCreate}>
              Buat sesi
            </Button>
          </>
        )}
      </div>
    </article>
  );
}
