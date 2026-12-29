import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePng } from '../scripts/lib/scene-png.mjs';
import { buildFrost, frostSettings, MODES } from '../scripts/scene-frost.mjs';

const sceneDir = new URL('../src/styles/scene/', import.meta.url);
const css = readFileSync(new URL('../src/styles/glass.css', import.meta.url), 'utf8');

test('the frost settings come from glass.css', () => {
  const settings = frostSettings(css);
  assert.deepEqual(settings.light, { blur: 18, saturate: 1.65, minWidth: 2560 });
  assert.deepEqual(settings.dark, { blur: 20, saturate: 1.55, minWidth: 2560 });
});

test('the committed frost images are what npm run design:frost writes (rerun it after editing glass.css)', () => {
  const built = buildFrost();
  assert.deepEqual(Object.keys(built).sort(), MODES.map((mode) => `cam-${mode}-frost.png`).sort());
  for (const [name, png] of Object.entries(built)) {
    assert.ok(Buffer.compare(readFileSync(new URL(name, sceneDir)), png) === 0, `${name} is out of date`);
  }
});

test('a frost image is the base picture blurred: half its size, three channels, far smoother', () => {
  for (const mode of MODES) {
    const base = decodePng(readFileSync(new URL(`cam-${mode}.png`, sceneDir)));
    const frost = decodePng(readFileSync(new URL(`cam-${mode}-frost.png`, sceneDir)));
    assert.deepEqual([frost.width, frost.height, frost.channels], [base.width / 2, base.height / 2, 3]);
    assert.deepEqual([base.width, base.height], [1280, 960], 'the scene is drawn from 1280x960');
    const roughness = (image) => {
      let total = 0;
      for (let y = 0; y < image.height; y++) {
        for (let x = 1; x < image.width; x++) {
          for (let c = 0; c < 3; c++) {
            total += Math.abs(image.pixels[(y * image.width + x) * image.channels + c]
              - image.pixels[(y * image.width + x - 1) * image.channels + c]);
          }
        }
      }
      return total / (image.width * image.height * 3);
    };
    assert.ok(roughness(frost) < roughness(base) / 5, `${mode}: the frost is much smoother than the scene`);
  }
});
