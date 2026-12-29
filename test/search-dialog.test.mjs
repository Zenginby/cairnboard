import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { integrationUnavailable } from './support/live.mjs';

test('search dialog renders research labels, counts and destinations', async (t) => {
  let browser;
  try {
    const { executablePath } = resolveBrowser('chromium', { downloadedPath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, timeout: 15000 });
  } catch (error) {
    return integrationUnavailable(t, `browser unavailable: ${error.message}`);
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  const texts = JSON.parse(readFileSync(new URL('../src/i18n/tr.json', import.meta.url), 'utf8'));
  const typingScript = readFileSync(new URL('../src/scripts/typing.js', import.meta.url), 'utf8');
  const sceneScript = readFileSync(new URL('../src/scripts/scene-view.js', import.meta.url), 'utf8');
  const script = readFileSync(new URL('../src/scripts/search-dialog.js', import.meta.url), 'utf8');
  await page.route('http://localhost/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/typing.js') return route.fulfill({ contentType: 'application/javascript', body: typingScript });
    if (pathname === '/scene-view.js') {
      return route.fulfill({ contentType: 'application/javascript', body: sceneScript });
    }
    if (pathname === '/search-dialog.js') return route.fulfill({ contentType: 'application/javascript', body: script });
    if (route.request().url().includes('/api/search?')) return route.fulfill({ json: { ok: true, data: {
      results: { research: [{ type: 'research', ref: 'r-000001', title: '<b>Study</b>',
        snippetHtml: '<mark>Study</mark>', project: null, column: null, updated: null }],
      doc: [{ type: 'doc', ref: '/projects/p-000001/docs/repo-orbit/Study.md',
        href: '/projects/p-000001/docs/repo-orbit/Study.md', title: 'Study guide', snippetHtml: '',
        project: { id: 'p-000001', name: 'Orbit', tone: 2 }, column: null, updated: null },
      { type: 'doc', ref: 'x', href: '//evil.example/x', title: 'Elsewhere', snippetHtml: '', project: null,
        column: null, updated: null },
      { type: 'doc', ref: 'y', href: '/\\evil.example/y', title: 'Backslash', snippetHtml: '', project: null,
        column: null, updated: null }] },
      counts: { card: 0, note: 0, research: 6, doc: 3 }, more: { research: true },
    } } });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>
      <a href="/search" data-search-open>Search</a>
      <dialog data-search-dialog data-lang="tr" data-research="${texts['research.title']}"
        data-kind-research="${texts['type.research']}" data-count="${texts['search.count']}"
        data-more="${texts['search.moreOfType']}" data-docs="${texts['search.docs']}"
        data-kind-doc="${texts['type.doc']}">
        <input data-search-input><p data-search-status></p><button data-search-retry hidden>Retry</button>
        <div data-search-recent><ul data-search-recent-list></ul></div>
        <div data-search-results></div><a data-search-all>All</a>
      </dialog></body></html>` });
  });
  await page.goto('http://localhost/');
  await page.addScriptTag({ url: 'http://localhost/search-dialog.js', type: 'module' });
  await page.locator('[data-search-open]').click();
  await page.locator('[data-search-input]').fill('Study');
  const row = page.locator('#search-dialog-research-0');
  await row.waitFor();
  assert.equal(await page.locator('#search-dialog-group-research').textContent(), 'Araştırmalar');
  assert.equal(await row.locator('.search-row-title').textContent(), '<b>Study</b>');
  assert.equal(await row.locator('.search-row-kind').textContent(), 'Araştırma');
  assert.equal(await row.getAttribute('data-href'), '/research/r-000001');
  assert.equal(await page.locator('[data-search-status]').textContent(), '9 sonuç');
  assert.equal(await page.locator('#search-dialog-group-doc').textContent(), 'Belgeler');
  const doc = page.locator('#search-dialog-doc-0');
  assert.equal(await doc.getAttribute('data-href'), '/projects/p-000001/docs/repo-orbit/Study.md');
  assert.equal(await doc.locator('.search-row-kind').textContent(), 'Belge');
  assert.equal(await page.locator('#search-dialog-doc-1').getAttribute('data-href'), '/search',
    'a row page that is not a same-origin path is never followed');
  assert.equal(await page.locator('#search-dialog-doc-2').getAttribute('data-href'), '/search');
  const more = page.locator('#search-dialog-research-more');
  assert.equal(await more.textContent(), 'Tüm araştırmalar (6)');
  assert.equal(await more.getAttribute('data-href'), '/search?q=Study&type=research');
  await row.click();
  await page.waitForURL('http://localhost/research/r-000001');
});
