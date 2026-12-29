// Scene images for the Cam theme: a dithered pixel lake under a mountain ridge, with a cairn on the near shore.
// Writes src/styles/scene/cam-<mode>.png (the 1280x960 base) and the layers glass.css moves over it:
// cam-<mode>-clouds-far.png, -clouds-near.png and -mist.png (strips that tile sideways), -water.png (the lake),
// cam-dark-stars.png and cam-light-birds.png (eight frames under each other). Layer pixels are opaque or clear.
// Both modes are one place at two times of day: they share the seed and every shape, so nothing jumps when the mode
// changes. Only the colors differ, and what belongs to the hour: the sky's own lights, the birds and the tent.
// Run with `npm run design:scene`; test/scene-build.test.mjs checks the shared layout and the committed files,
// test/glass-contrast.test.mjs the glass tokens against every pixel color.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeIndexed } from './lib/scene-png.mjs';
import { bayer, clamp01, clouds, crest, mulberry32, noise, pick, pine, stone } from './lib/scene-shapes.mjs';

const WIDTH = 1280;
const HEIGHT = 960;
// Scene coordinates start at the top left corner of what a 1440x900 window shows. Wider windows show more on both
// sides, taller ones more sky and more meadow (--scene-top in glass.css).
const LEFT = -280;
const TOP = -200;
const RIGHT = LEFT + WIDTH;
const BOTTOM = TOP + HEIGHT;
const SEED = 20261114;
export const MODES = ['light', 'dark'];

// Strips that glass.css positions over the base; keep these in step with the numbers there.
// Below the header and board toolbar, which sit on calm sky.
const CLOUDS = { left: LEFT, width: WIDTH, top: 88, height: 76 };
const MIST = { left: LEFT, width: WIDTH, top: 222, height: 46 };
// Frame strips. The first and last row of a frame stay empty, so a frame never shows an edge of its neighbor.
const FRAMES = 8;
const WATER = { left: LEFT, width: WIDTH, top: 242, height: 94 };
// Below the app bar, whose live blur would follow moving stars.
const STARS = { left: LEFT, width: WIDTH, top: 30, height: 58 };
const BIRDS = { left: 0, width: 56, top: 0, height: 18 };

// The darkest and lightest colors bound what glass text has to stay readable over (test/glass-contrast.test.mjs).
const PALETTE = {
  light: {
    sky: ['#c6d5e6', '#d0ddeb', '#dae4ef', '#e4e8ec', '#edeae2', '#f2efe7'],
    cirrus: '#e4e8ec',
    disc: '#f7f3ea',
    discShade: '#f5f0e4',
    halo: ['#f2efe7', '#edeae2'],
    cloud: ['#bfcddd', '#d0dae5', '#e2e6ea', '#f2efe7', '#f7f3ea'],
    farRock: ['#a9bace', '#b4c4d5', '#c3cfdb', '#d6dbde'],
    snow: ['#bccbdc', '#e4e8ec'],
    farHaze: '#d9e1e8',
    midRock: ['#94a8be', '#a0b2c6', '#aebdcd', '#c2cad0'],
    midHaze: '#c3cfdb',
    nearRock: ['#8197ae', '#8c9fb6', '#98aabd', '#aeb9c2'],
    nearHaze: '#aabbcd',
    midTree: ['#8da2b9', '#96a9bf', '#adbac6'],
    nearTree: ['#7b8fa6', '#8398af', '#a0afbb'],
    shoreTree: ['#7b8fa6', '#8296ad', '#a3b1bc'],
    lake: ['#a7b8ca', '#b4c3d4', '#c2d1e2', '#cad7e5', '#bccbda'],
    ripple: '#dae4ef',
    glint: '#f2efe7',
    mist: '#e1e7ec',
    ground: ['#8a9eb5', '#98abc0', '#a5b6c9', '#b1c0d1', '#a8b8cb'],
    rim: '#c6d0d8',
    blade: ['#8499b0', '#b9c5d0'],
    flower: '#f2efe7',
    path: ['#a5b6c9', '#bac6d2', '#c9d1d7'],
    stone: ['#7b8fa6', '#8c9db0', '#a5b1bd', '#c3c9cc', '#dcdcd6'],
  },
  dark: {
    sky: ['#0a101b', '#0e1626', '#142035', '#1b2a44', '#233554', '#273a58'],
    star: ['#273a58', '#334a6e', '#4d6282'],
    disc: '#4d6282',
    discShade: '#3f5374',
    halo: ['#2c4163', '#233554'],
    cloud: ['#1a2840', '#22334f', '#2c4163', '#3a5278', '#4a6085'],
    farRock: ['#121c2e', '#17243a', '#1f2f49', '#2c4163'],
    snow: ['#22334f', '#46597c'],
    farHaze: '#1d2d48',
    midRock: ['#0d1524', '#111b2d', '#17243a', '#22334f'],
    midHaze: '#17243a',
    nearRock: ['#080d16', '#0b121e', '#0f1828', '#1a2840'],
    nearHaze: '#101a2b',
    midTree: ['#0b121e', '#0e1727', '#1d2c44'],
    nearTree: ['#070b13', '#0a101b', '#1a2840'],
    shoreTree: ['#070b13', '#090e18', '#1f2f49'],
    lake: ['#0f1827', '#142035', '#192841', '#1b2a44', '#142035'],
    ripple: '#22334f',
    glint: '#46597c',
    mist: '#1b2a44',
    ground: ['#080d16', '#0c1422', '#101a2b', '#131e32', '#0d1524'],
    rim: '#1d2c44',
    blade: ['#080d16', '#1b2a44'],
    flower: '#22334f',
    path: ['#131e32', '#1a2840', '#22334f'],
    stone: ['#070b13', '#101a2b', '#1d2c44', '#2f4364', '#46597c'],
    ember: ['#2a2430', '#4a3530', '#74492a', '#84542a'],
    cloth: ['#131e32', '#1d2c44', '#2c4163'],
  },
};

