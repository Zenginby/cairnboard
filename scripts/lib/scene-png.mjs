// PNG reading and writing for the scene scripts, dependency-free (node:zlib). The same input always gives the same
// bytes, so the committed images can be checked against the scripts.
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let c = 0xffffffff;
  for (const byte of body) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([length, body, crc]);
}

function file(width, height, depth, colorType, chunks) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colorType;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), ...chunks.map(([type, data]) => chunk(type, data)),
    chunk('IEND', Buffer.alloc(0))]);
}

// The PNG row predictors: none, left, up, average, Paeth.
function predict(filter, a, b, c) {
  if (filter === 4) {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }
  const value = [0, a, b, (a + b) >> 1][filter];
  if (value === undefined) throw new Error(`unknown PNG filter ${filter}`);
  return value;
}

/** Pixels of a PNG without interlacing: 8-bit RGB or RGBA, or a color table (given back as RGB, or RGBA with tRNS). */
export function decodePng(buffer) {
  const chunks = {};
  const data = [];
  for (let offset = 8; offset < buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IDAT') data.push(body);
    else chunks[type] = body;
    offset += 12 + length;
  }
  const { IHDR: header, PLTE: table, tRNS: alpha } = chunks;
  const [width, height, depth, colorType] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8], header[9]];
  const indexed = colorType === 3;
  if (![2, 3, 6].includes(colorType) || (!indexed && depth !== 8) || header[12] !== 0) {
    throw new Error('unsupported PNG format');
  }
  const samples = indexed ? 1 : colorType === 2 ? 3 : 4;
  const stride = indexed ? Math.ceil((width * depth) / 8) : width * samples;
  const raw = inflateSync(Buffer.concat(data));
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= samples ? rows[y * stride + x - samples] : 0;
      const b = y > 0 ? rows[(y - 1) * stride + x] : 0;
      const c = x >= samples && y > 0 ? rows[(y - 1) * stride + x - samples] : 0;
      rows[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predict(filter, a, b, c)) & 0xff;
    }
  }
  if (!indexed) return { width, height, channels: samples, pixels: rows };
  const channels = alpha ? 4 : 3;
  const pixels = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      const index = (rows[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
      const at = (y * width + x) * channels;
      table.copy(pixels, at, index * 3, index * 3 + 3);
      if (alpha) pixels[at + 3] = alpha[index] ?? 255;
    }
  }
  return { width, height, channels, pixels };
}

/** An 8-bit RGB PNG; each row takes whichever of the Sub, Up and Paeth filters leaves the smallest residue. */
export function encodeRgb(width, height, pixels) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const candidates = [1, 2, 4].map((filter) => {
      const row = Buffer.alloc(stride);
      let cost = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= 3 ? pixels[y * stride + x - 3] : 0;
        const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
        const c = x >= 3 && y > 0 ? pixels[(y - 1) * stride + x - 3] : 0;
        row[x] = (pixels[y * stride + x] - predict(filter, a, b, c)) & 0xff;
        cost += row[x] < 128 ? row[x] : 256 - row[x];
      }
      return { filter, row, cost };
    });
    const best = candidates.reduce((a, b) => (b.cost < a.cost ? b : a));
    raw[y * (stride + 1)] = best.filter;
    best.row.copy(raw, y * (stride + 1) + 1);
  }
  return file(width, height, 8, 2, [['IDAT', deflateSync(raw, { level: 9 })]]);
}

/** A PNG with a color table, for pictures of at most 256 colors. RGBA pixels must be fully opaque or transparent. */
export function encodeIndexed(width, height, pixels, channels) {
  const colors = new Map();
  if (channels === 4) colors.set(-1, 0); // Index 0 is the transparent one.
  const indexes = new Uint8Array(width * height);
  for (let i = 0; i < indexes.length; i++) {
    const at = i * channels;
    const clear = channels === 4 && pixels[at + 3] === 0;
    if (channels === 4 && !clear && pixels[at + 3] !== 255) throw new Error('a pixel is neither opaque nor clear');
    const key = clear ? -1 : (pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2];
    if (!colors.has(key)) colors.set(key, colors.size);
    if (colors.size > 256) throw new Error('more than 256 colors');
    indexes[i] = colors.get(key);
  }
  const depth = [1, 2, 4, 8].find((bits) => colors.size <= 1 << bits);
  const stride = Math.ceil((width * depth) / 8);
  const raw = Buffer.alloc((stride + 1) * height); // Filter 0: neighbors in the table say nothing about each other.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      raw[y * (stride + 1) + 1 + (bit >> 3)] |= indexes[y * width + x] << (8 - depth - (bit & 7));
    }
  }
  const table = Buffer.from([...colors.keys()].flatMap((key) =>
    (key < 0 ? [0, 0, 0] : [key >> 16, (key >> 8) & 255, key & 255])));
  return file(width, height, depth, 3, [['PLTE', table], ...channels === 4 ? [['tRNS', Buffer.from([0])]] : [],
    ['IDAT', deflateSync(raw, { level: 9 })]]);
}
