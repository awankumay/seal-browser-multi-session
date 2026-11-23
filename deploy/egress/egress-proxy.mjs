#!/usr/bin/env node
// Egress proxy for session pods (docs/saas/task-list-saas.md 2.7, 2.8).
// Pods sit on an internal network with no route out; Chromium reaches the
// internet only through this proxy, which allows the game's domains and nothing
// else. Names are resolved here and private, loopback and link-local addresses
// are refused, so an allowed name cannot be pointed at the host or the LAN.
// No dependencies: runs on any Node >= 20.
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const v4 = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
const inCidr = (ip, [base, bits]) => bits === 0 || v4(ip) >>> (32 - bits) === v4(base) >>> (32 - bits);

/** Parse "a.b.c.d/n" entries (EGRESS_ALLOW_PRIVATE): private ranges the operator explicitly opens. */
export function parseCidrs(list) {
  return (list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [ip, bits = '32'] = s.split('/');
      if (!net.isIPv4(ip) || !/^\d+$/.test(bits) || Number(bits) > 32) throw new Error(`EGRESS_ALLOW_PRIVATE: bad entry ${s}`);
      return [ip, Number(bits)];
    });
}

/** True for addresses a session must never reach (host, LAN, cloud metadata, multicast). */
export function isBlockedAddress(ip, allowPrivate = []) {
  if (net.isIPv4(ip)) {
    if (allowPrivate.some((c) => inCidr(ip, c))) return false;
    return BLOCKED_V4.some((c) => inCidr(ip, c));
  }
  const a = ip.toLowerCase();
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedAddress(mapped[1], allowPrivate);
  // Loopback, unspecified, unique local, link local, multicast.
  return a === '::1' || a === '::' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('ff');
}

/** Domain allowlist: "example.com" allows example.com and its subdomains. */
export function parseAllow(list) {
  return (list ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^\*?\./, '').replace(/\.$/, ''))
    .filter(Boolean);
}

export function isAllowedHost(host, allow) {
  const h = host.toLowerCase().replace(/\.$/, '');
  // Literal IPs are never on the allowlist: the game is reached by name.
  if (net.isIP(h) || h.startsWith('[')) return false;
  return allow.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * Create the proxy server.
 * opts: { allow: string[], ports?: number[], allowPrivate?: [ip, bits][], lookup?: (host) => Promise<string[]>, log?: (entry) => void }
 */
export function createEgressProxy(opts) {
  const ports = opts.ports ?? [443, 80];
  const allowPrivate = opts.allowPrivate ?? [];
  const lookup = opts.lookup ?? (async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((r) => r.address));
  const log = opts.log ?? ((e) => process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), ...e })}\n`));

  /** Check a destination; returns the address to connect to, or a refusal reason. */
  async function resolve(host, port) {
    if (!ports.includes(port)) return { deny: 'port' };
    if (!isAllowedHost(host, opts.allow)) return { deny: 'domain' };
    let addrs;
    try {
      addrs = await lookup(host);
    } catch {
      return { deny: 'dns' };
    }
    // Every address must be public: a name that also resolves inside is refused.
    if (!addrs.length || addrs.some((a) => isBlockedAddress(a, allowPrivate))) return { deny: 'address' };
    return { address: addrs[0] };
  }

  // Paths and query strings can carry tokens: only the host is ever logged.
  const deny = (host, reason) => log({ action: 'deny', host: String(host).slice(0, 253), reason });

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.protocol !== 'http:') {
      res.writeHead(400).end();
      return;
    }
    const port = Number(url.port || 80);
    const r = await resolve(url.hostname, port);
    if (r.deny) {
      deny(url.hostname, r.deny);
      res.writeHead(403, { 'content-type': 'text/plain' }).end('Blocked by session egress policy\n');
      return;
    }
    const headers = { ...req.headers, host: url.host };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const up = http.request({ host: r.address, port, method: req.method, path: url.pathname + url.search, headers, setHost: false }, (u) => {
      res.writeHead(u.statusCode ?? 502, u.headers);
      u.pipe(res);
    });
    up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(up);
  });

  server.on('connect', async (req, client, head) => {
    client.on('error', () => undefined);
    const m = /^([^:[\]]+|\[[^\]]+\]):(\d{1,5})$/.exec(req.url ?? '');
    if (!m) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const host = m[1];
    const port = Number(m[2]);
    const r = await resolve(host, port);
    if (r.deny) {
      deny(host, r.deny);
      client.end('HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nBlocked by session egress policy\n');
      return;
    }
    const up = net.connect(port, r.address, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    up.setTimeout(30_000, () => up.destroy());
    up.on('connect', () => up.setTimeout(0));
    up.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    client.on('close', () => up.destroy());
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 0;
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const allow = parseAllow(process.env.EGRESS_ALLOW);
  if (!allow.length) {
    console.error('EGRESS_ALLOW is empty: set the game domains, e.g. EGRESS_ALLOW=game.example.com,challenges.cloudflare.com');
    process.exit(2);
  }
  const ports = (process.env.EGRESS_PORTS ?? '443,80').split(',').map(Number).filter((n) => n > 0 && n < 65536);
  const server = createEgressProxy({ allow, ports, allowPrivate: parseCidrs(process.env.EGRESS_ALLOW_PRIVATE) });
  const port = Number(process.env.PORT ?? 3128);
  server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(JSON.stringify({ msg: 'egress proxy listening', port, allow, ports })));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close(() => process.exit(0)));
}