const rgbOf = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const indexOf = (x, y) => (y - TOP) * WIDTH + x - LEFT;
const paletteOf = (mode) => Object.fromEntries(Object.entries(PALETTE[mode])
  .map(([name, value]) => [name, Array.isArray(value) ? value.map(rgbOf) : rgbOf(value)]));

// What each base pixel belongs to, so a test can compare the two modes' layouts.
export const PARTS = ['sky', 'far ridge', 'middle ridge', 'middle trees', 'near ridge', 'near trees', 'far cairn',
  'lake', 'ground', 'plants', 'path', 'shore trees', 'cairn', 'tent'];

// The base picture: put() draws one pixel and notes the part it belongs to.
function makeCanvas() {
  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);
  const parts = new Uint8Array(WIDTH * HEIGHT);
  let part = 0;
  const canvas = {
    rgb,
    parts,
    begin(name) { part = PARTS.indexOf(name); },
    put(x, y, color) {
      if (x < LEFT || x >= RIGHT || y < TOP || y >= BOTTOM) return;
      rgb.set(color, indexOf(x, y) * 3);
      parts[indexOf(x, y)] = part;
    },
  };
  return canvas;
}

// A clear RGBA layer; set() makes one pixel opaque.
function makeLayer({ left, width, top, height }) {
  const data = Buffer.alloc(width * height * 4);
  const set = (x, y, color) => {
    if (x < left || x >= left + width || y < top || y >= top + height) return;
    data.set([...color, 255], ((y - top) * width + x - left) * 4);
  };
  return { width, height, data, set };
}

// FRAMES pictures of one layer under each other. turn runs from 0 to one full circle, so sines close the loop.
function frameStrip(box, draw) {
  const frames = Array.from({ length: FRAMES }, (_, frame) => {
    const layer = makeLayer(box);
    draw(layer.set, (frame / FRAMES) * 2 * Math.PI, frame);
    return layer.data;
  });
  return { width: box.width, height: box.height * FRAMES, data: Buffer.concat(frames) };
}

const ageAt = (frame, born) => (frame - born + FRAMES) % FRAMES;
const NEXT_TO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DISC = { x: 62, y: 112, r: 11 }; // The sun by day, the moon by night.

