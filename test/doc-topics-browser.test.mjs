import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createRenderPool } from '../server/render-pool.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { initDataDir } from '../core/roots.mjs';
import { openContext } from '../core/context.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
import { PLAN } from './support/topics-fixture.mjs';

process.env.CAIRN_LANGUAGE = 'en';
const root = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 9);
const instance = 'run-tttttttttttttttt';

function fixture(t) {
  const data = tempDir(t), home = tempDir(t), vault = tempDir(t), clock = fixedClock('2026-11-18T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  const path = join(data, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, documents: { vaults: { Atlas: vault } } }));
  mkdirSync(join(data, 'projects'), { recursive: true });
  writeFileSync(join(data, 'projects/orbit.md'), '---\nid: p-000001\ntitle: Orbit\ntone: 3\n---\n'
    + 'Docs: [Plan](obsidian://open?vault=Atlas&file=plan)\n');
  const file = join(vault, 'plan.md');
  writeFileSync(file, PLAN);
  return { file, open: () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock }) };
}

const axe = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');

async function accessible(page) {
  if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(axe);
  const violations = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] }))
    .violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]));
  assert.deepEqual(violations, []);
}

async function checkFindLayout(page) {
  const layout = await page.locator('[data-doc-topics]').evaluate((panel) => {
    const title = panel.querySelector('.doc-toc-title');
    const heading = title.offsetWidth ? title : panel.querySelector('summary');
    const x = heading.getBoundingClientRect().left + parseFloat(getComputedStyle(heading).paddingLeft);
    const controls = panel.querySelectorAll('label, input, [role="status"]');
    const aligned = [...controls].every((node) => node.getBoundingClientRect().left === x);
    const size = getComputedStyle(panel).fontSize;
    const secondary = getComputedStyle(panel.querySelector('summary')).color;
    const styled = [...panel.querySelectorAll('label, [role="status"]')].every((node) =>
      getComputedStyle(node).fontSize === size && getComputedStyle(node).color === secondary);
    return { aligned, styled };
  });
  assert.deepEqual(layout, { aligned: true, styled: true });
}

async function checkHiddenHeight(page) {
  const heights = await page.locator('#all').evaluate((view) => {
    const before = view.offsetHeight;
    const copy = view.cloneNode(true);
    copy.querySelectorAll('[hidden]').forEach((node) => node.remove());
    view.replaceWith(copy);
    const after = copy.offsetHeight;
    copy.replaceWith(view);
    return [before, after];
  });
  assert.equal(heights[0], heights[1]);
}

