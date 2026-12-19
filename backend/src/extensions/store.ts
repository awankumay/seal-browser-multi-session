import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ExtensionInfo, ExtensionTelegramInfo, ExtensionTelegramRequest } from '@seal-msb/shared';
import { readZip, type ZipEntry } from './zip.js';

export const EXTENSION_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 3000;
const MAX_EXTENSIONS = 20;
/**
 * An extension opts in to the global settings by shipping this file (normally `{}`) in its
 * ZIP. Only those get the Telegram token; its service worker reads the file at startup.
 */
const SERVER_CONFIG_FILE = 'server-config.json';

interface StoredExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  /** Old global switch, only read for sessions saved before the per-session setting. */
  enabled?: boolean;
  installedAt: string;
  updatedAt: string;
  fileCount: number;
  sizeBytes: number;
  serverConfig?: boolean;
}

interface TelegramConfig {
  token: string;
  chat: string;
  /** Changes on every save, so a profile applies each change once and keeps later local edits. */
  rev: string;
}

export class ExtensionError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Unpacked browser extensions installed on the server (data/extensions/<id>/).
 * Each session picks the ones it uses; those are passed to its Chromium-based browser
 * with --load-extension at the next start, without touching the profile.
 *
 * An unpacked extension's ID (and with it its chrome.storage data in each profile) is
 * derived from its folder path, so an update replaces the files in the same folder.
 */
export class ExtensionStore {
  private items: StoredExtension[] = [];
  private telegram: TelegramConfig | null = null;
  private readonly indexFile: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly root: string) {
    this.indexFile = path.join(root, 'extensions.json');
  }

  async load(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await fs.readFile(this.indexFile, 'utf8')) as { extensions?: StoredExtension[]; telegram?: TelegramConfig | null };
      this.items = (parsed.extensions ?? []).filter((e) => typeof e?.id === 'string' && isValidId(e.id));
      this.telegram = parsed.telegram ?? null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.items = [];
    }
    // Leftovers of an install interrupted by a crash.
    for (const f of await fs.readdir(this.root)) if (f.startsWith('.tmp-') || f.startsWith('.old-')) await fs.rm(path.join(this.root, f), { recursive: true, force: true });
  }

  dir(id: string): string {
    return path.join(this.root, id);
  }

  list(): ExtensionInfo[] {
    return this.items.map((e) => this.toInfo(e));
  }

  telegramInfo(): ExtensionTelegramInfo | null {
    return this.telegram && { botId: this.telegram.token.split(':')[0]!, chatId: this.telegram.chat };
  }

  /** Saves (or with null, clears) the global Telegram settings and hands them to the supporting extensions. */
  setTelegram(req: ExtensionTelegramRequest | null): Promise<void> {
    return this.serial(async () => {
      const token = req?.token ?? this.telegram?.token;
      if (req && !token) throw new ExtensionError(400, 'Isi Bot Token dulu');
      this.telegram = req && token ? { token, chat: req.chatId, rev: randomBytes(6).toString('hex') } : null;
      await this.persist();
      for (const e of this.items) if (e.serverConfig) await this.writeServerConfig(this.dir(e.id));
    });
  }

  /**
   * The installed extensions among a session's chosen IDs. Without a choice (a session
   * saved before the per-session setting) the old global switch decides.
   */
  select(ids: string[] | undefined): ExtensionInfo[] {
    return this.items.filter((e) => (ids ? ids.includes(e.id) : e.enabled === true)).map((e) => this.toInfo(e));
  }

  /** Installs a zipped extension, or updates the one with the same name (sessions keep their on/off choice). */
  install(zip: Buffer): Promise<{ extension: ExtensionInfo; updated: boolean }> {
    return this.serial(async () => {
      let entries: ZipEntry[];
      try {
        entries = readZip(zip, { maxEntries: MAX_FILES, maxTotalBytes: MAX_UNPACKED_BYTES });
      } catch (err) {
        throw new ExtensionError(400, (err as Error).message);
      }
      const { files, manifest } = extractManifest(entries);
      const id = slugify(manifest.name);
      const serverConfig = files.some((f) => f.name === SERVER_CONFIG_FILE);
      const existing = this.items.find((e) => e.id === id);
      if (!existing && this.items.length >= MAX_EXTENSIONS) throw new ExtensionError(409, `Maksimal ${MAX_EXTENSIONS} extension`);

      const tmp = path.join(this.root, `.tmp-${randomBytes(6).toString('hex')}`);
      try {
        for (const f of files) {
          const target = path.join(tmp, f.name);
          if (!target.startsWith(tmp + path.sep)) throw new ExtensionError(400, `Path tidak aman di dalam arsip: ${f.name}`);
          await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          await fs.writeFile(target, f.data, { mode: 0o644 });
        }
        if (serverConfig) await this.writeServerConfig(tmp);
        const dest = this.dir(id);
        const old = path.join(this.root, `.old-${randomBytes(6).toString('hex')}`);
        const had = await fs.rename(dest, old).then(
          () => true,
          () => false,
        );
        await fs.rename(tmp, dest);
        if (had) await fs.rm(old, { recursive: true, force: true });
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }

      const now = new Date().toISOString();
      const rec: StoredExtension = {
        id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        manifestVersion: manifest.manifestVersion,
        enabled: existing?.enabled,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        fileCount: files.length,
        sizeBytes: files.reduce((a, f) => a + f.data.length, 0),
        serverConfig,
      };
      this.items = existing ? this.items.map((e) => (e.id === id ? rec : e)) : [...this.items, rec];
      await this.persist();
      return { extension: this.toInfo(rec), updated: Boolean(existing) };
    });
  }

  remove(id: string): Promise<void> {
    return this.serial(async () => {
      if (!this.items.some((e) => e.id === id)) throw new ExtensionError(404, `Extension ${id} tidak ditemukan`);
      this.items = this.items.filter((e) => e.id !== id);
      await this.persist();
      await fs.rm(this.dir(id), { recursive: true, force: true });
    });
  }

  private toInfo({ enabled: _legacy, ...e }: StoredExtension): ExtensionInfo {
    return { ...e, path: this.dir(e.id), serverConfig: e.serverConfig === true };
  }

  private writeServerConfig(dir: string): Promise<void> {
    return writePrivate(path.join(dir, SERVER_CONFIG_FILE), this.telegram ? { telegram: this.telegram } : {});
  }

  private persist(): Promise<void> {
    return writePrivate(this.indexFile, { extensions: this.items, telegram: this.telegram });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** Atomic JSON write, readable only by the service user (both files can hold the bot token). */
async function writePrivate(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
}

export function isValidId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,47}$/.test(id);
}

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return s || 'extension';
}

