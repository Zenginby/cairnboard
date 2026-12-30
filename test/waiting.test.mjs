import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openContext } from '../core/context.mjs';
import { __setFsHooks } from '../core/fsx.mjs';
import { addCard, claimCard, commentCard, doneCard } from '../core/card.mjs';
import { resolve, update } from '../core/entity.mjs';
import { setFields } from '../core/frontmatter.mjs';
import { reconcileExternal } from '../core/changes.mjs';
import { CairnError } from '../core/errors.mjs';
import { ownerQuestions, waitingCards } from '../server/away.mjs';
import { createRead } from '../server/read.mjs';
import { createCards, mark } from '../server/cards.mjs';
import { createWrites } from '../server/writes.mjs';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { cookieName, csrfToken, mintCookie, siteHost } from '../server/session.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const key = Buffer.alloc(32, 5), port = 4332, instance = 'run-eeeeeeeeeeeeeeee';
const site = `${siteHost(key)}:${port}`;

function fixture(t) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-20T10:00:00Z');
  seedDataDir(dataDir, { home, register: false });
  const path = join(dataDir, '.cairn/config.json'), config = JSON.parse(readFileSync(path, 'utf8'));
  config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
  const save = () => writeFileSync(path, JSON.stringify(config));
  save();
  const opts = { dataDir, home, clock, env: {} };
  const open = () => openContext({ ...opts, mode: 'read' });
  const actor = (name = 'cli:worker') => openContext({ ...opts, mode: 'write', actor: name });
  const add = (title, fields = {}) => addCard(actor(), { title, column: 'backlog', ...fields }).entity.id;
  const get = () => waitingCards(open());
  const card = (id) => resolve(open(), 'card', id);
  const reader = createRead({ open, render: async () => ({ html: '' }) });
  let fail, beforeWrite;
  const cards = createCards({ key, port, open, openWrite: () => {
    if (fail) throw fail;
    beforeWrite?.();
    return actor('web:owner');
  } });
  const writes = createWrites({ key, port, routes: cards.routes });
  let view;
  const app = createApp({ root: dataDir, guard: createGuard({ key, port, instance, writable: writes.writable }),
    writes: writes.handle, handler(req, res, _next, locals) {
      assert.equal(req.url, '/waiting');
      view = locals.writeView;
      res.writeHead(view.status);
      res.end();
    } });
  const post = async (id, values, { csrf = true } = {}) => {
    view = undefined;
    const cookie = mintCookie(key, port);
    const body = Buffer.from(new URLSearchParams({ ...(csrf ? { csrf: csrfToken(key, port, cookie, 'card') } : {}),
      ...values }).toString());
    const req = new IncomingMessage(new Socket());
    Object.assign(req, { method: 'POST', url: `/cards/${id}/answer`, headers: {
      host: site, origin: `http://${site}`, 'sec-fetch-site': 'same-origin',
      cookie: `${cookieName(port)}=${cookie}`, 'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(body.length),
    } });
    req.push(body);
    req.push(null);
    const res = new ServerResponse(req);
    res.useChunkedEncodingByDefault = false;
    res.assignSocket(new Writable({ write(_chunk, _encoding, done) { done(); } }));
    const finished = new Promise((resolve) => res.once('finish', resolve));
    await app(req, res);
    await finished;
    return { status: res.statusCode, headers: res.getHeaders(), view };
  };
  return { opts, actor, open, add, get, card, reader, clock, config, save, post,
    fail: (error) => { fail = error; }, beforeWrite: (fn) => { beforeWrite = fn; } };
}

