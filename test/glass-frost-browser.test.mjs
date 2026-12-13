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
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 11), instance = 'run-dddddddddddddddd';

// Real Chromium on the sample data: with glass on the boxes carry no backdrop-filter and show the frosted scene, the
// app bar keeps its live blur, glass off is opaque, and opening a tab still lands on the page without errors. Not run
// where there is no browser or loopback listener (it skips); the fps itself is measured by hand, not here.
test('Cam glass boxes draw the frosted scene, not a live backdrop blur; glass off stays opaque', async (t) => {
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
  const dataDir = join(tempDir(t), 'sample'), home = tempDir(t), clock = fixedClock('2026-11-06T12:00:00Z');
  cpSync(join(repo, 'sample-data'), dataDir, { recursive: true });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  const settings = createSettings({ key, port, open, openWrite });
  const { handler } = await import('../dist/app/server/entry.mjs');
  const writes = createWrites({ key, port, routes: settings.routes });
  server.on('request', createApp({ root: repo, handler,
    guard: createGuard({ port, key, instance, writable: writes.writable }), writes: writes.handle,
    api: createApi({ open, live: settings.liveUpdates, events: { handle(req, res) { res.writeHead(200,
      { 'Content-Type': 'text/event-stream' }); res.write('retry: 2000\n\n'); return true; } } }),
    locals: { settings, cairn: createRead({ open }) } }));
  const origin = `http://${siteHost(key)}:${port}`;

  const styleOf = (page, selector) => page.locator(selector).first().evaluate((node) => {
    const style = getComputedStyle(node);
    return { filter: style.backdropFilter, image: style.backgroundImage, attachment: style.backgroundAttachment };
  });
  for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme });
    cleanup(() => context.close());
    const page = await context.newPage(), errors = [];
    // Glass follows the system's less-transparency and more-contrast settings (theme-boot.js), and a CI machine may
    // have one on; this test is about the default, so it pins both to no preference.
    await (await context.newCDPSession(page)).send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-transparency', value: 'no-preference' },
      { name: 'prefers-contrast', value: 'no-preference' },
    ] });
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(loginUrl(port, key, instance));
    await page.waitForURL(`${origin}/`, { timeout: 10_000 });
    for (const [path, selector] of [['/', '.panel'], ['/board', '.board-column'], ['/research', '.research-list']]) {
      await page.goto(`${origin}${path}`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.glass), 'on');
      const box = await styleOf(page, selector);
      assert.equal(box.filter, 'none', `${colorScheme} ${path}: ${selector} has no backdrop-filter`);
      assert.match(box.image, new RegExp(`cam-${colorScheme}-frost\\.[\\w-]+\\.png`, 'u'),
        `${path}: frosted ${colorScheme} scene`);
      assert.match(box.attachment, /fixed/u, `${path}: the frost is fixed to the window`);
      assert.notEqual((await styleOf(page, '.app-tabs')).filter, 'none', 'the app bar keeps its live blur');
    }
    // Glass off: opaque surfaces, no frost, no blur.
    await page.evaluate(() => { localStorage.setItem('cairn-glass', 'off'); });
    await page.goto(`${origin}/`);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.glass), 'off');
    const plain = await styleOf(page, '.panel');
    assert.deepEqual([plain.filter, /frost/u.test(plain.image)], ['none', false]);
    await page.evaluate(() => { localStorage.removeItem('cairn-glass'); });
    // Opening a tab lands on the page and leaves no mark or error behind.
    await page.goto(`${origin}/`);
    await page.locator('.app-tabs a[href="/board"]').click();
    await page.waitForURL(`${origin}/board`);
    await page.waitForFunction(() => document.documentElement.dataset.pageNav === undefined);
    assert.deepEqual(errors, [], 'no CSP or other console errors');
  }
});
