import { execFile } from 'node:child_process';
import { constants as fsc, promises as fs } from 'node:fs';
import { chromium } from 'playwright';
import { BROWSER_KINDS, BROWSER_NAMES, type BrowserKind, type BrowserMode } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';

/**
 * Where each browser's official Ubuntu package (or `npx playwright install chrome`) puts
 * its executable. The first runnable entry wins; BROWSER_PATH_<KIND> replaces the list.
 * Snap builds are left out on purpose: their confinement does not see Xvfb's auth file
 * or the session profile directories.
 */
export const BROWSER_CANDIDATES: Record<Exclude<BrowserKind, 'chromium'>, string[]> = {
  chrome: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome'],
  brave: ['/usr/bin/brave-browser', '/usr/bin/brave-browser-stable', '/opt/brave.com/brave/brave'],
  opera: ['/usr/bin/opera', '/usr/lib/x86_64-linux-gnu/opera/opera'],
};

/**
 * Browser modes per browser. Opera ships an older Chromium than the Playwright release
 * expects, so the automation protocol may not match; it only runs as a plain process.
 */
export const BROWSER_MODES_BY_KIND: Record<BrowserKind, BrowserMode[]> = {
  chromium: ['playwright', 'manual'],
  chrome: ['playwright', 'manual'],
  brave: ['playwright', 'manual'],
  opera: ['manual'],
};

export interface BrowserProbe {
  /** True when the file exists and is executable by this process. */
  executable(file: string): Promise<boolean>;
  /** First line of `<file> --version`, or null. */
  version(file: string): Promise<string | null>;
}

export const systemProbe: BrowserProbe = {
  async executable(file) {
    try {
      await fs.access(file, fsc.X_OK);
      return (await fs.stat(file)).isFile();
    } catch {
      return false;
    }
  },
  version(file) {
    return new Promise((resolve) => {
      execFile(file, ['--version'], { timeout: 5000, maxBuffer: 64 * 1024 }, (err, stdout) => {
        const line = String(stdout ?? '').split('\n').find((l) => l.trim() !== '');
        resolve(err && !line ? null : (line?.trim().slice(0, 120) ?? null));
      });
    });
  },
};

export interface ScannedBrowser {
  kind: BrowserKind;
  name: string;
  available: boolean;
  version: string | null;
  path: string | null;
  modes: BrowserMode[];
}

/** The executable a session will start, resolved right before launch. */
export interface ResolvedBrowser {
  kind: BrowserKind;
  name: string;
  executablePath: string;
}

/**
 * Finds the installed browsers. Results of the last scan are kept for the dashboard;
 * resolve() checks the chosen executable again at every start, so a browser removed by
 * `apt` after the scan gives a clear error instead of a confusing launch failure.
 */
export class BrowserRegistry {
  private scanned = new Map<BrowserKind, ScannedBrowser>();
  private lastScan: Date | null = null;

  constructor(
    private readonly config: AppConfig['browser'],
    private readonly probe: BrowserProbe = systemProbe,
    private readonly candidates: Record<Exclude<BrowserKind, 'chromium'>, string[]> = BROWSER_CANDIDATES,
  ) {}

  get scannedAt(): Date | null {
    return this.lastScan;
  }

  /** Executable paths to try for a browser, in order. */
  pathsFor(kind: BrowserKind): string[] {
    if (kind === 'chromium') return [this.config.executablePath ?? chromium.executablePath()];
    const explicit = this.config.paths[kind];
    return explicit ? [explicit] : this.candidates[kind];
  }

  modesFor(kind: BrowserKind): BrowserMode[] {
    return BROWSER_MODES_BY_KIND[kind];
  }

  async scan(): Promise<ScannedBrowser[]> {
    const results = await Promise.all(BROWSER_KINDS.map((k) => this.scanOne(k)));
    for (const r of results) this.scanned.set(r.kind, r);
    this.lastScan = new Date();
    return results;
  }

  list(): ScannedBrowser[] {
    return BROWSER_KINDS.map(
      (k) => this.scanned.get(k) ?? { kind: k, name: BROWSER_NAMES[k], available: k === 'chromium', version: null, path: null, modes: this.modesFor(k) },
    );
  }

  /**
   * Throws a readable Error when the browser cannot run in the given mode. Chromium is not
   * checked for presence: Playwright reports a missing build with install instructions.
   */
  checkSelectable(kind: BrowserKind, mode: BrowserMode): void {
    const name = BROWSER_NAMES[kind];
    if (!this.modesFor(kind).includes(mode)) throw new Error(`${name} can only run in ${this.modesFor(kind).join(' or ')} mode`);
    if (kind === 'chromium') return;
    const s = this.scanned.get(kind);
    if (!s?.available) throw new Error(`${name} is not installed on the server (see System → Browsers)`);
  }

  async resolve(kind: BrowserKind, mode: BrowserMode): Promise<ResolvedBrowser> {
    const name = BROWSER_NAMES[kind];
    if (!this.modesFor(kind).includes(mode)) throw new Error(`${name} can only run in ${this.modesFor(kind).join(' or ')} mode; change the browser mode in the session settings`);
    const paths = this.pathsFor(kind);
    if (kind === 'chromium') return { kind, name, executablePath: paths[0]! };
    for (const p of paths) {
      if (await this.probe.executable(p)) {
        const prev = this.scanned.get(kind);
        if (!prev?.available || prev.path !== p) void this.scanOne(kind).then((r) => this.scanned.set(kind, r));
        return { kind, name, executablePath: p };
      }
    }
    this.scanned.set(kind, { kind, name, available: false, version: null, path: null, modes: this.modesFor(kind) });
    throw new Error(`${name} is not installed (looked for ${paths.join(', ')}). Install it with scripts/install-browser.sh ${kind}, or pick another browser`);
  }

  private async scanOne(kind: BrowserKind): Promise<ScannedBrowser> {
    const base = { kind, name: BROWSER_NAMES[kind], modes: this.modesFor(kind) };
    for (const p of this.pathsFor(kind)) {
      if (await this.probe.executable(p)) {
        const version = await this.probe.version(p);
        // Playwright's build reports itself as "Google Chrome for Testing"; avoid confusing it with Google Chrome.
        return { ...base, available: true, path: p, version: kind === 'chromium' ? (version?.replace(/^Google /, '') ?? null) : version };
      }
    }
    return { ...base, available: kind === 'chromium', path: null, version: null };
  }
}
