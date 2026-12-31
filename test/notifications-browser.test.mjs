import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createEvents } from '../server/events.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createSettings } from '../server/settings.mjs';
import { createUpdates } from '../server/updates.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { addCard, moveCard } from '../core/card.mjs';
import { writeUpdate } from '../core/updates.mjs';
import { packageVersion } from '../core/agent.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';
import { liveCleanup, integrationUnavailable } from './support/live.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const key = Buffer.alloc(32, 21);
const instance = 'run-cccccccccccccccc';

let sharedBrowser = null;
let browserUnavailable = null;

before(async () => {
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    browserUnavailable = 'Astro output missing; run npm run build:app to enable integration coverage.';
    return;
  }
  ({ browser: sharedBrowser, unavailable: browserUnavailable } = await launchLiveChromium({ fullBrowser: true }));
});

after(async () => {
  await sharedBrowser?.close();
});

async function boot(t, { language = 'tr', width = 1280, cards = [], permission = false,
  latest, registry, live = false, pomodoro = false } = {}) {
  useLanguage(language);
  const cleanup = liveCleanup(t);
  if (!sharedBrowser) {
    integrationUnavailable(t, browserUnavailable ?? 'Chromium unavailable.');
    return null;
  }
  const dir = tempDir(t, 'cairn-notify-');
  const home = tempDir(t, 'cairn-notify-home-');
  seedDataDir(dir, { register: false, language });
  const configPath = join(dir, '.cairn/config.json');
  writeFileSync(configPath, `${JSON.stringify(JSON.parse(readFileSync(configPath, 'utf8')), null, 2)}\n`);
  const open = () => openContext({ dataDir: dir, home, env: {}, mode: 'read' });
  const openWrite = () => openContext({ dataDir: dir, home, env: {}, mode: 'write', actor: 'web:owner' });
  for (const fields of cards) addCard(openWrite(), fields);
  const server = createServer();
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const { handler } = await import(new URL('../dist/app/server/entry.mjs', import.meta.url));
  const cardRoutes = createCards({ key, port, open, openWrite });
  const setLatest = (version) => writeUpdate(home, 'check', { checkedAt: new Date().toISOString(), latest: version });
  if (latest) setLatest(latest);
  const watcher = live ? new EventEmitter() : null;
  const streamReady = watcher && new Promise((resolve) => { watcher.reconcile = resolve; });
  const events = watcher ? createEvents(watcher) : undefined;
  if (events) cleanup(() => events.close());
  const updates = latest || registry ? createUpdates({ dir: home,
    fetch: registry ?? (async () => { throw new Error('No network'); }),
    onLatestChange: () => watcher?.emit('change', { kinds: ['update'], ids: [] }),
  }) : undefined;
  if (live) updates?.status(open().config, { startup: true });
  const settings = {
    ...createSettings({ key, port, open, openWrite, updates, now: () => Date.now(), switchLanguage() {} }),
    ...(pomodoro && { extensions: () => ({ pomodoro }) }),
    liveUpdates: () => live };
  const writes = createWrites({ key, port, routes: [...cardRoutes.routes, ...settings.routes], limit: 100 });
  server.on('request', createApp({
    root: repo,
    handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }),
    writes: writes.handle,
    api: createApi({ open, render: renderMarkdown, live: settings.liveUpdates, updates, events }),
    locals: { cairn: createRead({ open, render: renderMarkdown }), cards: cardRoutes, settings },
  }));
  const origin = `http://${siteHost(key)}:${port}`;
  const context = await sharedBrowser.newContext({ viewport: { width, height: 800 } });
  cleanup(() => context.close());
  if (permission) await context.grantPermissions(['notifications'], { origin });
  // Record browser notifications instead of showing them.
  await context.addInitScript(() => {
    window.__notes = [];
    if (!('Notification' in window)) return;
    const Real = window.Notification;
    class Recorder {
      constructor(title, options) {
        window.__notes.push({ title, body: options?.body ?? '' });
        window.__lastNote = this;
      }
      close() {}
      static get permission() { return Real.permission; }
      static requestPermission() { return Real.requestPermission(); }
    }
    window.Notification = Recorder;
  });
  const page = await context.newPage();
  const errors = [];
  // Chrome sometimes asks for /favicon.ico around the login redirect, before the page's own icon link is read.
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  return { page, origin, errors, openWrite, setLatest, streamReady };
}