// The lines the picture hangs on: where each ridge, the lake and the near ground begin at every x.
function sceneLines(rng) {
  const n = noise(rng(20));
  const shore = (x) => 320 + Math.sin(x * 0.014 + 1.1) * 8 + Math.cos(x * 0.032) * 3 + n.one(x * 0.09 + 300) * 3;
  return {
    n,
    far: crest(n, 200, 52, 74, 0.8),
    mid: crest(n, 214, 34, 92, 0.35),
    near: crest(noise(rng(21)), 236, 26, 110, 0.15),
    lakeTop: (x) => 246 + Math.sin(x * 0.021 + 0.7) * 1.6,
    shore,
    swells: [
      { line: shore, lift: 0 },
      { line: (x) => 366 + Math.sin(x * 0.011 + 2.4) * 13 + n.one(x * 0.07 + 90) * 4, lift: 0.16 },
      { line: (x) => 432 + Math.sin(x * 0.013 + 5.2) * 15 + n.one(x * 0.06 + 160) * 4, lift: 0.05 },
      { line: (x) => 520 + Math.sin(x * 0.01 + 0.6) * 17 + n.one(x * 0.05 + 230) * 5, lift: 0.14 },
      { line: (x) => 612 + Math.sin(x * 0.009 + 3.7) * 20 + n.one(x * 0.05 + 310) * 5, lift: 0.07 },
      { line: (x) => 700 + Math.sin(x * 0.008 + 1.9) * 18 + n.one(x * 0.04 + 390) * 6, lift: 0.12 },
    ],
  };
}

function drawSky({ dark, colors, rng, put, lines: { n } }) {
  for (let y = TOP; y < 260; y++) {
    for (let x = LEFT; x < RIGHT; x++) {
      let color = pick(colors.sky, y / 190, x, y);
      if (dark) { // The milky way, a faint band across the upper right.
        const band = 1 - Math.abs((x - 470) * 0.34 + (y - 40)) / 26 + (n.two(x * 0.05, y * 0.08) - 0.5) * 1.1;
        if (y < 120 && band * 0.5 * Math.min(1, 1 - y / 130) > bayer(x, y)) {
          color = colors.sky[Math.max(2, 2 + Math.floor(y / 70))];
        }
      } else if (y > TOP + 30 && y < 100) { // Thin high cirrus.
        const streak = n.two(x * 0.012 + y * 0.03, y * 0.2) - (y < 10 ? 0.7 : 0.62); // Sparser high up.
        if (streak * 2.2 > bayer(x, y)) color = colors.cirrus;
      }
      const away = Math.hypot(x - DISC.x, y - DISC.y) - DISC.r;
      const glow = 1 - away / (dark ? 17 : 26);
      if (away > 0 && glow * 0.9 > bayer(x, y)) color = colors.halo[glow > 0.55 ? 0 : 1];
      put(x, y, color);
    }
  }
  if (dark) drawStars({ colors, put, rand: rng(1) });
  const craters = [[-3, -3, 3.2], [4, 1, 2.6], [-2, 5, 2.1], [5, -5, 1.6], [-7, 1, 1.4]];
  for (let y = -DISC.r; y <= DISC.r; y++) {
    for (let x = -DISC.r; x <= DISC.r; x++) {
      if (Math.hypot(x, y) > DISC.r + 0.3) continue;
      const shaded = dark ? craters.some(([cx, cy, r]) => Math.hypot(x - cx, y - cy) < r) : x + y > 9;
      put(DISC.x + x, DISC.y + y, shaded ? colors.discShade : colors.disc);
    }
  }
}

function drawStars({ colors, put, rand }) {
  for (let i = 0; i < 380; i++) { // Dust along the milky way.
    const t = rand() * 660 - 130;
    const y = Math.round(40 - t * 0.34 + (rand() + rand() - 1) * 24);
    if (y > TOP + 2 && y < 118) put(Math.round(470 + t), y, colors.star[rand() < 0.8 ? 0 : 1]);
  }
  for (let i = 0; i < 1050; i++) {
    const x = LEFT + Math.floor(rand() * WIDTH);
    const y = TOP + 3 + Math.floor(rand() ** 1.15 * (118 - TOP));
    const size = rand();
    put(x, y, colors.star[size < 0.55 ? 0 : size < 0.86 ? 1 : 2]);
    if (size > 0.965) for (const [dx, dy] of NEXT_TO) put(x + dx, y + dy, colors.star[0]);
  }
}

