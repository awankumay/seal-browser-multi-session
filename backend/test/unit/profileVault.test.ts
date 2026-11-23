import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { ProfileVault, parseMasterKey } from '../../src/runtime/profileVault.js';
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

    await expect(new ProfileVault(randomBytes(32)).open(sessionDir, path.join(sessionDir, 'profile'), path.join(root, 'x'))).rejects.toThrow(/unwrapped/);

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
