import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const glass = read('src/styles/glass.css');
const app = read('src/styles/app.css');

// Innermost declaration blocks with their selector lists: `@supports (..) { a, b { x } }` yields the rule for a, b.
// A comma inside :is(..) does not split a selector.
const item0 = (selectors) => selectors.find(glassOn) ?? '';
function rules(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => ({
    selectors: selector.split(/,(?![^(]*\))/u).map((item) => item.trim().replace(/\s+/gu, ' ')),
    body,
  }));
}
// The CSS split at the media query that turns the frost on (a pointer that paints fixed backgrounds against the
// window). Other rules in glass.css use the same query for hover effects; they land on the frost side too.
const FROST_MEDIA = '@media (hover: hover) and (pointer: fine) {';
function splitFrost(css) {
  let rest = css, frost = '';
  for (let at = rest.indexOf(FROST_MEDIA); at >= 0; at = rest.indexOf(FROST_MEDIA)) {
    let depth = 0, end = at + FROST_MEDIA.length - 1;
    for (; end < rest.length; end++) {
      if (rest[end] === '{') depth++;
      if (rest[end] === '}' && --depth === 0) break;
    }
    frost += rest.slice(at + FROST_MEDIA.length, end);
    rest = rest.slice(0, at) + rest.slice(end + 1);
  }
  return { frost, rest };
}
const { frost: frostCss, rest: restCss } = splitFrost(glass);
const glassOn = (selector) => selector.startsWith('[data-theme="cam"][data-glass="on"] ');
const bare = (selector) => selector.replace('[data-theme="cam"][data-glass="on"] ', '');

// A live backdrop blur of every large box held a software compositor to about 20 frames a second; the boxes draw
// their tint over the frosted scene instead (npm run design:frost). Live blur stays where it is cheap.
const liveBlur = ['.app-shell::before', '.brand', '.app-tabs', '.shell-search', '.shell-icon', '.theme-toggle',
  '.pinned-rail-tab', '.notify-panel', '.live-status:not(:empty)', '.search-dialog'];
const boxes = ['.panel', '.board-column', '.screen-heading', '.board-toolbar', '.projects-group-title', '.agents-empty',
  '.journal-filters', '.journal-preview', '.journal-prompt', '.journal-day-layout .empty-copy', '.research-header',
  '.research-toolbar', '.research-summary', '.research-list', '.research-page .empty-state',
  '.research-page > .empty-copy', '.search-page', '.document', '.document-sidebar',
  '.page-frame .doc-toc', '.page-frame > .card-form', '.page-frame > .card-panel:not(.card-read-panel)', '.warnings',
  '.pinned-rail'];

test('large boxes blur live by default and drop the blur only where the frost is used', () => {
  const blurred = (css) => rules(css).filter(({ body }) => /backdrop-filter\s*:\s*blur/u.test(body))
    .flatMap(({ selectors }) => selectors).filter(glassOn).map(bare);
  // Touch screens and engines outside the frost query keep the previous rendering for every box.
  assert.deepEqual([...new Set(blurred(restCss))].sort(), [...liveBlur, ...boxes].sort());
  // With a mouse or trackpad (fixed backgrounds are anchored to the window) no box has a backdrop-filter.
  assert.deepEqual(blurred(frostCss), []);
  const none = rules(frostCss).filter(({ body }) => /(^|\s)backdrop-filter:\s*none/u.test(body))
    .flatMap(({ selectors }) => selectors).filter(glassOn).map(bare);
  for (const box of boxes) assert.ok(none.includes(box), `${box} has backdrop-filter: none under the frost`);
  for (const keep of liveBlur) assert.ok(!none.includes(keep), `${keep} keeps its live blur`);
});

test('forms and messages that float over content have an opaque background', () => {
  const paint = 'background: linear-gradient(var(--color-surface), var(--color-surface)), var(--color-canvas);';
  const opaque = rules(restCss).filter(({ body }) => body.includes(paint))
    .flatMap(({ selectors }) => selectors).filter(glassOn).map(bare);
  for (const item of ['.pomodoro-panel', '.pomodoro-toggle:not([data-state="done"])', '.journal-note:not(:empty)']) {
    assert.ok(opaque.includes(item), `${item} does not show what is behind it`);
  }
});