// A ridge, lit where it faces the sun or moon on the left and hazy toward its foot.
function drawRidge({ dark, put, lines: { n } }, line, { rock, haze, depth, grain, snow }) {
  for (let x = LEFT; x < RIGHT; x++) {
    const top = Math.round(line(x));
    for (let y = top; y < 262; y++) {
      const down = y - top;
      const lit = x - down * 0.35 + (n.two(x * 0.06, y * 0.13 + 40) - 0.5) * 9;
      const slope = line(lit + 2.5) - line(lit - 2.5) + (n.two(x * 0.17, y * 0.21) - 0.5) * grain;
      let color = pick(rock, 0.4 - slope * 0.17 + (down === 0 ? 0.25 : 0), x, y);
      if (snow && y < 169 + (n.one(x * 0.21 + 77) - 0.5) * 20 - slope * 1.4) {
        color = down === 0 && !dark ? rock[2] : slope < 0.35 ? snow[1] : snow[0];
      }
      if (clamp01((down - depth * 0.25) / depth) ** 1.3 * 0.95 > bayer(x, y)) color = haze;
      put(x, y, color);
    }
  }
}

// Pines along a ridge, tallest first. A group is [from x, to x, how many, lowest, tallest].
function drawForest({ put }, rand, line, tones, groups) {
  const trees = groups.flatMap(([from, to, count, low, high]) => Array.from({ length: count }, () =>
    ({ x: Math.round(from + rand() * (to - from)), h: Math.round(low + rand() * (high - low)) })));
  for (const { x, h } of trees.sort((a, b) => b.h - a.h)) {
    pine(put, rand, x, Math.round(line(x)) + 3 + Math.floor(rand() * 3), h, tones);
  }
}

// Stones on top of each other: [x, y, half width, half height, extra light], from the cairn's foot up.
function drawCairn({ put, colors }, x, y, stones) {
  for (const [dx, dy, rx, ry, light] of stones) stone(put, x + dx, y + dy, rx, ry, colors.stone, light);
}

function drawMountains(scene) {
  const { canvas, colors, rng, lines: { far, mid, near } } = scene;
  canvas.begin('far ridge');
  drawRidge(scene, far, { rock: colors.farRock, haze: colors.farHaze, depth: 30, grain: 3.2, snow: colors.snow });
  canvas.begin('middle ridge');
  drawRidge(scene, mid, { rock: colors.midRock, haze: colors.midHaze, depth: 26, grain: 2.2 });
  canvas.begin('middle trees');
  drawForest(scene, rng(2), mid, colors.midTree,
    [[0, 100, 30, 4, 8], [150, 250, 26, 4, 8], [330, 420, 20, 4, 7], [470, 590, 32, 4, 9], [630, 719, 26, 4, 9]]);
  drawForest(scene, rng(12), mid, colors.midTree,
    [[LEFT, -190, 26, 4, 8], [-150, -30, 34, 4, 9], [760, 880, 32, 4, 8], [920, RIGHT - 1, 22, 4, 9]]);
  canvas.begin('near ridge');
  drawRidge(scene, near, { rock: colors.nearRock, haze: colors.nearHaze, depth: 26, grain: 1.6 });
  canvas.begin('near trees');
  drawForest(scene, rng(3), near, colors.nearTree,
    [[0, 46, 16, 8, 15], [78, 210, 34, 7, 14], [270, 350, 20, 7, 13], [480, 612, 34, 7, 15], [676, 719, 13, 8, 16]]);
  drawForest(scene, rng(13), near, colors.nearTree, [[LEFT, -205, 24, 7, 15], [-160, -70, 26, 7, 14],
    [-36, -2, 10, 7, 13], [720, 764, 16, 8, 15], [815, 900, 24, 7, 14], [945, RIGHT - 1, 18, 8, 16]]);
  canvas.begin('far cairn');
  drawCairn(scene, 646, Math.round(near(646)) + 1,
    [[0, 0, 7, 2.4], [1, -4, 5.6, 2.2], [-1, -8, 4.4, 2], [0, -11, 3, 1.7], [1, -14, 1.8, 1.4]]);
}

