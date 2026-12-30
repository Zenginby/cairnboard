import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard, guard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createRenderPool } from '../server/render-pool.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { commentCard } from '../core/card.mjs';
import { relativeTime } from '../src/components/relative-time.mjs';
import { APP_ALLOWLIST, filterAllowed } from '../scripts/lib/design-check/allowlist.mjs';
import { resolveBrowser } from '../scripts/lib/design-check/config.mjs';
import { cardAddHref, filterBoardCards, summaryText } from '../src/scripts/board-filter.js';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable } from './support/live.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 5);
const instance = 'run-cccccccccccccccc';

const SAMPLE_CARDS = [
  { id: 'c-1', column: 'todo', project: 'p-north', priority: 'urgent' },
  { id: 'c-2', column: 'todo', project: 'p-garden', priority: '' },
  { id: 'c-3', column: 'doing', project: 'p-north', priority: 'important' },
  { id: 'c-4', column: 'review', project: '', priority: 'urgent' },
];
const SAMPLE_COLUMNS = ['todo', 'doing', 'review', 'done'];

test('cardAddHref sets, replaces and clears the project while preserving the column', () => {
  const origin = 'http://localhost';
  const unfiltered = '/cards/new?column=doing';
  const filtered = '/cards/new?column=doing&project=projects%2Fnorth+route.md';
  assert.equal(cardAddHref(origin + unfiltered, ''), unfiltered);
  assert.equal(cardAddHref(origin + unfiltered, 'projects/north route.md'), filtered);
  assert.equal(cardAddHref(origin + filtered, 'p-garden'), '/cards/new?column=doing&project=p-garden');
  assert.equal(cardAddHref(origin + filtered, ''), unfiltered);
});

test('filterBoardCards returns matching cards and per-column counts', () => {
  const all = filterBoardCards(SAMPLE_CARDS, {}, SAMPLE_COLUMNS);
  assert.deepEqual(all.visible.map((c) => c.id), ['c-1', 'c-2', 'c-3', 'c-4']);
  assert.equal(all.total, 4);
  assert.deepEqual(all.counts, { todo: 2, doing: 1, review: 1, done: 0 });

  const byProject = filterBoardCards(SAMPLE_CARDS, { project: 'p-north' }, SAMPLE_COLUMNS);
  assert.deepEqual(byProject.visible.map((c) => c.id), ['c-1', 'c-3']);
  assert.equal(byProject.total, 2);
  assert.deepEqual(byProject.counts, { todo: 1, doing: 1, review: 0, done: 0 });

  const byPriority = filterBoardCards(SAMPLE_CARDS, { priority: 'urgent' }, SAMPLE_COLUMNS);
  assert.deepEqual(byPriority.visible.map((c) => c.id), ['c-1', 'c-4']);
  assert.equal(byPriority.total, 2);
  assert.deepEqual(byPriority.counts, { todo: 1, doing: 0, review: 1, done: 0 });

  const both = filterBoardCards(SAMPLE_CARDS, { project: 'p-north', priority: 'urgent' }, SAMPLE_COLUMNS);
  assert.deepEqual(both.visible.map((c) => c.id), ['c-1']);
  assert.equal(both.total, 1);
  assert.deepEqual(both.counts, { todo: 1, doing: 0, review: 0, done: 0 });

  const empty = filterBoardCards(SAMPLE_CARDS, { project: 'p-garden', priority: 'urgent' }, SAMPLE_COLUMNS);
  assert.deepEqual(empty.visible, []);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.counts, { todo: 0, doing: 0, review: 0, done: 0 });
});

test('filterBoardCards searches card text (Turkish-aware) and counts priorities under the other filters', () => {
  const cards = [
    { id: 'c-1', column: 'todo', project: 'p-north', priority: 'urgent', text: 'Harita İzleri North Route' },
    { id: 'c-2', column: 'todo', project: 'p-garden', priority: '', text: 'Sera sulama Garden' },
    { id: 'c-3', column: 'doing', project: 'p-north', priority: 'important', text: 'Kontur çizgileri North Route' },
    { id: 'c-4', column: 'review', project: '', priority: 'urgent', text: 'Defter' },
  ];
  const byQuery = filterBoardCards(cards, { query: '  izler ' }, SAMPLE_COLUMNS);
  assert.deepEqual(byQuery.visible.map((c) => c.id), ['c-1']);
  assert.deepEqual(byQuery.counts, { todo: 1, doing: 0, review: 0, done: 0 });

  const byProjectName = filterBoardCards(cards, { query: 'north' }, SAMPLE_COLUMNS);
  assert.deepEqual(byProjectName.visible.map((c) => c.id), ['c-1', 'c-3']);
  assert.deepEqual(byProjectName.priorityCounts, { '': 2, urgent: 1, important: 1, low: 0 });

  const narrowed = filterBoardCards(cards, { query: 'north', priority: 'urgent' }, SAMPLE_COLUMNS);
  assert.deepEqual(narrowed.visible.map((c) => c.id), ['c-1']);
  assert.deepEqual(narrowed.priorityCounts, { '': 2, urgent: 1, important: 1, low: 0 },
    'priority counts ignore the priority choice itself');

  assert.deepEqual(filterBoardCards(cards, { query: 'yok' }, SAMPLE_COLUMNS).visible, []);
  assert.equal(filterBoardCards(cards, { query: '   ' }, SAMPLE_COLUMNS).total, 4, 'a blank query hides nothing');
});

