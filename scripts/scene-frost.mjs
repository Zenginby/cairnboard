// Frosted copies of the Cam scene: src/styles/scene/cam-<mode>-frost.png.
//
// glass.css paints a glass box as its surface tint over cam-<mode>-frost.png instead of asking the browser for a live
// backdrop blur (which costs a software compositor most of its frame time while the page scrolls). The frost is the
// base scene with the same blur and saturation the live filter used, so a box shows the same colours as before.
// Blur and saturation are read from glass.css (--glass-blur, --glass-saturate, --scene-min-width), so editing them
// there and running `npm run design:frost` is the whole workflow. Run `npm run design:scene` first when the base
// scene itself changes. Dependency-free (node:zlib); the output is deterministic, test/scene-frost.test.mjs checks it.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sceneDir = join(root, 'src/styles/scene');
const SOURCE_WIDTH = 720; // The base scene is drawn from this many pixels across (scripts/scene-build.mjs).
export const MODES = ['light', 'dark'];

/** The blur radius (px), saturation (factor) and minimum drawn width (px) glass.css gives each mode. */
export function frostSettings(css) {
  const block = (selector) => {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) throw new Error(`glass.css has no ${selector} block`);
    return css.slice(start, css.indexOf('}', start));
  };
  const read = (text, name, unit) => {
    const match = new RegExp(`${name}:\\s*([\\d.]+)${unit}`, 'u').exec(text);
    if (!match) throw new Error(`glass.css does not set ${name}`);
    return Number(match[1]);
  };
  const light = block('[data-theme="cam"]');
  const dark = block('[data-theme="cam"][data-mode="dark"]');
  const minWidth = read(light, '--scene-min-width', 'px');
  return Object.fromEntries([['light', light], ['dark', dark]].map(([mode, text]) => [mode, {
    blur: read(text, '--glass-blur', 'px'),
    saturate: read(text, '--glass-saturate', '%') / 100,
    minWidth,
  }]));
}

export function decodePng(buffer) {
  let offset = 8;
  let width; let height; let channels;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || ![2, 6].includes(body[9]) || body[12] !== 0) throw new Error('unsupported PNG format');
      channels = body[9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a
        : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter]) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** Gaussian blur of a float RGB image, edges clamped (the nearest pixel repeats past the border). */
function blur({ width, height, data }, sigma) {
  const radius = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b, 0);
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const pass = (source, horizontal) => {
    const out = new Float32Array(source.length);
    const [major, minor] = horizontal ? [width, height] : [height, width];
    for (let line = 0; line < minor; line++) {
      for (let pos = 0; pos < major; pos++) {
        for (let channel = 0; channel < 3; channel++) {
          let total = 0;
          for (let k = -radius; k <= radius; k++) {
            const at = Math.min(major - 1, Math.max(0, pos + k));
            const index = horizontal ? (line * width + at) * 3 + channel : (at * width + line) * 3 + channel;
            total += source[index] * kernel[k + radius];
          }
          out[horizontal ? (line * width + pos) * 3 + channel : (pos * width + line) * 3 + channel] = total;
        }
      }
    }
    return out;
  };
  return { width, height, data: pass(pass(data, true), false) };
}

/** The CSS saturate() matrix (Filter Effects 1), applied to sRGB values like the browser's filter does. */
function saturate(image, s) {
  const m = [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
  const { data } = image;
  for (let i = 0; i < data.length; i += 3) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    data[i] = m[0] * r + m[1] * g + m[2] * b;
    data[i + 1] = m[3] * r + m[4] * g + m[5] * b;
    data[i + 2] = m[6] * r + m[7] * g + m[8] * b;
  }
  return image;
}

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

/** An 8-bit RGB PNG; each row takes whichever of the Sub, Up and Paeth filters leaves the smallest residue. */
function encodePng(width, height, pixels) {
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
        const p = a + b - c;
        const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a
          : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
        row[x] = (pixels[y * stride + x] - [0, a, b, 0, paeth][filter]) & 0xff;
        cost += row[x] < 128 ? row[x] : 256 - row[x];
      }
      return { filter, row, cost };
    });
    const best = candidates.reduce((a, b) => (b.cost < a.cost ? b : a));
    raw[y * (stride + 1)] = best.filter;
    best.row.copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** The frosted PNG for one base scene: blur (scene pixels = screen px / drawn scale), then saturate. */
export function frostPng(base, { blur: blurPx, saturate: factor, minWidth }) {
  const { width, height, channels, pixels } = decodePng(base);
  const data = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) data[i * 3 + c] = pixels[i * channels + c];
  // The scene is drawn at least minWidth wide, so one scene pixel is minWidth / 720 screen pixels or more.
  const frosted = saturate(blur({ width, height, data }, blurPx / (minWidth / SOURCE_WIDTH)), factor);
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(frosted.data[i])));
  return encodePng(width, height, out);
}

export function buildFrost(dir = sceneDir, cssFile = join(root, 'src/styles/glass.css')) {
  const settings = frostSettings(readFileSync(cssFile, 'utf8'));
  return Object.fromEntries(MODES.map((mode) =>
    [`cam-${mode}-frost.png`, frostPng(readFileSync(join(dir, `cam-${mode}.png`)), settings[mode])]));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const [name, png] of Object.entries(buildFrost())) {
    writeFileSync(join(sceneDir, name), png);
    console.log(`${name}: ${statSync(join(sceneDir, name)).size} bytes`);
  }
}
