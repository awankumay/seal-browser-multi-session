import pg from 'pg';

/** The small part of a SQL client the app uses; implemented by node-postgres and, in tests, by PGlite. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Runs fn in one transaction; rolled back when fn throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function connectPostgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pool.query(sql, params)).rows as T[];
    },
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const q: Queryable = { query: async <R>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as R[] };
        const out = await fn(q);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Ordered schema migrations; never edit a released one, append a new one instead. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE tenants (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    display_name text NOT NULL DEFAULT '',
    password_hash text,
    status text NOT NULL CHECK (status IN ('pending', 'active', 'suspended')),
    email_verified_at timestamptz,
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE memberships (
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('owner', 'player', 'viewer')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id)
  );
  CREATE UNIQUE INDEX memberships_one_tenant_per_user ON memberships(user_id);
  CREATE TABLE auth_tokens (
    token_hash text PRIMARY KEY,
    purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password', 'invite')),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX auth_tokens_user ON auth_tokens(user_id, purpose);
  CREATE TABLE audit_log (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    tenant_id uuid,
    actor_type text NOT NULL CHECK (actor_type IN ('user', 'superadmin', 'system', 'anonymous')),
    actor text,
    action text NOT NULL,
    target text,
    ip text,
    result text NOT NULL CHECK (result IN ('ok', 'denied', 'failed'))
  );
  CREATE INDEX audit_log_at ON audit_log(at DESC);
  `,
  // 2: package slots (docs/saas/infra-capacity.md §7). Plans themselves come from configuration.
  `
  CREATE TABLE slots (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    plan_id text NOT NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    trial boolean NOT NULL DEFAULT false,
    starts_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    session_id text UNIQUE,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX slots_tenant ON slots(tenant_id)
  `,
  // 3: logins that survive a restart, per-account lockout, TOTP MFA (task list 1.7, 1.8, 1.10).
  `
  CREATE TABLE login_sessions (
    id_hash text PRIMARY KEY,
    realm text NOT NULL CHECK (realm IN ('customer', 'superadmin')),
    user_id text NOT NULL,
    username text NOT NULL,
    principal jsonb NOT NULL,
    csrf_token text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX login_sessions_user ON login_sessions(realm, user_id);
  ALTER TABLE users
    ADD COLUMN failed_logins int NOT NULL DEFAULT 0,
    ADD COLUMN locked_until timestamptz,
    ADD COLUMN totp_secret text,
    ADD COLUMN totp_enabled_at timestamptz,
    ADD COLUMN totp_last_step bigint,
    ADD COLUMN recovery_codes jsonb
  `,
  // 4: vouchers. One code serves up to max_claims customers; each tenant (and so each user) claims it once.
  `
  CREATE TABLE vouchers (
    id uuid PRIMARY KEY,
    code text NOT NULL,
    code_key text NOT NULL UNIQUE,
    plan_id text NOT NULL,
    duration_hours int NOT NULL CHECK (duration_hours > 0),
    max_claims int NOT NULL CHECK (max_claims > 0),
    claimed int NOT NULL DEFAULT 0,
    valid_until timestamptz,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    note text NOT NULL DEFAULT '',
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE voucher_claims (
    voucher_id uuid NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    slot_id uuid REFERENCES slots(id) ON DELETE SET NULL,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (voucher_id, tenant_id)
  );
  CREATE UNIQUE INDEX voucher_claims_user ON voucher_claims(voucher_id, user_id)
  `,
  // 5: passkeys (WebAuthn). Only public keys are stored.
  `
  CREATE TABLE webauthn_credentials (
    id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key text NOT NULL,
    counter bigint NOT NULL DEFAULT 0,
    transports jsonb,
    name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
  );
  CREATE INDEX webauthn_credentials_user ON webauthn_credentials(user_id)
  `,
  // 6: row-level security on tenant data (task list 1.16). Inside withTenant() only that
  // tenant's rows are visible or writable; without a tenant set (system work such as the
  // slot sweep or Super Admin pages) every row is. FORCE makes it apply to the table owner.
  `
  ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
  ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON tenants USING (${tenantMatches('id')});
  ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
  ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON memberships USING (${tenantMatches('tenant_id')});
  ALTER TABLE slots ENABLE ROW LEVEL SECURITY;
  ALTER TABLE slots FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON slots USING (${tenantMatches('tenant_id')});
  ALTER TABLE voucher_claims ENABLE ROW LEVEL SECURITY;
  ALTER TABLE voucher_claims FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON voucher_claims USING (${tenantMatches('tenant_id')});
  ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
  ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON audit_log USING (${tenantMatches('tenant_id')}) WITH CHECK (tenant_id IS NULL OR ${tenantMatches('tenant_id')})
  `,
  // 7: account pages. When the password last changed, and a coarse label of each login's
  // browser and OS (no IP, no full user agent) for the owner's device list.
  `
  ALTER TABLE users ADD COLUMN password_changed_at timestamptz;
  ALTER TABLE login_sessions ADD COLUMN device jsonb
  `,
];

/** The RLS condition: no tenant set (system context), or the row belongs to the tenant set. */
function tenantMatches(column: string): string {
  return `NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR ${column}::text = current_setting('app.tenant_id', true)`;
}

/**
 * Runs fn in a transaction in which PostgreSQL itself only shows and accepts rows of this
 * tenant (row-level security), so a query that forgets its tenant filter still cannot leak.
 */
export function withTenant<T>(db: Db, tenantId: string, fn: (q: Queryable) => Promise<T>): Promise<T> {
  return db.tx(async (q) => {
    await q.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return fn(q);
  });
}

/** Row-level security does not apply to superusers or roles with BYPASSRLS; say so at startup. */
export async function rlsBypassed(db: Queryable): Promise<boolean> {
  const r = await db.query<{ bypass: boolean }>('SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user');
  return Boolean(r[0]?.bypass);
}

export async function migrate(db: Db): Promise<number> {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ version: number }>('SELECT version FROM schema_migrations')).map((r) => Number(r.version)));
  let applied = 0;
  for (let i = 0; i < MIGRATIONS.length; i += 1) {
    const version = i + 1;
    if (done.has(version)) continue;
    await db.tx(async (q) => {
      for (const stmt of MIGRATIONS[i]!.split(';').map((s) => s.trim()).filter(Boolean)) await q.query(stmt);
      await q.query('INSERT INTO schema_migrations(version) VALUES ($1)', [version]);
    });
    applied += 1;
  }
  return applied;
}
