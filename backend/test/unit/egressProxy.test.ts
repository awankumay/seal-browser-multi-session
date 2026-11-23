import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createEgressProxy, isAllowedHost, isBlockedAddress, parseAllow, parseCidrs, type EgressLogEntry } from '../../../deploy/egress/egress-proxy.mjs';

describe('egress allowlist', () => {
  it('allows listed domains and their subdomains only', () => {
    const allow = parseAllow('game.example.com, *.cdn.example.net, challenges.cloudflare.com.');
    expect(allow).toEqual(['game.example.com', 'cdn.example.net', 'challenges.cloudflare.com']);
    expect(isAllowedHost('game.example.com', allow)).toBe(true);
    expect(isAllowedHost('a.b.cdn.example.net', allow)).toBe(true);
    expect(isAllowedHost('GAME.example.com.', allow)).toBe(true);
    expect(isAllowedHost('evilgame.example.com', allow)).toBe(false);
    expect(isAllowedHost('example.com', allow)).toBe(false);
    expect(isAllowedHost('game.example.com.evil.io', allow)).toBe(false);
    expect(isAllowedHost('93.184.216.34', allow)).toBe(false);
    expect(isAllowedHost('[::1]', allow)).toBe(false);
  });

  it('blocks host, LAN, metadata and multicast addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.17.0.1', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111', '172.32.0.1']) expect(isBlockedAddress(ip), ip).toBe(false);
    expect(isBlockedAddress('172.17.0.1', parseCidrs('172.17.0.1/32'))).toBe(false);
    expect(isBlockedAddress('172.17.0.2', parseCidrs('172.17.0.1/32'))).toBe(true);
    expect(() => parseCidrs('nope/99')).toThrow(/EGRESS_ALLOW_PRIVATE/);
  });
});

describe('egress proxy server', () => {
  const servers: net.Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  const listen = async <T extends net.Server>(s: T): Promise<number> => {
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return (s.address() as AddressInfo).port;
  };

  /** Send a CONNECT through the proxy and return the status line. */
  const connect = (proxyPort: number, target: string) =>
    new Promise<string>((resolve, reject) => {
      const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      s.once('data', (d) => {
        resolve(d.toString().split('\r\n')[0]!);
        s.destroy();
      });
      s.on('error', reject);
    });

  it('tunnels to allowed names, refuses other names, IPs, ports and private answers', async () => {
    const target = await listen(net.createServer((c) => c.end()));
    const log: EgressLogEntry[] = [];
    const names: Record<string, string[]> = { 'game.test': ['127.0.0.1'], 'inside.game.test': ['10.0.0.5'], 'other.test': ['127.0.0.1'] };
    const proxy = createEgressProxy({
      allow: ['game.test'],
      ports: [target],
      // The test game listens on loopback: open exactly that address, as an operator could.
      allowPrivate: parseCidrs('127.0.0.1/32'),
      lookup: async (h) => names[h] ?? [],
      log: (e) => log.push(e),
    });
    const port = await listen(proxy);
    expect(await connect(port, `game.test:${target}`)).toBe('HTTP/1.1 200 Connection Established');
    expect(await connect(port, `other.test:${target}`)).toBe('HTTP/1.1 403 Forbidden');
    expect(await connect(port, `127.0.0.1:${target}`)).toBe('HTTP/1.1 403 Forbidden');
    expect(await connect(port, 'game.test:22')).toBe('HTTP/1.1 403 Forbidden');
    expect(await connect(port, `inside.game.test:${target}`)).toBe('HTTP/1.1 403 Forbidden');
    expect(await connect(port, `missing.game.test:${target}`)).toBe('HTTP/1.1 403 Forbidden');
    expect(log.map((e) => `${e.host} ${e.reason}`)).toEqual([
      'other.test domain',
      '127.0.0.1 domain',
      'game.test port',
      'inside.game.test address',
      'missing.game.test address',
    ]);
  });

  it('forwards plain HTTP for allowed names and never logs paths', async () => {
    const target = await listen(http.createServer((req, res) => res.end(`ok ${req.headers.host} ${req.url}`)));
    const log: EgressLogEntry[] = [];
    const proxy = createEgressProxy({ allow: ['game.test'], ports: [target], allowPrivate: parseCidrs('127.0.0.1/32'), lookup: async () => ['127.0.0.1'], log: (e) => log.push(e) });
    const port = await listen(proxy);
    const get = (url: string) =>
      new Promise<[number, string]>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: url }, (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve([res.statusCode ?? 0, body]));
          })
          .on('error', reject);
      });
    expect(await get(`http://game.test:${target}/play?x=1`)).toEqual([200, `ok game.test:${target} /play?x=1`]);
    expect((await get(`http://evil.test:${target}/secret?token=abc`))[0]).toBe(403);
    expect(JSON.stringify(log)).not.toContain('token');
  });
});
