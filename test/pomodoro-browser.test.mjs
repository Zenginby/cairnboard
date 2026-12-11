import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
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
import { useLanguage } from '../src/i18n/index.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';
import { liveCleanup, liveUnavailable } from './support/live.mjs';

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
    liveUnavailable(t, browserUnavailable ?? 'Chromium unavailable.');
    return null;
  }
  const dir = tempDir(t, 'cairn-pomodoro-');
  const home = tempDir(t, 'cairn-pomodoro-home-');
  seedDataDir(dir, { register: false, language });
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
    liveUpdates: () => false, extensions: () => ({ pomodoro: extension.pomodoro }) };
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
  return { page, origin, extension, card, errors, context };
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
  assert.equal(await page.locator('[data-pomodoro]').getAttribute('data-card-token'), '');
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
  await toggle(page).click();
  assert.equal(await expanded(page), 'true');
  await page.locator('[data-pomodoro-start]').click();
  assert.match(await text(toggle(page)), /Odak 25:00/u);
  await page.clock.runFor(61_000);
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  await page.locator('[data-pomodoro-minimize]').click();
  assert.equal(await expanded(page), 'false');
  assert.match(await toggle(page).getAttribute('aria-label'), /odak, 23 dk kaldı/u);
  await page.reload();
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  assert.equal(await expanded(page), 'false');
  // The open state is remembered too.
  await toggle(page).click();
  await page.reload();
  assert.equal(await expanded(page), 'true');
  // Pause keeps the remaining time; resume continues from it.
  await page.locator('[data-pomodoro-pause]').click();
  await page.clock.runFor(5 * MINUTE);
  assert.match(await text(toggle(page)), /Odak 23:59/u);
  assert.equal(await toggle(page).getAttribute('data-state'), 'paused');
  await page.locator('[data-pomodoro-resume]').click();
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
  await toggle(page).click();
  await page.locator('[data-pomodoro-start]').click();
  await page.locator('[data-pomodoro-minimize]').click();
  await page.clock.runFor(25 * MINUTE + 1000);
  assert.equal(await toggle(page).getAttribute('data-state'), 'done');
  assert.match(await text(toggle(page)), /Odak bitti/u);
  assert.equal(await text(page.locator('[data-app-toast]')), 'Odak bitti. Mola zamanı.');
  assert.equal(await expanded(page), 'false');
  assert.equal(await panel(page).evaluate((node) => node.inert), true, 'the panel stays collapsed');
  // The next step is a break, and it never starts by itself.
  await toggle(page).click();
  assert.equal(await text(page.locator('[data-pomodoro-start]')), 'Molayı başlat');
  await page.locator('[data-pomodoro-start]').click();
  assert.match(await text(toggle(page)), /Mola 05:00/u);
  assert.deepEqual(env.errors, []);
});

test('Esc and minimize return focus to the button', async (t) => {
  const env = await boot(t, 'en');
  if (!env) return;
  const { page, origin } = env;
  await page.goto(`${origin}/board`);
  await toggle(page).click();
  assert.equal(await expanded(page), 'true');
  assert.equal(await panel(page).evaluate((node) => node.inert), false);
  await page.locator('[data-pomodoro-start]').focus();
  await page.keyboard.press('Escape');
  assert.equal(await expanded(page), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pomodoro-toggle')), true);
  assert.equal(await panel(page).evaluate((node) => node.inert), true);
  // Keyboard only: Enter opens, the minimize button closes.
  await page.keyboard.press('Enter');
  assert.equal(await expanded(page), 'true');
  await page.locator('[data-pomodoro-minimize]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await expanded(page), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pomodoro-toggle')), true);
  // The panel is not modal: the page behind it stays reachable and Esc outside it does nothing to it.
  await toggle(page).click();
  assert.equal(await page.locator('[data-pomodoro-panel]').getAttribute('aria-modal'), null);
  await page.locator('[data-quick-note-fab]').focus();
  await page.keyboard.press('Escape');
  assert.equal(await expanded(page), 'true');
  assert.deepEqual(env.errors, []);
});

