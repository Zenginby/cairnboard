import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addCard } from '../core/card.mjs';
import { openContext } from '../core/context.mjs';
import { createApi } from '../server/api.mjs';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { createSettings } from '../server/settings.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { appBuildSkip, liveCleanup, integrationUnavailable } from './support/live.mjs';
import { launchLiveChromium } from './support/live-browser.mjs';

test('tips and warnings in the notification panel at 390 px', { skip: appBuildSkip() }, async (t) => {
  const cleanup = liveCleanup(t);
  let launch;
  try {
    launch = await launchLiveChromium();
  } catch (error) {
    if (!error.message.includes('Permission denied')) throw error;
    return integrationUnavailable(t, 'Chromium launch unavailable: permission denied.');
  }
  const { browser, unavailable } = launch;
  if (!browser) return integrationUnavailable(t, unavailable);
  cleanup(() => browser.close());
  const server = createServer();
  cleanup(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    return integrationUnavailable(t, 'Loopback listen unavailable.');
  }
  useLanguage('en');
  const dataDir = tempDir(t), home = tempDir(t);
  seedDataDir(dataDir, { home, register: false });
  const open = () => openContext({ mode: 'read', dataDir, home, env: {} });
  const openWrite = () => openContext({ mode: 'write', dataDir, home, env: {}, actor: 'web:owner' });
  for (let i = 0; i < 5; i += 1) addCard(openWrite(), { title: `Garden task ${i + 1}` });
  const { port } = server.address();
  const key = Buffer.alloc(32, 16), instance = 'run-' + 'a'.repeat(16);
  const origin = `http://${siteHost(key)}:${port}`;
  const { handler } = await import('../dist/app/server/entry.mjs');
  const settings = { ...createSettings({ port, key, open, openWrite, home }), liveUpdates: () => false };
  server.on('request', createApp({
    root: fileURLToPath(new URL('..', import.meta.url)),
    handler, guard: createGuard({ port, key, instance }),
    api: createApi({ open, live: settings.liveUpdates }),
    locals: { cairn: createRead({ open }), settings },
  }));

  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  cleanup(() => context.close());
  await context.addInitScript(() => {
    localStorage.setItem('cairn-browser-notifications', 'on');
    window.__sent = [];
    window.Notification = class {
      static permission = 'granted';
      constructor(title) { window.__sent.push(title); }
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`);
  await page.clock.setFixedTime(new Date('2026-11-20T12:00:00'));
  const toggle = page.locator('[data-notify-toggle]');
  const badge = page.locator('[data-notify-badge]');
  const panel = page.locator('[data-notify-panel]');
  const tips = panel.getByRole('region', { name: 'Tips', includeHidden: true });
  const close = panel.getByRole('button', { name: 'Close notifications' });
  const openPanel = async () => {
    await toggle.focus();
    await page.keyboard.press('Enter');
    await panel.waitFor({ state: 'visible' });
  };

  await page.waitForFunction(() => document.querySelector('[data-notify-source="tips"] button'));
  assert.equal(await badge.isHidden(), true);
  await openPanel();
  const dismiss = tips.getByRole('button', { name: 'Dismiss Choose an agents project' });
  await dismiss.waitFor();
  assert.equal(await dismiss.locator('xpath=ancestor::a').count(), 0);
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390);
  // The close button, the selected tab, the tip link, then the dismiss button.
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.activeElement.matches('[data-notify-close]'));
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.activeElement.matches('[data-notify-tab="cards"]'));
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.activeElement.matches('[data-notify-source="tips"] a'));
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.activeElement.matches('[data-notify-source="tips"] button'));
  await page.keyboard.press('Enter');
  await tips.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.matches('[data-notify-close]'));
  await close.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  await openPanel();
  await panel.getByText('Nothing waits for you', { exact: false }).waitFor();
  await page.clock.setFixedTime(new Date('2026-11-21T12:00:00'));
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('live:change')));
  await tips.getByRole('button', { name: 'Dismiss Add acceptance items' }).waitFor();

  // Settings changes in a second tab update the open panel through the storage event.
  const settingsPage = await context.newPage();
  await settingsPage.goto(`${origin}/settings`);
  const showTips = settingsPage.getByRole('radiogroup', { name: 'Show tips' }).first();
  await showTips.getByRole('radio', { name: 'Off' }).check();
  await tips.waitFor({ state: 'hidden' });
  await showTips.getByRole('radio', { name: 'On' }).check();
  await tips.getByRole('button', { name: 'Dismiss Add acceptance items' }).waitFor();
  await settingsPage.close();
  const refresh = () => page.evaluate(() => document.dispatchEvent(new CustomEvent('live:change')));
  const putWarnings = (column) => {
    for (let i = 1; i <= 4; i += 1) {
      writeFileSync(join(dataDir, `cards/repair-${i}.md`), [
        '---', `id: c-00000${i}`, `title: Repair ${i}`, `column: ${column}`, `position: b${i}`,
        'assignee: worker', 'lease: 2026-11-18T12:00:00Z', 'updated: 2026-11-18T12:00:00Z', '---', '',
      ].join('\n'));
    }
  };
  await close.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  putWarnings('doing');
  await refresh();
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '4');
  await openPanel();
  // The panel opens on the only tab with something new and lists every warning.
  const warnings = panel.getByRole('tabpanel', { name: 'Warnings' });
  await warnings.waitFor();
  assert.equal(await warnings.getByRole('link').count(), 4);
  assert.equal(await warnings.getByRole('link').first().getAttribute('href'), '/cards/c-000001');
  assert.equal(await tips.isHidden(), true);
  await close.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await openPanel();
  await panel.getByRole('tab', { name: 'Warnings' }).click();
  const clear = panel.getByRole('button', { name: 'Clear read' });
  await clear.click();
  await panel.getByText('Nothing new.', { exact: true }).waitFor();
  assert.equal(await tips.isHidden(), true);
  await panel.getByRole('tab', { name: 'Cards' }).click();
  assert.equal(await tips.isHidden(), true);
  putWarnings('backlog');
  await refresh();
  await tips.getByRole('button', { name: 'Dismiss Add acceptance items' }).waitFor();
  await close.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  putWarnings('doing');
  await refresh();
  await page.waitForFunction(() => document.querySelector('[data-notify-badge]').textContent === '4');
  assert.deepEqual(await page.evaluate(() => window.__sent), []);
  assert.deepEqual(errors, []);
});
