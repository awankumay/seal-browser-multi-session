import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { GpuDevice, GpuVendor } from '@seal-msb/shared';

/**
 * GPU discovery and metrics from the kernel's DRM interfaces. Everything here is
 * read-only and degrades to "no GPU" / null values when a file is missing, which
 * is the normal case on a VPS without a GPU or in a container without /dev/dri.
 *
 * - /sys/class/drm/cardN/device: vendor, driver, render node and, for amdgpu,
 *   utilisation, VRAM/GTT and hwmon (temperature, power, shader clock).
 * - nvidia-smi: NVIDIA metrics, only when the tool is installed.
 * - /proc/<pid>/fdinfo of DRM file descriptors: per-process GPU engine time and
 *   memory, which tells whether a Chromium session really renders on the GPU.
 */

export interface GpuPaths {
  sys: string;
  dev: string;
  proc: string;
  pciIds: string[];
  /** WSL2 user-mode GPU libraries (libd3d12.so, libdxcore.so, vendor drivers). */
  wslLib: string;
}

export const defaultGpuPaths: GpuPaths = {
  sys: '/sys',
  dev: '/dev',
  proc: '/proc',
  pciIds: ['/usr/share/misc/pci.ids', '/usr/share/hwdata/pci.ids', '/usr/share/pci.ids'],
  wslLib: '/usr/lib/wsl',
};

/**
 * WSL2 (and Podman/Docker Desktop, whose VMs are WSL2 distros) has no DRM card: the
 * Windows GPU is paravirtualised through /dev/dxg, and Mesa's d3d12 driver renders on it
 * through libd3d12.so from /usr/lib/wsl/lib. A container only sees it when both are mapped.
 */
export interface WslGpuInfo {
  /** The kernel is a WSL2 kernel (also true inside a container on WSL2). */
  kernel: boolean;
  /** /dev/dxg exists here. */
  dxg: boolean;
  /** /usr/lib/wsl/lib/libd3d12.so exists here. */
  libs: boolean;
}

const VENDORS: Record<string, { vendor: GpuVendor; label: string }> = {
  '0x1002': { vendor: 'amd', label: 'AMD' },
  '0x8086': { vendor: 'intel', label: 'Intel' },
  '0x10de': { vendor: 'nvidia', label: 'NVIDIA' },
};

interface StaticCard {
  card: string;
  deviceDir: string;
  vendor: GpuVendor;
  vendorId: string;
  deviceId: string;
  name: string;
  driver: string | null;
  pciSlot: string | null;
  renderNode: string | null;
}

async function readText(file: string): Promise<string | null> {
  try {
    return (await fs.readFile(file, 'utf8')).trim();
  } catch {
    return null;
  }
}