// The picture above the lake, mirrored, broken into rows and fading toward the near shore.
function drawLake({ canvas, colors, put, lines: { n, lakeTop, shore } }) {
  canvas.begin('lake');
  const above = Buffer.from(canvas.rgb);
  for (let x = LEFT; x < RIGHT; x++) {
    const top = Math.ceil(lakeTop(x));
    const end = shore(x);
    for (let y = top; y < end; y++) {
      const down = y - top;
      const t = down / (end - top);
      let color = pick(colors.lake, t * 1.05, x, y);
      if (0.97 - t * 0.95 - (y % 4 === 3 ? 0.3 : 0) > bayer(x, y)) {
        const sway = Math.round(Math.sin(y * 1.9) * (0.4 + down * 0.045));
        const at = indexOf(Math.min(RIGHT - 1, Math.max(LEFT, x + sway)), top - 2 - Math.round(down * 1.12)) * 3;
        color = above.subarray(at, at + 3);
      }
      if (down === 0 && n.one(x * 0.13 + 500) > 0.42) color = colors.ripple;
      put(x, y, color);
    }
  }
}

// Swells of ground with lit rims.
function drawGround({ canvas, colors, put, lines: { n, swells } }) {
  canvas.begin('ground');
  for (const { line, lift } of swells) {
    for (let x = LEFT; x < RIGHT; x++) {
      const top = Math.ceil(line(x));
      for (let y = top; y < BOTTOM; y++) {
        const down = y - top;
        const rough = (n.two(x * 0.05, y * 0.11 + 9) - 0.5) * 0.28;
        let color = pick(colors.ground, 0.1 + lift + down / 105 + rough, x, y);
        const rim = n.one(x * 0.045 + lift * 900) * 1.1 - 0.28 - down * 0.16;
        if (lift && down < 3 && rim > bayer(x, y)) color = colors.rim;
        if (!lift && down < 2) color = colors.ground[0];
        put(x, y, color);
      }
    }
  }
}

function drawPlants({ canvas, colors, rng, put, lines: { n, shore, swells } }) {
  canvas.begin('plants');
  for (let y = 330; y < BOTTOM; y++) { // Heather in patches.
    for (let x = LEFT; x < RIGHT; x++) {
      const patch = n.two(x * 0.035 + 11, y * 0.07) - 0.6;
      if (y < shore(x) + 9 || patch < 0) continue;
      const tuft = n.two(x * 0.55 + 7, y * 0.8);
      if (tuft * (0.5 + patch * 5) > 0.52) put(x, y, tuft > 0.78 ? colors.ground[2] : colors.ground[0]);
    }
  }
  const rand = rng(5);
  for (let i = 0; i < 3300; i++) { // Grass, more of it along the rims, a few blades with a flower.
    const x = LEFT + Math.floor(rand() * WIDTH);
    const onRim = rand() < 0.55;
    const { line } = swells[1 + Math.floor(rand() * (swells.length - 1))];
    const y = onRim ? Math.round(line(x)) + Math.floor(rand() * 5)
      : Math.round(shore(x)) + 6 + Math.floor(rand() * 430);
    if (y >= BOTTOM || n.two(x * 0.03, y * 0.05) < 0.42) continue;
    const h = 1 + Math.floor(rand() * (y < 520 ? 3 : 4)); // Taller close by.
    const tone = colors.blade[rand() < 0.62 ? 0 : 1];
    for (let k = 0; k < h; k++) put(x, y - k, tone);
    if (h > 1) {
      put(x - 1, y, tone);
      if (rand() > 0.4) put(x + 2, y - 1, tone);
    }
    if (rand() > 0.93) put(x + 1, y - h, colors.flower);
  }
  const pebbles = [[22, 34, 6, 3.4], [31, 37, 3, 2], [118, 52, 7, 4], [560, 40, 6, 3.4], [566, 74, 9, 5],
    [578, 78, 4, 2.4], [702, 44, 5, 3], [330, 60, 6, 3], [84, 96, 9, 5], [668, 110, 10, 5.4],
    [-46, 58, 7, 4], [-128, 92, 9, 5], [-214, 44, 6, 3.2], [-236, 170, 13, 7], [-160, 262, 16, 8.6],
    [-24, 332, 20, 10.6], [240, 232, 14, 7.6], [256, 238, 6, 3.4], [122, 396, 22, 11.6], [410, 304, 18, 9.6],
    [612, 372, 20, 10.6], [762, 176, 12, 6.6], [858, 88, 8, 4.4], [930, 268, 17, 9], [946, 275, 7, 4],
    [806, 350, 21, 11]];
  for (const [x, dy, rx, ry] of pebbles) stone(put, x, shore(x) + dy, rx, ry, colors.stone.slice(0, 4), -0.08);
}

