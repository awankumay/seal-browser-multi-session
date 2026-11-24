import { createCipheriv, createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

/**
 * Wraps the random data key of a sealed profile (docs/saas/task-list-saas.md 2.9, 2.10).
 * Every profile's key is bound to its tenant, so a key wrapped for one tenant cannot be
 * unwrapped as another tenant's.
 */
export interface KeyWrapper {
  /** Recorded in each sealed file, so a file can be matched to the key that opens it. */
  readonly kid: string;
  wrap(dataKey: Buffer, tenantId: string): Promise<string>;
  unwrap(wrapped: string, tenantId: string): Promise<Buffer>;
}

export class KeyUnwrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyUnwrapError';
  }
}

function gcmWrap(key: Buffer, plain: Buffer, aad?: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(aad);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

function gcmUnwrap(key: Buffer, wrapped: string, aad?: Buffer): Buffer {
  const b = Buffer.from(wrapped, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  if (aad) d.setAAD(aad);
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

/**
 * PROFILE_KMS=local: the node's master key (PROFILE_MASTER_KEY). Each tenant gets its own
 * key-encryption key derived from it (HKDF-SHA256), and the tenant id is authenticated too.
 */
export class LocalKeyWrapper implements KeyWrapper {
  readonly kid: string;

  constructor(private readonly master: Buffer) {
    this.kid = createHmac('sha256', master).update('seal-msb profile key id').digest('hex').slice(0, 8);
  }

  private tenantKey(tenantId: string): Buffer {
    return Buffer.from(hkdfSync('sha256', this.master, Buffer.alloc(0), `seal-msb tenant profile key\0${tenantId}`, 32));
  }

  async wrap(dataKey: Buffer, tenantId: string): Promise<string> {
    return `t1:${gcmWrap(this.tenantKey(tenantId), dataKey, Buffer.from(tenantId))}`;
  }

  async unwrap(wrapped: string, tenantId: string): Promise<Buffer> {
    try {
      // Files sealed before keys were per tenant use the master key directly.
      return wrapped.startsWith('t1:') ? gcmUnwrap(this.tenantKey(tenantId), wrapped.slice(3), Buffer.from(tenantId)) : gcmUnwrap(this.master, wrapped);
    } catch {
      throw new KeyUnwrapError('Profile key cannot be unwrapped (wrong PROFILE_MASTER_KEY, or another tenant)');
    }
  }
}

export interface VaultOptions {
  addr: string;
  /** Read on every call, so a Vault Agent token sink can renew it in place. */
  token: () => string;
  mount: string;
  key: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * PROFILE_KMS=vault: HashiCorp Vault (or OpenBao) Transit. The key never leaves Vault; the
 * node can only ask Vault to encrypt or decrypt data keys, and Vault can log, rate-limit and
 * revoke that. The transit key must be created with derived=true: the tenant id is the
 * derivation context, so every tenant has its own key inside Vault.
 */
export class VaultKeyWrapper implements KeyWrapper {
  readonly kid: string;

  constructor(private readonly o: VaultOptions) {
    this.kid = `vault:${o.mount}/${o.key}`;
  }

  private async call(op: 'encrypt' | 'decrypt', body: Record<string, string>): Promise<Record<string, string>> {
    const url = `${this.o.addr.replace(/\/+$/, '')}/v1/${this.o.mount}/${op}/${encodeURIComponent(this.o.key)}`;
    let res: Response;
    try {
      res = await (this.o.fetchFn ?? fetch)(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vault-token': this.o.token() },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 5000),
      });
    } catch (err) {
      throw new KeyUnwrapError(`Vault is not reachable: ${(err as Error).message}`);
    }
    if (!res.ok) {
      // Vault error bodies never contain key material; keep only the first message.
      const msg = ((await res.json().catch(() => null)) as { errors?: string[] } | null)?.errors?.[0] ?? '';
      throw new KeyUnwrapError(`Vault ${op} failed (${res.status})${msg ? `: ${msg.slice(0, 200)}` : ''}`);
    }
    return ((await res.json()) as { data: Record<string, string> }).data;
  }

  async wrap(dataKey: Buffer, tenantId: string): Promise<string> {
    const d = await this.call('encrypt', { plaintext: dataKey.toString('base64'), context: Buffer.from(tenantId).toString('base64') });
    return d.ciphertext!;
  }

  async unwrap(wrapped: string, tenantId: string): Promise<Buffer> {
    const d = await this.call('decrypt', { ciphertext: wrapped, context: Buffer.from(tenantId).toString('base64') });
    return Buffer.from(d.plaintext!, 'base64');
  }
}

/** VAULT_TOKEN or VAULT_TOKEN_FILE (re-read each time). */
export function vaultToken(value: string | undefined, file: string | undefined): () => string {
  if (file) return () => readFileSync(file, 'utf8').trim();
  return () => value ?? '';
}