test('waiting includes needs and notification-only cards, with priority order and plain text', async (t) => {
  const f = fixture(t);
  const low = f.add('Low', { needs: 'Decide', priority: 'low' });
  const tagged = f.add('Tagged', { tags: ['waiting'] });
  const urgent = f.add('Urgent', { needs: '<b>Decide</b>', priority: 'urgent' });
  const important = f.add('Important', { needs: 'Decide', priority: 'important' });
  f.add('Done', { column: 'done', needs: 'Decide' });
  f.add('Archived', { column: 'archive', needs: 'Decide' });
  f.add('No question');
  mkdirSync(join(f.opts.dataDir, 'cards'), { recursive: true });
  writeFileSync(join(f.opts.dataDir, 'cards/no-id.md'), '---\ntitle: No id\nneeds: Question\ncolumn: backlog\n---\n');
  const { waiting, answered } = f.get();
  assert.deepEqual(waiting.map((item) => item.id), [urgent, important, tagged, null, low]);
  assert.deepEqual(answered, []);
  assert.equal(waiting[0].needs, '<b>Decide</b>');
  assert.equal(waiting[0].mark, mark('<b>Decide</b>'));
  assert.equal(waiting[2].needs, '');
  assert.equal(waiting[2].mark, mark(''));
  assert.ok(waiting.every((item) => Array.isArray(item.choices) && item.choices.length === 0));
  const items = waiting.map(({ path, projectRef, ...item }) => item);
  assert.deepEqual((await f.reader.waiting()).data, { waiting: items, answered });
  assert.deepEqual((await f.reader.home()).data.waiting,
    { total: 5, items: waiting.map(({ path, projectRef, ...item }) => ({ ...item,
      ref: `@${path.replace(/\.md$/iu, '')}`, projectInfo: null })) });
  const ctx = f.open();
  const questions = ownerQuestions(ctx);
  assert.deepEqual([...questions.keys()].sort(), [urgent, important, tagged, '@cards/no-id', low].sort());
  const board = await f.reader.board({ scope: 'owner' });
  for (const card of board.data.columns.flatMap((column) => column.cards)) {
    const question = waiting.find((item) => item.id === card.id);
    assert.equal(card.question !== null, question !== undefined, card.content.title);
    assert.deepEqual(card.question, question
      ? { needs: question.needs, choices: question.choices, multiChoice: question.multiChoice } : null);
  }
});

test('board questions disappear after an answer and return after an agent updates needs', async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.opts.dataDir, 'projects'), { recursive: true });
  const project = 'projects/alpha.md';
  writeFileSync(join(f.opts.dataDir, project), '---\nid: p-000001\ntitle: Alpha\n---\n');
  const id = f.add('Question', { project: 'p-000001', needs: 'Decide', choices: ['Green', 'Blue'], multiChoice: true });
  const question = async () => (await f.reader.board({ scope: 'owner' })).data.columns
    .flatMap((column) => column.cards).find((card) => card.id === id).question;
  assert.deepEqual(await question(), { needs: 'Decide', choices: ['Green', 'Blue'], multiChoice: true });
  const before = (await f.reader.home()).data;
  assert.equal(before.waiting.total, 1);
  assert.equal(before.projectCards[project].waiting, 1);
  assert.equal((await f.post(id, { text: 'Green', mark: f.get().waiting[0].mark })).status, 303);
  assert.equal(f.card(id).data.needs, 'Decide');
  assert.equal(await question(), null);
  const ctx = f.open();
  assert.equal(ownerQuestions(ctx).get(id).answer.text, 'Green');
  assert.deepEqual((await f.reader.waiting()).data.waiting, []);
  const after = (await f.reader.home()).data;
  assert.deepEqual(after.waiting, { total: 0, items: [] });
  assert.equal(after.projectCards[project].waiting, before.projectCards[project].waiting - 1);
  const updated = await runCli(['card', 'update', id, '--needs', 'Decide again', '--actor', 'worker', '--json'],
    { home: f.opts.home, data: f.opts.dataDir, clock: f.clock });
  assert.equal(updated.code, 0, updated.stderr);
  assert.deepEqual(await question(), { needs: 'Decide again', choices: [], multiChoice: false });
  assert.equal((await f.reader.waiting()).data.waiting[0].id, id);
  assert.equal((await f.reader.home()).data.waiting.total, 1);
});

test('duplicate card ids leave each file with its own question until the ids are repaired', async (t) => {
  const f = fixture(t);
  const project = 'projects/alpha.md';
  mkdirSync(join(f.opts.dataDir, 'projects'), { recursive: true });
  writeFileSync(join(f.opts.dataDir, project), '---\nid: p-000001\ntitle: Alpha\n---\n');
  mkdirSync(join(f.opts.dataDir, 'cards'), { recursive: true });
  const put = (name, fields) => writeFileSync(join(f.opts.dataDir, 'cards', `${name}.md`),
    `---\nid: c-000001\ntitle: ${name}\nproject: p-000001\n${fields}\n---\n`);
  put('First', 'column: backlog\nneeds: First question');
  put('Second', 'column: backlog\nneeds: Second question');
  put('Done', 'column: done\nneeds: Finished');
  put('Other', 'column: backlog');
  put('Tagged', 'column: backlog\ntags: [waiting]');
  const expected = [['First', 'First question'], ['Second', 'Second question'], ['Tagged', '']];
  assert.deepEqual(f.get().waiting.map((item) => [item.title, item.needs]), expected);
  assert.deepEqual((await f.reader.waiting()).data.waiting.map((item) => [item.title, item.needs]), expected);
  const home = (await f.reader.home()).data;
  assert.equal(home.waiting.total, 3);
  assert.deepEqual(home.waiting.items.map(({ ref }) => ref), ['@cards/First', '@cards/Second', '@cards/Tagged']);
  for (const { projectCards } of [home, (await f.reader.projects()).data]) {
    assert.equal(projectCards[project].waiting, expected.length);
    assert.deepEqual(projectCards[project].job, { kind: 'todo', id: 'c-000001', path: 'cards/Other.md',
      title: 'Other', date: null });
  }
  const board = await f.reader.board({ scope: 'owner' });
  assert.deepEqual(board.data.columns.flatMap((column) => column.cards)
    .map((card) => [card.content.title, card.question?.needs ?? null]),
  [['First', 'First question'], ['Other', null], ['Second', 'Second question'], ['Tagged', ''], ['Done', null]]);
});