const toggle = (page) => page.locator('[data-notify-toggle]');
const badge = (page) => page.locator('[data-notify-badge]');
const panel = (page) => page.locator('[data-notify-panel]');
const items = (page) => page.locator('[data-notify-list] .notify-item');
const text = async (locator) => (await locator.innerText()).replace(/\s+/gu, ' ').trim();
// What live-updates.js sends when the stream reports a change in tests that run without the stream.
const liveChange = (page, kinds = ['card']) => page.evaluate((list) => {
  document.dispatchEvent(new CustomEvent('live:change', { detail: { kinds: list } }));
}, kinds);

test('the update notice opens Updates and can be dismissed for one version across tabs and reloads', async (t) => {
  const env = await boot(t, { language: 'en', latest: '99.0.0' });
  if (!env) return;
  const { page, origin, setLatest } = env;
  const gear = page.locator('[data-settings-open]');
  const dot = gear.locator('[data-settings-update-dot]');
  const card = page.locator('[data-update-card]');
  const dialog = page.locator('[data-settings-dialog]');
  const section = dialog.locator('#settings-updates-panel');
  const update = card.getByRole('link', { name: 'Update', exact: true });
  const notes = card.getByRole('link', { name: "What's new" });
  const dismiss = card.getByRole('button', { name: 'Dismiss update notice' });
  const writes = [];
  page.on('request', (request) => { if (request.method() === 'POST') writes.push(request.url()); });
  await card.waitFor();
  assert.equal(await text(card.getByRole('heading')), 'Cairnboard 99.0.0 is ready');
  assert.equal(await page.locator('[data-update-announcement]').textContent(), 'Cairnboard 99.0.0 is ready');
  assert.equal(await gear.getAttribute('href'), '/settings#settings-updates');
  assert.equal(await gear.getAttribute('aria-label'), 'Settings, Cairnboard 99.0.0 is available');
  assert.equal(await gear.getAttribute('title'), await gear.getAttribute('aria-label'));
  assert.equal(await notes.getAttribute('href'), 'https://github.com/Zenginby/cairnboard/releases/tag/v99.0.0');
  assert.equal(await notes.getAttribute('rel'), 'noreferrer');
  await toggle(page).click();
  assert.equal(await card.isHidden(), true);
  assert.equal(await page.locator('[data-update-announcement]').textContent(), '');
  await page.keyboard.press('Escape');
  await card.waitFor();
  assert.equal(await badge(page).isHidden(), true);
  assert.equal(await dot.isVisible(), true);

  await update.focus();
  await page.keyboard.press('Tab');
  assert.equal(await notes.evaluate((link) => link === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await dismiss.evaluate((button) => button === document.activeElement), true);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await section.waitFor();
  assert.equal(await card.isHidden(), true);
  await page.keyboard.press('Escape');
  await card.waitFor();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-update-open'));
  await gear.press('Enter');
  await section.waitFor();
  // Reopened before the browser reports the close: the late event must not cancel the new load.
  await page.evaluate(() => {
    document.querySelector('[data-settings-dialog]').close();
    document.querySelector('[data-settings-open]').click();
  });
  await section.waitFor();
  await page.keyboard.press('Escape');

  const other = await page.context().newPage();
  await other.goto(origin);
  await other.locator('[data-update-card]').waitFor();
  await dismiss.press('Enter');
  assert.equal(await gear.evaluate((link) => link === document.activeElement), true);
  await other.locator('[data-update-card]').waitFor({ state: 'hidden' });
  await page.reload();
  await dot.waitFor();
  assert.equal(await card.isHidden(), true);

  setLatest('99.1.0');
  await liveChange(page, ['update']);
  await card.getByText('Cairnboard 99.1.0 is ready').waitFor();
  assert.equal(await page.locator('[data-update-announcement]').textContent(), 'Cairnboard 99.1.0 is ready');
  await page.goto(`${origin}/settings`);
  await dot.waitFor();
  assert.equal(await card.count(), 0);
  await page.goto(origin);
  await card.waitFor();
  assert.equal(await page.locator('[data-update-announcement]').textContent(), '', 'already announced in this tab');
  assert.deepEqual(writes, []);
  assert.deepEqual(env.errors, []);

  await page.route('**/api/notifications', (route) => route.fulfill({ status: 503 }));
  const failed = page.waitForResponse((response) => response.url().endsWith('/api/notifications')
    && response.status() === 503);
  await liveChange(page);
  await (await failed).finished();
  assert.equal(await card.isVisible(), true);
  assert.equal(await dot.isVisible(), true);
  await page.unroute('**/api/notifications');

  setLatest(packageVersion);
  await liveChange(page);
  await dot.waitFor({ state: 'hidden' });
  assert.equal(await card.isHidden(), true);
  assert.equal(await gear.getAttribute('href'), '/settings');
  assert.equal(await gear.getAttribute('aria-label'), 'Settings');

  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'cairn-updates-dismissed') throw new DOMException('Storage denied', 'SecurityError');
      return save.call(this, key, value);
    };
  });
  setLatest('99.2.0');
  await liveChange(page);
  await card.getByText('Cairnboard 99.2.0 is ready').waitFor();
  await dismiss.press('Enter');
  assert.equal(await card.isHidden(), true);
  assert.equal(await dot.isVisible(), true);
});