test('needs counts ignore their own toggle and follow project, priority and search', () => {
  const cards = [
    { id: 'c-1', column: 'todo', project: 'north', priority: 'urgent', needs: true, text: 'Map' },
    { id: 'c-2', column: 'todo', project: 'north', priority: 'important', needs: false, text: 'Map' },
    { id: 'c-3', column: 'todo', project: 'garden', priority: 'low', needs: true, text: 'Seeds' },
    { id: 'c-4', column: 'doing', project: 'north', priority: 'urgent', needs: true, text: 'Map' },
    { id: 'c-5', column: 'doing', project: 'garden', priority: 'important', needs: false, text: 'Seeds' },
    { id: 'c-6', column: 'doing', project: 'north', priority: 'low', needs: true, text: 'Compass' },
  ];
  const cases = [
    [{}, ['c-1', 'c-3', 'c-4', 'c-6'], { todo: 2, doing: 2 }],
    [{ priority: 'urgent' }, ['c-1', 'c-4'], { todo: 1, doing: 1 }],
    [{ project: 'north' }, ['c-1', 'c-4', 'c-6'], { todo: 1, doing: 2 }],
    [{ query: 'map' }, ['c-1', 'c-4'], { todo: 1, doing: 1 }],
    [{ project: 'north', priority: 'low', query: 'map' }, [], { todo: 0, doing: 0 }],
  ];
  for (const [selection, ids, counts] of cases) {
    const off = filterBoardCards(cards, { ...selection, needs: false }, ['todo', 'doing']);
    const on = filterBoardCards(cards, { ...selection, needs: true }, ['todo', 'doing']);
    assert.deepEqual(on.visible.map((card) => card.id), ids);
    assert.equal(on.total, ids.length);
    assert.deepEqual(on.counts, counts);
    assert.deepEqual(on.needsCounts, counts);
    assert.deepEqual(off.needsCounts, counts);
    assert.equal(on.needsTotal, ids.length);
    assert.equal(off.needsTotal, ids.length);
  }
  assert.deepEqual(filterBoardCards(cards, { needs: true, priority: 'urgent' }).priorityCounts,
    { '': 4, urgent: 2, important: 0, low: 2 });
  assert.deepEqual(filterBoardCards(cards, { needs: true, project: 'north', query: 'map' }).priorityCounts,
    { '': 2, urgent: 2, important: 0, low: 0 });
});

function fixture(t) {
  const dataDir = tempDir(t);
  const home = tempDir(t);
  const clock = fixedClock('2026-11-10T12:00:00Z');
  seedDataDir(dataDir, { home, env: {}, clock });
  const configFile = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.agents = { project: 'p-agent1' };
  config.columns.push({ key: 'hidden-work', label: 'Hidden work', role: 'doing', hidden: true });
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

  const writeMd = (relPath, fields, body = 'Not.\n') => {
    const dir = join(dataDir, relPath.split('/')[0]);
    mkdirSync(dir, { recursive: true });
    const lines = Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
    writeFileSync(join(dataDir, relPath), `---\n${lines.join('\n')}\n---\n${body}`);
  };

  writeMd('projects/kuzey.md', { id: 'p-kuzey1', title: 'Kuzey Rotası', tone: 1, status: 'active',
    topics: { maps: 'M'.repeat(60) } });
  writeMd('projects/bahce.md', { id: 'p-bahce2', title: 'Kış Bahçesi', tone: 4, status: 'active' });
  writeMd('projects/bos.md', { id: 'p-bos003', title: 'Boş Proje', tone: 2, status: 'active' });
  writeMd('projects/ajan.md', { id: 'p-agent1', title: 'Ajan İşleri', tone: 6, status: 'active' });

  writeMd('cards/harita-cizimi.md', {
    id: 'c-kar001',
    title: 'Kuzey Rotası: harita katmanlarını düzenle',
    column: 'doing',
    project: 'p-kuzey1',
    topic: 'maps',
    priority: 'urgent',
    now: 'Kontur çizgileri yeniden ölçekleniyor',
    next: 'Bu satır pano kart yüzünde görünmemeli',
    needs: 'Son baskı boyutunu onayla. ' + 'Haritanın kenar boşluklarını da kontrol et. '.repeat(9),
  });
  writeMd('cards/sera-sulama.md', {
    id: 'c-bah002',
    title: 'Sera sulama vanasını kontrol et',
    column: 'backlog',
    project: 'p-bahce2',
    priority: 'important',
    now: 'Basınç ölçer bağlandı',
  });
  writeMd('cards/genel-defter.md', {
    id: 'c-gen003',
    title: 'Defter sayfalarını numarala',
    column: 'backlog',
    tags: ['bekliyor', 'waiting'],
  });
  writeMd('cards/ajan-karti.md', {
    id: 'c-agn004',
    title: 'Ajan iş kartı',
    column: 'doing',
    project: 'p-agent1',
    now: 'Ajan tarafında sürdürülüyor',
    assignee: 'worker',
    claimed: '2026-11-10T11:30:00Z',
    lease: '2099-11-10T13:00:00Z',
  });
  writeMd('cards/lapsed.md', { id: 'c-agn005', title: 'Lapsed work', column: 'doing', project: 'p-agent1',
    assignee: 'Worker-of-the-long-night-shift', claimed: '2020-11-10T11:45:00Z', lease: '2020-11-10T12:00:00Z' });
  writeMd('cards/finished.md', { id: 'c-agn006', title: 'Finished work', column: 'done', project: 'p-agent1',
    assignee: 'worker', claimed: '2026-11-10T11:40:00Z', done: '2026-11-10T12:00:00Z' });
  writeMd('cards/hidden.md', { id: 'c-agn007', title: 'Archived work', column: 'hidden-work', project: 'p-agent1' });

  const open = () => openContext({ mode: 'read', dataDir, home, env: {}, clock });
  const openWrite = () => openContext({ mode: 'write', actor: 'web:owner', dataDir, home, env: {}, clock });
  return { open, openWrite, dataDir };
}

