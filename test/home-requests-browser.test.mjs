import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createEvents } from '../server/events.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { addCard, commentCard, moveCard } from '../core/card.mjs';
import { resolve, update } from '../core/entity.mjs';
import { create } from '../core/project.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';

process.env.CAIRN_LANGUAGE = 'en';
const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 13), instance = 'run-bbbbbbbbbbbbbbbb';

test('Home requests expand, survive live changes and offer safe drafts', { timeout: 90_000 }, async (t) => {
  const cleanup = liveCleanup(t);
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    return integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
  }
  let browser;
  try {
    const { executablePath } = resolveBrowser('chromium', { downloadedPath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, timeout: 15_000,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP *.cairnboard.localhost 127.0.0.1'] });
  } catch (error) {
    return integrationUnavailable(t, `Browser unavailable: ${error.message.split('\n')[0]}`);
  }
  cleanup(() => browser.close());
  const server = createServer();
  cleanup(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    return liveUnavailable(t, 'Loopback listen unavailable');
  }
  const port = server.address().port;
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock(new Date().toISOString());
  seedDataDir(dataDir, { register: false });
  const options = { dataDir, home, clock, env: {} };
  const open = () => openContext({ mode: 'read', ...options });
  const agent = () => openContext({ mode: 'write', ...options, actor: 'cli:worker' });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  const project = create(agent(), { title: 'Reading room' }).entity.id;
  const otherProject = create(agent(), { title: 'Garden' }).entity.id;
  const add = (fields, body = '') => {
    clock.advance(1000);
    return addCard(agent(), fields, body).entity.id;
  };
  const queue = Array.from({ length: 6 }, (_, i) => add({
    title: `Later ${i}`, project, needs: `Request ${i}`, priority: 'important',
  }));
  const third = add({ title: 'Shelf', project, needs: 'Pick heights', priority: 'urgent' });
  const second = add({ title: 'Bench', project: otherProject, needs: 'Pick wood', priority: 'urgent' });
  // A question may have 500 characters.
  const question = 'Pick a color. '.repeat(20) + 'https://example.test/' + 'a'.repeat(160);
  const first = add({ title: 'Reading room: Choose <lamp>', project, priority: 'urgent',
    needs: question, choices: ['Blue', 'Green'], now: 'Measure', next: 'Order',
    assignee: 'worker' }, '## Acceptance\n\n- [x] First\n- [x] Second\n- [ ] Third\n- [ ] Fourth\n- [ ] Fifth\n');
  const firstPath = join(dataDir, resolve(open(), 'card', first).path);
  const original = await readFile(firstPath, 'utf8');
  await writeFile(firstPath, original.replace(/^assignee: .*$/mu, 'assignee: worker\nlease: 2020-01-01T00:00:00Z'));
  const before = await readFile(firstPath, 'utf8');
  const watcher = new EventEmitter();
  watcher.reconcile = async () => {};
  const events = createEvents(watcher);
  cleanup(() => events.close());
  const cards = createCards({ key, port, open, openWrite });
  const settings = createSettings({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: [...cards.routes, ...settings.routes] });
  const { handler } = await import('../dist/app/server/entry.mjs');
  server.on('request', createApp({ root: repo, handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }), writes: writes.handle,
    api: createApi({ open, events, render: renderMarkdown }),
    locals: { cards, settings, cairn: createRead({ open, render: renderMarkdown }) } }));

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(5000);
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(origin + '/');
  await page.waitForLoadState('load');
  // A dirty picker holds the live redraw, and closing discards the choice before releasing it.
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((entry) =>
    entry.name.endsWith('/api/reconcile')));
  const picker = page.locator('#home-picker'), summary = picker.locator('summary');
  const tick = picker.getByRole('checkbox', { name: 'Reading room' });
  const pause = () => page.evaluate(() => document.documentElement.dataset.livePausedBy);
  await summary.click();
  await tick.uncheck();
  assert.equal(await pause(), 'home-picker');
  await tick.evaluate((node) => { window.pickerTick = node; });
  await page.evaluate(() => {
    window.pickerDelivered = false;
    document.addEventListener('live:change', () => { window.pickerDelivered = true; }, { once: true });
  });
  clock.advance(1000);
  update(agent(), 'card', queue[5], { title: 'Later changed' });
  watcher.emit('change', { kinds: ['card'] });
  await page.waitForFunction(() => window.pickerDelivered);
  assert.equal(await tick.isChecked(), false);
  assert.equal(await tick.evaluate((node) => node === window.pickerTick && node === document.activeElement), true);
  await summary.click();
  await page.waitForFunction(() => !document.documentElement.dataset.livePaused);
  await page.waitForFunction(() => window.pickerTick && !window.pickerTick.isConnected);
  await summary.click();
  assert.equal(await tick.isChecked(), true);
  await tick.focus();
  const tickId = await tick.getAttribute('id');
  await tick.evaluate((node) => { window.pickerTick = node; });
  clock.advance(1000);
  update(agent(), 'card', queue[5], { title: 'Later 5' });
  watcher.emit('change', { kinds: ['card'] });
  await page.waitForFunction(() => !window.pickerTick.isConnected);
  assert.equal(await picker.getAttribute('open') !== null, true);
  assert.equal(await tick.evaluate((node) => node === document.activeElement), true);
  assert.equal(await tick.getAttribute('id'), tickId);
  // Reverting a tick releases the pause; closing without any pending update resets the form too.
  await tick.uncheck();
  await tick.check();
  assert.equal(await pause(), undefined);
  await tick.uncheck();
  await summary.click();
  await page.waitForFunction(() => !document.documentElement.dataset.livePaused);
  await summary.click();
  assert.equal(await tick.isChecked(), true);
  await tick.uncheck();
  assert.equal(await pause(), 'home-picker');
  await tick.evaluate((node) => {
    node.checked = node.defaultChecked;
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(await pause(), undefined);
  await summary.click();
  const section = page.locator('.home-requests');
  const tiles = section.locator('.request-tile button');
  const button = (id) => page.locator(`#request-${id}`);
  const panel = async (trigger) => page.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);
  const expanded = (trigger) => trigger.getAttribute('aria-expanded');
  // Columns can end on a fraction of a pixel.
  const fillsTheRow = async (part) => Math.abs((await part.boundingBox()).width
    - (await section.locator('.request-tiles').boundingBox()).width) < 1;
  const queueButton = button('queue');
  await tiles.first().waitFor();
  assert.equal(await tiles.count(), 3);
  assert.equal(await tiles.first().getAttribute('id'), `request-${first}`);
  assert.equal(await tiles.nth(1).getAttribute('id'), `request-${second}`);
  assert.equal(await expanded(tiles.first()), 'false');
  assert.equal(await expanded(queueButton), 'false');
  assert.match(await queueButton.innerText(), /Next requests.*6.*Later/su);
  assert.equal(await section.getByRole('link', { name: 'All (9)' }).getAttribute('href'), '/waiting');
  assert.match(await tiles.first().ariaSnapshot(), /Reading room.*Urgent.*Pick a color/su);
  // A press and its inverse must restore the server's attribute order as well as the visible state.
  const roundTrip = await page.evaluate(({ first, row }) => {
    const main = document.querySelector('main');
    const before = main.innerHTML;
    const tile = document.getElementById(`request-${first}`);
    const queue = document.getElementById('request-queue');
    const queued = document.getElementById(`request-${row}`);
    tile.click();
    queue.click();
    queued.click();
    const open = [tile, queue, queued].every((button) =>
      button.getAttribute('aria-expanded') === 'true'
      && !document.getElementById(button.getAttribute('aria-controls')).hidden);
    queued.click();
    queue.click();
    tile.click();
    return { open, restored: main.innerHTML === before };
  }, { first, row: queue[5] });
  assert.deepEqual(roundTrip, { open: true, restored: true });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const animationCounts = await button(first).evaluate((node) => {
    const root = document.documentElement;
    const motion = root.getAttribute('data-motion');
    const panel = document.getElementById(node.getAttribute('aria-controls'));
    root.removeAttribute('data-motion');
    node.click();
    const normal = panel.getAnimations().filter((animation) => animation.playState === 'running').length;
    node.click();
    root.dataset.motion = 'less';
    node.click();
    const less = panel.getAnimations().length;
    node.click();
    if (motion === null) root.removeAttribute('data-motion');
    else root.setAttribute('data-motion', motion);
    return { normal, less };
  });
  assert.deepEqual(animationCounts, { normal: 1, less: 0 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await button(first).click();
  await queueButton.click();
  await button(queue[5]).click();
  const firstPanel = await panel(button(first));
  for (const theme of ['bento', 'paper', 'graphite', 'cam']) {
    await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
    for (const width of [1100, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await expanded(button(first)), 'true');
      assert.equal(await expanded(queueButton), 'true');
      assert.equal(await firstPanel.isVisible(), true);
      assert.equal(await (await panel(button(queue[5]))).isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false,
        `${theme} at ${width}px with long request and queue open`);
      assert.ok((await tiles.first().boundingBox()).height >= 44);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'bento'; });
  await page.setViewportSize({ width: 1280, height: 900 });
  await button(queue[5]).click();
  await queueButton.click();
  await button(first).click();
  await tiles.first().scrollIntoViewIfNeeded();
  const initialTop = (await tiles.first().boundingBox()).y;
  await tiles.first().click();
  await firstPanel.waitFor();
  assert.equal(await firstPanel.evaluate((node) => node.getAnimations().length), 0);
  assert.match(await tiles.first().innerText(), /Choose <lamp>/u);
  assert.equal(await tiles.first().getByText(/Pick a color/u).isVisible(), false);
  assert.ok(Math.abs((await tiles.first().boundingBox()).y - initialTop) < 2);
  assert.match(await firstPanel.innerText(), /Pick a color\. .*Now.*Measure.*Next.*Order.*worker/su);
  assert.match(await firstPanel.innerText(), /claim ended.*Acceptance items.*2\/5/su);
  assert.equal(await firstPanel.locator('.request-panel-upper p').innerText(), question);
  assert.ok(await fillsTheRow(firstPanel));
  assert.equal(await firstPanel.getByRole('link', { name: 'Open card' }).getAttribute('href'), `/cards/${first}`);
  await tiles.nth(1).focus();
  await page.keyboard.press('Enter');
  assert.equal(await expanded(tiles.first()), 'false');
  assert.equal(await expanded(tiles.nth(1)), 'true');
  await page.keyboard.press('Space');
  assert.equal(await expanded(tiles.nth(1)), 'false');
  assert.equal(await page.evaluate(() => document.activeElement.id), `request-${second}`);
  await queueButton.click();
  assert.equal(await section.getByRole('link', { name: '2 more' }).getAttribute('href'), '/waiting');
  await button(queue[5]).click();
  await button(queue[4]).click();
  assert.equal(await expanded(button(queue[5])), 'true');
  assert.equal(await expanded(button(queue[4])), 'true');
  await button(second).click();
  await button(queue[5]).focus();
  // Put the other open urgent card ahead of the promoted row, so blindly keeping the first open tile fails.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate((id) => {
    window.redrawAnimations = null;
    const inspect = () => {
      const button = document.getElementById(id);
      if (button?.closest('.request-tile')) {
        const panel = document.getElementById(button.getAttribute('aria-controls'));
        window.redrawAnimations = panel.getAnimations().length;
        document.removeEventListener('live:updated', inspect);
      }
    };
    document.addEventListener('live:updated', inspect);
  }, `request-${queue[5]}`);
  clock.advance(1000);
  update(agent(), 'card', queue[5], { priority: 'urgent' });
  clock.advance(1000);
  update(agent(), 'card', second, { needs: 'Pick a durable wood' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-tile #request-${queue[5]}`).waitFor();
  assert.equal(await tiles.first().getAttribute('id'), `request-${second}`);
  await page.waitForFunction(() => window.redrawAnimations !== null);
  assert.equal(await page.evaluate(() => window.redrawAnimations), 0);
  await page.waitForFunction((id) => document.activeElement.id === id, `request-${queue[5]}`);
  assert.equal(await expanded(button(queue[5])), 'true');
  assert.equal(await expanded(button(second)), 'false');
  assert.equal(await expanded(queueButton), 'true');
  assert.equal(await expanded(button(queue[4])), 'true');
  const leavingPanel = await panel(button(queue[5]));
  clock.advance(1000);
  commentCard(openWrite(), queue[5], 'Approved');
  watcher.emit('change', { kinds: ['card'] });
  await button(queue[5]).waitFor({ state: 'detached' });
  await leavingPanel.waitFor({ state: 'detached' });
  await page.locator('main:focus').waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });

  // A tile pushed into the closed queue must remain visible even after focus leaves its button.
  await queueButton.click();
  assert.equal(await expanded(queueButton), 'false');
  await button(third).click();
  const blur = async () => {
    await page.evaluate(() => document.activeElement.blur());
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  };
  await blur();
  const newcomer = add({ title: 'New urgent decision', project, priority: 'urgent', needs: 'Pick a finish' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-row #request-${third}`).waitFor({ state: 'attached' });
  assert.equal(await expanded(queueButton), 'true');
  assert.equal(await expanded(button(third)), 'true');
  assert.equal(await (await panel(button(third))).isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  moveCard(agent(), newcomer, { column: 'done' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-tile #request-${third}`).waitFor();

  // The last pressed tile is being read. Push the still-open row ahead of it while focus is on the body.
  assert.equal(await expanded(button(queue[4])), 'true');
  await button(first).click();
  await blur();
  clock.advance(1000);
  update(agent(), 'card', queue[4], { priority: 'urgent' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-tile #request-${queue[4]}`).waitFor();
  assert.equal(await tiles.first().getAttribute('id'), `request-${queue[4]}`);
  assert.equal(await expanded(button(first)), 'true');
  assert.equal(await expanded(button(queue[4])), 'false');
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  clock.advance(1000);
  update(agent(), 'card', queue[4], { priority: 'important' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-row #request-${queue[4]}`).waitFor();
  await button(first).click();

  await page.setViewportSize({ width: 390, height: 812 });
  await button(first).click();
  await button(third).evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const top = (await button(third).boundingBox()).y;
  await button(third).click();
  assert.ok(Math.abs((await button(third).boundingBox()).y - top) < 2);
  assert.equal(await expanded(button(first)), 'false');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await button(first).click();
  // Control the guard's clock independently of machine speed. No actual answer is sent.
  await page.addInitScript(() => {
    if (!/^\/cards\/[^/]+$/u.test(location.pathname)) return;
    window.guardTime = 0;
    window.answerAttempts = [];
    Object.defineProperty(performance, 'now', { value: () => window.guardTime });
    window.addEventListener('submit', (event) => {
      if (!event.target.matches('[data-answer-form]')) return;
      window.answerAttempts.push(event.defaultPrevented);
      event.preventDefault();
    });
  });
  await (await panel(button(first))).getByRole('link', { name: 'Green' }).click();
  await page.waitForURL(`${origin}/cards/${first}?answer=2`);
  await page.waitForLoadState('load');
  assert.equal(await page.locator('[data-answer-form] textarea').inputValue(), 'Green');
  const send = page.locator('[data-answer-form] button[type="submit"]');
  await send.evaluate((node) => node.click());
  assert.deepEqual(await page.evaluate(() => window.answerAttempts), [true]);
  assert.equal(await send.isEnabled(), true);
  await page.evaluate(() => { window.guardTime = 601; });
  assert.equal(await send.evaluate((node) => node.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', repeat: true, bubbles: true, cancelable: true,
  }))), false);
  await send.evaluate((node) => node.click());
  assert.deepEqual(await page.evaluate(() => window.answerAttempts), [true, false]);
  await page.goto(`${origin}/cards/${first}`);
  assert.equal(await page.evaluate(() => window.guardTime), 0);
  await page.locator('[data-answer-form] textarea').fill('Green');
  await send.evaluate((node) => node.click());
  assert.deepEqual(await page.evaluate(() => window.answerAttempts), [false]);
  assert.equal(await readFile(firstPath, 'utf8'), before);

  const tag = add({ title: 'Tag only', tags: ['waiting'], priority: 'urgent' });
  const noId = add({ title: '<script>unsafe</script>', needs: 'No id', priority: 'urgent' });
  const path = join(dataDir, resolve(open(), 'card', noId).path);
  await writeFile(path, (await readFile(path, 'utf8')).replace(/^id: .*\n/mu, ''));
  await page.goto(origin + '/');
  // Neither card has a project, so the second one waits behind the projects that have no tile yet.
  await queueButton.click();
  await button(tag).click();
  assert.match(await (await panel(button(tag))).innerText(), /No question/u);
  const unidentified = section.locator('.request-tile button').filter({ hasText: 'No id' });
  await unidentified.click();
  assert.equal(await (await panel(unidentified)).getByRole('link').count(), 0);
  assert.match(await unidentified.innerText(), /<script>unsafe<\/script>/u);
  const plain = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState() });
  cleanup(() => plain.close());
  const plainPage = await plain.newPage();
  await plainPage.goto(origin + '/');
  for (const request of await plainPage.locator('.request-panel').all()) assert.equal(await request.isVisible(), true);
  for (const id of [first, second, third, tag, ...queue.slice(0, 5)]) moveCard(agent(), id, { column: 'done' });
  await writeFile(path, (await readFile(path, 'utf8')).replace(/^column: .*$/mu, 'column: done'));
  await page.bringToFront();
  await page.goto(origin + '/');
  assert.equal(await section.count(), 0);
  const fresh = add({ title: 'New request', needs: 'Choose a date' });
  // Wait for reconnection before asking the live stream to deliver a new request.
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((entry) =>
    entry.name.endsWith('/api/reconcile')));
  watcher.emit('change', { kinds: ['card'] });
  await button(fresh).waitFor();
  assert.ok(await fillsTheRow(button(fresh)));
  // Only a priority above normal is named.
  assert.equal((await button(fresh).locator('.request-cut').innerText()).trim(), 'Choose a date');
  await button(fresh).click();
  await (await panel(button(fresh))).waitFor();
  // Closing a row must not replace the most recently opened tile in the disclosure memory.
  const high = add({ title: 'High', priority: 'urgent', needs: 'High question' });
  const higher = add({ title: 'Higher', priority: 'urgent', needs: 'Higher question' });
  const low = add({ title: 'Low', priority: 'low', needs: 'Low question' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-row #request-${low}`).waitFor({ state: 'attached' });
  await queueButton.click();
  await button(low).click();
  assert.equal(await expanded(button(fresh)), 'true');
  // Reopen the tile so it is the most recently pressed open request.
  await button(fresh).click();
  await button(fresh).click();
  await button(low).click();
  await blur();
  moveCard(agent(), low, { column: 'done' });
  watcher.emit('change', { kinds: ['card'] });
  await queueButton.waitFor({ state: 'detached' });
  const highest = add({ title: 'Highest', priority: 'urgent', needs: 'Highest question' });
  watcher.emit('change', { kinds: ['card'] });
  await section.locator(`.request-row #request-${fresh}`).waitFor({ state: 'attached' });
  assert.equal(await expanded(queueButton), 'true');
  assert.equal(await (await panel(button(fresh))).isVisible(), true);
  for (const id of [high, higher, highest]) assert.equal(await button(id).count(), 1);
  assert.deepEqual(errors, []);
});