test('waiting adds cleaned card details and claim expiry at the context time', (t) => {
  const f = fixture(t);
  mkdirSync(join(f.opts.dataDir, 'cards'), { recursive: true });
  const put = (name, fields, body = '') => {
    const lines = Object.entries({ title: name, tags: ['waiting'], ...fields })
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    writeFileSync(join(f.opts.dataDir, 'cards', `${name}.md`), `---\n${lines.join('\n')}\n---\n${body}`);
  };
  put('Expired', { now: ' Draft\u200b\ntext ', next: ' Check\ncopy ', assignee: ' worker\u200b\nteam ',
    lease: '2026-11-20T09:54:59Z' }, '## Acceptance\n\n- [x] First\n- [ ] Second\n');
  put('Live', { assignee: 'worker', lease: '2026-11-20T09:55:00Z' });
  put('Manual', { assignee: 'worker' });
  put('Malformed', { now: 7, next: ['later'], assignee: { name: 'worker' }, lease: '2026-11-20T09:54:59Z' });
  const details = ({ title, now, next, assignee, claimEnded, acceptance }) =>
    [title, now, next, assignee, claimEnded, acceptance];
  assert.deepEqual(f.get().waiting.map(details), [
    ['Expired', 'Draft text', 'Check copy', 'worker team', true, { done: 1, total: 2 }],
    ['Live', '', '', 'worker', false, { done: 0, total: 0 }],
    ['Malformed', '', '', null, false, { done: 0, total: 0 }],
    ['Manual', '', '', 'worker', false, { done: 0, total: 0 }],
  ]);
});

test('board reads the event log lazily and once per request for multiple owner comments', async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.opts.dataDir, 'projects'), { recursive: true });
  writeFileSync(join(f.opts.dataDir, 'projects/alpha.md'), '---\nid: p-000001\ntitle: Alpha\n---\n');
  writeFileSync(join(f.opts.dataDir, 'projects/beta.md'), '---\nid: p-000002\ntitle: Beta\n---\n');
  const first = f.add('First', { needs: 'Decide', project: 'p-000001' });
  const second = f.add('Second', { needs: 'Decide', project: 'p-000001' });
  f.add('Other', { needs: 'Decide', project: 'p-000002' });
  const log = join(f.open().root, '.cairn/events/2026-11.jsonl');
  let reads = 0;
  const trackReads = () => __setFsHooks({ openSync(path, ...args) {
    if (path === log) reads++;
    return openSync(path, ...args);
  } });
  t.after(() => __setFsHooks());
  trackReads();
  await f.reader.board({ scope: 'owner' });
  assert.equal(reads, 0);
  __setFsHooks();
  commentCard(f.actor('web:owner'), first, 'Yes');
  commentCard(f.actor('web:owner'), second, 'Yes');
  trackReads();
  await f.reader.board({ scope: 'owner', project: 'p-000002' });
  assert.equal(reads, 0, 'owner comments outside the selected board must not read the log');
  await f.reader.board({ scope: 'owner' });
  assert.equal(reads, 1);
  await f.reader.board({ scope: 'owner' });
  assert.equal(reads, 2, 'the next request reads a fresh event index');
});

