import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ExtensionInfo } from '@seal-msb/shared';
import { readZip, type ZipEntry } from './zip.js';

export const EXTENSION_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 3000;
const MAX_EXTENSIONS = 20;

interface StoredExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  enabled: boolean;
  installedAt: string;
  updatedAt: string;
  fileCount: number;
  sizeBytes: number;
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
 * Unpacked browser extensions shared by every session (data/extensions/<id>/).
 * Enabled ones are passed to each Chromium-based browser with --load-extension at the
 * next start, so they are installed in every session without touching the profiles.
 *
 * An unpacked extension's ID (and with it its chrome.storage data in each profile) is
 * derived from its folder path, so an update replaces the files in the same folder.
 */
export class ExtensionStore {
  private items: StoredExtension[] = [];
  private readonly indexFile: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly root: string) {
    this.indexFile = path.join(root, 'extensions.json');
  }

  async load(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await fs.readFile(this.indexFile, 'utf8')) as { extensions?: StoredExtension[] };
      this.items = (parsed.extensions ?? []).filter((e) => typeof e?.id === 'string' && isValidId(e.id));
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
    return this.items.map((e) => ({ ...e, path: this.dir(e.id) }));
  }

  /** Folders of the enabled extensions, for --load-extension. */
  enabled(): { name: string; version: string; dir: string }[] {
    return this.items.filter((e) => e.enabled).map((e) => ({ name: e.name, version: e.version, dir: this.dir(e.id) }));
  }

  /** Installs a zipped extension, or updates the one with the same name (keeping its on/off state). */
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
        enabled: existing?.enabled ?? true,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        fileCount: files.length,
        sizeBytes: files.reduce((a, f) => a + f.data.length, 0),
      };
      this.items = existing ? this.items.map((e) => (e.id === id ? rec : e)) : [...this.items, rec];
      await this.persist();
      return { extension: { ...rec, path: this.dir(id) }, updated: Boolean(existing) };
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<ExtensionInfo> {
    return this.serial(async () => {
      const rec = this.items.find((e) => e.id === id);
      if (!rec) throw new ExtensionError(404, `Extension ${id} tidak ditemukan`);
      rec.enabled = enabled;
      await this.persist();
      return { ...rec, path: this.dir(id) };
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

  private async persist(): Promise<void> {
    const tmp = `${this.indexFile}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ extensions: this.items }, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.indexFile);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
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
