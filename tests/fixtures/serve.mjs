// Minimal static server for the fixture site: node tests/fixtures/serve.mjs [port]
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'site');

export function serveFixture(port = 0) {
  const server = http.createServer(async (req, res) => {
    try {
      const body = await readFile(path.join(root, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': req.headers.cookie ? [] : [`fixture=${Math.random().toString(36).slice(2)}; Path=/; Max-Age=86400`] });
      res.end(body);
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await serveFixture(Number(process.argv[2] ?? 18999));
  console.log(`fixture on http://127.0.0.1:${s.address().port}/`);
}
