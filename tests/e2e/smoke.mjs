// Post-deployment smoke test against a running instance (standalone or container).
//   MSB_SMOKE_PASSWORD=... node tests/e2e/smoke.mjs --url https://msb.example.com [--user admin] [--sessions A,B] [--keep]
// Logs in through the dashboard, makes sure the sessions exist and run, opens the remote
// viewer of the first session, checks the VNC canvas is live, then stops the second
// session and verifies the first keeps running. Screenshots: ./test-results/smoke/.
// It does NOT log in to the game or interact with it.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const base = (arg('url', 'http://127.0.0.1:8080')).replace(/\/$/, '');
const user = arg('user', 'admin');
const ids = arg('sessions', 'A,B').split(',');
const keep = process.argv.includes('--keep');
const password = process.env.MSB_SMOKE_PASSWORD;
if (!password) {
  console.error('Set MSB_SMOKE_PASSWORD');
  process.exit(2);
}
const out = path.resolve('test-results', 'smoke');
mkdirSync(out, { recursive: true });
const step = (m) => console.log(`- ${m}`);

const browser = await chromium.launch({ args: process.env.MSB_SMOKE_INSECURE ? ['--ignore-certificate-errors'] : [] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const api = (method, p) =>
  page.evaluate(
    async ([m, u]) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const r = await fetch(u, { method: m, headers: m === 'GET' ? {} : { 'x-csrf-token': csrf, 'content-type': 'application/json' } });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [method, p],
  );
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`timeout: ${what}`);
};

try {
  await page.goto(base);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.getByRole('heading', { name: 'Sesi', exact: true }).waitFor({ timeout: 15000 });
  step('login ok');
  const existing = (await api('GET', '/api/sessions')).body.sessions.map((s) => s.id);
  for (const id of ids) {
    if (existing.includes(id)) continue;
    const r = await page.evaluate(async (sid) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const res = await fetch('/api/sessions', { method: 'POST', headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ id: sid }) });
      return res.status;
    }, id);
    if (r !== 201) throw new Error(`create ${id} -> HTTP ${r}`);
    step(`created session ${id}`);
  }
  for (const id of ids) {
    const r = await api('POST', `/api/sessions/${id}/start`);
    if (r.status !== 200) throw new Error(`start ${id} -> HTTP ${r.status} ${JSON.stringify(r.body)}`);
    step(`session ${id}: ${r.body.state}, display :${r.body.display}, viewer ${r.body.viewerAvailable ? 'available' : 'UNAVAILABLE'}, page ${r.body.currentUrl ?? '-'}`);
  }
  await page.reload();
  await page.screenshot({ path: path.join(out, 'dashboard.png'), fullPage: true });
  await page.goto(`${base}/viewer/${ids[0]}`);
  await page.locator('.conn-connected').waitFor({ timeout: 20000 });
  const canvas = page.locator('[data-testid=viewer-screen] canvas');
  await canvas.waitFor();
  await page.waitForTimeout(2000);
  const box = await canvas.boundingBox();
  if (!box || box.width < 100) throw new Error('viewer canvas not rendered');
  await page.screenshot({ path: path.join(out, `viewer-${ids[0]}.png`) });
  step(`viewer for ${ids[0]} connected (${Math.round(box.width)}x${Math.round(box.height)})`);
  if (ids[1] && !keep) {
    await api('POST', `/api/sessions/${ids[1]}/stop`);
    await until(async () => (await api('GET', `/api/sessions/${ids[0]}`)).body.state === 'RUNNING', 5000, 'first session still running');
    step(`stopped ${ids[1]}; ${ids[0]} still RUNNING`);
  }
  console.log('SMOKE TEST PASSED');
} catch (err) {
  await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => undefined);
  console.error(`SMOKE TEST FAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
