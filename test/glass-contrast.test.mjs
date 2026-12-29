import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDesign, readDesignSources } from '../scripts/lib/design-tokens.mjs';
import { decodePng } from '../scripts/lib/scene-png.mjs';

// The design.md contrast lint reads a translucent color as if it were opaque, so the glass tokens are checked here:
// each glass layer is composited over every color of its theme's scene image (and over the layers it sits on),
// and every text color used on it must keep 4.5:1. Text never sits on the bare scene.
const root = fileURLToPath(new URL('../', import.meta.url));
const sceneDir = new URL('../src/styles/scene/', import.meta.url);

// Which glass layers sit under each glass background, nearest first.
const under = {
  'glass-surface': [],
  'glass-material': [],
  'glass-column': [],
  'glass-surface-inset': ['glass-surface'],
  'glass-surface-inset-2': ['glass-surface'],
  'glass-row-hover': ['glass-surface'],
  'glass-card': ['glass-column'],
  'glass-pill-bg': ['glass-material'],
  'glass-pill-indicator': ['glass-pill-bg', 'glass-material'],
};
// Text pairs that have no component of their own because their background is a mark.
const extraPairs = [['glass-row-hover', 'text'], ['glass-row-hover', 'text-3'], ['glass-row-hover', 'link']];

function parseColor(value) {
  const hex = /^#([\da-f]{6})$/iu.exec(value);
  if (hex) return [...hex[1].match(/../gu).map((c) => parseInt(c, 16)), 1];
  const rgba = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/u.exec(value);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`unsupported color ${value}`);
}

function over([r, g, b, a], [br, bg, bb]) {
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Unique colors of one scene image. Transparent pixels are skipped; a half-transparent one would blend with the layer
// below into a color this test cannot see.
function pngColors(buffer) {
  const { channels, pixels } = decodePng(buffer);
  const colors = new Map();
  for (let i = 0; i < pixels.length; i += channels) {
    if (channels === 4 && pixels[i + 3] === 0) continue;
    if (channels === 4 && pixels[i + 3] !== 255) throw new Error('scene layer pixels must be opaque or transparent');
    colors.set((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2], [pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  return [...colors.values()];
}

// The base image, its frosted copy (what boxes sit on) and every layer glass.css moves over it (clouds, water, mist,
// stars, birds).
function sceneColors(mode) {
  const files = readdirSync(sceneDir).filter((name) => new RegExp(`^cam-${mode}(?:-[a-z-]+)?\\.png$`, 'u').test(name));
  const colors = new Map(files.flatMap((name) => pngColors(readFileSync(new URL(name, sceneDir))))
    .map((rgb) => [rgb.join(), rgb]));
  return { files, colors: [...colors.values()] };
}

const themes = (await readDesignSources(root)).map(parseDesign);
const glassThemes = themes.filter(({ colors }) =>
  parseColor(colors['glass-surface'])[3] < 1);

test('only themes with a scene image use translucent glass backgrounds', () => {
  assert.deepEqual(glassThemes.map(({ file }) => basename(file, '.md')).sort(), ['cam', 'cam-dark']);
  for (const { file } of glassThemes) {
    const mode = basename(file, '.md').endsWith('-dark') ? 'dark' : 'light';
    assert.ok(existsSync(new URL(`cam-${mode}.png`, sceneDir)), `${file}: scene image cam-${mode}.png is missing`);
    const layers = ['', '-clouds-far', '-clouds-near', '-frost', '-mist', '-water'];
    layers.push(mode === 'dark' ? '-stars' : '-birds');
    assert.deepEqual(sceneColors(mode).files.sort(), layers.map((layer) => `cam-${mode}${layer}.png`).sort(),
      `${file}: scene layers`);
  }
});

for (const theme of glassThemes) {
  test(`${theme.file}: text on glass keeps 4.5:1 over every scene color`, () => {
    const mode = basename(theme.file, '.md').endsWith('-dark') ? 'dark' : 'light';
    const scene = sceneColors(mode).colors;
    const token = (ref) => parseColor(theme.colors[ref.replace(/^\{colors\.|\}$/gu, '')]);
    const pairs = Object.values(theme.components)
      .filter(({ backgroundColor, textColor }) => textColor && /^\{colors\.glass-/u.test(backgroundColor))
      .map(({ backgroundColor, textColor }) => [backgroundColor.slice(8, -1), textColor.slice(8, -1)]);
    assert.ok(pairs.length >= 10, 'glass component pairs are missing');
    const failures = [];
    for (const [background, text] of [...pairs, ...extraPairs]) {
      assert.ok(Object.hasOwn(under, background), `${background}: unknown glass layer stack`);
      let worst = Infinity;
      for (const pixel of scene) {
        const backdrop = [...under[background]].reverse().reduce((color, layer) => over(token(layer), color), pixel);
        const surface = over(token(background), backdrop);
        worst = Math.min(worst, contrast(over(token(text), surface), surface));
      }
      if (worst < 4.5) failures.push(`${text} on ${background}: ${worst.toFixed(2)}:1`);
    }
    assert.deepEqual(failures, []);
  });
}
