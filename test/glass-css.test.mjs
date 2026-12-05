import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const glass = read('src/styles/glass.css');
const app = read('src/styles/app.css');

// Innermost declaration blocks with their selector lists: `@supports (..) { a, b { x } }` yields the rule for a, b.
function rules(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => ({
    selectors: selector.split(',').map((item) => item.trim().replace(/\s+/gu, ' ')),
    body,
  }));
}
const glassOn = (selector) => selector.startsWith('[data-theme="cam"][data-glass="on"] ');
const bare = (selector) => selector.replace('[data-theme="cam"][data-glass="on"] ', '');

// A live backdrop blur of every large box held a software compositor to about 20 frames a second; the boxes draw
// their tint over the frosted scene instead (npm run design:frost). Live blur stays where it is cheap.
const liveBlur = ['.app-shell::before', '.brand', '.app-tabs', '.shell-search', '.shell-icon', '.theme-toggle',
  '.pinned-rail-tab', '.live-status:not(:empty)', '.search-dialog'];
const boxes = ['.panel', '.board-column', '.screen-heading', '.board-toolbar', '.projects-group-title', '.agents-empty',
  '.journal-filters', '.journal-preview', '.journal-prompt', '.journal-day-layout .empty-copy', '.research-header',
  '.research-toolbar', '.research-summary', '.research-list', '.research-page .empty-state',
  '.research-page > .empty-copy', '.settings-last', '.search-page', '.document', '.document-sidebar',
  '.page-frame .doc-toc', '.page-frame > .card-form', '.page-frame > .card-panel:not(.card-read-panel)', '.warnings',
  '.pinned-rail'];

test('under data-glass="on" only the app bar, dialog and small floating items keep a live backdrop blur', () => {
  const withBlur = rules(glass).filter(({ body }) => /backdrop-filter\s*:\s*blur/u.test(body))
    .flatMap(({ selectors }) => selectors).filter(glassOn).map(bare);
  assert.deepEqual([...new Set(withBlur)].sort(), [...liveBlur].sort());
  for (const box of boxes) assert.ok(!withBlur.includes(box), `${box} has no backdrop-filter under glass`);
});

test('glass boxes draw their tint over the fixed frosted scene, placed like the scene itself', () => {
  const frost = rules(glass).filter(({ body }) => body.includes('var(--scene-frost-layer)'));
  const covered = new Set(frost.flatMap(({ selectors }) => selectors).filter(glassOn).map(bare));
  for (const box of boxes) assert.ok(covered.has(box), `${box} shows the frosted scene`);
  const tinted = /linear-gradient\(var\(--color-[a-z-]+\), var\(--color-[a-z-]+\)\), var\(--scene-frost-layer\)/u;
  for (const { selectors, body } of frost) {
    if (selectors.includes('[data-theme="cam"][data-glass="on"] .project-box')) continue; // wash, tint, frost
    assert.match(body, tinted);
  }
  // One definition of the layer: the frost image, fixed to the window, drawn like .scene-stage, canvas under it.
  const layer = /--scene-frost-layer:\s*([^;]+);/u.exec(glass)[1].replace(/\s+/gu, ' ');
  assert.equal(layer,
    'var(--scene-frost) 50% 0 / max(100%, var(--scene-min-width)) auto no-repeat fixed var(--color-canvas)');
  const stage = rules(glass).find(({ selectors }) => selectors.includes('[data-theme="cam"] .scene-stage')).body;
  assert.match(stage, /left:\s*min\(0px, \(100% - var\(--scene-min-width\)\) \/ 2\)/u);
  assert.match(stage, /width:\s*max\(100%, var\(--scene-min-width\)\)/u);
  // The layer only exists with glass on, so glass off, reduced transparency and more contrast stay opaque.
  const defined = rules(glass).filter(({ body }) => body.includes('--scene-frost-layer:'));
  assert.deepEqual(defined.flatMap(({ selectors }) => selectors), [':root[data-theme="cam"][data-glass="on"]']);
  // Light and dark each use their own image, in every place the scene image changes.
  assert.equal([...glass.matchAll(/--scene-frost: url\("\.\/scene\/cam-light-frost\.png"\)/gu)].length, 1);
  assert.equal([...glass.matchAll(/--scene-frost: url\("\.\/scene\/cam-dark-frost\.png"\)/gu)].length, 2);
});

