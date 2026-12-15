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
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { addCard, listCards } from '../core/card.mjs';
import * as project from '../core/project.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';
import { liveCleanup, integrationUnavailable } from './support/live.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const key = Buffer.alloc(32, 13);
const instance = 'run-ffffffffffffffff';
const clock = fixedClock('2026-11-15T10:00:00Z');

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

async function boot(t, language = 'en', { live = false } = {}) {
  useLanguage(language);
  const cleanup = liveCleanup(t);
  if (!sharedBrowser) {
    integrationUnavailable(t, browserUnavailable ?? 'Chromium unavailable.');
    return null;
  }
  const dir = tempDir(t, 'cairn-new-card-');
  const home = tempDir(t, 'cairn-new-card-home-');
  seedDataDir(dir, { register: false, language });
  const open = () => openContext({ dataDir: dir, home, env: {}, clock, mode: 'read' });
  const openWrite = () => openContext({ dataDir: dir, home, env: {}, clock, mode: 'write', actor: 'web:owner' });
  const garden = project.create(openWrite(), { title: 'Garden', status: 'active' }, '', {}).entity;
  const server = createServer();
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const { handler } = await import(new URL('../dist/app/server/entry.mjs', import.meta.url));
  const cards = createCards({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: cards.routes, limit: 100 });
  server.on('request', createApp({
    root: repo,
    handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }),
    writes: writes.handle,
    api: createApi({ open, render: renderMarkdown, live: live ? undefined : () => false,
      // An event stream that stays quiet: the page is live, but no update ever arrives.
      events: live ? { handle(_req, res) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('retry: 2000\n\n');
        return true;
      } } : undefined }),
    // With live updates off, a page that lists cards has to reload itself after a card is added.
    locals: { cairn: createRead({ open, render: renderMarkdown }), cards, settings: { liveUpdates: () => live } },
  }));
  const context = await sharedBrowser.newContext({ viewport: { width: 1280, height: 800 } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  return { page, origin, open, openWrite, garden, errors, context };
}

const titles = (env) => listCards(env.open(), { includeDone: true }).map((card) => card.title);

test('C opens the new-card dialog on a page other than the board, and not while typing or in a dialog', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const dialog = page.locator('[data-card-dialog]');
  await page.goto(`${origin}/notes`);
  const fab = page.locator('[data-new-card-fab]');
  assert.equal(await fab.getAttribute('aria-keyshortcuts'), 'C');
  assert.equal(await fab.getAttribute('href'), '/cards/new');
  assert.equal(await page.locator('[data-quick-note-fab]').count(), 1);

  for (const combo of ['Control+c', 'Alt+c', 'Meta+c', 'Shift+c']) {
    await page.keyboard.press(combo);
    assert.equal(await dialog.evaluate((el) => el.open), false, `${combo} must not open the dialog`);
  }
  await page.keyboard.press('c');
  await page.locator('[data-card-dialog] #dialog-card-title').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'dialog-card-title');
  assert.equal(await dialog.locator('[data-card-panel-cancel]').count(), 0, 'the dialog form has no Cancel link');
  assert.equal(await dialog.locator('[data-card-dialog-close]').isVisible(), true);
  // The title field is not a shortcut: typing a c there stays text.
  await page.keyboard.type('c');
  assert.equal(await page.locator('[data-card-dialog] #dialog-card-title').inputValue(), 'c');
  // Typed text asks before it is thrown away.
  page.once('dialog', (confirm) => confirm.accept());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-card-dialog]').open);

  // Typing in a field elsewhere keeps the key.
  await page.goto(`${origin}/search`);
  await page.locator('#search-query').focus();
  await page.keyboard.press('c');
  assert.equal(await dialog.evaluate((el) => el.open), false);
  assert.equal(await page.locator('#search-query').inputValue(), 'c');

  // Another dialog open: the key does nothing.
  await page.goto(`${origin}/`);
  await page.locator('[data-search-open]').click();
  await page.locator('[data-search-dialog]').waitFor({ state: 'visible' });
  await page.evaluate(() => { document.activeElement?.blur?.(); });
  await page.keyboard.press('c');
  assert.equal(await dialog.evaluate((el) => el.open), false);
  await page.keyboard.press('Escape');

  // The button opens the same form; the new-card page itself has no such button.
  await fab.click();
  await page.locator('[data-card-dialog] #dialog-card-title').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.goto(`${origin}/cards/new`);
  assert.equal(await page.locator('[data-new-card-fab]').count(), 0);
  assert.deepEqual(env.errors, []);
});

