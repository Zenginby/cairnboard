import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createWrites } from '../server/writes.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createRenderPool } from '../server/render-pool.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { initDataDir } from '../core/roots.mjs';
import { openContext } from '../core/context.mjs';
import { addCard, claimCard, listCards } from '../core/card.mjs';
import { create, resolve } from '../core/entity.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 5), instance = 'run-cccccccccccccccc';

test('/board pointer and keyboard moves persist, preserve clicks and revert a claimed refusal', async (t) => {
  const cleanup = liveCleanup(t);
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    return integrationUnavailable(t, 'Astro output missing; run npm run build:app.');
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
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    return liveUnavailable(t, 'Loopback listen unavailable');
  }
  const port = server.address().port;
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-10T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const configFile = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.columns = [
    { key: 'todo', label: 'To do', role: 'todo' },
    { key: 'doing', label: 'Doing', role: 'doing' },
    { key: 'review', label: 'Review', role: 'doing' },
    { key: 'done', label: 'Done', role: 'done' },
    { key: 'archive', label: 'Archive', role: 'done', hidden: true },
  ];
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', actor: 'web:owner', ...options });
  const first = addCard(openWrite(), { title: 'Chart the route', column: 'todo' }).entity.id;
  const project = create(openWrite(), 'project', { title: 'Expedition' }).entity.id;
  const second = addCard(openWrite(), { title: 'Expedition: Check the compass', column: 'todo', project,
    needs: 'Choose a bearing', choices: ['North', 'South'] }).entity.id;
  const review = addCard(openWrite(), { title: 'Read the map', column: 'review' }).entity.id;
  const cards = createCards({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: cards.routes, limit: 100 });
  const pool = createRenderPool();
  cleanup(() => pool.close());
  const { handler } = await import('../dist/app/server/entry.mjs');
  let stream;
  server.on('request', createApp({ root: repo, handler,
    guard: createGuard({ key, port, instance, writable: writes.writable }), writes: writes.handle,
    api: createApi({ open, events: { handle(_req, res, path) {
      if (path === '/api/reconcile') { res.writeHead(204).end(); return true; }
      if (path !== '/api/events') return false;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('retry: 2000\n\n');
      stream = res;
      return true;
    } } }),
    locals: { cards, cairn: createRead({ open, render: pool.render }) },
  }));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [], consoleErrors = [], failed = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('response', (response) => {
    if (response.status() >= 400) failed.push({ status: response.status(), url: response.url() });
  });
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`);
  await page.goto(`${origin}/board`);
  const card = (id) => page.locator(`[data-card-id="${id}"]`);
  const link = (id) => card(id).locator('a.board-card');
  const columnOf = (id) => card(id).evaluate((element) => element.closest('section').dataset.moveColumn);
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.livePaused);
  const drag = async (id, column, beforeId, fromRequest = false) => {
    const handle = fromRequest ? card(id).locator('.card-ask p') : link(id);
    await handle.scrollIntoViewIfNeeded();
    const box = await card(id).boundingBox();
    const source = await handle.boundingBox();
    const startX = source.x + source.width / 2, startY = source.y + Math.min(20, source.height / 2);
    const target = await page.locator(`[data-move-column="${column}"]`).boundingBox();
    const before = beforeId ? await card(beforeId).boundingBox() : null;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, before ? before.y + 2 : target.y + target.height - 10,
      { steps: 12 });
    await page.waitForSelector('.board-drop-marker');
    // The lifted copy stays where it was grabbed: the pointer is still inside it, at the same offset.
    const copy = page.locator('.board-drag-ghost');
    assert.equal(await copy.evaluate((element) => element.matches('.card-face[inert][aria-hidden="true"]')), true);
    assert.equal(await copy.locator('a.board-card').count(), 1);
    assert.equal(await copy.locator('[href], [id], [aria-describedby], [aria-controls], [aria-labelledby]').count(), 0);
    if (fromRequest) {
      assert.equal(await copy.locator('.card-ask p').innerText(), await handle.innerText());
      assert.equal(await copy.locator('.card-answers a').count(), await card(id).locator('.card-answers a').count());
    }
    const ghost = await copy.boundingBox();
    assert.ok(Math.abs(ghost.width - box.width) < 1);
    if (fromRequest) assert.ok(Math.abs(ghost.height - box.height) < 1);
    const pointerX = target.x + target.width / 2;
    const pointerY = before ? before.y + 2 : target.y + target.height - 10;
    assert.ok(Math.abs(pointerX - ghost.x - (startX - box.x)) < 12
      && Math.abs(pointerY - ghost.y - (startY - box.y)) < 12,
      `ghost at ${ghost.x},${ghost.y} for pointer ${pointerX},${pointerY}`);
    await page.mouse.up();
    await idle();
  };

  const assertCounts = async (column, total, waiting) => {
    const lane = page.locator(`[data-move-column="${column}"]`);
    assert.equal(await lane.locator('[data-column-count]').innerText(), String(total));
    const pill = lane.locator('[data-filter-needs]');
    assert.equal(await pill.locator('[data-needs-count]').textContent(), String(waiting));
    assert.equal(await pill.isVisible(), waiting > 0);
  };
  await assertCounts('todo', 2, 1);
  await assertCounts('doing', 1, 0);

  await t.test('both card parts stop transitioning with reduced motion', async () => {
    const root = page.locator('html');
    const motion = await root.getAttribute('data-motion');
    const durations = () => card(second).locator('.board-card, .card-ask')
      .evaluateAll((parts) => parts.map((part) => getComputedStyle(part).transitionDuration));
    try {
      await root.evaluate((element) => element.removeAttribute('data-motion'));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const system = await durations();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await root.evaluate((element) => { element.dataset.motion = 'less'; });
      const setting = await durations();
      assert.deepEqual({ system, setting }, { system: ['0s', '0s'], setting: ['0s', '0s'] });
    } finally {
      await page.emulateMedia({ reducedMotion: null });
      await root.evaluate((element, motion) => {
        if (motion === null) element.removeAttribute('data-motion');
        else element.setAttribute('data-motion', motion);
      }, motion);
    }
  });

  const dialog = page.locator('[data-card-dialog]');
  await t.test('the update time receives the pointer and opens the card', async () => {
    const time = link(first).locator('.card-time time[title]');
    assert.equal(await time.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === element;
    }), true);
    await time.click();
    // The dialog opens the card's reading view, with no move control.
    await dialog.locator('[data-card-panel-edit]').waitFor();
    assert.equal(await dialog.locator('.document-heading h1').innerText(), 'Chart the route');
    assert.equal(await dialog.locator('.card-move').isVisible(), false);
    assert.equal(new URL(page.url()).pathname, '/board');
    await dialog.locator('[data-card-dialog-close]').click();
    assert.equal(await dialog.evaluate((element) => element.open), false);
  });
  await t.test('the request opens the same card dialog and answer presses never drag or send', async () => {
    await card(second).locator('.card-ask p').click({ force: true });
    await dialog.locator('[data-card-panel-edit]').waitFor();
    assert.equal(await dialog.locator('.document-heading h1').innerText(), 'Expedition: Check the compass');
    await dialog.locator('[data-card-dialog-close]').click();

    const posts = [];
    const record = (request) => { if (request.method() === 'POST') posts.push(request.url()); };
    page.on('request', record);
    try {
      const answers = card(second).locator('.card-answers a');
      const left = await answers.first().boundingBox(), right = await answers.last().boundingBox();
      const gap = (left.x + left.width + right.x) / 2;
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).matches('.card-answers'),
        { x: gap, y: left.y + left.height / 2 }), true);
      for (const x of [left.x + left.width / 2, gap]) {
        const y = left.y + left.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 10, y);
        assert.equal(await page.locator('.board-drag-ghost').count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-live-paused')), false);
        await page.mouse.up();
        if (await dialog.evaluate((element) => element.open)) {
          await dialog.locator('[data-card-dialog-close]').click();
        }
      }
      assert.deepEqual(posts, []);
      assert.equal(await columnOf(second), 'todo');
    } finally {
      page.off('request', record);
    }
  });
  // After a drag the click that follows pointerup must not open the dialog.
  // The merged doing lane contains a review card: it must not become an invalid before/after reference.
  await drag(first, 'doing');
  assert.equal(await dialog.evaluate((element) => element.open), false);
  assert.equal(resolve(open(), 'card', first).data.column, 'doing');
  assert.equal(await columnOf(first), 'doing');
  assert.match(readFileSync(join(dataDir, resolve(open(), 'card', first).path), 'utf8'), /^column: doing$/mu);
  await idle();
  const highlighted = (id, kind) => page.waitForFunction(({ id, kind }) => {
    const card = document.getElementById(`card-${id}`);
    if (!card.classList.contains(kind)) return false;
    const upper = getComputedStyle(card.querySelector('.board-card')).backgroundColor;
    const lower = getComputedStyle(card.querySelector('.card-ask')).backgroundColor;
    return upper === lower;
  }, { id, kind });
  await card(second).evaluate((element) => { element.dataset.cardTitle = `  ${element.dataset.cardTitle}  `; });
  await link(second).focus();
  await Promise.all([highlighted(second, 'board-card-moved'), page.keyboard.press('Alt+ArrowRight')]);
  await idle();
  assert.equal(resolve(open(), 'card', second).data.column, 'doing');
  assert.equal(await link(second).evaluate((element) => document.activeElement === element), true);

  assert.equal(await link(second).locator('h3').innerText(), 'Check the compass');
  assert.equal(await page.locator('body > .sr-only[aria-live="polite"]').innerText(),
    `Expedition: Check the compass → ${await page.locator('[data-move-column="doing"] h2').innerText()}`);

  await assertCounts('todo', 0, 0);
  await assertCounts('doing', 3, 1);

  // Test explicit columns for same-column order and counts after live replacement.
  await page.goto(`${origin}/board?columns=all`);
  await link(second).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await idle();
  assert.deepEqual(listCards(open(), { column: 'doing', includeDone: true }).map((card) => card.id), [second, first]);
  await page.keyboard.press('Alt+ArrowDown');
  await idle();
  assert.deepEqual(listCards(open(), { column: 'doing', includeDone: true }).map((card) => card.id), [first, second]);
  await drag(second, 'doing', first, true);
  assert.equal(await dialog.evaluate((element) => element.open), false);
  assert.deepEqual(listCards(open(), { column: 'doing', includeDone: true }).map((card) => card.id), [second, first]);
  assert.equal((await page.locator('[data-move-column="todo"] [data-column-count]').innerText()).trim(), '0');
  assert.equal(await page.locator('[data-move-column="todo"] [data-column-empty]').isVisible(), true);

  await page.goto(`${origin}/board?columns=all&added=${second}`);
  await highlighted(second, 'board-card-added');
  assert.equal(await link(second).evaluate((element) => document.activeElement === element), true);

  // Hide the other card: no hidden card is sent as a position reference.
  await page.locator('[data-board-toolbar] [data-filter-needs]').click();
  await assertCounts('doing', 1, 1);
  await assertCounts('review', 0, 0);
  const request = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/move'));
  await link(second).focus();
  await page.keyboard.press('Alt+ArrowRight');
  assert.equal(new URLSearchParams((await request).postData()).has('before'), false);
  assert.equal(new URLSearchParams((await request).postData()).has('after'), false);
  await idle();
  assert.equal(resolve(open(), 'card', second).data.column, 'review');
  await assertCounts('doing', 0, 0);
  await assertCounts('review', 1, 1);
  assert.equal(await page.locator('[data-move-column="doing"] [data-column-empty]').innerText(),
    'Burada senden beklenen iş yok.');
  await page.locator('[data-board-clear]').click();
  await assertCounts('doing', 1, 0);
  await assertCounts('review', 2, 1);

  // An actual core claim refuses the POST. Observe optimism while holding the request, then rollback.
  // The request goes on from the browser, not route.fetch(): only the browser maps *.cairnboard.localhost to
  // loopback, and Windows does not resolve those names for Node.
  claimCard(openContext({ mode: 'write', actor: 'agent:reader', ...options }), second);
  await page.goto(`${origin}/board?columns=all`);
  let release;
  const held = new Promise((done) => { release = done; });
  await page.route(`**/cards/${second}/move`, async (route) => {
    await held;
    await route.continue();
  });
  const claimed = page.waitForResponse((response) => response.url().endsWith(`/cards/${second}/move`));
  await link(second).focus();
  await page.keyboard.press('Alt+ArrowRight');
  assert.equal(await columnOf(second), 'review', 'optimistic keyboard move enters the next visible column');
  await assertCounts('doing', 1, 0);
  await assertCounts('review', 2, 1);
  release();
  assert.equal((await claimed).status(), 409);
  await idle();
  assert.equal(await columnOf(second), 'doing');
  await assertCounts('doing', 2, 1);
  await assertCounts('review', 1, 0);
  assert.equal(resolve(open(), 'card', second).data.column, 'doing');
  assert.equal(await link(second).evaluate((element) => document.activeElement === element), true);
  assert.match(await page.locator('body > .sr-only[aria-live="polite"]').innerText(), /ajan tutuyor/u);
  assert.equal(resolve(open(), 'card', review).data.column, 'review');
  assert.deepEqual(failed, [{ status: 409, url: `${origin}/cards/${second}/move` }]);
  assert.deepEqual(errors, []);
  for (const message of consoleErrors) assert.match(message, /^Failed to load resource:.*409/u);
  assert.ok(consoleErrors.length <= 1, JSON.stringify(consoleErrors));

  // The card dialog edits the status lines in place and the new-card form adds a card, both without leaving /board.
  await page.goto(`${origin}/board`);
  await idle();
  await link(first).click();
  await dialog.locator('[data-card-panel-edit]').click();
  // The form arrives over fetch; if it does not, the dialog's status line says why.
  await page.waitForFunction(() => document.querySelector('[data-card-dialog] #dialog-card-now')
    || document.querySelector('[data-card-dialog-status]')?.textContent.trim().length > 0
      && !document.querySelector('[data-card-dialog-body]')?.getAttribute('aria-busy')?.startsWith('t'));
  assert.equal(await dialog.locator('#dialog-card-now').count(), 1,
    `${new URL(page.url()).pathname}: ${await dialog.locator('[data-card-dialog-status]').textContent()}`);
  await dialog.locator('#dialog-card-now').fill('Drawing the coast');
  await dialog.locator('button[type="submit"]').click();
  // Saving returns to the reading view, which shows the new line; Close then shuts the dialog.
  await dialog.locator('[data-card-panel-edit]').waitFor();
  assert.match(await dialog.locator('.document-heading').innerText(), /Drawing the coast/u);
  assert.equal(resolve(open(), 'card', first).data.now, 'Drawing the coast');
  await dialog.locator('[data-card-dialog-close]').click();
  await page.locator('[data-move-column="todo"] a.column-add').click();
  await dialog.locator('#dialog-card-title').fill('Pack the lantern');
  await dialog.locator('button[type="submit"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-card-dialog]').open);
  assert.ok(listCards(open(), { column: 'todo' }).some((item) => item.title === 'Pack the lantern'));
  assert.equal(new URL(page.url()).pathname, '/board');

  // Shift+Enter saves and keeps the dialog open: the title is empty and focused, the column stays, the status
  // line announces the card; Enter closes as before.
  await page.locator('[data-move-column="todo"] a.column-add').click();
  await dialog.locator('#dialog-card-title').fill('Row one');
  await dialog.locator('.card-details summary').click();
  await dialog.locator('#dialog-card-body').fill('First row details');
  await dialog.locator('#dialog-card-title').press('Shift+Enter');
  await page.waitForFunction(() => document.querySelector('[data-card-dialog-status]')?.textContent
    .includes('Row one'));
  assert.equal(await page.evaluate(() => document.querySelector('[data-card-dialog]').open), true);
  assert.equal(await dialog.locator('#dialog-card-title').inputValue(), '');
  assert.equal(await dialog.locator('#dialog-card-column').inputValue(), 'todo');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'dialog-card-title');
  assert.equal(await dialog.locator('[data-card-dialog-status]').getAttribute('aria-live'), 'polite');
  // The details start closed and empty again for the next card.
  assert.equal(await dialog.locator('#dialog-card-body').inputValue(), '');
  assert.equal(await dialog.locator('.card-details').evaluate((details) => details.open), false);
  await dialog.locator('#dialog-card-title').fill('Row two');
  await dialog.locator('#dialog-card-title').press('Enter');
  await page.waitForFunction(() => !document.querySelector('[data-card-dialog]').open);
  const titles = listCards(open(), { column: 'todo' }).map((item) => item.title);
  // Exactly one card each: a save is never sent twice.
  assert.equal(titles.filter((title) => title === 'Row one').length, 1);
  assert.equal(titles.filter((title) => title === 'Row two').length, 1);

  await t.test('filtered moves skip hidden cards and the server removes requests from Done', async () => {
    const waiting = addCard(openWrite(), { title: 'Survey the shore', column: 'todo',
      needs: 'Which bearing should we follow along the shore? Check the tide tables and the weather forecast, '
        + 'compare the two routes against the chart, and consider how much daylight remains before we reach the '
        + 'sheltered inlet. The eastern route crosses shallow water near the rocks, while the western route '
        + 'takes longer and leaves fewer places to stop for supplies. Tell us which route to mark for tomorrow.',
      choices: ['East', 'West'] }).entity.id;
    const hidden = addCard(openWrite(), { title: 'Fold the map', column: 'todo' }).entity.id;
    const other = addCard(openWrite(), { title: 'Fill the bottle', column: 'todo',
      needs: 'How much?', choices: ['Half', 'Full'] }).entity.id;
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto(`${origin}/board?columns=all`);
    const answerLink = card(waiting).getByRole('link', { name: 'East' });
    const clipped = await answerLink.evaluate((link) => {
      const face = link.closest('.card-face');
      const board = face.closest('.board');
      board.scrollLeft += face.getBoundingClientRect().left - board.getBoundingClientRect().left + 4;
      return face.getBoundingClientRect().left < board.getBoundingClientRect().left;
    });
    assert.equal(clipped, true);
    await answerLink.evaluate((link) => link.focus({ preventScroll: true }));
    assert.equal(await answerLink.evaluate((link) => {
      const face = link.closest('.card-face');
      return face.getBoundingClientRect().left >= face.closest('.board').getBoundingClientRect().left;
    }), true, 'focusing a suggestion reveals the whole card');
    // A mouse press also focuses the link. The card must stay under the pointer, or the click is lost.
    const cut = await answerLink.evaluate((link) => {
      const board = link.closest('.board');
      const box = link.getBoundingClientRect();
      board.scrollLeft += box.left + box.width * 0.8 - board.getBoundingClientRect().left;
      const moved = link.getBoundingClientRect();
      return { x: moved.right - 4, y: moved.top + moved.height / 2 };
    });
    await answerLink.evaluate((link) => link.blur());
    await page.mouse.click(cut.x, cut.y);
    await dialog.locator('[data-answer-form] textarea').waitFor();
    await dialog.locator('[data-card-dialog-close]').click();
    await dialog.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 900 });
    const connected = page.waitForResponse(`${origin}/api/events`);
    await page.goto(`${origin}/board?columns=lanes`);
    await connected;
    const needs = page.locator('[data-board-toolbar] [data-filter-needs]');
    await needs.click();
    assert.equal(await card(hidden).isVisible(), false);
    const request = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/move'));
    await link(waiting).focus();
    await page.keyboard.press('Alt+ArrowDown');
    assert.equal(new URLSearchParams((await request).postData()).get('after'), other);
    await idle();
    assert.equal(await card(waiting).locator('.card-ask p').evaluate((element) => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      return element.getBoundingClientRect().height > 5 * lineHeight;
    }), true);
    await drag(waiting, 'todo', other, true);
    assert.deepEqual(await page.locator('[data-move-column="todo"] [data-card-needs]:visible')
      .evaluateAll((cards) => cards.map((card) => card.dataset.cardId)), [waiting, other]);

    await link(waiting).focus();
    await page.keyboard.press('Alt+ArrowRight');
    await idle();
    assert.equal(await columnOf(waiting), 'doing');
    // Deliver a live event while the Done move is waiting for the server.
    let release;
    const held = new Promise((done) => { release = done; });
    await page.route(`**/cards/${waiting}/move`, async (route) => {
      await held;
      await route.continue();
    });
    await page.evaluate(() => document.addEventListener('live:change', () => {
      document.documentElement.dataset.moveChange = '';
    }, { once: true }));
    await page.keyboard.press('Alt+ArrowRight');
    try {
      assert.equal(await columnOf(waiting), 'done');
      stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
      await page.waitForSelector('html[data-move-change]');
      assert.equal(await card(waiting).locator('.card-ask').count(), 1);
    } finally {
      release();
    }
    await page.locator(`#card-${waiting}[data-card-needs]`).waitFor({ state: 'detached' });
    assert.equal(resolve(open(), 'card', waiting).data.column, 'done');
    assert.equal(await card(waiting).isVisible(), false);
    await assertCounts('done', 0, 0);
    assert.equal(await needs.getAttribute('aria-pressed'), 'true');
    await page.unroute(`**/cards/${waiting}/move`);
    await needs.click();
    await card(waiting).waitFor();
    assert.equal(await card(waiting).locator('.card-ask').count(), 0);
    const face = card(waiting).locator('.card-face');
    assert.equal(await face.evaluate((element) => element.classList.contains('card-finished')), true);
    await link(waiting).scrollIntoViewIfNeeded();
    const box = await link(waiting).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 10);
    const ghost = page.locator('.board-drag-ghost');
    await ghost.waitFor();
    assert.equal(await ghost.evaluate((element) => element.classList.contains('card-finished')), true);
    const titleStyle = (locator) => locator.locator('h3').evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.color, style.fontWeight];
    });
    assert.deepEqual(await titleStyle(ghost), await titleStyle(face));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await idle();
    assert.equal(await dialog.isVisible(), false, 'releasing the cancelled drag does not open the card');
    await link(waiting).focus();
    await page.keyboard.press('Enter');
    await dialog.locator('[data-card-panel-edit]').waitFor();
    await dialog.locator('[data-card-dialog-close]').click();
    await dialog.waitFor({ state: 'hidden' });
  });

  await t.test('touch guards answer controls and sticky tabs cover a scrolled Archive button', async () => {
    // Leave enough content below the first button to scroll it behind the tabs.
    for (let i = 0; i < 8; i++) addCard(openWrite(), { title: `Mark waypoint ${i}`, column: 'done' });
    const touch = await browser.newContext({
      viewport: { width: 390, height: 800 }, hasTouch: true, storageState: await context.storageState(),
    });
    cleanup(() => touch.close());
    const mobile = await touch.newPage();
    // With glass on, the column's blur already keeps its cards below the bar; only without it can a button rise above.
    await mobile.addInitScript(() => localStorage.setItem('cairn-glass', 'off'));
    await mobile.goto(`${origin}/board`);
    await mobile.evaluate(() => document.fonts.ready);
    const ask = mobile.locator('[data-card-needs] .card-ask:has(.card-answers)').first();
    const request = ask.locator('.card-answers');
    const session = await touch.newCDPSession(mobile);
    const touchEvent = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const text = ask.locator('p');
    await text.scrollIntoViewIfNeeded();
    const textBox = await text.boundingBox();
    await touchEvent('touchStart', [{ x: textBox.x + textBox.width / 2, y: textBox.y + textBox.height / 2 }]);
    const ghost = mobile.locator('.board-drag-ghost');
    await ghost.waitFor();
    assert.equal(await ghost.locator('.card-ask').count(), 1);
    assert.equal(await ghost.locator('.card-answers a').count(), 2);
    await touchEvent('touchCancel', []);
    await ghost.waitFor({ state: 'detached' });
    await request.scrollIntoViewIfNeeded();
    const left = await request.locator('a').first().boundingBox();
    const right = await request.locator('a').last().boundingBox();
    const gap = (left.x + left.width + right.x) / 2;
    const y = left.y + left.height / 2;
    for (const x of [left.x + left.width / 2, gap]) {
      await touchEvent('touchStart', [{ x, y }]);
      await mobile.waitForTimeout(500);
      assert.equal(await mobile.locator('.board-drag-ghost').count(), 0);
      assert.equal(await mobile.evaluate(() => document.documentElement.hasAttribute('data-live-paused')), false);
      await touchEvent('touchCancel', []);
    }
    const board = mobile.locator('.board');
    const before = await board.evaluate((element) => element.scrollLeft);
    await touchEvent('touchStart', [{ x: gap, y }]);
    for (const offset of [20, 50, 90]) await touchEvent('touchMove', [{ x: gap - offset, y }]);
    await touchEvent('touchEnd', []);
    await mobile.waitForFunction((before) => document.querySelector('.board').scrollLeft > before, before);
    assert.equal(await mobile.locator('.board-drag-ghost').count(), 0);
    await session.detach();

    const button = mobile.locator('.card-quick-button').first();
    await button.scrollIntoViewIfNeeded();
    const hit = await button.evaluate((element) => {
      const tabs = document.querySelector('.app-shell .app-tabs');
      const bar = tabs.getBoundingClientRect();
      const y = bar.top + bar.height / 2;
      const before = element.getBoundingClientRect();
      window.scrollBy(0, before.top + before.height / 2 - y);
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return { tappable: getComputedStyle(element.closest('form')).pointerEvents === 'auto',
        behind: rect.top < y && rect.bottom > y && bar.left < x && x < bar.right,
        onTabs: tabs.contains(document.elementFromPoint(x, y)) };
    });
    assert.deepEqual(hit, { tappable: true, behind: true, onTabs: true });
  });

  await page.goto(`${origin}/board?archive`);
  assert.equal(await page.locator('[data-board-draggable]').count(), 0);
  await page.goto(`${origin}/agents`);
  assert.equal(await page.locator('[data-board-draggable]').count(), 0);
});
