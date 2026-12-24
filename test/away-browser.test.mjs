import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createEvents } from '../server/events.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { addCard, moveCard } from '../core/card.mjs';
import { update } from '../core/entity.mjs';
import { create } from '../core/project.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { APP_ALLOWLIST, filterAllowed } from '../scripts/lib/design-check/allowlist.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';

process.env.CAIRN_LANGUAGE = 'tr';
const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 13), instance = 'run-bbbbbbbbbbbbbbbb';

test('away visit, dismissal, and native answers with live draft protection', { timeout: 55_000 }, async (t) => {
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
  const card = addCard(agent(), { title: 'Choose a lamp', project, needs: 'Pick a color' }).entity.id;
  const other = addCard(agent(), { title: 'X'.repeat(180), project, needs: 'Y'.repeat(300) }).entity.id;
  const moved = addCard(agent(), { title: 'Order chairs', project }).entity.id;
  moveCard(agent(), moved, { column: 'doing' });
  const watcher = new EventEmitter();
  watcher.reconcile = async () => {};
  const events = createEvents(watcher);
  cleanup(() => events.close());
  const cards = createCards({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: cards.routes });
  const { handler } = await import('../dist/app/server/entry.mjs');
  server.on('request', createApp({ root: repo, handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }), writes: writes.handle,
    api: createApi({ open, events, render: renderMarkdown }),
    locals: { cards, cairn: createRead({ open, render: renderMarkdown }) } }));

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(5000);
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  const box = page.locator('[data-away]');
  const axeSource = await readFile(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
  const checkLayout = async () => {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
      false, 'no horizontal overflow at 390px');
    await page.evaluate(axeSource);
    const regions = [...new Set(APP_ALLOWLIST.map((item) => item.within))];
    const found = await page.evaluate(async (regions) => {
      const result = await window.axe.run(document, { resultTypes: ['violations'] });
      return result.violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map((node) => {
        const element = document.querySelector(node.target[0]);
        return { within: regions.filter((region) => element?.closest(region)) };
      }) }));
    }, regions);
    assert.deepEqual(filterAllowed(found, APP_ALLOWLIST), [], 'no axe findings');
  };
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`);
  await box.getByText('Bir sonraki gelişinde sen yokken olanları burada göreceksin.').waitFor();
  await page.evaluate(() => localStorage.setItem('cairn-away', JSON.stringify({
    active: Date.now() - 31 * 60_000, since: null, shown: false, dismissed: false,
  })));
  await page.reload();
  await box.getByText('Order chairs').waitFor();
  assert.match(await box.locator('[data-away-status]').innerText(), /1 kart taşındı/u);
  await page.setViewportSize({ width: 390, height: 812 });
  await checkLayout();
  await box.getByRole('button', { name: 'Gördüm' }).click();
  assert.equal(await box.isHidden(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
  await page.reload();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cairn-away')).dismissed);
  assert.equal(await box.isHidden(), true);
  await page.getByRole('link', { name: 'Tümünü gör (2)' }).click();
  await page.waitForURL(`${origin}/waiting`);
  await checkLayout();
  const field = page.locator(`#answer-${card}`);
  await field.fill('Use blue');
  await Promise.all([page.waitForResponse((response) => response.url().endsWith('/api/events')),
    page.locator(`form[action="/cards/${card}/answer"] button`).click()]);
  await page.waitForURL(`${origin}/waiting?answered=${card}`);
  await page.getByText('Cevapladıkların (1)').waitFor();
  assert.equal(await field.count(), 0);
  await page.getByText('Use blue', { exact: true }).waitFor();

  // Change the second card's question while the answered page has a draft.
  const second = page.locator(`#answer-${other}`);
  const mark = page.locator(`form[action="/cards/${other}/answer"] [name="mark"]`);
  const original = await mark.inputValue();
  await second.fill('Old question draft');
  assert.equal(await page.locator('html').getAttribute('data-live-paused'), 'true');
  await page.evaluate(() => document.addEventListener('live:change', () => { window.waitingChanged = true; }));
  clock.advance(1000);
  update(agent(), 'card', other, { needs: 'Pick a new size' });
  watcher.emit('change', { kinds: ['card'] });
  await page.waitForFunction(() => window.waitingChanged === true);
  assert.equal(await second.inputValue(), 'Old question draft');
  assert.equal(await mark.inputValue(), original);
  await second.fill('');
  await page.getByText('Pick a new size', { exact: false }).waitFor();
  assert.notEqual(await mark.inputValue(), original);
  assert.deepEqual(errors, [], 'no CSP or other console errors');
});
