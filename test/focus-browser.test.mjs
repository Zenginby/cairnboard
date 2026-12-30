import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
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
import { resolve as resolveCard } from '../core/entity.mjs';
import { create as createProject } from '../core/project.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';
import { liveCleanup, liveUnavailable } from './support/live.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const key = Buffer.alloc(32, 19);
const instance = 'run-ffffffffffffffff';
let browser, unavailable;
before(async () => { ({ browser, unavailable } = await launchLiveChromium()); });
after(async () => { await browser?.close(); });

async function boot(t, { enabled = true, width = 1280 } = {}) {
  if (!browser) { liveUnavailable(t, unavailable); return null; }
  const cleanup = liveCleanup(t);
  const dir = tempDir(t, 'cairn-focus-data-');
  const home = tempDir(t, 'cairn-focus-home-');
  seedDataDir(dir, { language: 'en', register: false });
  const path = join(dir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.features = { liveUpdates: false };
  config.extensions = { focusWorkspace: enabled };
  writeFileSync(path, JSON.stringify(config));
  const selection = { dir };
  const open = () => openContext({ dataDir: selection.dir, home, env: {}, mode: 'read' });
  const openWrite = () => openContext({ dataDir: selection.dir, home, env: {}, mode: 'write', actor: 'web:owner' });
  const project = createProject(openWrite(), { title: 'Garden studio' }, '').entity;
  const card = addCard(openWrite(),
    { title: 'Sketch the reading corner', column: 'backlog', project: project.id }).entity;
  addCard(openWrite(), { title: 'Choose the desk lighting', column: 'doing', priority: 'important' });
  addCard(openWrite(), { title: 'Finished shelves', column: 'done' });
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  const { port } = server.address();
  const { handler } = await import('../dist/app/server/entry.mjs');
  const cards = createCards({ key, port, open, openWrite });
  const settings = createSettings({ key, port, open, openWrite, home });
  const writes = createWrites({ key, port, routes: [...cards.routes, ...settings.routes], limit: 100 });
  server.on('request', createApp({
    root: repo, handler, guard: createGuard({ port, key, instance, writable: writes.writable }),
    writes: writes.handle, api: createApi({ open, render: renderMarkdown, live: () => false }),
    locals: { cairn: createRead({ open, render: renderMarkdown }), settings, cards },
  }));
  useLanguage('en');
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  const origin = 'http://' + siteHost(key) + ':' + port;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(origin + '/');
  return { page, context, origin, card, project, errors, open, openWrite, settings, selection };
}

const swapped = (page) => page.waitForFunction(() => !document.documentElement.dataset.sceneSwap);
// The timer's writes are done, and so is the change to or from the timer view that they started.
const settled = async (page) => {
  await page.evaluate(async () => {
    for (;;) {
      const locks = await navigator.locks.query();
      if (![...locks.held, ...locks.pending].some((lock) => lock.name.startsWith('cairn:focus:'))) return;
    }
  });
  await swapped(page);
};
const click = async (page, selector) => { await page.locator(selector).click(); await settled(page); };
const openPlan = (page, id) => click(page, '[data-plan-id="' + id + '"] [data-plan-select]');
const openFilters = (page) => page.locator('[data-focus-filter-toggle]').click();
const panelsSettled = (page) => page.evaluate(async () => {
  for (;;) {
    const animations = [...document.querySelectorAll('[data-focus-plan], [data-focus-tasks]')]
      .flatMap((panel) => panel.getAnimations()).filter((animation) => animation.playState !== 'finished');
    if (!animations.length) return;
    await Promise.allSettled(animations.map((animation) => animation.finished));
  }
});
// Starting the timer leaves only the timer on the screen; tests of the page around it turn that off.
const keepPage = async (page) => {
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="onlyTimer"]').uncheck();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
};
const sceneView = (page) => page.evaluate(() => document.documentElement.dataset.sceneView ?? null);
const focusedOn = (page, selector) => page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector);
const stored = (page) => page.evaluate(() => {
  const key = Object.keys(localStorage).find((name) => /^cairn:focus:v1:[0-9a-f]{64}$/u.test(name));
  return key ? JSON.parse(localStorage.getItem(key)) : null;
});

test('disabled workspace redirects to Extensions without timer UI', async (t) => {
  const env = await boot(t, { enabled: false });
  if (!env) return;
  await env.page.goto(env.origin + '/pomodoro');
  assert.equal(await env.page.locator('[data-focus-workspace]').count(), 0);
  assert.match(env.page.url(), /\/settings#settings-extensions$/u);
  assert.deepEqual(env.errors, []);
});

test('the optional workspace preserves the compact timer and hands off without duplicate timers', async (t) => {
  const env = await boot(t, { enabled: false });
  if (!env) return;
  const { page, origin } = env;
  const path = join(env.selection.dir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.extensions = { pomodoro: true, focusWorkspace: false };
  writeFileSync(path, JSON.stringify(config));
  await page.goto(origin + '/');
  assert.equal(await page.locator('[data-pomodoro]').count(), 1);
  assert.equal(await page.locator('[data-focus-runtime]').count(), 0);
  config.extensions.focusWorkspace = true;
  writeFileSync(path, JSON.stringify(config));
  await page.goto(origin + '/pomodoro');
  assert.equal(await page.locator('[data-pomodoro]').count(), 0);
  assert.equal(await page.locator('[data-focus-workspace]').count(), 1);
  await page.evaluate(() => localStorage.setItem('cairn:pomodoro', JSON.stringify({
    v: 1, phase: 'focus', endsAt: Date.now() + 60000, remainingMs: null, focusMin: 25, breakMin: 5,
    card: { id: 'c-000001', title: 'Private compact title' }, comment: false, sound: false, notify: false,
    open: false, handled: null,
  })));
  await click(page, '[data-focus-start]');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cairn:pomodoro')).phase), 'idle');
  assert.equal(JSON.stringify(await stored(page)).includes('Private compact title'), false);
  assert.equal((await stored(page)).status, 'running');
  config.extensions.focusWorkspace = false;
  writeFileSync(path, JSON.stringify(config));
  await page.goto(origin + '/');
  assert.equal(await page.locator('[data-pomodoro]').count(), 1);
  assert.equal(await page.locator('[data-focus-runtime]').count(), 0);
  assert.equal((await stored(page)).status, 'idle');
  assert.deepEqual(env.errors, []);
});

test('dial has keyboard and pointer duration control; reload, pause and navigation preserve time', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  const dial = page.locator('[data-focus-dial]');
  await dial.focus();
  await page.keyboard.press('ArrowRight');
  await settled(page);
  assert.equal((await stored(page)).prefs.focusMinutes, 26);
  const rect = await dial.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.85, rect.y + rect.height / 2, { steps: 8 });
  await page.mouse.up();
  await settled(page);
  assert.equal((await stored(page)).prefs.focusMinutes, 15);
  await click(page, '[data-focus-preset="25"]');
  await click(page, '[data-focus-start]');
  await page.clock.runFor(61_000);
  assert.equal(await page.locator('[data-focus-clock]').textContent(), '23:59');
  await page.goto(origin + '/notes');
  assert.equal(await page.locator('[data-focus-nav-clock]').textContent(), '23:59');
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-pause]');
  await page.clock.runFor(60_000);
  assert.equal(await page.locator('[data-focus-clock]').textContent(), '23:59');
  await click(page, '[data-focus-resume]');
  await page.clock.runFor(1000);
  assert.equal(await page.locator('[data-focus-clock]').textContent(), '23:58');
  assert.deepEqual(env.errors, []);
});

