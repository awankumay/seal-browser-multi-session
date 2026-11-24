import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { KeyUnwrapError, LocalKeyWrapper, type KeyWrapper } from './keyWrappers.js';

/**
 * Profile encryption at rest (docs/saas/task-list-saas.md 2.9, 2.10).
 *
 * On disk a session profile exists only as `<sessionDir>/profile.sealed`: a tar of the
 * profile encrypted with AES-256-GCM under a random per-profile data key, and that key
 * wrapped for the session's tenant by a KeyWrapper: the node's master key (a per-tenant key
 * derived from it) or Vault Transit (keyWrappers.ts). While the session runs, the plaintext
 * profile lives in the session's runtime directory, which belongs on a tmpfs (RUNTIME_DIR
 * under /run). Deleting the sealed file destroys the only copy of its data key.
 *
 * File layout: "MSBP1\n" | u32 header length | header JSON | ciphertext | 16-byte GCM tag.
 */
const MAGIC = Buffer.from('MSBP1\n');
const TAG_LEN = 16;

/** Chromium caches: rebuilt on demand, so they are neither sealed nor kept. */
export const UNSEALED = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'GraphiteDawnCache', 'ShaderCache', 'component_crx_cache', 'Crashpad', 'Singleton*'];

interface Header {
  v: 1;
  /** Data key wrapped by the KeyWrapper named by kid. */
  key: string;
  /** IV of the profile ciphertext, base64. */
  iv: string;
  /** Id of the wrapping key, so a rotated key or a move to Vault can be told apart. */
  kid: string;
}

export class ProfileVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileVaultError';
  }
}

/** Parse PROFILE_MASTER_KEY: 32 bytes as 64 hex characters or base64. */
export function parseMasterKey(value: string): Buffer {
  const v = value.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  if (key.length !== 32) throw new Error('PROFILE_MASTER_KEY must be 32 bytes (64 hex characters or base64)');
  return key;
}

/** tar exit 1 = "some files changed while read": expected when sealing a running profile. */
function tar(args: string[], cwd: string, okCodes = [0]) {
  const p = spawn('tar', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  p.stderr.on('data', (c: Buffer) => (err = (err + c.toString()).slice(-500)));
  const done = new Promise<void>((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => (okCodes.includes(code ?? -1) ? resolve() : reject(new ProfileVaultError(`tar exited ${code}: ${err.trim()}`))));
  });
  return { p, done };
}

export class ProfileVault {
  private readonly current: KeyWrapper;
  private readonly wrappers: KeyWrapper[];

  /**
   * `current` wraps every newly sealed profile; `older` can still open profiles sealed
   * before a move (for example PROFILE_MASTER_KEY kept while switching to Vault). Each
   * profile is sealed again with `current` when its session stops.
   */
  constructor(current: KeyWrapper | Buffer, older: Array<KeyWrapper | Buffer> = []) {
    const w = (k: KeyWrapper | Buffer) => (Buffer.isBuffer(k) ? new LocalKeyWrapper(k) : k);
    this.current = w(current);
    this.wrappers = [this.current, ...older.map(w)];
  }

  get kid(): string {
    return this.current.kid;
  }

  /** Wrap and unwrap a throwaway key; returns the key id, throws when the key (or Vault) is not usable. */
  async selfTest(): Promise<string> {
    const probe = randomBytes(32);
    const back = await this.current.unwrap(await this.current.wrap(probe, 'self-test'), 'self-test');
    if (!back.equals(probe)) throw new ProfileVaultError('Profile key self-test returned a different key');
    return this.current.kid;
  }

  private async unwrap(header: Header, tenantId: string): Promise<Buffer> {
    const w = this.wrappers.find((x) => x.kid === header.kid);
    if (!w) throw new ProfileVaultError(`Profile was sealed with key ${header.kid}, which this node does not have (it has ${this.wrappers.map((x) => x.kid).join(', ')})`);
    try {
      return await w.unwrap(header.key, tenantId);
    } catch (err) {
      throw new ProfileVaultError(err instanceof KeyUnwrapError ? err.message : 'Profile key cannot be unwrapped');
    }
  }

  static sealedPath(sessionDir: string): string {
    return path.join(sessionDir, 'profile.sealed');
  }