test('own lengths are limited and a preset sets the countdown', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await toggle(page).click();
  const own = page.locator('[data-pomodoro-length="own"]');
  const focusMin = page.locator('[data-pomodoro-focus-min]');
  const start = page.locator('[data-pomodoro-start]');
  assert.equal(await focusMin.isDisabled(), true, 'own fields wait for the Own choice');
  await own.check();
  assert.equal(await focusMin.isDisabled(), false);
  await focusMin.fill('181');
  assert.equal(await start.isDisabled(), true);
  assert.equal(await focusMin.getAttribute('aria-invalid'), 'true');
  await focusMin.fill('0');
  assert.equal(await start.isDisabled(), true);
  await page.locator('[data-pomodoro-break-min]').fill('61');
  await focusMin.fill('30');
  assert.equal(await start.isDisabled(), true, 'the break length is checked too');
  await page.locator('[data-pomodoro-break-min]').fill('7');
  assert.equal(await start.isDisabled(), false);
  assert.equal(await focusMin.getAttribute('aria-invalid'), null);
  await start.click();
  assert.match(await text(toggle(page)), /Odak 30:00/u);
  assert.equal(await focusMin.isDisabled(), true, 'lengths are fixed while a timer runs');
  assert.equal(await page.locator('[data-pomodoro-length="50-10"]').isDisabled(), true);
  await page.locator('[data-pomodoro-reset]').click();
  await page.locator('[data-pomodoro-length="50-10"]').check();
  await start.click();
  assert.match(await text(toggle(page)), /Odak 50:00/u);
  assert.deepEqual(env.errors, []);
});

test('turning the extension off removes the timer', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, extension, context } = env;
  const other = await context.newPage();
  await freeze(page, '2026-12-11T14:32:00');
  await page.goto(`${origin}/board`);
  await toggle(page).click();
  await page.locator('[data-pomodoro-start]').click();
  await other.goto(`${origin}/notes`);
  assert.equal(await other.locator('[data-pomodoro-toggle]').count(), 1);
  // The owner switches the extension off while the timer runs in another tab.
  extension.pomodoro = false;
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.clock.runFor(30 * MINUTE);
  await page.reload();
  assert.equal(await page.locator('[data-pomodoro]').count(), 0);
  assert.equal(await page.locator('[data-pomodoro-toggle]').count(), 0);
  await other.reload();
  assert.equal(await other.locator('[data-pomodoro]').count(), 0);
  assert.equal(await page.locator('[data-app-toast]').textContent(), '', 'no toast without the timer');
  assert.deepEqual(posts, []);
  assert.deepEqual(env.errors, []);
});

test('timer follows the floating buttons', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const box = (selector) => page.locator(selector).boundingBox();
  for (const [width, height] of [[1600, 900], [1280, 800], [375, 700]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/board`);
    const label = `${width}px`;
    const timer = await box('[data-pomodoro-toggle]');
    const note = await box('[data-quick-note-fab]');
    assert.ok(timer.y + timer.height <= note.y + 1, `${label}: the timer is above Quick note`);
    assert.ok(Math.abs(timer.x + timer.width - (note.x + note.width)) <= 1, `${label}: right-aligned with Quick note`);
    if (width >= 1440) {
      const rail = await box('[data-pinned-panel]');
      assert.ok(note.x + note.width <= rail.x, `${label}: clear of the open pinned rail`);
    }
    await toggle(page).click();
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
    await page.locator('[data-pomodoro-minimize]').click();
  }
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
  await toggle(page).click();
  assert.equal(await expanded(page), 'true');
  assert.equal(await panel(page).evaluate((node) => node.inert), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.motion = 'less'; });
  assert.ok((await durations()).split(', ').every((value) => value === '0s'), 'Motion: less');
  assert.deepEqual(env.errors, []);
});