test('a delayed startup check refreshes the notice without fetching Home', { timeout: 30_000 }, async (t) => {
  let finish;
  const checked = new Promise((resolve) => { finish = resolve; });
  const env = await boot(t, { live: true, registry: () => checked.then(() => Response.json({ version: '99.0.0' })),
    cards: [{ title: 'Choose the paint', tags: ['waiting'] }] });
  if (!env) return;
  const { page, origin, streamReady } = env;
  const card = page.locator('[data-update-card]');
  await badge(page).waitFor();
  assert.equal(await card.isHidden(), true);
  await streamReady;
  const homeReads = [];
  page.on('request', (request) => { if (request.url() === `${origin}/`) homeReads.push(request.url()); });
  finish();
  await card.getByText('Cairnboard 99.0.0 hazır').waitFor();
  assert.equal(await page.locator('[data-settings-update-dot]').isVisible(), true);
  assert.deepEqual(homeReads, []);
  assert.deepEqual(env.errors, []);
});

test('Check now refreshes the update notice when Settings closes with live updates off', async (t) => {
  let latest = '99.1.0';
  const env = await boot(t, { language: 'en', latest: '99.0.0',
    registry: async () => Response.json({ version: latest }) });
  if (!env) return;
  const { page } = env;
  const card = page.locator('[data-update-card]');
  const gear = page.locator('[data-settings-open]');
  const dialog = page.locator('[data-settings-dialog]');
  const check = async (version) => {
    await card.getByRole('link', { name: 'Update', exact: true }).click();
    await dialog.getByRole('button', { name: 'Check now' }).click();
    await dialog.getByText(`Latest version · ${version}`, { exact: false }).waitFor();
    await page.keyboard.press('Escape');
  };
  await check(latest);
  await card.getByText('Cairnboard 99.1.0 is ready').waitFor();
  assert.match(await gear.getAttribute('aria-label'), /99\.1\.0/u);
  latest = packageVersion;
  await check(latest);
  await gear.locator('[data-settings-update-dot]').waitFor({ state: 'hidden' });
  assert.equal(await card.isHidden(), true);
  assert.equal(await gear.evaluate((link) => link === document.activeElement), true);
  assert.deepEqual(env.errors, []);
});