test('task selection and saved project, status, priority and sort filters survive reload', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, project } = env;
  const before = env.open().config.columns;
  await page.goto(origin + '/pomodoro');
  assert.equal(await page.locator('[data-focus-task]').count(), 2);
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  assert.equal((await stored(page)).taskId, card.id, 'the first task added goes on the timer');
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  assert.equal((await stored(page)).taskId, null, 'removing the chosen task clears the choice');
  await page.evaluate((id) => {
    const key = Object.keys(localStorage).find((name) => name.startsWith('cairn:focus:v1:'));
    const state = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...state, taskId: id, explicitTask: true }));
  }, card.id);
  await page.reload();
  assert.equal(await page.locator('[data-focus-pref="comment"]').isDisabled(), true,
    'a selection saved outside the plan is not treated as the timer’s task');
  assert.equal(await page.locator('#focus-filter-panel').isVisible(), false);
  await openFilters(page);
  await page.locator('[data-focus-filter="project"]').selectOption(project.id);
  await settled(page);
  await page.locator('[data-focus-filter="status"]').selectOption('todo');
  await settled(page);
  await page.locator('[data-focus-filter="priority"]').selectOption('none');
  await settled(page);
  await page.locator('[data-focus-sort]').selectOption('title');
  await settled(page);
  await click(page, '[data-focus-reverse]');
  await page.reload();
  for (const [name, value] of Object.entries({ project: project.id, status: 'todo', priority: 'none' })) {
    assert.equal(await page.locator('[data-focus-filter="' + name + '"]').inputValue(), value);
  }
  assert.equal((await stored(page)).view.order, 'title');
  assert.equal((await stored(page)).view.descending, true);
  assert.equal(JSON.stringify(await stored(page)).includes('Sketch the reading corner'), false);
  await openFilters(page);
  await page.locator('.focus-projects summary').click();
  await page.locator('[data-focus-project="' + project.id + '"]').uncheck();
  await settled(page);
  await page.reload();
  assert.deepEqual((await stored(page)).view.hiddenProjects, [project.id]);
  assert.equal(await page.locator('[data-focus-task][data-task-id="' + card.id + '"]').isVisible(), false);
  assert.equal(await page.locator('[data-focus-active-filters] [data-chip="hidden"]').getAttribute('aria-label'),
    'Remove filter: Hidden projects: 1');
  await openFilters(page);
  await page.locator('[data-focus-show-hidden]').check();
  await settled(page);
  assert.equal(await page.locator('[data-focus-task][data-task-id="' + card.id + '"]').isVisible(), true);
  assert.deepEqual(env.open().config.columns, before);
  assert.deepEqual(env.errors, []);
});

test('the task list is grouped, starts short and shows active filters while the panel is closed', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, project } = env;
  const added = Array.from({ length: 98 }, (_, n) => addCard(env.openWrite(), { title: 'Shelf ' + (n + 1),
    column: 'backlog', ...(n === 0 ? { priority: 'urgent', project: project.id } : {}) }).entity.id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/pomodoro');
  const visible = page.locator('[data-focus-task]:visible');
  const board = env.open().config.columns;
  assert.deepEqual(await page.locator('[data-focus-group]:visible').evaluateAll((nodes) =>
    nodes.map((node) => node.dataset.focusGroup)), ['doing', 'todo'].flatMap((role) =>
    board.filter((column) => column.role === role && ['doing', 'backlog'].includes(column.key)).map(({ key }) => key)));
  assert.equal(await visible.first().getAttribute('data-title'), 'Choose the desk lighting');
  assert.equal(await visible.count(), 6, 'one card in progress and the first five to do');
  assert.ok(await visible.evaluateAll((rows) => rows.filter((row) =>
    row.getBoundingClientRect().bottom <= innerHeight).length) >= 5, 'five tasks fit without scrolling');
  const more = page.locator('[data-focus-group="backlog"] [data-focus-more]');
  assert.equal(await more.textContent(), 'Show 94 more');
  await more.click();
  assert.equal(await visible.count(), 100);
  assert.equal(await page.evaluate(() => [...document.activeElement.closest('ul').children]
    .indexOf(document.activeElement.closest('li'))), 5, 'focus continues at the first new task');
  await more.click();
  assert.equal(await visible.count(), 6);
  // A full plan disables the buttons of tasks outside it; focus then goes to the row.
  await page.locator('[data-focus-add-today="' + added[4] + '"]').evaluate((node) => { node.disabled = true; });
  await more.click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.taskId), added[4]);
  await page.locator('[data-focus-add-today="' + added[4] + '"]').evaluate((node) => { node.disabled = false; });
  await more.click();

  const toggle = page.locator('[data-focus-filter-toggle]');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('[data-focus-filter="priority"]').selectOption('urgent');
  await settled(page);
  await page.locator('[data-focus-filter="project"]').selectOption(project.id);
  await settled(page);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-label'), 'Filter, 2 on');
  const chips = page.locator('[data-focus-active-filters] button');
  assert.deepEqual(await chips.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
    ['Remove filter: Garden studio', 'Remove filter: Urgent']);
  assert.deepEqual(await visible.evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), [added[0]]);
  await chips.nth(1).focus();
  const other = await env.context.newPage();
  await other.goto(origin + '/pomodoro');
  await openFilters(other);
  await other.locator('[data-focus-sort]').selectOption('title');
  await settled(other);
  await page.waitForFunction(() => document.querySelector('[data-focus-sort]').value === 'title');
  assert.equal(await chips.nth(1).evaluate((node) => node === document.activeElement), true,
    'a change in another tab keeps focus on the chip');
  await other.locator('[data-focus-sort]').selectOption('board');
  await settled(other);
  await other.close();
  await page.waitForFunction(() => document.querySelector('[data-focus-sort]').value === 'board');
  await chips.first().click();
  await settled(page);
  assert.equal(await chips.count(), 1);
  assert.equal(await chips.first().evaluate((node) => node === document.activeElement), true);
  await chips.first().click();
  await settled(page);
  assert.equal(await toggle.evaluate((node) => node === document.activeElement), true);
  await page.locator('[data-focus-search]').fill('nothing like this');
  assert.equal(await page.locator('[data-focus-empty]').isVisible(), true);
  await page.locator('[data-focus-clear-filters]').click();
  await settled(page);
  assert.equal(await visible.count(), 6);

  const today = page.locator('[data-focus-add-today="' + added[0] + '"]');
  await today.click();
  await settled(page);
  assert.equal(await today.getAttribute('aria-label'), 'Today, remove: Shelf 1');
  assert.match(await page.locator('[data-plan-id="' + added[0] + '"] [data-plan-meta]').textContent(),
    /^On the timer · 0\/1 pomodoros · Garden studio$/u);
  await openPlan(page, added[0]);
  const less = page.locator('[data-plan-less]:visible');
  assert.equal(await less.isDisabled(), true);
  await openPlan(page, added[0]);
  assert.equal(await page.locator('[data-plan-options]:visible').count(), 0);
  assert.equal((await stored(page)).taskId, added[0], 'closing a row keeps its task on the timer');
  await openPlan(page, added[0]);
  await today.click();
  await settled(page);
  await today.click();
  await settled(page);
  assert.equal(await page.locator('[data-plan-id="' + added[0] + '"]').count(), 1);
  assert.equal(await page.locator('[data-plan-options]:visible').count(), 0, 'a task added again starts closed');
  assert.deepEqual(env.errors, []);
});

