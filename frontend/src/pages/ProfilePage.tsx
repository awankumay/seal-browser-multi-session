import { useEffect, useState, type FormEvent } from 'react';
import type { AdminAccount } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { AccountShell, Panel } from '@/components/AccountShell';
import { Avatar } from '@/components/Layout';
import { ErrorAlert, Loading, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Standalone: the administrator's display name; the login name comes from the env file. */
export function ProfilePage({ onChanged }: { onChanged: (a: AdminAccount) => void }) {
  const [account, setAccount] = useState<AdminAccount | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const load = () =>
    api
      .account()
      .then((a) => {
        setAccount(a);
        setName(a.displayName);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e));
  useEffect(() => {
    void load();
  }, []);

  const dirty = account !== null && name.trim() !== account.displayName;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.updateProfile(name.trim());
      setAccount(next);
      setName(next.displayName);
      onChanged(next);
      toast('success', 'Profil disimpan.');
    } catch (err) {
      setError(err instanceof ApiRequestError && err.code === 'VALIDATION_FAILED' ? 'Nama paling panjang 80 karakter.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = account ? account.displayName || account.username : '';
  return (
    <AccountShell title="Profil" description="Nama yang tampil di pojok kanan atas dashboard.">
      {loadError && <ErrorAlert title="Profil tidak bisa dimuat" error={loadError} onRetry={() => void load()} />}
      {!account && !loadError && <Loading />}
      {account && (
        <form className="flex flex-col gap-5" onSubmit={(e) => void save(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Panel>
            <div className="flex items-center gap-4 border-b px-4 py-5 sm:px-6">
              <Avatar name={shown} size="lg" />
              <div className="flex min-w-0 flex-col gap-1">
                <div className="truncate text-lg font-semibold">{shown}</div>
                <div className="text-[13px] text-muted-foreground">Administrator · edisi Standalone</div>
              </div>
            </div>
            <div className="grid gap-5 px-4 py-5 sm:px-6 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="p-name">Nama tampilan</Label>
                <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={account.username} autoComplete="name" />
                <span className="text-xs text-muted-foreground">Kosongkan untuk memakai nama login.</span>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="p-user">Nama login</Label>
                <Input id="p-user" value={account.username} readOnly className="bg-muted/40 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">
                  Diatur di file env server (<code>ADMIN_USERNAME</code>).
                </span>
              </div>
            </div>
          </Panel>

          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={!dirty || busy}
              onClick={() => {
                setName(account.displayName);
                setError(null);
              }}
            >
              Batal
            </Button>
            <Button type="submit" disabled={!dirty || busy}>
              {busy ? 'Menyimpan…' : 'Simpan perubahan'}
            </Button>
          </div>
        </form>
      )}
    </AccountShell>
  );
}
