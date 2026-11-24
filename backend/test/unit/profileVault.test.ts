import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { LocalKeyWrapper, VaultKeyWrapper } from '../../src/runtime/keyWrappers.js';
import { ProfileVault, parseMasterKey } from '../../src/runtime/profileVault.js';
import { TenantUids } from '../../src/runtime/tenantUids.js';
import { tempDir } from '../helpers/fakes.js';

const COOKIE = 'cookie-value-that-must-not-leak-4f9c';

function profile(dir: string) {
  mkdirSync(path.join(dir, 'Default', 'Cache'), { recursive: true });
  writeFileSync(path.join(dir, 'Default', 'Cookies'), `sqlite ${COOKIE}`);
  writeFileSync(path.join(dir, 'Default', 'Cache', 'data_0'), 'cached');
  writeFileSync(path.join(dir, 'Local State'), '{}');
}

/** Every file under dir, as relative paths. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();

describe('ProfileVault', () => {
  it('seals a profile so nothing readable stays on disk, and opens it again', async () => {
    const root = tempDir();
    const sessionDir = path.join(root, 'sessions', 's1');
    const legacy = path.join(sessionDir, 'profile');
    const work = path.join(root, 'run', 's1', 'profile');
    profile(legacy);
    const vault = new ProfileVault(randomBytes(32));

    // A plaintext profile from before encryption is moved in and sealed at once.
    await vault.open(sessionDir, legacy, work);
    expect(existsSync(legacy)).toBe(false);
    expect(readdirSync(sessionDir)).toEqual(['profile.sealed']);
    expect(readFileSync(path.join(work, 'Default', 'Cookies'), 'utf8')).toContain(COOKIE);

    writeFileSync(path.join(work, 'Default', 'Cookies'), `sqlite ${COOKIE} updated`);
    await vault.seal(sessionDir, work);
    const sealed = readFileSync(ProfileVault.sealedPath(sessionDir));
    expect(sealed.includes(Buffer.from(COOKIE))).toBe(false);
    expect(sealed.includes(Buffer.from('Cookies'))).toBe(false);

    const work2 = path.join(root, 'run2', 'profile');
    await vault.open(sessionDir, legacy, work2);
    expect(readFileSync(path.join(work2, 'Default', 'Cookies'), 'utf8')).toBe(`sqlite ${COOKIE} updated`);
    // Caches are not sealed.
    expect(files(work2)).toEqual(['Default/Cookies', 'Local State']);
  });

  it('refuses a wrong master key and a modified file', async () => {
    const root = tempDir();
    const sessionDir = path.join(root, 's');
    const work = path.join(root, 'w');
    profile(work);
    const key = randomBytes(32);
    await new ProfileVault(key).seal(sessionDir, work);

    await expect(new ProfileVault(randomBytes(32)).open(sessionDir, path.join(sessionDir, 'profile'), path.join(root, 'x'))).rejects.toThrow(/does not have/);

    const file = ProfileVault.sealedPath(sessionDir);
    const b = readFileSync(file);
    b[b.length - 40] = b[b.length - 40]! ^ 1;
    writeFileSync(file, b);
    const target = path.join(root, 'y');
    await expect(new ProfileVault(key).open(sessionDir, path.join(sessionDir, 'profile'), target)).rejects.toThrow(/integrity|tar/);
    // Nothing from a failed open is left in place of the profile.
    expect(existsSync(path.join(target, 'Default', 'Cookies'))).toBe(false);
  });

  it('keeps a work dir left by a crashed run', async () => {
    const root = tempDir();
    const sessionDir = path.join(root, 's');
    const work = path.join(root, 'w');
    const vault = new ProfileVault(randomBytes(32));
    profile(work);
    await vault.seal(sessionDir, work);
    writeFileSync(path.join(work, 'Default', 'Cookies'), 'newest');
    await vault.open(sessionDir, path.join(sessionDir, 'profile'), work);
    expect(readFileSync(path.join(work, 'Default', 'Cookies'), 'utf8')).toBe('newest');
  });

  it('reads the master key from configuration', () => {
    const base = { ADMIN_USERNAME: 'a', ADMIN_PASSWORD_HASH: 'scrypt:1024:8:1:AAAA:AAAA', SESSION_SECRET: 'x'.repeat(40), NODE_ENV: 'test' };
    const hex = randomBytes(32).toString('hex');
    expect(loadConfig(base).container.profileKey).toBeNull();
    expect(loadConfig({ ...base, PROFILE_MASTER_KEY: hex }).container.profileKey?.toString('hex')).toBe(hex);
    const file = path.join(tempDir(), 'key');
    writeFileSync(file, `${Buffer.from(hex, 'hex').toString('base64')}\n`);
    expect(loadConfig({ ...base, PROFILE_MASTER_KEY_FILE: file }).container.profileKey?.toString('hex')).toBe(hex);
    expect(() => parseMasterKey('short')).toThrow(/32 bytes/);
  });
});

/** Enough of Vault's Transit engine (derived key, context per tenant) to test against. */
async function fakeVault(token: string) {
  const root = randomBytes(32);
  const calls: Array<{ op: string; context: string }> = [];
  const keyFor = (ctx: string) => createHmac('sha256', root).update(ctx).digest();
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      const send = (code: number, data: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.headers['x-vault-token'] !== token) return send(403, { errors: ['permission denied'] });
      const m = /^\/v1\/transit\/(encrypt|decrypt)\/profiles$/.exec(req.url ?? '');
      if (!m) return send(404, { errors: ['no handler'] });
      const b = JSON.parse(body) as { plaintext?: string; ciphertext?: string; context?: string };
      if (!b.context) return send(400, { errors: ['missing context for key derivation'] });
      calls.push({ op: m[1]!, context: Buffer.from(b.context, 'base64').toString() });
      const key = keyFor(b.context);
      if (m[1] === 'encrypt') {
        const iv = randomBytes(12);
        const c = createCipheriv('aes-256-gcm', key, iv);
        const ct = Buffer.concat([c.update(Buffer.from(b.plaintext!, 'base64')), c.final()]);
        return send(200, { data: { ciphertext: `vault:v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}` } });
      }
      try {
        const raw = Buffer.from(b.ciphertext!.slice('vault:v1:'.length), 'base64');
        const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(12, 28));
        return send(200, { data: { plaintext: Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('base64') } });
      } catch {
        return send(400, { errors: ['cipher: message authentication failed'] });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { addr: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

describe('Profile keys per tenant, and Vault', () => {
  it("binds each profile's key to its tenant", async () => {
    const root = tempDir();
    const master = randomBytes(32);
    const vault = new ProfileVault(master);
    const work = path.join(root, 'w');
    profile(work);
    await vault.seal(path.join(root, 's'), work, 'tenant-a');
    // Same master key, other tenant: refused.
    await expect(vault.open(path.join(root, 's'), path.join(root, 'none'), path.join(root, 'x'), 'tenant-b')).rejects.toThrow(/another tenant/);
    await vault.open(path.join(root, 's'), path.join(root, 'none'), path.join(root, 'y'), 'tenant-a');
    expect(readFileSync(path.join(root, 'y', 'Default', 'Cookies'), 'utf8')).toContain(COOKIE);

    // Keys wrapped before keys were per tenant (straight under the master key) still open.
    const data = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', master, iv);
    const ct = Buffer.concat([c.update(data), c.final()]);
    const legacy = Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
    expect((await new LocalKeyWrapper(master).unwrap(legacy, 'any')).equals(data)).toBe(true);
  });

  it('wraps profile keys in Vault Transit with the tenant as context, and moves old profiles over', async () => {
    const root = tempDir();
    const v = await fakeVault('node-token');
    const tokenFile = path.join(root, 'token');
    writeFileSync(tokenFile, 'node-token\n');
    const wrapper = new VaultKeyWrapper({ addr: v.addr, token: () => readFileSync(tokenFile, 'utf8').trim(), mount: 'transit', key: 'profiles' });
    const master = randomBytes(32);

    // A profile sealed under the old master key...
    const sessionDir = path.join(root, 's');
    const work = path.join(root, 'w');
    profile(work);
    await new ProfileVault(master).seal(sessionDir, work, 'tenant-a');

    // ...opens on a node that moved to Vault and still has the master key, and is re-sealed with Vault.
    const vault = new ProfileVault(wrapper, [master]);
    expect(await vault.selfTest()).toBe('vault:transit/profiles');
    await vault.open(sessionDir, path.join(root, 'none'), path.join(root, 'w2'), 'tenant-a');
    await vault.seal(sessionDir, path.join(root, 'w2'), 'tenant-a');
    const sealed = readFileSync(ProfileVault.sealedPath(sessionDir));
    expect(sealed.includes(Buffer.from('vault:v1:'))).toBe(true);
    expect(sealed.includes(Buffer.from(COOKIE))).toBe(false);
    expect(v.calls.filter((x) => x.context !== 'self-test')).toEqual([{ op: 'encrypt', context: 'tenant-a' }]);

    // Without the master key any more, only Vault can open it; another tenant's context cannot.
    const vaultOnly = new ProfileVault(wrapper);
    await vaultOnly.open(sessionDir, path.join(root, 'none'), path.join(root, 'w3'), 'tenant-a');
    expect(readFileSync(path.join(root, 'w3', 'Default', 'Cookies'), 'utf8')).toContain(COOKIE);
    await expect(vaultOnly.open(sessionDir, path.join(root, 'none'), path.join(root, 'w4'), 'tenant-b')).rejects.toThrow(/Vault decrypt failed \(400\)/);

    // A revoked token stops the node from opening any profile.
    writeFileSync(tokenFile, 'revoked');
    await expect(vaultOnly.open(sessionDir, path.join(root, 'none'), path.join(root, 'w5'), 'tenant-a')).rejects.toThrow(/Vault decrypt failed \(403\): permission denied/);
    await expect(vaultOnly.selfTest()).rejects.toThrow(/403/);
  });

  it('reads the Vault settings from configuration', () => {
    const base = { ADMIN_USERNAME: 'a', ADMIN_PASSWORD_HASH: 'scrypt:1024:8:1:AAAA:AAAA', SESSION_SECRET: 'x'.repeat(40), NODE_ENV: 'test' };
    expect(loadConfig(base).container.vault).toBeNull();
    expect(() => loadConfig({ ...base, PROFILE_KMS: 'vault' })).toThrow(/VAULT_ADDR/);
    expect(() => loadConfig({ ...base, PROFILE_KMS: 'vault', VAULT_ADDR: 'https://vault.internal:8200' })).toThrow(/VAULT_TOKEN/);
    const c = loadConfig({ ...base, PROFILE_KMS: 'vault', VAULT_ADDR: 'https://vault.internal:8200', VAULT_TOKEN: 't', VAULT_TRANSIT_MOUNT: '/transit/' }).container.vault!;
    expect([c.addr, c.mount, c.key, c.token()]).toEqual(['https://vault.internal:8200', 'transit', 'seal-msb-profiles', 't']);
  });
});

describe('TenantUids', () => {
  it('gives each tenant its own UID, keeps it across restarts and never reuses one', () => {
    const file = path.join(tempDir(), 'tenant-uids.json');
    const a = new TenantUids(200000, file);
    expect([a.uidFor('t-a'), a.uidFor('t-b'), a.uidFor('t-a')]).toEqual([200000, 200001, 200000]);
    const b = new TenantUids(200000, file);
    expect([b.uidFor('t-b'), b.uidFor('t-c')]).toEqual([200001, 200002]);
    // Even if a tenant's entry were removed by hand, a new tenant gets a fresh UID.
    writeFileSync(file, JSON.stringify({ 't-c': 200002 }));
    expect(new TenantUids(200000, file).uidFor('t-d')).toBe(200003);
  });
});
