/*
 * generate-icons.js — produces valid PNG icons (16/48/128) with no npm deps.
 *
 * It draws a rounded olive/moss square with three descending warm-gold bars
 * (a stylised network waterfall), then encodes a real PNG using only Node's
 * built-in `zlib`. Run:  node icons/generate-icons.js
 */
'use strict';

const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

// ---- palette (RGBA) --------------------------------------------------------
const MOSS = [85, 107, 47, 255]; // #556B2F background
const MOSS_DARK = [61, 79, 34, 255]; // subtle edge
const GOLD = [212, 160, 23, 255]; // #D4A017 waterfall bars
const COPPER = [184, 115, 51, 255]; // #B87333 accent bar

// ---- tiny CRC32 for PNG chunks --------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Add a filter byte (0 = none) at the start of every scanline.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- drawing ---------------------------------------------------------------
function draw(size) {
  const buf = Buffer.alloc(size * size * 4); // transparent by default
  const radius = Math.round(size * 0.2);

  const set = (x, y, [r, g, b, a]) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  };

  const insideRounded = (x, y) => {
    // rounded-rectangle mask
    const rx = Math.min(x, size - 1 - x);
    const ry = Math.min(y, size - 1 - y);
    if (rx >= radius || ry >= radius) return true;
    const dx = radius - rx;
    const dy = radius - ry;
    return dx * dx + dy * dy <= radius * radius;
  };

  // background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!insideRounded(x, y)) continue;
      // slight vertical gradient toward the darker edge
      const edge = y > size * 0.7;
      set(x, y, edge ? MOSS_DARK : MOSS);
    }
  }

  // three descending bars (the waterfall)
  const bars = [
    { x0: 0.2, x1: 0.7, y0: 0.24, y1: 0.4, c: GOLD },
    { x0: 0.32, x1: 0.78, y0: 0.44, y1: 0.6, c: COPPER },
    { x0: 0.24, x1: 0.6, y0: 0.64, y1: 0.8, c: GOLD },
  ];
  for (const b of bars) {
    const x0 = Math.round(b.x0 * size);
    const x1 = Math.round(b.x1 * size);
    const y0 = Math.round(b.y0 * size);
    const y1 = Math.round(b.y1 * size);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (insideRounded(x, y)) set(x, y, b.c);
      }
    }
  }

  return encodePng(size, size, buf);
}

for (const size of [16, 48, 128]) {
  const out = path.join(__dirname, `icon${size}.png`);
  fs.writeFileSync(out, draw(size));
  process.stdout.write(`wrote ${out}\n`);
}
