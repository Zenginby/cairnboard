import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doneCard } from '../core/card.mjs';
import { openContext } from '../core/context.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { topicCounts } from '../core/topic.mjs';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { cookieName, mintCookie, siteHost } from '../server/session.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { appBuildSkip } from './support/live.mjs';
import { snapshot } from './support/vault.mjs';

process.env.CAIRN_LANGUAGE = 'tr';
const pageOptions = { skip: appBuildSkip() };
const project = 'p-000001';
const board = `/board?project=${project}`;
const cover = `/projects/${project}`;

async function pages(read) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const port = 4332, key = Buffer.alloc(32, 6), instance = 'run-cccccccccccccccc';
  const { handler } = await import('../dist/app/server/entry.mjs');
  const app = createApp({ root, guard: createGuard({ key, port, instance }), handler, locals: { cairn: read } });
  const cookie = `${cookieName(port)}=${mintCookie(key, port)}`;
  return async (path) => {
    const req = new IncomingMessage(new Socket());
    Object.assign(req, { url: path, method: 'GET', headers: { host: `${siteHost(key)}:${port}`, cookie } });
    req.push(null);
    let html = '';
    const res = new ServerResponse(req);
    res.useChunkedEncodingByDefault = false;
    res.assignSocket(new Writable({ write(chunk, encoding, done) { html += chunk.toString(); done(); } }));
    const finished = new Promise((resolve) => res.once('finish', resolve));
    await app(req, res);
    await finished;
    assert.equal(res.statusCode, 200, path);
    return html;
  };
}

function fixture(t, agentsProject) {
  const dataDir = tempDir(t), home = tempDir(t);
  seedDataDir(dataDir, { home });
  const path = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (agentsProject) config.agents = { project: agentsProject };
  config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
  writeFileSync(path, JSON.stringify(config));
  for (const dir of ['cards', 'projects']) mkdirSync(join(dataDir, dir), { recursive: true });
  const put = (file, fields) => {
    const yaml = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n');
    writeFileSync(join(dataDir, file), `---\n${yaml}\n---\n`);
  };
  const acme = { id: project, path: 'projects/acme.md' };
  put(acme.path, { id: project, title: 'Acme', topics: { payments: 'Payments', site: 'Site', empty: 'Empty' } });
  put('projects/plain.md', { id: 'p-000002', title: 'Plain' });
  put('projects/new.md', { id: 'p-000003', title: 'New', topics: { site: 'Site' } });
  const card = (n, title, fields) => {
    const id = 'c-' + String(n).padStart(6, '0');
    put(`cards/${id}.md`, { id, title, project, column: 'doing', ...fields });
  };
  for (let i = 1; i <= 63; i++) {
    card(i, 'Finished ' + i, { column: 'done', topic: i <= 3 ? 'site' : 'payments',
      updated: i <= 3 ? '2026-01-01' : '2026-02-01' });
  }
  card(64, 'Archived invoice', { column: 'archive', topic: 'payments' });
  card(65, 'Review invoice', { topic: 'payments' });
  card(66, 'Send invoice', { topic: 'payments', column: 'planned' });
  card(67, 'Read mail', {});
  card(68, 'Check terminal', { topic: 'POS' });
  card(69, 'Plain card', { project: 'p-000002' });
  card(70, 'Special card', { topic: 'A&<B/>' });
  card(71, 'Detached', { project: null, topic: 'site' });
  const open = (mode = 'read') => openContext({ mode, dataDir, home, env: {}, actor: 'cli:codex' });
  return { open, dataDir, acme, read: createRead({ open, render: async (body) => renderMarkdown(body) }) };
}

test('counts agree between topic list, the project page and the filtered board', async (t) => {
  const { open, acme, read } = fixture(t);
  const cli = topicCounts(open(), acme);
  const page = (await read.project(project)).data.topics;
  for (const { key, todo, doing, done } of [...cli.topics, { key: 'none', ...cli.none }]) {
    const row = page.find((item) => item.key === key);
    assert.deepEqual([row.open, row.doing, row.total], [todo + doing, doing, todo + doing + done], key);
    const { columns } = (await read.board({ scope: 'owner', project, topic: key })).data;
    assert.equal(columns.reduce((sum, column) => sum + column.total, 0), row.total, key);
  }
  assert.equal((await read.card('c-000071')).data.topic, null);
});

test('the agents project has no topic list even with declared topics and matching cards', async (t) => {
  const { read } = fixture(t, project);
  assert.deepEqual((await read.project(project)).data.topics, []);
  assert.deepEqual((await read.board({ project })).data.topics, []);
});

test('all boards join topics from each card\'s own project', async (t) => {
  const { read, dataDir } = fixture(t, 'p-000003');
  writeFileSync(join(dataDir, 'projects/new.md'),
    '---\nid: p-000003\ntitle: New\ntopics: { payments: Releases }\n---\n');
  for (const [id, project, column] of [['c-000072', 'p-000003', 'doing'], ['c-000073', 'p-000003', 'archive'],
    ['c-000074', 'p-000002', 'doing']]) {
    writeFileSync(join(dataDir, 'cards', id + '.md'),
      `---\nid: ${id}\ntitle: Work\nproject: ${project}\ncolumn: ${column}\ntopic: payments\n---\n`);
  }
  const cards = async (options) => new Map((await read.board(options)).data.columns
    .flatMap((column) => column.cards).map((card) => [card.id, card]));
  const owner = await cards({ scope: 'owner' });
  assert.deepEqual(owner.get('c-000065').topic, { label: 'Payments', known: true });
  assert.deepEqual(owner.get('c-000068').topic, { label: 'POS', known: false });
  for (const id of ['c-000067', 'c-000069', 'c-000071', 'c-000074']) assert.equal(owner.get(id).topic, null);
  const whole = await cards();
  assert.deepEqual(whole.get('c-000065').topic, { label: 'Payments', known: true });
  assert.deepEqual(whole.get('c-000072').topic, { label: 'Releases', known: true });
  assert.deepEqual(whole.get('c-000072').project.names, ['New']);
  assert.deepEqual((await cards({ scope: 'agents' })).get('c-000072').topic, { label: 'Releases', known: true });
  assert.deepEqual((await cards({ scope: 'archive' })).get('c-000073').topic, { label: 'Releases', known: true });
  assert.deepEqual((await cards({ scope: 'owner-archive' })).get('c-000064').topic, { label: 'Payments', known: true });
  const selected = await cards({ scope: 'owner', project, topic: 'payments' });
  assert.deepEqual(selected.get('c-000065').topic, owner.get('c-000065').topic);
  const plain = await cards({ scope: 'owner', project: 'p-000002' });
  assert.deepEqual(plain.get('c-000074').topic, { label: 'payments', known: false });
});

