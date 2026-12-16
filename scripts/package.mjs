/**
 * Packages `dist/` into `release/warera-battle-planner-<version>.zip`, ready for the Chrome Web Store
 * or for attaching to a GitHub release. Run `npm run package` (which builds first).
 *
 * Entries are written in sorted order with a fixed timestamp, so the same build always produces a
 * byte-identical archive.
 */

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const releaseDir = resolve(root, 'release');
const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

/** MS-DOS date/time for 1980-01-01 00:00, the earliest value the ZIP format can express. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function listFiles(dir) {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? listFiles(full) : [full];
    });
}

function u16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

const files = listFiles(distDir);
if (!files.some((f) => f.endsWith('manifest.json'))) {
  throw new Error('dist/manifest.json not found. Run `npm run build` first.');
}

const localParts = [];
const centralParts = [];
let offset = 0;

for (const file of files) {
  const name = Buffer.from(relative(distDir, file).split(sep).join('/'), 'utf8');
  const data = readFileSync(file);
  const deflated = deflateRawSync(data, { level: 9 });
  // Already-compressed files (PNG) are stored as-is when deflate would not make them smaller.
  const method = deflated.length < data.length ? 8 : 0;
  const compressed = method === 8 ? deflated : data;
  const crc = crc32(data);

  const local = Buffer.concat([
    u32(0x04034b50),
    u16(20),
    u16(0x0800), // UTF-8 file names
    u16(method),
    u16(DOS_TIME),
    u16(DOS_DATE),
    u32(crc),
    u32(compressed.length),
    u32(data.length),
    u16(name.length),
    u16(0),
    name,
  ]);
  localParts.push(local, compressed);

  centralParts.push(
    Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(method),
      u16(DOS_TIME),
      u16(DOS_DATE),
      u32(crc),
      u32(compressed.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]),
  );
  offset += local.length + compressed.length;
}

const central = Buffer.concat(centralParts);
const end = Buffer.concat([
  u32(0x06054b50),
  u16(0),
  u16(0),
  u16(files.length),
  u16(files.length),
  u32(central.length),
  u32(offset),
  u16(0),
]);

mkdirSync(releaseDir, { recursive: true });
const outFile = resolve(releaseDir, `warera-battle-planner-${version}.zip`);
writeFileSync(outFile, Buffer.concat([...localParts, central, end]));
console.log(`Packaged ${files.length} files into ${relative(root, outFile).split(sep).join('/')}`);
