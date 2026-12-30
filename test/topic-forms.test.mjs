import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createProjects } from '../server/projects.mjs';
import { createCards } from '../server/cards.mjs';
import { createWrites } from '../server/writes.mjs';
import { cookieName, csrfToken, mintCookie, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { resolve } from '../core/entity.mjs';
import { undo } from '../core/history.mjs';
import { addTopic, removeTopic } from '../core/topic.mjs';
import { addCard, doneCard } from '../core/card.mjs';
import { readTopics } from '../core/topic-names.mjs';
import { createRead } from '../server/read.mjs';
import { appBuildSkip } from './support/live.mjs';
import * as project from '../core/project.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const entry = '../dist/app/server/entry.mjs';
const skip = appBuildSkip();
const { handler } = skip ? { handler: (req, res, next) => next() } : await import(entry);
const port = 4333, key = Buffer.alloc(32, 8), instance = 'run-dddddddddddddddd';
const site = `${siteHost(key)}:${port}`;

async function call(app, { method = 'GET', path, headers = {}, body }) {
  const req = new IncomingMessage(new Socket());
  const data = body === undefined ? undefined : Buffer.from(body);
  Object.assign(req, { url: path, method,
    headers: { host: site, ...headers, ...(data ? { 'content-length': String(data.length) } : {}) } });
  if (data) req.push(data);
  req.push(null);
  let output = '';
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } }));
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

function fixture(t) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  seedDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  const projects = createProjects({ key, port, open, openWrite });
  const cards = createCards({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: [...cards.routes, ...projects.routes] });
  const app = createApp({ root: process.cwd(), guard: createGuard({ key, port, instance, writable: writes.writable }),
    writes: writes.handle, handler, locals: { projects, cards, cairn: createRead({ open }) } });
  const cookie = mintCookie(key, port);
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  const get = (path) => call(app, { path, headers });
  const post = (path, fields) => call(app, { method: 'POST', path,
    body: new URLSearchParams({ csrf: csrfToken(key, port, cookie, path.startsWith('/cards') ? 'card' : 'project'),
      ...fields }).toString(),
    headers: { ...headers, origin: `http://${site}`, 'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded' } });
  const owner = openWrite();
  const make = (title, topics) => project.create(owner, { title, topics, status: 'active' }).entity;
  const acme = make('Acme', { payments: 'Payments', site: 'Site' });
  const orbit = make('Orbit', { payments: 'Payments' });
  const card = addCard(owner, { title: 'Invoice', project: acme.id, topic: 'payments' }).entity;
  const form = { title: card.title, project: acme.id, priority: '', now: '', next: '', needs: '', body: card.body,
    revision: card.revision };
  const projectForm = { title: acme.title, status: 'active', body: acme.body, revision: acme.revision };
  const edit = (fields) => post(`/cards/${card.id}`, { ...form, ...fields });
  const read = () => resolve(open(), 'card', card.id);
  return { open, owner, acme, orbit, card, form, projectForm, get, post, edit, read, cards, make };
}

for (const [name, move, key, expected] of [
  ['unchanged topic', false, 'payments', 'payments'],
  ['unchanged topic on a move', true, 'payments', undefined],
  ['explicit removal', false, '', undefined],
  ['another topic', false, 'site', 'site'],
  ['old form', false, null, 'payments'],
  ['old form on a move', true, null, undefined],
]) test(`edit card: ${name}`, async (t) => {
  const { edit, read, acme, orbit } = fixture(t);
  const choice = key === null ? {} : { topic: key && `${key}/${acme.id}` };
  assert.equal((await edit({ title: 'Updated', project: move ? orbit.id : acme.id, ...choice })).status, 303);
  assert.equal(read().data.topic, expected);
});

function handTypedTopic(t, topic) {
  const f = fixture(t);
  writeFileSync(join(f.owner.root, f.card.path),
    `---\nid: ${f.card.id}\ntitle: Invoice\nproject: ${f.acme.id}\ntopic: ${JSON.stringify(topic)}\n---\n`);
  return f;
}

for (const move of [false, true]) {
  test(`an unknown topic becomes known before saving ${move ? 'a move' : 'a title edit'}`, async (t) => {
    const { owner, acme, orbit, card, cards, edit, read } = handTypedTopic(t, 'docs');
    const { topic, card: opened } = cards.view('', card.id);
    assert.equal(topic, '?');
    addTopic(owner, acme.id, 'Docs');
    const project = move ? orbit.id : acme.id;
    const answer = await edit({ topic, title: 'Updated', revision: opened.revision, project });
    assert.equal(answer.status, 303);
    assert.equal(read().title, 'Updated');
    assert.equal(read().data.topic, move ? undefined : 'docs');
  });
}

