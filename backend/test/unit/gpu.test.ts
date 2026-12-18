import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { GpuProbe, lookupPciName, parseDrmFdinfo, parseNvidiaSmi, readDrmUsage, type GpuPaths } from '../../src/system/gpu.js';
import { ResourceMonitor } from '../../src/system/resourceMonitor.js';
import type { SessionManager } from '../../src/sessions/manager.js';
import { createLogger } from '../../src/logger.js';
import { tempDir, testConfig } from '../helpers/fakes.js';

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const PCI_IDS = `# comment
1002  Advanced Micro Devices, Inc. [AMD/ATI]
\t1681  Rembrandt [Radeon 680M]
\t\t17aa 3b2a  some subsystem
8086  Intel Corporation
\t1681  Not this one
`;

/** A fake /sys + /dev tree shaped like an amdgpu Radeon 680M host. */
function fakeAmdHost(opts: { devDri?: boolean } = {}): GpuPaths {
  const root = tempDir('msb-gpu-');
  const sys = path.join(root, 'sys');
  const dev = path.join(root, 'dev');
  const pciDev = path.join(sys, 'devices', 'pci0000:00', '0000:e5:00.0');
  write(path.join(pciDev, 'vendor'), '0x1002\n');
  write(path.join(pciDev, 'device'), '0x1681\n');
  write(path.join(pciDev, 'gpu_busy_percent'), '37\n');
  write(path.join(pciDev, 'mem_info_vram_used'), String(256 * 1024 ** 2));
  write(path.join(pciDev, 'mem_info_vram_total'), String(512 * 1024 ** 2));
  write(path.join(pciDev, 'mem_info_gtt_used'), String(1024 ** 3));
  write(path.join(pciDev, 'mem_info_gtt_total'), String(8 * 1024 ** 3));
  write(path.join(pciDev, 'pp_dpm_sclk'), '0: 200Mhz\n1: 1500Mhz *\n2: 2200Mhz\n');
  write(path.join(pciDev, 'hwmon', 'hwmon3', 'temp1_input'), '52000\n');
  write(path.join(pciDev, 'hwmon', 'hwmon3', 'power1_input'), '12345678\n');
  mkdirSync(path.join(pciDev, 'drm', 'renderD128'), { recursive: true });
  mkdirSync(path.join(sys, 'bus', 'pci', 'drivers', 'amdgpu'), { recursive: true });
  symlinkSync(path.join(sys, 'bus', 'pci', 'drivers', 'amdgpu'), path.join(pciDev, 'driver'));
  mkdirSync(path.join(sys, 'class', 'drm', 'card1'), { recursive: true });
  symlinkSync(pciDev, path.join(sys, 'class', 'drm', 'card1', 'device'));
  mkdirSync(path.join(sys, 'class', 'drm', 'card1-eDP-1'), { recursive: true });
  if (opts.devDri !== false) write(path.join(dev, 'dri', 'renderD128'), '');
  write(path.join(root, 'pci.ids'), PCI_IDS);
  return { sys, dev, proc: path.join(root, 'proc'), pciIds: [path.join(root, 'missing.ids'), path.join(root, 'pci.ids')], wslLib: path.join(root, 'wsl') };
}

/** A fake WSL2 container: no DRM card, WSL kernel, optionally /dev/dxg and /usr/lib/wsl mapped. */
function fakeWsl(opts: { dxg: boolean; libs: boolean }): GpuPaths {
  const root = tempDir('msb-wsl-');
  const paths = { sys: path.join(root, 'sys'), dev: path.join(root, 'dev'), proc: path.join(root, 'proc'), pciIds: [], wslLib: path.join(root, 'wsl') };
  write(path.join(paths.proc, 'version'), 'Linux version 6.6.87.2-microsoft-standard-WSL2 (root@buildhost) #1 SMP\n');
  mkdirSync(paths.dev, { recursive: true });
  if (opts.dxg) write(path.join(paths.dev, 'dxg'), '');
  if (opts.libs) write(path.join(paths.wslLib, 'lib', 'libd3d12.so'), '');
  return paths;
}

const FAST = { samples: 3, gapMs: 0 };

