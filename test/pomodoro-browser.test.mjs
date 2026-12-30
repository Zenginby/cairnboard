import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { addCard } from '../core/card.mjs';
import * as cardApi from '../core/card.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';
import { liveCleanup, integrationUnavailable } from './support/live.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const key = Buffer.alloc(32, 13);
const instance = 'run-ffffffffffffffff';
const clock = fixedClock('2026-11-15T10:00:00Z');
const MINUTE = 60_000;

let sharedBrowser = null;
let browserUnavailable = null;

before(async () => {
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    browserUnavailable = 'Astro output missing; run npm run build:app to enable integration coverage.';
    return;
  }
  ({ browser: sharedBrowser, unavailable: browserUnavailable } = await launchLiveChromium());
});

after(async () => {
  await sharedBrowser?.close();
});

// The extension is switched through a local that the test flips, as the settings route would.
async function boot(t, language = 'tr', { pomodoro = true, width = 1280, height = 800 } = {}) {
  useLanguage(language);
  const cleanup = liveCleanup(t);
  if (!sharedBrowser) {
    integrationUnavailable(t, browserUnavailable ?? 'Chromium unavailable.');
    return null;
  }
  const dir = tempDir(t, 'cairn-pomodoro-');
  const home = tempDir(t, 'cairn-pomodoro-home-');
  seedDataDir(dir, { register: false, language });
  // An archive column the board hides, for the card list to leave out.
  const configPath = join(dir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.columns.push({ key: 'archive', label: 'Archive', role: 'todo', hidden: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const open = () => openContext({ dataDir: dir, home, env: {}, clock, mode: 'read' });
  const openWrite = () => openContext({ dataDir: dir, home, env: {}, clock, mode: 'write', actor: 'web:owner' });
  const card = addCard(openWrite(), { title: 'Mend the fence', column: open().config.columns[0].key }).entity;
  const extension = { pomodoro };
  const server = createServer();
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const { handler } = await import(new URL('../dist/app/server/entry.mjs', import.meta.url));
  const cards = createCards({ key, port, open, openWrite });
  // The real settings reads for the Settings page; only the extension switch is the test's own.
  const settings = { ...createSettings({ key, port, open, openWrite, now: () => Date.now(), switchLanguage() {} }),
    liveUpdates: () => false,
    extensions() {
      if (extension.fail === 'throw') throw new Error('settings unreadable');
      if (extension.fail === 'reject') return Promise.reject(new Error('settings unreadable'));
      return { pomodoro: extension.pomodoro };
    } };
  const writes = createWrites({ key, port, routes: cards.routes, limit: 100 });
  server.on('request', createApp({
    root: repo,
    handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }),
    writes: writes.handle,
    api: createApi({ open, render: renderMarkdown, live: () => false }),
    locals: { cairn: createRead({ open, render: renderMarkdown }), cards, settings },
  }));
  const context = await sharedBrowser.newContext({ viewport: { width, height } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  return { page, origin, extension, card, errors, context, dir, open, openWrite };
}

// A fake clock that stands still until the test moves it, set after the login so the session is unaffected.
async function freeze(page, iso) {
  const base = new Date(iso);
  await page.clock.install({ time: base });
  await page.clock.pauseAt(new Date(base.getTime() + 1000));
}

const toggle = (page) => page.locator('[data-pomodoro-toggle]');
const panel = (page) => page.locator('[data-pomodoro-panel]');
const expanded = (page) => toggle(page).getAttribute('aria-expanded');
const text = async (locator) => (await locator.textContent()).replace(/\s+/gu, ' ').trim();

// Every change the timer makes runs under a lock, a moment after the click; wait until none is pending or held.
const settled = (page) => page.evaluate(async () => {
  for (;;) {
    const { held, pending } = await navigator.locks.query();
    if (![...held, ...pending].some((lock) => lock.name === 'cairn-pomodoro')) return;
  }
});
const click = async (locator) => { await locator.click(); await settled(locator.page()); };
const check = async (locator) => { await locator.check(); await settled(locator.page()); };
const uncheck = async (locator) => { await locator.uncheck(); await settled(locator.page()); };
const fill = async (locator, value) => { await locator.fill(value); await settled(locator.page()); };
const press = async (page, key) => { await page.keyboard.press(key); await settled(page); };

test('timer is absent while the extension is off', async (t) => {
  const env = await boot(t, 'tr', { pomodoro: false });
  if (!env) return;
  const { page, origin, card } = env;
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  for (const path of ['/board', `/cards/${card.id}`, '/settings', '/notes']) {
    await page.goto(`${origin}${path}`);
    assert.equal(await page.locator('[data-pomodoro]').count(), 0, path);
    assert.equal(await page.locator('[data-pomodoro-toggle]').count(), 0, path);
    assert.equal(await page.locator('.quick-fabs-stack').count(), 0, path);
    assert.equal(await page.locator('[data-quick-note-fab]').count(), 1, path);
  }
  assert.deepEqual(requests.filter((url) => /pomodoro/iu.test(url)), []);
  assert.deepEqual(env.errors, []);
});

test('timer sits on pages with the floating buttons and loads its script', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(`${origin}/board`);
  assert.equal(await page.locator('[data-pomodoro]').count(), 1);
  assert.equal(await page.locator('.quick-fabs [data-pomodoro]').count(), 0, 'not inside the Quick add region');
  assert.equal(await page.locator('[data-pomodoro]').getAttribute('aria-label'), 'Pomodoro sayacı');
  assert.notEqual(await page.locator('[data-pomodoro]').getAttribute('data-card-token'), '', 'a token for comments');
  assert.ok(requests.some((url) => /pomodoro/iu.test(url)), 'the timer script is requested');
  // The note form hides the floating buttons, and the timer with them.
  await page.goto(`${origin}/notes/new`);
  assert.equal(await page.locator('[data-pomodoro]').count(), 0);
  assert.equal(await page.locator('.quick-fabs-stack').count(), 0);
  assert.ok(card.id);
  assert.deepEqual(env.errors, []);
});

test('idle timer shows the time of day', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  assert.match(await text(toggle(page)), /14:32/u);
  assert.match(await toggle(page).getAttribute('aria-label'), /^Pomodoro sayacı, 14:32$/u);
  await page.clock.runFor(2 * MINUTE);
  assert.match(await text(toggle(page)), /14:34/u);
  assert.deepEqual(env.errors, []);
});

test('start, minimize and reload keep the countdown', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  assert.equal(await expanded(page), 'true');
  await click(page.locator('[data-pomodoro-start]'));
  assert.match(await text(toggle(page)), /Odak 25:00/u);
  await page.clock.runFor(61_000);
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  await click(page.locator('[data-pomodoro-minimize]'));
  assert.equal(await expanded(page), 'false');
  assert.match(await toggle(page).getAttribute('aria-label'), /odak, 23 dk kaldı/u);
  await page.reload();
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  assert.equal(await expanded(page), 'false');
  // The open state is remembered too.
  await click(toggle(page));
  await page.reload();
  assert.equal(await expanded(page), 'true');
  // Pause keeps the remaining time; resume continues from it.
  await click(page.locator('[data-pomodoro-pause]'));
  await page.clock.runFor(5 * MINUTE);
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  assert.equal(await toggle(page).getAttribute('data-state'), 'paused');
  await click(page.locator('[data-pomodoro-resume]'));
  await page.clock.runFor(1000);
  assert.match(await text(toggle(page)), /Odak 23:58/u);
  assert.deepEqual(env.errors, []);
});

