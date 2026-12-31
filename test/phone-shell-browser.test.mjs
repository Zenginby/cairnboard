import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { useLanguage } from '../src/i18n/index.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 21), instance = 'run-abababababababab';

// The app bar and the floating buttons on a phone, in a real headless Chromium. Not run in the Codex sandbox: it
// needs a browser and a loopback listener.
async function boot(t) {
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
  const dataDir = join(tempDir(t), 'sample');
  cpSync(join(repo, 'sample-data'), dataDir, { recursive: true });
  const options = { dataDir, home: tempDir(t), env: {}, clock: fixedClock('2026-11-06T12:00:00Z') };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  useLanguage('tr');
  const settings = createSettings({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: settings.routes });
  const { handler } = await import('../dist/app/server/entry.mjs');
  server.on('request', createApp({ root: repo, handler, writes: writes.handle,
    guard: createGuard({ port, key, instance, writable: writes.writable }),
    api: createApi({ open, live: settings.liveUpdates, events: { handle(req, res) { res.writeHead(200,
      { 'Content-Type': 'text/event-stream' }); res.write('retry: 2000\n\n'); return true; } } }),
    locals: { settings, cairn: createRead({ open }) } }));
  const context = await browser.newContext({ hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  cleanup(() => context.close());
  const page = await context.newPage(), origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  const visit = async (width, height, path) => {
    await page.setViewportSize({ width, height });
    assert.equal((await page.goto(origin + path))?.status(), 200, `${path} answers 200`);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  };
  return { page, visit };
}

/** The visible controls of the app bar, left to right, and the page's sideways overflow. */
const bar = (page) => page.evaluate(() => {
  const box = (node) => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return { name: node.className || node.tagName, left, right, top, bottom };
  };
  const seen = (nodes) => [...nodes].filter((node) => node.getClientRects().length);
  return {
    height: document.querySelector('.app-shell').getBoundingClientRect().height,
    row: seen(document.querySelectorAll('.brand, .app-tabs, .shell-search, .shell-icon, .theme-toggle')).map(box)
      .sort((a, b) => a.left - b.left || a.top - b.top),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

function assertRow(row, width, where) {
  row.forEach((item, index) => {
    assert.ok(item.left >= 0 && item.right <= width, `${where}: ${item.name} stays on the screen`);
    const before = row[index - 1];
    if (before) assert.ok(before.right <= item.left, `${where}: ${before.name} ends before ${item.name}`);
  });
}

test('a phone held sideways gets a one-row bar and round floating buttons', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, visit } = env;
  for (const [width, height, path] of [[885, 340, '/'], [885, 340, '/board'], [667, 320, '/research'],
    [568, 300, '/'], [568, 300, '/board'], [568, 300, '/journal']]) {
    const where = `${path} at ${width}×${height}`;
    await visit(width, height, path);
    const { height: barHeight, row, overflow } = await bar(page);
    assert.ok(barHeight <= 60, `${where}: the bar is one row, not ${barHeight}px`);
    assert.equal(row.length, 8, `${where}: brand, tabs, search and five buttons`);
    assertRow(row, width, where);
    assert.equal(overflow, 0, `${where}: no sideways scroll`);
    const current = await page.evaluate(() => {
      const tabs = document.querySelector('.app-tabs').getBoundingClientRect();
      const tab = document.querySelector('.app-tabs [aria-current="page"]').getBoundingClientRect();
      return tab.left >= tabs.left && tab.right <= tabs.right;
    });
    assert.equal(current, true, `${where}: the current tab is in view`);
    const add = page.locator('.quick-fabs').getByRole('link');
    assert.deepEqual(await add.evaluateAll((nodes) => nodes.map((node) => node.textContent.trim())),
      ['Yeni kart', 'Hızlı not'], `${where}: the buttons keep their names`);
    for (const box of await add.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))) {
      assert.equal(box.width, box.height, `${where}: a round button`);
      assert.ok(height - box.bottom <= 16, `${where}: the button sits at the bottom edge`);
    }
  }
  // Without glass the tabs have no backdrop filter, so nothing but `position` makes them the tab's offset parent.
  await page.evaluate(() => localStorage.setItem('cairn-glass', 'off'));
  for (const path of ['/', '/projects']) {
    await visit(560, 300, path);
    const cut = await page.evaluate(() => {
      const tabs = document.querySelector('.app-tabs').getBoundingClientRect();
      const tab = document.querySelector('.app-tabs [aria-current="page"]').getBoundingClientRect();
      return Math.max(tabs.left - tab.left, tab.right - tabs.right, 0);
    });
    assert.equal(cut, 0, `${path} at 560×300 without glass: the current tab is whole`);
  }
  await page.evaluate(() => localStorage.removeItem('cairn-glass'));
  await visit(885, 340, '/board');
  await page.locator('[data-notify-toggle]').tap();
  const panel = await page.locator('[data-notify-panel][data-open="true"]').boundingBox();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 885 - 16 && panel.y >= 56 && panel.y + panel.height <= 340,
    `the notifications stay on the screen: ${JSON.stringify(panel)}`);
});

