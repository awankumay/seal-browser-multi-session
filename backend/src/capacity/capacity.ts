import { PLAN_TIERS, type CapacityStatus, type Plan, type PlanQuota, type PlanTier, type SessionSpec } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';

export class CapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CapacityError';
  }
}

/** What one slot of a plan commits on the node when it runs (GPU only when the plan requires it). */
interface Need {
  cpu: number;
  memoryMb: number;
  gpu: number;
}

const EPS = 1e-9;

/** How many more of `need` fit in `free` (Infinity when the need is zero). */
function fits(free: Need, need: Need): number {
  const n = (f: number, x: number) => (x > 0 ? Math.floor((f + EPS) / x) : Infinity);
  return Math.max(0, Math.min(n(free.cpu, need.cpu), n(free.memoryMb, need.memoryMb), n(free.gpu, need.gpu)));
}

interface Reservation {
  spec: SessionSpec;
  /** CPU counted against the budget (non-guaranteed plans are divided by the overcommit ratio). */
  countedCpu: number;
  countedMemoryMb: number;
}

/**
 * Admission control for one host (docs/saas/infra-capacity.md §3.4 and §7).
 * A session reserves its plan's share when it starts and releases it when it
 * stops or crashes. Nothing here knows tenants: the customer only ever learns
 * "server full" or "GPU full", never who else is running.
 */
export class CapacityManager {
  private readonly reservations = new Map<string, Reservation>();

  constructor(private readonly cfg: AppConfig['capacity']) {}

  private get budgetCpu() {
    return Math.max(0, this.cfg.cpuCores - this.cfg.reservedCpu);
  }

  private get budgetMemoryMb() {
    return Math.max(0, this.cfg.memoryMb - this.cfg.reservedMemoryMb);
  }

  private sum(fn: (r: Reservation) => number): number {
    let total = 0;
    for (const r of this.reservations.values()) total += fn(r);
    return total;
  }

  gpuInUse(): number {
    return this.sum((r) => (r.spec.render === 'gpu' ? 1 : 0));
  }

  /** Reserve a share for the session, or throw CapacityError with a message fit for the customer. */
  reserve(sessionId: string, plan: Plan): SessionSpec {
    this.release(sessionId);
    const gpuFree = this.gpuInUse() < this.cfg.gpuSlots;
    if (plan.gpu === 'required' && !gpuFree) {
      throw new CapacityError(`Slot GPU untuk paket ${plan.name} sedang penuh. Coba lagi beberapa menit lagi.`);
    }
    const render = plan.gpu !== 'none' && gpuFree ? 'gpu' : 'software';
    const countedCpu = plan.guaranteed ? plan.cpuCores : plan.cpuCores / this.cfg.overcommit;
    const countedMemoryMb = plan.memoryMb + (render === 'gpu' ? this.cfg.gpuMemoryMb : 0);
    if (this.sum((r) => r.countedCpu) + countedCpu > this.budgetCpu + 1e-9 || this.sum((r) => r.countedMemoryMb) + countedMemoryMb > this.budgetMemoryMb) {
      throw new CapacityError(`Server untuk paket ${plan.name} sedang penuh. Coba lagi beberapa menit lagi.`);
    }
    const spec: SessionSpec = {
      planId: plan.id,
      tier: plan.tier,
      render,
      cpuCores: plan.cpuCores,
      memoryMb: plan.memoryMb,
      width: plan.width,
      height: plan.height,
      fps: plan.fps,
      guaranteed: plan.guaranteed,
    };
    this.reservations.set(sessionId, { spec, countedCpu, countedMemoryMb });
    return spec;
  }

  release(sessionId: string): void {
    this.reservations.delete(sessionId);
  }

  specOf(sessionId: string): SessionSpec | null {
    return this.reservations.get(sessionId)?.spec ?? null;
  }

  /** Resources one slot of the plan commits when sold (a Medium is counted without GPU: it can fall back). */
  need(plan: Plan): Need {
    const gpu = plan.gpu === 'required' ? 1 : 0;
    return {
      cpu: plan.guaranteed ? plan.cpuCores : plan.cpuCores / this.cfg.overcommit,
      memoryMb: plan.memoryMb + (gpu ? this.cfg.gpuMemoryMb : 0),
      gpu,
    };
  }

  /** The node's budget for sold slots (SLOT_OVERSELL lets more slots be sold than can run at once). */
  private sellBudget(): Need {
    const k = this.cfg.slotOversell;
    return { cpu: this.budgetCpu * k, memoryMb: this.budgetMemoryMb * k, gpu: Math.floor(this.cfg.gpuSlots * k + EPS) };
  }

  private sold(plans: Plan[], soldCounts: Map<string, number>): Need {
    const total: Need = { cpu: 0, memoryMb: 0, gpu: 0 };
    for (const p of plans) {
      const n = soldCounts.get(p.id) ?? 0;
      const need = this.need(p);
      total.cpu += need.cpu * n;
      total.memoryMb += need.memoryMb * n;
      total.gpu += need.gpu * n;
    }
    return total;
  }

  /** How many more slots of the plan can be sold on this node. */
  sellable(plan: Plan, plans: Plan[], soldCounts: Map<string, number>): number {
    const budget = this.sellBudget();
    const used = this.sold(plans, soldCounts);
    return fits({ cpu: budget.cpu - used.cpu, memoryMb: budget.memoryMb - used.memoryMb, gpu: budget.gpu - used.gpu }, this.need(plan));
  }

  status(plans: Plan[] = [], soldCounts: Map<string, number> = new Map()): CapacityStatus {
    const running = Object.fromEntries(PLAN_TIERS.map((t) => [t, 0])) as Record<PlanTier, number>;
    const runningByPlan = new Map<string, number>();
    for (const r of this.reservations.values()) {
      running[r.spec.tier] += 1;
      runningByPlan.set(r.spec.planId, (runningByPlan.get(r.spec.planId) ?? 0) + 1);
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    const sold = this.sold(plans, soldCounts);
    const freeNow: Need = {
      cpu: this.budgetCpu - this.sum((r) => r.countedCpu),
      memoryMb: this.budgetMemoryMb - this.sum((r) => r.countedMemoryMb),
      gpu: this.cfg.gpuSlots - this.gpuInUse(),
    };
    const quotas: PlanQuota[] = plans.map((p) => {
      const need = this.need(p);
      const cap = (n: number) => (Number.isFinite(n) ? n : 999);
      return {
        planId: p.id,
        name: p.name,
        tier: p.tier,
        sold: soldCounts.get(p.id) ?? 0,
        running: runningByPlan.get(p.id) ?? 0,
        maxPerNode: cap(fits(this.sellBudget(), need)),
        sellable: cap(this.sellable(p, plans, soldCounts)),
        startableNow: cap(fits(freeNow, need)),
      };
    });
    return {
      cpu: { budgetCores: round(this.budgetCpu), reservedCores: round(this.sum((r) => r.countedCpu)), soldCores: round(sold.cpu) },
      memory: { budgetMb: this.budgetMemoryMb, reservedMb: this.sum((r) => r.countedMemoryMb), soldMb: Math.round(sold.memoryMb) },
      gpu: { slots: this.cfg.gpuSlots, used: this.gpuInUse(), sold: sold.gpu },
      running,
      plans: quotas,
      overcommitRatio: this.cfg.overcommit,
      slotOversell: this.cfg.slotOversell,
      cgroupEnforced: this.cfg.cgroupRoot !== null,
    };
  }
}
