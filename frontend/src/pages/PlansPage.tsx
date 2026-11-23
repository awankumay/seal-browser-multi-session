import { useState } from 'react';
import { PackageIcon } from 'lucide-react';
import type { PlanSlot } from '@seal-msb/shared';
import { api } from '@/api';
import { usePolling } from '@/hooks';
import { SLOT_STATUS, TIER_CLASS, TIER_LABEL, planSpec, remaining } from '@/plans';
import { Link } from '@/router';
import { CreateSessionSheet } from '@/components/CreateSessionSheet';
import { ErrorAlert, Loading } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const fmt = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

/** SaaS: the tenant's package slots and the package catalog. */
export function PlansPage() {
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

      {slots.error && <ErrorAlert title="Slot paket tidak bisa dimuat" error={slots.error} onRetry={() => void slots.refresh()} />}
      {!slots.data && !slots.error && <Loading />}

      {slots.data && list.length === 0 && (
        <Alert>
          <PackageIcon />
          <AlertDescription>Belum ada slot paket aktif. Hubungi admin untuk menambah paket.</AlertDescription>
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
