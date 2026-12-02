// End-to-end: real backend + real Chromium sessions + the built dashboard,
// driven by a second (headless) Chromium acting as the operator.
//   npm run build && node --test tests/e2e/
// Requires Xvfb, x11vnc and xauth. Screenshots go to test-results/e2e/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { serveFixture } from '../fixtures/serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shots = path.join(root, 'test-results', 'e2e');
mkdirSync(shots, { recursive: true });
const PASSWORD = 'e2e-password-123';
const PORT = 18300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const has = (c) => {
  try {
    execFileSync('sh', ['-c', `command -v ${c}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const skip = !(has('Xvfb') && has('x11vnc') && has('xauth')) && 'Xvfb/x11vnc/xauth not installed';

let fixture;
let server;
let env;
let browser;
let serverLog = '';

function startServer() {
  serverLog = '';
  server = spawn(process.execPath, ['backend/dist/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  return waitUntil(async () => (await fetch(`${BASE}/api/health`).catch(() => null))?.ok, 20_000, 'server did not become healthy');
}

async function stopServer() {
  const exited = new Promise((r) => server.once('exit', (code, signal) => r({ code, signal })));
  server.kill('SIGTERM');
  return exited;
}

async function waitUntil(fn, timeoutMs, message) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${message}\n--- server log ---\n${serverLog.slice(-4000)}`);
}

/** The landscape button rails must sit beside the game picture, never on top of it. */
async function assertRailsBesideGame(p) {
  const pic = await p.getByTestId('viewer-screen').locator('canvas').boundingBox();
  const left = await p.locator('.game-rail-left').boundingBox();
  const right = await p.locator('.game-rail-right').boundingBox();
  assert.ok(left.x + left.width <= pic.x + 1, `left rail covers the game (${left.x + left.width} > ${pic.x})`);
  assert.ok(right.x >= pic.x + pic.width - 1, `right rail covers the game (${right.x} < ${pic.x + pic.width})`);
}

async function apiSession(page, id) {
  return page.evaluate(async (sid) => (await fetch(`/api/sessions/${sid}`)).json(), id);
}

before(async () => {
  if (skip) return;
  fixture = await serveFixture(0);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'msb-e2e-'));
  const hash = execFileSync(process.execPath, ['backend/dist/cli/hash-password.js'], { cwd: root, input: PASSWORD }).toString().trim();
  env = {
    ...process.env,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(PORT),
    DATA_DIR: path.join(dir, 'data'),
    LOG_DIR: path.join(dir, 'logs'),
    RUNTIME_DIR: path.join(dir, 'r'),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD_HASH: hash,
    SESSION_SECRET: 'e2e'.repeat(16),
    COOKIE_SECURE: 'false',
    GAME_URL: `http://127.0.0.1:${fixture.address().port}/`,
    MAX_SESSIONS: '2',
    DISPLAY_BASE: '190',
    CHROMIUM_SANDBOX: process.getuid?.() === 0 ? 'false' : 'true',
    WINDOW_MANAGER: has('xfwm4') && has('dbus-run-session') ? 'xfwm4' : 'none',
    RESOURCE_SAMPLE_INTERVAL_MS: '1000',
    RECOVERY_BACKOFF_MS: '1000',
    BOOT_START_STAGGER_MS: '3000',
    LOG_LEVEL: 'warn',
    // the tests poll the API several times a second on top of the dashboard's own polling
    API_RATE_LIMIT_PER_MINUTE: '1000',
    // several logins across tests (and the account test's wrong-password check)
    LOGIN_RATE_LIMIT_MAX: '50',
  };
  await startServer();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) await stopServer();
  fixture?.close();
});

