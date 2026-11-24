import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CopyIcon, TicketPlusIcon } from 'lucide-react';
import type { AdminVoucher, AdminVoucherClaim, Plan, VoucherState } from '@seal-msb/shared';
import { adminApi, type ApiRequestError } from '@/api';
import { ErrorAlert, Loading, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Field } from './AccountPages';

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const STATE: Record<VoucherState, { label: string; cls: string }> = {
  active: { label: 'Aktif', cls: 'border-ok/40 text-ok' },
  disabled: { label: 'Nonaktif', cls: 'text-muted-foreground' },
  expired: { label: 'Lewat masa klaim', cls: 'text-muted-foreground' },
  used_up: { label: 'Kuota habis', cls: 'border-warn-border text-warn' },
};

export const duration = (hours: number) => (hours % 24 === 0 ? `${hours / 24} hari` : `${hours} jam`);

/** Super Admin: voucher codes that give customers a package slot. */
export function VouchersTab({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [vouchers, setVouchers] = useState<AdminVoucher[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [creating, setCreating] = useState(false);
  const [claimsOf, setClaimsOf] = useState<AdminVoucher | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const load = useCallback(() => {
    adminApi
      .vouchers()
      .then((r) => {
        setVouchers(r.vouchers);
        setError(null);
      })
      .catch((e: ApiRequestError) => (e.status === 401 ? onUnauthorized() : setError(e)));
  }, [onUnauthorized]);
  useEffect(load, [load]);

  const copy = (v: AdminVoucher) => {
    void navigator.clipboard
      ?.writeText(v.code)
      .then(() => toast('success', `Kode ${v.code} disalin.`))
      .catch(() => undefined);
  };

  const toggle = async (v: AdminVoucher) => {
    const off = v.status === 'active';
    const ok = await confirm({
      title: off ? `Nonaktifkan voucher ${v.code}?` : `Aktifkan lagi voucher ${v.code}?`,
      message: off ? 'Kode tidak bisa diklaim lagi. Slot yang sudah diklaim tetap berjalan sampai masa berlakunya habis.' : 'Kode bisa diklaim lagi sampai kuotanya habis.',
      confirmLabel: off ? 'Nonaktifkan' : 'Aktifkan',
      danger: off,
    });
    if (!ok) return;
    try {
      await adminApi.updateVoucher(v.id, { status: off ? 'disabled' : 'active' });
      load();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 flex-1 text-[13px] text-muted-foreground">Satu kode bisa diklaim oleh banyak pengguna sampai kuotanya habis. Setiap pengguna (dan tenant) hanya bisa mengklaim satu kode sekali; klaim memberi satu slot paket.</p>
        <Button onClick={() => setCreating(true)}>
          <TicketPlusIcon data-icon="inline-start" />
          Buat voucher
        </Button>
      </div>
      {error && <ErrorAlert error={error} onRetry={load} />}
      {!vouchers && !error && <Loading />}
      {vouchers && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Kode</TableHead>
                <TableHead>Paket</TableHead>
                <TableHead>Durasi slot</TableHead>
                <TableHead>Klaim</TableHead>
                <TableHead>Bisa diklaim sampai</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {vouchers.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-muted-foreground">
                    Belum ada voucher.
                  </TableCell>
                </TableRow>
              )}
              {vouchers.map((v) => (
                <TableRow key={v.id} data-voucher={v.code}>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <span className="select-all font-mono font-medium">{v.code}</span>
                      <Button size="icon" variant="ghost" className="size-7" aria-label={`Salin kode ${v.code}`} onClick={() => copy(v)}>
                        <CopyIcon />
                      </Button>
                    </div>
                    {v.note && <div className="text-xs text-muted-foreground">{v.note}</div>}
                  </TableCell>
                  <TableCell>{v.planName ?? v.planId}</TableCell>
                  <TableCell>{duration(v.durationHours)}</TableCell>
                  <TableCell className="font-mono">
                    {v.claimed} / {v.maxClaims}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[13px]">{v.validUntil ? fmt(v.validUntil) : 'Tanpa batas'}</TableCell>
                  <TableCell>
                    <Badge className={STATE[v.state].cls}>{STATE[v.state].label}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setClaimsOf(v)}>
                        Lihat klaim
                      </Button>
                      <Button size="sm" variant={v.status === 'active' ? 'danger' : 'outline'} onClick={() => void toggle(v)}>
                        {v.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {creating && (
        <CreateVoucherDialog
          onClose={() => setCreating(false)}
          onCreated={(v) => {
            setCreating(false);
            toast('success', `Voucher ${v.code} dibuat.`);
            load();
          }}
        />
      )}
      {claimsOf && <ClaimsDialog voucher={claimsOf} onClose={() => setClaimsOf(null)} />}
    </div>
  );
}

function CreateVoucherDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (v: AdminVoucher) => void }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [planId, setPlanId] = useState('');
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState('1');
  const [unit, setUnit] = useState<'days' | 'hours'>('days');
  const [maxClaims, setMaxClaims] = useState('50');
  const [validUntil, setValidUntil] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminApi
      .plans()
      .then((r) => setPlans(r.plans))
      .catch((e: Error) => setError(e.message));
  }, []);
  const choice = planId || plans[0]?.id || '';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const v = await adminApi.createVoucher({
        planId: choice,
        durationHours: Number(amount) * (unit === 'days' ? 24 : 1),
        maxClaims: Number(maxClaims),
        ...(code.trim() ? { code: code.trim() } : {}),
        // The date input is a local day: the code stays claimable until the end of it.
        ...(validUntil ? { validUntil: new Date(`${validUntil}T23:59:59`).toISOString() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onCreated(v);
    } catch (err) {
      const ae = err as ApiRequestError;
      setError(ae.code === 'VOUCHER_EXISTS' ? 'Kode ini sudah dipakai voucher lain.' : ae.code === 'VALIDATION_FAILED' ? 'Periksa isian: kode 4-32 huruf/angka/tanda -, durasi dan kuota minimal 1.' : ae.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Buat voucher</DialogTitle>
          <DialogDescription>Bagikan kodenya ke pengguna. Mereka memasukkannya di halaman Paket untuk mendapat satu slot.</DialogDescription>
        </DialogHeader>
        <form id="voucher-form" className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="v-plan">Paket</Label>
            <Select value={choice} onValueChange={setPlanId}>
              <SelectTrigger id="v-plan">
                <SelectValue placeholder="Pilih paket" />
              </SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="v-amount">Masa berlaku slot setelah diklaim</Label>
            <div className="flex gap-2">
              <Input id="v-amount" type="number" min={1} max={unit === 'days' ? 366 : 8784} value={amount} onChange={(e) => setAmount(e.target.value)} className="w-24" required />
              <Select value={unit} onValueChange={(v) => setUnit(v as 'days' | 'hours')}>
                <SelectTrigger className="w-28" aria-label="Satuan durasi">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="days">hari</SelectItem>
                  <SelectItem value="hours">jam</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <Field id="v-max" label="Kuota klaim (jumlah pengguna)" type="number" min={1} max={100000} value={maxClaims} onChange={(e) => setMaxClaims(e.target.value)} required />
          <Field id="v-code" label="Kode (opsional)" hint="Kosongkan untuk kode acak. Huruf besar/kecil dan tanda - tidak dibedakan." value={code} onChange={(e) => setCode(e.target.value)} maxLength={32} className="font-mono uppercase" />
          <Field id="v-until" label="Bisa diklaim sampai (opsional)" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          <Field id="v-note" label="Catatan (opsional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Mis. promo komunitas November" />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" form="voucher-form" disabled={busy || !choice}>
            {busy ? 'Membuat…' : 'Buat voucher'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ClaimsDialog({ voucher, onClose }: { voucher: AdminVoucher; onClose: () => void }) {
  const [claims, setClaims] = useState<AdminVoucherClaim[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    adminApi
      .voucherClaims(voucher.id)
      .then((r) => setClaims(r.claims))
      .catch((e: Error) => setError(e));
  }, [voucher.id]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Klaim voucher {voucher.code}</DialogTitle>
          <DialogDescription>
            {voucher.claimed} dari {voucher.maxClaims} kuota terpakai.
          </DialogDescription>
        </DialogHeader>
        {error && <ErrorAlert error={error} />}
        {!claims && !error && <Loading />}
        {claims && claims.length === 0 && <p className="m-0 text-[13px] text-muted-foreground">Belum ada yang mengklaim.</p>}
        {claims && claims.length > 0 && (
          <div className="max-h-[60vh] overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Pengguna</TableHead>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Diklaim</TableHead>
                  <TableHead>Slot berlaku sampai</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {claims.map((c, i) => (
                  <TableRow key={i}>
                    <TableCell>{c.email ?? <span className="text-muted-foreground">(akun dihapus)</span>}</TableCell>
                    <TableCell>{c.tenantName ?? '–'}</TableCell>
                    <TableCell className="whitespace-nowrap text-[13px]">{fmt(c.claimedAt)}</TableCell>
                    <TableCell className="whitespace-nowrap text-[13px]">{fmt(c.slotExpiresAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
