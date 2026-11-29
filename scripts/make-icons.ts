// Draws FireLight's home-screen icons (a copper flame on the dark app colour)
// and writes PNGs to public/icons. No image libraries: a tiny PNG encoder and
// 4x4 supersampling. Run: node scripts/make-icons.ts

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

type RGB = [number, number, number];
const BG: RGB = [0x24, 0x22, 0x20];
const COPPER: RGB = [0xe5, 0xad, 0x80];
const CREAM: RGB = [0xf1, 0xeb, 0xe0];

/** Teardrop pointing up: a circle plus the cone to a tip above it. */
function inTeardrop(x: number, y: number, cx: number, cy: number, r: number, tipY: number): boolean {
  const dx = x - cx;
  const dy = y - cy;
  if (dx * dx + dy * dy <= r * r) return true;
  // Triangle from the tip to the two points where its sides touch the circle.
  const d = cy - tipY;
  const t = Math.sqrt(d * d - r * r);
  const alpha = Math.asin(r / d);
  const px = t * Math.sin(alpha);
  const py = tipY + t * Math.cos(alpha);
  return inTriangle(x, y, cx, tipY, cx - px, py, cx + px, py);
}

function inTriangle(x: number, y: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const s1 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const s2 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
  const s3 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}

function colourAt(u: number, v: number, scale: number): RGB {
  // Shape coordinates are in a unit square; `scale` shrinks the motif for maskable icons.
  const x = 0.5 + (u - 0.5) / scale;
  const y = 0.5 + (v - 0.5) / scale;
  if (inTeardrop(x, y, 0.5, 0.6, 0.22, 0.12)) {
    if (inTeardrop(x, y, 0.5, 0.7, 0.1, 0.42)) return CREAM;
    return COPPER;
  }
  return BG;
}

function render(size: number, scale: number): Buffer {
  const samples = 4;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let py = 0; py < size; py += 1) {
    raw[py * (size * 3 + 1)] = 0;
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const [cr, cg, cb] = colourAt((px + (sx + 0.5) / samples) / size, (py + (sy + 0.5) / samples) / size, scale);
          r += cr;
          g += cg;
          b += cb;
        }
      }
      const n = samples * samples;
      const offset = py * (size * 3 + 1) + 1 + px * 3;
      raw[offset] = Math.round(r / n);
      raw[offset + 1] = Math.round(g / n);
      raw[offset + 2] = Math.round(b / n);
    }
  }
  return png(size, raw);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size: number, raw: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const out = path.resolve(import.meta.dirname, "../public/icons");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "icon-192.png"), render(192, 1));
writeFileSync(path.join(out, "icon-512.png"), render(512, 1));
// Maskable icons keep the motif inside the central safe zone.
writeFileSync(path.join(out, "icon-maskable-512.png"), render(512, 0.72));
writeFileSync(path.join(out, "apple-touch-icon.png"), render(180, 0.86));
writeFileSync(path.join(out, "favicon-32.png"), render(32, 1));
process.stdout.write(`Icons written to ${out}\n`);