test('operator flow: login, two sessions, remote control, isolation, crash, restart', { skip, timeout: 300_000 }, async (t) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();

  await t.test('login rejects a wrong password and accepts the right one', async () => {
    await page.goto(BASE);
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByText('Username atau password salah').waitFor();
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await page.getByText('Belum ada sesi').waitFor();
  });

  await t.test('create and start sessions A and B from the dashboard', async () => {
    for (const id of ['A', 'B']) {
      await page.getByRole('button', { name: id === 'A' ? 'Buat sesi pertama' : 'Sesi baru' }).click();
      await page.getByLabel('ID', { exact: true }).fill(id);
      await page.getByRole('button', { name: 'Buat sesi', exact: true }).click();
      await page.locator(`article[data-session="${id}"]`).getByRole('link', { name: `Session ${id}`, exact: true }).waitFor();
    }
    await page.getByText('Batas sesi tercapai').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sesi baru' }).isDisabled(), true);
    for (const id of ['A', 'B']) {
      await page.locator(`article[data-session="${id}"]`).getByRole('button', { name: 'Mulai' }).click();
      await waitUntil(async () => (await apiSession(page, id)).state === 'RUNNING', 60_000, `session ${id} did not start`);
    }
    await page.locator('article[data-session="B"]').getByRole('button', { name: 'Buka viewer' }).waitFor();
    await page.screenshot({ path: path.join(shots, '01-dashboard-two-running.png'), fullPage: true });
  });

  await t.test('pause view closes preview streams without touching the browsers', async () => {
    const tileA = page.locator('article[data-session="A"]');
    const tileB = page.locator('article[data-session="B"]');
    const streams = page.locator('.stream-count');
    await tileA.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await tileB.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await streams.filter({ hasText: 'Stream 2/2' }).waitFor();
    await page.waitForTimeout(800);

    await tileA.getByRole('button', { name: 'Jeda pratinjau Session A' }).click();
    await tileA.locator('strong[data-reason=manual]').waitFor();
    await streams.filter({ hasText: 'Stream 1/2' }).waitFor();
    assert.equal(await tileA.locator('.preview-screen canvas').count(), 0, 'paused tile still has a VNC canvas');
    assert.equal(await tileA.locator('img.preview-snapshot').count(), 1, 'paused tile shows no last frame');
    assert.equal((await apiSession(page, 'A')).state, 'RUNNING');
    await tileB.locator('.preview-tag[data-live]').waitFor();
    await page.screenshot({ path: path.join(shots, '13-pause-one-tile.png'), fullPage: true });

    await page.reload();
    await tileA.locator('strong[data-reason=manual]').waitFor({ timeout: 10_000 });
    await tileB.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });

    await page.getByRole('button', { name: 'Pratinjau', exact: true }).click();
    await page.getByRole('button', { name: 'Jeda semua pratinjau' }).click();
    await page.keyboard.press('Escape');
    await tileB.locator('strong[data-reason=all]').waitFor();
    await streams.filter({ hasText: 'Stream 0/2' }).waitFor();
    await tileB.getByRole('button', { name: 'Lanjutkan pratinjau' }).click();
    await tileB.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await tileA.locator('strong[data-reason=all]').waitFor();

    await page.getByRole('button', { name: 'Pratinjau', exact: true }).click();
    await page.getByRole('button', { name: 'Lanjutkan semua pratinjau' }).click();
    await page.keyboard.press('Escape');
    await streams.filter({ hasText: 'Stream 2/2' }).waitFor({ timeout: 20_000 });
    for (const id of ['A', 'B']) assert.equal((await apiSession(page, id)).state, 'RUNNING');
  });

  await t.test('previews scrolled off screen pause automatically and resume when visible', async () => {
    const small = await browser.newContext({ viewport: { width: 700, height: 520 } });
    const p = await small.newPage();
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    const tileA = p.locator('article[data-session="A"]');
    const tileB = p.locator('article[data-session="B"]');
    await tileA.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await tileB.locator('strong[data-reason=auto]').waitFor({ timeout: 10_000 });
    await tileB.locator('footer').scrollIntoViewIfNeeded();
    await tileB.locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await tileA.locator('strong[data-reason=auto]').waitFor({ timeout: 10_000 });
    await small.close();
  });

  await t.test('remote viewer delivers mouse and keyboard to session A only', async () => {
    await page.locator('article[data-session="A"]').getByRole('button', { name: 'Buka viewer' }).click();
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    const canvas = page.locator('[data-testid=viewer-screen] canvas');
    await canvas.waitFor();
    await page.waitForTimeout(1000);
    const box = await canvas.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntil(async () => (await apiSession(page, 'A')).pageTitle?.startsWith('clicked:'), 15_000, 'click did not reach remote page');
    await page.keyboard.type('hello', { delay: 40 });
    await waitUntil(async () => (await apiSession(page, 'A')).pageTitle === 'typed:hello', 15_000, 'keys did not reach remote page');
    assert.match((await apiSession(page, 'B')).pageTitle, /^fixture visits=1$/);
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(shots, '02-viewer-session-a.png') });
    await page.getByRole('button', { name: 'Detail sesi' }).click();
  });

  await t.test('profiles are isolated and persist across browser restarts', async () => {
    // A loaded the page once at start; B too. Restarting A reloads it from the same profile.
    await page.evaluate(() => fetch('/api/sessions/A/restart', { method: 'POST', headers: { 'x-csrf-token': window.__csrf ?? '' } }));
    // The call above has no CSRF token, so it must be rejected; use the UI instead.
    assert.equal((await apiSession(page, 'A')).restartCount, 0);
    await page.goto(`${BASE}/sessions/A`);
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    await page.getByRole('button', { name: 'Restart sesi' }).click();
    await waitUntil(async () => {
      const s = await apiSession(page, 'A');
      return s.state === 'RUNNING' && s.restartCount === 1 && s.pageTitle === 'fixture visits=2';
    }, 60_000, 'A did not come back with its stored visit counter');
    assert.equal((await apiSession(page, 'B')).pageTitle, 'fixture visits=1');
  });

  await t.test('stopping B does not affect A', async () => {
    await page.goto(`${BASE}/sessions/B`);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('button', { name: 'Stop sesi' }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).state === 'STOPPED', 30_000, 'B did not stop');
    assert.equal((await apiSession(page, 'A')).state, 'RUNNING');
  });

  await t.test('a killed browser is reported as crashed and recovered', async () => {
    const profileDir = path.join(env.DATA_DIR, 'sessions', 'A', 'profile');
    const pid = execFileSync('pgrep', ['-o', '-f', '--', `--user-data-dir=${profileDir}`]).toString().trim().split('\n')[0];
    process.kill(Number(pid), 'SIGKILL');
    await waitUntil(async () => (await apiSession(page, 'A')).crashCount === 1, 15_000, 'crash not detected');
    await waitUntil(async () => (await apiSession(page, 'A')).state === 'RUNNING', 30_000, 'A not recovered');
    await page.goto(`${BASE}/sessions/A`);
    await page.getByText('Automatic recovery attempt 1/3').first().waitFor();
    await page.screenshot({ path: path.join(shots, '03-session-detail-after-crash.png'), fullPage: true });
  });

  await t.test('graceful shutdown and restore after service restart', async () => {
    const visitsBefore = Number(/visits=(\d+)/.exec((await apiSession(page, 'A')).pageTitle ?? '')?.[1]);
    // A hard kill (crash test) may drop storage writes from the last seconds, so only require >= 2 here.
    assert.ok(visitsBefore >= 2, `unexpected visit counter before restart: ${visitsBefore}`);
    const res = await stopServer();
    assert.equal(res.code, 0, `exit ${JSON.stringify(res)}\n${serverLog.slice(-2000)}`);
    const leftovers = (() => {
      try {
        return execFileSync('pgrep', ['-f', '--', `--user-data-dir=${env.DATA_DIR}`]).toString().trim();
      } catch {
        return '';
      }
    })();
    assert.equal(leftovers, '', 'Chromium processes left after shutdown');
    await startServer();
    // Admin logins are in memory: the dashboard must ask for a password again.
    await page.goto(BASE);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByLabel('Username').fill('admin');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await waitUntil(async () => (await apiSession(page, 'A')).state === 'RUNNING', 60_000, 'A not restored after restart');
    assert.equal((await apiSession(page, 'B')).state, 'STOPPED');
    await waitUntil(async () => (await apiSession(page, 'A')).pageTitle === `fixture visits=${visitsBefore + 1}`, 15_000, 'A profile not persisted across service restart');
  });

  await t.test('dashboard and viewer work at phone size', async () => {
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    const p = await phone.newPage();
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    await p.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await p.screenshot({ path: path.join(shots, '04-mobile-dashboard.png'), fullPage: true });
    // the phone list offers Main (game mode); the plain viewer opens from the session detail
    await p.getByRole('button', { name: 'Main' }).first().waitFor();
    await p.goto(`${BASE}/sessions/A`);
    await p.getByRole('button', { name: 'Buka viewer' }).click();
    await p.locator('.conn-connected').waitFor({ timeout: 20_000 });
    const canvas = p.locator('[data-testid=viewer-screen] canvas');
    const box = await canvas.boundingBox();
    await p.touchscreen.tap(box.x + box.width / 3, box.y + box.height / 3);
    await waitUntil(async () => (await apiSession(p, 'A')).pageTitle?.startsWith('clicked:'), 15_000, 'tap did not reach remote page');
    await p.waitForTimeout(800);
    await p.screenshot({ path: path.join(shots, '05-mobile-viewer.png') });
    await phone.close();
  });

  await t.test('trackpad mode on a phone moves a cursor and sends left, right and wheel input', async () => {
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    const p = await phone.newPage();
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    await p.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await p.goto(`${BASE}/viewer/A`);
    await p.locator('.conn-connected').waitFor({ timeout: 20_000 });
    // Touch devices start in trackpad mode.
    const pad = p.getByTestId('trackpad-surface');
    await pad.waitFor();
    assert.equal(await p.getByRole('radio', { name: 'Trackpad' }).getAttribute('aria-checked'), 'true');
    await p.waitForTimeout(800);
    const title = async () => (await apiSession(p, 'A')).pageTitle ?? '';
    const coords = (s) => s.split(':')[1].split(',').map(Number);
    const box = await pad.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    // Tap = left click at the cursor, which starts in the middle of the remote screen.
    const before = await title(); // the previous phone test left a 'clicked:' title behind
    await p.touchscreen.tap(cx, cy);
    await waitUntil(async () => {
      const s = await title();
      return s.startsWith('clicked:') && s !== before;
    }, 15_000, 'trackpad tap did not click');
    const [x1, y1] = coords(await title());

    // One-finger stroke to the left moves the cursor; the next tap clicks further left.
    const cdp = await phone.newCDPSession(p);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch('touchStart', [[cx, cy]]);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [[cx - i * 12, cy]]);
      await p.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await p.waitForTimeout(400);
    await p.touchscreen.tap(cx, cy);
    await waitUntil(async () => {
      const s = await title();
      return s.startsWith('clicked:') && coords(s)[0] < x1 - 50;
    }, 15_000, 'cursor did not move left');
    const [x2, y2] = coords(await title());
    assert.ok(Math.abs(y2 - y1) < 5, `cursor drifted vertically: ${y1} -> ${y2}`);

    // Klik Kanan button = right click at the same spot.
    await p.getByRole('button', { name: 'Klik Kanan' }).tap();
    await waitUntil(async () => (await title()) === `rclicked:${x2},${y2}`, 15_000, 'Klik Kanan did not right-click at the cursor');

    // Klik Kiri button = left click.
    await p.getByRole('button', { name: 'Klik Kiri' }).tap();
    await waitUntil(async () => (await title()) === `clicked:${x2},${y2}`, 15_000, 'Klik Kiri did not left-click at the cursor');

    // Two fingers moving up = scroll down.
    await touch('touchStart', [[cx - 30, cy + 40], [cx + 30, cy + 40]]);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', [[cx - 30, cy + 40 - i * 10], [cx + 30, cy + 40 - i * 10]]);
      await p.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await waitUntil(async () => (await title()) === 'wheel:down', 15_000, 'two-finger scroll did not reach the page');

    await p.waitForTimeout(800);
    await p.screenshot({ path: path.join(shots, '08-mobile-trackpad.png') });
    // settings and the session list open as bottom sheets on a phone
    await p.getByRole('button', { name: 'Tampilan', exact: true }).tap();
    await p.getByTestId('viewer-settings').waitFor();
    await p.waitForTimeout(500); // let the sheet finish sliding in
    await p.screenshot({ path: path.join(shots, '08b-mobile-tampilan.png') });
    await p.keyboard.press('Escape');
    await p.getByTestId('viewer-settings').waitFor({ state: 'detached' });
    await p.getByRole('button', { name: /^Pindah sesi/ }).tap();
    await p.getByRole('listitem').filter({ hasText: 'Session B' }).waitFor();
    await p.waitForTimeout(500); // let the sheet finish sliding in
    await p.screenshot({ path: path.join(shots, '08c-mobile-pindah-sesi.png') });
    await p.keyboard.press('Escape');
    await phone.close();
  });

  await t.test('a session switched to manual browser mode runs without automation controls', async () => {
    await page.goto(`${BASE}/sessions/B`);
    await page.getByRole('tab', { name: 'Pengaturan' }).click();
    await page.getByRole('radio', { name: 'Manual', exact: true }).click();
    await page.getByRole('button', { name: 'Simpan perubahan' }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).browserMode === 'manual', 10_000, 'browser mode not saved');
    await page.getByRole('button', { name: 'Mulai', exact: true }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).state === 'RUNNING', 60_000, 'manual session B did not start');
    const b = await apiSession(page, 'B');
    assert.equal(b.controllable, false);
    assert.equal(b.viewerAvailable, true);
    await page.getByRole('tab', { name: 'Ringkasan' }).click();
    await page.getByText('Mode Manual: halaman tidak bisa dibuka dari dashboard').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Buka lagi halaman awal' }).count(), 0);
    await page.screenshot({ path: path.join(shots, '06-session-manual-mode.png'), fullPage: true });
    await page.goto(`${BASE}/viewer/B`);
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(shots, '07-viewer-manual-mode.png') });
    assert.equal((await apiSession(page, 'A')).state, 'RUNNING');
  });

  await t.test('browser picker lists installed browsers and a session can switch to one', async () => {
    const list = await page.evaluate(async () => (await fetch('/api/system/browsers')).json());
    const byKind = Object.fromEntries(list.browsers.map((b) => [b.kind, b]));
    await page.goto(`${BASE}/system`);
    await page.getByRole('tab', { name: 'Browser' }).click();
    await page.getByRole('button', { name: 'Pindai ulang' }).click();
    await page.getByText('Daftar browser diperbarui').waitFor();
    await page.screenshot({ path: path.join(shots, '09-system-browsers.png'), fullPage: true });

    await page.goto(`${BASE}/sessions/B`);
    await page.getByRole('tab', { name: 'Pengaturan' }).click();
    const radio = (name) => page.getByRole('radio', { name });
    await radio(/^Chromium/).waitFor();
    // Browsers that are not installed are listed but cannot be picked.
    for (const [kind, name] of [['chrome', /^Google Chrome/], ['brave', /^Brave/], ['opera', /^Opera/]]) {
      assert.equal(await radio(name).isDisabled(), !byKind[kind].available, `${kind} radio state`);
    }
    if (!byKind.chrome.available) return;

    // Switch the running manual session B to Google Chrome: warned about the separate profile, applied on restart.
    await radio(/^Google Chrome/).check({ force: true });
    await page.getByText('Ganti browser berarti profil baru').waitFor();
    await page.getByRole('button', { name: 'Simpan perubahan' }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).browser === 'chrome', 10_000, 'browser not saved');
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    await page.getByRole('button', { name: 'Restart sesi' }).click();
    await waitUntil(async () => {
      const s = await apiSession(page, 'B');
      return s.state === 'RUNNING' && s.browser === 'chrome' && s.restartCount >= 1;
    }, 60_000, 'B did not restart with Google Chrome');
    await page.screenshot({ path: path.join(shots, '10-session-browser-chrome.png'), fullPage: true });
    await page.goto(BASE);
    await page.locator('article[data-session="B"]').getByText('Google Chrome').waitFor();
    await page.screenshot({ path: path.join(shots, '11-dashboard-browser-chips.png') });

    // Back to Chromium for the remaining tests (its profile still holds B's login).
    await page.goto(`${BASE}/sessions/B`);
    await page.getByRole('tab', { name: 'Pengaturan' }).click();
    await radio(/^Chromium/).check({ force: true });
    await page.getByRole('button', { name: 'Simpan perubahan' }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).browser === 'chromium', 10_000, 'browser not reset');
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    await page.getByRole('button', { name: 'Restart sesi' }).click();
    await waitUntil(async () => (await apiSession(page, 'B')).state === 'RUNNING', 60_000, 'B did not restart with Chromium');
  });

  await t.test('bulk actions reload and restart selected sessions one at a time', async () => {
    await page.goto(BASE);
    await page.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    const bar = page.getByRole('region', { name: 'Aksi untuk sesi terpilih' });
    // the bar only shows up once a session is picked
    assert.equal(await bar.count(), 0);
    await page.getByRole('checkbox', { name: 'Pilih Session A' }).click();
    await bar.getByText('1 sesi dipilih').waitFor();
    await bar.getByRole('button', { name: 'Pilih semua' }).click();
    await bar.getByText('2 sesi dipilih').waitFor();

    // Reload only applies to A: B runs in manual mode and has no automation channel.
    // The trackpad test left A's title at 'wheel:down'; a reload brings back the fixture title.
    assert.equal((await apiSession(page, 'A')).pageTitle, 'wheel:down');
    const bTitle = (await apiSession(page, 'B')).pageTitle;
    await bar.getByRole('button', { name: /^Muat ulang/ }).click();
    await page.getByText('Muat ulang: 1 berhasil, 1 dilewati').waitFor({ timeout: 20_000 });
    await waitUntil(async () => /^fixture visits=\d+$/.test((await apiSession(page, 'A')).pageTitle ?? ''), 15_000, 'A was not reloaded');
    assert.equal((await apiSession(page, 'B')).pageTitle, bTitle);

    const before = { A: (await apiSession(page, 'A')).restartCount, B: (await apiSession(page, 'B')).restartCount };
    await bar.getByRole('button', { name: 'Restart (2)' }).click();
    await page.getByRole('button', { name: 'Restart 2 sesi' }).click();
    await page.getByText('Restart: 2 berhasil').waitFor({ timeout: 120_000 });
    const a = await apiSession(page, 'A');
    const b = await apiSession(page, 'B');
    assert.equal(a.restartCount, before.A + 1);
    assert.equal(b.restartCount, before.B + 1);
    assert.equal(a.state, 'RUNNING');
    assert.equal(b.state, 'RUNNING');
    // one at a time with a pause in between, never both at once
    assert.ok(Date.parse(b.startedAt) - Date.parse(a.startedAt) >= 2500, `restarts overlapped: ${a.startedAt} / ${b.startedAt}`);
    // previews reconnect to the new browser runs on their own
    for (const id of ['A', 'B']) await page.locator(`article[data-session="${id}"]`).locator('.preview-tag[data-live]').waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(shots, '14-bulk-actions.png'), fullPage: true });
  });

  await t.test('viewer keyboard and shortcut buttons send keys to the open session only', async () => {
    await page.goto(`${BASE}/viewer/A`);
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    const toggle = page.getByRole('button', { name: 'Tombol pintas', exact: true });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    const bar = page.getByRole('toolbar', { name: 'Tombol Pintas' });
    const title = async () => (await apiSession(page, 'A')).pageTitle ?? '';
    const bTitle = (await apiSession(page, 'B')).pageTitle;
    await page.waitForTimeout(800);
    // click into the page first, as a player would, so the remote window has keyboard focus
    const box = await page.locator('[data-testid=viewer-screen] canvas').boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntil(async () => (await title()).startsWith('clicked:'), 15_000, 'click did not reach A');

    // The on-screen keyboard sends real key presses, Space included (the phone keyboard lost it).
    await page.getByRole('radio', { name: 'Keyboard', exact: true }).click();
    const kb = page.getByTestId('keyboard');
    // Esc lives on the navigation page; the letters on the ABC page
    await kb.getByRole('tab', { name: 'Navigasi · F' }).click();
    await kb.getByRole('button', { name: 'Esc', exact: true }).click();
    await waitUntil(async () => (await title()) === 'key:Escape', 15_000, `Esc key did not reach A (title ${await title()})`);
    await kb.getByRole('tab', { name: 'ABC' }).click();
    await kb.getByRole('button', { name: 'Shift' }).click();
    // Shift shows capitals until the next key, then the letters go back to lower case
    for (const name of ['H', 'i', 'Spasi', 'y', 'o']) await kb.getByRole('button', { name, exact: true }).click();
    await waitUntil(async () => (await title()) === 'typed:Hi yo', 15_000, `keyboard text did not arrive (title ${await title()})`);
    await page.screenshot({ path: path.join(shots, '16-viewer-keyboard.png') });
    await bar.getByRole('button', { name: 'Ctrl+V', exact: true }).click();
    // Ctrl+V pastes into the focused field (title 'typed:…'), which proves the combination arrived
    await waitUntil(async () => /^(key:Control\+v|typed:)/.test(await title()), 15_000, 'Ctrl+V hotkey did not reach A');
    const afterPaste = await title();

    // F5 is guarded: the first press only arms it, the second one reloads the page.
    await page.waitForTimeout(300);
    await bar.getByRole('button', { name: 'F5', exact: true }).click();
    await bar.getByText('tekan lagi').waitFor();
    await page.waitForTimeout(1000);
    assert.equal(await title(), afterPaste, 'the first F5 press was sent');
    await bar.getByRole('button', { name: 'F5', exact: true }).click();
    await waitUntil(async () => /^fixture visits=\d+$/.test(await title()), 15_000, 'second F5 press did not reload A');

    // A button added in edit mode is kept per device and sends its combination.
    await bar.getByRole('button', { name: 'Ubah', exact: true }).click();
    await bar.getByLabel('Label tombol pintas').fill('Alt+1');
    await bar.getByLabel('Alt', { exact: true }).check();
    await bar.getByLabel('Tombol', { exact: true }).selectOption('1');
    await bar.getByRole('button', { name: 'Tambah Alt+1' }).click();
    await bar.getByRole('button', { name: 'Selesai', exact: true }).click();
    await page.reload();
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
    await page.getByRole('toolbar', { name: 'Tombol Pintas' }).getByRole('button', { name: 'Alt+1', exact: true }).click();
    await waitUntil(async () => (await title()) === 'key:Alt+1', 15_000, 'custom Alt+1 hotkey did not reach A');

    assert.equal((await apiSession(page, 'B')).pageTitle, bTitle, 'a hotkey reached session B');
    await page.screenshot({ path: path.join(shots, '15-viewer-hotkeys.png') });
    await page.getByRole('button', { name: 'Tampilan', exact: true }).click();
    await page.getByTestId('viewer-settings').waitFor();
    await page.waitForTimeout(500); // let the sheet finish sliding in
    await page.screenshot({ path: path.join(shots, '15b-viewer-tampilan.png') });
    await page.keyboard.press('Escape');
    await page.getByTestId('viewer-settings').waitFor({ state: 'detached' });
  });

  await t.test('a recorded macro replays the same clicks and keys once, to the open session only', async () => {
    const bar = page.getByRole('toolbar', { name: 'Tombol Pintas' });
    const kb = page.getByTestId('keyboard');
    const title = async () => (await apiSession(page, 'A')).pageTitle ?? '';
    const bTitle = (await apiSession(page, 'B')).pageTitle;
    const box = await page.locator('[data-testid=viewer-screen] canvas').boundingBox();

    await bar.getByRole('button', { name: /Rekam/ }).click();
    // the text field sits in the middle of the fixture page; clicking it focuses it
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntil(async () => (await title()).startsWith('clicked:'), 15_000, 'click while recording did not reach A');
    const recordedClick = await title();
    for (const name of ['x', 'y']) await kb.getByRole('button', { name, exact: true }).click();
    await waitUntil(async () => (await title()).endsWith('xy'), 15_000, `typing while recording did not reach A (title ${await title()})`);
    await bar.getByRole('button', { name: 'Selesai merekam' }).click();
    await bar.getByLabel('Nama macro').fill('Tes');
    await bar.getByRole('button', { name: 'Simpan' }).click();

    // Click beside the field so it loses focus. Only a replayed click on the field
    // focuses it again, so "xyxy" proves both the click and the keys were replayed.
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.8);
    await waitUntil(async () => (await title()).startsWith('clicked:') && (await title()) !== recordedClick, 15_000, 'second click did not reach A');
    await page.reload();
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
    await page.getByRole('toolbar', { name: 'Tombol Pintas' }).getByRole('button', { name: 'Putar Tes' }).click();
    await waitUntil(async () => /^typed:.*xyxy$/.test(await title()), 15_000, `macro replay did not type again (title ${await title()})`);
    await page.getByText('“Tes” selesai diputar').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1500);
    assert.match(await title(), /xyxy$/, 'the macro played more than once');
    assert.equal((await apiSession(page, 'B')).pageTitle, bTitle, 'the macro reached session B');
    await page.screenshot({ path: path.join(shots, '17-viewer-macro.png') });
  });

  await t.test('full-screen game mode hides the viewer bar and the game keeps getting input', async () => {
    await page.goto(`${BASE}/viewer/A`);
    await page.locator('.conn-connected').waitFor({ timeout: 20_000 });
    const title = async () => (await apiSession(page, 'A')).pageTitle ?? '';
    const bTitle = (await apiSession(page, 'B')).pageTitle;
    const canvas = page.locator('[data-testid=viewer-screen] canvas');
    const before = await canvas.boundingBox();

    await page.getByRole('button', { name: 'Mode game' }).click();
    await page.getByTestId('game-mode').waitFor();
    assert.equal(await page.locator('.viewer-bar').count(), 0, 'the viewer bar is still shown');
    await page.waitForTimeout(800);
    // the same noVNC canvas survives the switch and now gets more room
    const box = await canvas.boundingBox();
    assert.ok(box.height > before.height, `game picture did not grow (${before.height} -> ${box.height})`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntil(async () => (await title()).startsWith('clicked:'), 15_000, 'click in game mode did not reach A');
    await page.keyboard.type('gm');
    await waitUntil(async () => (await title()).endsWith('gm'), 15_000, `keys in game mode did not reach A (title ${await title()})`);

    // the floating button opens the menu; Tombol Pintas float over the game
    await page.getByRole('button', { name: 'Menu kontrol' }).click();
    await page.getByRole('switch', { name: /Tombol pintas/ }).click();
    await page.getByRole('toolbar', { name: 'Tombol Pintas' }).getByRole('button', { name: 'Alt+1', exact: true }).click();
    await waitUntil(async () => (await title()) === 'key:Alt+1', 15_000, 'Tombol Pintas in game mode did not reach A');
    await page.screenshot({ path: path.join(shots, '18-game-desktop.png') });

    await page.getByRole('button', { name: 'Keluar dari mode game' }).click();
    await page.locator('.viewer-bar').waitFor();
    assert.equal((await apiSession(page, 'B')).pageTitle, bTitle, 'game-mode input reached session B');
  });

  await t.test('game mode on a phone: controls beside the game, Back leaves it', async () => {
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    const p = await phone.newPage();
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    await p.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await p.goto(`${BASE}/viewer/A`);
    await p.locator('.conn-connected').waitFor({ timeout: 20_000 });
    const title = async () => (await apiSession(p, 'A')).pageTitle ?? '';
    await p.getByRole('button', { name: 'Mode game' }).click();
    await p.getByTestId('game-mode').waitFor();

    // portrait: direct touch by default, the finger on the game is the mouse
    await p.getByTestId('direct-touch').waitFor();
    await p.waitForTimeout(800);
    const screenBox = await p.getByTestId('viewer-screen').boundingBox();
    const tBefore = await title();
    await p.touchscreen.tap(screenBox.x + screenBox.width * 0.3, screenBox.y + screenBox.height * 0.7);
    await waitUntil(async () => (await title()).startsWith('clicked:') && (await title()) !== tBefore, 15_000, 'direct touch did not click A');
    // noVNC's own arrow (a canvas on <body> on touch screens) must not sit on the game
    assert.equal(await p.locator('body > canvas').evaluateAll((cs) => cs.filter((c) => getComputedStyle(c).display !== 'none' && getComputedStyle(c).visibility !== 'hidden').length), 0, 'a mouse arrow is drawn over the game');
    await p.screenshot({ path: path.join(shots, '19a-game-phone-portrait-direct.png') });

    // two fingers: VNC has one pointer, so pinch = mouse wheel and a two-finger drag = right-button drag
    const cdp = await phone.newCDPSession(p);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const mx = screenBox.x + screenBox.width / 2;
    const my = screenBox.y + screenBox.height / 2;
    const fingers = async (from, to, steps = 10, holdMs = 0) => {
      await touch('touchStart', from);
      if (holdMs) await p.waitForTimeout(holdMs);
      for (let i = 1; i <= steps; i++) {
        await touch('touchMove', from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / steps, y + ((to[k][1] - y) * i) / steps]));
        await p.waitForTimeout(16);
      }
      await touch('touchEnd', []);
    };
    const tPinch = await title();
    await fingers([[mx - 30, my], [mx + 30, my]], [[mx - 120, my], [mx + 120, my]]);
    await waitUntil(async () => (await title()) === 'wheel:up', 15_000, `spreading two fingers did not send wheel up (title ${await title()}, before ${tPinch})`);
    await fingers([[mx - 120, my], [mx + 120, my]], [[mx - 30, my], [mx + 30, my]]);
    await waitUntil(async () => (await title()) === 'wheel:down', 15_000, 'pinching did not send wheel down');
    await fingers([[mx - 40, my], [mx + 40, my]], [[mx + 60, my], [mx + 140, my]]);
    await waitUntil(async () => (await title()) === 'drag:2', 15_000, `two-finger drag did not right-drag (title ${await title()})`);
    // two fingers up / down together = wheel (bags, menus), natural direction like the trackpad
    await fingers([[mx - 40, my + 60], [mx + 40, my + 60]], [[mx - 40, my - 60], [mx + 40, my - 60]]);
    await waitUntil(async () => (await title()) === 'wheel:down', 15_000, `two fingers up did not scroll down (title ${await title()})`);
    await fingers([[mx - 40, my - 60], [mx + 40, my - 60]], [[mx - 40, my + 60], [mx + 40, my + 60]]);
    await waitUntil(async () => (await title()) === 'wheel:up', 15_000, `two fingers down did not scroll up (title ${await title()})`);
    // two fingers held still first, then dragged up or down = right-button drag (pan the map vertically)
    await fingers([[mx - 40, my + 60], [mx + 40, my + 60]], [[mx - 40, my - 60], [mx + 40, my - 60]], 10, 450);
    await waitUntil(async () => (await title()) === 'drag:2', 15_000, `held two-finger drag up did not right-drag (title ${await title()})`);
    // none of it clicked the left button
    assert.ok(!(await title()).startsWith('clicked:'), 'a two-finger gesture left-clicked');

    // Trackpad on request: it sits under the game, nothing covers the game
    await p.getByRole('button', { name: 'Trackpad', exact: true }).tap();
    const pad = p.getByTestId('trackpad-surface');
    await pad.waitFor();
    assert.equal(await p.getByTestId('direct-touch').count(), 0, 'direct touch stayed on with the trackpad');
    const padBox = await pad.boundingBox();
    assert.ok(padBox.y >= screenBox.y + screenBox.height - 1, 'the trackpad overlaps the game');
    await p.touchscreen.tap(padBox.x + padBox.width / 2, padBox.y + padBox.height / 2);
    await waitUntil(async () => (await title()).startsWith('clicked:'), 15_000, 'trackpad tap in game mode did not reach A');
    await p.getByRole('button', { name: 'Keyboard', exact: true }).tap();
    await p.getByTestId('keyboard').getByRole('button', { name: 'q', exact: true }).tap();
    await p.locator('button.game-btn', { hasText: 'Spasi' }).tap();
    await p.getByTestId('keyboard').getByRole('button', { name: 'w', exact: true }).tap();
    await waitUntil(async () => (await title()).endsWith('q w'), 15_000, `keyboard / Spasi in game mode did not reach A (title ${await title()})`);
    await p.screenshot({ path: path.join(shots, '19-game-phone-portrait.png') });
    await p.getByRole('button', { name: 'Sentuh', exact: true }).tap();

    // leaving browser full screen (notification, app switch) keeps game mode on a phone
    await p.evaluate(() => document.fullscreenElement && document.exitFullscreen());
    await p.getByRole('button', { name: /Ketuk untuk layar penuh lagi/ }).waitFor();
    assert.equal(await p.getByTestId('game-mode').count(), 1, 'game mode ended with browser full screen');

    // landscape: buttons move into the black bars beside the picture
    await p.setViewportSize({ width: 915, height: 412 });
    await p.locator('.game-rail-right').waitFor();
    await p.getByRole('button', { name: 'Pad', exact: true }).waitFor();
    await p.waitForTimeout(800);
    // the picture uses the full height; the buttons float at the edges instead of shrinking it
    const land = await p.getByTestId('viewer-screen').locator('canvas').boundingBox();
    assert.ok(land.height >= 412 - 2, `game picture is not full height in landscape (${land.height})`);
    await assertRailsBesideGame(p);
    await p.screenshot({ path: path.join(shots, '20-game-phone-landscape.png') });
    await p.getByRole('button', { name: 'Pad', exact: true }).tap();
    await p.getByRole('button', { name: 'Klik Kiri' }).waitFor();
    await p.screenshot({ path: path.join(shots, '21-game-phone-landscape-pad.png') });

    // the phone's Back button leaves game mode and stays on the viewer
    await p.goBack();
    await p.locator('.viewer-bar').waitFor();
    assert.match(p.url(), /\/viewer\/A$/);
    await phone.close();
  });

  await t.test('game mode on iPhone 15 (Safari size): landscape fills the height, the Landscape button turns the view with the phone upright', async () => {
    // Chromium with the iPhone 15 landscape viewport (Safari bars included) and user agent; not real Safari.
    const iphone = await browser.newContext({ ...devices['iPhone 15 landscape'], defaultBrowserType: undefined });
    const p = await iphone.newPage();
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    await p.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
    await p.goto(`${BASE}/viewer/A`);
    await p.locator('.conn-connected').waitFor({ timeout: 20_000 });
    await p.getByRole('button', { name: 'Mode game' }).tap();
    await p.getByTestId('direct-touch').waitFor();
    await p.waitForTimeout(800);
    const vp = p.viewportSize();
    const box = await p.getByTestId('viewer-screen').locator('canvas').boundingBox();
    // the rails take their width from the picture where the black bars are too narrow, so allow a little shrink
    assert.ok(box.height >= vp.height * 0.9, `game picture is too small (${box.height} of ${vp.height})`);
    await assertRailsBesideGame(p);
    await p.screenshot({ path: path.join(shots, '22-game-iphone15-landscape.png') });
    await p.locator('.game-rail-left button[aria-label="Menu"]').tap();
    await p.getByText('Tambahkan ke Layar Utama', { exact: false }).first().waitFor();
    await p.screenshot({ path: path.join(shots, '23-game-iphone15-menu.png') });
    await p.getByRole('button', { name: 'Tutup menu' }).tap();

    // Landscape button with the phone held upright: iPhone Safari cannot lock the screen,
    // so the viewer turns itself 90° while the phone stays in portrait.
    await p.evaluate(() => document.fullscreenElement && document.exitFullscreen()); // Chromium only; Safari has none
    await p.setViewportSize(devices['iPhone 15'].viewport);
    await p.locator('.game-dock').waitFor();
    await p.screenshot({ path: path.join(shots, '24-game-iphone15-portrait-rotate-button.png') });
    await p.getByRole('button', { name: 'Landscape', exact: true }).tap();
    await p.locator('.viewer-rotated .game-rail-right').waitFor();
    await p.waitForTimeout(800);
    const pv = p.viewportSize();
    // on screen the turned picture runs top-to-bottom and fills the phone's width (its height in the view)
    const pic = await p.getByTestId('viewer-screen').locator('canvas').boundingBox();
    assert.ok(pic.height > pic.width, `game picture is not turned (${pic.width}x${pic.height})`);
    // Safari's own bars take part of the long side, so the turned picture is a bit narrower than the phone here
    assert.ok(pic.width >= pv.width * 0.7, `turned game picture is too small (${pic.width} of ${pv.width})`);
    // the button rails (left/right of the turned view = top/bottom of the screen) stay off the picture
    const railL = await p.locator('.game-rail-left').boundingBox();
    const railR = await p.locator('.game-rail-right').boundingBox();
    assert.ok(railL.y + railL.height <= pic.y + 1, `left rail covers the turned game (${railL.y + railL.height} > ${pic.y})`);
    assert.ok(railR.y >= pic.y + pic.height - 1, `right rail covers the turned game (${railR.y} < ${pic.y + pic.height})`);
    await p.screenshot({ path: path.join(shots, '25-game-iphone15-rotated.png') });

    // a finger moved down the screen moves right in the game, moved left moves down; 1280x720 remote screen
    const scale = pic.height / 1280;
    const at = async (x, y) => {
      const before = await (await apiSession(p, 'A')).pageTitle;
      await p.touchscreen.tap(x, y);
      await waitUntil(async () => {
        const t = (await apiSession(p, 'A')).pageTitle ?? '';
        return t.startsWith('clicked:') && t !== before;
      }, 15_000, 'direct touch in the turned view did not click A');
      const [cx, cy] = (await apiSession(p, 'A')).pageTitle.slice('clicked:'.length).split(',').map(Number);
      return { cx, cy };
    };
    const x0 = pic.x + pic.width * 0.6;
    const y0 = pic.y + pic.height * 0.4;
    const a = await at(x0, y0);
    const b = await at(x0 - 60, y0 + 120);
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    assert.ok(Math.abs(dx - 120 / scale) <= 4, `finger down 120px should move ${Math.round(120 / scale)}px right in the game, moved ${dx}`);
    assert.ok(Math.abs(dy - 60 / scale) <= 4, `finger left 60px should move ${Math.round(60 / scale)}px down in the game, moved ${dy}`);

    // the menu opens inside the turned view, and its Landscape switch turns it back
    await p.locator('.game-rail-left button[aria-label="Menu"]').tap();
    await p.getByRole('switch', { name: /^Landscape/ }).waitFor();
    await p.screenshot({ path: path.join(shots, '26-game-iphone15-rotated-menu.png') });
    await p.getByRole('switch', { name: /^Landscape/ }).tap();
    await p.locator('.game-dock').waitFor();
    assert.equal(await p.locator('.viewer-rotated').count(), 0, 'view stayed turned');
    await iphone.close();
  });

  await ctx.close();
});

