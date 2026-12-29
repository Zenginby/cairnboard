import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createProjects } from '../server/projects.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { initDataDir } from '../core/roots.mjs';
import * as project from '../core/project.mjs';
import { APP_ALLOWLIST, filterAllowed } from '../scripts/lib/design-check/allowlist.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
import { createCards } from '../server/cards.mjs';
import { addCard, listCards } from '../core/card.mjs';
import { resolve } from '../core/entity.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 10), instance = 'run-eeeeeeeeeeeeeeee';

for (const width of [1280, 390]) test(`card and project topics at ${width}px`, async (t) => {
  const cleanup = liveCleanup(t);
  const previous = process.env.CAIRN_LANGUAGE;
  cleanup(() => {
    if (previous === undefined) delete process.env.CAIRN_LANGUAGE;
    else process.env.CAIRN_LANGUAGE = previous;
  });
  process.env.CAIRN_LANGUAGE = 'en';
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
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  const cards = createCards({ key, port, open, openWrite });
  const projects = createProjects({ key, port, open, openWrite });
  const { handler } = await import('../dist/app/server/entry.mjs');
  const writes = createWrites({ key, port, routes: [...cards.routes, ...projects.routes] });
  const app = createApp({ root: repo, handler, guard: createGuard({ port, key, instance, writable: writes.writable }),
    writes: writes.handle,
    api: createApi({ open, live: () => true, events: { handle(req, res, path) {
      if (path === '/api/reconcile') { res.writeHead(204).end(); return true; }
      if (path !== '/api/events') return false;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('retry: 2000\n\n');
      return true;
    } } }),
    locals: { cards, projects, cairn: createRead({ open }) } });
  server.on('request', app);

  const context = await browser.newContext({ viewport: { width, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage(), errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const axeSource = await readFile(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });

  const audit = async (path) => {
    const response = await page.goto(`${origin}${path}`);
    assert.equal(response?.status(), 200, `${path} answers 200`);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path);
    await page.evaluate(axeSource);
    const regions = [...new Set(APP_ALLOWLIST.map((item) => item.within))];
    const found = await page.evaluate(async (regions) => {
      const result = await window.axe.run(document, { resultTypes: ['violations'] });
      return result.violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map((node) => {
        const element = document.querySelector(node.target[0]);
        return { within: regions.filter((region) => element?.closest(region)) };
      }) }));
    }, regions);
    assert.deepEqual(filterAllowed(found, APP_ALLOWLIST), [], `${path}: no axe findings`);
  };

  const owner = openWrite();
  const topics = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`key-${i}`, String(i).padEnd(60, 'a')]));
  const acme = project.create(owner, { title: 'Acme', topics }).entity;
  const empty = project.create(owner, { title: 'Garden' }).entity;
  const path = `/projects/${acme.id}`;
  const board = `/board?project=${acme.id}&topic=key-0`;
  const row = page.locator('[data-project-topics] li').first();
  const roundTrip = async (form) => {
    const project = form.locator('select[name=project]');
    const topic = form.locator('select[name=topic]');
    assert.equal(await topic.inputValue(), `key-0/${acme.id}`);
    await topic.selectOption(`key-1/${acme.id}`);
    await project.selectOption(empty.id);
    assert.ok(await topic.isHidden());
    await project.selectOption(acme.id);
    assert.equal(await topic.inputValue(), `key-1/${acme.id}`);
    await topic.selectOption(`key-0/${acme.id}`);
  };
  await page.goto(origin + path);
  assert.match(await row.innerText(), /0 open/u);
  assert.ok(await row.locator('.panel-count').evaluate((count) =>
    count.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(count).lineHeight))));
  await row.locator('a').press('Enter');
  await page.waitForURL(origin + board);
  await page.locator('[data-new-card-fab]').press('Enter');
  const dialog = page.locator('dialog[open] .card-edit-form');
  await dialog.locator('[name=title]').pressSequentially('First invoice');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  const [card] = listCards(open(), { project: acme.id, topic: 'key-0' });
  assert.equal(card.title, 'First invoice');
  await page.goto(origin + path);
  assert.match(await row.innerText(), /1 open/u);
  await page.goto(origin + board);
  const search = page.locator('[data-board-search]');
  await search.fill('missing');
  assert.ok(await page.locator(`#card-${card.id}`).isHidden());
  await search.fill(topics['key-0']);
  assert.ok(await page.locator(`#card-${card.id}`).isVisible());
  await search.fill('');
  await page.locator(`a[href="/cards/${card.id}"]`).first().click();
  await page.locator('dialog[open] [data-card-panel-edit]').click();
  await roundTrip(dialog);
  await dialog.locator('button[type=submit]').click();
  await dialog.waitFor({ state: 'hidden' });
  const edit = `/cards/${card.id}/edit`;
  await page.goto(origin + edit);
  const form = page.locator('.card-edit-form');
  await roundTrip(form);
  await form.locator('button[type=submit]').click();
  await page.waitForURL(`${origin}/cards/${card.id}`);
  assert.equal(resolve(open(), 'card', card.id).revision, card.revision);

  const other = addCard(owner, { title: 'Second', project: '@projects/acme', topic: 'key-0' }).entity;
  await page.goto(`${origin}/cards/${other.id}/edit`);
  assert.equal(await form.locator('[name=topic]').inputValue(), `key-0/${other.data.project}`);
  await form.locator('[name=title]').fill('Updated');
  await form.locator('button[type=submit]').click();
  await page.waitForURL(`${origin}/cards/${other.id}`);
  assert.equal(resolve(open(), 'card', other.id).data.topic, 'key-0');
  for (const language of ['en', 'tr']) {
    process.env.CAIRN_LANGUAGE = language;
    for (const url of [path, board, edit, `${path}/edit`, `/cards/new?project=${acme.id}`]) await audit(url);
  }
  const plain = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 900 },
    storageState: await context.storageState() });
  cleanup(() => plain.close());
  const fallback = await plain.newPage();
  await fallback.goto(`${origin}/board?project=${acme.id}`);
  await fallback.locator('[data-board-topics] button[value="key-0"]').click();
  await fallback.waitForURL(origin + board);
  await fallback.goto(origin + edit);
  await fallback.locator('[name=topic]').selectOption(`key-1/${acme.id}`);
  await fallback.locator('.card-edit-form button[type=submit]').click();
  await fallback.waitForURL(`${origin}/cards/${card.id}`);
  assert.equal(resolve(open(), 'card', card.id).data.topic, 'key-1');
  assert.deepEqual(errors, []);
});