async function inProcess(app, path, headers = {}) {
  const req = new IncomingMessage(new Socket());
  req.url = path;
  req.method = 'GET';
  req.headers = { host: '127.0.0.1:4321', ...headers };
  let output = '';
  const socket = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

test('/board smoke: 200, search, project choice, priority pills and counter in HTML, now/needs and no next',
  async (t) => {
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
    return;
  }
  const { open } = fixture(t);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const pool = createRenderPool();
  t.after(() => pool.close());
  const app = createApp({ root: repo, guard, handler, locals: { cairn: createRead({ open, render: pool.render }) } });

  const board = await inProcess(app, '/board');
  assert.equal(board.status, 200);
  assert.match(board.body, /data-board-toolbar/u);
  assert.match(board.body,
    /<input[^>]*id="board-search"[^>]*type="search"[^>]*data-board-search[^>]*data-slash-search/u);
  assert.match(board.body,
    /<select[^>]*id="board-project"[^>]*data-board-project[^>]*>\s*<option value="">Tüm projeler/u);
  assert.match(board.body, /<option value="p-bahce2">Kış Bahçesi<\/option>\s*<option value="p-kuzey1">Kuzey Rotası/u);
  assert.doesNotMatch(board.body, /Boş Proje/u, 'a project with no cards on the board is not offered');
  assert.match(board.body, /<button[^>]*data-filter-priority=""[^>]*aria-pressed="true"[^>]*>\s*Tümü\s*<span[^>]*>3</u);
  assert.match(board.body, /<button[^>]*data-board-clear[^>]*hidden/u);
  assert.match(board.body, /<button[^>]*data-filter-priority="urgent"[^>]*aria-pressed="false"/u);
  assert.match(board.body, /<button[^>]*data-filter-priority="important"[^>]*aria-pressed="false"/u);
  assert.doesNotMatch(board.body, /data-filter-priority="low"/u, 'unused priority gets no pill');
  assert.match(board.body, /aria-live="polite"[^>]*data-board-summary[^>]*>\s*3 kart · 3 sütun\s*</u);

  // Columns that share a role (doing, review) become one lane; the link shows every column again.
  assert.match(board.body,
    /<section class="board-column role-doing"[^>]*data-column-key="doing"[\s\S]*?<h2[^>]*>Sürüyor</u);
  assert.match(board.body, /<span class="card-column">Doing<\/span>/u);
  assert.match(board.body, /<a class="action-link board-columns-toggle" href="\/board\?columns=all">4 sütunu göster/u);
  const all = await inProcess(app, '/board?columns=all');
  assert.match(all.body, /data-board-summary[^>]*>\s*3 kart · 4 sütun\s*</u);
  assert.doesNotMatch(all.body, /card-column"/u);
  assert.match(all.body, /href="\/board\?columns=lanes">Sütunları grupla/u);
  // The reader's choice sets the cookie; a prefetch (either header, either path spelling) shows the page but never
  // writes it.
  assert.match(String(all.headers['set-cookie']), /cairn-board-columns=all/u);
  for (const path of ['/board?columns=all', '/board/?columns=all']) {
    for (const headers of [{ 'sec-purpose': 'prefetch' }, { purpose: 'prefetch' },
      { 'sec-purpose': 'prefetch;anonymous-client-ip' }, { 'sec-purpose': 'prerender' }]) {
      const speculative = await inProcess(app, path, headers);
      assert.equal(speculative.status, 200, `${path} ${JSON.stringify(headers)}`);
      assert.match(speculative.body, /3 kart · 4 sütun/u, 'the page still follows ?columns=');
      assert.equal(speculative.headers['set-cookie'], undefined, `${path} ${JSON.stringify(headers)} sets no cookie`);
    }
  }
  assert.match(String((await inProcess(app, '/board/?columns=lanes')).headers['set-cookie']),
    /cairn-board-columns=lanes/u);

  assert.match(board.body, /class="card-line"/u);
  assert.match(board.body, /Kontur çizgileri yeniden ölçekleniyor/u);
  assert.match(board.body, /Son baskı boyutunu onayla/u);
  assert.doesNotMatch(board.body, /Bu satır pano kart yüzünde görünmemeli/u);

  const agents = await inProcess(app, '/agents');
  assert.equal(agents.status, 200);
  assert.doesNotMatch(agents.body, /data-board-toolbar|data-filter-needs/u);
  assert.doesNotMatch(agents.body, /Ajan tarafında sürdürülüyor/u);
  const agentCard = (html, id) => html.match(new RegExp(`<li id="card-${id}"[^]*?</li>`, 'u'))?.[0] ?? '';
  const lapsed = agentCard(agents.body, 'c-agn005');
  const endedAt = relativeTime('2020-11-10T12:00:00Z').full;
  assert.ok(lapsed.includes(`<span title="${endedAt}">, süresi doldu</span>`));
  assert.match(lapsed, /<time datetime="PT0H15M">15 dk\. sürdü<\/time>/u);
  const running = agentCard(agents.body, 'c-agn004');
  assert.match(running, /<time datetime="PT0H30M">30 dk\. çalışıyor<\/time>/u);
  const finished = agentCard(agents.body, 'c-agn006');
  assert.match(finished, /<time datetime="PT0H20M">20 dk\. sürdü<\/time>/u);
  assert.doesNotMatch(running + finished, /süresi doldu/u);

  const archive = await inProcess(app, '/agents?archive');
  assert.equal(archive.status, 200);
  const archived = agentCard(archive.body, 'c-agn007');
  assert.match(archived, /class="card-face card-finished"/u);
  assert.deepEqual(archived.match(/<(?:a|button|form)\b/gu), ['<a']);
  assert.doesNotMatch(archive.body, /data-filter-needs|column-add|class="card-quick"/u);
});

test('/board renders needs counts before scripts, limited to the topic, and none in the archive', async (t) => {
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    return integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
  }
  const { open, openWrite, dataDir } = fixture(t);
  const other = join(dataDir, 'cards/genel-defter.md');
  writeFileSync(other, readFileSync(other, 'utf8')
    .replace('column: "backlog"', 'column: "backlog"\nproject: "p-kuzey1"'));
  const { handler } = await import('../dist/app/server/entry.mjs');
  const pool = createRenderPool();
  t.after(() => pool.close());
  const app = createApp({ root: repo, guard, handler, locals: { cairn: createRead({ open, render: pool.render }) } });
  const buttons = (body) => [...body.matchAll(/<button[^>]*data-filter-needs[^>]*>[\s\S]*?<\/button>/gu)];
  const counts = (body) => buttons(body).filter(([html]) => !/<button[^>]*\bhidden\b/u.test(html))
    .map(([html]) => Number(html.match(/data-needs-count[^>]*>(\d+)</u)?.[1]));
  const all = await inProcess(app, '/board?project=p-kuzey1');
  assert.deepEqual(counts(all.body), [2, 1, 1]);
  assert.deepEqual(buttons(all.body).map(([html]) => html.match(/\bid="([^"]+)"/u)?.[1]),
    ['board-needs', 'board-needs-0', 'board-needs-1', 'board-needs-2']);
  const topic = await inProcess(app, '/board?project=p-kuzey1&topic=maps');
  assert.deepEqual(counts(topic.body), [1, 1]);
  for (const [html] of buttons(topic.body)) {
    assert.match(html, /aria-pressed="false"/u);
    assert.match(html, /aria-label="Senden \d+[^"]*Yalnız senden beklenenleri göster"/u);
  }
  commentCard(openWrite(), 'c-kar001', 'Onaylandı', { answer: true });
  assert.deepEqual(counts((await inProcess(app, '/board?project=p-kuzey1&topic=maps')).body), []);
  assert.equal(buttons((await inProcess(app, '/board?archive')).body).length, 0);
});

