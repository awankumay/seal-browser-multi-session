import { describe, expect, it } from 'vitest';
import type { GpuDevice } from '@seal-msb/shared';
import { formatBytes, formatDuration, formatRelative, gpuRenderingLabel, keysymForChar, primaryGpu, sessionInitials } from './format';

describe('format helpers', () => {
  it('summarises GPU rendering', () => {
    expect(gpuRenderingLabel({ rendering: 'hardware', webglMode: 'gpu' })).toBe('GPU (hardware)');
    expect(gpuRenderingLabel({ rendering: 'software', webglMode: 'gpu' })).toBe('CPU (software fallback)');
    expect(gpuRenderingLabel({ rendering: 'software', webglMode: 'auto' })).toBe('CPU (software, SwiftShader)');
    expect(gpuRenderingLabel({ rendering: 'unknown', webglMode: 'auto' })).toMatch(/Unknown/);
    const dev = (id: string, accessible: boolean) => ({ id, accessible }) as GpuDevice;
    expect(primaryGpu({ devices: [] })).toBeNull();
    expect(primaryGpu({ devices: [dev('card0', false), dev('card1', true)] })?.id).toBe('card1');
    expect(primaryGpu({ devices: [dev('card0', false)] })?.id).toBe('card0');
  });

  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(512 * 1024 * 1024)).toBe('512 MiB');
    expect(formatBytes(null)).toBe('–');
  });
  it('formats durations', () => {
    expect(formatDuration(5)).toBe('5s');
    expect(formatDuration(125)).toBe('2m 5s');
    expect(formatDuration(3 * 3600 + 120)).toBe('3h 2m');
    expect(formatDuration(2 * 86400 + 3600)).toBe('2d 1h');
  });
  it('formats relative times', () => {
    const now = Date.parse('2026-01-01T00:10:00Z');
    expect(formatRelative('2026-01-01T00:09:58Z', now)).toBe('just now');
    expect(formatRelative('2026-01-01T00:00:00Z', now)).toBe('10m 0s ago');
  });
  it('maps characters to X11 keysyms', () => {
    expect(keysymForChar('a')).toBe(0x61);
    expect(keysymForChar('é')).toBe(0xe9);
    expect(keysymForChar('\n')).toBe(0xff0d);
    expect(keysymForChar('€')).toBe(0x01000000 + 0x20ac);
    expect(keysymForChar('\u0001')).toBeNull();
  });

  it('derives short session badges from IDs', () => {
    expect(sessionInitials('BocahEdan')).toBe('BE');
    expect(sessionInitials('BocahHeal')).toBe('BH');
    expect(sessionInitials('bocah_edan')).toBe('BE');
    expect(sessionInitials('bot-2')).toBe('B2');
    expect(sessionInitials('MainAltBackupFarm')).toBe('MAB');
    expect(sessionInitials('A')).toBe('A');
    expect(sessionInitials('main')).toBe('MA');
  });
});