for (const raw of ['payments', 'Payments']) test(`a finished card keeps removed topic ${raw}`, async (t) => {
  const { owner, acme, card, cards, edit, read } = handTypedTopic(t, raw);
  doneCard(owner, card.id);
  const { topic, card: opened } = cards.view('', card.id);
  assert.equal(topic, `payments/${acme.id}`);
  removeTopic(owner, acme.id, 'Payments');
  assert.equal((await edit({ topic, title: 'Updated', revision: opened.revision })).status, 303);
  assert.equal(read().title, 'Updated');
  assert.equal(read().data.topic, raw);
});

test('a refused choice missing from the options falls back to the current topic', { skip }, async (t) => {
  const { edit, acme } = fixture(t);
  const answer = await edit({ topic: `missing/${acme.id}` });
  assert.equal(answer.status, 400);
  assert.match(answer.body, new RegExp(`value="payments/${acme.id}" selected`, 'u'));
});

test('an empty choice leaves a hand-written none line alone', async (t) => {
  const { read, edit } = handTypedTopic(t, 'none');
  assert.equal((await edit({ title: 'Updated', topic: '', revision: read().revision })).status, 303);
  assert.equal(read().data.topic, 'none');
});

test('an unknown topic displays a single line without hidden characters', { skip }, async (t) => {
  const { card, get } = handTypedTopic(t, 'Doc\u200bs\nteam');
  const answer = await get(`/cards/${card.id}/edit`);
  assert.match(answer.body, /<option value="\?"[^>]*>\s*Docs team ·/u);
});

test('a topic of another project brings the form back with everything typed', { skip }, async (t) => {
  const { edit, read, acme, orbit, form } = fixture(t);
  const answer = await edit({ title: 'New title', project: orbit.id, topic: `site/${acme.id}`, next: 'Call tomorrow' });
  assert.equal(answer.status, 400);
  assert.match(answer.body, /data-form-error/u);
  assert.match(answer.body, /value="New title"/u);
  assert.match(answer.body, /Call tomorrow/u);
  assert.match(answer.body, new RegExp(`value="${orbit.id}" selected`, 'u'));
  assert.match(answer.body, new RegExp(`value="site/${acme.id}" selected`, 'u'));
  assert.match(answer.body, new RegExp(`name="revision" value="${form.revision}"`, 'u'));
  assert.equal(read().revision, form.revision);
});

test('a new card is filed under the chosen topic and add another keeps it', { skip }, async (t) => {
  const { owner, acme, post, get, orbit } = fixture(t);
  const fields = { title: 'Check links', column: owner.config.columns[0].key, project: acme.id,
    topic: `site/${acme.id}`, again: '1' };
  const refused = await post('/cards', { ...fields, project: orbit.id, acceptance: 'Check all' });
  assert.equal(refused.status, 400);
  assert.match(refused.body, /Check all/u);
  assert.match(refused.body, /role="alert" data-form-error/u);
  const mismatch = await post('/cards', { ...fields, project: orbit.id, topic: `payments/${acme.id}` });
  assert.equal(mismatch.status, 400);
  const answer = await post('/cards', fields);
  assert.equal(answer.status, 303);
  const query = new URL(answer.headers.location, 'http://localhost').searchParams;
  assert.equal(resolve(owner, 'card', query.get('added')).data.topic, 'site');
  assert.equal(query.get('topic'), 'site');
  assert.match((await get(answer.headers.location)).body, new RegExp(`value="${fields.topic}" selected`, 'u'));
});

for (const ref of ['@projects/acme', '@projects/acme.md', 'unknown']) {
  test(`title edit preserves topic: ${ref}`, async (t) => {
    const { owner, card, acme, edit, read, cards } = fixture(t);
    const project = ref === 'unknown' ? acme.id : ref;
    const key = ref === 'unknown' ? 'missing' : 'payments';
    writeFileSync(join(owner.root, card.path),
      `---\nid: ${card.id}\ntitle: Invoice\nproject: "${project}"\ntopic: ${key}\n---\n`);
    const { topic } = cards.view('', card.id);
    assert.equal(topic, ref === 'unknown' ? '?' : `payments/${ref}`);
    assert.equal((await edit({ project, topic, title: 'Updated', revision: read().revision })).status, 303);
    assert.equal(read().data.topic, key);
  });
}

test('the project form renames, removes and adds in one write', async (t) => {
  const { post, acme, projectForm, owner } = fixture(t);
  const answer = await post(`/projects/${acme.id}`, { ...projectForm, 'topic:payments': 'Billing', 'topic:site': '',
    topicNew: 'Docs' });
  assert.equal(answer.status, 303);
  assert.deepEqual(readTopics(project.resolve(owner, acme.id).data.topics),
    [{ key: 'payments', label: 'Billing' }, { key: 'docs', label: 'Docs' }]);
  undo(owner);
  assert.equal(project.resolve(owner, acme.id).revision, projectForm.revision);
});

for (const [name, changes] of [
  ['open cards prevent removal', { 'topic:payments': '' }],
  ['original names cannot swap', { 'topic:payments': 'Site', 'topic:site': 'Payments' }],
  ['taken name', { topicNew: 'Site' }],
  ['long new name', { topicNew: 'x'.repeat(61) }],
]) test(name, async (t) => {
  const { post, acme, projectForm, owner } = fixture(t);
  assert.equal((await post(`/projects/${acme.id}`, { ...projectForm, title: 'Updated', ...changes })).status, 400);
  assert.equal(project.resolve(owner, acme.id).revision, acme.revision);
});