test('a project with topics but no cards only shows the filter for a selected topic', pageOptions, async (t) => {
  const get = await pages(fixture(t).read);
  const path = '/board?project=p-000003';
  assert.doesNotMatch(await get(path), /data-board-topics/u);
  assert.match(await get(path + '&topic=site'), /value="site"[^>]*aria-pressed="true"/u);
});

test('the done column is filtered before it is cut to 50', async (t) => {
  const { read } = fixture(t);
  const { columns } = (await read.board({ scope: 'owner', project, topic: 'site' })).data;
  assert.equal(columns.find(({ role }) => role === 'done').cards.length, 3);
});

test('a row opens the board of that topic', pageOptions, async (t) => {
  const get = await pages(fixture(t).read);
  const html = await get(cover);
  assert.ok(html.includes(`href="${board}&amp;topic=payments"`));
  assert.match(html, /data-project-topics/u);
  assert.match(html, /Konusuz/u);
  assert.match(html, /Payments\s*<\/a>\s*<\/div>\s*<span class="panel-count">\s*2 açık\s*· 1 sürüyor/u);
  const filtered = await get(board + '&topic=payments&columns=all');
  assert.match(filtered, /data-board-topics/u);
  assert.match(filtered, /value="payments"[^>]*aria-pressed="true"[^>]*>\s*Payments/u);
  assert.match(filtered, /name="columns" value="all"/u);
  assert.match(filtered, /Review invoice/u);
  assert.match(filtered, /card-topic[^>]*>\s*Payments/u);
  assert.doesNotMatch(filtered, /Read mail|Check terminal|Archived invoice|value="empty"/u);
  assert.match(filtered, /cards\/new\?column=[^"]+&amp;topic=payments/u);
  assert.match(filtered, /cards\/new\?project=p-000001&amp;topic=payments/u);
  assert.match(await get(board + '&topic=empty'), /value="empty"[^>]*aria-pressed="true"/u);
  assert.match(await get('/cards/c-000065'), /topic-chip[^>]*>\s*Payments/u);
});

test('an unknown topic is listed under its own text', pageOptions, async (t) => {
  const get = await pages(fixture(t).read);
  const html = await get(cover);
  assert.match(html, /POS.*projede yok/su);
  assert.match(html, /A&amp;&lt;B\//u);
  assert.match(html, /topic=A%26%3CB%2F%3E/u);
  assert.match(await get(board + '&topic=A%26%3CB%2F%3E'), /Special card/u);
  const pos = await get(board + '&topic=POS');
  assert.match(pos, /Check terminal/u);
  assert.match(pos, /class="card-topic" title="projede yok">POS<span class="sr-only"> projede yok/u);
  assert.doesNotMatch(pos, /Review invoice|cards\/new[^"]*topic=/u);
});

test('finishing a card changes the count with no other write', async (t) => {
  const { read, open, dataDir } = fixture(t);
  const count = async () => (await read.project(project)).data.topics.find(({ key }) => key === 'payments').open;
  assert.equal(await count(), 2);
  const files = () => [...snapshot(dataDir)].filter(([path]) => path.endsWith('.md')).sort();
  const before = new Map(files());
  doneCard(open('write'), 'c-000065');
  assert.equal(await count(), 1);
  assert.deepEqual(files().filter(([path, hash]) => before.get(path) !== hash).map(([path]) => path),
    ['cards/c-000065.md']);
});

test('a project without topics looks as today', pageOptions, async (t) => {
  const get = await pages(fixture(t).read);
  for (const path of ['/projects/p-000002', '/board?project=p-000002', '/cards/c-000069']) {
    assert.doesNotMatch(await get(path), /data-project-topics|data-board-topics|topic-chip|card-topic/u);
  }
  for (const path of ['/board', '/board?topic=payments']) {
    const html = await get(path);
    assert.doesNotMatch(html, /data-project-topics|data-board-topics/u);
    assert.match(html, /card-topic[^>]*>\s*Payments/u);
  }
});

test('an unknown topic address shows the whole project board', pageOptions, async (t) => {
  const get = await pages(fixture(t).read);
  const html = await get(board + '&topic=missing');
  assert.match(html, /value=""[^>]*aria-pressed="true"/u);
  assert.match(html, /Review invoice/u);
  assert.match(html, /Read mail/u);
  assert.doesNotMatch(html, /Plain card/u);
});

test('the archive ignores the topic and keeps its full count', pageOptions, async (t) => {
  const { read } = fixture(t);
  assert.equal((await read.board({ scope: 'owner', project, topic: 'site' })).data.archive.count, 1);
  const get = await pages(read);
  const html = await get(board + '&archive&topic=site');
  assert.match(html, /Archived invoice/u);
  assert.doesNotMatch(html, /data-board-topics/u);
});