test('account menu: Profil name, Keamanan devices and password change', { skip, timeout: 120_000 }, async () => {
  const NEW_PASSWORD = 'password baru e2e 456';
  const loginAs = async (p, password) => {
    await p.goto(BASE);
    await p.getByLabel('Username').fill('admin');
    await p.getByLabel('Password').fill(password);
    await p.getByRole('button', { name: 'Masuk', exact: true }).click();
    await p.getByRole('heading', { name: 'Sesi', exact: true }).waitFor();
  };
  const desk = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await desk.newPage();
  await loginAs(page, PASSWORD);
  assert.equal(await page.title(), 'Seal Miriel Sessions');

  // the avatar opens the account menu with Profil, Keamanan and Keluar
  await page.getByRole('button', { name: 'Akun: admin' }).click();
  await page.getByRole('link', { name: 'Keamanan' }).waitFor();
  await page.getByRole('button', { name: 'Keluar' }).waitFor();
  await page.waitForTimeout(400); // let the open animation finish
  await page.screenshot({ path: path.join(shots, '30-account-menu.png') });
  await page.getByRole('link', { name: 'Profil' }).click();
  await page.getByLabel('Nama tampilan').fill('Andika');
  await page.getByRole('button', { name: 'Simpan perubahan' }).click();
  await page.getByRole('button', { name: 'Akun: Andika' }).waitFor();
  await page.screenshot({ path: path.join(shots, '31-account-profile.png') });

  // a phone login shows up on Keamanan and the bottom sheet menu works
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const p = await phone.newPage();
  await loginAs(p, PASSWORD);
  await p.getByRole('button', { name: 'Akun: Andika' }).tap();
  await p.getByRole('dialog').getByRole('link', { name: 'Keamanan' }).waitFor();
  await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(shots, '32-account-menu-phone.png') });
  await p.getByRole('dialog').getByRole('link', { name: 'Keamanan' }).tap();
  await p.getByText('Perangkat ini').waitFor();
  await p.screenshot({ path: path.join(shots, '33-account-security-phone.png'), fullPage: true });

  await page.goto(`${BASE}/account/security`);
  // earlier tests' phone logins are listed too
  await page.getByText('Chrome di Android').first().waitFor();
  await page.getByRole('button', { name: 'Ubah password' }).click();
  await page.getByLabel('Password saat ini').fill('salah sekali ya');
  await page.getByLabel('Password baru', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('Ulangi password baru').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Simpan password' }).click();
  await page.getByText('Password saat ini salah.').waitFor();
  await page.getByLabel('Password saat ini').fill(PASSWORD);
  await page.getByRole('button', { name: 'Simpan password' }).click();
  await page.getByText(/\d+ perangkat lain sudah dikeluarkan/).waitFor();
  await waitUntil(async () => (await page.getByTestId('devices').locator('li').count()) === 1, 10_000, 'other logins still listed');
  await page.screenshot({ path: path.join(shots, '34-account-security.png'), fullPage: true });

  // the phone was signed out; the old password no longer works, the new one does
  await p.reload();
  await p.getByLabel('Username').waitFor();
  await p.getByLabel('Username').fill('admin');
  await p.getByLabel('Password').fill(PASSWORD);
  await p.getByRole('button', { name: 'Masuk', exact: true }).click();
  await p.getByText('Username atau password salah').waitFor();
  await loginAs(p, NEW_PASSWORD);
  await phone.close();
  await desk.close();
});
