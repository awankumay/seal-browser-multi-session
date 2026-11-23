import { PLAN_TIERS, type CapacityStatus, type Plan, type PlanTier, type SessionSpec } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';

export class CapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CapacityError';
  }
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

  status(): CapacityStatus {
    const running = Object.fromEntries(PLAN_TIERS.map((t) => [t, 0])) as Record<PlanTier, number>;
    for (const r of this.reservations.values()) running[r.spec.tier] += 1;
    const round = (n: number) => Math.round(n * 100) / 100;
    return {
      cpu: { budgetCores: round(this.budgetCpu), reservedCores: round(this.sum((r) => r.countedCpu)) },
      memory: { budgetMb: this.budgetMemoryMb, reservedMb: this.sum((r) => r.countedMemoryMb) },
      gpu: { slots: this.cfg.gpuSlots, used: this.gpuInUse() },
      running,
      overcommitRatio: this.cfg.overcommit,
      cgroupEnforced: this.cfg.cgroupRoot !== null,
    };
  }
}
