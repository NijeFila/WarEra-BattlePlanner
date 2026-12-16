/**
 * Renders the extension icon into `public/icons/` at every size Chrome uses.
 *
 * The artwork is defined procedurally (rounded tile, curved attack arrow, origin marker) and rasterized
 * with supersampling, so the icons can be regenerated without design tools:
 *
 *   node scripts/generate-icons.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const SUPERSAMPLE = 4;
const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

// ---------------------------------------------------------------------------------------------
// Geometry (all coordinates normalized to the unit square, y pointing down)
// ---------------------------------------------------------------------------------------------

const ARROW_START = [0.25, 0.75];
const ARROW_CONTROL = [0.3, 0.3];
const ARROW_END = [0.7, 0.32];

function quadPoint(t) {
  const u = 1 - t;
  return [
    u * u * ARROW_START[0] + 2 * u * t * ARROW_CONTROL[0] + t * t * ARROW_END[0],
    u * u * ARROW_START[1] + 2 * u * t * ARROW_CONTROL[1] + t * t * ARROW_END[1],
  ];
}

const CURVE = Array.from({ length: 65 }, (_, i) => quadPoint(i / 64));

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distToCurve(px, py, upToT) {
  let best = Infinity;
  const last = Math.round(upToT * (CURVE.length - 1));
  for (let i = 0; i < last; i++) {
    const a = CURVE[i];
    const b = CURVE[i + 1];
    best = Math.min(best, distToSegment(px, py, a[0], a[1], b[0], b[1]));
  }
  return best;
}

function insideRoundedRect(px, py, inset, radius) {
  const min = inset;
  const max = 1 - inset;
  const cx = Math.max(min + radius, Math.min(max - radius, px));
  const cy = Math.max(min + radius, Math.min(max - radius, py));
  return Math.hypot(px - cx, py - cy) <= radius && px >= min && px <= max && py >= min && py <= max;
}

function insideTriangle(px, py, a, b, c) {
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const p = [px, py];
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// Arrowhead oriented along the curve tangent at its end.
const tangent = (() => {
  const dx = ARROW_END[0] - ARROW_CONTROL[0];
  const dy = ARROW_END[1] - ARROW_CONTROL[1];
  const len = Math.hypot(dx, dy);
  return [dx / len, dy / len];
})();
const normal = [-tangent[1], tangent[0]];
const HEAD_LENGTH = 0.2;
const HEAD_HALF_WIDTH = 0.13;
const headTip = [ARROW_END[0] + tangent[0] * 0.07, ARROW_END[1] + tangent[1] * 0.07];
const headBase = [headTip[0] - tangent[0] * HEAD_LENGTH, headTip[1] - tangent[1] * HEAD_LENGTH];
const headLeft = [headBase[0] + normal[0] * HEAD_HALF_WIDTH, headBase[1] + normal[1] * HEAD_HALF_WIDTH];
const headRight = [headBase[0] - normal[0] * HEAD_HALF_WIDTH, headBase[1] - normal[1] * HEAD_HALF_WIDTH];

// ---------------------------------------------------------------------------------------------
// Shading
// ---------------------------------------------------------------------------------------------

const lerp = (a, b, t) => a + (b - a) * t;

/** Returns straight (non-premultiplied) RGBA in 0..1 for one sample. */
function sample(px, py, size) {
  const strokeHalf = size <= 16 ? 0.065 : size <= 32 ? 0.055 : 0.048;
  const inset = size <= 16 ? 0 : 0.03;

  if (!insideRoundedRect(px, py, inset, 0.2)) return [0, 0, 0, 0];

  // Tile: vertical gradient, slightly lighter at the top.
  let r = lerp(0.13, 0.06, py);
  let g = lerp(0.16, 0.08, py);
  let b = lerp(0.23, 0.12, py);

  // Faint map grid on the larger sizes.
  if (size >= 48) {
    const gx = Math.abs(((px * 4) % 1) - 0.5);
    const gy = Math.abs(((py * 4) % 1) - 0.5);
    if (gx > 0.47 || gy > 0.47) {
      r += 0.035;
      g += 0.045;
      b += 0.06;
    }
  }

  const paint = (cr, cg, cb) => {
    r = cr;
    g = cg;
    b = cb;
  };

  // Arrow shadow, shaft, then head.
  if (distToCurve(px - 0.012, py - 0.018, 0.92) <= strokeHalf + 0.01) paint(r * 0.45, g * 0.45, b * 0.45);
  if (distToCurve(px, py, 0.92) <= strokeHalf) paint(1, 0.3, 0.3);
  if (insideTriangle(px, py, headTip, headLeft, headRight)) paint(1, 0.3, 0.3);

  // Origin marker: amber disc with a dark ring.
  const d = Math.hypot(px - ARROW_START[0], py - ARROW_START[1]);
  if (d <= 0.11) paint(0.07, 0.08, 0.11);
  if (d <= 0.08) paint(0.98, 0.73, 0.26);

  return [r, g, b, 1];
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const n = SUPERSAMPLE;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const [r, g, b, a] = sample((x + (sx + 0.5) / n) / size, (y + (sy + 0.5) / n) / size, size);
          ar += r * a;
          ag += g * a;
          ab += b * a;
          aa += a;
        }
      }
      const i = (y * size + x) * 4;
      const alpha = aa / (n * n);
      pixels[i] = aa ? Math.round((ar / aa) * 255) : 0;
      pixels[i + 1] = aa ? Math.round((ag / aa) * 255) : 0;
      pixels[i + 2] = aa ? Math.round((ab / aa) * 255) : 0;
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

// ---------------------------------------------------------------------------------------------
// PNG encoding (RGBA, 8 bits per channel, no filtering)
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // color type RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const size of SIZES) {
  writeFileSync(resolve(outDir, `icon-${size}.png`), encodePng(size, render(size)));
}
console.log(`Wrote ${SIZES.map((s) => `icon-${s}.png`).join(', ')} to public/icons/`);
