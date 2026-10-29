import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

const html = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/site/index.html'));

/** Local stand-in for the game site (the real one is not reachable from CI). */
// Reports what the page itself sees (navigator.webdriver, cookies) back to the server, so a
// test can observe a browser that has no automation channel.
const probeHtml = `<!doctype html><title>probe</title><script>
const gl = document.createElement('canvas').getContext('webgl');
fetch('/probe-report?webdriver=' + navigator.webdriver + '&cookie=' + encodeURIComponent(document.cookie) + '&webgl=' + (gl ? 'yes' : 'no'));
</script>`;

export interface ProbeReport {
  webdriver: string | null;
  cookie: string | null;
  webgl: string | null;
}

export async function startFixtureServer(): Promise<{ url: string; probes: ProbeReport[]; close(): Promise<void> }> {
  const probes: ProbeReport[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://fixture');
    if (u.pathname === '/probe-report') {
      probes.push({ webdriver: u.searchParams.get('webdriver'), cookie: u.searchParams.get('cookie'), webgl: u.searchParams.get('webgl') });
      res.writeHead(204);
      res.end();
      return;
    }
    const headers: Record<string, string | string[]> = { 'content-type': 'text/html; charset=utf-8' };
    if (!req.headers.cookie) headers['set-cookie'] = [`fixture=${Math.random().toString(36).slice(2)}; Path=/; Max-Age=86400`];
    res.writeHead(200, headers);
    res.end(u.pathname === '/probe.html' ? probeHtml : html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    probes,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
