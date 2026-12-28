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
  const missing = addCard(agent(), { title: 'Choose a shelf', project, needs: 'Pick heights',
    choices: ['Low', 'High'], multiChoice: true }).entity.id;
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
  const peeks = page.locator('.home-peeks');
  const waiting = page.locator('.waiting-box');
  const awayDetails = box.locator('details'), waitingDetails = waiting.locator('details');
  const awaySummary = box.locator('summary'), waitingSummary = waiting.locator('summary');
  const isOpen = (details) => details.evaluate((node) => node.open);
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
  assert.equal(await isOpen(awayDetails), false);
  assert.equal(await isOpen(waitingDetails), false);
  assert.equal(await peeks.locator('summary :is(a, button, input, select, textarea)').count(), 0);
  assert.match(await waitingSummary.textContent(), /3 kart cevabını bekliyor/u);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const closedAway = await box.boundingBox(), closedWaiting = await waiting.boundingBox();
  assert.equal(closedAway.y, closedWaiting.y);
  assert.equal(closedAway.width, closedWaiting.width);
  assert.equal(closedAway.height, closedWaiting.height);
  await awaySummary.focus();
  await page.keyboard.press('Enter');
  assert.equal(await isOpen(awayDetails), true);
  await box.locator('[data-away-about]').waitFor();
  await box.getByRole('button', { name: 'Son 24 saati göster' }).click();
  await box.getByText('Order chairs').waitFor();
  assert.equal(await box.locator('[data-away-since]').innerText(), 'Son 24 saat');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cairn-away')).since), null);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'away-summary');
  // An open card fills its row and the closed one moves below it at full width.
  const row = await peeks.boundingBox();
  const openedAway = await box.boundingBox(), movedWaiting = await waiting.boundingBox();
  assert.equal(openedAway.width, row.width);
  assert.equal(movedWaiting.width, row.width);
  assert.ok(movedWaiting.y >= openedAway.y + openedAway.height);
  await page.keyboard.press('Space');
  assert.equal(await isOpen(awayDetails), false);
  await waitingSummary.click();
  assert.equal(await isOpen(waitingDetails), true);
  const openedWaiting = await waiting.boundingBox();
  assert.equal(openedWaiting.y, closedWaiting.y, 'the opened card stays on its row');
  assert.equal(openedWaiting.width, row.width);
  assert.ok((await box.boundingBox()).y >= openedWaiting.y + openedWaiting.height);
  await waitingSummary.click();
  assert.equal(await isOpen(waitingDetails), false);
  // Opening the first card while the second is open changes their order: the pressed heading must not move.
  const settle = () => page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await waitingSummary.click();
  await settle();
  await awaySummary.evaluate((node) => window.scrollBy(0, node.getBoundingClientRect().top - 200));
  const summaryTop = () => awaySummary.evaluate((node) => node.getBoundingClientRect().top);
  await awaySummary.focus();
  await settle();
  const pressedAt = await summaryTop(), scrolledTo = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Enter');
  await settle();
  assert.ok(Math.abs(await summaryTop() - pressedAt) <= 1, 'the pressed heading stays in place');
  assert.notEqual(await page.evaluate(() => window.scrollY), scrolledTo, 'the page scrolled to keep it there');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'away-summary');
  await awaySummary.click();
  await waitingSummary.click();
  await page.evaluate(() => window.scrollTo(0, 0));
  // "Seen" and the chevron share one line.
  const [seenAt, chevronAt] = await box.evaluate((node) => {
    const button = node.querySelector('[data-away-dismiss]').getBoundingClientRect();
    const summary = node.querySelector('summary');
    const style = getComputedStyle(summary, '::after');
    return [button.top + button.height / 2, summary.getBoundingClientRect().top + parseFloat(style.marginTop)
      + (parseFloat(style.height) + parseFloat(style.borderBottomWidth)) / 2];
  });
  assert.ok(Math.abs(seenAt - chevronAt) <= 3, `dismissal at ${seenAt}, chevron at ${chevronAt}`);
  await page.evaluate(() => localStorage.setItem('cairn-away', JSON.stringify({
    active: Date.now() - 31 * 60_000, since: null, shown: false, dismissed: false,
  })));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-away-status]')
    ?.textContent.includes('1 kart taşındı'));
  assert.equal(await isOpen(awayDetails), false);
  assert.equal(await isOpen(waitingDetails), false);
  await awaySummary.click();
  await box.getByText('Order chairs').waitFor();
  assert.match(await box.locator('[data-away-status]').innerText(), /1 kart taşındı/u);
  // At every width the dismissal stays clear of the heading, the summary text and the chevron.
  for (const width of [1280, 1025, 1024, 700, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overlaps = await box.evaluate((node) => {
      const button = node.querySelector('[data-away-dismiss]').getBoundingClientRect();
      const texts = [...node.querySelectorAll('summary > *')].flatMap((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [...range.getClientRects()];
      });
      const summary = node.querySelector('summary').getBoundingClientRect();
      const chevron = { left: summary.right - 24, right: summary.right, top: summary.top, bottom: summary.bottom };
      return [...texts, chevron].some((rect) => rect.left < button.right && rect.right > button.left
        && rect.top < button.bottom && rect.bottom > button.top);
    });
    assert.equal(overlaps, false, `dismissal overlaps at ${width}px`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await waitingSummary.click();
  const waitingLink = waiting.locator(`#waiting-card-${card}`);
  await waitingLink.focus();
  clock.advance(1000);
  update(agent(), 'card', card, { needs: 'Pick a shade', choices: ['Use blue', 'Use green'] });
  watcher.emit('change', { kinds: ['card'] });
  await waiting.getByText('Pick a shade', { exact: false }).waitFor();
  assert.equal(await isOpen(awayDetails), true);
  assert.equal(await isOpen(waitingDetails), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), `waiting-card-${card}`);
  await page.setViewportSize({ width: 390, height: 812 });
  const narrowAway = await box.boundingBox(), narrowWaiting = await waiting.boundingBox();
  assert.equal(narrowAway.x, narrowWaiting.x);
  assert.equal(narrowAway.width, narrowWaiting.width);
  assert.ok(narrowWaiting.y >= narrowAway.y + narrowAway.height);
  await checkLayout();
  assert.equal(await box.locator('h3').first().evaluate((heading) =>
    parseFloat(getComputedStyle(heading).fontSize) < parseFloat(getComputedStyle(heading.closest('[data-away]')
      .querySelector('h2')).fontSize)), true);
  // Refresh an identical page: the drawn box must survive without a live announcement.
  await page.waitForFunction(() => !document.querySelector('[data-live-status]').textContent);
  await box.evaluate((node) => { window.drawnBox = node; });
  const refreshed = page.waitForResponse((response) => response.url() === origin + '/');
  watcher.emit('change', { kinds: ['card'] });
  await refreshed;
  await page.waitForTimeout(300);
  assert.equal(await box.evaluate((node) => node === window.drawnBox), true);
  assert.equal(await page.locator('[data-live-status]').textContent(), '');

  // A link that is still listed after its group is redrawn keeps the focus.
  await box.getByRole('link', { name: 'Order chairs' }).focus();
  const extra = addCard(agent(), { title: 'Order tables', project }).entity.id;
  moveCard(agent(), extra, { column: 'doing' });
  watcher.emit('change', { kinds: ['card'] });
  await box.getByText('Order tables').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Order chairs');
  moveCard(agent(), extra, { column: 'backlog' });
  watcher.emit('change', { kinds: ['card'] });
  await box.getByText('Order tables').waitFor({ state: 'detached' });

  // A group that vanishes while its link is focused returns focus to the summary.
  await box.getByRole('link', { name: 'Order chairs' }).focus();
  moveCard(agent(), moved, { column: 'backlog' });
  watcher.emit('change', { kinds: ['card'] });
  await page.waitForFunction(() => document.activeElement.id === 'away-summary');
  assert.equal(await box.locator('[data-away-group="moved"]').isHidden(), true);
  await box.locator('[data-away-about]').waitFor();
  const awayApi = /\/api\/away\?/u;
  await page.route(awayApi, (route) => route.fulfill({ json: { ok: false } }));
  watcher.emit('change', { kinds: ['card'] });
  const retry = box.getByRole('button', { name: 'Yeniden dene' });
  await retry.waitFor();
  await page.unroute(awayApi);
  await retry.focus();
  await page.keyboard.press('Enter');
  assert.equal(await retry.isHidden(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'away-summary');
  await awaySummary.click();
  assert.equal(await isOpen(awayDetails), false);

  // A press after an idle gap starts a visit, but the click only acknowledges the previously drawn visit.
  const dismiss = box.getByRole('button', { name: 'Gördüm' });
  await dismiss.evaluate((button) => {
    const state = JSON.parse(localStorage.getItem('cairn-away'));
    state.active = Date.now() - 31 * 60_000;
    state.shown = true;
    localStorage.setItem('cairn-away', JSON.stringify(state));
    // Clicking into a background window focuses it first; that already starts the new visit.
    window.dispatchEvent(new Event('focus'));
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    button.click();
  });
  assert.equal(await box.isHidden(), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cairn-away')).dismissed), false);
  // Cleared storage can be acknowledged as a first visit.
  await dismiss.evaluate((button) => { localStorage.removeItem('cairn-away'); button.click(); });
  await box.getByText('Bir sonraki gelişinde sen yokken olanları burada göreceksin.').waitFor();
  await dismiss.click();
  assert.equal(await box.isHidden(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
  await page.reload();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cairn-away')).dismissed);
  assert.equal(await box.isHidden(), true);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal((await waiting.boundingBox()).width, (await peeks.boundingBox()).width);
  assert.equal(await isOpen(waitingDetails), false);
  await waitingSummary.click();
  await page.setViewportSize({ width: 390, height: 812 });
  await page.getByRole('link', { name: 'Tümünü gör (3)' }).click();
  await page.waitForURL(`${origin}/waiting`);
  await checkLayout();
  const field = page.locator(`#answer-${card}`);
  const second = page.locator(`#answer-${other}`);
  const mark = page.locator(`form[action="/cards/${other}/answer"] [name="mark"]`);
  const original = await mark.inputValue();
  await second.fill('Old question draft');
  const shelf = page.locator(`form[action="/cards/${missing}/answer"]`);
  await shelf.getByRole('checkbox').first().check();
  await shelf.getByRole('checkbox').last().check();
  assert.equal(await shelf.locator('textarea').inputValue(), '• Low\n• High');
  await page.locator(`#answer-${missing}`).fill('Keep the shelf draft');
  assert.equal(await shelf.locator('input:checked').count(), 0);
  const choices = page.locator(`form[action="/cards/${card}/answer"] .waiting-choices`);
  const blue = choices.getByRole('button', { name: 'Ajanın önerisi Use blue' });
  await field.fill('Custom shade');
  await blue.focus();
  await page.keyboard.press('Enter');
  assert.equal(await field.inputValue(), 'Use blue');
  assert.equal(await blue.getAttribute('aria-pressed'), 'true');
  assert.equal(page.url(), `${origin}/waiting`);
  await choices.getByText('Use green').click();
  assert.equal(await field.inputValue(), 'Use green');
  assert.equal(await blue.getAttribute('aria-pressed'), 'false');
  await choices.getByText('Kendi cevabım').click();
  assert.equal(await field.inputValue(), 'Custom shade');
  await blue.click();
  await field.fill('Use blue please');
  assert.equal(await blue.getAttribute('aria-pressed'), 'false');
  await blue.click();
  clock.advance(1000);
  update(agent(), 'card', other, { needs: 'Pick a new size' });
  moveCard(agent(), missing, { column: 'done' });
  await Promise.all([page.waitForResponse((response) => response.url().endsWith('/api/events')),
    page.locator(`form[action="/cards/${card}/answer"] button[type="submit"]`).click()]);
  await page.getByText('Cevabın karta eklendi.').waitFor();
  assert.equal(page.url(), `${origin}/waiting`);
  await page.getByText('Cevapladıkların (1)').waitFor();
  assert.equal(await field.count(), 0);
  await page.locator('.waiting-answer-text').filter({ hasText: 'Cevabın: Use blue' }).waitFor();

  const unsent = page.getByRole('region', { name: 'Gönderilemeyen cevabın' }).locator('textarea');
  assert.equal(await unsent.inputValue(), 'Keep the shelf draft');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('cairn-waiting-drafts')), null);
  await unsent.fill('');
  const headings = page.locator('.waiting-row :is(h2, h3)');
  const fonts = await headings.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).font));
  assert.equal(fonts[0], fonts[1]);

  // The other draft keeps the old mark across navigation and live updates.
  assert.equal(await second.inputValue(), 'Old question draft');
  assert.equal(await mark.inputValue(), original);
  assert.equal(await page.locator(`textarea#answer-${other}`).getAttribute('rows'), '2');
  assert.equal(await page.locator('html').getAttribute('data-live-paused'), 'true');
  await page.evaluate(() => document.addEventListener('live:change', () => { window.waitingChanged = true; }));
  clock.advance(1000);
  update(agent(), 'card', other, { needs: 'Pick another size' });
  watcher.emit('change', { kinds: ['card'] });
  await page.waitForFunction(() => window.waitingChanged === true);
  assert.equal(await second.inputValue(), 'Old question draft');
  assert.equal(await mark.inputValue(), original);
  await Promise.all([page.waitForResponse((response) => response.url().endsWith(`/cards/${other}/answer`)),
    page.locator(`form[action="/cards/${other}/answer"] button`).click()]);
  await page.getByText('Sen yazarken kart değişti', { exact: false }).waitFor();
  assert.equal(await second.inputValue(), 'Old question draft');
  assert.equal(await second.getAttribute('aria-invalid'), 'true');
  assert.notEqual(await mark.inputValue(), original);
  // The browser logs the refused answer above as a failed load; nothing else may reach the console.
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /^Failed to load resource: .* status of 409 /u);

  // An answer whose request never reached the server comes back on the next visit.
  await second.fill('Lost on the way');
  await page.route('**/answer', (route) => route.abort('aborted'));
  await page.locator(`form[action="/cards/${other}/answer"] button`).click();
  await page.waitForFunction(() => sessionStorage.getItem('cairn-waiting-drafts') !== null);
  await page.goto(`${origin}/waiting`);
  assert.equal(await second.inputValue(), 'Lost on the way');
  // One that was saved, although its confirmation page never opened, does not.
  await second.fill('');
  await page.evaluate((id) => sessionStorage.setItem('cairn-waiting-drafts',
    JSON.stringify([{ id, text: 'Use  blue', mark: '', sent: true }])), card);
  await page.reload();
  await page.waitForFunction(() => sessionStorage.getItem('cairn-waiting-drafts') === null);
  assert.equal(await unsent.count(), 0);
  moveCard(agent(), other, { column: 'done' });
  await page.goto(origin + '/');
  await page.waitForFunction(() => document.querySelector('[data-away]')?.hidden);
  assert.equal(await waiting.count(), 0);
  assert.equal(await peeks.evaluate((node) => getComputedStyle(node).display), 'none');
  assert.equal(await peeks.boundingBox(), null);
  await page.evaluate(() => localStorage.removeItem('cairn-away'));
  await page.reload();
  await box.getByText('Bir sonraki gelişinde sen yokken olanları burada göreceksin.').waitFor();
  assert.equal(await waiting.count(), 0);
  assert.equal((await box.boundingBox()).width, (await peeks.boundingBox()).width);
});
