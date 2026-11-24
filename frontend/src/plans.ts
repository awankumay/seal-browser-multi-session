import type { Plan, PlanTier, RenderClass, SlotStatus } from '@seal-msb/shared';

export const TIER_LABEL: Record<PlanTier, string> = { low: 'Low', medium: 'Medium', high: 'High' };
export const TIER_CLASS: Record<PlanTier, string> = {
  low: 'text-muted-foreground',
  medium: 'border-primary/40 text-primary',
  high: 'border-ok/40 text-ok',
};
export const RENDER_LABEL: Record<RenderClass, string> = { gpu: 'GPU', software: 'CPU' };
export const SLOT_STATUS: Record<SlotStatus, { label: string; cls: string }> = {
  active: { label: 'Aktif', cls: 'border-ok/40 text-ok' },
  expired: { label: 'Habis', cls: 'border-bad-border text-bad' },
  revoked: { label: 'Dicabut', cls: 'border-bad-border text-bad' },
};

const GPU_TEXT: Record<Plan['gpu'], string> = { none: 'Render CPU', preferred: 'GPU bila tersedia', required: 'GPU dijamin' };

/** One-line spec, e.g. "2 core · 1 GB · GPU dijamin · 1600×900 · 30 fps". */
export function planSpec(p: Plan): string {
  const mem = p.memoryMb >= 1024 ? `${Math.round((p.memoryMb / 1024) * 10) / 10} GB` : `${p.memoryMb} MB`;
  return `${p.cpuCores} core · ${mem} · ${GPU_TEXT[p.gpu]} · ${p.width}×${p.height} · ${p.fps} fps`;
}

/** "3 hari lagi", "5 jam lagi", "Habis". */
export function remaining(expiresAt: string, now = Date.now()): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return 'Habis';
  const h = Math.floor(ms / 3600_000);
  if (h >= 48) return `${Math.floor(h / 24)} hari lagi`;
  if (h >= 1) return `${h} jam lagi`;
  return `${Math.max(1, Math.floor(ms / 60_000))} menit lagi`;
}

export const memText = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB`.replace('.', ',') : `${mb} MB`);

/** Share of the slot's time still left, 0..1 (for the time bar). */
export function timeLeft(startsAt: string, expiresAt: string, now = Date.now()): number {
  const start = new Date(startsAt).getTime();
  const end = new Date(expiresAt).getTime();
  if (end <= start) return 0;
  return Math.min(1, Math.max(0, (end - now) / (end - start)));
}