test('a phone held upright has the scene view button when it fits', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, visit } = env;
  for (const [width, buttons] of [[412, 5], [360, 5], [320, 4]]) {
    await visit(width, 740, '/');
    const { row, overflow } = await bar(page);
    const top = row.filter((item) => item.name !== 'app-tabs');
    assert.equal(top.length, buttons + 2, `${width}px: brand, search and ${buttons} buttons`);
    assertRow(top, width, `${width}px`);
    assert.equal(overflow, 0, `${width}px: no sideways scroll`);
    assert.equal(await page.getByRole('link', { name: 'Cairnboard', exact: true }).count(), 1,
      `${width}px: the mark keeps the app's name`);
  }
  await visit(412, 740, '/');
  await page.getByRole('button', { name: 'Yalnız manzara' }).tap();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.sceneView), 'scene');
  await page.locator('[data-scene-view-close]').tap();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.sceneView ?? null), null);
});

test('a page transition the browser gives up leaves no error and no mark behind', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, visit } = env;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await visit(412, 740, '/');
  const during = await page.evaluate(async () => {
    const aborted = () => Promise.reject(new DOMException('Page already revealed', 'InvalidStateError'));
    const event = new Event('pagereveal');
    event.viewTransition = { ready: aborted(), finished: aborted(), skipTransition() {} };
    dispatchEvent(event);
    const marked = 'pageNav' in document.documentElement.dataset;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { marked, after: 'pageNav' in document.documentElement.dataset };
  });
  assert.deepEqual(during, { marked: true, after: false });
  assert.deepEqual(errors, []);
});

test('the scene fits a phone: the lake, the mountains and the cairn are in view', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, visit } = env;
  // The near cairn in the 1280x960 picture; the ridge line is at row 355 and the lake ends at row 536.
  const cairn = { left: 920, right: 950, top: 495, bottom: 540 };
  for (const [width, height, scale] of [[412, 915, 1], [412, 780, 1], [360, 640, 1], [885, 340, 1], [568, 300, 1],
    [1440, 900, 2]]) {
    await visit(width, height, '/');
    const where = `${width}×${height}`;
    const stage = await page.locator('.scene-stage').evaluate((node) => node.getBoundingClientRect().toJSON());
    assert.equal(stage.width, 1280 * scale, `${where}: ${scale} screen pixels per scene pixel`);
    assert.ok(stage.left <= 0 && stage.top <= 0 && stage.right >= width && stage.bottom >= height,
      `${where}: the picture covers the window`);
    assert.ok(stage.top + 355 * scale > 0 && stage.top + 536 * scale < height, `${where}: mountains and lake in view`);
    assert.ok(stage.left + cairn.left * scale >= 0 && stage.left + cairn.right * scale <= width
      && stage.top + cairn.top * scale >= 0 && stage.top + cairn.bottom * scale <= height, `${where}: cairn in view`);
  }
});

test('a tab reached with the keyboard on a phone is shown whole', async (t) => {
  const env = await boot(t);
  if (!env) return;
  const { page, visit } = env;
  for (const path of ['/', '/board', '/journal']) {
    await visit(375, 900, path);
    const count = await page.locator('.app-tabs a').count();
    const overflows = await page.locator('.app-tabs').evaluate((row) => row.scrollWidth > row.clientWidth);
    assert.ok(overflows, `${path}: the tabs overflow`);
    await page.locator('.app-tabs a').first().focus();
    for (const key of ['Tab', 'Shift+Tab']) {
      let seen = 0;
      for (let step = 0; step < count - 1; step++) {
        await page.keyboard.press(key);
        const tab = await page.evaluate(() => {
          const link = document.activeElement.closest('.app-tabs a');
          if (!link) return null;
          const box = link.getBoundingClientRect(), row = link.parentElement.getBoundingClientRect();
          // The focus ring reaches up to 4px outside the tab, and the row clips at its border.
          const room = link.parentElement.clientLeft + 4 - 1;
          return { name: link.textContent.trim(),
            whole: box.left >= row.left + room && box.right <= row.right - room };
        });
        if (!tab) continue;
        seen++;
        assert.ok(tab.whole, `${path}, ${key}: ${tab.name} and its focus ring are not cut off`);
      }
      assert.equal(seen, count - 1, `${path}, ${key}: the tabs were reached`);
    }
  }
});