test('the page-change view transition is off with reduced motion and with data-motion="less"', () => {
  const atRule = [...app.matchAll(/@view-transition\s*\{[^{}]*\}/gu)];
  assert.equal(atRule.length, 1);
  assert.match(atRule[0][0], /navigation:\s*auto/u);
  // It sits inside @media (prefers-reduced-motion: no-preference), so with reduced motion no transition runs at all.
  const before = app.slice(0, atRule[0].index);
  const open = before.lastIndexOf('@media (prefers-reduced-motion: no-preference)');
  assert.ok(open >= 0, '@view-transition follows a no-preference media query');
  const after = before.slice(open);
  assert.equal(after.split('{').length - after.split('}').length, 1,
    'the media block is still open at @view-transition');
  // Everything that names or animates for a page change is keyed on the mark theme-boot.js sets and skips
  // "Motion: less".
  const pageRules = rules(app)
    .filter(({ selectors }) => selectors.some((selector) => selector.includes('[data-page-nav]')));
  assert.ok(pageRules.length >= 4, 'the page-change rules are present');
  for (const { selectors } of pageRules) {
    for (const selector of selectors) assert.match(selector, /^:root\[data-page-nav\]:not\(\[data-motion="less"\]\)/u);
  }
  assert.match(app, new RegExp('::view-transition-new\\(root\\) \\{\\s*animation: page-fade-in '
    + 'var\\(--motion-duration-quick\\) var\\(--motion-ease-out\\) both;', 'u'));
  assert.match(app, /@keyframes page-fade-in \{ from \{ opacity: 0; \} \}/u);
  // Only the app bar is named: a named scene would paint above the root and cover the page, and long content is
  // never named (DESIGN.md).
  assert.deepEqual([...app.matchAll(/view-transition-name:\s*([\w-]+)/gu)].map((match) => match[1]), ['app-bar']);
  assert.doesNotMatch(glass, /view-transition-name/u);
  // The theme reveal keeps its own rules, which none of the above touches.
  assert.match(app,
    /::view-transition-old\(root\), ::view-transition-new\(root\) \{ animation: none; mix-blend-mode: normal; \}/u);
});

test('theme-boot marks the root only while a page-change transition runs', async () => {
  const source = readFileSync(new URL('../src/scripts/theme-boot.js', import.meta.url), 'utf8');
  const listeners = {};
  const root = { dataset: {} };
  runInNewContext(source, {
    document: { documentElement: root },
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false }),
    addEventListener: (name, listener) => { listeners[name] = listener; },
  });
  assert.deepEqual(Object.keys(listeners).sort(), ['pagereveal', 'pageswap']);
  listeners.pageswap({ viewTransition: null });
  assert.equal(root.dataset.pageNav, undefined, 'a plain navigation marks nothing');
  listeners.pageswap({ viewTransition: {} });
  assert.equal(root.dataset.pageNav, '', 'the page being left is marked before its picture is taken');
  listeners.pagereveal({ viewTransition: null });
  assert.equal(root.dataset.pageNav, undefined, 'a page restored without a transition drops a stale mark');
  let settle;
  listeners.pagereveal({ viewTransition: { finished: new Promise((resolve) => { settle = resolve; }) } });
  assert.equal(root.dataset.pageNav, '', 'the new page is marked while the transition runs');
  settle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(root.dataset.pageNav, undefined, 'and unmarked when it finishes');
});