test('the timer panel opens timer preferences and the header gear opens the general settings', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.goto(origin + '/pomodoro');
  assert.equal(await page.locator('.focus-heading, .focus-current, [data-focus-new-series], '
    + '[data-focus-completed], [data-focus-hide], .focus-row-actions, [data-focus-refresh], '
    + '[data-focus-plan-date], .focus-plan-heading').count(), 0);
  assert.ok((await page.locator('[data-focus-workspace] h1').boundingBox()).width <= 1);
  const opener = page.locator('.focus-timer [data-focus-settings-open]');
  assert.equal(await opener.count(), 1);
  const gear = page.locator('.app-shell [data-settings-open]');
  assert.equal(await gear.getAttribute('aria-label'), 'Settings');
  await gear.click();
  // The dialogs open and close a moment after the key or click, so wait for the state instead of reading it at once.
  await page.locator('[data-settings-dialog][open]').waitFor();
  assert.equal(await page.locator('[data-focus-settings]').evaluate((node) => node.open), false);
  // Closing gives the gear its focus back twice: at once, and again when the close event comes. Focus moved between the
  // two would go back to the gear, so wait for the event as well.
  await page.locator('[data-settings-dialog]').evaluate((node) => {
    node.addEventListener('close', () => { node.dataset.closeSeen = ''; }, { once: true });
  });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[data-settings-dialog]:not([open])[data-close-seen]')
    && document.activeElement?.matches('.app-shell [data-settings-open]'));
  await opener.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-focus-settings][open]').waitFor();
  assert.equal(await page.locator('[data-focus-settings] a[href="/settings"]').textContent(), 'General settings');
  await page.locator('[data-focus-pref="hideTasks"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await panelsSettled(page);
  assert.equal(await page.locator('[data-focus-tasks]').isVisible(), false);
  assert.equal(await page.locator('[data-focus-plan]').isVisible(), false);
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="hideTasks"]').uncheck();
  await settled(page);
  await page.locator('[data-focus-settings] a[href="/settings"]').click();
  await page.waitForURL(origin + '/settings');
  await page.goto(origin + '/notes');
  await page.locator('[data-settings-open]').click();
  await page.locator('[data-settings-dialog][open]').waitFor();
  assert.deepEqual(env.errors, []);
});

test('selected tasks sit left of the dial and both panels follow run, pause, reset and completion', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, project } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  await keepPage(page);
  const plan = page.locator('[data-focus-plan]');
  const library = page.locator('[data-focus-tasks]');
  const timer = page.locator('.focus-timer');
  const panelsVisible = async (visible) => {
    await panelsSettled(page);
    assert.equal(await plan.isVisible(), visible);
    assert.equal(await library.isVisible(), visible);
    assert.equal(await plan.evaluate((node) => node.inert), !visible);
    assert.equal(await library.getAttribute('aria-hidden'), String(!visible));
  };
  const [left, center, right] = await Promise.all([plan.boundingBox(), timer.boundingBox(), library.boundingBox()]);
  assert.ok(left.x + left.width <= center.x, 'the selected-task panel is on the left');
  assert.ok(center.x + center.width <= right.x, 'the task library is on the right');
  await page.locator('[data-focus-add-today="' + card.id + '"]').click();
  await settled(page);
  assert.equal(await plan.locator('[data-plan-id="' + card.id + '"]').count(), 1);
  await openPlan(page, card.id);
  await openFilters(page);
  await page.locator('[data-focus-filter="project"]').selectOption(project.id);
  await settled(page);
  await page.locator('[data-focus-filter="status"]').selectOption('todo');
  await settled(page);
  const originalPlan = (await stored(page)).plans;
  await page.locator('[data-focus-start]').focus();
  await page.keyboard.press('Enter');
  await settled(page);
  await panelsVisible(false);
  assert.equal(await page.locator('[data-focus-pause]').evaluate((node) => node === document.activeElement), true);
  const centered = await timer.boundingBox();
  assert.ok(Math.abs(centered.x + centered.width / 2 - 1280 / 2) < 2, 'running dial remains centered');
  assert.deepEqual((await stored(page)).plans, originalPlan);
  assert.equal((await stored(page)).prefs.hideTasks, false, 'automatic hiding does not rewrite the saved preference');
  await page.reload();
  await panelsVisible(false);
  await click(page, '[data-focus-pause]');
  await panelsVisible(true);
  assert.equal(await page.locator('[data-focus-filter="project"]').inputValue(), project.id);
  assert.equal(await page.locator('[data-focus-filter="status"]').inputValue(), 'todo');
  assert.equal(await page.locator('[data-focus-resume]').evaluate((node) => node === document.activeElement), true);
  await page.reload();
  await panelsVisible(true);
  await click(page, '[data-focus-resume]');
  await panelsVisible(false);
  await click(page, '[data-focus-reset]');
  await panelsVisible(true);
  assert.deepEqual((await stored(page)).plans, originalPlan);
  await click(page, '[data-focus-start]');
  await panelsVisible(false);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  await panelsVisible(true);
  assert.equal((await stored(page)).status, 'complete');
  assert.equal((await stored(page)).plans[0].items[0].done, 1);
  assert.equal(await page.locator('[data-focus-filter="project"]').inputValue(), project.id);
  assert.deepEqual(env.errors, []);
});