describe('GPU discovery', () => {
  it('reads an amdgpu device with utilisation, memory and sensors', async () => {
    const devices = await new GpuProbe(fakeAmdHost(), FAST).devices();
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      id: 'card1',
      vendor: 'amd',
      pciId: '1002:1681',
      name: 'Rembrandt [Radeon 680M]',
      driver: 'amdgpu',
      pciSlot: '0000:e5:00.0',
      busyPercent: 37,
      vram: { usedBytes: 256 * 1024 ** 2, totalBytes: 512 * 1024 ** 2 },
      gtt: { usedBytes: 1024 ** 3, totalBytes: 8 * 1024 ** 3 },
      temperatureC: 52,
      powerWatts: 12.3,
      clockMHz: 1500,
      clockMaxMHz: 2200,
    });
    expect(devices[0]?.renderNode).toMatch(/dev\/dri\/renderD128$/);
    expect(devices[0]?.accessible).toBe(true);
  });

  it('reports no devices and no /dev/dri on a host without a GPU', async () => {
    const root = tempDir('msb-nogpu-');
    const probe = new GpuProbe({ sys: path.join(root, 'sys'), dev: path.join(root, 'dev'), proc: path.join(root, 'proc'), pciIds: [], wslLib: path.join(root, 'wsl') });
    expect(await probe.devices()).toEqual([]);
    expect(await probe.devDriPresent()).toBe(false);
  });

  it('marks the render node unusable when /dev/dri is not mapped (container without devices:)', async () => {
    const paths = fakeAmdHost({ devDri: false });
    const probe = new GpuProbe(paths, FAST);
    const [d] = await probe.devices();
    expect(d?.accessible).toBe(false);
    expect(await probe.devDriPresent()).toBe(false);
  });

  it('falls back to a vendor label when pci.ids is not installed', async () => {
    const paths = fakeAmdHost();
    const [d] = await new GpuProbe({ ...paths, pciIds: [] }, FAST).devices();
    expect(d?.name).toBe('AMD GPU [1002:1681]');
    expect(await lookupPciName(paths.pciIds, '0x8086', '0x1681')).toBe('Not this one');
  });

  it('parses nvidia-smi CSV', () => {
    const [d] = parseNvidiaSmi('NVIDIA GeForce RTX 3060, 00000000:01:00.0, 12, 512, 12288, 45, 30.50, 1200\n');
    expect(d).toMatchObject({ vendor: 'nvidia', name: 'NVIDIA GeForce RTX 3060', busyPercent: 12, temperatureC: 45, powerWatts: 30.5, clockMHz: 1200 });
    expect(d?.vram).toEqual({ usedBytes: 512 * 1024 ** 2, totalBytes: 12288 * 1024 ** 2 });
    expect(parseNvidiaSmi('NVIDIA T4, 0:1, [N/A], 1, 2, , , ')[0]?.busyPercent).toBeNull();
  });

  it('reports the WSL2 GPU (/dev/dxg) as a device, usable only with /usr/lib/wsl mounted', async () => {
    const probe = new GpuProbe(fakeWsl({ dxg: true, libs: true }), FAST);
    expect(await probe.wsl()).toEqual({ kernel: true, dxg: true, libs: true });
    const [d] = await probe.devices();
    expect(d).toMatchObject({ id: 'dxg', driver: 'dxg', accessible: true });
    expect(d?.renderNode).toMatch(/dxg$/);
    const [noLibs] = await new GpuProbe(fakeWsl({ dxg: true, libs: false }), FAST).devices();
    expect(noLibs?.accessible).toBe(false);
    expect(await new GpuProbe(fakeWsl({ dxg: false, libs: false }), FAST).devices()).toEqual([]);
  });
});

describe('DRM fdinfo', () => {
  const amdgpu = `pos:\t0\nflags:\t02100002\nmnt_id:\t26\ndrm-driver:\tamdgpu\ndrm-pdev:\t0000:e5:00.0\ndrm-client-id:\t42\ndrm-memory-vram:\t1024 KiB\ndrm-memory-gtt:\t2048 KiB\ndrm-engine-gfx:\t5000000 ns\ndrm-engine-compute:\t100 ns\n`;

  it('parses engine time and memory', () => {
    expect(parseDrmFdinfo(amdgpu)).toEqual({ clientId: '42', engineNs: 5_000_000, memoryBytes: 3 * 1024 ** 2 });
    expect(parseDrmFdinfo('drm-driver:\ti915\ndrm-client-id:\t7\ndrm-engine-render:\t9 ns\ndrm-engine-capacity-video:\t2\ndrm-resident-system0:\t4 KiB\n')).toEqual({
      clientId: '7',
      engineNs: 9,
      memoryBytes: 4096,
    });
    expect(parseDrmFdinfo('pos:\t0\nflags:\t02\n')).toBeNull();
  });

  it('sums distinct clients across a process tree and counts a dup once', async () => {
    const proc = path.join(tempDir('msb-proc-'), 'proc');
    const fd = (pid: number, n: number, target: string, info: string) => {
      mkdirSync(path.join(proc, String(pid), 'fd'), { recursive: true });
      symlinkSync(target, path.join(proc, String(pid), 'fd', String(n)));
      write(path.join(proc, String(pid), 'fdinfo', String(n)), info);
    };
    fd(10, 3, '/dev/null', 'pos:\t0\n');
    fd(11, 20, '/dev/dri/renderD128', amdgpu);
    fd(11, 21, '/dev/dri/renderD128', amdgpu); // dup of client 42
    fd(12, 5, '/dev/dri/renderD128', amdgpu.replace('client-id:\t42', 'client-id:\t43').replace('5000000', '1000000'));
    expect(await readDrmUsage([10, 11, 12, 99], proc)).toEqual({ deviceOpen: true, dxgOpen: false, engineNs: 6_000_000, memoryBytes: 6 * 1024 ** 2 });
    fd(13, 7, '/dev/dxg', 'pos:\t0\n');
    expect(await readDrmUsage([13], proc)).toEqual({ deviceOpen: false, dxgOpen: true, engineNs: 0, memoryBytes: 0 });
    expect(await readDrmUsage([10], proc)).toEqual({ deviceOpen: false, dxgOpen: false, engineNs: 0, memoryBytes: 0 });
  });
});