interface ManifestSummary {
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
}

/**
 * Finds manifest.json at the root of the archive or inside its single top folder
 * (a ZIP of the folder itself, as GitHub "Download ZIP" makes), and checks that
 * Chromium can load it.
 */
function extractManifest(entries: ZipEntry[]): { files: ZipEntry[]; manifest: ManifestSummary } {
  let files = entries.filter((e) => !e.name.startsWith('__MACOSX/') && !e.name.split('/').some((s) => s === '.git'));
  if (!files.some((f) => f.name === 'manifest.json')) {
    const tops = new Set(files.map((f) => f.name.split('/')[0]));
    const [top] = [...tops];
    if (tops.size === 1 && top && files.some((f) => f.name === `${top}/manifest.json`)) {
      files = files.map((f) => ({ ...f, name: f.name.slice(top.length + 1) }));
    } else {
      throw new ExtensionError(400, 'manifest.json tidak ditemukan di ZIP. Zip folder extension-nya (folder yang berisi manifest.json).');
    }
  }
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(files.find((f) => f.name === 'manifest.json')!.data.toString('utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch {
    throw new ExtensionError(400, 'manifest.json bukan JSON yang valid');
  }
  const mv = m.manifest_version;
  if (mv !== 3 && mv !== 2) throw new ExtensionError(400, 'manifest.json tidak punya manifest_version yang valid (2 atau 3)');
  if (typeof m.name !== 'string' || !m.name.trim() || typeof m.version !== 'string') throw new ExtensionError(400, 'manifest.json harus berisi "name" dan "version"');
  const bg = (m.background ?? {}) as Record<string, unknown>;
  if (mv === 3 && bg.scripts && !bg.service_worker) {
    throw new ExtensionError(400, 'Ini paket Firefox (background.scripts). Upload ZIP versi Chrome/Brave: sesi memakai browser berbasis Chromium.');
  }
  // A localized name (__MSG_x__) is shown as is; the folder name comes from it too.
  const name = m.name.trim().slice(0, 80);
  return {
    files,
    manifest: { name, version: m.version.slice(0, 40), description: typeof m.description === 'string' ? m.description.slice(0, 300) : '', manifestVersion: mv },
  };
}
