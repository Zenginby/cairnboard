// Frosted copies of the Cam scene: src/styles/scene/cam-<mode>-frost.png.
//
// glass.css paints a glass box as its surface tint over cam-<mode>-frost.png instead of asking the browser for a live
// backdrop blur (which costs a software compositor most of its frame time while the page scrolls). The frost is the
// base scene with the same blur and saturation the live filter used, so a box shows the same colours as before.
// Blur and saturation are read from glass.css (--glass-blur, --glass-saturate, --scene-min-width), so editing them
// there and running `npm run design:frost` is the whole workflow. Run `npm run design:scene` first when the base
// scene itself changes. Dependency-free; the output is deterministic, test/scene-frost.test.mjs checks it.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodeRgb } from './lib/scene-png.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sceneDir = join(root, 'src/styles/scene');
const SOURCE_WIDTH = 1280; // The base scene is drawn from this many pixels across (scripts/scene-build.mjs).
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

/** The frosted PNG for one base scene: blur (scene pixels = screen px / drawn scale), then saturate. */
export function frostPng(base, { blur: blurPx, saturate: factor, minWidth }) {
  const { width, height, channels, pixels } = decodePng(base);
  const data = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) data[i * 3 + c] = pixels[i * channels + c];
  // Except on a phone, the scene is drawn at least minWidth wide, so one scene pixel is minWidth / 1280 screen pixels
  // or more.
  const frosted = saturate(blur({ width, height, data }, blurPx / (minWidth / SOURCE_WIDTH)), factor);
  // The blur leaves nothing finer than a few pixels, so half the size looks the same and is a quarter of the file.
  const [halfWidth, halfHeight] = [width / 2, height / 2];
  const out = Buffer.alloc(halfWidth * halfHeight * 3);
  for (let y = 0; y < halfHeight; y++) {
    for (let x = 0; x < halfWidth; x++) {
      for (let c = 0; c < 3; c++) {
        const at = (y * 2 * width + x * 2) * 3 + c;
        const sum = frosted.data[at] + frosted.data[at + 3] + frosted.data[at + width * 3]
          + frosted.data[at + width * 3 + 3];
        out[(y * halfWidth + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(sum / 4)));
      }
    }
  }
  return encodeRgb(halfWidth, halfHeight, out);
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