test('summaryText picks the single template for one card', () => {
  const templates = { template: '{n} cards · 3 columns', templateSingle: '1 card · 3 columns' };
  assert.equal(summaryText(templates, 0), '0 cards · 3 columns');
  assert.equal(summaryText(templates, 1), '1 card · 3 columns');
  assert.equal(summaryText(templates, 2), '2 cards · 3 columns');
});

test('one card, one column and one day read as singular in English on the board and Home', async (t) => {
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
    return;
  }
  const { open, dataDir } = fixture(t);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const pool = createRenderPool();
  t.after(() => pool.close());
  const app = createApp({ root: repo, guard, handler, locals: { cairn: createRead({ open, render: pool.render }) } });
  process.env.CAIRN_LANGUAGE = 'en';
  t.after(() => { process.env.CAIRN_LANGUAGE = 'tr'; });

  const board = await inProcess(app, '/board');
  assert.match(board.body, /aria-label="Needs you 2\. Show only what needs you"/u);
  assert.match(board.body, /data-template="\{n\} cards · 3 columns"/u);
  assert.match(board.body, /data-template-single="1 card · 3 columns"/u);
  assert.match(board.body, /data-board-summary[^>]*>\s*3 cards · 3 columns\s*</u);
  const project = await inProcess(app, '/board?project=p-kuzey1');
  assert.match(project.body, /data-board-summary[^>]*>\s*1 card · 3 columns\s*</u);

  // Only Doing stays visible: one card, one column.
  const configFile = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  for (const column of config.columns) if (column.key !== 'doing') column.hidden = true;
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  assert.match((await inProcess(app, '/board')).body, /data-board-summary[^>]*>\s*1 card · 1 column\s*</u);
  mkdirSync(join(dataDir, 'journal'), { recursive: true });
  writeFileSync(join(dataDir, 'journal/2026-11-10.md'), '---\ndate: 2026-11-10\n---\n## Maps drawn\n\n- Done.\n');
  const home = (await inProcess(app, '/')).body;
  assert.match(home, /class="panel-count">[A-Z][a-z]+ · 1 day in all</u);
  assert.match(home, /aria-label="[A-Z][a-z]+ \d+, 2026, 1 job"/u);
});

