import { percentText, stoneFills, stoneHops, waveStones, settlingDelay,
  readStoneMemory, startingShare } from '../components/progress.mjs';

const KEY = 'cairn-stones';
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const lessMotion = () => reduced.matches || root.dataset.motion === 'less';
const states = new Map();
let storage, memory, timer;
try {
  storage = window.sessionStorage;
  memory = readStoneMemory(storage.getItem(KEY));
} catch { storage = undefined; }
const first = memory == null;
memory ??= new Map();

function save() {
  try {
    if (!storage) return false;
    storage.setItem(KEY, JSON.stringify(Object.fromEntries(memory)));
    return true;
  } catch {
    storage = undefined;
    return false;
  }
}

// Storage that can be read but not written would replay the same movement on every page: treat it as none.
const writable = save();
if (!writable) memory = new Map();
// A count changes the number at every frame: storage is written when it ends or the page goes, not for each number.
let unsaved = false;
const shown = (state, share) => {
  state.shown = share;
  if (memory.has(state.path) && memory.get(state.path) === share) return;
  memory.set(state.path, share);
  unsaved = true;
};
const saveShown = () => {
  if (unsaved) save();
  unsaved = false;
};

const token = (name) => getComputedStyle(root).getPropertyValue(`--motion-${name}`).trim();
const duration = (name) => {
  const value = token(`duration-${name}`);
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000);
};
const lift = (distance) => ({ transform: `translateY(${-distance}px)` });
const active = (animations) => animations.some((a) =>
  a.pending || a.playState === 'running' || a.playState === 'paused');

function cancel(state) {
  cancelAnimationFrame(state.frame);
  for (const animation of [...state.motion, ...state.wave]) animation.cancel();
  state.motion = [];
  state.wave = [];
}

function count(state, old, timing) {
  const { number, percent, text } = state;
  const from = old ?? 0, to = percent ?? 0;
  const animation = number.animate([{ opacity: 1 }, { opacity: 1 }], timing);
  state.motion.push(animation);
  const draw = () => {
    if (!number.isConnected) return;
    if (animation.playState === 'finished') {
      number.textContent = text;
      shown(state, percent);
      saveShown();
      return;
    }
    // Without a fill there is no progress once the time is up: that is the end, not the start.
    const progress = animation.effect.getComputedTiming().progress ?? 1;
    const value = Math.round(from + (to - from) * progress);
    number.textContent = percentText(value, root.lang);
    shown(state, value);
    state.frame = requestAnimationFrame(draw);
  };
  draw();
}

function play(state, old, settle, boxIndex) {
  const { number, percent, stones } = state;
  if ((old ?? 0) === (percent ?? 0)) {
    shown(state, percent);
    return;
  }
  if (lessMotion()) {
    if (!settle) state.motion.push(number.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: duration('quick'), easing: token('ease-out'),
    }));
    shown(state, percent);
    return;
  }
  const stagger = duration('stagger'), maxItems = Number(token('stagger-max-items'));
  const drop = parseFloat(getComputedStyle(root).getPropertyValue('--space-10'));
  const spring = { duration: duration('slow'), easing: token('ease-spring-bouncy'), fill: 'backwards' };
  const timing = settle
    ? { duration: duration('highlight'), easing: token('ease-smooth-out'),
      delay: settlingDelay(0, boxIndex, stagger, maxItems), fill: 'backwards' }
    : { duration: duration('very-slow'), easing: token('ease-settle') };
  const fills = stoneFills(percent), previous = stoneFills(old);
  const hops = stoneHops(old, percent);
  stones.forEach((stone, index) => {
    const laid = stone.querySelector('[data-stone-laid]');
    if (settle && fills[index]) {
      state.motion.push(laid.animate([{ ...lift(drop), opacity: 0 }, { ...lift(0), opacity: 1 }], {
        ...spring, delay: settlingDelay(index, boxIndex, stagger, maxItems),
      }));
    } else if (!settle && fills[index] !== previous[index]) {
      const color = stone.querySelector('[data-stone-color]');
      const width = Number(color.firstElementChild.getAttribute('width'));
      const offset = (fill) => ({ transform: `translateX(${width * fill - width}px)` });
      state.motion.push(color.animate([offset(previous[index]), offset(fills[index])], timing));
      if (hops.includes(index)) state.motion.push(laid.animate([lift(drop / 2), lift(0)], spring));
    }
  });
  count(state, old, timing);
}

