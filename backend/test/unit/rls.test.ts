import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, rlsBypassed, withTenant, type Db } from '../../src/db/db.js';
import { pgliteDb } from '../helpers/fakes.js';

const dbs: Db[] = [];
afterEach(async () => {
  for (const d of dbs.splice(0)) await d.close();
});

/** A migrated database seen through a normal (non-superuser) role, like the app in production. */
async function appRoleDb() {
  const db = await pgliteDb();
  dbs.push(db);
  await migrate(db);
  const a = randomUUID();
  const b = randomUUID();
  for (const [t, name] of [
    [a, 'A'],
    [b, 'B'],
  ]) {
    await db.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [t, name]);
    await db.query("INSERT INTO slots (id, tenant_id, plan_id, expires_at) VALUES ($1, $2, 'trial', now() + interval '1 day')", [randomUUID(), t]);
    await db.query("INSERT INTO audit_log (tenant_id, actor_type, action, result) VALUES ($1, 'system', 'x', 'ok')", [t]);
  }
  expect(await rlsBypassed(db)).toBe(true);
  await db.query('CREATE ROLE msb_app NOLOGIN');
  await db.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO msb_app');
  await db.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO msb_app');
  await db.query('SET ROLE msb_app');
  expect(await rlsBypassed(db)).toBe(false);
  return { db, a, b };
}

describe('PostgreSQL row-level security between tenants', () => {
  it('shows a tenant only its own rows even when a query forgets the tenant filter', async () => {
    const { db, a, b } = await appRoleDb();
    const seen = await withTenant(db, a, async (q) => ({
      tenants: await q.query<{ id: string }>('SELECT id FROM tenants'),
      slots: await q.query<{ tenant_id: string }>('SELECT tenant_id FROM slots'),
      audit: await q.query<{ tenant_id: string }>('SELECT tenant_id FROM audit_log'),
    }));
    expect(seen.tenants.map((r) => r.id)).toEqual([a]);
    expect(seen.slots.map((r) => r.tenant_id)).toEqual([a]);
    expect(seen.audit.map((r) => r.tenant_id)).toEqual([a]);

    // Updates and deletes cannot reach the other tenant either.
    const touched = await withTenant(db, a, (q) => q.query("UPDATE slots SET status = 'revoked' WHERE tenant_id = $1 RETURNING id", [b]));
    expect(touched).toHaveLength(0);
    expect(await withTenant(db, a, (q) => q.query('DELETE FROM slots WHERE tenant_id = $1 RETURNING id', [b]))).toHaveLength(0);

    // System work (no tenant set) still sees everything.
    expect(await db.query('SELECT id FROM slots')).toHaveLength(2);
  });

  it('refuses to write a row for another tenant', async () => {
    const { db, a, b } = await appRoleDb();
    await expect(
      withTenant(db, a, (q) => q.query("INSERT INTO slots (id, tenant_id, plan_id, expires_at) VALUES ($1, $2, 'trial', now())", [randomUUID(), b])),
    ).rejects.toThrow(/row-level security/);
    await expect(withTenant(db, a, (q) => q.query("INSERT INTO audit_log (tenant_id, actor_type, action, result) VALUES ($1, 'user', 'x', 'ok')", [b]))).rejects.toThrow(
      /row-level security/,
    );
    // Rows without a tenant (e.g. a failed login) can still be logged from a tenant request.
    await withTenant(db, a, (q) => q.query("INSERT INTO audit_log (tenant_id, actor_type, action, result) VALUES (NULL, 'anonymous', 'x', 'failed')"));
  });

  it('forgets the tenant when the transaction ends', async () => {
    const { db, a } = await appRoleDb();
    await withTenant(db, a, (q) => q.query('SELECT 1'));
    expect(await db.query('SELECT id FROM tenants')).toHaveLength(2);
  });
});