test('panels slide under the timer, stay inert while closing and reverse without losing their contents', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await page.goto(origin + '/pomodoro');
  await page.locator('[data-focus-add-today="' + card.id + '"]').click();
  await settled(page);
  await keepPage(page);
  const before = await page.locator('.focus-timer').boundingBox();
  await page.locator('[data-focus-start]').evaluate((node) => node.click());
  await settled(page);
  const halfway = await page.evaluate(() => {
    const timer = document.querySelector('.focus-timer');
    return [...document.querySelectorAll('[data-focus-plan], [data-focus-tasks]')].map((panel) => {
      const animations = panel.getAnimations();
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = Number(animation.effect.getTiming().duration) / 2;
      }
      const css = getComputedStyle(panel);
      const box = panel.getBoundingClientRect(), center = timer.getBoundingClientRect();
      const x = Math.max(box.left, center.left) + Math.min(box.width, center.width) / 2;
      const y = Math.max(box.top, center.top) + Math.min(box.height, center.height) / 2;
      return { count: animations.length, hidden: panel.hidden, inert: panel.inert,
        x: new DOMMatrixReadOnly(css.transform).m41, opacity: Number(css.opacity),
        behind: timer.contains(document.elementFromPoint(x, y)) };
    });
  });
  assert.ok(halfway.every((panel) => panel.count > 0 && !panel.hidden && panel.inert));
  assert.ok(halfway.every((panel) => panel.opacity > 0 && panel.opacity < 1 && panel.behind));
  assert.ok(halfway[0].x > 0 && halfway[1].x < 0, 'both panels move toward the timer');
  const during = await page.locator('.focus-timer').boundingBox();
  assert.equal(during.x, before.x, 'the timer does not move sideways during the transition');
  assert.equal(during.width, before.width);
  await page.evaluate(() => {
    for (const panel of document.querySelectorAll('[data-focus-plan], [data-focus-tasks]')) {
      for (const animation of panel.getAnimations()) animation.play();
    }
    document.querySelector('[data-focus-pause]').click();
  });
  await settled(page);
  await panelsSettled(page);
  for (const selector of ['[data-focus-plan]', '[data-focus-tasks]']) {
    const panel = page.locator(selector);
    assert.equal(await panel.isVisible(), true);
    assert.equal(await panel.evaluate((node) => node.inert), false);
    assert.equal(await panel.evaluate((node) => Number(getComputedStyle(node).opacity)), 1);
  }
  assert.equal(await page.locator('[data-plan-id="' + card.id + '"]').count(), 1);
  // Interrupt again across a responsive breakpoint; stale completion callbacks must not re-hide the panels.
  await page.locator('[data-focus-resume]').evaluate((node) => node.click());
  await settled(page);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.locator('[data-focus-reset]').evaluate((node) => node.click());
  await settled(page);
  await panelsSettled(page);
  assert.equal(await page.locator('[data-focus-plan]').isVisible(), true);
  assert.equal(await page.locator('[data-focus-tasks]').isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal((await stored(page)).status, 'idle');
  assert.deepEqual(env.errors, []);
});

test('side panels fade without movement for system, app and Pomodoro reduced-motion preferences', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.goto(origin + '/pomodoro');
  await keepPage(page);
  for (const mode of ['system', 'app', 'pomodoro']) {
    await page.emulateMedia({ reducedMotion: mode === 'system' ? 'reduce' : 'no-preference' });
    await page.evaluate((mode) => {
      document.documentElement.dataset.motion = mode === 'app' ? 'less' : 'full';
    }, mode);
    await click(page, '[data-focus-settings-open]');
    await page.locator('[data-focus-pref="motion"]').selectOption(mode === 'pomodoro' ? 'less' : 'full');
    await settled(page);
    await click(page, '[data-focus-settings-close]');
    await page.locator('[data-focus-start]').evaluate((node) => node.click());
    await settled(page);
    const transforms = await page.locator('[data-focus-plan], [data-focus-tasks]')
      .evaluateAll((panels) => panels.map((panel) => getComputedStyle(panel).transform));
    assert.deepEqual(transforms, ['none', 'none'], mode + ' removes panel movement');
    await panelsSettled(page);
    assert.equal(await page.locator('[data-focus-plan]').isVisible(), false);
    await click(page, '[data-focus-reset]');
    await panelsSettled(page);
    assert.equal(await page.locator('[data-focus-tasks]').isVisible(), true);
  }
  assert.deepEqual(env.errors, []);
});

test('the scene view hides the page and brings it back as it was', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.goto(origin + '/pomodoro');
  const text = page.locator('[data-focus-search]');
  await text.fill('Half a thought');
  await page.setViewportSize({ width: 1280, height: 320 });
  assert.equal(await page.evaluate(() => { scrollTo(0, 120); return scrollY; }), 120);
  const opener = page.locator('[data-scene-view-open]');
  const back = page.locator('[data-scene-view-close]');
  const open = async () => {
    // Not a Playwright click: that one scrolls the button into view first.
    await opener.evaluate((node) => { node.focus({ preventScroll: true }); node.click(); });
    await swapped(page);
    assert.equal(await sceneView(page), 'scene');
  };
  const returned = async (how) => {
    await swapped(page);
    assert.equal(await sceneView(page), null, how + ' closes the view');
    assert.equal(await text.inputValue(), 'Half a thought', how + ' keeps typed text');
    assert.equal(await page.evaluate(() => scrollY), 120, how + ' keeps the scroll position');
    assert.equal(await back.isVisible(), false);
    assert.equal(await focusedOn(page, '[data-scene-view-open]'), true, how + ' returns focus to the button');
  };
  await open();
  for (const selector of ['.app-shell', 'main', '.quick-fabs', '.theme-toggle .moon', '.theme-toggle .sun']) {
    assert.equal(await page.locator(selector).first().isVisible(), false, selector + ' is hidden');
  }
  assert.equal(await page.getByRole('link').count(), 0, 'nothing hidden stays in the accessibility tree');
  assert.equal(await page.locator('.scene').isVisible(), true);
  assert.equal(await focusedOn(page, '[data-scene-view-close]'), true);
  await page.keyboard.press('Escape');
  await returned('Escape');
  await open();
  await back.click();
  await returned('Back');
  await open();
  await page.mouse.click(300, 200);
  await returned('A click on the scene');
  // A dialog opened by shortcut takes Escape first.
  await open();
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  assert.equal(await sceneView(page), 'scene', 'closing the dialog keeps the view');
  await page.keyboard.press('Escape');
  await swapped(page);
  assert.equal(await sceneView(page), null);
  // A shortcut for the page's own search field brings the page back at once.
  for (const [path, key, field] of [['/board', '/', '[data-slash-search]'],
    ['/search', 'ControlOrMeta+k', '#search-query'], ['/search', '/', '#search-query']]) {
    await page.goto(origin + path);
    await open();
    await page.keyboard.press(key);
    assert.equal(await sceneView(page), null, key + ' on ' + path + ' closes the view');
    assert.equal(await focusedOn(page, field), true, key + ' on ' + path + ' reaches the field');
  }
  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await opener.isVisible(), true, 'a phone has the button');
  await page.setViewportSize({ width: 340, height: 800 });
  assert.equal(await opener.isVisible(), false, 'the narrowest phone has no room for it');
  assert.deepEqual(env.errors, []);
});