test('an empty title shows our own message, sends nothing and clears when typing', async (t) => {
  const env = await boot(t, 'tr');
  if (!env) return;
  const { page, origin } = env;
  const posts = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto(`${origin}/notes`);
  const dialog = page.locator('[data-card-dialog]');
  await page.keyboard.press('c');
  const title = dialog.locator('#dialog-card-title');
  await title.waitFor({ state: 'visible' });
  const error = dialog.locator('[data-card-title-error]');
  assert.equal(await error.isVisible(), false);

  // Whitespace counts as empty.
  await title.fill('   ');
  await dialog.locator('button[type="submit"]').click();
  assert.equal(await error.isVisible(), true);
  assert.equal(await error.innerText(), 'Kartın bir başlığı olmalı');
  assert.equal(await title.getAttribute('aria-invalid'), 'true');
  assert.equal(await title.getAttribute('aria-describedby'), 'dialog-card-title-error');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'dialog-card-title');
  // No browser bubble: the form is not asked for native validation.
  assert.equal(await dialog.locator('form').evaluate((form) => form.noValidate), true);
  await page.keyboard.type('x');
  assert.equal(await error.isVisible(), false);
  assert.equal(await title.getAttribute('aria-invalid'), null);
  assert.equal(await title.getAttribute('aria-describedby'), null);

  // Shift+Enter with an empty title is refused the same way and still works afterwards.
  await title.fill('');
  await title.press('Shift+Enter');
  assert.equal(await error.isVisible(), true);
  await title.fill('Row one');
  await title.press('Shift+Enter');
  await page.waitForFunction(() => document.querySelector('[data-card-dialog-status]')?.textContent
    .includes('Row one'));
  assert.equal(await dialog.evaluate((el) => el.open), true);
  assert.equal(await title.inputValue(), '');
  // The next plain Enter on an empty title must not carry the "add another" flag into a later save.
  await title.press('Enter');
  assert.equal(await error.isVisible(), true);
  await title.fill('Row two');
  await title.press('Enter');
  await page.waitForFunction(() => !document.querySelector('[data-card-dialog]').open);
  assert.deepEqual(posts.length, 2, 'only the two real saves were sent');
  assert.deepEqual(titles(env).filter((name) => name.startsWith('Row')).sort(), ['Row one', 'Row two']);

  // The page without the dialog does the same when scripts run, and keeps Cancel.
  await page.goto(`${origin}/cards/new`);
  assert.equal(await page.locator('[data-card-panel-cancel]').count(), 1);
  await page.locator('#card-title').fill('  ');
  await page.locator('button[type="submit"]').click();
  assert.equal(await page.locator('[data-card-title-error]').isVisible(), true);
  assert.equal(await page.locator('#card-title').getAttribute('aria-invalid'), 'true');
  assert.equal(new URL(page.url()).pathname, '/cards/new');
  await page.locator('#card-title').fill('A');
  assert.equal(await page.locator('[data-card-title-error]').isVisible(), false);
  assert.equal(posts.length, 2);
  assert.deepEqual(env.errors, []);
});

// The dialog is closed and its close handler has emptied it (#187).
const closedAndCleared = () => {
  const dialog = document.querySelector('[data-card-dialog]');
  return !dialog.open && !dialog.querySelector('[data-card-dialog-content]').childElementCount;
};