test('waiting exposes ordered suggestions and omits malformed hand-edited lists', (t) => {
  const f = fixture(t);
  const id = f.add('Question', { needs: 'Decide', choices: ['Blue', 'Green'] });
  const choices = () => f.get().waiting.find((item) => item.id === id).choices;
  assert.deepEqual(choices(), ['Blue', 'Green']);
  const path = join(f.opts.dataDir, f.card(id).path);
  const edit = (patch) => writeFileSync(path, setFields(readFileSync(path, 'utf8'), patch));
  edit({ choices: [' Green ', 'Blue'] });
  assert.deepEqual(choices(), ['Green', 'Blue']);
  for (const value of ['Blue', { first: 'Blue' }, [], [false, 'Blue'], ['', 'Blue'], ['Blue', ' Blue '],
    ['a\nb', 'Blue'], ['a\u200bb', 'Blue'], ['x'.repeat(201)], ['1', '2', '3', '4', '5', '6']]) {
    edit({ choices: value });
    assert.deepEqual(choices(), [], JSON.stringify(value));
  }
  update(f.actor(), 'card', id, { now: 'Still waiting' });
  assert.deepEqual(choices(), []);
  edit({ choices: ['Blue'], needs: undefined, tags: ['waiting'] });
  assert.deepEqual(choices(), []);
});

test('owner answers survive claim and timer comments but agent updates reopen the question', (t) => {
  const f = fixture(t);
  const card = f.add('Question', { needs: 'Decide', choices: ['Yes'] });
  const timer = f.add('Timer', { needs: 'Decide', choices: ['Yes'] });
  const other = f.add('Other', { needs: 'Decide', choices: ['Yes'] });
  f.clock.advance(1000);
  commentCard(f.actor('web:owner'), timer, 'Pomodoro: 25 dk odak');
  commentCard(f.actor('web:owner'), card, 'Yes');
  commentCard(f.actor('cli:owner'), other, 'Agent named owner');
  assert.deepEqual(f.get().answered.map((item) => item.id), [card]);
  assert.equal(f.card(card).data.choices, undefined);
  assert.deepEqual(f.card(timer).data.choices, ['Yes']);
  assert.deepEqual(f.card(other).data.choices, ['Yes']);
  f.clock.advance(1000);
  claimCard(f.actor(), card);
  commentCard(f.actor('web:owner'), card, 'Pomodoro: 25 min focus');
  assert.deepEqual(f.get().answered[0].answer, { at: '2026-11-20T10:00:01.000Z', text: 'Yes' });
  f.clock.advance(1000);
  update(f.actor(), 'card', card, { now: 'Follow-up' });
  assert.deepEqual(f.get().answered, []);
  assert.ok(f.get().waiting.some((item) => item.id === card));
  f.clock.advance(1000);
  commentCard(f.actor('web:owner'), card, 'Again');
  f.config.features = { changeTrail: false };
  f.save();
  assert.ok(f.get().answered.some((item) => item.id === card));
  f.clock.advance(1000);
  commentCard(f.actor(), card, 'Follow-up');
  assert.ok(f.get().waiting.some((item) => item.id === card));
});