// The footpath to the cairn, wider as it comes closer, with two small waymarks beside it.
function drawPath(scene) {
  const { canvas, colors, put, lines: { n } } = scene;
  canvas.begin('path');
  for (let y = 339; y < BOTTOM; y++) {
    const t = (y - 339) / 201;
    const middle = 652 - 104 * t - Math.sin(t * 8.2) * (15 + 26 * t) + (n.one(y * 0.12) - 0.5) * 5;
    const half = 0.5 + t * 8;
    for (let x = Math.floor(middle - half - 2); x <= middle + half + 2; x++) {
      const inside = 1 - Math.abs(x - middle) / (half + 1.5);
      if (inside * 1.7 * clamp01((y - 334) / 14) <= bayer(x, y)) continue;
      put(x, y, pick(colors.path, 0.35 + inside * 0.5 + (n.two(x * 0.2, y * 0.3) - 0.5) * 0.6, x, y));
    }
  }
  for (const [x, y] of [[668, 384], [596, 446]]) {
    drawCairn(scene, x, y, [[0, 0, 6, 2.6], [1, -4, 4.6, 2.2], [-1, -7.6, 3.2, 1.9], [0, -10.4, 1.9, 1.4]]);
  }
}

// Tall pines frame the lake and leave the light on the water open: [x, height, how far the foot sinks].
const SHORE_PINES = [[104, 20, 3], [116, 26, 4], [128, 18, 3], [236, 20, 3], [250, 26, 4], [262, 17, 3], [470, 21, 3],
  [484, 16, 3], [508, 25, 4], [606, 22, 3], [596, 30, 5], [86, 32, 7], [-3, 58, 16], [12, 46, 13], [40, 28, 6],
  [27, 37, 10], [719, 60, 16], [705, 44, 11], [578, 19, 3],
  [-22, 38, 10], [-120, 21, 3], [-131, 27, 4], [-144, 18, 3], [-204, 19, 3], [-216, 25, 4], [LEFT + 2, 54, 15],
  [LEFT + 17, 40, 10], [LEFT + 31, 27, 6], [736, 47, 12], [750, 30, 7], [806, 20, 3], [818, 26, 4], [880, 18, 3],
  [892, 24, 4], [903, 17, 3], [RIGHT - 34, 29, 6], [RIGHT - 18, 45, 12], [RIGHT - 3, 57, 16]];

function drawShore(scene) {
  const { canvas, colors, dark, rng, put, lines: { shore } } = scene;
  canvas.begin('shore trees');
  const rand = rng(4);
  for (const [x, h, sink] of SHORE_PINES) {
    pine(put, rand, x, Math.round(shore(x)) + sink, h, colors.shoreTree);
  }
  canvas.begin('cairn');
  const x = 654;
  const y = Math.round(shore(x)) + 17;
  for (let dx = -19; dx <= 21; dx++) { // The shadow under it.
    for (let dy = -1; dy <= 3; dy++) {
      if ((dx / 21) ** 2 + (dy / 3.4) ** 2 >= 1 || bayer(x + dx, y + dy + 2) >= 0.7) continue;
      put(x + dx, y + dy + 3, colors.ground[0]);
    }
  }
  drawCairn(scene, x, y, [[-9, 0, 7, 3.8, -0.05], [7, 0, 9, 4.2, -0.1], [-1, -6.5, 12.5, 4], [1, -13, 10, 3.6],
    [-1, -19, 8, 3.3, 0.03], [1, -24.5, 6, 2.9], [0, -29, 4.2, 2.3, 0.05], [0, -32.6, 2.5, 1.8, 0.1]]);
  canvas.begin('tent');
  if (dark) drawTent(scene, 688, Math.round(shore(686)) + 20);
}