  /**
   * Make the plaintext profile available in `workDir` for one run: decrypt the sealed
   * profile, or move in a profile still stored in plaintext (sessions created before
   * encryption was turned on) and seal it right away.
   */
  async open(sessionDir: string, legacyProfileDir: string, workDir: string, tenantId = 'default'): Promise<void> {
    // A work dir left by a crashed backend holds the newest data: keep it.
    if ((await fs.readdir(workDir).catch(() => [])).length) await this.seal(sessionDir, workDir, tenantId);
    await fs.rm(workDir, { recursive: true, force: true });
    await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
    const sealed = ProfileVault.sealedPath(sessionDir);
    if (await exists(sealed)) {
      await this.decrypt(sealed, workDir, tenantId);
    } else if (await exists(legacyProfileDir)) {
      await fs.cp(legacyProfileDir, workDir, { recursive: true, preserveTimestamps: true });
      await this.seal(sessionDir, workDir, tenantId);
    }
    // Plaintext must not stay on disk once a sealed copy exists.
    await fs.rm(legacyProfileDir, { recursive: true, force: true });
  }

  /** Encrypt `workDir` into the sealed file (atomic replace). The work dir is kept. */
  async seal(sessionDir: string, workDir: string, tenantId = 'default'): Promise<void> {
    await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 });
    const target = ProfileVault.sealedPath(sessionDir);
    const tmp = `${target}.tmp`;
    const dataKey = randomBytes(32);
    const iv = randomBytes(12);
    let wrapped: string;
    try {
      wrapped = await this.current.wrap(dataKey, tenantId);
    } catch (err) {
      dataKey.fill(0);
      throw new ProfileVaultError(`Profile key cannot be wrapped: ${(err as Error).message}`);
    }
    const header: Header = { v: 1, key: wrapped, iv: iv.toString('base64'), kid: this.current.kid };
    const hb = Buffer.from(JSON.stringify(header));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(hb.length);

    const out = createWriteStream(tmp, { mode: 0o600 });
    out.write(Buffer.concat([MAGIC, len, hb]));
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
    const t = tar(['-c', '--warning=no-file-changed', '--warning=no-file-removed', ...UNSEALED.flatMap((x) => ['--exclude', x]), '-f', '-', '.'], workDir, [0, 1]);
    t.p.stdin.end();
    try {
      await Promise.all([pipeline(t.p.stdout, cipher, out, { end: false }), t.done]);
      out.end(cipher.getAuthTag());
      await new Promise<void>((resolve, reject) => {
        out.on('finish', resolve);
        out.on('error', reject);
      });
      const fh = await fs.open(tmp, 'r');
      await fh.sync();
      await fh.close();
      await fs.rename(tmp, target);
    } catch (err) {
      out.destroy();
      await fs.rm(tmp, { force: true });
      throw err;
    } finally {
      dataKey.fill(0);
    }
  }

  private async decrypt(sealed: string, workDir: string, tenantId: string): Promise<void> {
    const fh = await fs.open(sealed, 'r');
    let header: Header;
    let start: number;
    let size: number;
    try {
      size = (await fh.stat()).size;
      const head = Buffer.alloc(10);
      await fh.read(head, 0, 10, 0);
      if (!head.subarray(0, 6).equals(MAGIC)) throw new ProfileVaultError('Not a sealed profile');
      const hl = head.readUInt32BE(6);
      if (hl > 4096) throw new ProfileVaultError('Sealed profile header is too large');
      const hb = Buffer.alloc(hl);
      await fh.read(hb, 0, hl, 10);
      header = JSON.parse(hb.toString()) as Header;
      start = 10 + hl;
      if (size < start + TAG_LEN) throw new ProfileVaultError('Sealed profile is truncated');
    } finally {
      await fh.close();
    }
    const tag = Buffer.alloc(TAG_LEN);
    const fh2 = await fs.open(sealed, 'r');
    await fh2.read(tag, 0, TAG_LEN, size - TAG_LEN);
    await fh2.close();

    const dataKey = await this.unwrap(header, tenantId);
    const d = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(header.iv, 'base64'));
    d.setAuthTag(tag);
    // GCM only proves integrity at the end: extract into a staging dir, then swap in.
    const staging = `${workDir}.open`;
    await fs.rm(staging, { recursive: true, force: true });
    await fs.mkdir(staging, { recursive: true, mode: 0o700 });
    const t = tar(['-x', '--no-same-owner', '-f', '-'], staging);
    try {
      const verify = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          cb(null, d.update(chunk));
        },
        flush(cb) {
          try {
            cb(null, d.final());
          } catch {
            cb(new ProfileVaultError('Sealed profile failed its integrity check'));
          }
        },
      });
      await Promise.all([pipeline(createReadStream(sealed, { start, end: size - TAG_LEN - 1 }), verify, t.p.stdin), t.done]);
      await fs.rm(workDir, { recursive: true, force: true });
      await fs.rename(staging, workDir);
    } catch (err) {
      t.p.kill();
      await fs.rm(staging, { recursive: true, force: true });
      throw err;
    } finally {
      dataKey.fill(0);
    }
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
