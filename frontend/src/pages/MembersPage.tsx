import { useState, type FormEvent } from 'react';
import { UserPlusIcon } from 'lucide-react';
import { ROLES, type Role, type TenantMember } from '@seal-msb/shared';
import { api, type ApiRequestError } from '@/api';
import { usePolling } from '@/hooks';
import { ErrorAlert, Loading, useConfirm, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Field } from './AccountPages';

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', player: 'Player', viewer: 'Viewer' };
const ROLE_HELP = 'Owner: kelola sesi, paket, dan anggota. Player: main dan start/stop. Viewer: hanya menonton.';
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

/** SaaS: the tenant owner invites and manages the people who share the tenant's sessions. */
export function MembersPage() {
  const members = usePolling(() => api.members(), 30000);
  const [inviting, setInviting] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const refresh = () => void members.refresh();

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast('success', ok);
      refresh();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  const changeRole = async (m: TenantMember, role: Role) => {
    if (role === m.role) return;
    const sure = await confirm({ title: `Ubah peran ${m.email} jadi ${ROLE_LABEL[role]}?`, message: 'Anggota ini keluar dari semua perangkat dan perlu login lagi dengan peran barunya.', confirmLabel: 'Ubah' });
    if (sure) await act(() => api.setMemberRole(m.id, role), 'Peran diubah.');
  };

  const remove = async (m: TenantMember) => {
    const sure = await confirm({
      title: `Hapus ${m.email}?`,
      message: m.status === 'pending' ? 'Undangannya dibatalkan.' : 'Akunnya dihapus dan langsung keluar dari semua perangkat. Sesi browser tenant tetap ada.',
      confirmLabel: 'Hapus',
      danger: true,
    });
    if (sure) await act(() => api.removeMember(m.id), 'Anggota dihapus.');
  };

  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[200px] flex-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-tight sm:text-2xl">Anggota</h1>
          <p className="m-0 mt-0.5 text-[13px] text-muted-foreground sm:text-sm">Orang yang boleh memakai sesi browser tenant Anda. Mereka membuat password sendiri dari link undangan.</p>
        </div>
        <Button onClick={() => setInviting(true)}>
          <UserPlusIcon data-icon="inline-start" />
          Undang anggota
        </Button>
      </div>

      {members.error && <ErrorAlert title="Anggota tidak bisa dimuat" error={members.error} onRetry={refresh} />}
      {!members.data && !members.error && <Loading />}
      {members.data && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Anggota</TableHead>
                <TableHead>Peran</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Login terakhir</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.data.members.map((m) => (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="font-medium">
                      {m.displayName || '–'}
                      {m.self && <span className="font-normal text-muted-foreground"> (Anda)</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">{m.email}</div>
                  </TableCell>
                  <TableCell>
                    {m.self ? (
                      ROLE_LABEL[m.role]
                    ) : (
                      <Select value={m.role} onValueChange={(v) => void changeRole(m, v as Role)}>
                        <SelectTrigger className="h-8 w-[120px]" aria-label={`Peran ${m.email}`}>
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
                    )}
                  </TableCell>
                  <TableCell>
                    {m.status === 'pending' ? (
                      <Badge variant="secondary">Menunggu undangan diterima</Badge>
                    ) : m.status === 'suspended' ? (
                      <Badge className="border-bad-border text-bad">Ditangguhkan</Badge>
                    ) : (
                      <Badge className="border-ok/40 text-ok">Aktif</Badge>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[13px]">{fmt(m.lastLoginAt)}</TableCell>
                  <TableCell>
                    {!m.self && (
                      <div className="flex justify-end gap-2">
                        {m.status === 'pending' && (
                          <Button size="sm" variant="outline" onClick={() => void act(() => api.resendMemberInvite(m.id), 'Undangan dikirim ulang.')}>
                            Kirim ulang undangan
                          </Button>
                        )}
                        <Button size="sm" variant="danger" onClick={() => void remove(m)}>
                          Hapus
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
      <p className="m-0 text-xs text-muted-foreground">{ROLE_HELP}</p>

      {inviting && (
        <InviteMemberDialog
          onClose={() => setInviting(false)}
          onInvited={() => {
            setInviting(false);
            toast('success', 'Undangan terkirim ke e-mail anggota.');
            refresh();
          }}
        />
      )}
    </>
  );
}

function InviteMemberDialog({ onClose, onInvited }: { onClose: () => void; onInvited: () => void }) {
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('player');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.inviteMember({ email, role, ...(displayName ? { displayName } : {}) });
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
          <DialogTitle>Undang anggota</DialogTitle>
          <DialogDescription>Anggota menerima link undangan lewat e-mail dan membuat password sendiri.</DialogDescription>
        </DialogHeader>
        <form id="member-invite-form" className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Field id="mem-email" label="E-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          <Field id="mem-name" label="Nama (opsional)" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mem-role">Peran</Label>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger id="mem-role">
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
            <p className="m-0 text-xs text-muted-foreground">{ROLE_HELP}</p>
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" form="member-invite-form" disabled={busy}>
            {busy ? 'Mengirim…' : 'Kirim undangan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
