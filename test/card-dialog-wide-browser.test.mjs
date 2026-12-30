import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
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
import { addCard } from '../core/card.mjs';
import { update } from '../core/entity.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 7), instance = 'run-dddddddddddddddd';

// #157: long Markdown in the card dialog. A wide table scrolls inside itself, and the dialog can be widened;
// the choice is remembered in this browser.
test('the card dialog widens on request, remembers it and scrolls a wide table inside the table', async (t) => {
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
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-12-18T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', actor: 'web:owner', ...options });
  const columns = Array.from({ length: 9 }, (_, n) => `Column ${n + 1}`);
  const table = [
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    `| ${columns.map((_, n) => `a long cell value number ${n + 1}`).join(' | ')} |`,
  ].join('\n');
  const id = addCard(openWrite(), { title: 'Weekly summary', needs: 'Which rooms?',
    choices: ['Kitchen', 'Hall', 'Office'], multiChoice: true },
    `Summary of the week.\n\n${table}\n`).entity.id;
  const plain = addCard(openWrite(), { title: 'Morning round', needs: 'When can we start?' }).entity.id;
  const lamp = addCard(openWrite(), { title: 'Choose a lamp', needs: 'Which lamp?', choices: ['Tall', 'Short'] },
    '## Acceptance\n\n- [ ] Measure the desk\n').entity.id;
  const shade = addCard(openWrite(), { title: 'Choose a shade', needs: 'Which shade?' }).entity.id;
  const fabric = addCard(openWrite(), { title: 'Choose fabric', needs: 'Which fabric?', choices: ['Linen'] }).entity.id;
  const rooms = addCard(openWrite(), { title: 'Paint the rooms', needs: 'Which ones?', choices: ['Kitchen', 'Hall'],
    multiChoice: true }).entity.id;
  const cord = addCard(openWrite(), { title: 'Choose a cord', needs: 'Which cord?' }).entity.id;
  const switchId = addCard(openWrite(), { title: 'Choose a switch', needs: 'Which switch?',
    choices: ['Round', 'Square'] }, '## Acceptance\n\n- [ ] Check the socket\n').entity.id;
  const bulb = addCard(openWrite(), { title: 'Choose a bulb', needs: 'Which bulb?',
    choices: ['Warm', 'Cool'] }).entity.id;
  const wood = addCard(openWrite(), { title: 'Choose wood', needs: 'Which wood?',
    choices: ['Oak', 'Pine'] }).entity.id;
  const paint = addCard(openWrite(), { title: 'Choose paint', needs: 'Which paint?',
    choices: ['Green', 'Blue'] }).entity.id;
  const cards = createCards({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: cards.routes, limit: 100 });
  const pool = createRenderPool();
  cleanup(() => pool.close());
  const { handler } = await import('../dist/app/server/entry.mjs');
  let stream, liveUpdates = true;
  server.on('request', createApp({ root: repo, handler,
    guard: createGuard({ key, port, instance, writable: writes.writable }), writes: writes.handle,
    api: createApi({ open, events: { handle(_req, res, path) {
      if (path === '/api/reconcile') { res.writeHead(204).end(); return true; }
      if (path !== '/api/events') return false;
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('retry: 2000\n\n');
      return true;
    } } }),
    locals: { cards, cairn: createRead({ open, render: pool.render }), settings: { liveUpdates: () => liveUpdates } },
  }));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`);
  await page.goto(`${origin}/board`);
  const dialog = page.locator('[data-card-dialog]');
  const toggle = dialog.locator('[data-card-dialog-wide]');
  const openCard = async () => {
    await page.locator(`[data-card-id="${id}"] a.board-card`).click();
    await dialog.locator('[data-card-panel-edit]').waitFor();
  };
  // Layout width: the opening animation scales the dialog, which getBoundingClientRect would include.
  const width = () => dialog.evaluate((element) => element.offsetWidth);

  await openCard();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  const narrow = await width();
  // The table scrolls inside itself; the dialog body never scrolls sideways.
  const overflow = () => dialog.evaluate((element) => {
    const body = element.querySelector('[data-card-dialog-body]');
    const grid = element.querySelector('.document-body table');
    return { table: grid.scrollWidth > grid.clientWidth, body: body.scrollWidth > body.clientWidth };
  });
  assert.deepEqual(await overflow(), { table: true, body: false });
  // Cells keep a readable width instead of squeezing every column to one word.
  assert.ok(await dialog.evaluate((element) => Math.min(...[...element.querySelectorAll('.document-body th')]
    .map((cell) => cell.offsetWidth))) >= 128);

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  // The dialog widens without moving focus away from the toggle.
  await page.waitForFunction((before) => document.querySelector('[data-card-dialog]').offsetWidth > before + 200,
    narrow);
  // The text column grows with it, so a wide table gets the extra room.
  assert.ok(await dialog.evaluate((element) => element.querySelector('.document').offsetWidth) > narrow);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-card-dialog-wide')), true);
  assert.equal((await overflow()).body, false);

  // The choice is remembered after a reload, and turning it off goes back to the narrow dialog.
  await dialog.locator('[data-card-dialog-close]').click();
  await page.reload();
  await openCard();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(await width() > narrow + 200);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction((before) => document.querySelector('[data-card-dialog]').offsetWidth === before,
    narrow);

  // On a narrow screen both widths are the same, so the toggle is not offered.
  await page.setViewportSize({ width: 560, height: 800 });
  assert.equal(await toggle.isVisible(), false);
  const form = dialog.locator('[data-answer-form]');
  const boxes = form.getByRole('checkbox');
  assert.equal(await boxes.count(), 3);
  await boxes.first().focus();
  await page.keyboard.press('Space');
  await boxes.nth(1).check();
  const answer = form.locator('textarea');
  assert.equal(await answer.inputValue(), '• Kitchen\n• Hall');
  await boxes.first().uncheck();
  assert.equal(await answer.inputValue(), '• Hall');
  await answer.fill('• Hall\nAfter lunch');
  await boxes.last().check();
  assert.equal(await answer.inputValue(), '• Hall\nAfter lunch\n• Office');
  assert.equal((await overflow()).body, false);
  await form.getByRole('button', { name: 'Cevabı gönder' }).click();
  await dialog.locator('.document-body').getByText(/Hall.*After lunch.*Office/u).waitFor({ timeout: 5000 });
  assert.equal(await form.count(), 0);
  assert.equal(await dialog.isVisible(), true);
  await dialog.getByText('Cevabın:', { exact: true }).waitFor();
  await dialog.locator('[data-card-dialog-close]').click();
  await page.locator(`[data-card-id="${plain}"] a.board-card`).click();
  const openPage = dialog.locator('.card-open-page');
  await openPage.waitFor({ timeout: 5000 });
  assert.equal(await openPage.getAttribute('href'), `/cards/${plain}`);
  assert.equal(await openPage.getAttribute('target'), '_blank');
  await form.locator('textarea').fill('Tomorrow morning');
  await form.getByRole('button', { name: 'Cevabı gönder' }).click();
  const saved = dialog.locator('.card-answer .waiting-answer-text');
  await saved.waitFor({ timeout: 5000 });
  assert.match(await saved.innerText(), /Tomorrow morning/u);
  assert.equal(await form.count(), 0);
  assert.equal(page.url(), `${origin}/board`);

  // The question changes while the owner writes: the refusal shows the new one and keeps the text, ready to send.
  await dialog.locator('[data-card-dialog-close]').click();
  await page.locator(`[data-card-id="${lamp}"] a.board-card`).click();
  await answer.fill('The tall one');
  update(openWrite(), 'card', lamp, { needs: 'Which lamp for the hall?', choices: ['Round', 'Square'] });
  const send = form.getByRole('button', { name: 'Cevabı gönder' });
  await send.click();
  await form.getByRole('button', { name: 'Round' }).waitFor({ timeout: 5000 });
  assert.equal(await answer.inputValue(), 'The tall one');
  assert.equal(await dialog.locator('[data-card-dialog-status]').isVisible(), true);

  // Sending one form of the card keeps what was typed in the others.
  const comment = dialog.locator('textarea[id$="card-comment"]');
  await comment.fill('Ask about the price');
  await dialog.getByRole('checkbox', { name: /Measure the desk/u }).click();
  await dialog.getByRole('checkbox', { name: /Measure the desk/u, checked: true }).waitFor({ timeout: 5000 });
  assert.equal(await answer.inputValue(), 'The tall one');
  assert.equal(await comment.inputValue(), 'Ask about the price');
  await send.click();
  await saved.waitFor({ timeout: 5000 });
  assert.match(await saved.innerText(), /The tall one/u);
  assert.equal(await comment.inputValue(), 'Ask about the price');

  // A comment also answers the question, so its box is gone: the unsent answer moves to the comment box.
  page.once('dialog', (prompt) => prompt.accept());
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator(`[data-card-id="${shade}"] a.board-card`).click();
  await answer.fill('White');
  await comment.fill('Seen it');
  await dialog.getByRole('button', { name: 'Yorumu ekle' }).click();
  await saved.waitFor({ timeout: 5000 });
  assert.equal(await comment.inputValue(), 'White');

  // A board suggestion opens a clean draft. A held Enter must not send it as focus moves to Send.
  await page.goto(`${origin}/board`);
  const switchCard = page.locator(`#card-${switchId}`);
  const suggestion = switchCard.getByRole('link', { name: 'Square' });
  await suggestion.focus();
  await page.keyboard.down('Enter');
  await send.waitFor();
  assert.equal(await answer.inputValue(), 'Square');
  assert.equal(await form.getByRole('button', { name: 'Square' }).getAttribute('aria-pressed'), 'true');
  const focusedSend = form.locator('button[type="submit"]:focus');
  await focusedSend.waitFor();
  const writesSeen = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/cards/${switchId}/answer`)) writesSeen.push(request);
  });
  // A held key stays blocked even after the time guard has expired.
  await page.waitForTimeout(650);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  assert.equal(writesSeen.length, 0);
  assert.equal(await answer.inputValue(), 'Square');
  const prompts = [];
  const dismiss = (prompt) => { prompts.push(prompt.message()); void prompt.dismiss(); };
  page.on('dialog', dismiss);
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });
  await switchCard.locator('a.card-answer-link:focus', { hasText: 'Square' }).waitFor();
  page.off('dialog', dismiss);
  assert.deepEqual(prompts, []);

  // A saved acceptance item keeps the suggestion as a clean default in the refreshed answer form.
  page.on('dialog', dismiss);
  await suggestion.click();
  await focusedSend.waitFor();
  await dialog.getByRole('checkbox', { name: /Check the socket/u }).click();
  await dialog.getByRole('checkbox', { name: /Check the socket/u, checked: true }).waitFor();
  assert.equal(await answer.inputValue(), 'Square');
  assert.equal(await answer.evaluate((field) => field.defaultValue), 'Square');
  assert.equal(await form.locator('[data-choice="Square"]').getAttribute('aria-pressed'), 'true');
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(prompts, []);

  // Posting a comment removes the answer form. The untouched suggestion must leave with it.
  await page.locator(`#card-${fabric}`).getByRole('link', { name: 'Linen' }).click();
  await focusedSend.waitFor();
  assert.equal(await answer.inputValue(), 'Linen');
  await comment.fill('Ask about delivery');
  await dialog.getByRole('button', { name: 'Yorumu ekle' }).click();
  await saved.filter({ hasText: 'Ask about delivery' }).waitFor();
  assert.equal(await form.count(), 0);
  assert.equal(await comment.inputValue(), '');
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });
  page.off('dialog', dismiss);
  assert.deepEqual(prompts, []);

  // An unchanged draft survives a real board redraw, and focus returns to the replacement answer link.
  const originalSuggestion = await suggestion.elementHandle();
  await suggestion.click();
  await focusedSend.waitFor();
  update(openWrite(), 'card', bulb, { title: 'Choose a reading bulb' });
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await page.locator(`#card-${bulb} h3`, { hasText: 'Choose a reading bulb' }).waitFor();
  assert.equal(await originalSuggestion.evaluate((link) => link.isConnected), false);
  assert.equal(await answer.inputValue(), 'Square');
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });
  await switchCard.locator('a.card-answer-link:focus', { hasText: 'Square' }).waitFor();
  assert.equal(writesSeen.length, 0);

  // An old board link must never prefill the text that has taken its number in the stored suggestions.
  const woodCard = page.locator(`#card-${wood}`);
  const oak = woodCard.getByRole('link', { name: 'Oak' });
  update(openWrite(), 'card', wood, { choices: ['Pine', 'Oak'] });
  await oak.click();
  await form.getByRole('button', { name: 'Pine' }).waitFor();
  assert.equal(await answer.inputValue(), '');
  assert.equal(await form.locator('[aria-pressed="true"]').count(), 0);
  await dialog.locator('[data-card-panel-edit]:focus').waitFor();
  await dialog.locator('[data-card-dialog-close]').click();
  await dialog.waitFor({ state: 'hidden' });

  // Use a controlled browser clock for two presses exactly 200 ms apart, even with a slow panel fetch.
  const now = new Date('2026-12-18T12:00:00Z');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now.getTime() + 1000);
  await page.goto(`${origin}/board`);
  await suggestion.click();
  await focusedSend.waitFor();
  await page.clock.runFor(200);
  await send.click();
  assert.equal(await send.isEnabled(), true);
  assert.equal(await writesSeen.length, 0);
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await answer.inputValue(), 'Square');
  // A quick press on the backdrop also leaves the reading view open.
  await page.mouse.click(1, 1);
  assert.equal(await dialog.isVisible(), true);
  await send.focus();
  await page.keyboard.press('Enter');
  assert.equal(await send.isEnabled(), true);
  assert.equal(await writesSeen.length, 0);
  await page.clock.runFor(450);
  await page.keyboard.press('Enter');
  await saved.waitFor();
  assert.match(await saved.innerText(), /Square/u);
  assert.equal(writesSeen.length, 1);
  assert.equal(await form.count(), 0);
  await page.clock.resume();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await switchCard.locator('.card-ask').waitFor({ state: 'detached' });
  await dialog.locator('[data-card-dialog-close]').click();
  await switchCard.locator('a.board-card:focus').waitFor();

  // A live answer hides its card under Needs you. Focus must land on the board's main region on close.
  await page.locator('[data-board-toolbar] [data-filter-needs]').click();
  const paintCard = page.locator(`#card-${paint}`);
  await paintCard.getByRole('link', { name: 'Blue' }).click();
  await focusedSend.waitFor();
  await page.waitForTimeout(650);
  await send.click();
  await saved.waitFor();
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await page.locator(`#card-${paint}[hidden]`).waitFor({ state: 'attached' });
  assert.equal(await paintCard.locator('a.board-card').evaluate((link) => link.checkVisibility()), false);
  await dialog.locator('[data-card-dialog-close]').click();
  await page.locator('main:focus').waitFor();

  // On the card's own page a second click cannot send the answer again while the first is on its way.
  await page.goto(`${origin}/cards/${cord}`);
  // The write itself is held back here, so the page stays and its button can be read.
  await page.evaluate(() => {
    window.sent = 0;
    window.addEventListener('submit', (event) => { window.sent += 1; event.preventDefault(); });
  });
  const own = page.locator('.card-answer [data-answer-form]');
  await own.locator('textarea').fill('White', { timeout: 5000 });
  await own.locator('button[type="submit"]').click();
  assert.equal(await own.locator('button[type="submit"]').isDisabled(), true);
  assert.equal(await page.evaluate(() => window.sent), 1);

  // Without scripts a choice cannot fill the answer, so it is only shown as text to read.
  const storageState = await context.storageState();
  const plainContext = await browser.newContext({ javaScriptEnabled: false, storageState });
  cleanup(() => plainContext.close());
  const plainPage = await plainContext.newPage();
  await plainPage.goto(`${origin}/cards/${rooms}`);
  const choices = plainPage.locator('.card-answer .waiting-multiple');
  assert.equal(await choices.getByText('Kitchen').isVisible(), true);
  assert.equal(await choices.locator('input').first().isVisible(), false);
  await plainPage.goto(`${origin}/board`);
  await plainPage.locator(`#card-${bulb}`).getByRole('link', { name: 'Cool' }).click();
  assert.equal(plainPage.url(), `${origin}/cards/${bulb}?answer=2`);
  const nativeAnswer = plainPage.locator('.card-answer [data-answer-form]');
  assert.equal(await nativeAnswer.locator('textarea').inputValue(), 'Cool');
  assert.equal(await nativeAnswer.locator('[data-choice="Cool"]').getAttribute('aria-pressed'), 'true');

  // With live updates switched off, closing reloads the board and restores focus to the remaining title link.
  liveUpdates = false;
  await page.bringToFront();
  await page.goto(`${origin}/board`);
  const bulbCard = page.locator(`#card-${bulb}`);
  await bulbCard.getByRole('link', { name: 'Warm' }).click();
  await focusedSend.waitFor();
  await page.waitForTimeout(650);
  await send.click();
  await saved.waitFor();
  await dialog.locator('[data-card-dialog-close]').click();
  await bulbCard.locator('.card-ask').waitFor({ state: 'detached' });
  await bulbCard.locator('a.board-card:focus').waitFor();
  assert.deepEqual(errors, []);
});
