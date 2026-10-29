import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

const html = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/site/index.html'));

/** Local stand-in for the game site (the real one is not reachable from CI). */
export async function startFixtureServer(): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const headers: Record<string, string | string[]> = { 'content-type': 'text/html; charset=utf-8' };
    if (!req.headers.cookie) headers['set-cookie'] = [`fixture=${Math.random().toString(36).slice(2)}; Path=/; Max-Age=86400`];
    res.writeHead(200, headers);
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