test('answer requires CSRF, preserves rejected drafts and accepts a comment on a claimed card', async (t) => {
  const f = fixture(t);
  const id = f.add('Question', { needs: 'Decide', choices: ['Yes', 'No'] });
  claimCard(f.actor(), id);
  const text = 'Yes, <b>continue</b>', values = { text, mark: f.get().waiting[0].mark };
  assert.equal((await f.post(id, values, { csrf: false })).status, 403);
  const conflict = await f.post(id, { ...values, mark: mark('Old question') });
  assert.equal(conflict.status, 409);
  assert.deepEqual(conflict.view, { url: '/waiting', id, text, mark: mark('Old question'),
    message: 'waiting.conflict', status: 409, title: 'card.conflictTitle' });
  const invalid = await f.post(id, { ...values, extra: 'extra' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.view.text, text);
  f.fail(new CairnError('locked', 'Busy'));
  const locked = await f.post(id, values);
  assert.equal(locked.status, 503);
  assert.equal(locked.view.message, 'waiting.busy');
  assert.equal(locked.view.text, text);
  assert.equal(locked.headers['retry-after'], '1');
  assert.deepEqual(f.card(id).data.choices, ['Yes', 'No']);
  f.fail(undefined);
  const success = await f.post(id, values);
  assert.equal(success.status, 303);
  assert.equal(success.headers.location, `/waiting?answered=${id}`);
  assert.equal(f.card(id).data.needs, 'Decide');
  assert.equal(f.card(id).data.choices, undefined);
  assert.deepEqual(f.get().answered[0].choices, []);
  const shown = await runCli(['card', 'show', id, '--json'],
    { home: f.opts.home, data: f.opts.dataDir, clock: f.clock });
  assert.equal(shown.code, 0);
  assert.ok(shown.json.data.content.body.includes(`owner: ${text}`));
  doneCard(f.actor(), id);
  const done = await f.post(id, values);
  assert.equal(done.status, 409);
  assert.equal(done.view.text, text);
});

test('answer uses the revision read while planning, preserving text on a concurrent edit', async (t) => {
  const f = fixture(t);
  const id = f.add('Question', { needs: 'Decide' });
  f.beforeWrite(() => update(f.actor(), 'card', id, { needs: 'Changed' }));
  const response = await f.post(id, { text: 'Yes', mark: mark('Decide') });
  assert.equal(response.status, 409);
  assert.equal(response.view.text, 'Yes');
  assert.equal(f.card(id).data.needs, 'Changed');
  assert.doesNotMatch(f.card(id).body, /owner: Yes/u);
});

test('answer cannot clear suggestions replaced concurrently for the same question', async (t) => {
  const f = fixture(t);
  const id = f.add('Question', { needs: 'Decide', choices: ['Yes'] });
  f.beforeWrite(() => update(f.actor(), 'card', id, { choices: ['No'] }));
  const response = await f.post(id, { text: 'Yes', mark: f.get().waiting[0].mark });
  assert.equal(response.status, 409);
  assert.equal(response.view.text, 'Yes');
  assert.deepEqual(f.card(id).data.choices, ['No']);
  assert.doesNotMatch(f.card(id).body, /owner: Yes/u);
});

test('answer refuses an uninitialised folder with the submitted text and without opening a write context', () => {
  const cards = createCards({ key, port,
    open: () => { throw new CairnError('validation', 'Initialization is required.'); },
    openWrite: () => assert.fail('nothing may be written') });
  const id = 'c-000000', text = 'Yes';
  const route = cards.routes.find((route) => route.path instanceof RegExp && route.path.test(`/cards/${id}/answer`));
  const result = route.run({ values: { text, mark: mark('Decide') }, params: { id } });
  assert.equal(result.status, 409);
  assert.equal(result.message, 'card.notReady');
  assert.deepEqual(result.view, { url: '/waiting', id, text, mark: mark('Decide'), message: 'card.notReady' });
});

test('answer detection uses events even without the trail, in sequence order', (t) => {
  const f = fixture(t);
  f.config.features = { changeTrail: false };
  f.save();
  const named = f.add('Agent named owner', { needs: 'Decide' });
  const same = f.add('Same time', { needs: 'Decide' });
  const backwards = f.add('Backwards clock', { needs: 'Decide' });
  commentCard(f.actor('cli:owner'), named, 'Agent');
  commentCard(f.actor('web:owner'), same, 'Yes');
  update(f.actor(), 'card', same, { now: 'Follow-up' });
  commentCard(f.actor('web:owner'), same, 'Pomodoro: 25 min focus');
  f.clock.advance(1000);
  commentCard(f.actor('web:owner'), backwards, 'Yes');
  f.clock.advance(-1000);
  update(f.actor(), 'card', backwards, { now: 'Follow-up' });
  assert.deepEqual(f.get().answered, []);
});

test('an external edit recorded after the answer that covered it leaves the card answered', (t) => {
  const f = fixture(t);
  const id = f.add('Late record');
  reconcileExternal(f.actor());
  f.clock.advance(1000);
  const path = join(f.opts.dataDir, resolve(f.open(), 'card', id).path);
  writeFileSync(path, readFileSync(path, 'utf8').replace('title:', 'needs: Decide\ntitle:'));
  commentCard(f.actor('web:owner'), id, 'Yes');
  f.clock.advance(1000);
  reconcileExternal(f.actor());
  assert.deepEqual(f.get().answered.map((item) => item.id), [id]);
  update(f.actor(), 'card', id, { now: 'Follow-up' });
  assert.deepEqual(f.get().waiting.map((item) => item.id), [id]);
});

test('answer keeps the repair and not-ready refusal messages and text', async (t) => {
  const f = fixture(t);
  const id = f.add('Question', { needs: 'Decide' });
  for (const [code, message] of [['duplicate_id', 'card.blocked'], ['unsupported_frontmatter', 'card.blocked'],
    ['format_too_new', 'card.notReady'], ['validation', 'card.notReady']]) {
    f.fail(new CairnError(code, 'Unavailable'));
    const response = await f.post(id, { text: 'Keep this', mark: mark('Decide') });
    assert.equal(response.status, 409);
    assert.equal(response.view.message, message);
    assert.equal(response.view.text, 'Keep this');
  }
});
