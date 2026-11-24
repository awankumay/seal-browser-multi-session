import { randomUUID } from 'node:crypto';
import type { AdminSlot, Plan, PlanSlot, SessionSpec, SlotStatus } from '@seal-msb/shared';
import type { AccountService } from '../accounts/accounts.js';
import { CapacityError, type CapacityManager } from '../capacity/capacity.js';
import type { SessionCgroups } from '../capacity/sessionCgroups.js';
import { withTenant, type Db, type Queryable } from '../db/db.js';
import type { Logger } from '../logger.js';
import { SessionError, type StartGate } from '../sessions/manager.js';
import type { SessionRecord } from '../sessions/store.js';

interface SlotRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  status: 'active' | 'revoked';
  trial: boolean;
  starts_at: Date | string;
  expires_at: Date | string;
  session_id: string | null;
}

export class PlanError extends Error {
  constructor(
    public readonly code: 'NOT_FOUND' | 'INVALID' | 'CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'PlanError';
  }
}

const DAY_MS = 24 * 3600_000;
const iso = (v: Date | string) => new Date(v).toISOString();

/**
 * Packages (plans) and slots (docs/saas/infra-capacity.md §7). A tenant holds
 * slots; each slot runs at most one session with its plan's resources until it
 * expires. Plans come from configuration; slots live in PostgreSQL.
 */
export class PlanService implements StartGate {
  private readonly byId: Map<string, Plan>;

  constructor(
    private readonly deps: { db: Db; plans: Plan[]; capacity: CapacityManager; cgroups: SessionCgroups | null; accounts: AccountService; trialHours: number; logger: Logger },
  ) {
    this.byId = new Map(deps.plans.map((p) => [p.id, p]));
  }

  catalog(): Plan[] {
    return this.deps.plans;
  }

  plan(id: string): Plan | null {
    return this.byId.get(id) ?? null;
  }

  private status(r: SlotRow, now = Date.now()): SlotStatus {
    if (r.status === 'revoked') return 'revoked';
    return new Date(r.expires_at).getTime() <= now ? 'expired' : 'active';
  }

  private toSlot(r: SlotRow): PlanSlot {
    return {
      id: r.id,
      planId: r.plan_id,
      plan: this.plan(r.plan_id),
      status: this.status(r),
      trial: Boolean(r.trial),
      startsAt: iso(r.starts_at),
      expiresAt: iso(r.expires_at),
      sessionId: r.session_id,
    };
  }

  private toAdminSlot(r: SlotRow): AdminSlot {
    const { sessionId, ...rest } = this.toSlot(r);
    return { ...rest, inUse: sessionId !== null };
  }

  private async row(id: string, q: Queryable = this.deps.db): Promise<SlotRow | null> {
    return (await q.query<SlotRow>('SELECT * FROM slots WHERE id = $1', [id]))[0] ?? null;
  }

  /** Customer view: the tenant's own slots, newest first, including which of its sessions uses each. */
  async listForTenant(tenantId: string): Promise<PlanSlot[]> {
    const rows = await withTenant(this.deps.db, tenantId, (q) => q.query<SlotRow>("SELECT * FROM slots WHERE tenant_id = $1 AND status = 'active' ORDER BY expires_at DESC", [tenantId]));
    return rows.map((r) => this.toSlot(r));
  }

  /** Super Admin view: no session ids. */
  async listForAdmin(tenantId: string): Promise<AdminSlot[]> {
    const rows = await this.deps.db.query<SlotRow>('SELECT * FROM slots WHERE tenant_id = $1 ORDER BY created_at DESC', [tenantId]);
    return rows.map((r) => this.toAdminSlot(r));
  }

  /** Active slots per plan across all tenants (what this node has sold). */
  async soldCounts(excludeSlotId?: string): Promise<Map<string, number>> {
    const rows = await this.deps.db.query<{ plan_id: string; n: string | number }>(
      "SELECT plan_id, count(*) AS n FROM slots WHERE status = 'active' AND expires_at > now() AND id <> $1 GROUP BY plan_id",
      [excludeSlotId ?? '00000000-0000-0000-0000-000000000000'],
    );
    return new Map(rows.map((r) => [r.plan_id, Number(r.n)]));
  }