test('a running phase leaves only a small timer, which pausing, Escape or the setting undoes', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.goto(origin + '/pomodoro');
  const timer = page.locator('.focus-timer');
  const wide = (await timer.boundingBox()).width;
  const only = async (view, message) => {
    await settled(page);
    await swapped(page);
    assert.equal(await sceneView(page), view, message);
    assert.equal(await page.locator('.app-shell').isVisible(), view === null, message);
  };
  await click(page, '[data-focus-start]');
  await only('timer', 'starting opens the timer view');
  for (const selector of ['.focus-phases', '.focus-duration-control', '[data-focus-reset]',
    '[data-focus-settings-open]', '[data-focus-plan]', '[data-focus-tasks]']) {
    assert.equal(await page.locator(selector).isVisible(), false, selector + ' is hidden');
  }
  for (const selector of ['[data-focus-dial]', '[data-focus-clock]', '[data-focus-end]', '[data-focus-pause]']) {
    assert.equal(await page.locator(selector).isVisible(), true, selector + ' stays');
  }
  const box = await timer.boundingBox();
  assert.ok(box.width < wide * 0.75, 'the timer is smaller than on the page');
  assert.ok(Math.abs(box.x + box.width / 2 - 640) < 2 && Math.abs(box.y + box.height / 2 - 450) < 2, 'and centered');
  assert.equal(await focusedOn(page, '[data-focus-pause]'), true);
  await page.mouse.click(40, 400);
  await only('timer', 'a stray click does not end it');
  await click(page, '[data-focus-pause]');
  await only(null, 'pausing brings the page back');
  assert.equal(await page.locator('[data-focus-plan]').isVisible(), true);
  assert.equal(await focusedOn(page, '[data-focus-resume]'), true);
  await click(page, '[data-focus-resume]');
  await only('timer', 'resuming opens it again');
  await page.keyboard.press('Escape');
  await only(null, 'Escape shows the page');
  assert.equal((await stored(page)).status, 'running', 'while the timer goes on');
  await page.locator('[data-scene-view-open]').click();
  await only('timer', 'the header button shows the timer again');
  await page.reload();
  await only(null, 'a page never opens in this view');
  await page.locator('[data-scene-view-open]').click();
  await only('timer', 'the header button works after a reload');
  await page.clock.fastForward(25 * 60_000 + 1000);
  await only(null, 'the end of the phase brings the page back');
  assert.equal((await stored(page)).status, 'complete');
  // The narrowest phone has no header button to return to, and a dialog keeps the page when another tab starts the
  // timer.
  await page.setViewportSize({ width: 340, height: 800 });
  await click(page, '[data-focus-start]');
  await only('timer', 'a phone opens it too');
  await page.locator('[data-scene-view-close]').focus();
  await page.keyboard.press('Enter');
  await only(null, 'Back works from the keyboard');
  assert.equal(await focusedOn(page, 'main'), true, 'focus stays on the page');
  await page.setViewportSize({ width: 1280, height: 900 });
  await click(page, '[data-focus-reset]');
  await click(page, '[data-focus-settings-open]');
  const other = await env.context.newPage();
  await other.goto(origin + '/pomodoro');
  await click(other, '[data-focus-start]');
  await page.waitForFunction(() => !document.querySelector('[data-focus-pause]').hidden);
  await only(null, 'a page with an open dialog stays');
  await click(other, '[data-focus-pause]');
  await other.close();
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-reset]');
  await keepPage(page);
  await click(page, '[data-focus-start]');
  await only(null, 'the setting turns it off');
  assert.deepEqual(env.errors, []);
});

test('the timer view stays through an automatic break and switches at once with less motion', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  const swap = (selector) => page.locator(selector).evaluate((node) => {
    node.click();
    return new Promise((done) => { requestAnimationFrame(() => done(document.documentElement.dataset.sceneSwap)); });
  });
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="autoBreak"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-start]');
  await swapped(page);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  assert.equal((await stored(page)).phase, 'shortBreak');
  assert.equal(await sceneView(page), 'timer');
  assert.equal(await page.locator('[data-focus-skip-break]').isVisible(), true);
  assert.equal(await swap('[data-scene-view-close]'), 'timer-close', 'a view transition carries the change');
  await swapped(page);
  for (const mode of ['system', 'app', 'pomodoro']) {
    await page.emulateMedia({ reducedMotion: mode === 'system' ? 'reduce' : 'no-preference' });
    await page.evaluate((mode) => {
      document.documentElement.dataset.motion = mode === 'app' ? 'less' : 'full';
      document.querySelector('[data-focus-workspace]').dataset.focusMotion = mode === 'pomodoro' ? 'less' : 'full';
      document.querySelector('[data-scene-view-open]').click();
    }, mode);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.sceneSwap), undefined, mode);
    assert.equal(await sceneView(page), 'timer', mode + ' opens without a transition');
    await page.keyboard.press('Escape');
    assert.equal(await sceneView(page), null, mode);
  }
  // Today's plan is filled, so skipping the break leaves Start disabled and focus needs another control.
  await page.evaluate(() => { document.querySelector('[data-focus-workspace]').dataset.focusMotion = 'full'; });
  await page.locator('[data-scene-view-open]').click();
  await swapped(page);
  await page.locator('[data-focus-skip-break]').focus();
  await page.keyboard.press('Enter');
  await settled(page);
  await swapped(page);
  assert.equal(await sceneView(page), null);
  assert.equal(await page.locator('[data-focus-start]').isDisabled(), true);
  assert.equal(await focusedOn(page, '[data-focus-phase="focus"]'), true);
  assert.deepEqual(env.errors, []);
});

test('a filled target turns the plan item green and the next focus after a break uses the next task', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  const ids = await page.locator('[data-focus-add-today]').evaluateAll((boxes) =>
    boxes.map((box) => box.dataset.focusAddToday));
  for (const id of ids) { await page.locator('[data-focus-add-today="' + id + '"]').click(); await settled(page); }
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).taskId, ids[0], 'the first task added is the one that starts');
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  await panelsSettled(page);
  const first = page.locator('[data-plan-id="' + ids[0] + '"]');
  assert.equal(await first.getAttribute('data-finished'), 'true');
  assert.equal(await first.locator('[data-plan-status]').textContent(), 'Target reached');
  const background = await first.locator('.focus-task-dot').evaluate((node) => getComputedStyle(node).backgroundColor);
  const green = await first.evaluate((node) => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = 'var(--color-done)';
    node.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  });
  assert.equal(background, green);
  const firstCard = resolveCard(env.open(), 'card', ids[0]);
  assert.notEqual(env.open().config.columns.find((column) => column.key === firstCard.data.column).role, 'done');
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).phase, 'shortBreak');
  assert.equal((await stored(page)).taskId, ids[0]);
  await page.clock.fastForward(5 * 60_000 + 1000);
  await settled(page);
  await page.reload();
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).phase, 'focus');
  assert.equal((await stored(page)).taskId, ids[1]);
  assert.equal((await stored(page)).plans[0].items[0].done, 1);
  assert.deepEqual(env.errors, []);
});