test('the update card fits with the toast, timer and Quick add at desktop and phone widths', async (t) => {
  const env = await boot(t, { latest: '99.0.0', pomodoro: true });
  if (!env) return;
  const { page } = env;
  const card = page.locator('[data-update-card]');
  const timer = page.locator('[data-pomodoro-panel]');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await card.waitFor();
  await page.setViewportSize({ width: 390, height: 800 });
  await toggle(page).click();
  await panel(page).waitFor();
  assert.equal(await card.isHidden(), true);
  await page.keyboard.press('Escape');
  await card.waitFor();
  await page.locator('[data-pomodoro-toggle]').click();
  await timer.waitFor();
  await page.evaluate(() => { document.querySelector('[data-app-toast]').textContent = 'Odak bitti. Mola zamanı.'; });
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overlaps = await page.evaluate(() => {
      const card = document.querySelector('[data-update-card]').getBoundingClientRect();
      return ['.quick-fabs-stack', '[data-pomodoro-panel]', '[data-app-toast]'].filter((selector) => {
        const other = document.querySelector(selector).getBoundingClientRect();
        return card.right > other.left && card.left < other.right && card.bottom > other.top && card.top < other.bottom;
      });
    });
    const box = await card.boundingBox();
    assert.deepEqual(overlaps, [], `no overlap at ${width}px`);
    assert.ok(box.x >= 0 && box.x + box.width <= width, `card fits at ${width}px`);
    if (width < 640) assert.ok(box.y + box.height <= (await page.locator('.quick-fabs-stack').boundingBox()).y);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    if (width === 320) {
      const withoutCard = await card.evaluate((node) => {
        node.hidden = true;
        const width = document.documentElement.scrollWidth;
        node.hidden = false;
        return width;
      });
      assert.equal(scrollWidth, withoutCard, 'the card adds no overflow to the existing toolbar at 320px');
    } else assert.equal(scrollWidth, width);
  }
  assert.deepEqual(env.errors, []);
  await page.evaluate(readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8'));
  const violations = await card.evaluate(async (node) => (await window.axe.run(node)).violations.map(({ id }) => id));
  assert.deepEqual(violations, []);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await card.isHidden(), true);
});

