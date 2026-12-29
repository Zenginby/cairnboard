import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { decodePng, encodeIndexed } from '../scripts/lib/scene-png.mjs';
import { generateScene, MODES, PARTS } from '../scripts/scene-build.mjs';

const sceneDir = new URL('../src/styles/scene/', import.meta.url);
const [light, dark] = MODES.map(generateScene);

test('light and dark mode are one place: only the tent is somewhere the other mode has nothing', () => {
  const moved = new Set();
  for (let i = 0; i < light.parts.length; i++) {
    if (light.parts[i] !== dark.parts[i]) moved.add(PARTS[dark.parts[i]]);
  }
  assert.deepEqual([...moved], ['tent']);
  for (const name of PARTS.filter((part) => part !== 'tent')) {
    assert.ok(light.parts.includes(PARTS.indexOf(name)), `${name} is in the picture`);
  }
});

test('the clouds, the mist and the ripples cover the same pixels in both modes', () => {
  const clear = ({ data }) => Buffer.from(data.filter((_, i) => i % 4 === 3));
  const shared = Object.keys(light.layers).filter((name) => Object.hasOwn(dark.layers, name));
  assert.deepEqual(shared.sort(), ['clouds-far', 'clouds-near', 'mist', 'water']);
  for (const name of shared) {
    assert.equal(Buffer.compare(clear(light.layers[name]), clear(dark.layers[name])), 0, name);
  }
});

test('the committed scene images are what npm run design:scene draws (rerun it, then design:frost)', () => {
  const drawn = [light, dark].flatMap(({ files }, i) => Object.entries(files)
    .map(([suffix, png]) => [`cam-${MODES[i]}${suffix}.png`, png]));
  const committed = readdirSync(sceneDir).filter((name) => name.endsWith('.png') && !name.endsWith('-frost.png'));
  assert.deepEqual(committed.sort(), drawn.map(([name]) => name).sort());
  for (const [name, png] of drawn) {
    // Pixels, not bytes: another zlib may pack the same picture differently.
    const [file, fresh] = [decodePng(readFileSync(new URL(name, sceneDir))), decodePng(png)];
    assert.deepEqual([file.width, file.height, file.channels], [fresh.width, fresh.height, fresh.channels], name);
    assert.equal(Buffer.compare(file.pixels, fresh.pixels), 0, `${name} is out of date`);
  }
});

test('a frame never shows an edge of its neighbor: its first and last row are clear', () => {
  for (const [name, { width, height, data }] of [light, dark].flatMap(({ layers }) => Object.entries(layers))) {
    if (!['water', 'stars', 'birds'].includes(name)) continue;
    const rows = height / 8;
    for (let frame = 0; frame < 8; frame++) {
      for (const row of [frame * rows, (frame + 1) * rows - 1]) {
        const alpha = data.subarray(row * width * 4, (row + 1) * width * 4).filter((_, i) => i % 4 === 3);
        assert.ok(alpha.every((value) => value === 0), `${name}: row ${row}`);
      }
    }
  }
});

test('a color-table PNG gives back the pixels it was made from, at every depth', () => {
  for (const count of [2, 4, 16, 200]) {
    for (const channels of [3, 4]) {
      const pixels = Buffer.alloc(23 * 9 * channels);
      for (let i = 0; i < 23 * 9; i++) {
        const color = i % (count - (channels - 3));
        const clear = channels === 4 && i % 7 === 0;
        if (!clear) pixels.set([color, 255 - color, color * 3 & 255, 255].slice(0, channels), i * channels);
      }
      const image = decodePng(encodeIndexed(23, 9, pixels, channels));
      assert.deepEqual([image.width, image.height, image.channels], [23, 9, channels]);
      assert.equal(Buffer.compare(image.pixels, pixels), 0, `${count} colors, ${channels} channels`);
    }
  }
  const half = Buffer.from([1, 2, 3, 128]);
  assert.throws(() => encodeIndexed(1, 1, half, 4), /neither opaque nor clear/u);
});
