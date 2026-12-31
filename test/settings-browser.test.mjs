import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { packageVersion } from '../core/agent.mjs';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard } from '../server/guard.mjs';
import { createSettings } from '../server/settings.mjs';
import { createUpdates } from '../server/updates.mjs';
import { BEFORE_UPDATE, createBackup, snapshotName } from '../core/backup.mjs';
import { readUpdate, writeUpdate } from '../core/updates.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { initDataDir } from '../core/roots.mjs';
import { loadConfig } from '../core/config.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 7), instance = 'run-aaaaaaaaaaaaaaaa';
const releaseLines = {
  en: ['Read <b> as text.', 'a'.repeat(100)],
  tr: ['<b> ifadesini metin olarak oku.', 'b'.repeat(100)],
};

// A real headless Chromium (CAIRN_BROWSER_PATH, or the downloaded one) against the real built pages, clicking the real
// buttons. Not run in the Codex sandbox: it needs a browser and a loopback listener.
test('Settings dialog, page tabs and no-script fallback save settings and stay accessible', async (t) => {
  const cleanup = liveCleanup(t);
  // The language steps at the end switch this process to English; later runs of this file start in Turkish again.
  cleanup(() => { process.env.CAIRN_LANGUAGE = 'tr'; });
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
  const globalRoot = join(home, 'node_modules'), root = join(globalRoot, 'cairnboard');
  const notesDir = join(root, 'release-notes');
  mkdirSync(notesDir, { recursive: true });
  writeFileSync(join(notesDir, `${packageVersion}.json`), JSON.stringify(releaseLines));
  writeFileSync(join(notesDir, '0.10.0.json'),
    JSON.stringify({ en: ['Earlier change.'], tr: ['Önceki değişiklik.'] }));
  writeUpdate(home, 'version', { running: '0.9.0' });
  let backupBlocked = true;
  let registryVersion = packageVersion;
  const updates = createUpdates({ dir: home, root, npm: { cli: 'npm-cli.js', globalRoot: () => globalRoot },
    fetch: async () => Response.json({ version: registryVersion }),
    backup(ctx, options) {
      if (backupBlocked) throw Object.assign(new Error('Backup folder is read-only'), { code: 'EROFS' });
      return createBackup(ctx, options);
    },
    shutdown() {
      const { snapshot } = readUpdate(home, 'request', { consume: true });
      writeUpdate(home, 'result', { ok: true, postUpdate: 'skills refreshed', snapshot });
    } });
  updates.recordVersion();
  const settings = createSettings({ key, port, open, openWrite, home, updates });
  const { handler } = await import('../dist/app/server/entry.mjs');
  const empty = { data: { pinned: [], recentNotes: [], openCards: [], projects: [], featuredProject: null,
    journal: null }, warnings: [] };
  // The server's write table, as in server/start.mjs: the baseline guard alone does not know the language path.
  const { writable } = createWrites({ key, port, routes: settings.routes });
  const app = createApp({ root: repo, handler, guard: createGuard({ port, key, instance, writable }),
    writes: settings.handle,
    api: createApi({ open, live: settings.liveUpdates, updates, events: { handle(req, res, path) {
      if (path === '/api/reconcile') {
        res.writeHead(204);
        res.end();
        return true;
      }
      if (path !== '/api/events') return false;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('retry: 2000\n\n');
      return true;
    } } }),
    locals: { settings, cairn: { home: async () => empty } } });
  server.on('request', app);

  const context = await browser.newContext();
  cleanup(() => context.close());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = `http://${siteHost(key)}:${port}`;
  const installPath = '/settings/updates/install';
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (message.location().url === `${origin}${installPath}` && /status of 503/u.test(message.text())) return;
    errors.push(message.text());
  });
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  assert.equal(await page.locator('script[src*="live-updates"]').count(), 1, 'live updates load while on');

  const gear = page.locator('[data-settings-open]');
  const dot = gear.locator('[data-settings-update-dot]');
  const dialog = page.getByRole('dialog', { name: 'Ayarlar', exact: true });
  const axeSource = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  assert.equal(page.url(), `${origin}/`, 'opening Settings keeps Home in the address bar');
  assert.equal(await dialog.locator('.settings-row').count(), 7, 'four features, two extensions and the update check');
  assert.equal(await page.locator('main .settings-nav').count(), 0, 'Home has no section list of its own');
  // The window shows the page's sections as vertical tabs, General first.
  const dialogTabs = dialog.getByRole('tablist', { name: 'Ayar bölümleri' });
  const dialogTab = (name) => dialogTabs.getByRole('tab', { name, exact: true });
  assert.equal(await dialogTabs.getAttribute('aria-orientation'), 'vertical');
  assert.equal(await dialogTabs.getByRole('tab').count(), 6);
  assert.equal(await dialogTab('Genel').getAttribute('aria-selected'), 'true');
  assert.equal(await dialog.getByRole('tabpanel').count(), 1, 'one section shows at a time');
  assert.equal(await dialog.getByRole('heading', { name: 'Özellikler', exact: true }).count(), 0);
  const [tabsBox, panelBox] = await Promise.all([dialogTabs.boundingBox(),
    dialog.getByRole('tabpanel').boundingBox()]);
  assert.ok(tabsBox.x + tabsBox.width <= panelBox.x, 'the tab list sits beside the open section');
  await dialogTab('Genel').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await dialogTab('Pano').evaluate((element) => element === document.activeElement), true);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await dialog.getByRole('heading', { name: 'Güncellemeler', exact: true }).count(), 1);
  assert.equal(page.url(), `${origin}/`, 'picking a tab in the window keeps Home in the address bar');
  const windowHeight = () => dialog.evaluate((element) => element.offsetHeight);
  const height = await windowHeight();
  for (const name of ['Genel', 'Pano', 'Ajanlar', 'Wiki', 'Özellikler', 'Güncellemeler']) {
    await dialogTab(name).click();
    assert.equal(await windowHeight(), height, `the window keeps its height for ${name}`);
  }
  await dialogTab('Özellikler').click();
  assert.equal(await dialog.getByRole('switch', { checked: true }).count(), 4);

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await dialogTabs.isVisible(), width > 800, `the tab list shows at ${width}px`);
    assert.equal(await dialog.getByLabel('Ayarlar bölümü').isVisible(), width <= 800,
      `the section picker shows at ${width}px`);
    assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true,
      `the dialog fits at ${width}px`);
    assert.equal(await dialog.locator('[data-settings-body]').evaluate((element) =>
      element.scrollWidth <= element.clientWidth), true, `the body fits at ${width}px`);
    assert.deepEqual(errors, [], 'no app console errors before axe injects its own styles');
    // axe may insert styles that the production CSP refuses; only app errors are checked above and after this scan.
    await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true })
      .filter((animation) => animation.effect.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {}))));
    await page.evaluate(axeSource);
    const violations = await page.evaluate(async () => {
      const result = await window.axe.run(document.querySelector('[data-settings-dialog]'),
        { resultTypes: ['violations'] });
      return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }));
    });
    assert.deepEqual(violations, [], `axe clean inside Settings at ${width}px`);
    errors.length = 0;
  }

  // The glass choice is per browser and applies at once; Follow system reads reduced transparency and contrast.
  await page.setViewportSize({ width: 1280, height: 900 });
  await dialogTab('Genel').click();
  assert.equal(await dialog.locator('[data-glass-choice]').count(), 1, 'the window keeps one set of its own controls');
  assert.equal(await dialog.locator('[data-glass-choice]').isVisible(), true, 'the glass choice shows with script');
  const glass = () => page.evaluate(() =>
    [document.documentElement.dataset.glass, localStorage.getItem('cairn-glass')]);
  const glassGroup = dialog.getByRole('radiogroup', { name: 'Cam efekti', exact: true });
  await glassGroup.getByRole('radio', { name: 'Kapalı', exact: true }).check();
  assert.deepEqual(await glass(), ['off', 'off']);
  await glassGroup.getByRole('radio', { name: 'Açık', exact: true }).check();
  assert.deepEqual(await glass(), ['on', 'on']);
  await glassGroup.getByRole('radio', { name: 'Sisteme uy', exact: true }).check();
  const system = await page.evaluate(() =>
    (matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches ? 'off' : 'on'));
  assert.deepEqual(await glass(), [system, null]);

  // Background motion is the same kind of choice; the scene's clouds drift only while it resolves to on.
  const sceneMotion = () => page.evaluate(() => [document.documentElement.dataset.sceneMotion,
    localStorage.getItem('cairn-scene-motion'),
    getComputedStyle(document.querySelector('.scene-clouds-far')).animationName,
    getComputedStyle(document.querySelector('.scene-water')).animationName]);
  const motionGroup = dialog.getByRole('radiogroup', { name: 'Arka plan hareketi', exact: true });
  assert.deepEqual(await sceneMotion(), ['on', null, 'scene-drift', 'scene-frames'], 'follows the system at first');
  await motionGroup.getByRole('radio', { name: 'Kapalı', exact: true }).check();
  assert.deepEqual(await sceneMotion(), ['off', 'off', 'none', 'none']);
  assert.deepEqual(await glass(), [system, null], 'the glass choice is untouched');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await motionGroup.getByRole('radio', { name: 'Sisteme uy', exact: true }).check();
  assert.deepEqual(await sceneMotion(), ['off', null, 'none', 'none'], 'Follow system reads reduced motion');
  assert.equal(await dialog.locator('[data-scene-motion-system-note]').isVisible(), true);
  await motionGroup.getByRole('radio', { name: 'Açık', exact: true }).check();
  assert.deepEqual(await sceneMotion(), ['on', 'on', 'scene-drift', 'scene-frames']);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await motionGroup.getByRole('radio', { name: 'Sisteme uy', exact: true }).check();
  assert.deepEqual(await sceneMotion(), ['on', null, 'scene-drift', 'scene-frames']);

  // The other tab changes the stored setting, and both the scene and its controls follow here.
  const otherTab = await context.newPage();
  await otherTab.goto(origin + '/settings');
  await otherTab.locator('main input[data-scene-motion-value][value="off"]').check();
  await page.bringToFront();
  await page.waitForFunction(() => document.documentElement.dataset.sceneMotion === 'off');
  assert.equal(await motionGroup.getByRole('radio', { name: 'Kapalı', exact: true }).isChecked(), true);
  await otherTab.bringToFront();
  await otherTab.locator('main input[data-scene-motion-value][value="system"]').check();
  await page.bringToFront();
  await page.waitForFunction(() => document.documentElement.dataset.sceneMotion === 'on');
  assert.equal(await motionGroup.getByRole('radio', { name: 'Sisteme uy', exact: true }).isChecked(), true);
  await otherTab.close();
  await page.bringToFront();

  const writeRequest = page.waitForRequest((request) => request.method() === 'POST'
    && request.url() === `${origin}/settings/feature`);
  await dialogTab('Özellikler').click();
  await dialog.getByRole('switch', { name: 'Canlı güncelleme: Kapat' }).click();
  const request = await writeRequest;
  const headers = await request.allHeaders();
  assert.equal(headers.origin, origin, 'the no-referrer shell still sends the real Origin');
  assert.equal(headers['sec-fetch-site'], 'same-origin');
  assert.match(headers['content-type'], /^application\/x-www-form-urlencoded/u);
  await dialog.getByRole('switch', { name: 'Canlı güncelleme: Aç', checked: false }).waitFor();
  assert.equal(await dialogTab('Özellikler').getAttribute('aria-selected'), 'true', 'a save keeps its tab open');
  assert.match(await dialog.getByRole('tabpanel').getByRole('status').innerText(), /Kaydedildi/u,
    'the saved notice shows inside its section');
  assert.equal(page.url(), `${origin}/`, 'saving inside Settings keeps Home in the address bar');
  assert.equal(loadConfig(dataDir).features.liveUpdates, false, 'the write reached the data directory');
  assert.equal(await page.locator('script[src*="live-updates"]').count(), 1, 'the shell waits until close to reload');
  const reload = page.waitForEvent('load');
  await dialog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await reload;
  assert.equal(page.url(), `${origin}/`);
  assert.equal(await page.locator('script[src*="live-updates"]').count(), 0, 'closing reloads the changed shell');
  assert.equal(await page.evaluate(async () => (await fetch('/api/events')).status), 404);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload');

  // Without a write, Escape and a backdrop click only close and return focus to the gear.
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await gear.evaluate((element) => element === document.activeElement), true);
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  await page.mouse.click(1, 1);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await gear.evaluate((element) => element === document.activeElement), true);

  // While the sections load, the window already shows its tabbed layout; a tab picked then opens when they arrive.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/settings', async (route) => { await held; await route.continue(); });
  let loadingWidth, loadingHeight;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gear.click();
    // The stand-in list is hidden from assistive technology, so it is found by its markup, not its role.
    const standIn = dialog.locator('.settings-nav[aria-hidden="true"]');
    const standInTab = (name) => standIn.locator('a', { hasText: name });
    await standIn.waitFor();
    assert.equal(await dot.isHidden(), true, 'the ordinary opener has no available update');
    assert.equal(await dialog.locator('[data-settings-panel]').count(), 0, 'the sections are still loading');
    assert.equal(await standInTab('Genel').getAttribute('aria-selected'), 'true');
    assert.equal(await standIn.locator('a[tabindex="0"]').count(), 0, 'the stand-in takes no keyboard focus');
    assert.equal(await dialog.locator('[data-glass-choice]').isVisible(), true);
    assert.equal(await dialog.locator('[data-settings-skeleton]').isVisible(), false);
    // offsetWidth ignores the opening scale transition.
    loadingWidth = await dialog.evaluate((element) => element.offsetWidth);
    loadingHeight = await dialog.evaluate((element) => element.offsetHeight);
    await standInTab('Pano').click();
    assert.equal(await dialog.locator('[data-glass-choice]').isVisible(), false);
    assert.equal(await dialog.locator('[data-settings-skeleton]').isVisible(), true);
    assert.equal(page.url(), `${origin}/`, 'a tab picked while loading keeps Home in the address bar');
  } finally {
    // A failed check above must not leave the read held until the test times out.
    release();
  }
  await dialog.locator('[data-settings-panel]').waitFor();
  assert.equal(await dialogTab('Pano').getAttribute('aria-selected'), 'true', 'the tab picked while loading opens');
  assert.equal(await windowHeight(), loadingHeight, 'the window has its height while it loads');
  assert.equal(await dialog.evaluate((element) => element.offsetWidth), loadingWidth,
    'the window keeps its width when the sections arrive');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.unroute('**/settings');

  // A malformed read offers the fallback page without changing Home's URL.
  await page.route('**/settings', (route) => route.fulfill({ status: 200, contentType: 'text/html',
    body: '<main>Panel missing</main>' }));
  await gear.click();
  await dialog.getByRole('link', { name: 'Ayarları aç' }).waitFor();
  assert.match(await dialog.getByRole('status').innerText(), /Ayarlar yüklenemedi/u);
  assert.equal(await dialog.locator('.settings-nav').count(), 0, 'a failed read shows no section list');
  assert.equal(page.url(), `${origin}/`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.unroute('**/settings');

  // Even two synchronous submissions send only one POST; a bad answer never triggers a native retry.
  let writes = 0;
  await page.route('**/settings/feature', (route) => {
    writes++;
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<main>Panel missing</main>' });
  });
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  await dialog.locator('form[action="/settings/feature"]').first()
    .evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
  await dialog.getByRole('link', { name: 'Ayarları aç' }).waitFor();
  assert.equal(writes, 1);
  assert.equal(page.url(), `${origin}/`);
  assert.equal(loadConfig(dataDir).features.liveUpdates, false, 'the failed write changed no stored feature');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.unroute('**/settings/feature');

  // Restore live updates through the page's native form.
  await page.goto(`${origin}/settings#settings-features`);
  await page.getByRole('switch', { name: 'Canlı güncelleme: Aç' }).click();
  await page.waitForURL(`${origin}/settings?saved=liveUpdates`);
  assert.match(await page.getByRole('status').first().innerText(), /Kaydedildi: Canlı güncelleme/u);
  assert.equal(await page.getByRole('switch', { name: 'Canlı güncelleme: Kapat' }).count(), 1,
    'the page shows the new state');
  assert.equal(loadConfig(dataDir).features.liveUpdates, true);

  await page.goto(`${origin}/`);
  assert.equal(await page.locator('script[src*="live-updates"]').count(), 1, 'fallback restored live updates');

  await page.goto(`${origin}/settings#settings-features`);
  await page.getByRole('switch', { name: 'Değişiklik izi: Kapat' }).click();
  await page.waitForURL(`${origin}/settings?saved=changeTrail`);
  assert.equal(await page.getByRole('switch', { name: 'Ne değişti: Kapat' }).isDisabled(), true,
    'content needs the trail');

  await page.goto(`${origin}/settings#settings-danger`);
  await page.getByRole('button', { name: 'Depoyu temizle' }).click();
  assert.match(await page.locator('body').innerText(), /onay kutusunu işaretle/u,
    'an unticked box is refused with a message');

  // The page uses one panel at both widths, with a tab list on desktop and a native select on mobile.
  const axeScan = async () => {
    // A panel fades in after a tab change; scanning mid-fade reports false contrast failures.
    await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'
      || animation.effect?.getComputedTiming().iterations === Infinity));
    await page.evaluate(axeSource);
    return page.evaluate(async () => {
      const result = await window.axe.run(document.querySelector('main'), { resultTypes: ['violations'] });
      return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }));
    });
  };
  const panels = page.getByRole('tabpanel');
  const tabList = page.getByRole('tablist', { name: 'Ayar bölümleri' });
  const tab = (name) => tabList.getByRole('tab', { name, exact: true });
  const picker = page.getByLabel('Ayarlar bölümü', { exact: true });
  const assertPanel = async (id) => {
    const panelId = `${id}-panel`;
    await page.locator(`#${panelId}[role="tabpanel"]:visible`).waitFor();
    assert.deepEqual(await panels.evaluateAll((elements) => elements.map((element) => element.id)), [panelId]);
    assert.equal(await page.getByRole('heading', { level: 1, name: 'Ayarlar' }).isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth
      <= document.documentElement.clientWidth), true, 'no horizontal page overflow');
  };
  const assertAtTop = async () => assert.equal(await page.evaluate(() => scrollY), 0, 'heading stays in view');
  const assertNoPanelFocusRing = async () => {
    const [outline, focusBorder] = await panels.evaluate((panel) => {
      const { outlineStyle, borderTopStyle, borderTopColor } = getComputedStyle(panel);
      const selectedTab = document.getElementById(panel.getAttribute('aria-labelledby'));
      const focusColor = getComputedStyle(selectedTab).borderTopColor;
      return [outlineStyle, borderTopStyle !== 'none' && borderTopColor === focusColor];
    });
    assert.equal(outline, 'none', 'the panel has no focus outline');
    assert.equal(focusBorder, false, 'the panel has no focus-colored border');
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${origin}/settings#settings-board`);
  await assertPanel('settings-board');
  await assertAtTop();
  await assertNoPanelFocusRing();
  await panels.getByRole('heading', { level: 2 }).click();
  await assertNoPanelFocusRing();
  await tab('Pano').focus();
  await page.keyboard.press('Tab');
  assert.equal(await panels.evaluate((panel) => panel.matches(':focus-visible')), true);
  assert.equal(await panels.evaluate((panel) => getComputedStyle(panel).outlineStyle), 'solid');

  await page.goto(`${origin}/settings`);
  await assertPanel('settings-general');
  assert.equal(await tabList.getAttribute('aria-orientation'), 'vertical');
  assert.equal(await picker.isVisible(), false);
  assert.ok((await tabList.boundingBox()).x < (await panels.boundingBox()).x);
  const beforeClick = await page.evaluate(() => [scrollY, history.length]);
  await tab('Pano').click();
  assert.equal(page.url(), `${origin}/settings#settings-board`);
  assert.deepEqual(await page.evaluate(() => [scrollY, history.length]), beforeClick);
  await assertPanel('settings-board');

  await page.getByRole('link', { name: 'İçeriğe geç' }).focus();
  await Promise.all([
    page.evaluate(() => new Promise((resolve) => addEventListener('hashchange', () => resolve(), { once: true }))),
    page.keyboard.press('Enter'),
  ]);
  assert.equal(new URL(page.url()).hash, '#main');
  await assertPanel('settings-board');
  assert.equal(await page.locator('#main').evaluate((main) => document.activeElement === main), true);
  await tab('Pano').focus();

  await page.keyboard.press('Control+ArrowDown');
  assert.equal(await tab('Pano').evaluate((element) => document.activeElement === element), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await tab('Ajanlar').getAttribute('tabindex'), '0');
  assert.equal(await tab('Pano').getAttribute('tabindex'), '-1');
  assert.equal(await tab('Pano').getAttribute('aria-selected'), 'true', 'moving focus keeps the current panel');
  await page.keyboard.press('Tab');
  assert.equal(await panels.evaluate((panel) => document.activeElement === panel), true);
  assert.equal(await tab('Pano').getAttribute('tabindex'), '0', 'leaving the list restores the selected tab stop');
  assert.equal(await tab('Ajanlar').getAttribute('tabindex'), '-1');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await tab('Pano').evaluate((element) => document.activeElement === element), true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await assertPanel('settings-agents');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  assert.equal(await tab('Güncellemeler').evaluate((element) => element === document.activeElement), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await tab('Genel').evaluate((element) => element === document.activeElement), true);
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await assertPanel('settings-updates');
  assert.equal(new URL(page.url()).hash, '#settings-updates');
  // A link to a row, such as one from before its section was merged, opens the section around it.
  for (const [row, section] of [['home', 'general'], ['danger', 'features'], ['language', 'general']]) {
    await page.evaluate((hash) => { location.hash = hash; }, `#settings-${row}`);
    await assertPanel(`settings-${section}`);
    await page.waitForFunction((id) => {
      const { top, bottom } = document.getElementById(id).getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }, `settings-${row}`);
  }
  await page.evaluate(() => { location.hash = '#settings-general'; });
  await assertAtTop();
  assert.deepEqual(await axeScan(), [], 'axe clean on the desktop Settings page');
  errors.length = 0;

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await tab('Pano').click();
  await assertPanel('settings-board');
  assert.equal(await panels.evaluate((panel) => getComputedStyle(panel).transitionDuration), '0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  const boardSaved = `${origin}/settings?saved=board#settings-board`;
  await page.goto(boardSaved);
  await assertPanel('settings-board');
  await assertAtTop();
  assert.equal(await panels.getByRole('status').innerText(), 'Kaydedildi: Pano');
  const rename = panels.locator('form[action$="/label"]').first();
  assert.equal(await rename.getByRole('button').count(), 0, 'Save waits for a change');
  await rename.locator('input[name="label"]').fill('İncelenecek');
  await rename.getByRole('button').click();
  await page.waitForURL(boardSaved);
  await assertPanel('settings-board');
  assert.equal(await panels.getByRole('status').innerText(), 'Kaydedildi: Pano');
  assert.equal(await rename.locator('input[name="label"]').inputValue(), 'İncelenecek');
  await assertAtTop();
  await tab('Ajanlar').click();
  assert.equal(page.url(), `${origin}/settings#settings-agents`, 'switching tabs clears the saved query');
  await page.reload();
  await assertPanel('settings-agents');
  assert.equal(await page.locator('[data-settings-saved-for]').count(), 0);

  await page.goto(`${origin}/settings?saved=board#settings-agents`);
  await assertPanel('settings-agents');
  assert.equal(await panels.getByRole('status').count(), 0, 'a section hash takes precedence over the saved query');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/settings#settings-agents`);
  await assertPanel('settings-agents');
  await assertAtTop();
  await assertNoPanelFocusRing();
  assert.equal(await picker.inputValue(), 'settings-agents');
  await page.evaluate(() => new Promise((resolve) => {
    addEventListener('hashchange', () => resolve(), { once: true });
    location.hash = '#unknown';
  }));
  await assertPanel('settings-agents');
  await page.reload();
  await assertPanel('settings-general');
  assert.equal(await tabList.isVisible(), false);
  assert.equal(await picker.inputValue(), 'settings-general');
  const pickerBox = await picker.boundingBox();
  assert.ok(pickerBox.y + pickerBox.height <= (await panels.boundingBox()).y);
  await picker.selectOption('settings-board');
  assert.equal(new URL(page.url()).hash, '#settings-board');
  await assertPanel('settings-board');
  await page.evaluate(() => new Promise((resolve) => {
    addEventListener('hashchange', () => resolve(), { once: true });
    location.hash = '#settings-lease-hint';
  }));
  await assertPanel('settings-agents');
  await page.waitForFunction(() => scrollY > 0);
  await page.evaluate(() => { location.hash = '#settings-agents'; });
  await assertPanel('settings-agents');
  await assertAtTop();
  assert.deepEqual(await axeScan(), [], 'axe clean on the mobile Settings page');
  errors.length = 0;
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await tab('Ajanlar').getAttribute('aria-selected'), 'true');

  // Light, dark or system, from the Look card; the top-bar toggle and the radios stay in step.
  await page.goto(`${origin}/settings`);
  await page.emulateMedia({ colorScheme: 'light' });
  const modeState = () => page.evaluate(() =>
    [document.documentElement.dataset.mode, localStorage.getItem('cairn-mode')]);
  const modeGroup = page.getByRole('radiogroup', { name: 'Mod', exact: true });
  const modeRadio = (name) => modeGroup.getByRole('radio', { name, exact: true });
  await modeRadio('Koyu').check();
  assert.deepEqual(await modeState(), ['dark', 'dark']);
  await modeRadio('Açık').check();
  assert.deepEqual(await modeState(), ['light', 'light']);
  await modeRadio('Koyu').check();
  await page.emulateMedia({ colorScheme: 'dark' });
  await modeRadio('Sisteme uy').check();
  assert.deepEqual(await modeState(), ['dark', null], 'System removes the stored choice and follows the system');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'light');
  assert.equal(await page.locator('[data-theme-toggle]').getAttribute('aria-label'), 'Koyu görünüme geç',
    'the top-bar toggle follows the system again after System');
  const toggle = page.locator('[data-theme-toggle]');
  await toggle.click();
  await page.waitForFunction(() => localStorage.getItem('cairn-mode') === 'dark');
  assert.deepEqual(await modeState(), ['dark', 'dark']);
  assert.equal(await modeRadio('Koyu').isChecked(), true, 'the radios follow the top-bar toggle');
  await toggle.click();
  await page.waitForFunction(() => localStorage.getItem('cairn-mode') === 'light');
  assert.equal(await modeRadio('Açık').isChecked(), true);
  await modeRadio('Sisteme uy').check();
  assert.deepEqual(await modeState(), ['light', null]);
  await page.reload();
  assert.equal(await modeRadio('Sisteme uy').isChecked(), true, 'the radios reflect the state on load');
  await page.emulateMedia({ colorScheme: null });
  assert.deepEqual(errors, [], 'no app console errors');

  // With script, a stored language the server does not speak yet keeps its Save button, to apply it again.
  await page.goto(`${origin}/settings`);
  assert.equal(await page.getByRole('radio', { name: 'English', exact: true }).isChecked(), true);
  assert.equal(await page.getByRole('button', { name: 'Dili kaydet', exact: true }).isVisible(), true);

  // Language, no-script path: the stored language is English while this server speaks Turkish, as after a CLI change.
  assert.equal(loadConfig(dataDir).language, 'en');
  const noScript = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState() });
  cleanup(() => noScript.close());
  const fallback = await noScript.newPage();
  await fallback.goto(`${origin}/settings`);
  assert.equal(await fallback.locator('html').getAttribute('lang'), 'tr');
  assert.equal(await fallback.getByRole('tablist').count(), 0);
  assert.equal(await fallback.getByLabel('Ayarlar bölümü', { exact: true }).isVisible(), false);
  for (const section of ['general', 'language', 'home', 'board', 'agents', 'wiki', 'features', 'extensions', 'danger',
    'updates']) {
    assert.equal(await fallback.locator(`#settings-${section}`).isVisible(), true, section);
  }
  const saves = await fallback.locator('form[data-settings-save] button[type="submit"]').all();
  assert.ok(saves.length > 10, 'the Save buttons are found');
  for (const save of saves) assert.equal(await save.isVisible(), true, 'a form keeps its Save button without script');
  await fallback.getByRole('link', { name: 'Ajanlar', exact: true }).last().click();
  assert.equal(new URL(fallback.url()).hash, '#settings-agents');
  assert.ok(await fallback.evaluate(() => scrollY > 0), 'section links still scroll without JavaScript');
  const choice = fallback.getByRole('radiogroup', { name: 'Arayüz dili' });
  assert.equal(await choice.getByRole('radio', { name: 'English', exact: true }).isChecked(), true);
  await choice.getByRole('radio', { name: 'Türkçe', exact: true }).check();
  await fallback.getByRole('button', { name: 'Dili kaydet', exact: true }).click();
  await fallback.waitForURL(`${origin}/settings?saved=language`);
  assert.match(await fallback.getByRole('status').first().innerText(), /Kaydedildi: Dil/u);
  assert.equal(loadConfig(dataDir).language, 'tr');
  assert.equal(await choice.getByRole('radio', { name: 'Türkçe', exact: true }).isChecked(), true);

  const skillDir = join(home, '.agents/skills/cairnboard');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), 'local edit');
  await page.goto(`${origin}/`);
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  await dialogTab('Güncellemeler').click();
  await dialog.getByRole('button', { name: 'agents yeteneğini yenile' }).click();
  await dialog.locator('#skill-warning').waitFor();
  assert.equal(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'), 'local edit');
  await dialog.getByRole('button', { name: 'agents yeteneğini değiştir' }).click();
  await dialog.locator('.settings-versions .status-done').waitFor();
  assert.equal(await dialog.locator('.settings-versions button').count(), 0);
  assert.equal(await dialogTab('Güncellemeler').getAttribute('aria-selected'), 'true');
  assert.equal(page.url(), `${origin}/`);
  const refreshed = page.waitForEvent('load');
  await page.keyboard.press('Escape');
  await refreshed;

  // Language, dialog path: the panel comes back in the new language and closing reloads the shell into it.
  await page.goto(`${origin}/`);
  await gear.click();
  await dialog.locator('[data-settings-panel]').waitFor();
  // A picked rule saves at once; with the arrow keys it waits for Save. A number shows Save once it differs.
  await dialogTab('Wiki').click();
  const rule = dialog.getByRole('combobox', { name: 'Bağlantılar', exact: true });
  const saveRule = dialog.getByRole('button', { name: 'Kuralı kaydet: Bağlantılar', exact: true });
  await rule.selectOption('error');
  await dialog.getByText('Kaydedildi: Wiki', { exact: true }).waitFor();
  assert.equal(loadConfig(dataDir).rules.links, 'error');
  assert.equal(await rule.evaluate((element) => element === document.activeElement), true, 'focus returns to the list');
  await page.keyboard.press('Shift');
  await rule.selectOption('off');
  await saveRule.waitFor();
  assert.equal(loadConfig(dataDir).rules.links, 'error', 'a choice made with the keyboard waits');
  await saveRule.click();
  await saveRule.waitFor({ state: 'hidden' });
  assert.equal(loadConfig(dataDir).rules.links, 'off');
  const fakeKey = 'ghp' + '_' + 'Ab3d'.repeat(9);
  mkdirSync(join(dataDir, 'cards'), { recursive: true });
  writeFileSync(join(dataDir, 'cards', 'setup.md'), `# Setup\n${fakeKey}\n`);
  const secret = dialog.getByRole('combobox', { name: 'Gizli bilgi', exact: true });
  await secret.waitFor();
  await secret.selectOption('off');
  await dialog.locator('form[action="/settings/wiki/lint/secret_text"] select option[value="off"][selected]')
    .waitFor({ state: 'attached' });
  assert.equal(loadConfig(dataDir).lint.secret_text, 'off');
  assert.equal((await page.content()).includes(fakeKey), false);
  const days = dialog.getByRole('spinbutton', { name: 'Eskimiş sayılana kadar gün', exact: true });
  const saveDays = dialog.getByRole('button', { name: 'Günü kaydet', exact: true });
  assert.equal(await saveDays.count(), 0);
  await days.click();
  await days.fill('90');
  await saveDays.waitFor();
  // While another field is being edited, a picked choice waits, so saving it does not drop the edit.
  await rule.selectOption('error');
  await saveRule.waitFor();
  assert.equal(await days.inputValue(), '90');
  assert.equal(loadConfig(dataDir).rules.links, 'off');
  await rule.selectOption('off');
  await days.fill('180');
  await saveDays.waitFor({ state: 'hidden' });
  // A long project title is cut inside its list instead of pushing the row past the panel.
  await dialogTab('Ajanlar').click();
  const project = dialog.getByRole('combobox', { name: 'Ajan projesi', exact: true });
  const agentsPanel = dialog.getByRole('tabpanel', { name: 'Ajanlar', exact: true });
  await project.evaluate((element) => element.add(new Option('Uzun proje adı '.repeat(12))));
  for (const width of [1280, 700, 375]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await agentsPanel.evaluate((panel) => {
      const edge = panel.getBoundingClientRect().right;
      return panel.querySelector('select').getBoundingClientRect().right < edge
        && panel.scrollWidth <= panel.clientWidth;
    }), true, `the list fits at ${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  // Arrow keys move a radio group's choice on every press: it waits for Save too.
  await dialogTab('Genel').click();
  await dialog.getByRole('radio', { name: 'Türkçe', exact: true }).focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await dialog.getByRole('radio', { name: 'English', exact: true }).isChecked(), true);
  await dialog.getByRole('button', { name: 'Dili kaydet', exact: true }).waitFor();
  assert.equal(loadConfig(dataDir).language, 'tr');
  await page.keyboard.press('ArrowRight');
  await dialog.getByRole('button', { name: 'Dili kaydet', exact: true }).waitFor({ state: 'hidden' });
  await dialog.getByRole('radio', { name: 'English', exact: true }).check();
  await dialog.getByRole('radiogroup', { name: 'Interface language', exact: true }).waitFor();
  await dialog.getByRole('radiogroup', { name: 'Glass effect', exact: true }).waitFor();
  assert.match(await dialog.getByRole('status').first().innerText(), /Saved: Language/u);
  assert.equal(await dialog.getByRole('tab', { name: 'Features', exact: true }).count(), 1);
  assert.equal(await dialog.getByRole('tab', { name: 'General', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(loadConfig(dataDir).language, 'en');
  assert.equal(page.url(), `${origin}/`);
  const english = page.waitForEvent('load');
  await dialog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await english;
  assert.equal(await page.locator('html').getAttribute('lang'), 'en', 'no restart: the reloaded shell is English');
  assert.equal(await page.title(), 'Home · Cairnboard');
  registryVersion = '99.0.0';
  await updates.check();
  await page.reload();
  await dot.waitFor();
  await gear.click();
  await page.locator('[data-settings-dialog] #settings-updates-panel').waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Updates', exact: true }).getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  await page.locator('[data-settings-dialog]').waitFor({ state: 'hidden' });
  const bell = page.locator('[data-notify-toggle]');
  const notesLink = page.locator('.notify-link').filter({ has: page.locator('.notify-kind-notes') });
  const notesHead = page.getByRole('heading', { name: `What's new in ${packageVersion}`, exact: true });
  const notesBlock = page.getByRole('listitem').filter({ has: notesHead });
  const assertPanelNotes = async (lang) => {
    await notesLink.getByRole('list').waitFor();
    assert.deepEqual(await notesLink.getByRole('listitem').allTextContents(), releaseLines[lang]);
    const name = lang === 'tr' ? `Cairnboard ${packageVersion} kuruldu` : `Cairnboard ${packageVersion} is installed`;
    assert.equal(await notesLink.locator('.notify-title').textContent(), name);
    assert.equal(await page.getByRole('link', { name }).count(), 1);
    assert.equal(await page.getByRole('link', { name: releaseLines[lang][0] }).count(), 0, 'notes are not the name');
    assert.equal(await notesLink.locator('b').count(), 0);
    assert.equal(await notesLink.locator('time').count(), 1);
  };
  const badge = page.locator('[data-notify-badge]');
  await badge.waitFor();
  assert.equal(await badge.textContent(), '2');
  await bell.click();
  await assertPanelNotes('en');
  assert.equal(await notesLink.getByText('New', { exact: true }).isVisible(), true);
  await page.reload();
  await bell.click();
  await page.locator('[data-notify-tab="updates"]').click();
  await assertPanelNotes('en');
  assert.equal(await notesLink.getByText('New', { exact: true }).count(), 0);
  await notesLink.getByText("What's new", { exact: true }).click();
  await page.waitForURL(`${origin}/settings#settings-updates`);
  await notesHead.waitFor();
  assert.deepEqual(await notesBlock.locator('h4').allTextContents(), [packageVersion, '0.10.0']);
  assert.deepEqual(await notesBlock.locator('li').allTextContents(), [...releaseLines.en, 'Earlier change.']);
  assert.equal(await notesBlock.locator('b').count(), 0);
  assert.equal(await notesBlock.getByRole('link', { name: 'Full release notes' }).first().getAttribute('href'),
    `https://github.com/Zenginby/cairnboard/releases/tag/v${packageVersion}`);

  // A fake install leaves the listener up. Polling must still reload the same URL and show the result just once.
  await page.goto(`${origin}/`);
  await bell.click();
  await page.locator('[data-notify-tab="updates"]').click();
  await page.locator('[data-notify-source="updates"]').getByText('Cairnboard 99.0.0 is available').click();
  await page.waitForURL(`${origin}/settings#settings-updates`);
  await page.getByRole('button', { name: 'Check now' }).click();
  const updateButton = 'Update to 99.0.0 and restart';
  const backupMessage = 'The backup failed because a file or folder could not be read or written. '
    + 'Nothing was installed.';
  await fallback.goto(`${origin}/settings#settings-updates`);
  const nativePanel = fallback.locator('#settings-updates');
  const nativeManual = nativePanel.locator('[data-backup-manual]');
  assert.equal(await nativeManual.count(), 1);
  assert.equal(await nativeManual.isVisible(), false);
  assert.equal(await nativePanel.getByText('cairn post-update', { exact: true }).filter({ visible: true }).count(), 1,
    'without scripts the commands are always listed');
  const nativePost = fallback.waitForResponse(`${origin}${installPath}`);
  await nativePanel.getByRole('button', { name: updateButton }).click();
  assert.equal((await nativePost).status(), 503);
  await fallback.getByText(backupMessage, { exact: true }).waitFor();
  assert.equal(await fallback.locator('main a').getAttribute('href'), '/settings#settings-updates');

  const updatePanel = page.locator('#settings-updates-panel');
  const button = updatePanel.getByRole('button', { name: updateButton });
  const manual = updatePanel.locator('[data-backup-manual]');
  assert.equal(await manual.count(), 1);
  assert.equal(await manual.isVisible(), false);
  await button.click();
  const status = updatePanel.getByRole('status').filter({ hasText: backupMessage });
  await status.waitFor();
  assert.equal(await status.textContent(), backupMessage);
  assert.equal(await button.isEnabled(), true);
  assert.equal(await page.getByRole('tab', { name: 'Updates', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(await manual.isVisible(), true);
  assert.match(await manual.innerText(), /cairn post-update/u);
  assert.equal(readUpdate(home, 'request'), null);

  backupBlocked = false;
  await button.click();
  await page.locator('.update-result').waitFor();
  const result = await page.locator('.update-result').innerText();
  assert.match(result, /skills refreshed/u);
  const snapshot = snapshotName(new Date('2026-11-08T12:00:00Z')) + BEFORE_UPDATE;
  assert.ok(result.includes(`Backup before the update: ${snapshot}`));
  assert.ok(existsSync(join(dataDir, '.cairn/backup', snapshot, 'cairn-backup.json')));
  await page.reload();
  assert.equal(await page.locator('.update-result').count(), 0);

  await page.getByRole('switch', { name: 'Check for updates: Turn off' }).click();
  await page.waitForURL(`${origin}/settings?saved=updateCheck`);
  assert.equal(loadConfig(dataDir).features.updateCheck, false);
  // A resize during the page transition of the save would end it with an error.
  await page.reload();
  await notesHead.waitFor();
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await bell.click();
      await page.locator('[data-notify-tab="updates"]').click();
      await assertPanelNotes('en');
      assert.equal(await page.locator('.notify-kind-update').count(), 0);
      assert.ok(await page.locator('[data-notify-content]').evaluate((box) => box.scrollWidth <= box.clientWidth));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await bell.click();
    }
  }
  await page.goto(`${origin}/no-such-page`);
  assert.match(await page.locator('h1').innerText(), /Page not found/u);

  await page.goto(`${origin}/settings#settings-language`);
  await page.getByRole('radio', { name: 'Türkçe', exact: true }).check();
  await page.waitForURL(`${origin}/settings?saved=language`);
  assert.equal(loadConfig(dataDir).language, 'tr');
  await bell.click();
  await page.locator('[data-notify-tab="updates"]').click();
  await assertPanelNotes('tr');
  await notesLink.getByText('Yenilikler', { exact: true }).click();
  await page.waitForURL(`${origin}/settings#settings-updates`);
  const turkishHead = page.getByRole('heading', {
    name: `${packageVersion} sürümünde neler değişti`, exact: true,
  });
  await turkishHead.waitFor();
  const turkishNotes = page.getByRole('listitem').filter({ has: turkishHead });
  assert.deepEqual(await turkishNotes.locator('li').allTextContents(), [...releaseLines.tr, 'Önceki değişiklik.']);
  assert.equal(await turkishNotes.locator('b').count(), 0);
  assert.deepEqual(errors.filter((text) => !/status of (?:400|404)/u.test(text)), [], 'no CSP or other console errors');
});