// A tent with a lamp inside, and its light on the grass.
function drawTent({ colors, put }, x, y) {
  for (let dy = -1; dy <= 9; dy++) {
    for (let dx = -24; dx <= 24; dx++) {
      const glow = 1 - Math.hypot(dx / 22, dy / 6.5);
      if (glow * 0.8 > bayer(x + dx, y + dy)) put(x + dx, y + dy, colors.ember[glow > 0.6 ? 1 : 0]);
    }
  }
  for (let row = 0; row <= 13; row++) {
    const half = Math.round(row * 0.95);
    for (let dx = -half; dx <= half + 6; dx++) {
      const glow = 1 - Math.hypot(dx / 12, (row - 9) / 9);
      let color = colors.ember[glow > 0.62 ? 2 : glow > 0.25 ? 1 : 0];
      if (dx > half) color = colors.cloth[dx > half + 4 ? 0 : 1]; // The side turned away.
      else if (row > 3 && Math.abs(dx) <= Math.round((row - 3) * 0.34)) color = colors.ember[3]; // The door.
      else if (dx <= -half + 1) color = colors.cloth[2];
      put(x + dx, y - 13 + row, color);
    }
  }
}

function drawClouds({ colors, rng }) {
  const far = makeLayer(CLOUDS);
  clouds(far.set, rng(6), CLOUDS, colors.cloud.slice(0, 4), [{ x: 118, base: 112, w: 54, h: 11 },
    { x: 236, base: 104, w: 40, h: 9 }, { x: 392, base: 109, w: 62, h: 12 }, { x: 520, base: 116, w: 44, h: 10 },
    { x: 648, base: 105, w: 58, h: 11 }, { x: 782, base: 113, w: 48, h: 10 },
    { x: 908, base: 106, w: 60, h: 12 }, { x: -186, base: 110, w: 46, h: 10 }, { x: -44, base: 106, w: 56, h: 11 }]);
  const near = makeLayer(CLOUDS);
  clouds(near.set, rng(7), CLOUDS, colors.cloud, [{ x: 30, base: 146, w: 66, h: 19 },
    { x: 186, base: 138, w: 92, h: 28 }, { x: 330, base: 150, w: 56, h: 16 }, { x: 468, base: 140, w: 84, h: 25 },
    { x: 610, base: 147, w: 74, h: 22 }, { x: 758, base: 139, w: 88, h: 26 }, { x: 884, base: 151, w: 54, h: 15 },
    { x: -232, base: 144, w: 78, h: 22 }, { x: -104, base: 149, w: 60, h: 17 }]);
  return { far, near };
}

function drawMist({ colors, rng }) {
  const rand = rng(8);
  const wisps = Array.from({ length: 30 }, () => ({ x: LEFT + rand() * WIDTH,
    y: MIST.top + 12 + rand() * (MIST.height - 22), rx: 36 + rand() * 60, ry: 1.8 + rand() * 3.4 }));
  const mist = makeLayer(MIST);
  for (let y = MIST.top; y < MIST.top + MIST.height; y++) {
    for (let x = LEFT; x < RIGHT; x++) {
      const density = Math.max(...wisps.map((wisp) => {
        const dx = x - wisp.x;
        return 1 - ((dx - WIDTH * Math.round(dx / WIDTH)) / wisp.rx) ** 2 - ((y - wisp.y) / wisp.ry) ** 2;
      }));
      if (density * 0.78 > bayer(x, y)) mist.set(x, y, colors.mist);
    }
  }
  return mist;
}

function drawWater({ canvas, colors, rng, lines: { lakeTop, shore } }) {
  const lakePart = PARTS.indexOf('lake');
  const inLake = (x, y) => canvas.parts[indexOf(x, y)] === lakePart;
  const rand = rng(9);
  const glints = [];
  for (let i = 0; i < 5400 && glints.length < 214; i++) {
    const x = LEFT + 3 + Math.floor(rand() * (WIDTH - 9));
    const y = 254 + Math.floor(rand() * 66);
    const born = Math.floor(rand() * FRAMES);
    if (inLake(x - 1, y) && inLake(x + 4, y)) glints.push({ x, y, born });
  }
  return frameStrip(WATER, (set, turn, frame) => {
    for (let y = WATER.top + 1; y < WATER.top + WATER.height - 1; y++) {
      // Ripples sway and stretch, each row in its own time; the sun or moon leaves a broken column of light.
      const sway = Math.sin(turn + y * 0.8) * 0.3;
      const stretch = Math.sin(turn + y * 1.3) * 0.12;
      for (let x = LEFT; x < RIGHT; x++) {
        if (!inLake(x, y)) continue;
        const t = clamp01((y - lakeTop(x)) / (shore(x) - lakeTop(x)));
        const wave = Math.sin(x * 0.11 + y * 1.7 + sway);
        if (y % 5 === 2 && t > 0.06 && wave > 0.8 - t * 0.42 - stretch) set(x, y, colors.ripple);
        const reach = (2.5 + t * 7) * (0.8 + 0.35 * Math.sin(turn + y * 0.9));
        const off = Math.abs(x - DISC.x - Math.round(Math.sin(turn + y * 0.55) * (0.6 + t * 1.6)));
        if (y % 3 === 1 || t <= 0.04 || off > reach || ((x * 7 + y * 3) & 7) <= (y % 3 === 0 ? 1 : 4)) continue;
        set(x, y, off < reach * 0.55 ? colors.glint : colors.halo[0]);
      }
    }
    for (const { x, y, born } of glints) { // Glints open and close over three frames.
      const age = ageAt(frame, born);
      if (age > 2) continue;
      for (let dx = age === 1 ? 0 : 1; dx < (age === 1 ? 4 : 3); dx++) {
        if (inLake(x + dx, y)) set(x + dx, y, colors.glint);
      }
    }
  });
}