describe('ResourceMonitor GPU status', () => {
  const manager = (running: string[]) =>
    ({ list: () => [], runningIds: () => running, sessionPids: () => [], setResources: () => undefined, refreshTitle: async () => undefined }) as unknown as SessionManager;
  const logger = createLogger('silent');
  let hash = '';
  beforeAll(async () => {
    hash = await hashPassword('test-password-123', { N: 1024 });
  });

  it('hints at mapping /dev/dri when the GPU is only visible in /sys', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'auto' });
    const m = new ResourceMonitor(config, manager([]), logger, new GpuProbe(fakeAmdHost({ devDri: false }), FAST));
    const { gpu } = await m.sample();
    expect(gpu.rendering).toBe('unknown');
    expect(gpu.devDri).toBe(false);
    expect(gpu.hints.join('\n')).toMatch(/\/dev\/dri is missing/);
  });

  it('suggests WEBGL_MODE=gpu when a usable GPU is present', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'auto' });
    const { gpu } = await new ResourceMonitor(config, manager([]), logger, new GpuProbe(fakeAmdHost(), FAST)).sample();
    expect(gpu.devices[0]?.accessible).toBe(true);
    expect(gpu.hints.join('\n')).toMatch(/Set WEBGL_MODE=gpu/);
  });

  it('warns when WEBGL_MODE=gpu but running sessions render on the CPU', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'gpu', CHROMIUM_EXTRA_ARGS: '--use-angle=gl-egl' });
    const res = await new ResourceMonitor(config, manager(['A']), logger, new GpuProbe(fakeAmdHost(), FAST)).sample();
    expect(res.gpu.rendering).toBe('software');
    expect(res.gpu.hints).toEqual([]);
    expect(res.warnings.join('\n')).toMatch(/WEBGL_MODE=gpu but no running session renders on the GPU/);
  });

  it('on WSL2 without /dev/dxg, hints at mapping it and /usr/lib/wsl', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'auto' });
    const { gpu } = await new ResourceMonitor(config, manager([]), logger, new GpuProbe(fakeWsl({ dxg: false, libs: false }), FAST)).sample();
    expect(gpu.devices).toEqual([]);
    expect(gpu.hints.join('\n')).toMatch(/WSL2.*\/dev\/dxg.*\/usr\/lib\/wsl/);
  });

  it('on WSL2 with /dev/dxg but no libraries, hints at the /usr/lib/wsl mount', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'gpu', CHROMIUM_EXTRA_ARGS: '--use-angle=gl-egl' });
    const { gpu } = await new ResourceMonitor(config, manager([]), logger, new GpuProbe(fakeWsl({ dxg: true, libs: false }), FAST)).sample();
    expect(gpu.hints.join('\n')).toMatch(/libd3d12\.so is missing/);
  });

  it('on WSL2 with the GPU mapped, suggests WEBGL_MODE=gpu', async () => {
    const config = testConfig(hash, { WEBGL_MODE: 'swiftshader' });
    const { gpu } = await new ResourceMonitor(config, manager([]), logger, new GpuProbe(fakeWsl({ dxg: true, libs: true }), FAST)).sample();
    expect(gpu.devices[0]?.accessible).toBe(true);
    expect(gpu.hints.join('\n')).toMatch(/Set WEBGL_MODE=gpu/);
  });
});