async function readNumber(file: string): Promise<number | null> {
  const t = await readText(file);
  if (t === null || t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function canReadWrite(p: string): Promise<boolean> {
  try {
    await fs.access(p, fsConstants.R_OK | fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Look a PCI device up in pci.ids, e.g. 1002:1681 -> "Rembrandt [Radeon 680M]". */
export async function lookupPciName(files: string[], vendorId: string, deviceId: string): Promise<string | null> {
  const v = vendorId.replace(/^0x/, '').toLowerCase();
  const d = deviceId.replace(/^0x/, '').toLowerCase();
  for (const file of files) {
    const raw = await readText(file);
    if (raw === null) continue;
    let inVendor = false;
    for (const line of raw.split('\n')) {
      if (line.startsWith('#') || line.trim() === '') continue;
      if (!line.startsWith('\t')) {
        if (inVendor) break;
        inVendor = line.toLowerCase().startsWith(`${v}  `);
      } else if (inVendor && !line.startsWith('\t\t') && line.slice(1).toLowerCase().startsWith(`${d}  `)) {
        return line.slice(1 + d.length + 2).trim();
      }
    }
  }
  return null;
}

/**
 * amdgpu's gpu_busy_percent is an instantaneous reading; on APUs it flips between
 * 0 and 100 as the GPU races through a frame at a low clock and idles. A single read
 * per sample is therefore mostly noise, so it is averaged over a short burst.
 */
export interface BusySampling {
  samples: number;
  gapMs: number;
}

export const defaultBusySampling: BusySampling = { samples: 20, gapMs: 50 };

export class GpuProbe {
  private cards: StaticCard[] | null = null;
  private nvidiaSmi: boolean | null = null;

  constructor(
    private readonly paths: GpuPaths = defaultGpuPaths,
    private readonly busySampling: BusySampling = defaultBusySampling,
  ) {}

  private async averageBusy(file: string): Promise<number | null> {
    const values: number[] = [];
    for (let i = 0; i < this.busySampling.samples; i++) {
      if (i > 0 && this.busySampling.gapMs > 0) await new Promise((r) => setTimeout(r, this.busySampling.gapMs));
      const v = await readNumber(file);
      if (v === null) return null;
      values.push(v);
    }
    return values.length > 0 ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  }

  /** True when /dev/dri exists in this environment (host, or container with the device mapped). */
  async devDriPresent(): Promise<boolean> {
    return exists(path.join(this.paths.dev, 'dri'));
  }

  async wsl(): Promise<WslGpuInfo> {
    const version = (await readText(path.join(this.paths.proc, 'version'))) ?? '';
    const [dxg, libs] = await Promise.all([
      exists(path.join(this.paths.dev, 'dxg')),
      exists(path.join(this.paths.wslLib, 'lib', 'libd3d12.so')),
    ]);
    return { kernel: /microsoft|wsl/i.test(version), dxg, libs };
  }

  private async discover(): Promise<StaticCard[]> {
    if (this.cards) return this.cards;
    const drm = path.join(this.paths.sys, 'class', 'drm');
    let entries: string[] = [];
    try {
      entries = (await fs.readdir(drm)).filter((e) => /^card\d+$/.test(e)).sort();
    } catch {
      /* no DRM subsystem */
    }
    const cards: StaticCard[] = [];
    for (const card of entries) {
      const deviceDir = path.join(drm, card, 'device');
      const vendorId = (await readText(path.join(deviceDir, 'vendor')))?.toLowerCase() ?? null;
      const deviceId = (await readText(path.join(deviceDir, 'device')))?.toLowerCase() ?? null;
      if (!vendorId || !deviceId) continue;
      let driver: string | null = null;
      let pciSlot: string | null = null;
      try {
        driver = path.basename(await fs.readlink(path.join(deviceDir, 'driver')));
      } catch {
        /* unbound device */
      }
      try {
        pciSlot = path.basename(await fs.realpath(deviceDir));
      } catch {
        /* not a PCI device */
      }
      let renderNode: string | null = null;
      try {
        const r = (await fs.readdir(path.join(deviceDir, 'drm'))).find((e) => /^renderD\d+$/.test(e));
        if (r) renderNode = path.join(this.paths.dev, 'dri', r);
      } catch {
        /* no render node */
      }
      const known = VENDORS[vendorId];
      const name =
        (await lookupPciName(this.paths.pciIds, vendorId, deviceId)) ??
        (await readText(path.join(deviceDir, 'product_name'))) ??
        `${known?.label ?? 'Unknown'} GPU [${vendorId.slice(2)}:${deviceId.slice(2)}]`;
      cards.push({ card, deviceDir, vendor: known?.vendor ?? 'other', vendorId, deviceId, name, driver, pciSlot, renderNode });
    }
    this.cards = cards;
    return cards;
  }

  async devices(): Promise<GpuDevice[]> {
    const cards = await this.discover();
    const out = await Promise.all(cards.map((c) => this.readCard(c)));
    if (cards.some((c) => c.vendor === 'nvidia') || (await exists(path.join(this.paths.dev, 'nvidiactl')))) {
      const smi = await this.queryNvidiaSmi();
      smi.forEach((s, i) => {
        const target = out.filter((d) => d.vendor === 'nvidia')[i];
        if (target) Object.assign(target, { ...s, id: target.id, renderNode: target.renderNode, accessible: target.accessible, driver: target.driver });
        else out.push(s);
      });
    }
    const dxg = path.join(this.paths.dev, 'dxg');
    if (await exists(dxg)) out.push(await this.readDxg(dxg));
    return out;
  }

  private async readDxg(dxg: string): Promise<GpuDevice> {
    const libs = await exists(path.join(this.paths.wslLib, 'lib', 'libd3d12.so'));
    return {
      id: 'dxg',
      vendor: 'other',
      pciId: null,
      name: libs ? 'Windows GPU via WSL (DirectX /dev/dxg)' : 'Windows GPU via WSL (/dev/dxg, /usr/lib/wsl not mounted)',
      driver: 'dxg',
      pciSlot: null,
      renderNode: dxg,
      // Mesa's d3d12 driver needs the WSL libraries as well as the device node.
      accessible: libs && (await canReadWrite(dxg)),
      busyPercent: null,
      vram: null,
      gtt: null,
      temperatureC: null,
      powerWatts: null,
      clockMHz: null,
      clockMaxMHz: null,
    };
  }

  private async readCard(c: StaticCard): Promise<GpuDevice> {
    const d = c.deviceDir;
    const accessible = c.renderNode ? await canReadWrite(c.renderNode) : false;
    const pair = async (used: string, total: string) => {
      const [u, t] = await Promise.all([readNumber(path.join(d, used)), readNumber(path.join(d, total))]);
      return u !== null && t !== null && t > 0 ? { usedBytes: u, totalBytes: t } : null;
    };
    let temperatureC: number | null = null;
    let powerWatts: number | null = null;
    let clockMHz: number | null = null;
    try {
      const hw = (await fs.readdir(path.join(d, 'hwmon'))).find((e) => e.startsWith('hwmon'));
      if (hw) {
        const h = path.join(d, 'hwmon', hw);
        const temp = await readNumber(path.join(h, 'temp1_input'));
        const power = (await readNumber(path.join(h, 'power1_average'))) ?? (await readNumber(path.join(h, 'power1_input')));
        const freq = await readNumber(path.join(h, 'freq1_input'));
        temperatureC = temp !== null ? Math.round(temp / 100) / 10 : null;
        powerWatts = power !== null ? Math.round(power / 1e5) / 10 : null;
        clockMHz = freq !== null ? Math.round(freq / 1e6) : null;
      }
    } catch {
      /* no hwmon */
    }
    // amdgpu: one line per shader clock level, the active one marked with '*', e.g. "1: 2200Mhz *".
    const sclk = (await readText(path.join(d, 'pp_dpm_sclk'))) ?? '';
    if (clockMHz === null) {
      const m = /(\d+)\s*Mhz\s*\*/i.exec(sclk);
      if (m) clockMHz = Number(m[1]);
    }
    const levels = [...sclk.matchAll(/(\d+)\s*Mhz/gi)].map((m) => Number(m[1]));
    const clockMaxMHz = levels.length > 0 ? Math.max(...levels) : null;
    return {
      id: c.card,
      vendor: c.vendor,
      pciId: `${c.vendorId.slice(2)}:${c.deviceId.slice(2)}`,
      name: c.name,
      driver: c.driver,
      pciSlot: c.pciSlot,
      renderNode: c.renderNode,
      accessible,
      busyPercent: await this.averageBusy(path.join(d, 'gpu_busy_percent')),
      vram: await pair('mem_info_vram_used', 'mem_info_vram_total'),
      gtt: await pair('mem_info_gtt_used', 'mem_info_gtt_total'),
      temperatureC,
      powerWatts,
      clockMHz,
      clockMaxMHz,
    };
  }

  private async queryNvidiaSmi(): Promise<GpuDevice[]> {
    if (this.nvidiaSmi === false) return [];
    const fields = 'name,pci.bus_id,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.gr';
    const out = await new Promise<string | null>((resolve) => {
      execFile('nvidia-smi', [`--query-gpu=${fields}`, '--format=csv,noheader,nounits'], { timeout: 3000 }, (err, stdout) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') this.nvidiaSmi = false;
          resolve(null);
        } else resolve(stdout);
      });
    });
    if (out === null) return [];
    this.nvidiaSmi = true;
    return parseNvidiaSmi(out);
  }
}

export function parseNvidiaSmi(csv: string): GpuDevice[] {
  const num = (s: string | undefined) => {
    const n = Number(s?.trim());
    return s !== undefined && s.trim() !== '' && Number.isFinite(n) ? n : null;
  };
  return csv
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, i) => {
      const [name, bus, util, used, total, temp, power, clock] = line.split(',').map((s) => s.trim());
      const usedMiB = num(used);
      const totalMiB = num(total);
      return {
        id: `nvidia${i}`,
        vendor: 'nvidia' as const,
        pciId: null,
        name: name || 'NVIDIA GPU',
        driver: 'nvidia',
        pciSlot: bus ?? null,
        renderNode: null,
        accessible: true,
        busyPercent: num(util),
        vram: usedMiB !== null && totalMiB ? { usedBytes: usedMiB * 1024 ** 2, totalBytes: totalMiB * 1024 ** 2 } : null,
        gtt: null,
        temperatureC: num(temp),
        powerWatts: num(power),
        clockMHz: num(clock),
        clockMaxMHz: null,
      };
    });
}

/** GPU usage of one process tree, from the DRM fdinfo the kernel exposes per open GPU fd. */
export interface DrmUsage {
  /** Some process has a /dev/dri node open. */
  deviceOpen: boolean;
  /** Some process has the WSL GPU (/dev/dxg) open; it has no fdinfo, so no engine time. */
  dxgOpen: boolean;
  /** Busy time of the render engine in nanoseconds, summed over distinct DRM clients. */
  engineNs: number;
  /** VRAM + GTT (or resident) memory in bytes. */
  memoryBytes: number;
}

const UNIT: Record<string, number> = { '': 1, B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };

/**
 * Parse one /proc/<pid>/fdinfo/<fd> of a DRM device. Engine time keys differ per
 * driver (amdgpu: gfx, i915/xe: render); without either we sum all engines.
 */
export function parseDrmFdinfo(raw: string): { clientId: string | null; engineNs: number; memoryBytes: number } | null {
  if (!/^drm-driver:/m.test(raw)) return null;
  const engines = new Map<string, number>();
  let memoryBytes = 0;
  let residentBytes = 0;
  let clientId: string | null = null;
  for (const line of raw.split('\n')) {
    const m = /^(drm-[\w-]+):\s+(\S+)(?:\s+(\w+))?/.exec(line);
    if (!m) continue;
    const [, key, value, unit] = m as unknown as [string, string, string, string | undefined];
    if (key === 'drm-client-id') clientId = value;
    else if (key.startsWith('drm-engine-') && !key.startsWith('drm-engine-capacity-')) engines.set(key.slice(11), Number(value) || 0);
    else if (/^drm-memory-(vram|gtt)$/.test(key)) memoryBytes += (Number(value) || 0) * (UNIT[unit ?? ''] ?? 1);
    else if (/^drm-resident-/.test(key)) residentBytes += (Number(value) || 0) * (UNIT[unit ?? ''] ?? 1);
  }
  const engineNs = engines.get('gfx') ?? engines.get('render') ?? [...engines.values()].reduce((a, b) => a + b, 0);
  return { clientId, engineNs, memoryBytes: memoryBytes || residentBytes };
}

export async function readDrmUsage(pids: number[], procRoot = '/proc'): Promise<DrmUsage> {
  const clients = new Map<string, { engineNs: number; memoryBytes: number }>();
  let deviceOpen = false;
  let dxgOpen = false;
  let anon = 0;
  await Promise.all(
    pids.map(async (pid) => {
      const fdDir = path.join(procRoot, String(pid), 'fd');
      let fds: string[];
      try {
        fds = await fs.readdir(fdDir);
      } catch {
        return;
      }
      await Promise.all(
        fds.map(async (fd) => {
          let target: string;
          try {
            target = await fs.readlink(path.join(fdDir, fd));
          } catch {
            return;
          }
          if (target === '/dev/dxg') dxgOpen = true;
          if (!target.startsWith('/dev/dri/')) return;
          deviceOpen = true;
          const info = parseDrmFdinfo((await readText(path.join(procRoot, String(pid), 'fdinfo', fd))) ?? '');
          if (!info) return;
          // The same client can be reachable through several fds (dup, fork); count it once.
          const key = info.clientId ?? `anon-${anon++}`;
          const prev = clients.get(key);
          if (!prev || info.engineNs > prev.engineNs) clients.set(key, { engineNs: info.engineNs, memoryBytes: info.memoryBytes });
        }),
      );
    }),
  );
  let engineNs = 0;
  let memoryBytes = 0;
  for (const c of clients.values()) {
    engineNs += c.engineNs;
    memoryBytes += c.memoryBytes;
  }
  return { deviceOpen, dxgOpen, engineNs, memoryBytes };
}