test('the bell counts cards waiting on the owner and opening the panel marks them read', async (t) => {
  const env = await boot(t, { cards: [{ title: 'Choose the paint', tags: ['waiting'] },
    { title: 'Order the tiles', column: 'doing' }] });
  if (!env) return;
  const { page, origin } = env;
  await page.waitForFunction(() => !document.querySelector('[data-notify-badge]').hidden);
  assert.equal(await text(badge(page)), '1');
  assert.equal(await toggle(page).getAttribute('aria-label'), 'Bildirimler, 1 yeni');
  assert.equal(await toggle(page).getAttribute('aria-expanded'), 'false');
  await toggle(page).click();
  assert.equal(await toggle(page).getAttribute('aria-expanded'), 'true');
  assert.equal(await panel(page).getAttribute('data-open'), 'true');
  assert.equal(await items(page).count(), 1);
  const item = items(page).first();
  assert.match(await text(item), /^Cevabını bekliyor Yeni Choose the paint /u);
  assert.match(await item.locator('a').getAttribute('href'), /^\/cards\/c-[a-z0-9]{6}$/u);
  assert.equal(await badge(page).isHidden(), true);
  assert.equal(await toggle(page).getAttribute('aria-label'), 'Bildirimler');
  await page.keyboard.press('Escape');
  assert.equal(await panel(page).getAttribute('data-open'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-notify-toggle')), true);
  // Read in this browser: another page shows no count, and the item has lost its New mark.
  await page.goto(`${origin}/board`);
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  assert.equal(await badge(page).isHidden(), true);
  await toggle(page).click();
  assert.equal(await items(page).first().locator('.notify-new').count(), 0);
  // A click outside closes it.
  await page.mouse.click(10, 400);
  assert.equal(await panel(page).getAttribute('data-open'), 'false');
  assert.deepEqual(env.errors, []);
});

test('Clear read keeps new items, persists across reloads, and forgets items that leave the list', async (t) => {
  const env = await boot(t, { language: 'en', cards: ['Choose the paint', 'Pick a lamp', 'Order the tiles']
    .map((title) => ({ title, tags: ['waiting'] })) });
  if (!env) return;
  const { page, openWrite } = env;
  const clear = page.getByRole('button', { name: 'Clear read', includeHidden: true });
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '3');
  await toggle(page).click();
  assert.equal(await clear.isHidden(), true);
  await page.keyboard.press('Escape');

  const { entity: card } = addCard(openWrite(), { title: 'Repair the gate', column: 'doing', tags: ['failed'] });
  await liveChange(page);
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '1');
  await toggle(page).click();
  assert.equal(await items(page).count(), 4);
  await toggle(page).focus();
  await page.keyboard.press('Tab');
  assert.equal(await clear.evaluate((button) => button === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await items(page).count(), 1);
  assert.match(await text(items(page).first()), /^Marked failed New Repair the gate /u);
  assert.equal(await clear.isHidden(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-notify-close')), true);

  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  assert.equal(await badge(page).isHidden(), true);
  await toggle(page).click();
  assert.match(await text(items(page).first()), /^Marked failed Repair the gate /u);
  await clear.click();
  assert.equal(await items(page).count(), 0);
  assert.equal(await clear.isHidden(), true);
  assert.equal(await text(page.locator('[data-notify-status]')), 'Nothing new.');
  await page.keyboard.press('Escape');

  moveCard(openWrite(), card.id, { column: 'done' });
  await liveChange(page);
  await page.waitForFunction((key) => !JSON.parse(localStorage.getItem('cairn-notifications-cleared')).includes(key),
    `failed:${card.id}`);
  moveCard(openWrite(), card.id, { column: 'doing' });
  await liveChange(page);
  await page.waitForFunction(() => !document.querySelector('[data-notify-badge]').hidden);
  assert.equal(await text(badge(page)), '1');
  await toggle(page).click();
  assert.match(await text(items(page).first()), /^Marked failed New Repair the gate /u);
  assert.equal(await clear.isHidden(), true);
  assert.deepEqual(env.errors, []);
});

test('a card marked failed later shows up after a live change, and the empty panel says what it lists', async (t) => {
  const env = await boot(t, { language: 'en' });
  if (!env) return;
  const { page, openWrite } = env;
  await toggle(page).click();
  await page.waitForFunction(() => /^Nothing/u.test(document.querySelector('[data-notify-status]').textContent));
  assert.match(await text(page.locator('[data-notify-status]')), /^Nothing waits for you\./u);
  assert.equal(await page.locator('[data-notify-source="cards"]').isHidden(), true);
  await page.keyboard.press('Escape');
  addCard(openWrite(), { title: 'Repair the gate', column: 'doing', tags: ['failed'] });
  await liveChange(page);
  await page.waitForFunction(() => !document.querySelector('[data-notify-badge]').hidden);
  assert.equal(await toggle(page).getAttribute('aria-label'), 'Notifications, 1 new');
  await toggle(page).click();
  assert.match(await text(items(page).first()), /^Marked failed New Repair the gate /u);
  // Changes that touch no cards do not ask again.
  let asked = 0;
  page.on('request', (request) => { if (request.url().endsWith('/api/notifications')) asked += 1; });
  await liveChange(page, ['note']);
  await liveChange(page, ['journal']);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  assert.equal(asked, 0);
  assert.deepEqual(env.errors, []);
});

test('with browser notifications on, only items new since the page loaded are shown as system notifications',
  async (t) => {
    const env = await boot(t, { language: 'en', permission: true,
      cards: [{ title: 'Pick a lamp', tags: ['waiting'] }] });
    if (!env) return;
    const { page, origin, openWrite } = env;
    await page.goto(`${origin}/settings`);
    const on = page.locator('main input[data-browser-notify-value][value="on"]');
    await page.waitForFunction(() => !document.querySelector('main [data-glass-choice]').hidden);
    await on.check();
    assert.equal(await page.evaluate(() => localStorage.getItem('cairn-browser-notifications')), 'on');
    await page.reload();
    assert.equal(await on.isChecked(), true);
    await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
    addCard(openWrite(), { title: 'Answer the plumber', tags: ['waiting'] });
    await liveChange(page);
    await page.waitForFunction(() => window.__notes.length > 0);
    assert.deepEqual(await page.evaluate(() => window.__notes),
      [{ title: 'Waits for your answer', body: 'Answer the plumber' }]);
    await page.locator('main input[data-browser-notify-value][value="off"]').check();
    assert.equal(await page.evaluate(() => localStorage.getItem('cairn-browser-notifications')), null);
    addCard(openWrite(), { title: 'Call the roofer', tags: ['waiting'] });
    await liveChange(page);
    await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '3');
    assert.equal(await page.evaluate(() => window.__notes.length), 1);
    assert.deepEqual(env.errors, []);
  });

test('default notification permission leaves the setting off and dismissing the prompt shows no blocked note',
  async (t) => {
    const env = await boot(t);
    if (!env) return;
    const { page, origin } = env;
    await page.evaluate(() => localStorage.setItem('cairn-browser-notifications', 'on'));
    await page.goto(`${origin}/settings`);
    await page.waitForFunction(() => !document.querySelector('main [data-glass-choice]').hidden);
    const on = page.locator('main input[data-browser-notify-value][value="on"]');
    const off = page.locator('main input[data-browser-notify-value][value="off"]');
    const denied = page.locator('main [data-browser-notify-denied]');
    assert.equal(await page.evaluate(() => Notification.permission), 'default');
    assert.equal(await off.isChecked(), true);
    assert.equal(await denied.isHidden(), true);
    await page.evaluate(() => { Notification.requestPermission = async () => 'default'; });
    await on.click();
    await page.waitForFunction(() => localStorage.getItem('cairn-browser-notifications') === null);
    assert.equal(await off.isChecked(), true);
    assert.equal(await denied.isHidden(), true);
    assert.deepEqual(env.errors, []);
  });

test('four new items show two system notifications and a summary that opens the panel', async (t) => {
  const env = await boot(t, { permission: true, cards: [{ title: 'Pick a lamp', tags: ['waiting'] }] });
  if (!env) return;
  const { page, openWrite } = env;
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  await page.evaluate(() => localStorage.setItem('cairn-browser-notifications', 'on'));
  for (const title of ['Answer the plumber', 'Call the roofer', 'Repair the gate', 'Order the tiles']) {
    addCard(openWrite(), { title, tags: ['waiting'] });
  }
  await liveChange(page);
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 5);
  const titles = await items(page).locator('.notify-title').allTextContents();
  const added = titles.filter((title) => title !== 'Pick a lamp');
  assert.deepEqual(await page.evaluate(() => window.__notes), [
    { title: 'Cevabını bekliyor', body: added[0] },
    { title: 'Cevabını bekliyor', body: added[1] },
    { title: 'Bildirimler', body: '2 bildirim daha' },
  ]);
  const focused = await page.evaluate(() => {
    let focused = false;
    window.focus = () => { focused = true; };
    window.__lastNote.onclick();
    return focused;
  });
  assert.equal(focused, true);
  assert.equal(await panel(page).getAttribute('data-open'), 'true');
  assert.deepEqual(env.errors, []);
});

test('an open panel in a visible tab shows new items without system notifications', async (t) => {
  const env = await boot(t, { permission: true });
  if (!env) return;
  const { page, openWrite } = env;
  await page.evaluate(() => localStorage.setItem('cairn-browser-notifications', 'on'));
  await toggle(page).click();
  await page.waitForFunction(() => document.querySelector('[data-notify-status]').textContent
    === document.querySelector('[data-notify]').dataset.empty);
  assert.equal(await panel(page).getAttribute('data-open'), 'true');
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
  addCard(openWrite(), { title: 'Answer the plumber', tags: ['waiting'] });
  await liveChange(page);
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  assert.match(await text(items(page).first()), /Answer the plumber/u);
  assert.deepEqual(await page.evaluate(() => window.__notes), []);
  assert.deepEqual(env.errors, []);
});

test('turning browser notifications on in another tab starts polling in a hidden tab', async (t) => {
  const env = await boot(t, { permission: true, cards: [{ title: 'Pick a lamp', tags: ['waiting'] }] });
  if (!env) return;
  const { page, origin, openWrite } = env;
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  const other = await page.context().newPage();
  await other.goto(`${origin}/settings`);
  await page.clock.install();
  await page.evaluate(() => {
    // Headless Chromium can report both tabs as visible.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.addEventListener('storage', (event) => {
      if (event.key === 'cairn-browser-notifications') window.__browserChoiceChanged = true;
    });
  });
  addCard(openWrite(), { title: 'Answer the plumber', tags: ['waiting'] });
  await other.evaluate(() => localStorage.setItem('cairn-browser-notifications', 'on'));
  await page.waitForFunction(() => window.__browserChoiceChanged, undefined, { polling: 50 });
  await page.clock.fastForward(60_000);
  await page.waitForFunction(() => window.__notes.length > 0, undefined, { polling: 50 });
  assert.deepEqual(await page.evaluate(() => window.__notes),
    [{ title: 'Cevabını bekliyor', body: 'Answer the plumber' }]);
  assert.deepEqual(env.errors, []);
});