test('skip break works before, during and after pausing a break without changing task counts', async (t) => {
  const env = await boot(t, { width: 390 });
  if (!env) return;
  const { page, origin, context } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  const skip = page.locator('[data-focus-skip-break]');
  assert.equal(await skip.isVisible(), false);
  const ids = await page.locator('[data-focus-add-today]').evaluateAll((boxes) =>
    boxes.map((box) => box.dataset.focusAddToday));
  for (const id of ids) { await page.locator('[data-focus-add-today="' + id + '"]').click(); await settled(page); }
  await openPlan(page, ids[1]);
  await click(page, '[data-plan-id="' + ids[1] + '"] [data-plan-more]');
  await openPlan(page, ids[0]);
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="longBreakEvery"]').fill('2');
  await page.locator('[data-focus-pref="longBreakEvery"]').press('Tab');
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-start]');
  assert.equal(await skip.isVisible(), false);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  assert.equal(await skip.isVisible(), true, 'the offered break can be skipped before it starts');
  await skip.focus();
  await page.keyboard.press('Enter');
  await settled(page);
  assert.equal((await stored(page)).taskId, ids[1]);
  assert.equal((await stored(page)).phase, 'focus');
  assert.equal((await stored(page)).status, 'running');
  assert.equal((await stored(page)).completed, 1);
  assert.equal(await skip.isVisible(), false);
  assert.equal(await page.locator('[data-focus-pause]').evaluate((node) => node === document.activeElement), true);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).phase, 'longBreak');
  assert.equal(await skip.isVisible(), true);
  await click(page, '[data-focus-pause]');
  assert.equal(await skip.isVisible(), true, 'paused breaks can also be skipped');
  await click(page, '[data-focus-skip-break]');
  let state = await stored(page);
  assert.equal(state.phase, 'focus');
  assert.equal(state.taskId, ids[1], 'a partly filled target stays selected');
  assert.equal(state.completed, 2);
  assert.deepEqual(state.plans[0].items.map((item) => item.done), [1, 1]);
  const deadline = state.endsAt;
  await page.reload();
  await page.clock.fastForward(15 * 60_000 + 1000);
  await settled(page);
  state = await stored(page);
  assert.equal(state.endsAt, deadline);
  assert.equal(state.status, 'running', 'the discarded long-break deadline has no effect');
  await click(page, '[data-focus-reset]');
  await click(page, '[data-focus-phase="shortBreak"]');
  await click(page, '[data-focus-start]');
  await click(page, '[data-focus-skip-break]');
  assert.equal((await stored(page)).phase, 'focus');
  assert.equal((await stored(page)).completed, 2);
  assert.deepEqual(posts, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(env.errors, []);
});

test('completing a real card asks first, preserves focus counts and survives reload', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  await page.goto(origin + '/pomodoro');
  const other = await context.newPage();
  await other.goto(origin + '/pomodoro');
  const ids = await page.locator('[data-focus-add-today]').evaluateAll((boxes) =>
    boxes.map((box) => box.dataset.focusAddToday));
  for (const id of ids) { await page.locator('[data-focus-add-today="' + id + '"]').click(); await settled(page); }
  const item = page.locator('[data-plan-id="' + card.id + '"]');
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request); });
  const original = resolveCard(env.open(), 'card', card.id);
  await openPlan(page, card.id);
  assert.equal((await stored(page)).taskId, card.id, 'opening a row puts its task on the timer');
  await item.locator('[data-plan-complete]').click();
  assert.equal(await page.locator('[data-confirm-dialog]').evaluate((node) => node.open), true);
  assert.match(await page.locator('[data-confirm-text]').textContent(), /Mark this task as completed\?/u);
  assert.equal(await page.locator('[data-confirm-ok]').textContent(), 'Complete card');
  assert.equal(await page.locator('[data-confirm-ok]').evaluate((node) =>
    node.classList.contains('confirm-dialog-danger')), false);
  await page.locator('[data-confirm-cancel]').click();
  assert.deepEqual(posts, []);
  assert.equal(resolveCard(env.open(), 'card', card.id).data.column, original.data.column);
  await item.locator('[data-plan-complete]').click();
  await page.keyboard.press('Escape');
  assert.deepEqual(posts, []);
  await click(page, '[data-focus-start]');
  await click(page, '[data-focus-pause]');
  await panelsSettled(page);
  await item.locator('[data-plan-complete]').click();
  assert.match(await page.locator('[data-confirm-text]').textContent(), /cancelled without increasing/u);
  await page.locator('[data-confirm-cancel]').click();
  assert.equal((await stored(page)).status, 'paused');
  assert.equal(await page.locator('[data-focus-resume]').evaluate((node) => node === document.activeElement), true);
  assert.deepEqual(posts, []);
  await item.locator('[data-plan-complete]').click();
  await page.locator('[data-confirm-ok]').click();
  await page.waitForFunction((id) => document.querySelector('[data-plan-id="' + id + '"]')
    ?.dataset.cardDone === 'true', card.id);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].url().endsWith('/cards/' + card.id + '/complete'));
  const completed = resolveCard(env.open(), 'card', card.id);
  assert.equal(env.open().config.columns.find((column) => column.key === completed.data.column).role, 'done');
  assert.equal(completed.body, original.body);
  assert.equal((await stored(page)).status, 'idle');
  assert.equal((await stored(page)).plans[0].items.find((entry) => entry.taskId === card.id).done, 0);
  assert.equal(await item.locator('[data-plan-status]').textContent(), 'Card completed');
  assert.equal(await item.locator('[data-plan-complete]').isVisible(), false);
  await other.waitForFunction((id) => document.querySelector('[data-plan-id="' + id + '"]')
    ?.dataset.cardDone === 'true', card.id);
  assert.equal(await other.locator('[data-focus-task][data-task-id="' + card.id + '"]').isVisible(), false);
  await page.reload();
  assert.equal(await item.getAttribute('data-card-done'), 'true');
  await openPlan(page, card.id);
  assert.notEqual((await stored(page)).taskId, card.id, 'a completed card opens but does not go on the timer');
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).taskId, ids.find((id) => id !== card.id));
  assert.deepEqual(env.errors, []);
});

test('a changed data folder refuses a confirmed completion without sending a card write', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  await page.goto(origin + '/pomodoro');
  await page.locator('[data-focus-add-today="' + card.id + '"]').click();
  await settled(page);
  await openPlan(page, card.id);
  await page.locator('[data-plan-id="' + card.id + '"] [data-plan-complete]').click();
  const next = tempDir(t, 'cairn-focus-complete-changed-');
  seedDataDir(next, { register: false });
  const path = join(next, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.features = { liveUpdates: false };
  config.extensions = { focusWorkspace: true };
  writeFileSync(path, JSON.stringify(config));
  env.selection.dir = next;
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.locator('[data-confirm-ok]').click();
  await page.waitForFunction(() => document.querySelector('[data-app-toast]')
    ?.textContent.includes('Completion could not be confirmed'));
  assert.deepEqual(posts, []);
  assert.equal((await stored(page)).plans[0].items[0].cardDone, undefined);
  assert.deepEqual(env.errors, []);
});

test('clicking a clock position sets the duration and preserves complete hours on later turns', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.goto(origin + '/pomodoro');
  const dial = page.locator('[data-focus-dial]');
  const clickSide = async (side) => {
    await dial.scrollIntoViewIfNeeded();
    const rect = await dial.boundingBox();
    await page.mouse.click(rect.x + rect.width * side, rect.y + rect.height / 2);
    await settled(page);
  };
  await clickSide(0.08);
  assert.equal((await stored(page)).prefs.focusMinutes, 45);
  assert.equal(await page.locator('[data-focus-clock]').textContent(), '45:00');
  await clickSide(0.92);
  assert.equal((await stored(page)).prefs.focusMinutes, 15);
  await page.setViewportSize({ width: 1280, height: 500 });
  await dial.evaluate((node) => { node.scrollIntoView({ block: 'start' }); window.scrollBy(0, 40); });
  const partial = await dial.boundingBox();
  const scroll = await page.evaluate(() => scrollY);
  await page.mouse.click(partial.x + partial.width * 0.08, partial.y + partial.height / 2);
  await settled(page);
  assert.equal((await stored(page)).prefs.focusMinutes, 45);
  assert.equal(await page.evaluate(() => scrollY), scroll, 'focusing a clicked dial must not move it');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-focus-minutes]').fill('150');
  await page.locator('[data-focus-minutes]').press('Tab');
  await settled(page);
  await clickSide(0.08);
  assert.equal((await stored(page)).prefs.focusMinutes, 165);
  await click(page, '[data-focus-start]');
  await clickSide(0.92);
  assert.equal((await stored(page)).prefs.focusMinutes, 165, 'a running timer ignores dial clicks');
  assert.deepEqual(env.errors, []);
});