test('phase end shows done without opening the panel', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await click(page.locator('[data-pomodoro-minimize]'));
  // The tick that finds the phase over asks for the lock and draws "done" only once it holds it; wait for that.
  await page.clock.runFor(25 * MINUTE + 1000);
  await settled(page);
  assert.equal(await toggle(page).getAttribute('data-state'), 'done');
  assert.match(await text(toggle(page)), /Odak bitti/u);
  assert.equal(await text(page.locator('[data-app-toast]')), 'Odak bitti. Mola zamanı.');
  assert.equal(await expanded(page), 'false');
  assert.equal(await panel(page).evaluate((node) => node.inert), true, 'the panel stays collapsed');
  // The next step is a break, and it never starts by itself.
  await click(toggle(page));
  assert.equal(await text(page.locator('[data-pomodoro-start]')), 'Molayı başlat');
  await click(page.locator('[data-pomodoro-start]'));
  assert.match(await text(toggle(page)), /Mola 05:00/u);
  assert.deepEqual(env.errors, []);
});

test('Esc and minimize return focus to the button', async (t) => {
  const env = await boot(t, 'en');
  if (!env) return;
  const { page, origin } = env;
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  assert.equal(await expanded(page), 'true');
  assert.equal(await panel(page).evaluate((node) => node.inert), false);
  await page.locator('[data-pomodoro-start]').focus();
  await press(page, 'Escape');
  assert.equal(await expanded(page), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pomodoro-toggle')), true);
  assert.equal(await panel(page).evaluate((node) => node.inert), true);
  // Keyboard only: Enter opens, the minimize button closes.
  await press(page, 'Enter');
  assert.equal(await expanded(page), 'true');
  await page.locator('[data-pomodoro-minimize]').focus();
  await press(page, 'Enter');
  assert.equal(await expanded(page), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pomodoro-toggle')), true);
  // The panel is not modal: the page behind it stays reachable and Esc outside it does nothing to it.
  await click(toggle(page));
  assert.equal(await page.locator('[data-pomodoro-panel]').getAttribute('aria-modal'), null);
  await page.locator('[data-quick-note-fab]').focus();
  await press(page, 'Escape');
  assert.equal(await expanded(page), 'true');
  assert.deepEqual(env.errors, []);
});

test('own lengths are limited and a preset sets the countdown', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  const own = page.locator('[data-pomodoro-length="own"]');
  const focusMin = page.locator('[data-pomodoro-focus-min]');
  const start = page.locator('[data-pomodoro-start]');
  assert.equal(await focusMin.isDisabled(), true, 'own fields wait for the Own choice');
  await check(own);
  assert.equal(await focusMin.isDisabled(), false);
  await fill(focusMin, '181');
  assert.equal(await start.isDisabled(), true);
  assert.equal(await focusMin.getAttribute('aria-invalid'), 'true');
  await fill(focusMin, '0');
  assert.equal(await start.isDisabled(), true);
  await fill(page.locator('[data-pomodoro-break-min]'), '61');
  await fill(focusMin, '30');
  assert.equal(await start.isDisabled(), true, 'the break length is checked too');
  await fill(page.locator('[data-pomodoro-break-min]'), '7');
  assert.equal(await start.isDisabled(), false);
  assert.equal(await focusMin.getAttribute('aria-invalid'), null);
  await click(start);
  assert.match(await text(toggle(page)), /Odak 30:00/u);
  assert.equal(await focusMin.isDisabled(), true, 'lengths are fixed while a timer runs');
  assert.equal(await page.locator('[data-pomodoro-length="50-10"]').isDisabled(), true);
  await click(page.locator('[data-pomodoro-reset]'));
  await check(page.locator('[data-pomodoro-length="50-10"]'));
  await click(start);
  assert.match(await text(toggle(page)), /Odak 50:00/u);
  assert.deepEqual(env.errors, []);
});

test('turning the extension off removes the timer', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, extension, context } = env;
  const other = await context.newPage();
  await freeze(page, '2026-12-11T14:32:00');
  await freeze(other, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await other.goto(`${origin}/notes`);
  assert.equal(await other.locator('[data-pomodoro-toggle]').count(), 1);
  assert.match(await text(toggle(other)), /Odak 25:00/u, 'the other tab shows the running timer');
  // The owner switches the extension off while the timer runs in another tab.
  extension.pomodoro = false;
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.reload();
  await other.reload();
  for (const tab of [page, other]) {
    await tab.clock.runFor(30 * MINUTE);
    assert.equal(await tab.locator('[data-pomodoro]').count(), 0);
    assert.equal(await tab.locator('[data-pomodoro-toggle]').count(), 0);
    assert.equal(await tab.locator('[data-app-toast]').textContent(), '', 'no toast without the timer');
  }
  assert.deepEqual(posts, []);
  assert.deepEqual(env.errors, []);
});

