import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  /** Path inside the archive, always with forward slashes, never absolute or with "..". */
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalBytes: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/**
 * Reads a ZIP archive held in memory (store and deflate only, no ZIP64, no encryption),
 * which is what Chrome/Firefox extension packages and `zip -r` produce. Directories and
 * symlinks are skipped; a path that would leave the target folder is an error.
 */
export function readZip(buf: Buffer, limits: ZipLimits): ZipEntry[] {
  const eocd = findEocd(buf);
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count > limits.maxEntries) throw new Error(`Arsip berisi lebih dari ${limits.maxEntries} file`);
  if (cdOffset >= buf.length) throw new Error('Bukan file ZIP yang valid');

  const out: ZipEntry[] = [];
  let total = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new Error('Bukan file ZIP yang valid (central directory)');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const madeBy = buf.readUInt16LE(p + 4) >> 8;
    const extAttr = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    const name = rawName.replace(/\\/g, '/');
    if (name.endsWith('/')) continue;
    // Unix symlink (S_IFLNK) stored by `zip -y`: never write it.
    if (madeBy === 3 && ((extAttr >>> 16) & 0o170000) === 0o120000) continue;
    if (flags & 0x1) throw new Error('ZIP terenkripsi tidak didukung');
    if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.split('/').some((s) => s === '..' || s === '') || name.includes('\0')) {
      throw new Error(`Path tidak aman di dalam arsip: ${name.slice(0, 120)}`);
    }
    if (size === 0xffffffff || compSize === 0xffffffff) throw new Error('Arsip ZIP64 tidak didukung');
    total += size;
    if (total > limits.maxTotalBytes) throw new Error(`Extension lebih besar dari ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB setelah diekstrak`);

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) throw new Error('Bukan file ZIP yang valid (local header)');
    const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const raw = buf.subarray(start, start + compSize);
    if (raw.length !== compSize) throw new Error('File ZIP terpotong');
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    else throw new Error(`Metode kompresi ZIP ${method} tidak didukung`);
    if (data.length !== size) throw new Error(`File rusak di dalam arsip: ${name.slice(0, 120)}`);
    out.push({ name, data });
  }
  return out;
}

function findEocd(buf: Buffer): number {
  // The end record is 22 bytes plus a comment of at most 65535 bytes.
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  throw new Error('Bukan file ZIP. Upload extension dalam bentuk .zip');
}
