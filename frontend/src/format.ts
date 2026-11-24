import type { GpuDevice, GpuStatus } from '@seal-msb/shared';

const NUM = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });

/** Binary sizes with the familiar short units ("812 MB", "6,1 GB"), Indonesian decimal comma. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : NUM.format(Math.round(v * 10) / 10)} ${units[i]}`;
}

/** "used / total GB" with one unit for both numbers, e.g. "6,1 / 7,7 GB". */
export function formatBytesPair(used: number, total: number): string {
  const gb = 1024 ** 3;
  if (total < gb) return `${formatBytes(used)} / ${formatBytes(total)}`;
  const f = (n: number) => new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n / gb);
  return `${f(used)} / ${f(total)} GB`;
}

/** Percentage without decimals ("41%"); one decimal for detail views. */
export function formatPercent(p: number | null | undefined, digits = 0): string {
  if (p == null || !Number.isFinite(p)) return '–';
  return `${new Intl.NumberFormat('id-ID', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(p)}%`;
}

/** Short Indonesian duration: h = hari, j = jam, m = menit, d = detik ("3j 12m"). */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return '–';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d > 0) return `${d}h ${h}j`;
  if (h > 0) return `${h}j ${pad(m)}m`;
  if (m > 0) return `${m}m ${pad(s)}d`;
  return `${s}d`;
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '–';
  const diff = Math.round((now - new Date(iso).getTime()) / 1000);
  if (diff < 5) return 'baru saja';
  if (diff < 60) return `${diff} detik lalu`;
  if (diff < 3600) return `${Math.floor(diff / 60)} menit lalu`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
  return `${Math.floor(diff / 86400)} hari lalu`;
}

const DATE_TIME = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const CLOCK = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** "02 Nov 2026 09.14" */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return DATE_TIME.format(new Date(iso));
}

/** "14.02.11" */
export function formatClock(at: string | Date | null | undefined): string {
  if (!at) return '–';
  return CLOCK.format(typeof at === 'string' ? new Date(at) : at);
}

/** Short badge text for a session ID: initials of its words ("BocahEdan" → "BE", "bot-2" → "B2"). */
export function sessionInitials(id: string): string {
  const words = id.split(/[-_\s]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])/).filter(Boolean);
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

/** One-line summary of how WebGL is rendered, for the GPU panels. */
export function gpuRenderingLabel(gpu: Pick<GpuStatus, 'rendering' | 'webglMode'>): string {
  if (gpu.rendering === 'hardware') return 'WebGL hardware';
  if (gpu.rendering === 'software') return gpu.webglMode === 'gpu' ? 'WebGL software (fallback)' : 'WebGL software (SwiftShader)';
  return 'WebGL belum diketahui';
}

/** The device worth showing in compact views: the one the service can use, else the first. */
export function primaryGpu(gpu: Pick<GpuStatus, 'devices'>): GpuDevice | null {
  return gpu.devices.find((d) => d.accessible) ?? gpu.devices[0] ?? null;
}