test('project document: topic navigation, job links, live updates and plain anchors', async (t) => {
  const cleanup = liveCleanup(t);
  if (!existsSync(join(root, 'dist/app/server/entry.mjs'))) {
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
  cleanup(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    return liveUnavailable(t, 'Loopback listen unavailable');
  }
  const port = server.address().port;
  const { open, file } = fixture(t);
  let stream;
  const pool = createRenderPool();
  t.after(() => pool.close());
  const { handler } = await import('../dist/app/server/entry.mjs');
  server.on('request', createApp({
    root, handler, guard: createGuard({ port, key, instance }),
    api: createApi({ open, events: { handle(_req, res, path) {
      if (path === '/api/reconcile') { res.writeHead(204).end(); return true; }
      if (path !== '/api/events') return false;
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('retry: 2000\n\n');
      return true;
    } } }),
    locals: { cairn: createRead({ open, render: pool.render }) },
  }));

  const origin = `http://${siteHost(key)}:${port}`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  cleanup(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  const url = `${origin}/projects/p-000001/docs/vault-atlas/plan.md`;
  const link = (topic) => page.locator(`[data-topic-link="${topic}"]`);
  const current = (topic) => page.locator(`[data-topic-link="${topic}"][aria-current="true"]`)
    .waitFor({ state: 'attached' });
  const closed = page.locator('#topic-closed');
  const job = page.locator('#job-orb-1 summary');
  const crew = page.locator('#job-orb-3');
  const lists = '## First\n\n- [x] Done\n- [ ] Next\n\nMore\n\n- [x] Done\n- Plain item\n\n'
    + 'Mixed\n\n- A remark\n- [x] Done\n- [ ] Next\n\n## Last\n\n'
    + '- [ ] Job\n'.repeat(5);
  writeFileSync(file, '# Title\n\n' + lists);
  await page.goto(url + '#intro');
  await current('sec-first');
  assert.equal(await page.getByText('Next', { exact: true }).filter({ visible: true }).count(), 2);
  await checkHiddenHeight(page);
  const find = page.getByRole('searchbox', { name: 'Find a job' });
  const status = page.locator('[data-doc-topics] [role="status"]');
  const next = page.locator('[data-job]').filter({ hasText: 'Next' }).last();
  assert.notEqual(await next.evaluate((row) => getComputedStyle(row).borderTopWidth), '0px');
  await find.fill('next');
  await checkHiddenHeight(page);
  assert.equal(await next.evaluate((row) => getComputedStyle(row).borderTopWidth), '0px');
  await page.goto(origin);
  writeFileSync(file, '- [x] Done\n\n## Deploy\n\n- [ ] Deploy\n  ~~~\n  ok\n  ~~~\n  Then ask the harbour.\n'
    + '- [ ] [Return](#deploy)\n\n## Last\n\n' + '- [ ] Job\n'.repeat(6));
  await page.goto(url + '#unknown');
  await current('sec-deploy');
  await find.fill('harbour');
  assert.equal(await status.innerText(), 'Matches: 1');
  await link('sec-deploy').click();
  await page.waitForURL(url + '#sec-deploy');
  await current('sec-deploy');
  await find.fill('Return');
  await page.getByRole('link', { name: 'Return', exact: true }).click();
  assert.equal(await find.inputValue(), '');
  await current('sec-deploy');
  await link('intro').click();
  await current('intro');
  assert.ok(await page.getByText('Closed jobs hidden: 1').isVisible());
  await link('all').click();
  await current('all');
  assert.equal(await page.locator('[data-topic="sec-deploy"]').evaluate((el) => getComputedStyle(el).marginTop), '0px');
  await page.goto(origin);
  writeFileSync(file, 'Read this first.\n\n- [ ] Prepare equipment\n\n' + PLAN);
  await page.goto(url + '#sec-launch');
  await find.fill('equipment');
  assert.equal(await page.locator('#intro .topic-jobs').evaluate((list) => getComputedStyle(list).marginTop), '0px');
  await checkHiddenHeight(page);
  await find.press('Enter');
  await current('intro');
  assert.ok(await page.getByText('Prepare equipment').isVisible());
  await page.goto(origin);
  writeFileSync(file, PLAN);
  await page.goto(url);
  await current('intro');
  assert.ok(await page.getByText('Read this first.').isVisible());
  assert.ok(await page.getByText('Keep it short.').isVisible());
  assert.ok(await page.getByText('Why we launch.').isHidden());
  await accessible(page);

  await page.keyboard.press('/');
  assert.ok(await find.evaluate((input) => input === document.activeElement));
  await find.fill('same');
  await checkFindLayout(page);
  assert.ok(await link('intro').isVisible());
  assert.equal(await status.innerText(), 'Matches: 1');
  assert.ok(await page.locator('#sec-launch').isVisible());
  assert.equal(await page.locator('[data-job]:visible').count(), 1);
  assert.ok(await page.locator('#job-orb-1-2').isVisible());
  assert.ok(await page.getByText('A plain remark').isHidden());
  assert.equal(await page.locator('[data-topic-link][aria-current]').count(), 0);
  await accessible(page);
  await find.fill('');
  await current('intro');
  await find.fill('old');
  assert.equal(await page.locator('[data-topic="sec-archive"] [data-job]:visible').count(), 2);
  assert.equal(await page.locator('[data-job]:visible').getByText('Closed', { exact: true }).count(), 2);
  assert.ok(!await closed.isChecked());
  await find.press('Enter');
  assert.equal(await find.inputValue(), 'old');
  assert.equal(page.url(), url);
  for (const query of ['closed', 'steps', '1/2']) {
    await find.fill(query);
    assert.equal(await status.innerText(), 'No match in this document.');
  }
  await find.fill('c-abc123');
  assert.ok(await page.locator('#job-orb-7').isVisible());
  await find.fill('bolts');
  assert.ok(await page.locator('#sec-parts').isVisible());
  assert.ok(await page.locator('#sec-ground-team-2').isVisible());
  assert.ok(await page.locator('#sec-launch').isHidden());
  await find.fill('zzz');
  assert.equal(await status.innerText(), 'No match in this document.');
  await find.press('Escape');
  await current('intro');
  await find.fill('orb-3');
  await find.press('Enter');
  await page.waitForURL(url + '#job-orb-3');
  await current('sec-launch');
  assert.equal(await find.inputValue(), '');
  assert.ok(await crew.evaluate((row) => document.activeElement === row && row.getAttribute('tabindex') === '-1'));
  assert.ok(await closed.isChecked());
  await closed.uncheck();
  await find.fill('radio');
  assert.ok(await page.locator('#sec-launch').isVisible());
  assert.ok(await page.locator('#sec-ground-team').isVisible());
  assert.ok(await page.getByText('Why we launch.').isHidden());
  assert.ok(await page.locator('#job-orb-1').isHidden());
  await find.press('Enter');
  await current('sec-ground-team');
  assert.ok(await page.getByText('Check the radio').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  }));
  await page.goto(origin);
  await page.goto(url);
  await current('intro');
  await find.fill('same');
  await link('sec-launch').click();
  assert.equal(await find.inputValue(), '');
  await current('sec-launch');
  assert.equal(page.url(), url + '#sec-launch');
  assert.equal(await page.locator('[data-topic-section]:not([hidden])').count(), 1);
  assert.ok(await page.getByText('Why we launch.').isVisible());
  assert.ok(await crew.isHidden());
  assert.ok(await page.getByText('Show closed (2)').isVisible());
  await accessible(page);
  await closed.check();
  assert.ok(await crew.isVisible());
  assert.ok(await page.getByText('Paint the hull').isVisible());
  await accessible(page);
  await closed.uncheck();
  await checkHiddenHeight(page);

  const length = await page.evaluate(() => history.length);
  await job.click();
  await page.waitForURL(url + '#job-orb-1');
  assert.equal(await page.evaluate(() => history.length), length);
  await accessible(page);
  await job.click();
  await page.waitForURL(url + '#sec-launch');
  await page.goBack();
  await current('intro');

  await page.goto(origin);
  await page.setViewportSize({ width: 1440, height: 360 });
  await page.goto(url + '#sec-launch');
  const start = await page.evaluate(() => scrollY);
  await page.evaluate(() => scrollBy(0, 160));
  const reading = await page.evaluate(() => scrollY);
  assert.ok(reading > start);
  await page.goto(origin);
  await page.goBack();
  await current('sec-launch');
  assert.equal(await page.evaluate(() => scrollY), reading);

  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('hashchange', () => resolve(), { once: true });
    location.hash = 'unrelated';
  }));
  assert.equal(await page.evaluate(() => scrollY), reading);
  await current('sec-launch');
  await job.click();
  await page.waitForURL(url + '#job-orb-1');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin);
  await page.goto(url + '#job-orb-3');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await current('sec-launch');
    assert.ok(await closed.isChecked());
    assert.ok(await crew.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }));
    await accessible(page);
  }
  await page.goto(origin);
  await page.goto(url + '#sec-archive');
  await current('sec-archive');
  assert.ok(await link('sec-archive').isVisible());
  assert.ok(await page.locator('[data-topic="sec-archive"]').getByText('Closed jobs hidden: 2').isVisible());
  await accessible(page);

  await link('all').click();
  await current('all');
  assert.equal(await page.locator('[data-topic-section]:visible').count(), 7);
  await job.click();
  await page.locator('#job-orb-1 details[open]').waitFor();
  assert.equal(page.url(), url + '#all');
  await accessible(page);
  await closed.check();
  await accessible(page);
  await closed.uncheck();
  await job.click();

  await link('sec-launch').click();
  await current('sec-launch');
  await job.click();
  await page.waitForURL(url + '#job-orb-1');
  await find.fill('pad');
  await page.locator('.skip-link').press('Enter');
  await page.waitForURL(url + '#main');
  assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('main')));
  assert.equal(await find.inputValue(), 'pad');
  await find.press('Escape');
  await current('sec-launch');
  await closed.check();
  await current('sec-launch');
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.evaluate(() => scrollTo(0, 40));
  const top = await page.evaluate(() => scrollY);
  assert.ok(top > 0);
  writeFileSync(file, PLAN + '\nNew last line.\n');
  stream.write('event: change\ndata: {"kinds":["project"]}\n\n');
  await page.getByText('New last line.').waitFor({ state: 'attached' });
  await current('sec-launch');
  assert.ok(await page.locator('#job-orb-1 details[open]').isVisible());
  assert.ok(await closed.isChecked());
  assert.equal(await page.evaluate(() => scrollY), top);
  await accessible(page);

  await find.fill('same');
  await find.evaluate((input) => input.setSelectionRange(2, 2));
  writeFileSync(file, PLAN + '\nAnother line.\n');
  stream.write('event: change\ndata: {"kinds":["project"]}\n\n');
  await page.getByText('Another line.').waitFor({ state: 'attached' });
  assert.deepEqual(await find.evaluate((el) => [el.value, el.selectionStart, el.selectionEnd,
    el === document.activeElement]), ['same', 2, 2, true]);
  assert.equal(await status.innerText(), 'Matches: 1');
  assert.ok(await page.locator('#job-orb-1-2').isVisible());
  await find.press('Escape');
  assert.ok(await page.locator('#job-orb-1 details[open]').isVisible());
  assert.ok(await closed.isChecked());
  await closed.uncheck();
  await page.locator('[data-topic="sec-archive"]').dispatchEvent('beforematch');
  await current('sec-archive');
  await crew.dispatchEvent('beforematch');
  await current('sec-launch');
  assert.ok(await closed.isChecked());
  assert.ok(await crew.isVisible());
  await accessible(page);

  await page.setViewportSize({ width: 390, height: 844 });
  const summary = page.locator('[data-topic-current]');
  await page.locator('[data-doc-topics-details]:not([open])').waitFor();
  assert.equal(await summary.innerText(), 'Topic: Launch');
  await accessible(page);
  await summary.press('/');
  assert.ok(await find.evaluate((input) => input === document.activeElement));
  await find.fill('same');
  const result = await page.locator('#job-orb-1-2').boundingBox();
  const panel = await page.locator('[data-doc-topics-details]').boundingBox();
  assert.ok(result.y >= panel.y + panel.height && result.y < panel.y + 844);
  await checkFindLayout(page);
  assert.ok(await link('intro').isHidden());
  assert.ok(await page.locator('#topic-finished').isHidden());
  await find.press('Escape');
  assert.ok(await link('intro').isVisible());
  assert.ok(await page.locator('#topic-finished').isVisible());
  await find.fill('harbour office');
  await find.press('Enter');
  assert.ok(await job.evaluate((el) => el === document.activeElement));
  assert.ok(await page.getByText('Ask the harbour office.').isVisible());
  await summary.click();
  await link('intro').click();
  await current('intro');
  assert.ok(await link('intro').isHidden());
  assert.equal(await summary.innerText(), 'Topic: General');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await accessible(page);

  const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 320 } });
  cleanup(() => noJs.close());
  const plain = await noJs.newPage();
  plain.setDefaultTimeout(10_000);
  plain.on('pageerror', (error) => errors.push(error.message));
  await plain.goto(loginUrl(port, key, instance));
  await plain.waitForURL(`${origin}/`);
  await plain.goto(url);
  assert.equal(await plain.locator('[data-topic-section]:visible').count(), 7);
  assert.equal(await plain.locator('.job-line:visible').count(), 10);
  await plain.locator('[data-topic-current]').click();
  assert.ok(await plain.locator('#topic-find').isHidden());
  await plain.locator('#topic-finished summary').click();
  assert.ok(await plain.locator('[data-topic-link="sec-archive"]').isVisible());
  await plain.locator('[data-topic-link="sec-launch"]').click();
  await plain.waitForURL(url + '#sec-launch');
  assert.ok(await plain.locator('#sec-launch').evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    return top >= 0 && top < innerHeight;
  }));
  await plain.locator('#job-orb-1 summary').click();
  assert.ok(await plain.getByText('Ask the harbour office.').isVisible());
  assert.deepEqual(errors, []);
});