function update(settle = false) {
  // live:updated is also sent for the pinned rail. Only replaced boxes need new animations.
  const previous = new Map();
  for (const [path, state] of states) {
    if (!state.svg.isConnected) {
      previous.set(path, state.shown);
      cancel(state);
      states.delete(path);
    }
  }
  document.querySelectorAll('[data-stones]').forEach((svg, index) => {
    const path = svg.dataset.stones;
    if (states.has(path)) return;
    const number = svg.closest('.project-box').querySelector('[data-stones-count]');
    const percent = svg.dataset.percent === '' ? null : Number(svg.dataset.percent);
    const state = { svg, path, percent, number, text: number.textContent,
      stones: [...svg.querySelectorAll('[data-stone]')], motion: [], wave: [] };
    states.set(path, state);
    const old = startingShare(previous.has(path) ? previous : memory, path, percent, settle);
    play(state, old, settle, index);
  });
  saveShown();
}

function inView(svg) {
  const { top, bottom, left, right } = svg.closest('.project-box').getBoundingClientRect();
  return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
}

function wave() {
  // The wave never ends by itself, so the setting for the moving background stops it too.
  if (document.hidden || lessMotion() || root.dataset.sceneMotion === 'off') return;
  const step = duration('wave-step'), easing = token('ease-wave-step');
  let box = 0;
  for (const state of states.values()) {
    if (!state.svg.hasAttribute('data-working') || !inView(state.svg)
      || active(state.motion) || active(state.wave) || !state.percent) continue;
    state.wave = waveStones(state.percent, box++, step).map(({ index, delay, last }) => {
      const laid = state.stones[index].querySelector('[data-stone-laid]');
      const distance = parseFloat(token(last ? 'distance-micro' : 'distance-lift'));
      return laid.animate([
        { ...lift(distance / 2), offset: 0, easing }, { ...lift(distance), offset: 0.25, easing },
        { ...lift(distance / 2), offset: 0.75, easing }, { ...lift(0), offset: 1 },
      ], { duration: step * 4, delay });
    });
  }
}

function stopWaves() {
  for (const state of states.values()) {
    for (const animation of state.wave) animation.cancel();
    state.wave = [];
  }
}

function motionChanged() {
  if (!lessMotion()) return;
  for (const state of states.values()) {
    cancel(state);
    state.number.textContent = state.text;
    shown(state, state.percent);
  }
  saveShown();
}

function startWaves() {
  if (timer === undefined) timer = setInterval(wave, duration('wave'));
}

// A slow device can show the finished stones long before this script runs. Taking them away again would look broken.
const shownSince = performance.getEntriesByType('paint')[0]?.startTime ?? performance.now();
update(writable && first && performance.now() - shownSince < duration('press'));
startWaves();
document.addEventListener('live:updated', () => update());
document.addEventListener('visibilitychange', () => { if (document.hidden) stopWaves(); });
reduced.addEventListener('change', motionChanged);
new MutationObserver(motionChanged).observe(root, { attributes: true, attributeFilter: ['data-motion'] });
new MutationObserver(() => {
  if (root.dataset.sceneMotion === 'off') stopWaves();
}).observe(root, { attributes: true, attributeFilter: ['data-scene-motion'] });
window.addEventListener('pagehide', () => {
  clearInterval(timer);
  timer = undefined;
  stopWaves();
  saveShown();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && storage) {
    try { memory = readStoneMemory(storage.getItem(KEY)) ?? memory; }
    catch { storage = undefined; }
    for (const state of states.values()) shown(state, state.shown);
    saveShown();
  }
  startWaves();
});