async function checkBoardAxe(page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const axeSource = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
  await page.evaluate(axeSource);
  const regions = [...new Set(APP_ALLOWLIST.map((item) => item.within))];
  const found = await page.evaluate(async (withinRegions) => {
    const result = await window.axe.run(document, { resultTypes: ['violations'] });
    return result.violations.map(({ id, impact, nodes }) => ({
      id,
      impact,
      nodes: nodes.map((node) => {
        const element = document.querySelector(node.target[0]);
        return { within: withinRegions.filter((region) => element?.closest(region)) };
      }),
    }));
  }, regions);
  assert.deepEqual(filterAllowed(found, APP_ALLOWLIST), [], `${page.url()}: no axe findings`);
}

test('/board interactive browser smoke: search, project choice, pills, keyboard, empty state and axe', async (t) => {
  const cleanup = liveCleanup(t);
  if (!existsSync(join(repo, 'dist/app/server/entry.mjs'))) {
    return integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
  }
  let browser;
  try {
    const { executablePath } = resolveBrowser('chromium', { downloadedPath: chromium.executablePath() });
    browser = await chromium.launch({
      executablePath,
      headless: true,
      timeout: 15_000,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP *.cairnboard.localhost 127.0.0.1'],
    });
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
  let stream;
  const { open, openWrite } = fixture(t);
  const pool = createRenderPool();
  t.after(() => pool.close());
  const { handler } = await import('../dist/app/server/entry.mjs');
  const app = createApp({
    root: repo,
    handler,
    guard: createGuard({ port, key, instance }),
    api: createApi({ open, events: { handle(_req, res, path) {
      if (path === '/api/reconcile') { res.writeHead(204).end(); return true; }
      if (path !== '/api/events') return false;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      stream = res;
      res.write('retry: 2000\n\n');
      return true;
    } } }),
    locals: { cairn: createRead({ open, render: pool.render }) },
  });
  server.on('request', app);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  cleanup(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', (error) => errors.push(error.message));

  const origin = `http://${siteHost(key)}:${port}`;
  await page.goto(loginUrl(port, key, instance));
  await page.waitForURL(`${origin}/`, { timeout: 10_000 });
  const response = await page.goto(`${origin}/board`);
  assert.equal(response?.status(), 200);
  await checkBoardAxe(page);

  const summary = page.locator('[data-board-summary]');
  assert.equal((await summary.innerText()).trim(), '3 kart · 3 sütun');
  const clamp = await page.locator('#card-c-kar001 .card-line')
    .evaluate((el) => getComputedStyle(el).webkitLineClamp);
  assert.equal(clamp, '1');

  // `/` focuses the board's own search (not the global dialog).
  // A query matches titles, status values and project names.
  const search = page.locator('#board-search');
  await page.locator('h1').click();
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-search');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.keyboard.type('KONTUR');
  assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun');
  assert.equal(await page.locator('#card-c-kar001').isVisible(), true);
  assert.equal(await page.locator('#card-c-bah002').isVisible(), false);
  const clear = page.getByRole('button', { name: 'Süzgeçleri temizle' });
  assert.equal(await clear.isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert.equal((await summary.innerText()).trim(), '3 kart · 3 sütun');
  assert.equal(await clear.isVisible(), false);
  await search.fill('kış bahçesi');
  assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun', 'the project name is searched');
  assert.equal(await page.locator('#card-c-bah002').isVisible(), true);
  for (const query of ['kuzey rotası: harita', 'son baskı', 'mmmm']) {
    await search.fill(query);
    assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun', query);
    assert.equal(await page.locator('#card-c-kar001').isVisible(), true);
  }
  await search.fill('şimdi');
  assert.equal((await summary.innerText()).trim(), '0 kart · 3 sütun', 'status labels are not searched');
  for (const query of ['soru', 'kartta', 'gör']) {
    await search.fill(query);
    assert.equal(await page.locator('#card-c-gen003').isVisible(), false, query);
  }
  await search.fill('BEKLİYOR');
  assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun', 'tags are searched, though not shown');
  assert.equal(await page.locator('#card-c-gen003').isVisible(), true);
  await search.fill('');

  // Choose Kuzey Rotası: only c-kar001 in doing remains visible; backlog becomes empty and shows board.emptyFiltered.
  await page.locator('#board-project').selectOption('p-kuzey1');
  assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun');
  assert.equal(await page.locator('#card-c-kar001').isVisible(), true);
  assert.equal(await page.locator('#card-c-bah002').isVisible(), false);
  assert.equal(await page.locator('#card-c-gen003').isVisible(), false);
  const backlogCol = page.locator('[data-column-key="backlog"]');
  const addCard = backlogCol.locator('a.column-add');
  assert.equal(await addCard.getAttribute('href'), '/cards/new?column=backlog&project=p-kuzey1');
  assert.equal((await backlogCol.locator('[data-column-count]').innerText()).trim(), '0');
  assert.equal(await backlogCol.locator('[data-column-empty]').isVisible(), true);
  assert.equal(await backlogCol.locator('[data-column-empty]').innerText(), 'Süzgece uyan kart yok.');
  const importantPill = page.locator('[data-filter-priority="important"]');
  assert.equal((await importantPill.locator('[data-priority-count]').innerText()).trim(), '0',
    'priority counts follow the project choice');

  // Combine with Önemli: 0 matching cards across the whole board.
  await importantPill.focus();
  await page.keyboard.press('Space');
  assert.equal(await importantPill.getAttribute('aria-pressed'), 'true');
  assert.equal((await summary.innerText()).trim(), '0 kart · 3 sütun');

  // Toggle Önemli back off with keyboard Enter, then reset everything with the clear button.
  await page.keyboard.press('Enter');
  assert.equal(await importantPill.getAttribute('aria-pressed'), 'false');
  assert.equal((await summary.innerText()).trim(), '1 kart · 3 sütun');

  await clear.click();
  assert.equal(await addCard.getAttribute('href'), '/cards/new?column=backlog');
  assert.equal(await page.locator('#board-project').inputValue(), '');
  assert.equal(await page.locator('[data-filter-priority=""]').getAttribute('aria-pressed'), 'true');
  assert.equal((await summary.innerText()).trim(), '3 kart · 3 sütun');
  assert.equal((await backlogCol.locator('[data-column-count]').innerText()).trim(), '2');
  assert.equal(await backlogCol.locator('[data-column-empty]').isVisible(), false);
  assert.equal(await page.locator('#card-c-bah002').isVisible(), true);

  const needs = page.locator('[data-board-toolbar] [data-filter-needs]');
  const columnNeeds = backlogCol.locator('[data-filter-needs]');
  const requestText = page.locator('#card-c-kar001 .card-ask p');
  assert.equal(await needs.locator('[data-needs-count]').innerText(), '2');
  assert.equal(await columnNeeds.locator('[data-needs-count]').innerText(), '1');
  assert.equal(await requestText.evaluate((el) => getComputedStyle(el).webkitLineClamp), '5');
  assert.ok(await requestText.evaluate((el) => el.scrollHeight > el.clientHeight));
  const requestGap = () => requestText.evaluate((el) => {
    const label = el.querySelector('strong').getBoundingClientRect();
    const first = el.querySelector('.card-value').firstChild;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(first, 1);
    return range.getBoundingClientRect().left - label.right;
  });
  const clampedGap = await requestGap();
  assert.ok(clampedGap > 0);
  await needs.press('Enter');
  assert.equal(await needs.getAttribute('aria-pressed'), 'true');
  assert.equal(await columnNeeds.getAttribute('aria-pressed'), 'true');
  assert.equal((await summary.innerText()).trim(), '2 kart · 3 sütun');
  assert.equal(await page.locator('#card-c-bah002').isVisible(), false);
  assert.equal(await requestText.evaluate((el) => getComputedStyle(el).webkitLineClamp), 'none');
  assert.ok(await requestText.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  assert.equal(await requestText.evaluate((el) => getComputedStyle(el).display), 'block');
  assert.ok(await requestGap() >= clampedGap, 'unclamping preserves the space after the label');
  assert.equal(await page.locator('[data-column-key="done"] [data-column-empty]').innerText(),
    'Burada senden beklenen iş yok.');
  await columnNeeds.press('Space');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-needs-0');
  assert.equal(await needs.getAttribute('aria-pressed'), 'false');
  assert.equal(await columnNeeds.getAttribute('aria-pressed'), 'false');
  await columnNeeds.click();
  assert.equal(await needs.getAttribute('aria-pressed'), 'true');
  await search.fill('kuzey rotası: harita');
  assert.equal(await needs.locator('[data-needs-count]').innerText(), '1');
  assert.equal(await columnNeeds.isVisible(), false);
  assert.equal(await page.locator('#card-c-kar001').isVisible(), true);
  await clear.click();
  assert.equal(await needs.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('.board').getAttribute('data-needs-only'), null);
  assert.equal(await page.locator('[data-column-key="done"] [data-column-empty]').innerText(),
    'Bu sütunda kartın yok.');
  assert.equal(await page.locator('#card-c-bah002').isVisible(), true);
  await search.fill('no matching card');
  assert.equal(await needs.isVisible(), true, 'the page still contains requests');
  assert.equal(await needs.locator('[data-needs-count]').innerText(), '0');
  assert.equal(await backlogCol.locator('[data-column-empty]').innerText(), 'Süzgece uyan kart yok.');
  await clear.click();

  // At phone widths the toolbar needs pill shares the search row, with the project choice below.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await page.evaluate(() => {
      const toolbar = document.querySelector('[data-board-toolbar]');
      const pill = document.querySelector('#board-needs').getBoundingClientRect();
      const search = document.querySelector('.board-search').getBoundingClientRect();
      const project = document.querySelector('.board-project').getBoundingClientRect();
      const row = document.querySelector('#board-needs').parentElement.getBoundingClientRect();
      return {
        sameRow: pill.top < search.bottom && search.top < pill.bottom && search.left >= pill.right,
        fillsRow: Math.abs(search.right - row.right) < 1,
        projectBelow: project.top >= Math.max(pill.bottom, search.bottom) && Math.abs(project.width - row.width) < 1,
        inside: toolbar.scrollWidth <= toolbar.clientWidth && row.right <= document.documentElement.clientWidth,
      };
    });
    assert.deepEqual(layout, { sameRow: true, fillsRow: true, projectBelow: true, inside: true }, `${width}px`);
  }

  // At 375px the pill group stays one row that scrolls sideways; the page itself never scrolls sideways.
  await page.setViewportSize({ width: 375, height: 800 });
  const narrow = await page.evaluate(() => {
    const group = document.querySelector('.board-filter-group');
    const pill = group.querySelector('.board-filter-pill:last-child');
    for (let i = 0; i < 12; i += 1) group.append(pill.cloneNode(true));
    const tops = new Set([...group.querySelectorAll('.board-filter-pill')].map((el) => el.offsetTop));
    return { rows: tops.size, scrolls: group.scrollWidth > group.clientWidth,
      page: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
  });
  assert.deepEqual(narrow, { rows: 1, scrolls: true, page: true });
  await page.setViewportSize({ width: 1280, height: 900 });

  // With JS disabled, all cards remain visible and clicking pills causes no harm.
  const noJsContext = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
  cleanup(() => noJsContext.close());
  const noJsPage = await noJsContext.newPage();
  await noJsPage.goto(loginUrl(port, key, instance));
  await noJsPage.waitForURL(`${origin}/`, { timeout: 10_000 });
  await noJsPage.goto(`${origin}/board`);
  assert.equal(await noJsPage.locator('[data-board-toolbar] [data-filter-needs]').isVisible(), false);
  assert.equal(await noJsPage.locator('[data-column-key="doing"] [data-filter-needs]').isVisible(), false);
  await noJsPage.locator('[data-filter-priority="urgent"]').click();
  assert.equal(await noJsPage.locator('#card-c-bah002').isVisible(), true);
  assert.equal(await noJsPage.locator('#card-c-gen003').isVisible(), true);

  await noJsPage.setViewportSize({ width: 390, height: 800 });
  await noJsPage.goto(`${origin}/board?project=p-kuzey1`);
  const maps = noJsPage.locator('[data-board-topics] button[value="maps"]');
  await maps.click();
  await noJsPage.waitForURL(`${origin}/board?project=p-kuzey1&topic=maps`);
  assert.equal(await maps.getAttribute('aria-pressed'), 'true');
  for (const selector of ['html', '[data-board-topics] .board-filter-group', '.card-place']) {
    assert.ok(await noJsPage.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth), selector);
  }

  await page.goto(`${origin}/board?project=p-kuzey1`);
  assert.equal(await addCard.getAttribute('href'), '/cards/new?column=backlog&project=p-kuzey1');
  await needs.click();
  assert.equal(await needs.getAttribute('aria-pressed'), 'true', 'the needs filter is on before choosing a topic');
  const connected = page.waitForResponse(`${origin}/api/events`);
  await page.locator('[data-board-topics] button[value="maps"]').click();
  await page.waitForURL(`${origin}/board?project=p-kuzey1&topic=maps`);
  await connected;
  assert.equal(await needs.getAttribute('aria-pressed'), 'false', 'choosing a topic reloads the board');
  await checkBoardAxe(page);
  const selected = page.locator('[data-board-topics] button[value="maps"]');
  const doingNeeds = page.locator('[data-column-key="doing"] [data-filter-needs]');
  await doingNeeds.focus();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-needs-1');
  await selected.evaluate((button) => button.setAttribute('data-before-refresh', ''));
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await page.locator('[data-before-refresh]').waitFor({ state: 'detached' });
  assert.equal(await selected.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-needs-1');
  assert.equal(await addCard.getAttribute('href'), '/cards/new?column=backlog&project=p-kuzey1&topic=maps');
  // The last waiting card is answered elsewhere. The live swap must keep the pressed filter at zero.
  await needs.click();
  assert.equal(await needs.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => {
    document.addEventListener('live:updated', () => {
      const board = document.querySelector('.board');
      const pill = document.querySelector('[data-board-toolbar] [data-filter-needs]');
      board.dataset.needsRestored = String(board.hasAttribute('data-needs-only')
        && !pill.hidden && pill.getAttribute('aria-pressed') === 'true');
    }, { once: true });
  });
  commentCard(openWrite(), 'c-kar001', 'Onaylandı', { answer: true });
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await page.locator('#card-c-kar001[data-card-needs]').waitFor({ state: 'detached' });
  assert.equal(await needs.isVisible(), true);
  assert.equal(await needs.getAttribute('aria-pressed'), 'true');
  assert.equal(await needs.locator('[data-needs-count]').innerText(), '0');
  assert.equal(await page.locator('.board').getAttribute('data-needs-restored'), 'true');
  assert.notEqual(await page.locator('.board').getAttribute('data-needs-only'), null);
  assert.equal(await page.locator('#card-c-kar001').isVisible(), false);
  assert.equal(await page.locator('[data-column-key="doing"] [data-column-empty]').innerText(),
    'Burada senden beklenen iş yok.');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-needs');
  await page.keyboard.press('Enter');
  assert.equal(await needs.isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'board-search');
  assert.equal(await page.locator('#card-c-kar001').isVisible(), true);

  // After the answer, Backlog has a needs button and Doing has none. Both card lists start at the same height.
  const assertAligned = async (boardPage, minHeight) => {
    await boardPage.evaluate(() => document.fonts.ready.then(() => undefined));
    const waiting = boardPage.locator('[data-column-key="backlog"]');
    const answered = boardPage.locator('[data-column-key="doing"]');
    assert.equal(await waiting.locator('[data-filter-needs]').isVisible(), true);
    assert.equal(await answered.locator('[data-filter-needs]').isVisible(), false);
    const waitingCard = await waiting.locator('[data-board-card]').first().boundingBox();
    const answeredCard = await answered.locator('[data-board-card]').first().boundingBox();
    assert.equal(waitingCard.y, answeredCard.y);
    for (const selector of ['#board-needs', '#board-needs-0']) {
      const box = await boardPage.locator(selector).boundingBox();
      assert.ok(box.height >= minHeight, `${selector} is at least ${minHeight}px high`);
    }
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/board`);
  await assertAligned(page, 36);
  const touch = await browser.newContext({
    viewport: { width: 1440, height: 900 }, hasTouch: true, storageState: await context.storageState(),
  });
  cleanup(() => touch.close());
  const touchPage = await touch.newPage();
  const touchConnected = touchPage.waitForResponse(`${origin}/api/events`);
  await touchPage.goto(`${origin}/board`);
  await touchConnected;
  await assertAligned(touchPage, 44);

  // The last request in Backlog is answered while its button has focus.
  const waitingPill = touchPage.locator('#board-needs-0');
  await waitingPill.focus();
  assert.equal(await touchPage.evaluate(() => document.activeElement?.id), 'board-needs-0');
  commentCard(openWrite(), 'c-gen003', 'Onaylandı', { answer: true });
  stream.write('event: change\ndata: {"kinds":["card"]}\n\n');
  await waitingPill.waitFor({ state: 'hidden' });
  assert.equal(await touchPage.evaluate(() => document.activeElement?.id), 'main');

  await page.goto(`${origin}/board?archive`);
  assert.equal(await page.locator('[data-filter-needs]').count(), 0);

  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${origin}/agents`);
  assert.deepEqual(await page.locator('#card-c-agn005 .card-place').evaluate((place) => {
    const name = place.querySelector('.card-project');
    const ended = name.querySelector('[title]').getBoundingClientRect();
    return { shortened: [name, ...name.children].some((part) => part.scrollWidth > part.clientWidth),
      ended: ended.right <= name.getBoundingClientRect().right + 1 };
  }), { shortened: true, ended: true }, 'a long agent name leaves room for the ended claim');
  assert.deepEqual(errors, [], 'no console or page errors');
});
