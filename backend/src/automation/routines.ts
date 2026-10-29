import type { Page } from 'playwright';
import type { AutomationResult } from '@seal-msb/shared';
import { safeUrl } from '../util/redact.js';

/**
 * Approved *diagnostic* routines only. Each runs in a throwaway tab of the
 * session's own profile and never touches the operator's game tab, game
 * input, accounts, CAPTCHAs or anti-cheat. Gameplay automation is out of
 * scope by policy (see docs/security.md, "Automation policy").
 */
export interface RoutineContext {
  newPage(): Promise<Page>;
  startUrl: string;
  navigationTimeoutMs: number;
}

export interface Routine {
  name: string;
  description: string;
  run(ctx: RoutineContext): Promise<Record<string, unknown>>;
}

async function withTab<T>(ctx: RoutineContext, fn: (page: Page) => Promise<T>): Promise<T> {
  const page = await ctx.newPage();
  try {
    return await fn(page);
  } finally {
    await page.close().catch(() => undefined);
  }
}

export const ROUTINES: Routine[] = [
  {
    name: 'page-availability',
    description: 'Open the start URL in a temporary tab and record HTTP status and load timing.',
    run: (ctx) =>
      withTab(ctx, async (page) => {
        const t0 = Date.now();
        const response = await page.goto(ctx.startUrl, { timeout: ctx.navigationTimeoutMs, waitUntil: 'load' });
        const loadMs = Date.now() - t0;
        const timing = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
          return nav ? { domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd), loadEventMs: Math.round(nav.loadEventEnd), transferBytes: nav.transferSize } : null;
        });
        return { url: safeUrl(page.url()), status: response?.status() ?? null, ok: response?.ok() ?? false, loadMs, timing };
      }),
  },
  {
    name: 'webgl-check',
    description: 'Report whether WebGL/WebGL2 contexts can be created and which renderer is used.',
    run: (ctx) =>
      withTab(ctx, async (page) => {
        await page.goto('about:blank');
        return page.evaluate(() => {
          const probe = (kind: 'webgl' | 'webgl2') => {
            const canvas = document.createElement('canvas');
            const gl = canvas.getContext(kind) as WebGLRenderingContext | null;
            if (!gl) return { available: false };
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            return {
              available: true,
              vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
              renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
              maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
            };
          };
          return { webgl: probe('webgl'), webgl2: probe('webgl2'), hardwareConcurrency: navigator.hardwareConcurrency };
        });
      }),
  },
  {
    name: 'storage-probe',
    description: 'Count cookies and localStorage keys for the start origin (names and values are never returned).',
    run: (ctx) =>
      withTab(ctx, async (page) => {
        await page.goto(ctx.startUrl, { timeout: ctx.navigationTimeoutMs, waitUntil: 'domcontentloaded' });
        const cookies = await page.context().cookies(ctx.startUrl);
        const localStorageKeys = await page.evaluate(() => localStorage.length);
        return { origin: new URL(ctx.startUrl).origin, cookieCount: cookies.length, localStorageKeys };
      }),
  },
];

export async function runRoutine(routine: Routine, ctx: RoutineContext): Promise<AutomationResult> {
  const startedAt = new Date();
  try {
    const details = await routine.run(ctx);
    return { routine: routine.name, ok: true, startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), details };
  } catch (err) {
    return {
      routine: routine.name,
      ok: false,
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      details: { error: (err as Error).message.split('\n')[0] },
    };
  }
}