test('an extension setting that cannot be read counts as off', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, extension } = env;
  for (const fail of ['throw', 'reject']) {
    extension.fail = fail;
    const response = await page.goto(`${origin}/board`);
    assert.equal(response.status(), 200, fail);
    assert.equal(await page.locator('[data-pomodoro]').count(), 0, fail);
    assert.equal(await page.locator('[data-quick-note-fab]').count(), 1, fail);
  }
  extension.fail = null;
  await page.goto(`${origin}/board`);
  assert.equal(await page.locator('[data-pomodoro]').count(), 1);
  assert.deepEqual(env.errors, []);
});

test('pausing a phase that already ended ends it instead', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await page.waitForFunction(() => document.querySelector('[data-pomodoro-pause]')?.hidden === false);
  // The clock jumps past the end without a tick, as after a sleeping computer; the button still says Pause.
  await page.clock.setSystemTime(new Date('2026-12-11T15:00:00'));
  await click(page.locator('[data-pomodoro-pause]'));
  await page.waitForFunction(() => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'done');
  assert.equal(await text(page.locator('[data-app-toast]')), 'Odak bitti. Mola zamanı.');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')));
  assert.equal(stored.phase, 'focusDone');
  assert.equal(stored.remainingMs, null);
  assert.match(stored.handled, /^focus:/u);
  assert.deepEqual(env.errors, []);
});

