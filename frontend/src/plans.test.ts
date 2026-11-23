import { describe, expect, it } from 'vitest';
import { planSpec, remaining } from './plans';

describe('plans helpers', () => {
  it('formats a plan spec', () => {
    expect(planSpec({ id: 'high', name: 'High', tier: 'high', cpuCores: 2, memoryMb: 2048, gpu: 'required', width: 1600, height: 900, fps: 30, guaranteed: true, trial: false })).toBe(
      '2 core · 2 GB · GPU dijamin · 1600×900 · 30 fps',
    );
    expect(planSpec({ id: 'm', name: 'M', tier: 'medium', cpuCores: 3, memoryMb: 1536, gpu: 'preferred', width: 1280, height: 720, fps: 30, guaranteed: true, trial: false })).toContain('1.5 GB · GPU bila tersedia');
  });

  it('formats remaining time', () => {
    const now = Date.parse('2026-11-23T00:00:00Z');
    expect(remaining('2026-11-26T01:00:00Z', now)).toBe('3 hari lagi');
    expect(remaining('2026-11-23T05:30:00Z', now)).toBe('5 jam lagi');
    expect(remaining('2026-11-23T00:10:00Z', now)).toBe('10 menit lagi');
    expect(remaining('2026-11-22T00:00:00Z', now)).toBe('Habis');
  });
});