  capacityStatus() {
    return this.soldCounts().then((sold) => this.deps.capacity.status(this.deps.plans, sold));
  }

  /** Refuse to sell a slot the node could not run (SLOT_OVERSELL sets how strict). */
  async assertSellable(plan: Plan, excludeSlotId?: string): Promise<void> {
    if (this.deps.capacity.sellable(plan, this.deps.plans, await this.soldCounts(excludeSlotId)) < 1) {
      throw new PlanError('CONFLICT', `Kuota node untuk paket ${plan.name} sudah habis. Cabut slot lain, atau tambah kapasitas server.`);
    }
  }

  async activeCounts(): Promise<Map<string, number>> {
    const rows = await this.deps.db.query<{ tenant_id: string; n: string | number }>(
      "SELECT tenant_id, count(*) AS n FROM slots WHERE status = 'active' AND expires_at > now() GROUP BY tenant_id",
    );
    return new Map(rows.map((r) => [r.tenant_id, Number(r.n)]));
  }

  async grant(tenantId: string, planId: string, durationMs: number, by: { actorType: 'superadmin' | 'system'; actor: string; ip?: string }, trial = false): Promise<AdminSlot> {
    const plan = this.plan(planId);
    if (!plan) throw new PlanError('INVALID', `Paket ${planId} tidak ada`);
    // Trials are given on sign-up and are not refused; they still count against the node.
    if (!trial) await this.assertSellable(plan);
    const tenant = await this.deps.db.query('SELECT 1 FROM tenants WHERE id = $1', [tenantId]);
    if (!tenant.length) throw new PlanError('NOT_FOUND', 'Tenant tidak ditemukan');
    const id = await this.deps.db.tx(async (q) => {
      const slotId = await this.insertSlot(q, tenantId, planId, durationMs, trial, by.actor);
      await this.deps.accounts.audit({ tenantId, actorType: by.actorType, actor: by.actor, action: trial ? 'slot.trial' : 'slot.grant', target: `slot:${slotId}`, ip: by.ip ?? null }, q);
      return slotId;
    });
    return this.toAdminSlot((await this.row(id))!);
  }

