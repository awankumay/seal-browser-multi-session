import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { buildChromiumArgs } from '../../src/browser/playwrightBrowser.js';
import { ExtensionStore } from '../../src/extensions/store.js';
import { readZip } from '../../src/extensions/zip.js';
import { FakeBrowserDriver, FakeDisplayDriver, TEST_PASSWORD, silentLogger, tempDir, testConfig } from '../helpers/fakes.js';

/** Minimal ZIP writer for the tests (deflate, or store when `store` is set). */
function makeZip(files: Record<string, string | Buffer>, store = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const comp = store ? data : deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

let hash: string;
beforeAll(async () => {
  hash = await hashPassword(TEST_PASSWORD, { N: 1024 });
});

const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ manifest_version: 3, name: 'Seal Extension', version: '0.8.1', description: 'test', background: { service_worker: 'background.js' }, ...over });

describe('readZip', () => {
  it('reads stored and deflated entries', () => {
    const z = readZip(makeZip({ 'a.txt': 'hello', 'dir/b.js': 'x'.repeat(5000) }), { maxEntries: 10, maxTotalBytes: 1e6 });
    expect(z.map((e) => e.name)).toEqual(['a.txt', 'dir/b.js']);
    expect(z[1]!.data.toString()).toBe('x'.repeat(5000));
    expect(readZip(makeZip({ 'c.txt': 'stored' }, true), { maxEntries: 10, maxTotalBytes: 1e6 })[0]!.data.toString()).toBe('stored');
  });

  it('rejects path traversal, too many files and oversize content', () => {
    expect(() => readZip(makeZip({ '../evil.js': 'x' }), { maxEntries: 10, maxTotalBytes: 1e6 })).toThrow(/Path tidak aman/);
    expect(() => readZip(makeZip({ '/etc/passwd': 'x' }), { maxEntries: 10, maxTotalBytes: 1e6 })).toThrow(/Path tidak aman/);
    expect(() => readZip(makeZip({ a: '1', b: '2' }), { maxEntries: 1, maxTotalBytes: 1e6 })).toThrow(/lebih dari 1 file/);
    expect(() => readZip(makeZip({ a: 'x'.repeat(2000) }), { maxEntries: 10, maxTotalBytes: 1000 })).toThrow(/lebih besar dari/);
    expect(() => readZip(Buffer.from('not a zip at all, definitely not'), { maxEntries: 10, maxTotalBytes: 1e6 })).toThrow(/Bukan file ZIP/);
  });
});

describe('ExtensionStore', () => {
  it('installs, strips a single top folder, updates in place and selects per session', async () => {
    const root = path.join(tempDir(), 'extensions');
    const store = new ExtensionStore(root);
    await store.load();
    const first = await store.install(makeZip({ 'seal-extension/manifest.json': manifest(), 'seal-extension/background.js': '//1' }));
    expect(first.updated).toBe(false);
    expect(first.extension).toMatchObject({ id: 'seal-extension', name: 'Seal Extension', version: '0.8.1', fileCount: 2 });
    expect(readFileSync(path.join(root, 'seal-extension', 'background.js'), 'utf8')).toBe('//1');

    const second = await store.install(makeZip({ 'manifest.json': manifest({ version: '0.9.0' }), 'popup.js': '//2' }));
    expect(second.updated).toBe(true);
    expect(second.extension).toMatchObject({ id: 'seal-extension', version: '0.9.0' });
    // Same folder (= same extension ID in Chromium), old files gone.
    expect(existsSync(path.join(root, 'seal-extension', 'background.js'))).toBe(false);
    expect(store.select([])).toEqual([]);
    expect(store.select(undefined)).toEqual([]);

    const reloaded = new ExtensionStore(root);
    await reloaded.load();
    expect(reloaded.list()).toHaveLength(1);
    expect(reloaded.select(['seal-extension', 'gone'])).toMatchObject([{ name: 'Seal Extension', version: '0.9.0', path: path.join(root, 'seal-extension') }]);
    await reloaded.remove('seal-extension');
    expect(existsSync(path.join(root, 'seal-extension'))).toBe(false);
  });

  it('follows the old global switch for sessions without their own choice', async () => {
    const root = path.join(tempDir(), 'extensions');
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'extensions.json'), JSON.stringify({ extensions: [{ id: 'on', enabled: true }, { id: 'off', enabled: false }] }));
    const store = new ExtensionStore(root);
    await store.load();
    expect(store.select(undefined).map((e) => e.id)).toEqual(['on']);
    expect(store.select(['off']).map((e) => e.id)).toEqual(['off']);
    expect(store.list()[0]).not.toHaveProperty('enabled');
  });

  it('rejects archives without a manifest and the Firefox package', async () => {
    const store = new ExtensionStore(path.join(tempDir(), 'extensions'));
    await store.load();
    await expect(store.install(makeZip({ 'readme.txt': 'x' }))).rejects.toThrow(/manifest.json tidak ditemukan/);
    await expect(store.install(makeZip({ 'manifest.json': manifest({ background: { scripts: ['background.js'] } }) }))).rejects.toThrow(/paket Firefox/);
    await expect(store.install(makeZip({ 'manifest.json': '{bad' }))).rejects.toThrow(/bukan JSON/);
    expect(store.list()).toEqual([]);
  });
});