test('glass boxes draw their tint over the fixed frosted scene, placed like the scene itself', () => {
  const frost = rules(frostCss).filter(({ body }) => body.includes('var(--scene-frost-layer)'));
  assert.deepEqual(rules(restCss).filter(({ body }) => body.includes('var(--scene-frost-layer)')
    && !body.includes('--scene-frost-layer:')), [], 'the frost is only used under the frost query');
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
    'var(--scene-frost) calc(100% * var(--scene-left)) var(--scene-top) '
      + '/ max(100%, var(--scene-min-width), var(--scene-cover-width)) auto no-repeat fixed var(--color-canvas)');
  const stage = rules(glass).find(({ selectors }) => selectors.includes('[data-theme="cam"] .scene-stage')).body;
  const width = 'max(100%, var(--scene-min-width), var(--scene-cover-width))';
  assert.ok(stage.includes(`width: ${width};`));
  assert.ok(stage.includes(`left: calc((100% - ${width}) * var(--scene-left));`));
  assert.ok(stage.includes('top: var(--scene-top);'));
  // The layer only exists with glass on, so glass off, reduced transparency and more contrast stay opaque.
  const defined = rules(glass).filter(({ body }) => body.includes('--scene-frost-layer:'));
  assert.deepEqual(defined.flatMap(({ selectors }) => selectors), [':root[data-theme="cam"][data-glass="on"]']);
  // Light and dark each use their own image, in every place the scene image changes.
  assert.equal([...glass.matchAll(/--scene-frost: url\("\.\/scene\/cam-light-frost\.png"\)/gu)].length, 1);
  assert.equal([...glass.matchAll(/--scene-frost: url\("\.\/scene\/cam-dark-frost\.png"\)/gu)].length, 2);
});

test('the frost stays on elements that never move, and dialogs keep their own look', () => {
  const frostRules = rules(frostCss);
  const find = (selector) => frostRules.filter(({ selectors }) => selectors.some((item) => item.endsWith(selector)));
  // A fixed background follows its element's transform: no lift on the project box, no slide on the pinned rail.
  const lift = find('.project-box:has(.project-cover-link):hover').filter(({ body }) => /transform/u.test(body));
  assert.equal(lift.length, 1);
  assert.match(lift[0].body, /transform:\s*none/u);
  const rail = find('[data-pinned-rail="closed"] .pinned-rail');
  assert.equal(rail.length, 1);
  assert.match(rail[0].body, /transform:\s*none/u);
  // Inside a dialog (opaque canvas) every box tints the dialog instead of showing the scene.
  const dialogBoxes = ['.panel', '.journal-prompt', '.doc-toc', '.document-sidebar', '.warnings',
    '.journal-day-layout .empty-copy', '.journal-preview'];
  const reset = frostRules.filter(({ selectors }) => selectors.some((item) => item.includes('.settings-dialog ')));
  for (const box of dialogBoxes) {
    assert.ok(reset.some(({ selectors }) => selectors.some((item) => bare(item) === `.settings-dialog ${box}`)),
      `${box} is reset inside a dialog`);
  }
  // The journal add form is bare on its dialog; its rule is more specific than the .panel reset and comes after it.
  const order = frostRules.map(({ selectors }) => selectors.map(bare));
  const form = order.findIndex((selectors) => selectors.includes('.journal-add-dialog form.journal-form'));
  const panel = order.findIndex((selectors) => selectors.includes('.settings-dialog .panel'));
  assert.ok(form > panel && panel >= 0, 'the form rule follows the dialog .panel reset');
  assert.match(frostRules[form].body, /background:\s*none/u);
  // And with the frost off, nothing below the query repaints those boxes either.
  assert.equal(rules(restCss).filter(({ selectors }) => selectors.some((item) => item.includes('.journal-add-dialog'))
    && glassOn(item0(selectors))).length, 0);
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
  const root = { dataset: {}, style: { setProperty() {} } };
  runInNewContext(source, {
    document: { documentElement: root },
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false }),
    addEventListener: (name, listener) => { listeners[name] = listener; },
  });
  assert.deepEqual(Object.keys(listeners).sort(), ['animationstart', 'pagereveal', 'pageswap']);
  listeners.pageswap({ viewTransition: null });
  assert.equal(root.dataset.pageNav, undefined, 'a plain navigation marks nothing');
  listeners.pageswap({ viewTransition: {} });
  assert.equal(root.dataset.pageNav, '', 'the page being left is marked before its picture is taken');
  listeners.pagereveal({ viewTransition: null });
  assert.equal(root.dataset.pageNav, undefined, 'a page restored without a transition drops a stale mark');
  let settle;
  listeners.pagereveal({
    viewTransition: { ready: Promise.resolve(), finished: new Promise((resolve) => { settle = resolve; }) },
  });
  assert.equal(root.dataset.pageNav, '', 'the new page is marked while the transition runs');
  settle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(root.dataset.pageNav, undefined, 'and unmarked when it finishes');

  // "Motion: less" skips the transition on both pages and leaves no mark.
  const skipped = [];
  root.dataset.motion = 'less';
  listeners.pageswap({ viewTransition: { skipTransition: () => skipped.push('swap') } });
  listeners.pagereveal({
    viewTransition: { skipTransition: () => skipped.push('reveal'), ready: Promise.reject(new Error('skipped')),
      finished: new Promise(() => {}) },
  });
  assert.deepEqual(skipped, ['swap', 'reveal']);
  assert.equal(root.dataset.pageNav, undefined);
  listeners.pageswap({ viewTransition: null });
  listeners.pagereveal({ viewTransition: null });
});