  /** Inserts a slot inside the caller's transaction and returns its id. */
  async insertSlot(q: Queryable, tenantId: string, planId: string, durationMs: number, trial: boolean, createdBy: string): Promise<string> {
    const id = randomUUID();
    await q.query('INSERT INTO slots (id, tenant_id, plan_id, trial, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [
      id,
      tenantId,
      planId,
      trial,
      new Date(Date.now() + durationMs).toISOString(),
      createdBy,
    ]);
    return id;
  }

  async slotForTenant(slotId: string): Promise<PlanSlot | null> {
    const r = await this.row(slotId);
    return r ? this.toSlot(r) : null;
  }

  /** Trial slot, once per tenant (only when the tenant never had a slot). */
  async grantTrial(tenantId: string): Promise<void> {
    const trial = this.deps.plans.find((p) => p.trial);
    if (!trial || this.deps.trialHours <= 0) return;
    const had = await this.deps.db.query('SELECT 1 FROM slots WHERE tenant_id = $1 LIMIT 1', [tenantId]);
    if (had.length) return;
    await this.grant(tenantId, trial.id, this.deps.trialHours * 3600_000, { actorType: 'system', actor: 'trial' }, true);
  }

  /** Change the plan (takes effect at the next start) and/or extend the expiry. */
  async update(slotId: string, patch: { planId?: string; extendDays?: number }, by: { name: string; ip: string }): Promise<AdminSlot> {
    const newPlan = patch.planId ? this.plan(patch.planId) : null;
    if (patch.planId && !newPlan) throw new PlanError('INVALID', `Paket ${patch.planId} tidak ada`);
    if (newPlan) await this.assertSellable(newPlan, slotId);
    const row = await this.deps.db.tx(async (q) => {
      const cur = await this.row(slotId, q);
      if (!cur) throw new PlanError('NOT_FOUND', 'Slot tidak ditemukan');
      if (cur.status === 'revoked') throw new PlanError('CONFLICT', 'Slot sudah dicabut');
      if (patch.planId) await q.query('UPDATE slots SET plan_id = $2, trial = false WHERE id = $1', [slotId, patch.planId]);
      if (patch.extendDays) {
        // Extending an expired slot counts from now, not from the old expiry.
        const base = Math.max(Date.now(), new Date(cur.expires_at).getTime());
        await q.query('UPDATE slots SET expires_at = $2 WHERE id = $1', [slotId, new Date(base + patch.extendDays * DAY_MS).toISOString()]);
      }
      await this.deps.accounts.audit({ tenantId: cur.tenant_id, actorType: 'superadmin', actor: by.name, action: 'slot.update', target: `slot:${slotId}`, ip: by.ip }, q);
      return (await this.row(slotId, q))!;
    });
    return this.toAdminSlot(row);
  }

  /** Revoke a slot; returns the bound session id so the caller can stop it (without looking at it). */
  async revoke(slotId: string, by: { name: string; ip: string }): Promise<string | null> {
    return this.deps.db.tx(async (q) => {
      const cur = await this.row(slotId, q);
      if (!cur) throw new PlanError('NOT_FOUND', 'Slot tidak ditemukan');
      await q.query("UPDATE slots SET status = 'revoked' WHERE id = $1", [slotId]);
      await this.deps.accounts.audit({ tenantId: cur.tenant_id, actorType: 'superadmin', actor: by.name, action: 'slot.revoke', target: `slot:${slotId}`, ip: by.ip }, q);
      return cur.session_id;
    });
  }

  /** Bind a new session to one of the tenant's free, active slots. */
  async bind(tenantId: string, slotId: string | undefined, sessionId: string): Promise<void> {
    if (!slotId) throw new PlanError('INVALID', 'Pilih slot paket untuk sesi ini');
    await withTenant(this.deps.db, tenantId, async (q) => {
      const cur = await this.row(slotId, q);
      // Another tenant's slot looks exactly like a missing one.
      if (!cur || cur.tenant_id !== tenantId) throw new PlanError('NOT_FOUND', 'Slot paket tidak ditemukan');
      if (this.status(cur) !== 'active') throw new PlanError('CONFLICT', 'Slot paket ini sudah tidak aktif');
      if (cur.session_id) throw new PlanError('CONFLICT', 'Slot paket ini sudah dipakai sesi lain');
      await q.query('UPDATE slots SET session_id = $2 WHERE id = $1', [slotId, sessionId]);
    });
  }

  async unbind(sessionId: string): Promise<void> {
    await this.deps.db.query('UPDATE slots SET session_id = NULL WHERE session_id = $1', [sessionId]);
  }

  /** Session ids whose slot is no longer active (expired or revoked). */
  async inactiveSessionIds(ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await this.deps.db.query<SlotRow>('SELECT * FROM slots WHERE session_id = ANY($1)', [ids]);
    const active = new Set(rows.filter((r) => this.status(r) === 'active').map((r) => r.session_id));
    return ids.filter((id) => !active.has(id));
  }

  // ---------------------------------------------------------------- StartGate

  async admit(record: SessionRecord): Promise<SessionSpec> {
    const rows = await this.deps.db.query<SlotRow>('SELECT * FROM slots WHERE session_id = $1', [record.id]);
    const slot = rows[0];
    if (!slot || slot.tenant_id !== record.tenantId) throw new SessionError('PLAN_INACTIVE', 'Sesi ini belum punya slot paket');
    const status = this.status(slot);
    if (status !== 'active') throw new SessionError('PLAN_INACTIVE', status === 'expired' ? 'Masa paket untuk sesi ini sudah habis' : 'Slot paket untuk sesi ini sudah dicabut');
    const plan = this.plan(slot.plan_id);
    if (!plan) throw new SessionError('PLAN_INACTIVE', 'Paket untuk sesi ini sudah tidak tersedia');
    try {
      return this.deps.capacity.reserve(record.id, plan);
    } catch (err) {
      if (err instanceof CapacityError) throw new SessionError('CAPACITY', err.message);
      throw err;
    }
  }

  release(sessionId: string): void {
    this.deps.capacity.release(sessionId);
    void this.deps.cgroups?.remove(sessionId);
  }

  async started(sessionId: string, spec: SessionSpec, pids: number[]): Promise<void> {
    await this.deps.cgroups?.apply(sessionId, spec, pids);
  }
}
