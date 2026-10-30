import type { GpuDevice, GpuStatus } from '@seal-msb/shared';

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '–';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return '–';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '–';
  const diff = Math.round((now - new Date(iso).getTime()) / 1000);
  if (diff < 5) return 'just now';
  return `${formatDuration(diff)} ago`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleString();
}

/** X11 keysym for a typed character (used by the on-screen keyboard bridge). */
export function keysymForChar(ch: string): number | null {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return null;
  if (ch === '\n' || ch === '\r') return 0xff0d;
  if (ch === '\t') return 0xff09;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  if (cp < 0x20) return null;
  return 0x01000000 + cp;
}

/** Short badge text for a session ID: initials of its words ("BocahEdan" → "BE", "bot-2" → "B2"). */
export function sessionInitials(id: string): string {
  const words = id.split(/[-_]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])/).filter(Boolean);
  if (words.length === 1) return id.slice(0, 2).toUpperCase();
  return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

/** One-line summary of how WebGL is rendered, for the GPU panels. */
export function gpuRenderingLabel(gpu: Pick<GpuStatus, 'rendering' | 'webglMode'>): string {
  if (gpu.rendering === 'hardware') return 'GPU (hardware)';
  if (gpu.rendering === 'software') return gpu.webglMode === 'gpu' ? 'CPU (software fallback)' : 'CPU (software, SwiftShader)';
  return 'Unknown until a session runs';
}

/** The device worth showing in compact views: the one the service can use, else the first. */
export function primaryGpu(gpu: Pick<GpuStatus, 'devices'>): GpuDevice | null {
  return gpu.devices.find((d) => d.accessible) ?? gpu.devices[0] ?? null;
}
