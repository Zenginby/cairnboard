// Drawing helpers for the Cam scene (scripts/scene-build.mjs): seeded noise, ordered dithering, ridge lines, pines,
// stones and clouds. Colors always come from the caller's palette; a ramp is a list of them, dark to lit.
const BAYER_4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export const bayer = (x, y) => (BAYER_4[y & 3][x & 3] + 0.5) / 16;
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One color of a ramp at t (0..1), dithered between neighbors. */
export function pick(ramp, t, x, y) {
  const scaled = clamp01(t) * (ramp.length - 1);
  const i = Math.floor(scaled);
  if (i >= ramp.length - 1) return ramp.at(-1);
  return scaled - i > bayer(x, y) ? ramp[i + 1] : ramp[i];
}

/** Smooth value noise (0..1) along a line and over a plane. */
export function noise(rand) {
  const table = Float64Array.from({ length: 512 }, rand);
  const at = (i) => table[((i % 512) + 512) % 512];
  const mix = (a, b, f) => { const s = f * f * (3 - 2 * f); return a * (1 - s) + b * s; };
  const one = (x) => { const i = Math.floor(x); return mix(at(i), at(i + 1), x - i); };
  const two = (x, y) => { const j = Math.floor(y); return mix(one(x + j * 57.3), one(x + (j + 1) * 57.3), y - j); };
  return { one, two };
}

/** A ridge line: rounded hills (sharp 0) to peaks (sharp 1), between base and base - height. */
export const crest = (n, base, height, scale, sharp) => (x) => {
  let sum = 0;
  let total = 0;
  for (let octave = 0, weight = 1, f = 1 / scale; octave < 4; octave++, weight *= 0.46, f *= 2.1) {
    const v = n.one(x * f + octave * 91.7);
    sum += weight * (sharp * (1 - Math.abs(2 * v - 1)) + (1 - sharp) * v);
    total += weight;
  }
  return base - (sum / total) * height;
};

/** A pine: tiers of drooping branches, lit on the left. tones: [dark, body, lit]. */
export function pine(put, rand, cx, baseY, h, [dark, body, lit]) {
  const tier = Math.max(3, Math.round(h / (5 + rand() * 1.6)));
  const spread = h * ((h < 17 ? 0.27 : 0.2) + rand() * 0.05);
  const lean = (rand() - 0.5) * 0.06;
  const trunk = h > 9 ? Math.max(1, Math.round(h * 0.08)) : 0;
  let left = 1;
  let right = 1;
  for (let r = 0; r < h - trunk; r++) {
    const phase = (r % tier) / (tier - 1);
    if (r % tier === 0) {
      left = 0.82 + rand() * 0.36;
      right = 0.82 + rand() * 0.36;
    }
    const reach = 0.3 + ((r / h) ** 0.85) * spread * (0.45 + 0.55 * phase);
    const from = -Math.round(reach * left);
    const to = Math.round(reach * right);
    const x = Math.round(cx + lean * r);
    const y = baseY - h + 1 + r;
    for (let dx = from; dx <= to; dx++) {
      const edge = dx <= from + (h > 18 && phase > 0.4 ? 1 : 0);
      const under = phase < 0.2 && r > tier && dx !== 0;
      put(x + dx, y, edge && phase > 0.15 ? lit : under || dx > to * 0.35 ? dark : body);
    }
  }
  for (let r = 0; r < trunk; r++) {
    for (let dx = 0; dx <= (h > 26 ? 1 : 0); dx++) put(Math.round(cx) + dx, baseY - r, dark);
  }
}

/** A rounded stone, lit from the upper left. */
export function stone(put, cx, cy, rx, ry, ramp, light = 0) {
  for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) {
    for (let x = Math.ceil(cx - rx); x <= cx + rx; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (Math.abs(dx) ** 2.5 + Math.abs(dy) ** 2.5 > 1) continue;
      put(x, y, pick(ramp, 0.46 - dx * 0.34 - dy * 0.5 + light, x, y));
    }
  }
}

/** Puffy clouds with flat bases, on a strip that repeats every `width` pixels. */
export function clouds(set, rand, { left, width, top, height }, ramp, list) {
  const wrap = (dx) => dx - width * Math.round(dx / width);
  for (const { x: cx, base, w, h } of list) {
    const puffs = [];
    const count = Math.max(4, Math.round(w / 9));
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const bell = Math.sin(Math.PI * t) ** 0.8;
      const r = Math.max(2.4, h * (0.26 + 0.3 * bell) * (0.8 + rand() * 0.4));
      const x = cx + (t - 0.5) * w + (rand() - 0.5) * 4;
      puffs.push({ x, y: base - Math.max(r * 0.55, h * bell * (0.42 + rand() * 0.26)), r });
      if (bell > 0.5) puffs.push({ x: cx + (t - 0.5) * w * 0.9, y: base - r * 0.5, r: r * 1.05 });
    }
    for (let y = top; y < Math.min(top + height, base + 1); y++) {
      const sink = clamp01((y - (base - h * 0.42)) / (h * 0.42)); // Darker toward the flat base.
      for (let x = left; x < left + width; x++) {
        let best = 0;
        let shade = 0;
        for (const puff of puffs) {
          const dx = wrap(x - puff.x) / (puff.r * 1.25);
          const dy = (y - puff.y) / puff.r;
          const d = 1 - dx * dx - dy * dy;
          if (d <= best) continue;
          best = d;
          shade = 0.52 - dx * 0.3 - dy * 0.5; // The puff in front carries the light.
        }
        if (best <= 0 || (y === base && bayer(x, y) > 0.55) || best / 0.12 < bayer(x, y)) continue;
        set(x, y, pick(ramp, shade - sink * 0.4, x, y));
      }
    }
  }
}