test('tabs count, read and clear their own items, and work with the keyboard', async (t) => {
  const env = await boot(t, { language: 'en', cards: ['Choose the paint', 'Pick a lamp']
    .map((title) => ({ title, tags: ['waiting'] })) });
  if (!env) return;
  const { page, origin } = env;
  const warning = (n) => ({ key: `warning:stale_doing:c-00000${n}`, kind: 'warning', check: 'stale_doing',
    at: '2026-11-18T12:00:00Z', href: `/cards/c-00000${n}`, card: { title: `Repair ${n}` } });
  await page.route('**/api/notifications', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.warnings = [1, 2, 3, 4].map(warning);
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${origin}/board`);
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '6');
  const tab = (name) => page.locator(`[data-notify-tab="${name}"]`);
  const shown = page.locator('.notify-item:visible');
  const clear = page.getByRole('button', { name: 'Clear read', includeHidden: true });
  await toggle(page).click();
  assert.equal(await tab('cards').getAttribute('aria-selected'), 'true');
  assert.equal(await shown.count(), 2);
  // Only the cards are read: the warnings still count, on their tab and on the bell.
  assert.equal(await text(badge(page)), '4');
  assert.equal(await tab('warnings').getAttribute('aria-label'), 'Warnings, 4 new');
  assert.equal(await tab('cards').getAttribute('aria-label'), null);
  await tab('cards').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await tab('updates').evaluate((node) => node === document.activeElement), true);
  assert.equal(await text(page.locator('[data-notify-status]')), 'No updates.');
  assert.equal(await text(badge(page)), '4');
  await page.keyboard.press('End');
  assert.equal(await tab('warnings').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-notify-content]').getAttribute('aria-labelledby'), 'notify-tab-warnings');
  assert.equal(await shown.count(), 4);
  assert.equal(await shown.first().locator('.notify-new').count(), 1);
  assert.equal(await badge(page).isHidden(), true);
  await page.keyboard.press('ArrowRight');
  assert.equal(await tab('cards').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  // Nothing new: Cards again. Clearing the warnings leaves the cards.
  await toggle(page).click();
  assert.equal(await tab('cards').getAttribute('aria-selected'), 'true');
  await tab('warnings').click();
  await clear.click();
  assert.equal(await shown.count(), 0);
  assert.equal(await text(page.locator('[data-notify-status]')), 'Nothing new.');
  await tab('cards').click();
  assert.equal(await shown.count(), 2);
  assert.deepEqual(env.errors, []);
});

test('a panel opened before the first answer picks the tab with news; later news counts on its own tab', async (t) => {
  const env = await boot(t, { language: 'en' });
  if (!env) return;
  const { page, origin, openWrite } = env;
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  await page.route('**/api/notifications', async (route) => {
    await held;
    const response = await route.fetch();
    const body = await response.json();
    body.data.warnings = [{ key: 'warning:stale_doing:c-000001', kind: 'warning', check: 'stale_doing',
      at: '2026-11-18T12:00:00Z', href: '/cards/c-000001', card: { title: 'Repair 1' } }];
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${origin}/board`);
  await toggle(page).click();
  assert.equal(await text(page.locator('[data-notify-status]')), 'Loading notifications…');
  answer();
  const warnings = page.locator('[data-notify-tab="warnings"]');
  await page.waitForFunction(() => document.querySelector('[data-notify-source="warnings"] .notify-new'));
  assert.equal(await warnings.getAttribute('aria-selected'), 'true');
  assert.equal(await badge(page).isHidden(), true);
  addCard(openWrite(), { title: 'Answer the plumber', tags: ['waiting'] });
  await liveChange(page);
  await page.waitForFunction(() => !document.querySelector('[data-notify-badge]').hidden);
  assert.equal(await text(badge(page)), '1');
  assert.equal(await page.locator('[data-notify-tab="cards"]').getAttribute('aria-label'), 'Cards, 1 new');
  assert.equal(await warnings.getAttribute('aria-selected'), 'true', 'news does not switch the tab');
  assert.deepEqual(env.errors, []);
});

