import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createCards } from '../server/cards.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { createRead } from '../server/read.mjs';
import { cookieName, csrfToken, mintCookie, siteHost, verifyCsrf } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { readEvents } from '../core/events.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { acceptanceItems } from '../core/frontmatter.mjs';
import { mark } from '../server/card-marks.mjs';
import { cardControls } from '../server/card-controls.mjs';
import { createHmac } from 'node:crypto';
import { readSettings, setConfig } from '../core/settings.mjs';
import { CairnError } from '../core/errors.mjs';
import { resolve, update } from '../core/entity.mjs';
import { addCard, checkCard, claimCard, commentCard, listCards, releaseCard } from '../core/card.mjs';
import { addEntry } from '../core/journal.mjs';
import * as project from '../core/project.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { integrationUnavailable, missingAppBuild } from './support/live.mjs';

// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4332, key = Buffer.alloc(32, 6), instance = 'run-cccccccccccccccc';
const site = `${siteHost(key)}:${port}`;
const built = existsSync(join(repo, 'dist/app/server/entry.mjs'));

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

function fixture(t, { handler, sourceDir, writeFolder } = {}) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  if (sourceDir) cpSync(sourceDir, dataDir, { recursive: true });
  else seedDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  let writeCalls = 0, writeError;
  const openWrite = () => {
    writeCalls += 1;
    if (writeError) throw writeError;
    return openContext({ mode: 'write', ...options, dataDir: writeFolder?.() ?? dataDir, actor: 'web:owner' });
  };
  const cards = createCards({ key, port, open, openWrite });
  const settings = createSettings({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: [...settings.routes, ...cards.routes] });
  const app = createApp({ root: repo, guard: createGuard({ key, port, instance, writable: writes.writable }),
    writes: writes.handle, handler: handler ?? ((req, res, next) => next()),
    locals: { cards, settings, cairn: createRead({ open, render: async (body) => renderMarkdown(body) }) } });
  const column = open().config.columns[1].key;
  const post = (fields = {}, { cookie = mintCookie(key, port), form = 'card', token, path = '/cards' } = {}) => {
    const values = path === '/cards'
      ? { title: 'Prepare the reading list', column, project: '', priority: '', ...fields } : fields;
    const present = Object.entries(values).filter(([, value]) => value !== undefined);
    return call(app, { method: 'POST', path,
      body: new URLSearchParams({ csrf: token ?? csrfToken(key, port, cookie, form),
        ...Object.fromEntries(present) }).toString(),
      headers: { origin: `http://${site}`, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded', cookie: `${cookieName(port)}=${cookie}` } });
  };
  const stored = () => readdirSync(dataDir, { recursive: true }).filter((path) => path.endsWith('.md')).sort()
    .map((path) => [path, readFileSync(join(dataDir, path), 'utf8')]);
  return { dataDir, options, open, openWrite, cards, app, column, post, stored, writeCalls: () => writeCalls,
    failWrites: (error) => { writeError = error; } };
}

test('a valid card add appends in the selected column and records web:owner', async (t) => {
  const f = fixture(t);
  const first = addCard(f.openWrite(), { title: 'Choose books', column: f.column });
  const selected = project.create(f.openWrite(), { title: 'Reading garden' });
  const response = await f.post({ title: '  Prepare the reading list  ',
    project: 'Reading garden', priority: 'urgent' });
  assert.equal(response.status, 303);
  const cards = listCards(f.open(), { column: f.column, includeDone: true });
  assert.equal(cards.length, 2);
  assert.equal(cards[0].id, first.entity.id);
  const card = cards[1];
  assert.equal(response.headers.location, `/board?added=${card.id}#card-${card.id}`);
  assert.equal(card.title, 'Prepare the reading list');
  assert.equal(card.data.column, f.column);
  assert.equal(card.data.project, selected.entity.id);
  assert.equal(card.data.priority, 'urgent');
  assert.ok(existsSync(join(f.dataDir, card.path)));
  const event = readEvents(f.open()).at(-1);
  assert.equal(event.op, 'card.create');
  assert.equal(event.actor, 'web:owner');
});

test('position places a new card at the top or end of its column and rejects invalid positions', async (t) => {
  const f = fixture(t);
  const empty = f.open().config.columns[0].key;
  const topEmpty = await f.post({ title: 'First in empty', column: empty, position: 'top' });
  assert.equal(topEmpty.status, 303);
  const emptyCards = listCards(f.open(), { column: empty, includeDone: true });
  assert.equal(emptyCards.length, 1);
  assert.equal(topEmpty.headers.location, `/board?added=${emptyCards[0].id}#card-${emptyCards[0].id}`);

  const first = addCard(f.openWrite(), { title: 'Initial card', column: f.column }).entity.id;
  const end = await f.post({ title: 'At end', position: 'end' });
  const omitted = await f.post({ title: 'Also at end' });
  const top = await f.post({ title: 'At top', position: 'top' });
  for (const response of [end, omitted, top]) assert.equal(response.status, 303);
  const cards = listCards(f.open(), { column: f.column, includeDone: true });
  assert.deepEqual(cards.map((card) => card.title), ['At top', 'Initial card', 'At end', 'Also at end']);
  assert.equal(top.headers.location, `/board?added=${cards[0].id}#card-${cards[0].id}`);

  const before = f.stored(), events = readEvents(f.open()), writes = f.writeCalls();
  for (const position of ['', 'middle', '__proto__']) {
    const response = await f.post({ position });
    assert.equal(response.status, 400, JSON.stringify(position));
    assert.match(response.body, /href="\/board"/u);
    assert.ok(!response.body.includes('card.invalidPosition'));
  }
  assert.equal(f.writeCalls(), writes);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
});

test('empty or omitted optional fields are not stored; boundary titles and all priorities are accepted', async (t) => {
  const f = fixture(t);
  for (const priority of ['', undefined, 'urgent', 'important', 'low']) {
    const response = await f.post({ title: 'x'.repeat(200), project: undefined, priority });
    assert.equal(response.status, 303);
    const card = listCards(f.open(), { column: f.column }).at(-1);
    assert.equal(card.data.project, undefined);
    assert.equal(card.data.priority, priority || undefined);
  }
});

test('invalid card fields return 400 without opening a write context or changing content or events', async (t) => {
  const f = fixture(t);
  const before = f.stored(), events = readEvents(f.open());
  const cases = [
    { title: '' }, { title: '  ' }, { title: undefined }, { title: 'x'.repeat(201) },
    { title: 'First\nSecond' }, { title: 'First\rSecond' }, { title: 'Trailing line\n' },
    { title: 'First\u2028Second' }, { title: 'First\u2029Second' }, { title: 'First\tSecond' },
    { title: 'First\u0085Second' }, { title: '\u200B' }, { title: 'Hid\u200Bden' }, { title: 'Right\u202Eleft' },
    { title: 'Bell\u0007' }, { title: 'Soft\u00ADhyphen' },
    { column: undefined }, { column: '' }, { column: 'missing-column' }, { column: '__proto__' },
    { project: 'missing-project' }, { priority: 'high' }, { extra: 'value' },
  ];
  for (const fields of cases) {
    const response = await f.post(fields);
    assert.equal(response.status, 400, JSON.stringify(fields));
    assert.match(response.body, /href="\/board"/u);
  }
  assert.equal(f.writeCalls(), 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
});

test('a new card takes the Now line, details and acceptance items; without them it is saved as before', async (t) => {
  const f = fixture(t);
  const plain = await f.post({ title: 'Plain card' });
  assert.equal(plain.status, 303);
  const bare = resolve(f.open(), 'card', plain.headers.location.match(/added=(c-[^#]+)/u)[1]);
  assert.equal(bare.data.now, undefined);
  assert.equal(bare.body.trim(), '');
  assert.deepEqual(acceptanceItems(bare.body), []);

  const response = await f.post({ title: 'Detailed card', now: '  Drafting\r\nthe list ', body: 'Notes\r\nmore notes',
    acceptance: 'First item\r\n\r\n  Second item  \n' });
  assert.equal(response.status, 303);
  const card = resolve(f.open(), 'card', response.headers.location.match(/added=(c-[^#]+)/u)[1]);
  assert.equal(card.data.now, 'Drafting the list');
  assert.match(card.body, /Notes\nmore notes/u);
  assert.deepEqual(acceptanceItems(card.body).map(({ text, checked }) => [text, checked]),
    [['First item', false], ['Second item', false]]);
  const only = await f.post({ title: 'Items only', acceptance: 'One' });
  assert.equal(only.status, 303);
});

test('add another reopens the new-card form in the same column and project; a plain post is unchanged', async (t) => {
  const f = fixture(t);
  const selected = project.create(f.openWrite(), { title: 'Reading garden' });
  const again = await f.post({ title: 'One', project: selected.entity.id, again: '1' });
  assert.equal(again.status, 303);
  const [one] = listCards(f.open(), { column: f.column, includeDone: true });
  assert.equal(again.headers.location, `/cards/new?column=${f.column}&project=${selected.entity.id}&added=${one.id}`);
  assert.equal(one.data.project, selected.entity.id);
  const noProject = await f.post({ title: 'Two', again: '1' });
  assert.match(noProject.headers.location, new RegExp(`^/cards/new\\?column=${f.column}&added=c-`, 'u'));
  const plain = await f.post({ title: 'Three', project: selected.entity.id });
  assert.match(plain.headers.location, /^\/board\?added=c-[0-9a-z]{6}#card-c-/u);
  const before = f.stored();
  assert.equal((await f.post({ title: 'Four', again: 'yes' })).status, 400);
  assert.deepEqual(f.stored(), before);
});

test('new card details are refused like the edit form refuses them', async (t) => {
  const f = fixture(t);
  const before = f.stored(), events = readEvents(f.open());
  const cases = [
    { now: 'x'.repeat(501) }, { now: 'Hid\u200Bden' }, { body: 'x'.repeat(5 * 1024 * 1024 + 1) },
    { acceptance: 'Hid\u200Bden' }, { acceptance: 'x'.repeat(501) },
    { acceptance: Array.from({ length: 51 }, (_, index) => `Item ${index}`).join('\n') }, { unknown: 'x' },
  ];
  for (const fields of cases) {
    const response = await f.post(fields);
    assert.equal(response.status, 400, JSON.stringify(Object.keys(fields)));
  }
  assert.equal(f.writeCalls(), 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
  const edit = await f.post({ title: 'Edit-form twin', now: 'x'.repeat(500) });
  assert.equal(edit.status, 303);
});

const addedId = (response) => response.headers.location.match(/added=(c-[^#]+)/u)[1];

test('acceptance items round-trip: every item is counted whether the details have a section, a fence or none',
  async (t) => {
    const f = fixture(t);
    const items = ['First', 'Second', 'Third'];
    const acceptance = items.join('\r\n');
    const bodies = ['', 'Plain notes', '## Acceptance\n\n- [ ] Already there\n\n## Links\n\nSee below',
      '## Acceptance\n\n- [x] Done early',
      'Intro\n\n```\ncode\n```\n', '---\nrule above\n', '\n\nLeading blanks   \n\n\n'];
    for (const body of bodies) {
      const response = await f.post({ title: 'Round trip', body, acceptance });
      assert.equal(response.status, 303, JSON.stringify(body));
      const card = resolve(f.open(), 'card', addedId(response));
      const before = acceptanceItems(body.trim() ? `${body.trim()}\n` : '').length;
      const found = acceptanceItems(card.body);
      assert.equal(found.length, before + items.length, JSON.stringify(body));
      assert.deepEqual(found.slice(before).map((item) => item.text), items);
      assert.ok(!card.body.startsWith('\n'), JSON.stringify(body));
    }
    // Only items: no blank line before the heading.
    const only = resolve(f.open(), 'card', addedId(await f.post({ title: 'Items only', acceptance: 'One' })));
    assert.equal(only.body, '## Acceptance\n\n- [ ] One\n');
    // A section that ends the details is extended, not repeated.
    const twice = resolve(f.open(), 'card', addedId(await f.post({ title: 'One section',
      body: '## Acceptance\n\n- [ ] Old', acceptance: 'New' })));
    assert.equal(twice.body.match(/## Acceptance/gu).length, 1);
  });

test('details that leave a code fence open refuse the acceptance items instead of losing them', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  for (const body of ['Notes\n```\nunclosed', 'Notes\n~~~\nunclosed']) {
    const response = await f.post({ title: 'Fenced', body, acceptance: 'Item' });
    assert.equal(response.status, 400);
    assert.match(response.body, /kod bloğu/u);
  }
  assert.equal(f.writeCalls(), 0);
  assert.deepEqual(f.stored(), before);
  // Without items the open fence is the owner's text and is kept.
  assert.equal((await f.post({ title: 'Fenced, no items', body: 'Notes\n```\nunclosed' })).status, 303);
});

test('the saved text of a new card stays within the size the edit form accepts', async (t) => {
  const f = fixture(t);
  const before = f.stored(), events = readEvents(f.open());
  const full = 'x'.repeat(5 * 1024 * 1024);
  const response = await f.post({ title: 'Too big', body: full, acceptance: 'One more' });
  assert.equal(response.status, 400);
  assert.match(response.body, /5 MiB/u);
  assert.equal(f.writeCalls(), 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
  // The file the index reads counts its front matter too: a body at the limit leaves no room for it.
  const events2 = readEvents(f.open()), writes = f.writeCalls();
  const nearly = await f.post({ title: 'Front matter overflow', body: full.slice(100) });
  assert.equal(nearly.status, 400);
  assert.match(nearly.body, /5 MiB/u);
  assert.equal(f.writeCalls(), writes);
  assert.deepEqual(readEvents(f.open()), events2);
  const fits = await f.post({ title: 'Fits with front matter', body: full.slice(20000) });
  assert.equal(fits.status, 303);
  const saved = readFileSync(join(f.dataDir, resolve(f.open(), 'card', addedId(fits)).path));
  assert.ok(saved.length <= 5 * 1024 * 1024);
});

test('a request over the new-card budget answers 413 without a write; CRLF-heavy details within it are accepted',
  async (t) => {
    const f = fixture(t);
    const before = f.stored(), events = readEvents(f.open());
    const huge = await f.post({ title: 'Huge', body: 'x'.repeat(6 * 5 * 1024 * 1024 + 6 * 105000 + 64 * 1024 + 10) });
    assert.equal(huge.status, 413);
    assert.equal(f.writeCalls(), 0);
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(readEvents(f.open()), events);
    // Every line break of a browser is CRLF: six encoded bytes for one saved byte.
    const lined = await f.post({ title: 'Many lines', body: '\r\n'.repeat(2 * 1024 * 1024), acceptance: 'One' });
    assert.equal(lined.status, 303);
  });

test('empty values from a closed details section behave as before; acceptance edge cases are refused',
  async (t) => {
  const f = fixture(t);
  const empty = await f.post({ title: 'Quick add', now: '', body: '', acceptance: '' });
  assert.equal(empty.status, 303);
  const card = resolve(f.open(), 'card', addedId(empty));
  assert.equal(card.data.now, undefined);
  assert.equal(card.body.trim(), '');
  const before = f.stored(), writes = f.writeCalls();
  for (const acceptance of ['Tab\tinside', 'Next\u0085line', 'x'.repeat(501), 'y'.repeat(100200)]) {
    const response = await f.post({ title: 'Refused', acceptance });
    assert.equal(response.status, 400, acceptance.slice(0, 12));
    assert.match(response.body, /Kabul maddelerini/u);
  }
  assert.equal(f.writeCalls(), writes);
  assert.deepEqual(f.stored(), before);
  const blanks = await f.post({ title: 'Blank lines', acceptance: `${'\n'.repeat(40000)}One${'\n'.repeat(40000)}` });
  assert.equal(blanks.status, 303);
});

test('editing accepts the same CRLF-heavy card that creating accepts', async (t) => {
  const f = actionFixture(t);
  const body = '\r\n'.repeat(4 * 1024 * 1024);
  assert.equal((await f.send('', { ...f.edit(), title: 'Retitled', body })).status, 303);
  // Saving only a new title sends the whole saved body back, as the edit form does.
  assert.equal((await f.send('', { ...f.edit(), title: 'Retitled again' })).status, 303);
});

test('a settings token or another session token cannot create a card', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  assert.equal((await f.post({}, { form: 'settings' })).status, 403);
  const cookie = mintCookie(key, port), other = mintCookie(key, port);
  const token = f.cards.view(`${cookieName(port)}=${cookie}`).csrf;
  assert.equal((await f.post({}, { cookie: other, token })).status, 403);
  assert.equal(verifyCsrf(key, port, other, token, 'card'), false);
  assert.equal(verifyCsrf(key, port, cookie, token, 'card'), true);
  assert.equal(f.cards.view(null).csrf, '');
  assert.equal(f.writeCalls(), 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), []);
});

test('the guard still decides who may post a card: session, origin, fetch site and the exact target', async (t) => {
  const f = fixture(t);
  const cookie = mintCookie(key, port);
  const body = new URLSearchParams({ csrf: csrfToken(key, port, cookie, 'card'), title: 'A', column: f.column })
    .toString();
  const good = { origin: `http://${site}`, 'sec-fetch-site': 'same-origin',
    'content-type': 'application/x-www-form-urlencoded', cookie: `${cookieName(port)}=${cookie}` };
  const cases = [
    ['no session', '/cards', { ...good, cookie: undefined }, 401],
    ['no Origin', '/cards', { ...good, origin: undefined }, 403],
    ['another Origin', '/cards', { ...good, origin: 'http://evil.test' }, 403],
    ['cross-site fetch', '/cards', { ...good, 'sec-fetch-site': 'cross-site' }, 403],
    ['a query string', '/cards?x=1', good, 405],
    ['a trailing slash', '/cards/', good, 405],
  ];
  for (const [name, path, all, status] of cases) {
    const headers = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
    assert.equal((await call(f.app, { method: 'POST', path, headers, body })).status, status, name);
  }
  assert.equal(f.writeCalls(), 0);
  assert.equal((await call(f.app, { method: 'POST', path: '/cards', headers: good, body })).status, 303);
});

test('a data folder that is not ready answers 409 on the form data and the write, not a field error', async (t) => {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  const open = () => openContext({ mode: 'read', dataDir, home, env: {}, clock });
  const cards = createCards({ key, port, open, openWrite: () => assert.fail('nothing may be written') });
  const cookie = mintCookie(key, port);
  const view = cards.view(`${cookieName(port)}=${cookie}`);
  assert.equal(view.state, 'notReady');
  assert.equal(view.columns, undefined);
  const result = cards.routes[0].run({ values: { title: 'A', column: 'todo' }, params: {} });
  assert.deepEqual([result.status, result.title], [409, 'state.notReadyTitle']);
});

test('the form lists projects without a status and the write accepts the id the form sends', async (t) => {
  const f = fixture(t);
  const plain = project.create(f.openWrite(), { title: 'Reading garden' });
  const file = join(f.dataDir, plain.entity.path);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^status: .*\n/mu, ''));
  const paused = project.create(f.openWrite(), { title: 'Winter drawings', status: 'paused' });
  const view = f.cards.view(null);
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.projects.map((item) => item.id), [plain.entity.id]);
  assert.ok(!view.projects.some((item) => item.id === paused.entity.id));
  assert.equal((await f.post({ project: plain.entity.id })).status, 303);
  assert.equal(listCards(f.open(), { column: f.column }).at(-1).data.project, plain.entity.id);
});

test('the built card form has its session token, selected column and active projects; board links have anchors',
  async (t) => {
    if (!built) return integrationUnavailable(t, missingAppBuild);
    const { handler } = await import('../dist/app/server/entry.mjs');
    const f = fixture(t, { handler });
    const active = project.create(f.openWrite(), { title: 'Reading garden' });
    const paused = project.create(f.openWrite(), { title: 'Winter drawings', status: 'paused' });
    const archived = project.create(f.openWrite(), { title: 'Old sketches', status: 'archived' });
    const cookie = mintCookie(key, port);
    const headers = { cookie: `${cookieName(port)}=${cookie}` };
    const page = await call(f.app, { path: `/cards/new?column=${f.column}`, headers });
    assert.equal(page.status, 200);
    assert.equal(page.headers['referrer-policy'], 'same-origin');
    assert.match(page.body, /<meta name="referrer" content="same-origin"/u);
    assert.match(page.body, /<form class="card-form card-edit-form" method="post" action="\/cards"/u);
    assert.match(page.body, /name="title"[^>]*required[^>]*maxlength="200"/u);
    // The empty-title message is in the markup but hidden; the page has its Cancel link and no New card button.
    assert.match(page.body,
      /<p class="card-title-error" id="card-title-error"[^>]*data-card-title-error hidden>\s*Kartın bir başlığı/u);
    assert.match(page.body, /data-card-panel-cancel>[^<]+<\/a>/u);
    assert.ok(!page.body.includes('data-new-card-fab'));
    assert.ok(!page.body.includes('data-card-dialog'));
    // The quick add stays one line: the details sit in a closed <details> with labelled fields.
    assert.match(page.body, /<details class="card-details">\s*<summary>[^<]+<\/summary>/u);
    assert.ok(!/<details[^>]* open/u.test(page.body));
    for (const name of ['now', 'body', 'acceptance']) {
      const field = new RegExp(`<label[^>]*for="card-${name}"[\\s\\S]*?<textarea id="card-${name}"`
        + `[^>]*name="${name}"`, 'u');
      assert.match(page.body, field);
    }
    const token = page.body.match(/name="csrf" value="([^"]+)"/u)?.[1];
    assert.ok(verifyCsrf(key, port, cookie, token, 'card'));
    assert.equal(verifyCsrf(key, port, cookie, token, 'settings'), false);
    assert.ok(page.body.includes(`value="${f.column}" selected`));
    assert.match(page.body, /name="position"[^>]*>[\s\S]*value="end" selected[\s\S]*value="top"/u);
    assert.ok(page.body.includes(`value="${active.entity.id}"`));
    assert.ok(!page.body.includes(paused.entity.id));
    assert.ok(!page.body.includes(archived.entity.id));
    const other = mintCookie(key, port);
    const otherPage = await call(f.app, { path: '/cards/new?column=unknown',
      headers: { cookie: `${cookieName(port)}=${other}` } });
    assert.ok(otherPage.body.includes(`value="${f.open().config.columns[0].key}" selected`));
    const otherToken = otherPage.body.match(/name="csrf" value="([^"]+)"/u)?.[1];
    assert.ok(verifyCsrf(key, port, other, otherToken, 'card'));
    assert.notEqual(otherToken, token);
    const added = await f.post();
    // Every configured column, not the grouped lanes, so each one shows its own add link.
    const board = await call(f.app, { path: '/board?columns=all', headers });
    assert.equal(board.status, 200);
    assert.ok(board.body.includes(`id="${added.headers.location.split('#')[1]}"`));
    for (const column of f.open().config.columns) {
      assert.ok(board.body.includes(`href="/cards/new?column=${encodeURIComponent(column.key)}"`));
    }
    // Every page with the quick-note button also has the New card button and the card dialog.
    assert.match(board.body, /<a class="quick-fab" href="\/cards\/new" data-new-card-fab aria-keyshortcuts="C">/u);
    assert.ok(board.body.includes('data-quick-note-fab'));
    assert.match(board.body, /<dialog[^>]*data-card-dialog[^>]*data-card-board/u);
    // The dialog can be widened for long Markdown and tables (#157); it starts narrow until the browser remembers.
    const wide = board.body.match(/<button[^>]*data-card-dialog-wide[^>]*>([^<]*)<\/button>/u);
    assert.ok(wide, 'the card dialog has a Wide view button');
    assert.match(wide[0], /type="button"/u);
    assert.match(wide[0], /aria-pressed="false"/u);
    assert.equal(wide[1].trim(), 'Geniş görünüm');
    const home = await call(f.app, { path: '/', headers });
    assert.ok(home.body.includes('data-new-card-fab'));
    assert.match(home.body, /<dialog[^>]*data-card-dialog/u);
    assert.ok(!/<dialog[^>]*data-card-dialog[^>]*data-card-board/u.test(home.body));
    const noteNew = await call(f.app, { path: '/notes/new', headers });
    assert.ok(!noteNew.body.includes('data-new-card-fab'));
    const projectPage = await call(f.app, { path: `/projects/${active.entity.id}`, headers });
    assert.equal(projectPage.status, 200);
    const addHref = `/cards/new?project=${active.entity.id}`;
    assert.ok(projectPage.body.includes(`<a class="quick-fab" href="${addHref}" data-new-card-fab`));
    assert.ok(projectPage.body.includes(
      `class="action-link project-add-card" href="${addHref}" data-card-new>Kartı ekle`));
  });

test('board project values select a project on the new card form; invalid values fall back', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = fixture(t, { handler });
  const active = project.create(f.openWrite(), { title: 'Reading garden' });
  const legacy = project.create(f.openWrite(), { title: 'Map room' });
  const file = join(f.dataDir, legacy.entity.path);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^id: .*\n/mu, ''));
  const legacyRef = f.cards.view(null).projects.find((item) => item.path === legacy.entity.path).ref;
  const headers = { cookie: `${cookieName(port)}=${mintCookie(key, port)}` };
  assert.equal((await f.post({ project: legacyRef })).status, 303);
  const board = await call(f.app, { path: '/board', headers });
  assert.equal(board.status, 200);
  const boardOption = board.body.match(/<option value="([^"]*)">Map room<\/option>/u)?.[1];
  assert.equal(boardOption, legacyRef);
  assert.ok(board.body.includes(`data-card-project="${boardOption}"`));
  for (const [requested, expected] of [[active.entity.id, active.entity.id], [`@${legacy.entity.path}`, legacyRef]]) {
    const params = new URLSearchParams({ columns: 'all', project: requested });
    const scoped = await call(f.app, { path: `/board?${params}`, headers });
    assert.equal(scoped.status, 200);
    assert.doesNotMatch(scoped.body, /data-board-project(?:[\s=>])/u);
    const href = `/cards/new?column=${encodeURIComponent(f.column)}&amp;project=${encodeURIComponent(expected)}`;
    assert.ok(scoped.body.includes(`<a class="action-link column-add" href="${href}"`));
  }
  for (const [requested, expected] of [
    [active.entity.id, active.entity.id], [boardOption, legacyRef], ['missing-project', ''], ['', ''], [null, ''],
  ]) {
    const params = new URLSearchParams({ column: f.column });
    if (requested !== null) params.set('project', requested);
    const page = await call(f.app, { path: `/cards/new?${params}`, headers });
    assert.equal(page.status, 200);
    const options = page.body.match(/<select id="card-project"[^>]*>(.*?)<\/select>/su)?.[1] ?? '';
    const selected = [...options.matchAll(/<option value="([^"]*)" selected>/gu)].map((match) => match[1]);
    assert.deepEqual(selected, [expected]);
    assert.ok(page.body.includes(`value="${f.column}" selected`));
    assert.match(page.body, /name="position"[^>]*>[\s\S]*value="end" selected[\s\S]*value="top"/u);
  }
});

const actionBody = '# Plan\n\n## Acceptance\n\n- [ ] Choose books\n- [x] Read the list\n\n'
  + '## Comments\n\n- Earlier note\n';
let actionTemplate = null;

before(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-cards-tpl-')));
  const dataDir = join(base, 'data'), home = join(base, 'home');
  const clock = fixedClock('2026-11-08T12:00:00Z');
  seedDataDir(dataDir, { home, env: {}, clock, register: false });
  const options = { dataDir, home, env: {}, clock };
  const column = openContext({ mode: 'read', ...options }).config.columns[1].key;
  const added = addCard(openContext({ mode: 'write', ...options, actor: 'web:owner' }),
    { title: 'Reading plan', column }, actionBody);
  actionTemplate = { base, dataDir, id: added.entity.id };
});

after(() => {
  if (actionTemplate) rmSync(actionTemplate.base, { recursive: true, force: true });
});

function actionFixture(t, options = {}) {
  const f = fixture(t, { ...options, sourceDir: actionTemplate.dataDir });
  const body = actionBody;
  const id = actionTemplate.id;
  const current = () => resolve(f.open(), 'card', id);
  const edit = () => ({ title: 'Revised plan', project: '', priority: '', now: '', next: '', needs: '', body,
    revision: current().revision });
  const send = (suffix, fields, options = {}) => f.post(fields, { path: `/cards/${id}${suffix}`, ...options });
  // What the page's check form sends for item `n`: its number, the wanted state and the mark of its text.
  const check = (n, checked) => ({ n: String(n), checked, mark: f.cards.view(null, id).items[n - 1].mark });
  return { ...f, id, body, current, edit, send, check };
}

test('editing saves mapped fields and the complete Markdown, clears empty options and records web:owner', async (t) => {
  const f = actionFixture(t);
  const selected = project.create(f.openWrite(), { title: 'Reading garden' });
  const body = `# Changed\n\n${'Some text\n'.repeat(8000)}\u200b\n`;
  const response = await f.send('', { ...f.edit(), title: '  Revised plan  ',
    priority: 'important', project: 'Reading garden', body });
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, `/cards/${f.id}`);
  assert.equal(f.current().title, 'Revised plan');
  assert.equal(f.current().data.project, selected.entity.id);
  assert.equal(f.current().data.priority, 'important');
  assert.equal(f.current().body, body, 'no truncation or hidden-character stripping in the body');
  assert.equal(readEvents(f.open()).at(-1).op, 'card.update');
  assert.equal(readEvents(f.open()).at(-1).actor, 'web:owner');
  assert.equal((await f.send('', { ...f.edit(), body: '' })).status, 303);
  assert.equal(f.current().body, '');
  assert.equal(f.current().data.priority, undefined);
  assert.equal(f.current().data.project, undefined);
});

test('Pomodoro completion checks the folder and feature, uses the done role and requires CSRF', async (t) => {
  const f = actionFixture(t);
  const scope = createHmac('sha256', key).update('pomodoro:v1|' + f.open().root).digest('hex');
  const writes = f.writeCalls();
  assert.equal((await f.send('/complete', { scope })).status, 409, 'the feature must be enabled');
  assert.equal(f.writeCalls(), writes);
  setConfig(f.openWrite(), { changes: { extensions: { focusWorkspace: true } },
    expectedRevision: readSettings(f.open()).revision });
  const enabledWrites = f.writeCalls();
  const before = f.stored();
  assert.equal((await f.send('/complete', { scope: '0'.repeat(64) })).status, 409);
  assert.equal((await f.send('/complete', { scope }, { token: 'invalid' })).status, 403);
  assert.equal((await f.send('/complete', { scope, column: 'done' })).status, 400);
  assert.equal(f.writeCalls(), enabledWrites, 'refusals never open a write context');
  assert.deepEqual(f.stored(), before);
  assert.equal((await f.send('/comment', { scope: '', text: 'Focus' })).status, 409);
  assert.equal((await f.send('/comment', { scope, text: 'Focus' })).status, 303);
  assert.equal(readEvents(f.open()).at(-1).op, 'card.comment');
  const body = f.current().body;
  const response = await f.send('/complete', { scope });
  assert.equal(response.status, 303);
  const target = f.open().config.columns.find((column) => column.role === 'done' && column.hidden !== true);
  assert.equal(f.current().data.column, target.key);
  assert.equal(f.current().body, body);
  assert.equal(readEvents(f.open()).at(-1).op, 'card.move');
  const saved = f.stored();
  assert.equal((await f.send('/complete', { scope })).status, 303);
  assert.deepEqual(f.stored(), saved, 'repeating an acknowledged completion does not modify the card again');
});

test('scoped completion and comment refuse a folder switch when opening for write', async (t) => {
  let folder;
  const f = actionFixture(t, { writeFolder: () => folder });
  const other = actionFixture(t);
  for (const source of [f, other]) {
    setConfig(source.openWrite(), { changes: { extensions: { focusWorkspace: true } },
      expectedRevision: readSettings(source.open()).revision });
  }
  const scope = createHmac('sha256', key).update('pomodoro:v1|' + f.open().root).digest('hex');
  folder = other.dataDir;
  const before = other.stored();
  assert.equal((await f.send('/complete', { scope })).status, 409);
  assert.equal((await f.send('/comment', { scope, text: 'Focus' })).status, 409);
  assert.deepEqual(other.stored(), before);
});

test('moving appends to the target column; checking and commenting preserve the other content', async (t) => {
  const f = actionFixture(t);
  const column = f.open().config.columns[0].key;
  const first = addCard(f.openWrite(), { title: 'Earlier card', column });
  for (const [suffix, fields, op] of [
    ['/move', { column }, 'card.move'],
    ['/check', f.check(1, 'on'), 'card.check'],
    ['/check', f.check(2, 'off'), 'card.check'],
    ['/comment', { text: '  Another thought\nwith a second line  ' }, 'card.comment'],
  ]) {
    const response = await f.send(suffix, fields);
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, `/cards/${f.id}${suffix === '/comment' ? '#comments' : ''}`);
    assert.equal(readEvents(f.open()).at(-1).op, op);
    assert.equal(readEvents(f.open()).at(-1).actor, 'web:owner');
  }
  assert.deepEqual(listCards(f.open(), { column, includeDone: true }).map((card) => card.id), [first.entity.id, f.id]);
  assert.equal(f.current().body, f.body.replace('- [ ] Choose', '- [x] Choose').replace('- [x] Read', '- [ ] Read')
    + '- 2026-11-08T12:00:00.000Z owner: Another thought with a second line\n');
});

test('moving accepts exactly one position reference in the destination column', async (t) => {
  const f = actionFixture(t);
  const column = f.open().config.columns[0].key;
  const first = addCard(f.openWrite(), { title: 'First card', column }).entity.id;
  const last = addCard(f.openWrite(), { title: 'Last card', column }).entity.id;
  const ids = () => listCards(f.open(), { column, includeDone: true }).map((card) => card.id);
  const before = await f.send('/move', { column, before: first });
  assert.equal(before.status, 303);
  assert.equal(before.headers.location, `/cards/${f.id}`);
  assert.deepEqual(ids(), [f.id, first, last]);
  const after = await f.send('/move', { column, after: first });
  assert.equal(after.status, 303);
  assert.equal(after.headers.location, `/cards/${f.id}`);
  assert.deepEqual(ids(), [first, f.id, last]);
});

test('move rejects invalid, missing, foreign and self references before opening a write context', async (t) => {
  const f = actionFixture(t);
  const column = f.open().config.columns[0].key;
  const foreign = addCard(f.openWrite(), { title: 'Other column', column }).entity.id;
  const before = f.stored(), events = readEvents(f.open()), writes = f.writeCalls();
  for (const fields of [
    { column, before: foreign, after: foreign }, { column: f.column, before: foreign },
    { column: f.column, after: foreign }, { column, before: 'c-000000' }, { column, after: 'c-000000' },
    { column, before: '../card' }, { column, after: '' }, { column: f.column, before: f.id },
    { before: foreign }, { column, before: foreign, extra: 'unexpected' },
  ]) {
    assert.equal((await f.send('/move', fields)).status, 400, JSON.stringify(fields));
  }
  assert.equal(f.writeCalls(), writes);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
});

test('a positioned move of a claimed card returns 409 without changing its position', async (t) => {
  const f = actionFixture(t);
  const anchor = addCard(f.openWrite(), { title: 'Anchor', column: f.column }).entity.id;
  claimCard(openContext({ mode: 'write', ...f.options, actor: 'agent:reader' }), f.id);
  const before = f.stored();
  const response = await f.send('/move', { column: f.column, before: anchor });
  assert.equal(response.status, 409);
  assert.match(response.body, /Kart bir ajanda/u);
  assert.deepEqual(f.stored(), before);
});

test('all action fields are strict and invalid requests do not open a write context or change files or events',
  async (t) => {
    const f = actionFixture(t);
    const edit = f.edit();
    const actions = [
      ['', edit, [
        { title: '' }, { title: ' ' }, { title: 'x'.repeat(201) }, { title: 'New\nline' },
        { title: 'Hidden\u200btitle' }, { title: 'New\tline' }, { title: 'New\rline' },
        { title: 'Soft\u00adhyphen' }, { title: 'Bell\u0007' }, { title: 'Right\u202eleft' },
        { title: 'New\u0085line' }, { title: 'New\u2028line' }, { title: 'New\u2029line' },
        { priority: 'high' }, { project: 'missing-project' }, { revision: '' }, { revision: 'f'.repeat(15) },
        { revision: 'z'.repeat(16) }, { body: 'x'.repeat(5 * 1024 * 1024 + 1) },
      ]],
      ['/move', { column: f.column }, [{ column: '' }, { column: 'missing' }, { column: '__proto__' }]],
      ['/check', f.check(1, 'on'), [
        { n: '0' }, { n: '-1' }, { n: '1.5' }, { n: '01' }, { n: '1e0' }, { n: ' 1' },
        { n: '9007199254740992' }, { mark: '' }, { mark: 'z'.repeat(16) }, { mark: 'A'.repeat(16) },
        { checked: '' }, { checked: 'yes' },
      ]],
      ['/comment', { text: 'A thought' }, [{ text: '' }, { text: ' \n ' }, { text: 'x'.repeat(2001) }]],
    ];
    const before = f.stored(), events = readEvents(f.open()), writes = f.writeCalls();
    for (const [suffix, valid, invalid] of actions) {
      const missing = Object.keys(valid).map((field) => ({ [field]: undefined }));
      for (const fields of [...invalid, ...missing, { extra: 'unexpected' }]) {
        const response = await f.send(suffix, { ...valid, ...fields });
        assert.equal(response.status, 400, `${suffix}: ${Object.keys(fields)}`);
        assert.ok(response.body.includes(`href="/cards/${f.id}"`));
        assert.ok(!response.body.includes('card.invalid'), 'the card-specific message is translated');
      }
    }
    assert.equal(f.writeCalls(), writes);
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(readEvents(f.open()), events);
  });

test('the CRLF line breaks a browser submits do not change the line endings of the file', async (t) => {
  const f = actionFixture(t), crlf = (text) => text.replaceAll('\n', '\r\n');
  assert.equal((await f.send('', { ...f.edit(), body: crlf(f.body) })).status, 303);
  assert.equal(f.current().body, f.body, 'an unchanged form leaves an LF body as it was');
  const file = join(f.dataDir, f.current().path);
  writeFileSync(file, crlf(readFileSync(file, 'utf8')));
  for (const body of [f.body, crlf(f.body)]) {
    assert.equal((await f.send('', { ...f.edit(), body })).status, 303);
    assert.equal(f.current().body, crlf(f.body), 'a CRLF file stays CRLF');
  }
  const text = crlf(`${'a'.repeat(999)}\n${'b'.repeat(1000)}`);
  assert.equal((await f.send('/comment', { text })).status, 303, 'a line break counts once, as in the form');
  assert.equal((await f.send('/comment', { text: `${text}c` })).status, 400);
});

test('a card held by an agent answers 409 with its own page for edit, move and check; comments still work',
  async (t) => {
    const f = actionFixture(t);
    claimCard(openContext({ mode: 'write', ...f.options, actor: 'agent:reader' }), f.id);
    const before = f.stored(), events = readEvents(f.open());
    const column = f.open().config.columns[0].key;
    for (const [suffix, fields] of [['', f.edit()], ['/move', { column }], ['/check', f.check(1, 'on')]]) {
      const response = await f.send(suffix, fields);
      assert.equal(response.status, 409, suffix);
      assert.match(response.body, /Kart bir ajanda/u);
      assert.ok(response.body.includes(`href="/cards/${f.id}"`));
    }
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(readEvents(f.open()), events);
    assert.equal((await f.send('/comment', { text: 'Please also read the appendix.' })).status, 303);
  });

test('stale edits answer 409 with a card warning and leave files and events unchanged', async (t) => {
  const f = actionFixture(t), stale = f.edit();
  update(f.openWrite(), 'card', f.id, { title: 'Changed elsewhere' });
  const before = f.stored(), events = readEvents(f.open());
  const response = await f.send('', stale);
  assert.equal(response.status, 409);
  assert.match(response.body, /Kart başka yerde değişti/u);
  assert.ok(response.body.includes(`href="/cards/${f.id}"`));
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(readEvents(f.open()), events);
});

test('every action handles missing cards, wrong-form tokens, exact targets, conflicts and locked writes', async (t) => {
  const f = actionFixture(t);
  for (const [suffix, fields] of [
    ['', f.edit()], ['/move', { column: f.column }],
    ['/check', f.check(1, 'on')], ['/comment', { text: 'A thought' }],
  ]) {
    f.failWrites(undefined);
    const before = f.stored(), events = readEvents(f.open()), writes = f.writeCalls();
    assert.equal((await f.send(suffix, fields, { path: `/cards/c-000000${suffix}` })).status, 404);
    const forbidden = await f.send(suffix, fields, { form: 'settings' });
    assert.equal(forbidden.status, 403);
    assert.ok(forbidden.body.includes(`href="/cards/${f.id}"`), 'even pre-run refusals link to this card');
    assert.equal((await f.send(suffix, fields, { path: `/cards/${f.id}${suffix}?x=1` })).status, 405);
    assert.equal(f.writeCalls(), writes);
    for (const [code, status] of [['conflict', 409], ['locked', 503], ['duplicate_id', 409],
      ['unsupported_frontmatter', 409]]) {
      f.failWrites(new CairnError(code, 'Test refusal.'));
      const response = await f.send(suffix, fields);
      assert.equal(response.status, status);
      if (code === 'conflict') assert.match(response.body, /Kart başka yerde değişti/u);
      if (code === 'locked') assert.equal(response.headers['retry-after'], '1');
      if (status === 409 && code !== 'conflict') assert.match(response.body, /Kart dosyası onarım istiyor/u);
    }
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(readEvents(f.open()), events);
  }
});

test('all actions refuse an uninitialised data folder before opening a write context', (t) => {
  const dataDir = tempDir(t), home = tempDir(t);
  const cards = createCards({ key, port,
    open: () => openContext({ mode: 'read', dataDir, home, env: {}, clock: fixedClock('2026-11-08T12:00:00Z') }),
    openWrite: () => assert.fail('nothing may be written') });
  const values = [
    { title: 'Reading plan', project: '', priority: '', now: '', next: '', needs: '', body: '',
      revision: 'a'.repeat(16) },
    { column: 'todo' }, { scope: 'a'.repeat(64) }, {}, {},
    { revision: 'a'.repeat(16) }, { n: '1', checked: 'on', mark: 'a'.repeat(16) },
    { text: 'A thought' }, { text: 'An answer', mark: 'a'.repeat(16) },
  ];
  for (const [index, route] of cards.routes.slice(1).entries()) {
    const response = route.run({ values: values[index], params: { id: 'c-000000' } });
    assert.deepEqual([response.status, response.message], [409, 'card.notReady']);
  }
});

const buttons = /<button class="card-check"[^]*?<\/button>/gu;
const items = (body) => acceptanceItems(body);

test('acceptance controls preserve renderer labels and leave other Markdown checkboxes read-only', () => {
  const body = '- [ ] Outside\n\n## Acceptance\n\n- [ ] **Choose** > <tag> & "books"\n  - [x] Nested\n\n'
    + '```md\n- [ ] Code task\n```\n\n- [ ]\n\n## Other\n\n- [ ] Outside again\n';
  const rendered = renderMarkdown(body).html;
  const controls = cardControls(rendered, items(body));
  assert.deepEqual([...controls.wired], [1, 2]);
  assert.equal((controls.html.match(buttons) ?? []).length, 2);
  for (const label of rendered.match(/aria-label="[^"]*"/gu).slice(1, 3)) {
    assert.ok(controls.html.includes(label));
  }
  assert.match(controls.html, /form="card-check-1" role="checkbox" aria-checked="false"/u);
  assert.match(controls.html, /form="card-check-2" role="checkbox" aria-checked="true"/u);
  assert.equal((controls.html.match(/<input/gu) ?? []).length, 2);
  assert.deepEqual(cardControls(null, items(body)), { html: null, wired: new Set() });
  assert.equal(cardControls('<p>No checkboxes</p>', items(body)).html, '<p>No checkboxes</p>');
  assert.equal(cardControls(rendered, []).html, rendered);
});

test('acceptance controls change real checkbox tags only, whatever link titles and labels contain', () => {
  const body = "## Acceptance\n\n[l](http://a '<input aria-label=')\n\n- [ ] one > \\<meta http-equiv=refresh "
    + "content=0;url=https://example.org>\\<form method=post action=/cards/c-000000/check>\n- [ ] two\n\n"
    + "[m](http://b '<input type=\"checkbox\" data-acceptance=\"2\" aria-label=\"x\">')\n";
  const rendered = renderMarkdown(body).html;
  const tags = rendered.match(/<input type="checkbox" disabled aria-label="[^"]*" data-acceptance="\d+">/gu);
  assert.equal(tags.length, 2);
  const controls = cardControls(rendered, items(body));
  assert.deepEqual([...controls.wired], [1, 2]);
  // Everything outside the two tags is byte for byte what the sanitizer produced.
  assert.equal(controls.html.replace(buttons, '<box>'),
    tags.reduce((html, tag) => html.replace(tag, '<box>'), rendered));
  assert.doesNotMatch(controls.html.replace(/"[^"]*"/gu, '""'), /<meta|<form/u, 'nothing leaves its attribute');
});

test('acceptance controls follow the items the core counts, with hidden characters and stray line breaks', () => {
  const stray = '## Acceptance\n\ntext\rmore\n- [ ] a\n- [x] b\n';
  const first = cardControls(renderMarkdown(stray).html, items(stray));
  assert.match(first.html, /form="card-check-1" role="checkbox" aria-checked="false" aria-label="a"/u);
  assert.match(first.html, /form="card-check-2" role="checkbox" aria-checked="true" aria-label="b"/u);
  const hidden = '## Acceptance\n\n- [ ] ​\n- [ ] B\n- [​ ] C\n';
  assert.deepEqual(items(hidden).map((item) => item.text), ['​', 'B']);
  const second = cardControls(renderMarkdown(hidden).html, items(hidden));
  assert.deepEqual([...second.wired], [2], 'the invisible item gets a labelled button below the body instead');
  assert.match(second.html, /form="card-check-2" role="checkbox" aria-checked="false" aria-label="B"/u);
  assert.match(second.html, /<input type="checkbox" disabled aria-label="C">/u, 'not an item for the core');
  // A forged number, a repeated number and a box without a name are left alone.
  const forged = '<input type="checkbox" disabled aria-label="x" data-acceptance="9">'
    + '<input type="checkbox" disabled aria-label="" data-acceptance="1">'
    + '<input type="checkbox" disabled aria-label="y" data-acceptance="2">'
    + '<input type="checkbox" disabled aria-label="z" data-acceptance="2">';
  const third = cardControls(forged, [{ checked: false }, { checked: false }]);
  assert.deepEqual([...third.wired], [2]);
  assert.equal((third.html.match(/<input/gu) ?? []).length, 3);
});

test('acceptance controls stay fast on a body full of look-alike tags', () => {
  const body = `## Acceptance\n\n- [ ] one\n\n${"[l](/a '<input x') ".repeat(8000)}\n`;
  const rendered = renderMarkdown(body).html;
  const start = performance.now();
  const controls = cardControls(rendered, items(body));
  assert.ok(performance.now() - start < 250, 'one linear pass over the HTML');
  assert.deepEqual([...controls.wired], [1]);
});

test('a check names the item the owner saw: a changed list answers 409, an item already as asked is not rewritten',
  async (t) => {
    const f = actionFixture(t), second = f.check(2, 'off'), first = f.check(1, 'on');
    const longer = f.body.replace('- [ ] Choose', '- [ ] Added above\n- [ ] Choose');
    update(f.openWrite(), 'card', f.id, {}, { body: longer });
    const before = f.stored(), events = readEvents(f.open()), writes = f.writeCalls();
    for (const stale of [second, first, { ...second, n: '4' }]) {
      const response = await f.send('/check', stale);
      assert.equal(response.status, 409, JSON.stringify(stale));
      assert.match(response.body, /Kart başka yerde değişti/u);
    }
    assert.equal((await f.send('/check', f.check(3, 'on'))).status, 303, 'already ticked');
    assert.equal((await f.send('/check', f.check(1, 'off'))).status, 303, 'already open');
    assert.equal(f.writeCalls(), writes);
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(readEvents(f.open()), events);
    assert.equal((await f.send('/check', f.check(2, 'on'))).status, 303);
    assert.match(f.current().body, /- \[ \] Added above\n- \[x\] Choose books\n- \[x\] Read the list/u);
  });

test('saving writes only what the owner changed: heading titles, odd priorities and lost projects stay', async (t) => {
  const f = actionFixture(t);
  const file = join(f.dataDir, f.current().path);
  const rewrite = (change) => writeFileSync(file, change(readFileSync(file, 'utf8')));
  const same = () => ({ ...f.edit(), title: f.current().title });
  const writes = f.writeCalls(), events = readEvents(f.open());
  assert.equal((await f.send('', same())).status, 303);
  assert.equal(f.writeCalls(), writes, 'a form sent back unchanged writes nothing');
  assert.deepEqual(readEvents(f.open()), events);
  rewrite((text) => text.replace(/^title: .*\n/mu, '').replace(/^---\n/u, '---\nproject: p-zzzzzz\n'));
  assert.equal(f.current().title, 'Plan', 'the title now comes from the heading');
  const body = `${f.body}\nA new paragraph.\n`;
  assert.equal((await f.send('', { ...same(), project: 'p-zzzzzz', body })).status, 303);
  assert.equal(f.current().body, body);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /^title:/mu, 'no title field appears for an untouched title');
  assert.equal(f.current().data.project, 'p-zzzzzz', 'a project that no longer resolves is kept');
  assert.equal((await f.send('', { ...same(), project: 'p-yyyyyy', body })).status, 400, 'but cannot be chosen');
  rewrite((text) => text.replace(/^---\n/u, '---\npriority: high\n'));
  const view = f.cards.view(null, f.id);
  assert.deepEqual([view.priority, view.project], ['high', 'p-zzzzzz']);
  const kept = readFileSync(file, 'utf8');
  const response = await f.send('', { ...same(), project: 'p-zzzzzz', priority: 'high', body: `${body}More.\n` });
  assert.equal(response.status, 400, 'the core refuses to save over a priority it does not know');
  assert.equal(readFileSync(file, 'utf8'), kept, 'and the odd value is not silently dropped');
  assert.equal((await f.send('', { ...same(), project: '', priority: 'low', body })).status, 303);
  assert.deepEqual([f.current().data.priority, f.current().data.project], ['low', undefined]);
});

test('built card pages show token-bound actions and the edit form preserves the full raw body', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = actionFixture(t, { handler });
  const selected = project.create(f.openWrite(), { title: 'Reading garden', status: 'paused' });
  const body = f.body + '\n' + 'Body & <text>\u200b\n'.repeat(6000);
  update(f.openWrite(), 'card', f.id, { priority: 'urgent', project: selected.entity.id }, { body });
  const cookie = mintCookie(key, port), headers = { cookie: `${cookieName(port)}=${cookie}` };
  const token = csrfToken(key, port, cookie, 'card');
  const page = await call(f.app, { path: `/cards/${f.id}`, headers });
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  assert.ok(page.body.includes(`href="/cards/${f.id}/edit"`));
  for (const suffix of ['/move', '/check', '/comment']) {
    assert.ok(page.body.includes(`action="/cards/${f.id}${suffix}"`));
  }
  assert.ok(page.body.includes('id="comments"'));
  assert.equal((page.body.match(/name="mark" value="[0-9a-f]{16}"/gu) ?? []).length, 2);
  assert.match(page.body, /role="checkbox" aria-checked="false" aria-label="Choose books"/u);
  assert.match(page.body, /role="checkbox" aria-checked="true" aria-label="Read the list"/u);
  assert.equal((page.body.match(/name="csrf" value="([^"]+)"/gu) ?? []).length, 4);
  assert.ok([...page.body.matchAll(/name="csrf" value="([^"]+)"/gu)].every((match) => match[1] === token));
  assert.match(page.body, /data-live="card project board"/u);
  const edit = await call(f.app, { path: `/cards/${f.id}/edit`, headers });
  assert.equal(edit.status, 200);
  assert.equal(edit.headers['referrer-policy'], 'same-origin');
  assert.ok(edit.body.includes(`name="csrf" value="${token}"`));
  assert.ok(edit.body.includes(`name="revision" value="${f.current().revision}"`));
  assert.match(edit.body, /name="title"[^>]*value="Reading plan"/u);
  assert.ok(edit.body.includes(`value="${selected.entity.id}" selected`), 'the current paused project stays selected');
  assert.ok(edit.body.includes('value="urgent" selected'));
  const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  assert.ok(edit.body.includes(`>\n${escaped}</textarea>`),
    'the parser drops one line break after the tag, so the page adds one and the body keeps its own first line');
  const missing = await call(f.app, { path: '/cards/c-000000/edit', headers });
  assert.equal(missing.status, 404);
  const path = f.current().path, file = join(f.dataDir, path);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^id: .*\n/mu, ''));
  assert.equal(f.cards.view(null, `@${path}`).state, 'notFound');
});

test('a done card is archived to the hidden done column and restored to Done; both return to the board',
  async (t) => {
    const f = actionFixture(t);
    const file = join(f.dataDir, '.cairn/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
    writeFileSync(file, JSON.stringify(config));
    const done = f.open().config.columns.find((column) => column.role === 'done' && !column.hidden).key;

    // Only a card in a done column can be archived, and only an archived card restored.
    assert.equal((await f.send('/archive', {})).status, 400);
    assert.equal((await f.send('/restore', {})).status, 400);
    assert.equal((await f.send('/archive', { column: 'archive' })).status, 400, 'the action takes no fields');
    assert.equal(f.current().data.column, f.column);

    await f.send('/move', { column: done });
    const archived = await f.send('/archive', {});
    assert.equal(archived.status, 303);
    assert.equal(archived.headers.location, '/board');
    assert.equal(f.current().data.column, 'archive');
    assert.equal(readEvents(f.open()).at(-1).op, 'card.move');
    assert.equal(readEvents(f.open()).at(-1).actor, 'web:owner');

    const restored = await f.send('/restore', {});
    assert.equal(restored.status, 303);
    assert.equal(restored.headers.location, '/board?archive');
    assert.equal(f.current().data.column, done);
  });

test('a card whose column was removed can be archived when the board shows it as done', async (t) => {
  const f = actionFixture(t);
  const file = join(f.dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.columns = [...config.columns.filter(({ role }) => role === 'done'),
    ...config.columns.filter(({ role }) => role !== 'done' && role !== 'doing'),
    { key: 'archive', label: 'Archive', role: 'done', hidden: true }];
  writeFileSync(file, JSON.stringify(config));
  const card = join(f.dataDir, f.current().path);
  writeFileSync(card, readFileSync(card, 'utf8').replace(/^column: .*$/mu, 'column: old-column'));
  assert.equal((await f.send('/archive', {})).status, 303);
  assert.equal(f.current().data.column, 'archive');
});

test('an answer is refused once the card no longer asks, even when its mark still matches', async (t) => {
  const f = actionFixture(t);
  const stale = { text: 'Blue', mark: mark('') };
  const before = f.current().revision;
  assert.equal((await f.send('/answer', stale)).status, 409);
  assert.equal(f.current().revision, before);
  const file = join(f.dataDir, f.current().path);
  const text = readFileSync(file, 'utf8').replace(/^tags: .*\n/mu, '');
  writeFileSync(file, text.replace(/^column: /mu, 'tags: [waiting]\ncolumn: '));
  assert.equal((await f.send('/answer', stale)).status, 303);
});

test('without a hidden column there is nothing to archive to', async (t) => {
  const f = actionFixture(t);
  const done = f.open().config.columns.find((column) => column.role === 'done').key;
  await f.send('/move', { column: done });
  assert.equal((await f.send('/archive', {})).status, 400);
  assert.equal(f.current().data.column, done);
});

test('the built board puts a token-bound Archive form on done cards only, and Restore on the archive view',
  async (t) => {
    if (!built) return integrationUnavailable(t, missingAppBuild);
    const { handler } = await import('../dist/app/server/entry.mjs');
    const f = fixture(t, { handler });
    const cookie = mintCookie(key, port);
    const headers = { cookie: `${cookieName(port)}=${cookie}` };
    const done = f.open().config.columns.find((column) => column.role === 'done').key;
    const open = addCard(f.openWrite(), { title: 'Still open', column: f.column }).entity.id;
    const finished = addCard(f.openWrite(), { title: 'Finished', column: done }).entity.id;
    const form = (id, kind) => new RegExp(`<form class="card-quick" method="post" action="/cards/${id}/${kind}">`
      + '<input type="hidden" name="csrf" value="([^"]+)"', 'u');

    // Without a hidden column there is nowhere to archive to: no buttons, no archive link.
    let board = await call(f.app, { path: '/board', headers });
    assert.equal(board.status, 200);
    assert.doesNotMatch(board.body, /card-quick|href="\/board\?archive"/u);

    const file = join(f.dataDir, '.cairn/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
    writeFileSync(file, JSON.stringify(config));
    board = await call(f.app, { path: '/board', headers });
    const token = board.body.match(form(finished, 'archive'))?.[1];
    assert.ok(verifyCsrf(key, port, cookie, token, 'card'));
    assert.doesNotMatch(board.body, new RegExp(`/cards/${open}/archive`, 'u'));
    assert.match(board.body, /href="\/board\?archive"/u);
    assert.equal(board.headers['referrer-policy'], 'same-origin');

    await f.post({}, { path: `/cards/${finished}/archive`, cookie });
    const archive = await call(f.app, { path: '/board?archive', headers });
    assert.equal(archive.status, 200);
    assert.match(archive.body, form(finished, 'restore'));
    assert.doesNotMatch(archive.body, /Still open|column-add/u);
  });

test('editing sets, changes and clears the one-line status fields; line breaks become spaces', async (t) => {
  const f = actionFixture(t);
  assert.equal((await f.send('', { ...f.edit(), now: '  Drafting the list  ', next: 'Ask the shop' })).status, 303);
  assert.equal(f.current().data.now, 'Drafting the list');
  assert.equal(f.current().data.next, 'Ask the shop');
  assert.equal(f.current().data.needs, undefined);
  assert.equal((await f.send('', { ...f.edit(), now: '', next: 'Ask the shop', needs: 'Approve the budget' })).status,
    303);
  assert.equal(f.current().data.now, undefined, 'an empty field removes the line');
  assert.equal(f.current().data.needs, 'Approve the budget');
  assert.equal((await f.send('', { ...f.edit(), next: 'two\r\nlines\n' })).status, 303);
  assert.equal(f.current().data.next, 'two lines', 'line breaks from the wrapping field become spaces');
  const before = f.stored();
  for (const value of ['x'.repeat(501), 'hidden\u200b']) {
    const response = await f.send('', { ...f.edit(), next: value });
    assert.equal(response.status, 400, JSON.stringify(value));
  }
  assert.deepEqual(f.stored(), before);
});

test('Release clears only an ended claim the owner saw; other cases answer 409 or write nothing', async (t) => {
  const f = actionFixture(t);
  const claimAs = (actor, at) => claimCard(openContext({ mode: 'write', ...f.options, clock: fixedClock(at), actor }),
    f.id);
  const release = (fields = { revision: f.current().revision }) => f.send('/release', fields);
  // The fixture's clock is 12:00: a claim from 9:00 with the default 120-minute lease ended at 11:00.
  claimAs('agent:reader', '2026-11-08T09:00:00Z');
  assert.deepEqual(f.cards.view(null, f.id).claimEnded, { assignee: 'reader', lease: '2026-11-08T11:00:00.000Z' });
  for (const fields of [{}, { revision: 'x' }, { revision: f.current().revision, extra: 'x' }]) {
    assert.equal((await release(fields)).status, 400);
  }
  assert.equal((await release({ revision: 'a'.repeat(16) })).status, 409, 'a revision the owner did not see');
  assert.equal(f.current().data.assignee, 'reader');
  const released = await release();
  assert.equal(released.status, 303);
  assert.equal(released.headers.location, `/cards/${f.id}`);
  assert.equal(f.current().data.assignee, undefined);
  assert.equal(f.current().data.lease, undefined);
  assert.equal(readEvents(f.open()).at(-1).op, 'card.release');
  assert.equal(readEvents(f.open()).at(-1).actor, 'web:owner');
  assert.equal(f.cards.view(null, f.id).claimEnded, null);

  // Nothing to release: no write context is opened.
  const writes = f.writeCalls();
  assert.equal((await release()).status, 303);
  assert.equal(f.writeCalls(), writes);

  // Within the 5-minute tolerance the claim is live: no notice, and Release is refused, even for an agent whose
  // name is the owner's. A hand-typed name without a lease was never offered for release.
  for (const actor of ['agent:reader', 'agent:owner']) {
    claimAs(actor, '2026-11-08T09:56:00Z');
    assert.equal(f.cards.view(null, f.id).claimEnded, null);
    const before = f.stored();
    const refused = await release();
    assert.equal(refused.status, 409, actor);
    assert.match(refused.body, /Kart bir ajanda/u);
    assert.deepEqual(f.stored(), before);
    releaseCard(openContext({ mode: 'write', ...f.options, actor }), f.id);
  }
  update(f.openWrite(), 'card', f.id, { lease: undefined, claimed: undefined, assignee: 'someone' });
  const typed = f.stored();
  assert.equal((await release()).status, 409);
  assert.deepEqual(f.stored(), typed);

  // A done card that kept an old lease shows no notice.
  claimAs('agent:reader', '2026-11-08T09:00:00Z');
  const done = f.open().config.columns.find((column) => column.role === 'done').key;
  await f.send('/move', { column: done });
  assert.equal(f.cards.view(null, f.id).claimEnded, null);
});

test('the built board marks ended claims only, and the card page offers Release', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = actionFixture(t, { handler });
  const cookie = mintCookie(key, port), headers = { cookie: `${cookieName(port)}=${cookie}` };
  const agent = (clock) => openContext({ mode: 'write', ...f.options, clock, actor: 'agent:reader' });
  // The board reads the real clock; the fixture's 2026 claim ended long ago, a claim made now is live.
  claimCard(agent(fixedClock('2026-11-08T09:00:00Z')), f.id);
  const live = addCard(f.openWrite(), { title: 'Busy card', column: f.column }).entity.id;
  claimCard(agent(fixedClock(new Date().toISOString())), live);
  const board = await call(f.app, { path: '/board', headers });
  assert.equal(board.status, 200);
  const ended = [...board.body.matchAll(/<li id="card-([^"]+)"[\s\S]*?<\/li>/gu)]
    .filter((match) => match[0].includes(', süresi doldu')).map((match) => match[1]);
  assert.deepEqual(ended, [f.id]);
  const lease = new Date('2026-11-08T11:00:00.000Z').toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short' });
  assert.ok(board.body.includes(`reader<span title="${lease}">, süresi doldu</span>`));

  const page = await call(f.app, { path: `/cards/${f.id}`, headers });
  assert.match(page.body, /class="claim-ended-notice"/u);
  assert.match(page.body, /Kartı reader tutuyordu, süresi doldu/u);
  const form = page.body.match(new RegExp(`action="/cards/${f.id}/release"><input type="hidden" name="csrf" `
    + 'value="([^"]+)"', 'u'));
  assert.ok(form && verifyCsrf(key, port, cookie, form[1], 'card'));
  const busy = await call(f.app, { path: `/cards/${live}`, headers });
  assert.doesNotMatch(busy.body, /claim-ended-notice|\/release"/u);
});

test('the built agent board shows each card\'s time spent and last comment (#43)', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = actionFixture(t, { handler });
  const headers = { cookie: `${cookieName(port)}=${mintCookie(key, port)}` };
  const agents = project.create(f.openWrite(), { title: 'Agent work' }).entity.id;
  const file = join(f.dataDir, '.cairn', 'config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), agents: { project: agents } }));
  const agent = openContext({ mode: 'write', ...f.options, actor: 'agent:reader' });
  const id = addCard(f.openWrite(), { title: 'reader: agent job', project: agents, needs: 'Review' }).entity.id;
  claimCard(agent, id);
  commentCard(agent, id, 'halfway <there>');
  const board = await call(f.app, { path: '/agents', headers });
  assert.equal(board.status, 200);
  const card = board.body.match(new RegExp(`<li id="card-${id}"[\\s\\S]*?</li>`, 'u'))?.[0] ?? '';
  assert.match(card, /class="card-project card-agent"[^>]*>.*reader.*<h3>\s*Agent job\s*<\/h3>/su);
  assert.doesNotMatch(card, /card-ask|Agent work/u);
  assert.match(card, /<time datetime="PT0H0M">0 dk\. çalışıyor<\/time>/u);
  assert.match(card, /Son yorum.*reader: halfway &lt;there&gt;/u);
});

test('the card page links evidence and marks checked items without it (#142)', async (t) => {
  const f = fixture(t);
  const proof = addCard(f.openWrite(), { title: 'Proof' }).entity;
  const owner = project.create(f.openWrite(), { title: 'Orbit' }).entity;
  const body = `## Acceptance\n\n- [x] Linked\n  - Evidence: ${proof.id}\n- [x] Bare\n- [ ] Open\n`
    + '- [x] Web\n  - Evidence: https://x.test/pr/1\n';
  const card = addCard(f.openWrite(), { title: 'Ship it', project: owner.id }, body).entity;
  const view = f.cards.view(null, card.id);
  assert.deepEqual(view.items.map(({ missing }) => missing), [false, true, false, false]);
  const { data } = await createRead({ open: f.open }).card(card.id);
  const controls = cardControls(data.content.html, view.items, { missingLabel: 'kanıt yok' });
  assert.match(controls.html, new RegExp(`<li>Evidence: <a href="/cards/${proof.id}">${proof.id}</a></li>`, 'u'));
  assert.equal((controls.html.match(/<span class="card-evidence-missing">kanıt yok<\/span>/gu) ?? []).length, 1);
  assert.match(controls.html, /form="card-check-2"[^>]*>.*?<\/button><span class="card-evidence-missing">/u);
  // Without evidence anywhere and no requirement, nothing is marked; the requirement turns the marks on.
  const plain = addCard(f.openWrite(), { title: 'Plain', project: owner.id }, '## Acceptance\n\n- [x] Done\n').entity;
  assert.equal(f.cards.view(null, plain.id).items[0].missing, false);
  update(f.openWrite(), 'project', owner.id, { evidence: 'required' });
  assert.equal(f.cards.view(null, plain.id).items[0].missing, true);
});

test('the card page links a journal path and an idless note selector', async (t) => {
  const f = fixture(t), ctx = f.openWrite();
  addEntry(ctx, { date: '2026-11-20', title: 'Release', entries: [{ type: null, text: 'Published' }] });
  mkdirSync(join(f.dataDir, 'notes'), { recursive: true });
  writeFileSync(join(f.dataDir, 'notes', 'release.md'), '# Release notes\n');
  const note = resolve(ctx, 'note', '@notes/release');
  assert.equal(note.id, null);
  const card = addCard(ctx, { title: 'Ship it' }, '## Acceptance\n\n- [ ] One\n- [ ] Two\n').entity;
  checkCard(ctx, card.id, 1, { evidence: '@journal/2026-11-20' });
  checkCard(ctx, card.id, 2, { evidence: note.ref });

  const read = createRead({ open: f.open });
  const { data } = await read.card(card.id);
  assert.ok(data.content.html.includes('<a href="/journal/2026-11-20">@journal/2026-11-20</a>'));
  assert.ok(data.content.html.includes(`<a href="/notes/${note.ref}">${note.ref}</a>`));
  assert.equal((await read.journalDay('2026-11-20')).data.jobs[0].title, 'Release');
  assert.equal((await read.note(note.ref)).data.content.title, 'Release notes');
});

test('a journal wiki link lands on the job named in the evidence', async (t) => {
  const f = fixture(t), ctx = f.openWrite(), date = '2026-11-20';
  addEntry(ctx, { date, title: 'Prepare', entries: [{ type: null, text: 'Review' }] });
  addEntry(ctx, { date, title: 'Ship it', label: 'Release', entries: [{ type: null, text: 'Published' }] });
  const card = addCard(ctx, { title: 'Release' }, '## Acceptance\n\n- [ ] Done\n').entity;
  checkCard(ctx, card.id, 1, { evidence: `[[${date}#Ship it]]` });

  const read = createRead({ open: f.open });
  const { data: day } = await read.journalDay(date);
  const { data } = await read.card(card.id);
  const job = day.jobs.find(({ title }) => title === 'Ship it');
  assert.equal(job.id, 'job-2');
  assert.ok(data.content.html.includes(`href="/journal/${date}#${job.id}"`));
});

test('the card page links evidence inside a loose list and preserves the full evidence URL', async (t) => {
  const f = fixture(t), ctx = f.openWrite();
  const proof = addCard(ctx, { title: 'Proof' }).entity;
  const url = 'https://example.com/artifact.';
  const body = '## Acceptance\n\n- [ ] One\nlazy\n continued\n\ttabbed\n  - Detail\n\n  - More detail\n- [ ] Two\n';
  const card = addCard(ctx, { title: 'Ship it' }, body).entity;
  checkCard(ctx, card.id, 1, { evidence: proof.id });
  checkCard(ctx, card.id, 2, { evidence: url });

  const { data } = await createRead({ open: f.open }).card(card.id);
  assert.match(data.content.html, /> One\nlazy\ncontinued\n[\t ]*tabbed\n<ul>/u);
  assert.ok(data.content.html.includes(`<li>\n<p>Evidence: <a href="/cards/${proof.id}">${proof.id}</a></p>\n</li>`));
  assert.ok(data.content.html.includes(`<a href="${url}" rel="noopener noreferrer">${url}</a>`));
});
