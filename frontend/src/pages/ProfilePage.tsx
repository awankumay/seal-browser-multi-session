import { useEffect, useState, type FormEvent } from 'react';
import { CheckIcon } from 'lucide-react';
import type { AccountProfile } from '@seal-msb/shared';
import { api, ApiRequestError } from '@/api';
import { Link } from '@/router';
import { AccountShell, Panel } from '@/components/AccountShell';
import { Avatar, ROLE_LABEL } from '@/components/Layout';
import { ErrorAlert, Loading, useToast } from '@/components/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const day = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

/** SaaS: the user's name and, for the owner, the guild (tenant) name. */
export function ProfilePage({ onChanged }: { onChanged: (p: AccountProfile) => void }) {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [name, setName] = useState('');
  const [guild, setGuild] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const load = () =>
    api
      .profile()
      .then((p) => {
        setProfile(p);
        setName(p.displayName);
        setGuild(p.tenantName);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e));
  useEffect(() => {
    void load();
  }, []);

  const owner = profile?.role === 'owner';
  const dirty = profile !== null && (name.trim() !== profile.displayName || (owner && guild.trim() !== profile.tenantName));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    setError(null);
    try {
      let next = profile;
      if (name.trim() !== profile.displayName) next = await api.updateProfile(name.trim());
      if (owner && guild.trim() !== profile.tenantName) {
        await api.renameTenant(guild.trim());
        next = { ...next, tenantName: guild.trim() };
      }
      setProfile(next);
      setName(next.displayName);
      setGuild(next.tenantName);
      onChanged(next);
      toast('success', 'Profil disimpan.');
    } catch (err) {
      setError(err instanceof ApiRequestError && err.code === 'VALIDATION_FAILED' ? 'Nama 1–80 karakter.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AccountShell title="Profil" description="Nama dan guild ini terlihat oleh anggota guild Anda.">
      {loadError && <ErrorAlert title="Profil tidak bisa dimuat" error={loadError} onRetry={() => void load()} />}
      {!profile && !loadError && <Loading />}
      {profile && (
        <form className="flex flex-col gap-5" onSubmit={(e) => void save(e)}>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Panel>
            <div className="flex items-center gap-4 border-b px-4 py-5 sm:px-6">
              <Avatar name={profile.displayName} email={profile.email} size="lg" />
              <div className="flex min-w-0 flex-col gap-1">
                <div className="truncate text-lg font-semibold">{profile.displayName || profile.email}</div>
                <div className="text-[13px] text-muted-foreground">
                  {ROLE_LABEL[profile.role]} · {profile.tenantName} · bergabung {day(profile.createdAt)}
                </div>
              </div>
            </div>
            <div className="grid gap-5 px-4 py-5 sm:px-6 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="p-name">Nama tampilan</Label>
                <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoComplete="name" />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="p-email">E-mail</Label>
                <Input id="p-email" value={profile.email} readOnly className="bg-muted/40 text-muted-foreground" />
                <div className="flex items-center gap-1.5 text-[13px] text-ok">
                  <CheckIcon className="size-3.5" />
                  Terverifikasi. Dipakai untuk masuk dan menerima link reset.
                </div>
              </div>
            </div>
          </Panel>

          <Panel title="Guild" id="guild-h" description={owner ? 'Hanya owner yang bisa mengganti nama guild.' : 'Nama guild diatur oleh owner.'}>
            <div className="grid items-end gap-5 px-4 py-5 sm:px-6 md:grid-cols-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor="p-guild">Nama guild</Label>
                <Input id="p-guild" value={guild} onChange={(e) => setGuild(e.target.value)} maxLength={80} required readOnly={!owner} className={owner ? undefined : 'bg-muted/40 text-muted-foreground'} />
              </div>
              <div className="flex flex-col gap-1 pb-1">
                <div className="text-[13px] text-muted-foreground">Peran Anda</div>
                <div className="font-medium">{ROLE_LABEL[profile.role]}</div>
              </div>
              <div className="flex flex-col gap-1 pb-1">
                <div className="text-[13px] text-muted-foreground">Anggota</div>
                <div className="font-medium">
                  {profile.memberCount} orang
                  {owner && (
                    <>
                      {' · '}
                      <Link to="/members" className="text-primary">
                        Kelola anggota
                      </Link>
                    </>
                  )}
                </div>
              </div>
            </div>
          </Panel>

          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={!dirty || busy}
              onClick={() => {
                setName(profile.displayName);
                setGuild(profile.tenantName);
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
