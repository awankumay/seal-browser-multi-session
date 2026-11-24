import { randomInt, randomUUID } from 'node:crypto';
import type { AdminCreateVoucherRequest, AdminUpdateVoucherRequest, AdminVoucher, AdminVoucherClaim, PlanSlot, VoucherState } from '@seal-msb/shared';
import type { AccountService } from '../accounts/accounts.js';
import type { Principal } from '../authz/policy.js';
import type { Db } from '../db/db.js';
import { HttpError } from '../errors.js';
import { PlanError, type PlanService } from './plans.js';

interface VoucherRow {
  id: string;
  code: string;
  code_key: string;
  plan_id: string;
  duration_hours: number;
  max_claims: number;
  claimed: number;
  valid_until: Date | string | null;
  status: 'active' | 'disabled';
  note: string;
  created_at: Date | string;
}

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
/** Codes compare without case, spaces or dashes, so "trial-50" and "TRIAL50" are the same code. */
export const voucherKey = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** No 0/O, 1/I/L: easy to read out or type from a chat message. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function randomVoucherCode(): string {
  const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${part()}-${part()}-${part()}`;
}

/**
 * Vouchers: the Super Admin makes a code for one package and duration that up to
 * `max_claims` customers can redeem. Each tenant redeems a code once (so each user
 * does too); redeeming adds one slot to the tenant.
 */
export class VoucherService {
  constructor(private readonly deps: { db: Db; plans: PlanService; accounts: AccountService }) {}

  private state(r: VoucherRow, now = Date.now()): VoucherState {
    if (r.status === 'disabled') return 'disabled';
    if (r.valid_until && new Date(r.valid_until).getTime() <= now) return 'expired';
    if (r.claimed >= r.max_claims) return 'used_up';
    return 'active';
  }

  private toAdmin(r: VoucherRow): AdminVoucher {
    return {
      id: r.id,
      code: r.code,
      planId: r.plan_id,
      planName: this.deps.plans.plan(r.plan_id)?.name ?? null,
      durationHours: r.duration_hours,
      maxClaims: r.max_claims,
      claimed: r.claimed,
      validUntil: iso(r.valid_until),
      status: r.status,
      state: this.state(r),
      note: r.note,
      createdAt: iso(r.created_at)!,
    };
  }

  async list(): Promise<AdminVoucher[]> {
    return (await this.deps.db.query<VoucherRow>('SELECT * FROM vouchers ORDER BY created_at DESC LIMIT 500')).map((r) => this.toAdmin(r));
  }

  async create(input: AdminCreateVoucherRequest, actor: { name: string; ip: string }): Promise<AdminVoucher> {
    if (!this.deps.plans.plan(input.planId)) throw new PlanError('INVALID', `Paket ${input.planId} tidak ada`);
    const code = input.code ? input.code.toUpperCase() : randomVoucherCode();
    const key = voucherKey(code);
    if ((await this.deps.db.query('SELECT 1 FROM vouchers WHERE code_key = $1', [key])).length) throw new HttpError(409, 'VOUCHER_EXISTS', 'Kode voucher ini sudah dipakai');
    const id = randomUUID();
    await this.deps.db.tx(async (q) => {
      await q.query('INSERT INTO vouchers (id, code, code_key, plan_id, duration_hours, max_claims, valid_until, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
        id,
        code,
        key,
        input.planId,
        input.durationHours,
        input.maxClaims,
        input.validUntil ?? null,
        input.note ?? '',
        actor.name,
      ]);
      await this.deps.accounts.audit({ actorType: 'superadmin', actor: actor.name, action: 'voucher.create', target: `voucher:${id}`, ip: actor.ip }, q);
    });
    return this.get(id);
  }

  private async get(id: string): Promise<AdminVoucher> {
    const r = (await this.deps.db.query<VoucherRow>('SELECT * FROM vouchers WHERE id = $1', [id]))[0];
    if (!r) throw new PlanError('NOT_FOUND', 'Voucher tidak ditemukan');
    return this.toAdmin(r);
  }

  async update(id: string, patch: AdminUpdateVoucherRequest, actor: { name: string; ip: string }): Promise<AdminVoucher> {
    const cur = await this.get(id);
    if (patch.maxClaims !== undefined && patch.maxClaims < cur.claimed) throw new PlanError('INVALID', `Sudah ${cur.claimed} klaim; kuota tidak bisa di bawah itu`);
    await this.deps.db.tx(async (q) => {
      if (patch.status) await q.query('UPDATE vouchers SET status = $2 WHERE id = $1', [id, patch.status]);
      if (patch.maxClaims !== undefined) await q.query('UPDATE vouchers SET max_claims = $2 WHERE id = $1', [id, patch.maxClaims]);
      if (patch.validUntil !== undefined) await q.query('UPDATE vouchers SET valid_until = $2 WHERE id = $1', [id, patch.validUntil]);
      await this.deps.accounts.audit({ actorType: 'superadmin', actor: actor.name, action: 'voucher.update', target: `voucher:${id}`, ip: actor.ip }, q);
    });
    return this.get(id);
  }

  async claims(id: string): Promise<AdminVoucherClaim[]> {
    await this.get(id);
    const rows = await this.deps.db.query<{ email: string | null; tenant_name: string | null; claimed_at: Date | string; expires_at: Date | string | null }>(
      `SELECT u.email, t.name AS tenant_name, c.claimed_at, s.expires_at
         FROM voucher_claims c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN tenants t ON t.id = c.tenant_id
         LEFT JOIN slots s ON s.id = c.slot_id
        WHERE c.voucher_id = $1
        ORDER BY c.claimed_at DESC`,
      [id],
    );
    return rows.map((r) => ({ email: r.email, tenantName: r.tenant_name, claimedAt: iso(r.claimed_at)!, slotExpiresAt: iso(r.expires_at) }));
  }

  /** Redeems a code for the caller's tenant: one new slot, once per tenant and user. */
  async claim(code: string, who: Principal, ip: string): Promise<PlanSlot> {
    const fail = async (status: number, err: string, message: string): Promise<never> => {
      // The attempted code is not logged: a mistyped code may be another customer's.
      await this.deps.accounts.audit({ tenantId: who.tenantId, actorType: 'user', actor: who.userId, action: 'voucher.claim', ip, result: 'failed' });
      throw new HttpError(status, err, message);
    };
    const key = voucherKey(code);
    const v = (await this.deps.db.query<VoucherRow>('SELECT * FROM vouchers WHERE code_key = $1', [key]))[0];
    if (!v || v.status === 'disabled') return fail(404, 'VOUCHER_INVALID', 'Kode voucher tidak ditemukan atau sudah tidak berlaku');
    const plan = this.deps.plans.plan(v.plan_id);
    if (!plan) return fail(404, 'VOUCHER_INVALID', 'Kode voucher tidak ditemukan atau sudah tidak berlaku');
    const st = this.state(v);
    if (st === 'expired') return fail(410, 'VOUCHER_EXPIRED', 'Masa klaim voucher ini sudah lewat');
    if (st === 'used_up') return fail(409, 'VOUCHER_USED_UP', 'Kuota voucher ini sudah habis');
    const mine = await this.deps.db.query('SELECT 1 FROM voucher_claims WHERE voucher_id = $1 AND (tenant_id = $2 OR user_id = $3)', [v.id, who.tenantId, who.userId]);
    if (mine.length) return fail(409, 'VOUCHER_ALREADY_CLAIMED', 'Voucher ini sudah pernah Anda klaim');
    // Trial packages are never refused; others only when the node can still run one more.
    if (!plan.trial) {
      try {
        await this.deps.plans.assertSellable(plan);
      } catch (err) {
        if (err instanceof PlanError) return fail(409, 'CAPACITY_FULL', `Server sedang penuh untuk paket ${plan.name}. Coba lagi nanti atau hubungi admin.`);
        throw err;
      }
    }

    const slotId = await this.deps.db
      .tx(async (q) => {
        // One atomic step takes a claim, so two customers can never both get the last one.
        const took = await q.query(
          "UPDATE vouchers SET claimed = claimed + 1 WHERE id = $1 AND status = 'active' AND claimed < max_claims AND (valid_until IS NULL OR valid_until > now()) RETURNING id",
          [v.id],
        );
        if (!took.length) throw new HttpError(409, 'VOUCHER_USED_UP', 'Kuota voucher ini sudah habis');
        const id = await this.deps.plans.insertSlot(q, who.tenantId, plan.id, v.duration_hours * 3600_000, plan.trial, `voucher:${v.code}`);
        await q.query('INSERT INTO voucher_claims (voucher_id, tenant_id, user_id, slot_id) VALUES ($1,$2,$3,$4)', [v.id, who.tenantId, who.userId, id]);
        await this.deps.accounts.audit({ tenantId: who.tenantId, actorType: 'user', actor: who.userId, action: 'voucher.claim', target: `slot:${id}`, ip }, q);
        return id;
      })
      .catch((err: unknown) => {
        // Two clicks at once from the same tenant: the claims table refuses the second.
        if (err instanceof HttpError) throw err;
        if (/duplicate key|unique/i.test(String((err as Error)?.message))) throw new HttpError(409, 'VOUCHER_ALREADY_CLAIMED', 'Voucher ini sudah pernah Anda klaim');
        throw err;
      });
    return (await this.deps.plans.slotForTenant(slotId))!;
  }
}