describe('launch flags', () => {
  it('adds --load-extension only when extensions are enabled', () => {
    const cfg = testConfig(hash).browser;
    expect(buildChromiumArgs(cfg, { width: 1, height: 1 }).some((a) => a.includes('extension'))).toBe(false);
    const args = buildChromiumArgs(cfg, { width: 1, height: 1, extensionDirs: ['/d/a', '/d/b', '/bad,path'] });
    expect(args).toContain('--load-extension=/d/a,/d/b');
    expect(args.some((a) => a.startsWith('--disable-extensions'))).toBe(false);
  });
});

describe('extension API', () => {
  const instances: App[] = [];
  afterEach(async () => {
    while (instances.length) await instances.pop()!.close();
  });

  it('uploads a ZIP, turns it on per session, and deletes it', async () => {
    const browser = new FakeBrowserDriver();
    const config = testConfig(hash);
    const instance = await buildApp({ config, logger: silentLogger, browserDriver: browser, displayDriver: new FakeDisplayDriver(), startMonitor: false });
    instances.push(instance);
    const login = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
    const headers = { cookie: `msb_sid=${login.cookies.find((c) => c.name === 'msb_sid')!.value}`, 'x-csrf-token': login.json().csrfToken as string };

    const anon = await instance.app.inject({ method: 'POST', url: '/api/extensions', headers: { 'content-type': 'application/zip' }, payload: makeZip({ 'manifest.json': manifest() }) });
    expect(anon.statusCode).toBe(401);

    const bad = await instance.app.inject({ method: 'POST', url: '/api/extensions', headers: { ...headers, 'content-type': 'application/zip' }, payload: makeZip({ 'x.txt': '1' }) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('BAD_EXTENSION');

    const up = await instance.app.inject({
      method: 'POST',
      url: '/api/extensions',
      headers: { ...headers, 'content-type': 'application/zip' },
      payload: makeZip({ 'manifest.json': manifest(), 'background.js': '//' }),
    });
    expect(up.statusCode).toBe(201);
    const dir = up.json().extension.path as string;
    expect(dir).toBe(path.join(config.paths.data, 'extensions', 'seal-extension'));

    const list = await instance.app.inject({ method: 'GET', url: '/api/extensions', headers });
    expect(list.json().extensions).toHaveLength(1);

    const created = await instance.app.inject({ method: 'POST', url: '/api/sessions', headers: { ...headers, 'content-type': 'application/json' }, payload: { id: 'a' } });
    expect(created.statusCode).toBe(201);
    expect(created.json().extensions).toEqual([]);
    await instance.manager.create({ id: 'b' });
    const set = (extensions: string[]) =>
      instance.app.inject({ method: 'PATCH', url: '/api/sessions/a', headers: { ...headers, 'content-type': 'application/json' }, payload: { extensions } });

    expect((await set(['not-installed'])).statusCode).toBe(400);
    expect((await set(['seal-extension'])).json().extensions).toEqual(['seal-extension']);
    await instance.manager.start('a');
    expect(browser.launches.at(-1)!.extensionDirs).toEqual([dir]);
    await instance.manager.start('b');
    expect(browser.launches.at(-1)!.extensionDirs).toEqual([]);
    await instance.manager.stop('a');

    expect((await set([])).json().extensions).toEqual([]);
    await instance.manager.start('a');
    expect(browser.launches.at(-1)!.extensionDirs).toEqual([]);
    await set(['seal-extension']);

    const del = await instance.app.inject({ method: 'DELETE', url: '/api/extensions/seal-extension', headers });
    expect(del.statusCode).toBe(200);
    expect(existsSync(dir)).toBe(false);

    // Installing it again must not switch it back on.
    await instance.app.inject({ method: 'POST', url: '/api/extensions', headers: { ...headers, 'content-type': 'application/zip' }, payload: makeZip({ 'manifest.json': manifest() }) });
    expect(instance.manager.get('a').extensions).toEqual([]);
  });

  it('hands the global Telegram settings only to extensions that ship server-config.json', async () => {
    const config = testConfig(hash);
    const instance = await buildApp({ config, logger: silentLogger, browserDriver: new FakeBrowserDriver(), displayDriver: new FakeDisplayDriver(), startMonitor: false });
    instances.push(instance);
    const login = await instance.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: TEST_PASSWORD } });
    const headers = { cookie: `msb_sid=${login.cookies.find((c) => c.name === 'msb_sid')!.value}`, 'x-csrf-token': login.json().csrfToken as string };
    const upload = (files: Record<string, string>) =>
      instance.app.inject({ method: 'POST', url: '/api/extensions', headers: { ...headers, 'content-type': 'application/zip' }, payload: makeZip(files) });
    const put = (payload: object, h: object = headers) => instance.app.inject({ method: 'PUT', url: '/api/extension-config/telegram', headers: { ...h }, payload });
    const root = path.join(config.paths.data, 'extensions');
    const file = path.join(root, 'seal-extension', 'server-config.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as { telegram?: { token: string; chat: string; rev: string } };
    const token = `123456789:${'A'.repeat(35)}`;

    expect((await put({ token, chatId: '42' }, {})).statusCode).toBe(401);
    expect((await put({ chatId: '42' })).statusCode).toBe(400);
    expect((await put({ token: 'bad', chatId: '42' })).statusCode).toBe(400);

    await upload({ 'manifest.json': manifest(), 'server-config.json': '{}' });
    await upload({ 'manifest.json': manifest({ name: 'Other' }) });
    const saved = await put({ token, chatId: '42' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().telegram).toEqual({ botId: '123456789', chatId: '42' });
    expect(saved.json().extensions.map((e: { serverConfig: boolean }) => e.serverConfig)).toEqual([true, false]);
    expect(saved.body).not.toContain(token);
    expect(read().telegram).toMatchObject({ token, chat: '42' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(path.join(root, 'other', 'server-config.json'))).toBe(false);

    // Without a token the saved one stays; every save gets a new revision.
    const { rev } = read().telegram!;
    await put({ chatId: '-100' });
    expect(read().telegram).toMatchObject({ token, chat: '-100' });
    expect(read().telegram!.rev).not.toBe(rev);

    // An update brings the placeholder again; the settings survive it and a backend restart.
    await upload({ 'manifest.json': manifest({ version: '0.9.0' }), 'server-config.json': '{}' });
    expect(read().telegram).toMatchObject({ token, chat: '-100' });
    const reloaded = new ExtensionStore(root);
    await reloaded.load();
    expect(reloaded.telegramInfo()).toEqual({ botId: '123456789', chatId: '-100' });

    const cleared = await instance.app.inject({ method: 'DELETE', url: '/api/extension-config/telegram', headers });
    expect(cleared.json().telegram).toBeNull();
    expect(read()).toEqual({});
    expect(readFileSync(path.join(root, 'extensions.json'), 'utf8')).not.toContain(token);
  });
});