test('project page: Add card preselects the project, then the page shows the new card and a toast', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, garden } = env;
  await page.goto(`${origin}/projects/${garden.id}`);
  const link = page.locator('.project-open a[data-card-new]');
  assert.equal(await link.getAttribute('href'), `/cards/new?project=${garden.id}`);
  const dialog = page.locator('[data-card-dialog]');
  await link.click();
  await dialog.locator('#dialog-card-title').waitFor({ state: 'visible' });
  assert.equal(await dialog.locator('#dialog-card-project').inputValue(), garden.id);
  assert.equal(await dialog.locator('[data-card-panel-cancel]').count(), 0);
  await page.keyboard.press('Escape');
  // Closed and cleaned up: while it fades out the dialog still shows its old form, which a reopen must not match.
  await page.waitForFunction(closedAndCleared);

  // The shortcut and the floating button preselect it too.
  assert.equal(await page.locator('[data-new-card-fab]').getAttribute('href'), `/cards/new?project=${garden.id}`);
  await page.keyboard.press('c');
  await dialog.locator('#dialog-card-title').waitFor({ state: 'visible' });
  assert.equal(await dialog.locator('#dialog-card-project').inputValue(), garden.id);
  await dialog.locator('#dialog-card-title').fill('Water the beds');
  await dialog.locator('button[type="submit"]').click();
  // Live updates are off here: the page reloads and then says what was added. If the toast never comes, say what the
  // page was doing instead (#187).
  try {
    await page.waitForFunction(() => document.querySelector('[data-app-toast]')?.textContent.includes('Water the beds'),
      undefined, { timeout: 15_000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href,
      dialogOpen: document.querySelector('[data-card-dialog]')?.open,
      dialogStatus: document.querySelector('[data-card-dialog-status]')?.textContent.trim(),
      toast: document.querySelector('[data-app-toast]')?.textContent.trim(),
      listed: document.querySelector('.project-open')?.textContent.includes('Water the beds'),
      stored: sessionStorage.getItem('cairn:card-added'),
    })).catch((reason) => ({ evaluate: String(reason) }));
    throw new Error(`no toast for the added card: ${JSON.stringify(state)}; errors: ${env.errors.join(' | ')}`,
      { cause: error });
  }
  assert.equal(await page.locator('.project-open').getByText('Water the beds').count(), 1);
  assert.equal(new URL(page.url()).pathname, `/projects/${garden.id}`);
  assert.equal(await dialog.evaluate((el) => el.open), false);
  assert.deepEqual(env.errors, []);

  // The no-script link and the page behind it still work.
  const bare = await env.context.browser().newContext({ javaScriptEnabled: false });
  t.after(() => bare.close());
  const cookies = await env.context.cookies();
  await bare.addCookies(cookies);
  const plain = await bare.newPage();
  await plain.goto(`${origin}/projects/${garden.id}`);
  await plain.locator('.project-open a[data-card-new]').click();
  assert.equal(new URL(plain.url()).pathname, '/cards/new');
  assert.equal(await plain.locator('#card-project').inputValue(), garden.id);
  assert.equal(await plain.locator('[data-card-panel-cancel]').count(), 1);
});

const duplicateIds = (page) => page.evaluate(() => {
  const seen = new Map();
  for (const node of document.querySelectorAll('[id]')) seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
  return [...seen].filter(([, count]) => count > 1).map(([id]) => id);
});