test('winding crosses both hour boundaries and the third partial layer fills the right half', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  await page.goto(origin + '/pomodoro');
  const input = page.locator('[data-focus-minutes]');
  const dial = page.locator('[data-focus-dial]');
  for (const [initial, expected] of [[55, 65], [115, 125]]) {
    await input.fill(String(initial));
    await input.press('Tab');
    await settled(page);
    await dial.scrollIntoViewIfNeeded();
    const rect = await dial.boundingBox();
    const moveTo = async (angle) => page.mouse.move(
      rect.x + rect.width / 2 + Math.sin(angle * Math.PI / 180) * rect.width * 0.42,
      rect.y + rect.height / 2 - Math.cos(angle * Math.PI / 180) * rect.height * 0.42,
      { steps: 4 });
    await moveTo(330);
    await page.mouse.down();
    for (const angle of [350, 10, 30]) await moveTo(angle);
    await page.mouse.up();
    await settled(page);
    assert.equal((await stored(page)).prefs.focusMinutes, expected);
  }
  for (const [minutes, count] of [[45, 1], [60, 1], [90, 2], [120, 2], [150, 3], [180, 3]]) {
    await input.fill(String(minutes));
    await input.press('Tab');
    await settled(page);
    const paths = await page.locator('[data-focus-sector]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('d')));
    assert.equal(paths.filter(Boolean).length, count, String(minutes));
    if (minutes === 90 || minutes === 150) {
      const bounds = await page.locator('[data-focus-sector]').nth(count - 1).evaluate((node) => {
        const box = node.getBBox();
        return { x: box.x, width: box.width, height: box.height };
      });
      assert.equal(bounds.x, 160, 'the new layer starts at the center line');
      assert.ok(Math.abs(bounds.width - 110) < 0.1, 'the new layer occupies the right half');
      assert.equal(bounds.height, 220);
    }
    if (minutes === 150) assert.equal(paths[0], paths[1], 'the first two layers are complete circles');
  }
  assert.deepEqual(env.errors, []);
});

test('folder switch creates a separate timer scope and clears the selected task', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card } = env;
  await page.goto(origin + '/pomodoro');
  const firstScope = await page.locator('[data-focus-workspace]').getAttribute('data-scope');
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  const next = tempDir(t, 'cairn-focus-other-');
  seedDataDir(next, { register: false });
  const path = join(next, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.features = { liveUpdates: false };
  config.extensions = { focusWorkspace: true };
  writeFileSync(path, JSON.stringify(config));
  env.selection.dir = next;
  await page.reload();
  assert.notEqual(await page.locator('[data-focus-workspace]').getAttribute('data-scope'), firstScope);
  assert.equal(await page.evaluate(() => {
    const scope = document.querySelector('[data-focus-workspace]').dataset.scope;
    return JSON.parse(localStorage.getItem('cairn:focus:v1:' + scope))?.taskId ?? null;
  }), null);
  assert.deepEqual(env.errors, []);
});

test('two tabs complete once, comment only after opt-in, and never contact an external origin', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, context, origin, card } = env;
  const requests = [];
  context.on('request', (request) => requests.push({ url: request.url(), method: request.method() }));
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  assert.notEqual(await page.locator('[data-focus-runtime]').getAttribute('data-csrf'), '');
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="comment"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-start]');
  const other = await context.newPage();
  await other.goto(origin + '/notes');
  const [saved] = await Promise.all([
    context.waitForEvent('response', {
      predicate: (response) => response.request().method() === 'POST' && response.url().endsWith('/comment'),
    }),
    page.clock.fastForward(25 * 60_000 + 1000),
  ]);
  assert.equal(saved.status(), 303);
  await settled(other);
  assert.equal((await stored(page)).completed, 1);
  assert.equal(requests.filter((request) => request.method === 'POST').length, 1);
  assert.ok(requests.every((request) => new URL(request.url).origin === origin));
  assert.deepEqual(env.errors, []);
});

test('mobile layout fits and reduced motion disables the dial transition', async (t) => {
  const env = await boot(t, { width: 375 });
  if (!env) return;
  const { page, origin } = env;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + '/pomodoro');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const transition = await page.locator('[data-focus-hand]')
    .evaluate((node) => getComputedStyle(node).transitionDuration);
  assert.equal(transition, '0s');
  await click(page, '[data-focus-settings-open]');
  assert.equal(await page.locator('[data-focus-settings]').evaluate((node) => node.open), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-focus-settings]').evaluate((node) => node.open), false);
  assert.deepEqual(env.errors, []);
});

test('turning off the feature cancels the running timer in another open tab', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, context } = env;
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-start]');
  const path = join(env.selection.dir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.extensions.focusWorkspace = false;
  writeFileSync(path, JSON.stringify(config));
  const off = await context.newPage();
  await off.goto(origin + '/settings');
  await page.waitForFunction(() => document.querySelector('[data-focus-warning]')?.textContent.includes('turned off'));
  assert.equal((await stored(page)).status, 'idle');
  assert.equal(await page.locator('[data-focus-start]').isDisabled(), true);
  assert.deepEqual(env.errors, []);
});

test('a stale tab cannot comment after the data folder changes', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-add-today="' + card.id + '"]');
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="comment"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-start]');
  const next = tempDir(t, 'cairn-focus-changed-');
  seedDataDir(next, { register: false });
  const path = join(next, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.features = { liveUpdates: false };
  config.extensions = { focusWorkspace: true };
  writeFileSync(path, JSON.stringify(config));
  env.selection.dir = next;
  const posts = [];
  context.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.clock.fastForward(25 * 60_000 + 1000);
  await page.clock.resume();
  await page.waitForFunction(() => document.querySelector('[data-app-toast]')
    ?.textContent.includes('Could not confirm'));
  assert.deepEqual(posts, []);
  assert.deepEqual(env.errors, []);
});