test('a tab with an old copy of the timer does not undo another tab\'s completion', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  const stale = await context.newPage();
  await freeze(page, '2026-12-11T14:32:00');
  await freeze(stale, '2026-12-11T14:32:00');
  // The second tab never hears about what the first one does next: its storage events are dropped, first of all.
  // A background tab's timers are throttled to almost nothing; here its once-a-second tick never runs at all.
  await stale.addInitScript(() => {
    addEventListener('storage', (event) => event.stopImmediatePropagation());
    window.setInterval = () => 0;
  });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await stale.goto(`${origin}/notes`);
  assert.match(await text(toggle(stale)), /Odak 25:00/u);
  await stale.evaluate(() => {
    window.__toasts = [];
    new MutationObserver(() => {
      const shown = document.querySelector('[data-app-toast]').textContent;
      if (shown) window.__toasts.push(shown);
    }).observe(document.querySelector('[data-app-toast]'), { childList: true });
  });
  await page.clock.runFor(25 * MINUTE + 1000);
  await page.waitForFunction(() => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'done');
  const handled = () => page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')).handled);
  const completion = await handled();
  assert.match(completion, /^focus:/u);
  assert.equal(await toggle(stale).getAttribute('data-state'), 'running', 'the old copy still runs');
  // Its next change starts from what is stored, so the completion stays marked...
  await click(toggle(stale));
  await stale.waitForFunction(() => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'done');
  assert.equal(await handled(), completion);
  // ...and its own clock reaching the end announces nothing a second time.
  await stale.clock.runFor(26 * MINUTE);
  await settled(stale);
  assert.deepEqual(await stale.evaluate(() => window.__toasts), []);
  assert.equal(await handled(), completion);
  assert.deepEqual(env.errors, []);
});

test('the timer finishes when the browser refuses storage', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.addInitScript(() => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function read(name) {
      if (name === 'cairn:pomodoro') throw new DOMException('blocked', 'SecurityError');
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function write(name, value) {
      if (name === 'cairn:pomodoro') throw new DOMException('blocked', 'QuotaExceededError');
      return setItem.call(this, name, value);
    };
  });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await page.waitForFunction(() => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'running');
  await page.clock.runFor(10 * MINUTE);
  assert.match(await text(toggle(page)), /Odak 15:0\d/u);
  await page.clock.runFor(15 * MINUTE + 1000);
  await page.waitForFunction(() => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'done');
  assert.equal(await text(page.locator('[data-app-toast]')), 'Odak bitti. Mola zamanı.');
  assert.deepEqual(env.errors, []);
});

test('sound uses the audio context made in the click and keeps it', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.addInitScript(() => {
    const log = { created: 0, resumed: 0, closed: 0, started: 0 };
    window.__audio = log;
    window.AudioContext = class {
      constructor() { log.created += 1; this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
      resume() { log.resumed += 1; this.state = 'running'; return Promise.resolve(); }
      close() { log.closed += 1; return Promise.resolve(); }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node) => node };
      }
      createOscillator() {
        return { frequency: {}, connect: (node) => node, start() { log.started += 1; }, stop() {} };
      }
    };
  });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  assert.equal(await page.evaluate(() => window.__audio.created), 0, 'nothing is made before the owner asks for sound');
  await check(page.locator('[data-pomodoro-sound]'));
  assert.deepEqual(await page.evaluate(() => [window.__audio.created, window.__audio.resumed]), [1, 1]);
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await page.waitForFunction(() => window.__audio.started === 1);
  assert.deepEqual(await page.evaluate(() => window.__audio), { created: 1, resumed: 1, closed: 0, started: 1 });
  assert.deepEqual(env.errors, []);
});

