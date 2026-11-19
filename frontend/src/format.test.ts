import { describe, expect, it } from 'vitest';
import type { GpuDevice } from '@seal-msb/shared';
import { formatBytes, formatBytesPair, formatDuration, formatPercent, formatRelative, gpuRenderingLabel, primaryGpu, sessionInitials } from './format';

describe('format helpers', () => {
  it('summarises GPU rendering', () => {
    expect(gpuRenderingLabel({ rendering: 'hardware', webglMode: 'gpu' })).toBe('WebGL hardware');
    expect(gpuRenderingLabel({ rendering: 'software', webglMode: 'gpu' })).toBe('WebGL software (fallback)');
    expect(gpuRenderingLabel({ rendering: 'software', webglMode: 'auto' })).toBe('WebGL software (SwiftShader)');
    expect(gpuRenderingLabel({ rendering: 'unknown', webglMode: 'auto' })).toMatch(/belum diketahui/);
    const dev = (id: string, accessible: boolean) => ({ id, accessible }) as GpuDevice;
    expect(primaryGpu({ devices: [] })).toBeNull();
    expect(primaryGpu({ devices: [dev('card0', false), dev('card1', true)] })?.id).toBe('card1');
    expect(primaryGpu({ devices: [dev('card0', false)] })?.id).toBe('card0');
  });

  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(812 * 1024 * 1024)).toBe('812 MB');
    expect(formatBytesPair(6.1 * 1024 ** 3, 7.7 * 1024 ** 3)).toBe('6,1 / 7,7 GB');
    expect(formatPercent(38.24, 1)).toBe('38,2%');
    expect(formatBytes(null)).toBe('–');
  });
  it('formats durations', () => {
    expect(formatDuration(5)).toBe('5d');
    expect(formatDuration(125)).toBe('2m 05d');
    expect(formatDuration(3 * 3600 + 12 * 60)).toBe('3j 12m');
    expect(formatDuration(2 * 86400 + 3600)).toBe('2h 1j');
  });
  it('formats relative times', () => {
    const now = Date.parse('2026-01-01T00:10:00Z');
    expect(formatRelative('2026-01-01T00:09:58Z', now)).toBe('baru saja');
    expect(formatRelative('2026-01-01T00:00:00Z', now)).toBe('10 menit lalu');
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