// Stars that come and go in their own rhythm: dim as they appear and leave, away for part of the turn.
function drawTwinkle({ colors, rng }) {
  const rand = rng(10);
  const stars = Array.from({ length: 60 }, () => ({ x: LEFT + Math.floor(rand() * WIDTH),
    y: STARS.top + 2 + Math.floor(rand() * (STARS.height - 4)), born: Math.floor(rand() * FRAMES),
    life: 3 + Math.floor(rand() * 4), big: rand() > 0.8 }));
  return frameStrip(STARS, (set, turn, frame) => {
    for (const { x, y, born, life, big } of stars) {
      const age = ageAt(frame, born);
      if (age >= life) continue;
      const dim = age === 0 || age === life - 1;
      set(x, y, colors.star[dim ? 1 : 2]);
      if (big && !dim) for (const [dx, dy] of NEXT_TO) set(x + dx, y + dy, colors.star[0]);
    }
  });
}

// Five far birds in a loose line, five pixels wide each: they beat their wings, then glide.
function drawBirds({ colors }) {
  const wingRise = [-1, 0, 1, 0]; // How far the wing tips sit below the body.
  const birds = [[45, 5, 0], [36, 8, 1], [27, 4, 3], [22, 12, 2], [10, 9, 1]];
  return frameStrip(BIRDS, (set, turn, frame) => {
    for (const [x, y, phase] of birds) {
      const gliding = (frame + phase * 2) % FRAMES > 4;
      const rise = gliding ? 0 : wingRise[(frame + phase) % 4];
      for (let dx = -2; dx <= 2; dx++) set(x + dx, y + (Math.abs(dx) === 2 ? rise : 0), colors.nearTree[1]);
    }
  });
}

/** One mode's picture: the PNG files by suffix, the raw layers and the part every base pixel belongs to. */
export function generateScene(mode) {
  const dark = mode === 'dark';
  const rng = (n) => mulberry32(SEED + n);
  const canvas = makeCanvas();
  const scene = { dark, colors: paletteOf(mode), rng, canvas, put: canvas.put, lines: sceneLines(rng) };
  drawSky(scene);
  drawMountains(scene);
  drawLake(scene);
  drawGround(scene);
  drawPlants(scene);
  drawPath(scene);
  drawShore(scene);
  const { far, near } = drawClouds(scene);
  const layers = { 'clouds-far': far, 'clouds-near': near, mist: drawMist(scene), water: drawWater(scene),
    ...dark ? { stars: drawTwinkle(scene) } : { birds: drawBirds(scene) } };
  const files = { '': encodeIndexed(WIDTH, HEIGHT, canvas.rgb, 3) };
  for (const [name, { width, height, data }] of Object.entries(layers)) {
    files[`-${name}`] = encodeIndexed(width, height, data, 4);
  }
  return { files, layers, parts: canvas.parts };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles', 'scene');
  mkdirSync(outDir, { recursive: true });
  for (const mode of MODES) {
    for (const [suffix, png] of Object.entries(generateScene(mode).files)) {
      const outPath = join(outDir, `cam-${mode}${suffix}.png`);
      writeFileSync(outPath, png);
      console.log(`cam-${mode}${suffix}.png: ${statSync(outPath).size} bytes`);
    }
  }
}
