// Browser/game compatibility probe. Starts a throwaway Xvfb + Chromium exactly like a
// session does (separate temporary profile), opens GAME_URL and reports reachability,
// load time, WebGL support and a screenshot. It does not log in or interact with the game.
//
//   standalone: sudo -u sealmsb env $(sudo cat /etc/seal-msb/seal-msb.env | xargs) \
//                 PLAYWRIGHT_BROWSERS_PATH=/opt/seal-msb/ms-playwright node scripts/browser-check.mjs
//   container:  docker compose exec seal-msb node scripts/browser-check.mjs
//   any:        node scripts/browser-check.mjs [URL] [--out /tmp/msb-check.png]
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => import(pathToFileURL(path.join(root, p)).href);
const { XvfbDisplayDriver } = await load('backend/dist/display/xvfbDisplay.js');
const { PlaywrightBrowserDriver } = await load('backend/dist/browser/playwrightBrowser.js');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : path.join(os.tmpdir(), 'msb-browser-check.png');
const url = args.find((a, i) => !a.startsWith('--') && i !== outIdx + 1) ?? process.env.GAME_URL ?? 'https://seal-miriel.my.id/';
const tmp = mkdtempSync(path.join(os.tmpdir(), 'msb-check-'));
const bool = (v, d) => (v === undefined || v === '' ? d : ['true', '1', 'yes'].includes(v));
const logs = [];

const display = await new XvfbDisplayDriver({
  xvfbPath: process.env.XVFB_PATH ?? 'Xvfb',
  x11vncPath: process.env.X11VNC_PATH ?? 'x11vnc',
  xauthPath: process.env.XAUTH_PATH ?? 'xauth',
  windowManager: process.env.WINDOW_MANAGER ?? 'none',
}).start(
  { sessionId: 'check', displayNumber: 99 + Math.floor(Math.random() * 50) + 200, width: 1280, height: 720, depth: 24, runtimeDir: path.join(tmp, 'r'), timeoutMs: 15000 },
  { onFatalExit: (m) => logs.push(`fatal: ${m}`), onLog: (l, m) => logs.push(`${l}: ${m}`) },
);
let browser;
const result = { url, ok: false };
try {
  browser = await new PlaywrightBrowserDriver({
    sandbox: bool(process.env.CHROMIUM_SANDBOX, true),
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    extraArgs: (process.env.CHROMIUM_EXTRA_ARGS ?? '').split(/\s+/).filter(Boolean),
    webglMode: process.env.WEBGL_MODE ?? 'auto',
    startTimeoutMs: 30000,
    navigationTimeoutMs: 45000,
    shutdownTimeoutMs: 10000,
  }).launch(
    { sessionId: 'check', profileDir: path.join(tmp, 'profile'), startUrl: 'about:blank', env: display.env, width: 1280, height: 720, startTimeoutMs: 30000, navigationTimeoutMs: 45000 },
    { onUnexpectedClose: (m) => logs.push(`closed: ${m}`), onNavigate: () => undefined, onLog: (l, m) => logs.push(`${l}: ${m}`) },
  );
  const page = await browser.newPage();
  const webgl = await page.evaluate(() => {
    const probe = (k) => {
      const gl = document.createElement('canvas').getContext(k);
      if (!gl) return null;
      const e = gl.getExtension('WEBGL_debug_renderer_info');
      return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    };
    return { webgl1: probe('webgl'), webgl2: probe('webgl2') };
  });
  result.webgl = webgl;
  const t0 = Date.now();
  const res = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  result.loadMs = Date.now() - t0;
  result.status = res?.status() ?? null;
  result.finalUrl = new URL(page.url()).origin + new URL(page.url()).pathname;
  result.title = await page.title();
  await page.waitForTimeout(5000);
  result.canvasCount = await page.evaluate(() => document.querySelectorAll('canvas').length);
  await page.screenshot({ path: out });
  result.screenshot = out;
  result.ok = !!res && res.ok();
} catch (err) {
  result.error = String(err.message).split('\n')[0];
} finally {
  await browser?.close(10000).catch(() => undefined);
  await display.stop().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}
result.log = logs;
console.log(JSON.stringify(result, null, 2));
if (!result.webgl?.webgl1) console.error('WebGL is NOT available: see docs/troubleshooting.md#webgl');
process.exit(result.ok ? 0 : 1);