test('the Cam scene starts from the clock, so opening a page does not send the clouds back', () => {
  const source = readFileSync(new URL('../src/scripts/theme-boot.js', import.meta.url), 'utf8');
  const boot = (at) => {
    const set = {}, listeners = {}, time = { at };
    runInNewContext(source, {
      Date: { now: () => time.at },
      document: { documentElement: { dataset: {}, style: { setProperty: (name, value) => { set[name] = value; } } } },
      localStorage: { getItem: () => null },
      matchMedia: () => ({ matches: false }),
      addEventListener: (name, listener) => { listeners[name] = listener; },
    });
    return { set, listeners, time };
  };
  assert.equal(boot(3_600_000).set['--scene-clock'], '0ms');
  const page = boot(5 * 3_600_000 + 1250);
  assert.equal(page.set['--scene-clock'], '-1250ms');
  // Motion switched on later (Settings, or another theme before) starts from that moment, not from the page load.
  const started = (name) => page.listeners.animationstart({
    target: { classList: { contains: (item) => item === name } },
  });
  page.time.at += 60_000;
  started('scene-water');
  assert.equal(page.set['--scene-clock'], '-1250ms', 'one layer sets the clock for all');
  started('scene-clouds-far');
  assert.equal(page.set['--scene-clock'], '-61250ms');
  // One clock serves every layer only while each turn fits the hour a whole number of times.
  const tokens = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  const durations = [...tokens.matchAll(/--motion-duration-scene-[\w-]+:\s*(\d+)ms/gu)]
    .map((match) => Number(match[1]));
  assert.ok(durations.length >= 4, 'the scene durations are present');
  for (const duration of durations) assert.equal(3_600_000 % duration, 0, `${duration}ms divides one hour`);
  const moving = rules(glass)
    .filter(({ selectors }) => selectors.some((item) => item.includes('[data-scene-motion="on"]')));
  assert.equal(moving.length, 8, 'the scene motion rules are present');
  for (const { selectors, body } of moving) {
    assert.ok(selectors.every((item) => item.includes(':not([data-motion="less"])')), selectors.join());
    // The shorthand resets the delay, so the clock has to come after it.
    if (/animation:/u.test(body)) assert.match(body, /animation:[^}]*animation-delay: var\(--scene-clock\b/u);
  }
});

test('the lake, stars, birds and fine steps move only where the frost is used, not on touch screens', () => {
  const still = /scene-water|scene-stars|scene-birds|scene-frames|ease-scene-(?:drift-|mist)/u;
  const moving = (css) => rules(css)
    .filter(({ selectors }) => selectors.some((item) => item.includes('[data-scene-motion="on"]')))
    .map(({ selectors, body }) => `${selectors.join()} ${body}`);
  assert.equal(moving(restCss).length, 2, 'touch screens drift the clouds and the mist');
  for (const rule of moving(restCss)) assert.doesNotMatch(rule, still);
  assert.equal(moving(frostCss).filter((rule) => still.test(rule)).length, 6);
});

test('Cam preserves the project-box heading treatment after Home adds a section heading', () => {
  assert.match(glass, /\.project-box h3 > \.project-cover-link::before/u);
  assert.ok(rules(app).some(({ selectors, body }) =>
    selectors.includes('.panel .project-box-heading h3') && body.includes('var(--font-box-title-weight)')));
});