test('timer follows the floating buttons', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const box = (selector) => page.locator(selector).boundingBox();
  // The last three are phones held sideways: the timer shares the row with the round buttons there.
  for (const [width, height] of [[1600, 900], [1280, 800], [375, 700], [885, 340], [667, 320], [568, 300]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/board`);
    const label = `${width}px`, sideways = height < 400;
    const timer = await box('[data-pomodoro-toggle]');
    const note = await box('[data-quick-note-fab]');
    if (sideways) {
      const card = await box('[data-new-card-fab]');
      assert.ok(Math.abs(timer.y + timer.height - (note.y + note.height)) <= 1, `${label}: one row`);
      assert.ok(timer.x >= 0 && timer.x + timer.width <= card.x, `${label}: the timer is left of the buttons`);
    } else {
      assert.ok(timer.y + timer.height <= note.y + 1, `${label}: the timer is above Quick note`);
      assert.ok(Math.abs(timer.x + timer.width - (note.x + note.width)) <= 1,
        `${label}: right-aligned with Quick note`);
    }
    if (width >= 1440) {
      const rail = await box('[data-pinned-panel]');
      assert.ok(note.x + note.width <= rail.x, `${label}: clear of the open pinned rail`);
    }
    await click(toggle(page));
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-pomodoro-panel]')).opacity === '1'
      && getComputedStyle(document.querySelector('[data-pomodoro-panel]')).transform === 'none');
    const open = await box('[data-pomodoro-panel]');
    assert.ok(open.x >= 0 && open.y >= 0 && open.x + open.width <= width && open.y + open.height <= height,
      `${label}: the open panel is inside the viewport`);
    const fabs = await box('.quick-fabs');
    assert.ok(open.y + open.height <= timer.y + 1, `${label}: the panel does not cover the floating buttons`);
    assert.ok(open.y + open.height <= fabs.y, `${label}: the panel clears the Quick add row`);
    if (width < 640) assert.ok(open.width >= width - 40, `${label}: the panel spans the screen`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
      `${label}: nothing scrolls sideways`);
    await click(page.locator('[data-pomodoro-minimize]'));
  }
  assert.deepEqual(env.errors, []);
});

const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// True once the open panel's --pomodoro-lift holds the toast's current height plus the gap, as pomodoro.js sets it.
const liftMatchesToast = () => {
  const root = document.querySelector('[data-pomodoro]');
  const height = document.querySelector('[data-app-toast]').getBoundingClientRect().height;
  const gap = parseFloat(getComputedStyle(root).getPropertyValue('--space-sm')) || 0;
  return root.style.getPropertyValue('--pomodoro-lift') === (height > 0 ? `${height + gap}px` : '0px');
};

for (const [width, height] of [[375, 700], [885, 340], [667, 320], [568, 300]]) test(
  `the toast and the panel keep clear of the floating buttons at ${width}×${height}`, async (t) => {
  const env = await boot(t, 'tr', { width, height });
  if (!env) return;
  const { page, origin } = env;
  const box = (selector) => page.locator(selector).boundingBox();
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await page.waitForFunction(() => document.querySelector('[data-app-toast]').textContent !== '');
  const buttons = ['[data-pomodoro-toggle]', '[data-new-card-fab]', '[data-quick-note-fab]'];
  const hit = (selector) => page.evaluate((target) => {
    const rect = document.querySelector(target).getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest(target) !== null;
  }, selector);
  // The toast rides above the buttons; an open panel moves up out of its way.
  for (const open of [true, false]) {
    if (((await expanded(page)) === 'true') !== open) await click(toggle(page));
    await page.waitForFunction((want) => document.querySelector('[data-pomodoro-toggle]')
      .getAttribute('aria-expanded') === want, String(open));
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // pomodoro.js lifts an open panel by the toast's height from a ResizeObserver, which runs at the next rendering
    // step after the toast changes; a busy runner can be read before that step, so wait for the lift to match.
    if (open) await page.waitForFunction(liftMatchesToast);
    const toastBox = await box('[data-app-toast]');
    assert.ok(toastBox.width > 0, 'the toast is on screen');
    for (const selector of buttons) {
      assert.equal(overlap(toastBox, await box(selector)), false, `${selector} (panel ${open ? 'open' : 'closed'})`);
      assert.equal(await hit(selector), true, `${selector} takes taps (panel ${open ? 'open' : 'closed'})`);
    }
    if (open) {
      const panelBox = await box('[data-pomodoro-panel]');
      assert.equal(overlap(toastBox, panelBox), false, 'not over the open panel');
      assert.ok(panelBox.x >= 0 && panelBox.y >= 0 && panelBox.x + panelBox.width <= width, 'the panel is on screen');
    }
  }
  assert.deepEqual(env.errors, []);
});

test('the panel scrolls inside the room above the buttons on a short screen', async (t) => {
  const env = await boot(t, 'tr', { width: 375, height: 300 });
  if (!env) return;
  const { page, origin } = env;
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-pomodoro-panel]')).opacity === '1');
  const panelBox = await panel(page).boundingBox();
  const timerBox = await toggle(page).boundingBox();
  assert.ok(panelBox.y >= 0 && panelBox.y + panelBox.height <= timerBox.y, 'inside the room above the timer');
  assert.ok(panelBox.height >= 90, `the panel keeps a usable height (${panelBox.height})`);
  assert.equal(await panel(page).evaluate((node) => node.scrollHeight > node.clientHeight), true);
  await panel(page).evaluate((node) => { node.scrollTop = node.scrollHeight; });
  assert.equal(await page.locator('[data-pomodoro-start]').isVisible(), true);
  await page.locator('[data-pomodoro-start]').scrollIntoViewIfNeeded();
  const startBox = await page.locator('[data-pomodoro-start]').boundingBox();
  assert.ok(startBox.y >= panelBox.y && startBox.y + startBox.height <= panelBox.y + panelBox.height + 1,
    'Start can be scrolled into view inside the panel');
  assert.deepEqual(env.errors, []);
});

test('reduced motion opens the panel without a transition', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const durations = () => panel(page).evaluate((node) => getComputedStyle(node).transitionDuration);
  await page.goto(`${origin}/board`);
  assert.notEqual((await durations()).split(', ').every((value) => value === '0s'), true,
    'with motion the panel fades and scales');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.ok((await durations()).split(', ').every((value) => value === '0s'));
  await click(toggle(page));
  assert.equal(await expanded(page), 'true');
  assert.equal(await panel(page).evaluate((node) => node.inert), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.motion = 'less'; });
  assert.ok((await durations()).split(', ').every((value) => value === '0s'), 'Motion: less');
  assert.deepEqual(env.errors, []);
});

// ---- Linked card, comment, notification ----

const commentsOn = (env, text, card = env.card) => {
  const files = readdirSync(env.dir, { recursive: true }).filter((name) => String(name).endsWith('.md'));
  const holder = files.map((name) => readFileSync(join(env.dir, String(name)), 'utf8'))
    .find((body) => body.includes(`id: ${card.id}`));
  return (holder?.match(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'gu')) ?? []).length;
};
const waitDone = (page) => page.waitForFunction(
  () => document.querySelector('[data-pomodoro-toggle]').dataset.state === 'done');
const toastIs = (page, want) => page.waitForFunction(
  (expected) => document.querySelector('[data-app-toast]').textContent === expected, want);
const link = async (page, id) => {
  await page.locator('[data-pomodoro-card]').selectOption(id);
  await settled(page);
};
const COMMENT = 'Pomodoro: 25 dk odak';

test('card list shows To do and Doing cards only', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const column = (key) => ({ column: key });
  cardApi.addCard(env.openWrite(), { title: 'Oil the hinges', ...column('doing') });
  cardApi.addCard(env.openWrite(), { title: 'Check the gate', ...column('review') });
  cardApi.addCard(env.openWrite(), { title: 'Paint the shed', ...column('done') });
  cardApi.addCard(env.openWrite(), { title: 'Old plans', ...column('archive') });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  const select = page.locator('[data-pomodoro-card]');
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  const options = await select.locator('option').allTextContents();
  assert.deepEqual(options.map((title) => title.trim()).sort(),
    ['Check the gate', 'Kart yok', 'Mend the fence', 'Oil the hinges']);
  assert.equal((await select.locator('option').first().textContent()).trim(), 'Kart yok');
  const labels = await select.locator('optgroup').evaluateAll((nodes) => nodes.map((node) => node.label));
  const config = env.open().config.columns;
  assert.deepEqual(labels, ['backlog', 'doing', 'review'].map((key) => config.find((c) => c.key === key).label));
  assert.deepEqual(env.errors, []);
});

test('a linked card that left the list stays selected by title', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  cardApi.addCard(env.openWrite(), { title: 'Oil the hinges', column: 'doing' });
  cardApi.moveCard(env.openWrite(), card.id, { column: 'done' });
  await page.reload();
  const select = page.locator('[data-pomodoro-card]');
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  assert.equal(await select.inputValue(), card.id);
  assert.equal((await select.locator('option:checked').textContent()).trim(), 'Mend the fence');
  assert.equal(await page.locator('[data-pomodoro-comment]').isDisabled(), false);
  await link(page, '');
  assert.equal(await page.locator('[data-pomodoro-comment]').isDisabled(), true, 'no card, nothing to comment on');
  assert.deepEqual(env.errors, []);
});

test('focus end comments on the linked card', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  assert.notEqual(await page.locator('[data-pomodoro]').getAttribute('data-card-token'), '');
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await toastIs(page, 'Odak bitti · yorum eklendi');
  assert.equal(commentsOn(env, COMMENT), 1);
  assert.deepEqual(env.errors, []);
});

test('two tabs write one comment', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  const other = await context.newPage();
  const posts = [];
  context.on('response', (response) => {
    if (response.request().method() === 'POST' && response.url().endsWith('/comment')) posts.push(response.url());
  });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  await other.goto(`${origin}/notes`);
  assert.match(await text(toggle(other)), /Odak 25:00/u);
  // The clock belongs to the browser context, so both tabs reach the end together.
  await page.clock.runFor(25 * MINUTE + 1000);
  await waitDone(page);
  await waitDone(other);
  // The tab that handled it says so once the comment request has been answered.
  await Promise.any([page, other].map((tab) => toastIs(tab, 'Odak bitti · yorum eklendi')));
  await settled(page);
  await settled(other);
  await page.waitForTimeout(500);
  const shown = await Promise.all([page, other].map((tab) => tab.locator('[data-app-toast]').textContent()));
  assert.equal(shown.filter(Boolean).length, 1, 'one tab alerts');
  assert.equal(posts.length, 1, 'one comment request');
  assert.equal(commentsOn(env, COMMENT), 1);
  assert.deepEqual(env.errors, []);
});

test('comment once after reopening', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  await page.close();
  assert.equal(context.pages().length, 0, 'every page is closed');
  const back = await context.newPage();
  await back.clock.setSystemTime(new Date('2026-12-11T15:05:00'));
  await back.goto(`${origin}/board`);
  await waitDone(back);
  await toastIs(back, 'Odak bitti · yorum eklendi');
  assert.equal(commentsOn(env, COMMENT), 1);
  await back.reload();
  await waitDone(back);
  await settled(back);
  assert.equal(commentsOn(env, COMMENT), 1, 'a reload does not comment again');
  assert.deepEqual(env.errors, []);
});

test('a comment on a card that is gone fails and the timer goes on', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  // The card is deleted before the end.
  rmSync(join(env.dir, readdirSync(env.dir, { recursive: true })
    .map(String).find((name) => name.endsWith('.md')
      && readFileSync(join(env.dir, name), 'utf8').includes(`id: ${card.id}`))));
  await page.clock.runFor(25 * MINUTE + 1000);
  await toastIs(page, 'Odak bitti ama yorum eklenemedi.');
  await waitDone(page);
  assert.equal(await toggle(page).getAttribute('data-state'), 'done');
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')))).phase, 'focusDone');
  assert.deepEqual(env.errors.filter((message) => !/40\d|50\d/u.test(message)), []);
});

test('no comment when the option is off or no card is linked', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  const posts = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  // No card linked.
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await toastIs(page, 'Odak bitti. Mola zamanı.');
  // A card linked, but the option off.
  await click(page.locator('[data-pomodoro-reset]'));
  await link(page, card.id);
  await uncheck(page.locator('[data-pomodoro-comment]'));
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await waitDone(page);
  await settled(page);
  assert.deepEqual(posts, []);
  assert.equal(commentsOn(env, COMMENT), 0);
  assert.equal(await page.locator('[data-pomodoro-comment]').isChecked(), false);
  assert.deepEqual(env.errors, []);
});

test('a completion is announced once even when storage refuses the save', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/comment')) posts.push(request.url());
  });
  await page.addInitScript(() => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function write(name, value) {
      if (name === 'cairn:pomodoro' && window.__readOnly) throw new DOMException('read-only', 'QuotaExceededError');
      return setItem.call(this, name, value);
    };
  });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  // The running timer was saved; from here on storage takes nothing.
  await page.evaluate(() => { window.__readOnly = true; });
  await page.clock.runFor(25 * MINUTE + 1000);
  await toastIs(page, 'Odak bitti · yorum eklendi');
  await page.clock.runFor(10 * MINUTE);
  await settled(page);
  await page.waitForTimeout(500);
  assert.equal(await toggle(page).getAttribute('data-state'), 'done');
  assert.equal(posts.length, 1, 'one comment request');
  assert.equal(commentsOn(env, COMMENT), 1);
  assert.deepEqual(env.errors, []);
});

test('the alerts of an expired phase follow the state it ended with, not the edit that found it', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  const second = cardApi.addCard(env.openWrite(), { title: 'Oil the hinges', column: 'doing' }).entity;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  await click(page.locator('[data-pomodoro-start]'));
  // The end passes without a tick; the next thing the owner does is pick another card.
  await page.clock.setSystemTime(new Date('2026-12-11T15:05:00'));
  await link(page, second.id);
  await toastIs(page, 'Odak bitti · yorum eklendi');
  assert.equal(commentsOn(env, COMMENT, card), 1, 'the card it was linked to when focus ended');
  assert.equal(commentsOn(env, COMMENT, second), 0);
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')))).card.id, second.id);
  assert.deepEqual(env.errors, []);
});

test('a click is applied as it was made even if the panel is redrawn meanwhile', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  await link(page, card.id);
  // Another change holds the lock; meanwhile a storage event redraws the boxes from what is stored.
  await page.evaluate(() => {
    navigator.locks.request('cairn-pomodoro', () => new Promise((release) => { window.__release = release; }));
  });
  await page.locator('[data-pomodoro-sound]').check();
  await page.locator('[data-pomodoro-comment]').uncheck();
  await page.evaluate(() => dispatchEvent(new StorageEvent('storage', { key: 'cairn:pomodoro' })));
  assert.equal(await page.locator('[data-pomodoro-sound]').isChecked(), false, 'the redraw showed the stored value');
  await page.evaluate(() => window.__release());
  await settled(page);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')));
  assert.equal(stored.sound, true);
  assert.equal(stored.comment, false);
  assert.deepEqual(env.errors, []);
});

test('the card list fills in even while the picker has focus', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  let release;
  const gate = new Promise((done) => { release = done; });
  await page.route('**/api/board', async (route) => { await gate; await route.continue(); });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.locator('[data-pomodoro-card]').focus();
  release();
  await page.waitForFunction(() => document.querySelectorAll('[data-pomodoro-card] optgroup').length > 0);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pomodoro-card')), true);
  assert.equal(await page.locator('[data-pomodoro-card]').inputValue(), '');
  assert.deepEqual(env.errors, []);
});

test('a long toast lifts the open panel by its own height at 375 px', async (t) => {
  const env = await boot(t, 'tr', { width: 375, height: 700 });
  if (!env) return;
  const { page, origin } = env;
  const box = (selector) => page.locator(selector).boundingBox();
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-pomodoro-panel]')).opacity === '1');
  const sentence = 'Odak bitti ama yorum eklenemedi; kart bulunamadı, ayarları kontrol edip yeniden dene. ';
  await page.evaluate((message) => {
    document.querySelector('[data-app-toast]').textContent = message;
  }, sentence.repeat(2));
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('[data-pomodoro-panel]'))
    .getPropertyValue('--pomodoro-lift')) > 0);
  const toastBox = await box('[data-app-toast]');
  assert.ok(toastBox.height > 100, `the toast wraps to many lines (${toastBox.height})`);
  assert.equal(overlap(toastBox, await box('[data-pomodoro-panel]')), false, 'not over the open panel');
  for (const selector of ['[data-pomodoro-toggle]', '[data-new-card-fab]', '[data-quick-note-fab]']) {
    assert.equal(overlap(toastBox, await box(selector)), false, selector);
  }
  await page.evaluate(() => { document.querySelector('[data-app-toast]').textContent = ''; });
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('[data-pomodoro-panel]'))
    .getPropertyValue('--pomodoro-lift')) === 0);
  assert.deepEqual(env.errors, []);
});

// A Notification stand-in. The permission belongs to the site, so every tab shares it through storage.
const stubNotification = ({ permission, answer = permission }) => {
  window.__notes = [];
  window.__asked = 0;
  window.Notification = class {
    static get permission() { return localStorage.getItem('__permission') ?? permission; }
    static requestPermission() {
      window.__asked += 1;
      localStorage.setItem('__permission', answer);
      return Promise.resolve(answer);
    }
    constructor(title, options) { window.__notes.push({ title, options }); }
    close() {}
  };
};

test('desktop notification once per phase end', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.grantPermissions(['notifications'], { origin });
  await context.addInitScript(stubNotification, { permission: 'default', answer: 'granted' });
  const other = await context.newPage();
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  await check(page.locator('[data-pomodoro-notify]'));
  assert.equal(await page.evaluate(() => window.__asked), 1, 'the permission is asked when the box is ticked');
  assert.equal(await page.locator('[data-pomodoro-notify]').isChecked(), true);
  await click(page.locator('[data-pomodoro-start]'));
  await other.goto(`${origin}/notes`);
  await page.clock.runFor(25 * MINUTE + 1000);
  await waitDone(page);
  await waitDone(other);
  await settled(page);
  const calls = (await Promise.all([page, other].map((tab) => tab.evaluate(() => window.__notes)))).flat();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, 'Odak bitti. Mola zamanı.');
  assert.equal(calls[0].options.tag, 'cairn-pomodoro');
  assert.deepEqual(env.errors, []);
});

test('no desktop notification while the option is off', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.grantPermissions(['notifications'], { origin });
  await context.addInitScript(stubNotification, { permission: 'granted' });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  assert.equal(await page.locator('[data-pomodoro-notify]').isChecked(), false);
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await waitDone(page);
  await toastIs(page, 'Odak bitti. Mola zamanı.');
  assert.deepEqual(await page.evaluate(() => window.__notes), []);
  assert.deepEqual(env.errors, []);
});

test('blocked notifications untick the option', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.addInitScript(stubNotification, { permission: 'denied' });
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  const box = page.locator('[data-pomodoro-notify]');
  assert.equal(await box.isDisabled(), true);
  assert.equal(await box.isChecked(), false);
  const hint = page.locator('[data-pomodoro-notify-hint]');
  assert.equal(await hint.isVisible(), true);
  assert.equal(await text(hint), 'Bu tarayıcıda bildirimler engelli.');
  await click(page.locator('[data-pomodoro-start]'));
  await page.clock.runFor(25 * MINUTE + 1000);
  await waitDone(page);
  assert.deepEqual(await page.evaluate(() => window.__notes), []);
  assert.deepEqual(env.errors, []);
});

test('an allowed notification option reminds to check the system settings', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.addInitScript(stubNotification, { permission: 'granted' });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  const tip = page.locator('[data-pomodoro-notify-tip]');
  assert.equal(await tip.isVisible(), false, 'no reminder while the option is off');
  await check(page.locator('[data-pomodoro-notify]'));
  await page.waitForFunction(() => !document.querySelector('[data-pomodoro-notify-tip]').hidden);
  assert.equal(await text(tip), 'Bildirim gelmiyorsa sistem ayarlarında tarayıcının bildirim iznini kontrol et.');
  assert.equal(await page.locator('[data-pomodoro-notify-hint]').isVisible(), false);
  assert.deepEqual(env.errors, []);
});

test('refusing the permission prompt unticks the option', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.addInitScript(stubNotification, { permission: 'default', answer: 'denied' });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  const box = page.locator('[data-pomodoro-notify]');
  assert.equal(await page.locator('[data-pomodoro-notify-hint]').isVisible(), false);
  await check(box).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[data-pomodoro-notify-hint]').hidden);
  assert.equal(await box.isChecked(), false);
  assert.equal(await box.isDisabled(), true);
  assert.deepEqual(env.errors, []);
});

test('without the Notification API the option is hidden', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await context.addInitScript(() => { delete window.Notification; });
  await page.goto(`${origin}/board`);
  await click(toggle(page));
  assert.equal(await page.locator('[data-pomodoro-notify]').isVisible(), false);
  assert.deepEqual(env.errors, []);
});