test('daily targets and up-button ordering survive reload independently of project filters', async (t) => {
  const env = await boot(t, { width: 390 });
  if (!env) return;
  const { page, origin, card, project } = env;
  await page.goto(origin + '/pomodoro');
  const boxes = page.locator('[data-focus-add-today]');
  const ids = await boxes.evaluateAll((nodes) => nodes.map((node) => node.dataset.focusAddToday));
  for (const id of ids) { await page.locator('[data-focus-add-today="' + id + '"]').click(); await settled(page); }
  const first = page.locator('[data-plan-id="' + ids[0] + '"]');
  const second = page.locator('[data-plan-id="' + ids[1] + '"]');
  await openPlan(page, ids[0]);
  for (let n = 0; n < 2; n++) { await first.locator('[data-plan-more]').click(); await settled(page); }
  assert.equal((await stored(page)).plans[0].items[0].target, 3);
  assert.equal(await first.locator('[data-plan-up]').isDisabled(), true);
  assert.equal(await page.locator('[data-plan-drag], [data-plan-down]').count(), 0);
  await openPlan(page, ids[1]);
  assert.equal(await first.locator('[data-plan-options]').isVisible(), false, 'one row is open at a time');
  await second.locator('[data-plan-up]').focus();
  await page.keyboard.press('Enter');
  await settled(page);
  assert.deepEqual((await stored(page)).plans[0].items.map((item) => item.taskId), [...ids].reverse());
  await page.reload();
  assert.deepEqual((await stored(page)).plans[0].items.map((item) => item.taskId), [...ids].reverse());
  await openPlan(page, ids[0]);
  await first.locator('[data-plan-up]').click();
  await settled(page);
  assert.deepEqual((await stored(page)).plans[0].items.map((item) => item.taskId), ids);
  await openFilters(page);
  await page.locator('.focus-projects summary').click();
  await page.locator('[data-focus-project="' + project.id + '"]').uncheck();
  await settled(page);
  await page.reload();
  assert.equal(await page.locator('[data-plan-id="' + card.id + '"]').isVisible(), true);
  assert.equal(await page.locator('[data-focus-task][data-task-id="' + card.id + '"]').isVisible(), false);
  assert.deepEqual((await stored(page)).plans[0].items.map((item) => item.taskId), ids);
  assert.equal(JSON.stringify(await stored(page)).includes('Sketch'), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await openPlan(page, card.id);
  await page.locator('[data-plan-id="' + card.id + '"] [data-plan-remove]').click();
  await settled(page);
  assert.equal((await stored(page)).plans[0].items.some((item) => item.taskId === card.id), false);
  assert.deepEqual(env.errors, []);
});

test('daily plan counts one focus across tabs and starts empty after local midnight', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, card, context } = env;
  const now = new Date(2026, 11, 15, 23, 59).getTime();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await page.goto(origin + '/pomodoro');
  await page.locator('[data-focus-add-today="' + card.id + '"]').click();
  await settled(page);
  const today = (await stored(page)).plans[0].date;
  await click(page, '[data-focus-start]');
  const other = await context.newPage();
  await other.clock.install({ time: now + 1000 });
  await other.clock.pauseAt(now + 1000);
  await other.goto(origin + '/pomodoro');
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  await other.clock.fastForward(25 * 60_000 + 1000);
  await settled(other);
  assert.equal((await stored(page)).plans.find((plan) => plan.date === today).items[0].done, 1);
  assert.equal(await page.locator('[data-focus-plan-list] > li').count(), 0);
  assert.equal(await page.locator('[data-focus-plan-empty]').isVisible(), true);
  await page.locator('[data-focus-add-today="' + card.id + '"]').click();
  await settled(page);
  assert.equal((await stored(page)).plans[0].items[0].done, 0);
  assert.equal((await stored(page)).plans.length, 2);
  assert.deepEqual(env.errors, []);
});

const mockAlerts = async (context) => context.addInitScript(() => {
  window.__audioStarts = 0;
  window.__notices = [];
  class Audio {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    async resume() { if (!window.__blockAudio) { this.state = 'running'; this.onstatechange?.(); } }
    createOscillator() {
      return { frequency: { value: 0 }, connect(node) { return node; }, disconnect() {},
        start() { window.__audioStarts++; }, stop() {} };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(node) { return node; }, disconnect() {} };
    }
  }
  window.AudioContext = Audio;
  class Notice {
    static permission = 'granted';
    static async requestPermission() { return Notice.permission; }
    constructor(title, options) { window.__notices.push({ title, ...options }); }
    close() {}
  }
  window.Notification = Notice;
});

test('bell and desktop alert fire on completion; reload unlocks again and volume zero stays silent', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, context, origin } = env;
  await mockAlerts(context);
  await page.clock.install({ time: new Date('2026-12-15T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-15T10:00:01Z'));
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="sound"]').check();
  await settled(page);
  await page.locator('[data-focus-pref="notifications"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await page.reload();
  assert.equal(await page.locator('[data-focus-sound-warning]').isVisible(), true);
  await click(page, '[data-focus-start]');
  assert.equal((await stored(page)).status, 'running', 'unlocking sound must not swallow the start click');
  await page.waitForFunction(() => document.querySelector('[data-focus-sound-warning]').hidden);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  await page.waitForFunction(() => window.__audioStarts === 6 && window.__notices.length === 1,
    null, { timeout: 5000 }).catch(async (error) => {
    const detail = await page.evaluate(() => ({ audioStarts: window.__audioStarts, notices: window.__notices,
      clock: document.querySelector('[data-focus-clock]').textContent }));
    error.message += ' ' + JSON.stringify(detail) + ' ' + JSON.stringify(await stored(page));
    throw error;
  });
  assert.equal((await page.evaluate(() => window.__notices))[0].body,
    'Return to your focus space when you are ready.');
  await click(page, '[data-focus-reset]');
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="volume"]').fill('0');
  await page.locator('[data-focus-pref="volume"]').dispatchEvent('change');
  await settled(page);
  await click(page, '[data-focus-test-sound]');
  assert.equal(await page.evaluate(() => window.__audioStarts), 6);
  assert.match(await page.locator('[data-focus-sound-status]').textContent(), /zero/u);
  await page.evaluate(() => { Notification.permission = 'denied'; });
  await click(page, '[data-focus-test-notification]');
  // The test button only asks and shows; it never changes the saved preference.
  assert.equal((await stored(page)).prefs.notifications, true);
  assert.match(await page.locator('[data-focus-permission]').textContent(), /blocked/u);
  assert.deepEqual(env.errors, []);
});

test('a ready tab rings exactly once when the completing tab has blocked audio', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, context, origin } = env;
  await mockAlerts(context);
  const now = new Date('2026-12-15T10:00:00Z').getTime();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await page.goto(origin + '/pomodoro');
  await click(page, '[data-focus-settings-open]');
  await page.locator('[data-focus-pref="sound"]').check();
  await settled(page);
  await click(page, '[data-focus-settings-close]');
  await click(page, '[data-focus-start]');
  const other = await context.newPage();
  await other.clock.install({ time: now + 1000 });
  await other.clock.pauseAt(now + 1000);
  await other.goto(origin + '/pomodoro');
  await other.evaluate(() => { window.__blockAudio = true; });
  await page.clock.setSystemTime(now + 25 * 60_000 + 2000);
  await other.clock.fastForward(25 * 60_000 + 1000);
  await settled(other);
  await page.waitForFunction(() => window.__audioStarts === 6);
  await page.clock.fastForward(25 * 60_000 + 1000);
  await settled(page);
  assert.equal(await page.evaluate(() => window.__audioStarts), 6);
  assert.equal(await other.evaluate(() => window.__audioStarts), 0);
  assert.equal((await stored(page)).completed, 1);
  assert.deepEqual(env.errors, []);
});
