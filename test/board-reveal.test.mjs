import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ href = 'http://example.test/board', reducedMotion = false, dataMotion = '' } = {}) {
  const cards = new Map();
  const timers = new Map();
  const observers = [];
  const replaced = [];
  let now = 1000, timerId = 0, openDialog = null;

  const classListFor = (el) => {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      contains: (name) => set.has(name),
    };
  };

  const makeCard = (id, { hidden = false } = {}) => {
    const scrolled = [], linkScrolled = [], focused = [];
    const link = {
      scrollIntoView: (opts) => linkScrolled.push({ ...opts }),
      focus: (opts) => focused.push({ ...opts }),
    };
    const card = {
      id: `card-${id}`,
      hidden,
      offsetWidth: 100,
      dataset: { cardTitle: ' Workshop: Fix lock ' },
      scrollIntoView: (opts) => scrolled.push({ ...opts }),
      classList: classListFor(),
      querySelector: (sel) => (sel === 'a.board-card' ? link : sel === 'h3' ? { textContent: ' Fix lock ' } : null),
      scrolled,
      linkScrolled,
      focused,
    };
    cards.set(card.id, card);
    return card;
  };

  const main = {};
  const document = {
    getElementById: (id) => cards.get(id) ?? null,
    querySelector: (sel) => {
      if (sel === 'main') return main;
      if (sel === '[data-motion="less"]') return dataMotion === 'less' ? {} : null;
      if (sel === 'dialog[open]') return openDialog;
      return null;
    },
  };
  const window = { matchMedia: () => ({ matches: reducedMotion }) };
  const location = { href };
  const history = {
    state: { s: 1 },
    replaceState: (state, title, url) => replaced.push({ state, title, url }),
  };

  class MutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      observers.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([], this); }
  }

  const code = readFileSync(new URL('../src/scripts/board-reveal.js', import.meta.url), 'utf8')
    .replace("import { toast } from './toast.js';", '').replaceAll('export function ', 'function ');
  const toasts = [];
  const context = {
    toast: (text, link) => toasts.push({ text, link }),
    URL, WeakMap, MutationObserver, document, window, location, history,
    setTimeout: (cb, delay) => { const id = ++timerId; timers.set(id, { cb, at: now + delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  runInNewContext(code, context);

  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].cb();
    }
    now = end;
  };

  return {
    revealCard: context.revealCard, makeCard, toasts, observers, replaced, advance,
    setDialogOpen: (val) => { openDialog = val ? {} : null; },
  };
}

test('board-reveal handles ?added=<id> on load, strips query param via replaceState and highlights ~2s', () => {
  const f = setup({ href: 'http://example.test/board?project=p-1&added=c-abcdef#card-c-abcdef' });
  assert.deepEqual(f.replaced, [{ state: { s: 1 }, title: '', url: '/board?project=p-1#card-c-abcdef' }]);
  assert.equal(f.observers.length, 1);

  const card = f.makeCard('c-abcdef');
  f.observers[0].trigger();
  assert.equal(f.observers[0].disconnected, true);
  assert.equal(card.classList.contains('board-card-added'), true);
  assert.deepEqual(card.scrolled, [{ block: 'nearest', inline: 'nearest', behavior: 'smooth' }]);
  assert.deepEqual(card.linkScrolled, []);
  assert.deepEqual(card.focused, [{ preventScroll: true }]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.toasts)),
    [{ text: 'Card added: Workshop: Fix lock', link: { href: '/cards/c-abcdef', label: 'Open' } }]);

  f.advance(1999);
  assert.equal(card.classList.contains('board-card-added'), true);
  f.advance(1);
  assert.equal(card.classList.contains('board-card-added'), false);
});

test('board-reveal uses instant scroll under prefers-reduced-motion or data-motion="less"', () => {
  for (const opts of [{ reducedMotion: true }, { dataMotion: 'less' }]) {
    const f = setup(opts);
    const card = f.makeCard('c-123456');
    f.revealCard('c-123456');
    assert.deepEqual(card.scrolled, [{ block: 'nearest', inline: 'nearest', behavior: 'instant' }]);
    assert.equal(card.classList.contains('board-card-added'), true);
    f.advance(2000);
    assert.equal(card.classList.contains('board-card-added'), false);
  }
});

test('board-reveal disconnects MutationObserver after 5s and ignores open dialogs or hidden cards', () => {
  const f = setup();
  f.revealCard('c-999999');
  assert.equal(f.observers[0].disconnected, false);
  f.advance(5000);
  assert.equal(f.observers[0].disconnected, true);

  f.setDialogOpen(true);
  const openCard = f.makeCard('c-222222');
  f.revealCard('c-222222');
  assert.deepEqual(openCard.focused, []);
  assert.equal(openCard.classList.contains('board-card-added'), true);

  const hidden = f.makeCard('c-333333', { hidden: true });
  f.revealCard('c-333333');
  assert.equal(hidden.classList.contains('board-card-added'), false);
  assert.deepEqual(hidden.scrolled, []);
});