test('the dialog never repeats an id of the page behind it, and C keeps focus, name and timing right', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin } = env;
  const card = addCard(env.openWrite(), { title: 'Mend the fence', column: env.open().config.columns[0].key }).entity;
  await page.goto(`${origin}/cards/${card.id}/edit`);
  assert.equal(await page.locator('#card-title').count(), 1);
  const dialog = page.locator('[data-card-dialog]');
  // Focus sits on a control of the page: closing the dialog gives it back there, not to the floating button.
  await page.locator('#card-body').focus();
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.locator('a.skip-link').focus();
  // Record what the dialog's transitions are while it is marked as opened by a key.
  await page.evaluate(() => {
    const target = document.querySelector('[data-card-dialog]');
    window.__instant = [];
    new MutationObserver(() => {
      if (target.hasAttribute('data-instant')) window.__instant.push(getComputedStyle(target).transitionDuration);
    }).observe(target, { attributes: true, attributeFilter: ['data-instant'] });
  });
  await page.keyboard.press('c');
  const field = dialog.locator('input[name="title"]');
  await field.waitFor({ state: 'visible' });
  assert.deepEqual(await duplicateIds(page), []);
  // The label and the error text of the dialog's form point at the dialog's own fields.
  const forId = await dialog.locator('label[for$="card-title"]').getAttribute('for');
  assert.equal(forId, await field.getAttribute('id'));
  assert.equal(await page.evaluate((id) => document.getElementById(id).closest('dialog') !== null, forId), true);
  assert.equal(await page.evaluate(() => document.querySelector('label[for="card-title"]')?.closest('dialog')
    ?? null), null, 'the page keeps its own label');
  await dialog.locator('button[type="submit"]').click();
  assert.equal(await field.getAttribute('aria-describedby'),
    await dialog.locator('[data-card-title-error]').getAttribute('id'));
  assert.deepEqual(await duplicateIds(page), []);
  // The dialog was opened with a key: no entrance animation was left on it.
  assert.deepEqual(await page.evaluate(() => window.__instant), ['0s']);
  await page.waitForFunction(() => !document.querySelector('[data-card-dialog]').hasAttribute('data-instant'));
  assert.equal(await page.locator('[data-card-dialog] .card-title-input').evaluate((el) => el.name), 'title');
  await page.keyboard.press('Escape');
  // Closed and cleaned up: while it fades out the dialog still shows its old form, which a reopen must not match.
  await page.waitForFunction(closedAndCleared);
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'skip-link action-link');

  // Escape and C straight after: the second open waits for the first close to finish and the form is there.
  await page.keyboard.press('c');
  await field.waitFor({ state: 'visible' });
  await page.evaluate(() => { document.querySelector('[data-card-dialog] input[name="title"]').dataset.old = ''; });
  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  // The form of the first opening is gone and a fresh one is shown.
  await page.waitForFunction(() => {
    const open = document.querySelector('[data-card-dialog]');
    const input = open.querySelector('input[name="title"]');
    return open.open && input && !input.hasAttribute('data-old');
  });
  assert.equal(await dialog.evaluate((el) => el.open), true);
  assert.equal(await dialog.locator('input[name="title"]').count(), 1);
  await page.keyboard.press('Escape');

  // A slow form still has a name: the heading is set before the page arrives.
  await page.route('**/cards/new', (route) => new Promise(() => { void route; }));
  await page.locator('[data-new-card-fab]').click();
  assert.equal(await page.locator('#card-dialog-title').innerText(), 'New card');
  await page.keyboard.press('Escape');
  assert.deepEqual(env.errors, []);
});

test('the scoped board gives its project to the floating button and C', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, origin, garden } = env;
  await page.goto(`${origin}/board?project=${garden.id}`);
  assert.equal(await page.locator('[data-new-card-fab]').getAttribute('href'), `/cards/new?project=${garden.id}`);
  await page.keyboard.press('c');
  const dialog = page.locator('[data-card-dialog]');
  await dialog.locator('input[name="title"]').waitFor({ state: 'visible' });
  assert.equal(await dialog.locator('select[name="project"]').inputValue(), garden.id);
  await page.goto(`${origin}/board`);
  assert.equal(await page.locator('[data-new-card-fab]').getAttribute('href'), '/cards/new');
});

test('with live updates on, a project page adds a card without reloading and keeps focus on Add card', async (t) => {
  const env = await boot(t, 'en', { live: true });
  if (!env) return;
  const { page, origin, garden } = env;
  await page.goto(`${origin}/projects/${garden.id}`);
  assert.equal(await page.locator('[data-live-status]').count(), 1);
  await page.evaluate(() => { window.__sameDocument = true; });
  await page.locator('.project-open a[data-card-new]').click();
  const dialog = page.locator('[data-card-dialog]');
  await dialog.locator('input[name="title"]').fill('Sow the carrots');
  // A live update redraws <main> while the dialog is open: the link the dialog was opened from is a new element.
  await page.evaluate(() => {
    const link = document.querySelector('.project-open a[data-card-new]');
    link.replaceWith(link.cloneNode(true));
  });
  await dialog.locator('button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('[data-app-toast]')?.textContent.includes('Sow the carrots'));
  assert.equal(await page.evaluate(() => window.__sameDocument), true, 'the page was not reloaded');
  assert.match(await page.locator('[data-app-toast]').innerText(), /Sow the carrots/u);
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.project-open a[data-card-new]')), true);
  assert.ok(titles(env).includes('Sow the carrots'));
  assert.deepEqual(env.errors, []);
});