test('two renamed topics can swap and a long hand-written label survives even an old form', async (t) => {
  const { make, post, owner } = fixture(t);
  const long = 'x'.repeat(70);
  const item = make('Garden', { payments: 'Billing', site: 'Web', extra: long });
  const save = (fields) => post(`/projects/${item.id}`, { title: 'Plants', body: '', status: 'active',
    revision: project.resolve(owner, item.id).revision, ...fields });
  assert.equal((await save({})).status, 303);
  assert.equal((await save({ 'topic:payments': 'Web', 'topic:site': 'Billing', 'topic:extra': long })).status, 303);
  assert.equal((await save({ 'topic:extra': long, topicNew: 'Docs' })).status, 303);
  assert.deepEqual(project.resolve(owner, item.id).data.topics,
    { payments: 'Web', site: 'Billing', extra: long, docs: 'Docs' });
});

test('closed Topics for a project without topics and none on a new project', { skip }, async (t) => {
  const { get, make, acme } = fixture(t);
  assert.match((await get(`/projects/${acme.id}/edit`)).body, /<details[^>]* open[^>]*>[^]*name="topicNew"/u);
  const item = make('Garden', {});
  assert.match((await get(`/projects/${item.id}/edit`)).body, /<details(?![^>]*open)[^>]*>[^]*name="topicNew"/u);
  const fresh = await get('/projects/new');
  assert.equal(fresh.status, 200);
  assert.doesNotMatch(fresh.body, /name="topicNew"/u);
});

for (const id of ['external-42', 'P-ABC123']) {
  function external(t) {
    const f = fixture(t);
    writeFileSync(join(f.owner.root, f.acme.path),
      `---\nid: ${id}\ntitle: Acme\ntopics: {payments: Payments, site: Site}\n---\n`);
    writeFileSync(join(f.owner.root, f.card.path),
      `---\nid: ${f.card.id}\ntitle: Invoice\nproject: ${id}\ntopic: payments\n---\n`);
    return f;
  }
  test(`card page reads the topic of ${id}`, async (t) => {
    const { open, card } = external(t);
    const read = createRead({ open });
    assert.deepEqual((await read.card(card.id)).data.topic, { label: 'Payments', known: true });
  });
  test(`new card accepts a topic of ${id}`, async (t) => {
    const { owner, post } = external(t);
    const answer = await post('/cards', { title: 'Check', column: owner.config.columns[0].key,
      project: id, topic: `site/${id}`, again: '1' });
    assert.equal(answer.status, 303);
    const added = new URL(answer.headers.location, 'http://localhost').searchParams.get('added');
    assert.equal(resolve(owner, 'card', added).data.topic, 'site');
  });
  test(`edited card accepts a topic of ${id}`, async (t) => {
    const { edit, read } = external(t);
    assert.equal((await edit({ project: id, topic: `site/${id}`, revision: read().revision })).status, 303);
    assert.equal(read().data.topic, 'site');
  });
}

test('an in-use topic brings back the entire project edit form', { skip }, async (t) => {
  const { post, acme, projectForm } = fixture(t);
  const answer = await post(`/projects/${acme.id}`, { ...projectForm, title: 'Updated', status: 'paused', tone: '7',
    body: 'Updated description', 'topic:payments': '', 'topic:site': 'Web', topicNew: 'Docs' });
  assert.equal(answer.status, 400);
  assert.match(answer.body, /role="alert" data-form-error>An open card/u);
  assert.match(answer.body, /value="Updated"/u);
  assert.match(answer.body, /Updated description/u);
  assert.match(answer.body, /value="paused" selected/u);
  assert.match(answer.body, /value="7" checked/u);
  assert.match(answer.body, new RegExp(`name="revision" value="${projectForm.revision}"`, 'u'));
  assert.match(answer.body, /name="topic:payments" value(?:="")?>/u);
  assert.match(answer.body, /name="topic:site" value="Web"/u);
  assert.match(answer.body, /name="topicNew" value="Docs"/u);
});

for (const [topicNew, message] of [['None', 'A topic name'], ['Site', 'Another topic']]) {
  test(`refused topic ${topicNew} opens Topics with an alert`, { skip }, async (t) => {
    const { post, make } = fixture(t);
    const item = make('Garden', topicNew === 'None' ? {} : { site: 'Site' });
    const answer = await post(`/projects/${item.id}`, { title: item.title, status: 'active', body: '',
      revision: item.revision, topicNew });
    assert.equal(answer.status, 400);
    assert.match(answer.body, new RegExp(`role="alert" data-form-error>${message}`, 'u'));
    assert.match(answer.body, /<details[^>]* open[^>]*>[^]*name="topicNew"/u);
  });
}
