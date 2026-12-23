import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { openContext } from '../core/context.mjs';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createGuard } from '../server/guard.mjs';
import { cookieName, mintCookie, siteHost } from '../server/session.mjs';
import { notificationsView } from '../cli/views.mjs';
import { tempDir, fixedClock, seedDataDir } from './support/env.mjs';

const port = 4331, key = Buffer.alloc(32, 9), instance = 'run-bbbbbbbbbbbbbbbb';
const releaseLines = { en: ['See what changed.'], tr: ['Nelerin değiştiğini gör.'] };
const notes = { version: '0.12.0', at: '2026-11-19T08:00:00Z', fresh: true, items: [
  { version: '0.12.0', ...releaseLines }, { version: '0.11.0', en: ['Earlier.'], tr: ['Önceki sürüm.'] },
] };
const notesItem = { key: 'notes:0.12.0', kind: 'notes', version: notes.version, at: notes.at,
  href: '/settings#settings-updates', notes: releaseLines };

function fixture(t, { agents = true } = {}) {
  const home = tempDir(t), data = tempDir(t);
  const clock = fixedClock('2026-11-20T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock, register: false });
  const configPath = join(data, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
  if (agents) config.agents = { project: 'p-000002' };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const put = (path, fields, body = '') => {
    mkdirSync(dirname(join(data, path)), { recursive: true });
    const front = Object.entries(fields).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n');
    writeFileSync(join(data, path), `---\n${front}\n---\n${body}`);
  };
  put('projects/garden.md', { id: 'p-000001', title: 'Garden', status: 'active' });
  put('projects/helpers.md', { id: 'p-000002', title: 'Helpers', status: 'active' });
  const card = (n, fields) => put(`cards/card-${n}.md`, { id: `c-00000${n}`, title: `Card ${n}`, position: `a${n}`,
    updated: `2026-11-1${n}T08:00:00Z`, ...fields });
  card(1, { project: 'p-000002', column: 'review' });
  card(2, { project: 'p-000002', column: 'done', done: '2026-11-19T09:00:00Z' });
  card(3, { project: 'p-000001', column: 'doing', tags: ['failed'] });
  card(4, { project: 'p-000001', column: 'backlog', tags: ['waiting'] });
  card(5, { project: 'p-000002', column: 'doing' });
  card(6, { project: 'p-000002', column: 'archive', done: '2026-11-10T09:00:00Z' });
  card(7, { project: 'p-000001', column: 'review' });
  card(8, { project: 'p-000001', column: 'done', tags: ['failed', 'waiting'] });
  const open = () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock });
  return { open, put, card };
}

test('notifications list agent cards in review or finished and cards marked failed or waiting', (t) => {
  const { open } = fixture(t);
  const { items } = notificationsView(open());
  assert.deepEqual(items.map(({ key, kind, at }) => [key, kind, at]), [
    ['finished:c-000002', 'finished', '2026-11-19T09:00:00Z'],
    ['waiting:c-000004', 'waiting', '2026-11-14T08:00:00Z'],
    ['failed:c-000003', 'failed', '2026-11-13T08:00:00Z'],
    ['review:c-000001', 'review', '2026-11-11T08:00:00Z'],
  ]);
  const review = items.find((item) => item.kind === 'review');
  assert.deepEqual(review.card, { id: 'c-000001', title: 'Card 1', project: 'Helpers', column: 'Review' });
  assert.equal(review.href, '/cards/c-000001');
});

test('without an agents project only failed and waiting cards are listed', (t) => {
  const { open } = fixture(t, { agents: false });
  assert.deepEqual(notificationsView(open()).items.map((item) => item.key),
    ['waiting:c-000004', 'failed:c-000003']);
});

test('a card both failed and waiting is listed once as failed, and tags match case-insensitively', (t) => {
  const { open, card } = fixture(t, { agents: false });
  card(9, { project: 'p-000001', column: 'doing', tags: ['Waiting', 'FAILED'], updated: '2026-11-20T08:00:00Z' });
  const keys = notificationsView(open()).items.map((item) => item.key);
  assert.deepEqual(keys, ['failed:c-000009', 'waiting:c-000004', 'failed:c-000003']);
});

test('the list keeps the 50 newest items', (t) => {
  const { open, put } = fixture(t, { agents: false });
  for (let i = 0; i < 60; i += 1) {
    put(`cards/many-${i}.md`, { id: `c-1000${String(i).padStart(2, '0')}`, title: `Many ${i}`, column: 'doing',
      position: `b${i}`, tags: ['waiting'], updated: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString() });
  }
  const { items, total } = notificationsView(open());
  assert.equal(items.length, 50);
  assert.equal(total, 62);
  assert.equal(items[0].key, 'waiting:c-000004');
  assert.equal(items[1].key, 'failed:c-000003');
  assert.equal(items.at(-1).key, 'waiting:c-100012');

  const update = { available: true, latest: '0.13.0', checkedAt: '2026-11-18T08:00:00Z' };
  const withUpdates = notificationsView(open(), update, notes);
  assert.equal(withUpdates.items.length, 50);
  assert.equal(withUpdates.total, 64);
  assert.deepEqual(withUpdates.items.slice(0, 3).map((item) => item.key),
    ['update:0.13.0', 'notes:0.12.0', 'waiting:c-000004']);
});

test('only fresh notes for the running version are listed, even without an available update', (t) => {
  const { open } = fixture(t);
  const ctx = open();
  assert.deepEqual(notificationsView(ctx, null, notes).items[0], notesItem);
  assert.deepEqual(notificationsView(ctx, null, { ...notes, fresh: false }), notificationsView(ctx));
});

async function request(app, path, { signedIn = true } = {}) {
  const req = new IncomingMessage(new Socket());
  req.url = path;
  req.method = 'GET';
  const cookie = `${cookieName(port)}=${mintCookie(key, port)}`;
  req.headers = { host: `${siteHost(key)}:${port}`, ...(signedIn ? { cookie } : {}) };
  let output = '';
  const socket = new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } });
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  const body = output.slice(output.indexOf('\r\n\r\n') + 4);
  return { status: res.statusCode, json: body.startsWith('{') ? JSON.parse(body) : null };
}

test('GET /api/notifications answers with the list in the CLI envelope behind the guard', async (t) => {
  const { open } = fixture(t);
  const root = tempDir(t);
  const app = createApp({ root, api: createApi({ open }), guard: createGuard({ port, key, instance }),
    handler: () => assert.fail('API must not reach Astro') });
  assert.equal((await request(app, '/api/notifications', { signedIn: false })).status, 401);
  const response = await request(app, '/api/notifications');
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.deepEqual(response.json.data.items.map((item) => item.key),
    notificationsView(open()).items.map((item) => item.key));
  assert.equal((await request(app, '/api/notifications/extra')).status, 404);
});

test('GET /api/notifications reports a data folder that is not ready as 409', async (t) => {
  const root = tempDir(t);
  const app = createApp({ root, api: createApi({ open: () => { throw new Error('not ready'); } }),
    guard: createGuard({ port, key, instance }), handler: () => assert.fail('API must not reach Astro') });
  assert.equal((await request(app, '/api/notifications')).status, 409);
});

test('GET /api/notifications includes fresh notes when the update check returns no status', async (t) => {
  const { open } = fixture(t);
  const app = createApp({ root: tempDir(t), guard: createGuard({ port, key, instance }),
    api: createApi({ open, updates: { status: () => null, notes: () => notes } }),
    handler: () => assert.fail('API must not reach Astro') });
  const response = await request(app, '/api/notifications');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.data.items[0], notesItem);
});