test('the tabs never overflow with counts and long titles, from the narrowest phone to a desktop', async (t) => {
  const env = await boot(t, { width: 320 });
  if (!env) return;
  const { page, origin } = env;
  await page.route('**/api/notifications', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const many = (kind) => Array.from({ length: 12 }, (_, i) => ({ key: `${kind}:${i}`, kind, version: '99.0.0',
      check: 'stale_doing', at: '2026-11-18T12:00:00Z', href: '/board', card: { title: 'Uzunbirbaslik'.repeat(8) } }));
    body.data.items = [...many('waiting'), ...many('notes')];
    body.data.total = 24;
    body.data.warnings = many('warning');
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${origin}/board`);
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '9+');
  for (const width of [320, 375, 430, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await page.evaluate(() => localStorage.removeItem('cairn-notifications-seen'));
    await toggle(page).click();
    const result = await page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect();
      const row = document.querySelector('[data-notify-tabs]'), all = [...row.children];
      const content = document.querySelector('[data-notify-content]');
      const labels = [...row.querySelectorAll('.notify-tab-label')];
      return { counts: row.querySelectorAll('.notify-tab-count:not([hidden])').length,
        inside: all.every((tab) => box(tab).left >= box(row).left && box(tab).right <= box(row).right),
        apart: all.every((tab, i) => !i || box(tab).left >= box(all[i - 1]).right),
        whole: labels.every((label) => label.scrollWidth <= label.clientWidth),
        content: content.scrollWidth <= content.clientWidth,
        page: document.documentElement.scrollWidth <= innerWidth };
    });
    assert.deepEqual(result, { counts: 2, inside: true, apart: true, whole: true, content: true, page: true },
      `${width}px`);
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(env.errors, []);
});

test('the panel fits a phone screen', async (t) => {
  const env = await boot(t, { width: 375,
    cards: [{ title: 'Water the ferns on the north balcony every morning', tags: ['waiting'] }] });
  if (!env) return;
  const { page } = env;
  await toggle(page).click();
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 1);
  const box = await panel(page).boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  assert.deepEqual(env.errors, []);
});

test('the open panel stays above the floating buttons and the pinned rail', async (t) => {
  const cards = Array.from({ length: 12 }, (_, i) => ({ title: `Sort shelf ${i + 1}`, tags: ['waiting'] }));
  const env = await boot(t, { width: 1600, cards });
  if (!env) return;
  const { page } = env;
  await toggle(page).click();
  await page.waitForFunction(() => document.querySelector('[data-notify-list]').children.length === 12);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  const box = await panel(page).boundingBox();
  const covered = await page.evaluate(({ x, y, width, height }) => {
    const points = [[x + width - 24, y + 24], [x + width / 2, y + height - 24], [x + width - 24, y + height - 24]];
    return points.filter(([px, py]) => !document.querySelector('[data-notify-panel]')
      .contains(document.elementFromPoint(px, py))).length;
  }, box);
  assert.equal(covered, 0);
  assert.deepEqual(env.errors, []);
});
