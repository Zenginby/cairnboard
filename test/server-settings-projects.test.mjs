import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { cookieName, csrfToken, mintCookie, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { initDataDir } from '../core/roots.mjs';
import { readEvents } from '../core/events.mjs';
import { CairnError } from '../core/errors.mjs';
import { loadConfig } from '../core/config.mjs';
import { readSettings } from '../core/settings.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import en from '../src/i18n/en.json' with { type: 'json' };
// The pages are asserted in English, the way the server sets the language at start.
process.env.CAIRN_LANGUAGE = 'en';

const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4331, key = Buffer.alloc(32, 7), instance = 'run-bbbbbbbbbbbbbbbb';
const site = `${siteHost(key)}:${port}`;
const escape = (text) => String(text).replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
const AGENTS = '/settings/agents/project';
const FEATURED = '/settings/home/featured';
const AGENTS_SAVED = '/settings?saved=agents#settings-agents';
const HOME_SAVED = '/settings?saved=home#settings-home';
const ROUTES = [[AGENTS, 'agentsProject', 'agents.project', AGENTS_SAVED],
  [FEATURED, 'featuredProject', 'home.featuredProject', HOME_SAVED]];
const PROJECTS = [['p-000001', 'Alpha 10'], ['p-000002', 'alpha 2'], ['p-000003', 'Zulu'], ['p-000004', 'Beta']];

async function call(app, { method = 'GET', path = '/', headers = {}, body, length = true }) {
  const req = new IncomingMessage(new Socket());
  const data = body === undefined ? undefined : Buffer.from(body);
  // An undefined value removes the header, so a test can send a request that lacks one.
  const all = { host: site, ...headers, ...(data && length ? { 'content-length': String(data.length) } : {}) };
  const present = Object.entries(all).filter(([, value]) => value !== undefined);
  Object.assign(req, { url: path, method, headers: Object.fromEntries(present) });
  if (data) req.push(data);
  req.push(null);
  let output = '';
  const socket = new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } });
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

function fixture(t) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  // Another actor on the context, so the events prove each route names the web owner itself.
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'cli:owner' });
  let time = 1_900_000_000_000;
  t.after(() => { process.env.CAIRN_LANGUAGE = 'en'; });
  const settings = createSettings({ key, port, open, openWrite, now: () => time, switchLanguage: () => {} });
  // The server's write table, as in server/start.mjs.
  const { writable } = createWrites({ key, port, routes: settings.routes });
  const app = createApp({ root: repo, guard: createGuard({ port, key, instance, writable }), writes: settings.handle,
    handler: (req, res, next) => next(), locals: { settings } });
  const configFile = join(dataDir, '.cairn/config.json');
  const cookie = mintCookie(key, port);
  const revision = () => readSettings(open(), { stats: false }).revision;
  const stored = () => readFileSync(configFile, 'utf8');
  /**
   * A fully valid write to `path` with `fields` (a fresh revision unless given). Each call moves the clock a second
   * on, so the rate limit stays out of the way unless `tick: false`. `body` replaces the whole encoded body.
   */
  const send = (path, fields = {}, { token, headers = {}, body, tick = true, session = cookie, ...rest } = {}) => {
    if (tick) time += 1000;
    const fresh = Object.hasOwn(fields, 'revision') ? {} : { revision: revision() };
    const encoded = body ?? new URLSearchParams({ csrf: token ?? csrfToken(key, port, session), ...fresh,
      ...fields }).toString();
    return call(app, { method: 'POST', path, body: encoded, ...rest, headers: {
      origin: `http://${site}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded',
      cookie: `${cookieName(port)}=${session}`, ...headers } });
  };
  const events = () => readEvents(open());
  const config = () => loadConfig(dataDir);
  const put = (id, title, status) => {
    mkdirSync(join(dataDir, 'projects'), { recursive: true });
    writeFileSync(join(dataDir, `projects/${id}.md`),
      `---\nid: ${id}\ntitle: ${title}\n${status ? `status: ${status}\n` : ''}---\n`);
  };
  for (const [id, title] of PROJECTS) put(id, title);
  const view = () => settings.view(`${cookieName(port)}=${cookie}`);
  return { dataDir, open, openWrite, settings, app, configFile, cookie, revision, stored, send, events, config, put,
    view, tick: (ms) => { time += ms; } };
}

/** The message page for a dictionary key, as `messagePage` escapes it. */
const message = (key) => `<p>${escape(en[key])}</p>`;
const silent = (t) => t.mock.method(console, 'error', () => {});
// Logged errors only: Node 22 prints its SQLite ExperimentalWarning through console.error once per process.
const loggedErrors = (spy) => spy.mock.calls.map(({ arguments: [first] }) => String(first?.stack ?? first))
  .filter((text) => !/ExperimentalWarning/u.test(text));

test('each route stores its project, redirects to its card and records the web owner', async (t) => {
  const f = fixture(t);
  const logged = silent(t);
  for (const [path, , name, saved] of ROUTES) {
    const response = await f.send(path, { project: 'p-000003' });
    assert.equal(response.status, 303, path);
    assert.equal(response.headers.location, saved);
    const last = f.events().at(-1);
    assert.deepEqual([last.op, last.actor, last.fields], ['config.change', 'web:owner', [name]], path);
    assert.equal(last.before, undefined);
    assert.equal(last.after, undefined);
    assert.equal(JSON.stringify(last).includes('p-000003'), false, 'the id stays out of the log');
    if (path === AGENTS) {
      assert.equal(f.config().agents.project, 'p-000003');
      // Another project for Home, so the next route does not meet the agents project.
      assert.equal((await f.send(path, { project: 'p-000001' })).status, 303);
    } else assert.equal(f.config().home.featuredProject, 'p-000003');
  }
  // A differently written id is judged and stored normalized: this one is the agents project, p-000001.
  const same = await f.send(FEATURED, { project: 'P-00000I' });
  assert.equal(same.status, 400);
  assert.ok(same.body.includes(message('settings.featuredIsAgents')));
  assert.equal((await f.send(FEATURED, { project: 'P-000002' })).status, 303);
  assert.equal(f.config().home.featuredProject, 'p-000002');
  assert.deepEqual(loggedErrors(logged), []);
});

test('an empty project clears the setting; clearing an unset one writes nothing', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  for (const [path, , , saved] of ROUTES) {
    const unset = await f.send(path, { project: '' });
    assert.equal(unset.status, 303);
    assert.equal(unset.headers.location, saved);
  }
  assert.equal(f.stored(), before);
  assert.deepEqual(f.events(), []);
  for (const [path, , name, saved] of ROUTES) {
    assert.equal((await f.send(path, { project: 'p-000002' })).status, 303);
    const cleared = await f.send(path, { project: '' });
    assert.equal(cleared.status, 303);
    assert.equal(cleared.headers.location, saved);
    assert.deepEqual([f.events().at(-1).op, f.events().at(-1).fields], ['config.change', [name]]);
  }
  const config = f.config();
  assert.equal(config.agents?.project, undefined);
  assert.equal(config.home?.featuredProject, undefined);
});

test('project fields are exactly project and revision; anything else is 400 and an old revision is 409',
  async (t) => {
    const f = fixture(t);
    const before = f.stored();
    const csrf = csrfToken(key, port, f.cookie);
    const rev = f.revision();
    for (const [path] of ROUTES) {
      for (const fields of [{ project: 'p-000001', extra: '1' }, { id: 'p-000001' },
        { project: 'p-000001', revision: 'abc' }, { project: 'p-000001', revision: 'A'.repeat(16) },
        { project: 'p-000001', revision: '' }, { project: 'bogus' },
        { project: 'p-00000' }, { project: ' p-000001' }, { project: 'p-000001 ' }, { project: 'p-0000011' },
        { project: 'x'.repeat(65) }, { project: 'p-000001'.padEnd(64, '0') }]) {
        const response = await f.send(path, fields);
        assert.equal(response.status, 400, `${path} ${JSON.stringify(fields)}`);
      }
      for (const body of [`csrf=${csrf}&project=p-000001`, `csrf=${csrf}&revision=${rev}`,
        `csrf=${csrf}&project=p-000001&project=p-000002&revision=${rev}`,
        `csrf=${csrf}&project=p-000001&revision=${rev}&revision=${rev}`, `csrf=${csrf}`,
        `csrf=${csrf}&project=p-000001&revision=${rev}&__proto__=a`]) {
        assert.equal((await f.send(path, {}, { body })).status, 400, `${path} ${body}`);
      }
      const stale = await f.send(path, { project: 'p-000001', revision: '0123456789abcdef' });
      assert.equal(stale.status, 409, path);
      assert.ok(stale.body.includes(message('settings.conflict')));
      const section = path === AGENTS ? 'agents' : 'home';
      assert.ok(stale.body.includes(`<a href="/settings#settings-${section}">`));
    }
    // The bad-id refusal comes from the route and uses the project message.
    const bad = await f.send(AGENTS, { project: 'bogus' });
    assert.ok(bad.body.includes(message('settings.projectInvalid')));
    assert.equal(f.stored(), before);
    assert.deepEqual(f.events(), []);
  });

test('the refusal reasons map to their own messages, never echoing the submitted id', async (t) => {
  const f = fixture(t);
  const logged = silent(t);
  assert.equal((await f.send(AGENTS, { project: 'p-000001' })).status, 303);
  const before = f.stored();
  const cases = [
    [AGENTS, 'p-000099', 'settings.projectUnknown'],
    [FEATURED, 'p-000099', 'settings.projectUnknown'],
    [FEATURED, 'c-000001', 'settings.projectUnknown'],
    [FEATURED, 'p-000001', 'settings.featuredIsAgents'],
    [AGENTS, 'Zq<b>marker</b>', 'settings.projectInvalid'],
    [FEATURED, 'p-0000UU', 'settings.projectInvalid'],
  ];
  for (const [path, project, key] of cases) {
    const response = await f.send(path, { project });
    const label = `${path} ${project}`;
    assert.equal(response.status, 400, label);
    assert.ok(response.body.includes(`<title>${escape(en['write.badRequestTitle'])} · `), label);
    assert.ok(response.body.includes(message(key)), label);
    for (const echoed of [project, project.toLowerCase(), 'marker', 'Invalid setting']) {
      assert.equal(response.body.includes(echoed), false, `${label} echoes ${echoed}`);
    }
  }
  // The same rule from the other side: Home's project cannot become the agents project.
  assert.equal((await f.send(AGENTS, { project: '' })).status, 303);
  assert.equal((await f.send(FEATURED, { project: 'p-000001' })).status, 303);
  const clash = await f.send(AGENTS, { project: 'p-000001' });
  assert.equal(clash.status, 400);
  assert.ok(clash.body.includes(message('settings.featuredIsAgents')));
  assert.notEqual(f.stored(), before);
  assert.equal(f.config().agents?.project, undefined);
  // The core's own project_invalid reason (unreachable through the route's check) maps to the same message.
  const route = f.settings.routes.find((item) => item.path === AGENTS);
  const refusal = (reason) => new CairnError('validation', 'Invalid setting: x', { field: 'x', reason });
  for (const [reason, key] of [['project_invalid', 'settings.projectInvalid'],
    ['project_unknown', 'settings.projectUnknown'], ['featured_is_agents', 'settings.featuredIsAgents']]) {
    assert.deepEqual({ ...route.failure(refusal(reason)) },
      { status: 400, title: 'write.badRequestTitle', message: key });
  }
  assert.equal(route.failure(refusal('toString')).message, 'settings.invalidWrite');
  assert.equal(route.failure(refusal(undefined)).status, 409);
  assert.deepEqual(loggedErrors(logged), []);
});

test('a broken, missing or newer settings file answers 409 with the settings wording', async (t) => {
  const breakers = [
    ['broken file', (f) => writeFileSync(f.configFile, '{broken')],
    ['format too new', (f) => writeFileSync(f.configFile,
      JSON.stringify({ ...JSON.parse(f.stored()), formatVersion: 99 }))],
    ['not found', (f) => rmSync(f.configFile)],
  ];
  for (const [label, spoil] of breakers) {
    const f = fixture(t);
    const logged = silent(t);
    const revision = f.revision();
    spoil(f);
    for (const [path] of ROUTES) {
      const response = await f.send(path, { project: 'p-000001', revision });
      assert.equal(response.status, 409, `${label}: ${path}`);
      assert.ok(response.body.includes(message('settings.invalidWrite')), `${label}: ${path}`);
    }
    assert.deepEqual(loggedErrors(logged), [], label);
    logged.mock.restore();
  }
});

test('a held settings lock answers 503 with Retry-After and changes nothing', async (t) => {
  const f = fixture(t);
  const revision = f.revision();
  const before = f.stored();
  const ctx = f.openWrite();
  mkdirSync(join(f.dataDir, '.cairn/locks'), { recursive: true });
  writeFileSync(join(f.dataDir, '.cairn/locks/_config.lock'), JSON.stringify({ host: ctx.host, pid: process.pid,
    instance: 'another-run', ts: '2026-11-08T12:00:00Z' }));
  for (const [path] of ROUTES) {
    const response = await f.send(path, { project: 'p-000001', revision });
    assert.equal(response.status, 503, path);
    assert.equal(response.headers['retry-after'], '1');
    assert.ok(response.body.includes(message('settings.busy')));
  }
  assert.equal(f.stored(), before);
  rmSync(join(f.dataDir, '.cairn/locks/_config.lock'));
  assert.equal((await f.send(AGENTS, { project: 'p-000001', revision })).status, 303);
});

test('only the exact project targets accept POST; any other shape is 405', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  for (const path of [`${AGENTS}/`, `${AGENTS}?x=1`, '/settings/agents', '/settings/agents/projects',
    '/Settings/agents/project', `${FEATURED}/`, `${FEATURED}?x=1`, '/settings/home',
    '/settings/home/feature', '/settings/home//featured']) {
    assert.equal((await f.send(path, { project: 'p-000001' })).status, 405, path);
  }
  const headers = { cookie: `${cookieName(port)}=${f.cookie}` };
  const get = await call(f.app, { path: `${AGENTS}?project=p-000001&revision=${f.revision()}`, headers });
  assert.equal(get.status, 404);
  assert.equal(f.stored(), before);
});

test('the shared write guards hold on both project routes', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  const other = mintCookie(key, port);
  const cases = [
    ['no Origin', { headers: { origin: undefined } }, 403],
    ['another Origin', { headers: { origin: 'http://evil.test' } }, 403],
    ['Origin null', { headers: { origin: 'null' } }, 403],
    ['cross-site', { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    ['no cookie', { headers: { cookie: undefined } }, 401],
    ['no token', { token: '' }, 403],
    ["another session's token", { token: csrfToken(key, port, other) }, 403],
    ['a token for another form', { token: csrfToken(key, port, f.cookie, 'home-projects') }, 403],
    ['wrong content type', { headers: { 'content-type': 'application/json' } }, 415],
    ['no content type', { headers: { 'content-type': undefined } }, 415],
  ];
  for (const [path] of ROUTES) {
    for (const [label, options, status] of cases) {
      assert.equal((await f.send(path, { project: 'p-000001' }, options)).status, status, `${path}: ${label}`);
    }
    const large = await f.send(path, { project: 'p-000001' }, { body: `csrf=x&pad=${'x'.repeat(4096)}` });
    assert.equal(large.status, 413, `${path}: body over 4 KiB`);
    const chunked = await f.send(path, { project: 'p-000001' }, { body: `pad=${'x'.repeat(4096)}`, length: false });
    assert.equal(chunked.status, 413, `${path}: counted while reading`);
  }
  assert.equal(f.stored(), before);
  assert.deepEqual(f.events(), []);
});

test('at most five writes per second per session, project routes included', async (t) => {
  const f = fixture(t);
  for (const path of [AGENTS, FEATURED, AGENTS, FEATURED, AGENTS]) {
    assert.equal((await f.send(path, { bad: '1' }, { tick: false })).status, 400, path);
  }
  const sixth = await f.send(AGENTS, { project: 'p-000001' }, { tick: false });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers['retry-after'], '1');
  assert.equal(f.config().agents?.project, undefined);
  assert.equal((await f.send(AGENTS, { project: 'p-000001' })).status, 303, 'a second later it works');
});

test('the view lists the active projects in title order, and the stored choices', async (t) => {
  const f = fixture(t);
  f.put('p-000005', 'Paused one', 'paused');
  f.put('p-000006', 'Archived one', 'archived');
  f.put('ext-1', 'External', 'active');
  f.put('P-00000I', 'Odd case', 'active');
  const ready = f.view();
  assert.equal(ready.state, 'ready');
  // Numeric, case-insensitive title order as on Home; a paused or archived project, or one
  // whose id is not canonical, is not offered.
  assert.deepEqual(ready.projects, [{ id: 'p-000002', title: 'alpha 2' }, { id: 'p-000001', title: 'Alpha 10' },
    { id: 'p-000004', title: 'Beta' }, { id: 'p-000003', title: 'Zulu' }]);
  assert.deepEqual([ready.agentsProject, ready.featuredProject], [{ id: null, missing: false },
    { id: null, missing: false }]);
  assert.deepEqual(ready.featuredOptions, ready.projects);
  assert.equal((await f.send(AGENTS, { project: 'p-000001' })).status, 303);
  assert.equal((await f.send(FEATURED, { project: 'p-000004' })).status, 303);
  const chosen = f.view();
  assert.deepEqual(chosen.agentsProject, { id: 'p-000001', missing: false });
  assert.deepEqual(chosen.featuredProject, { id: 'p-000004', missing: false });
  assert.deepEqual(chosen.projects, ready.projects, 'the agents project stays a choice for the agents card');
  assert.deepEqual(chosen.featuredOptions.map(({ id }) => id), ['p-000002', 'p-000004', 'p-000003']);
  assert.equal(chosen.revision, f.revision());
});

test('a stored id with no project behind it is shown as missing; a paused project is not missing', async (t) => {
  const f = fixture(t);
  f.put('p-000005', 'Paused one', 'paused');
  const config = JSON.parse(f.stored());
  config.agents = { project: 'p-000099' };
  config.home = { featuredProject: 'p-000005' };
  writeFileSync(f.configFile, JSON.stringify(config, null, 2));
  const ready = f.view();
  assert.equal(ready.state, 'ready');
  assert.deepEqual(ready.agentsProject, { id: 'p-000099', missing: true });
  assert.deepEqual(ready.featuredProject, { id: 'p-000005', missing: false });
  // The stored paused project stays in the lists so the page can show it selected.
  assert.ok(ready.projects.some(({ id }) => id === 'p-000005'));
  assert.ok(ready.featuredOptions.some(({ id }) => id === 'p-000005'));
  assert.deepEqual(ready.projects.map(({ title }) => title),
    ['alpha 2', 'Alpha 10', 'Beta', 'Paused one', 'Zulu']);
  // A missing id can still be cleared from the page.
  assert.equal((await f.send(AGENTS, { project: '' })).status, 303);
  assert.deepEqual(f.view().agentsProject, { id: null, missing: false });
});

function store(f, patch) {
  writeFileSync(f.configFile, JSON.stringify({ ...JSON.parse(f.stored()), ...patch }, null, 2));
}

test('a stored id that only another project\'s title or alias matches is missing', (t) => {
  const f = fixture(t);
  f.put('p-000007', 'p-000009', 'active');
  writeFileSync(join(f.dataDir, 'projects/p-000008.md'),
    '---\nid: p-000008\ntitle: Delta\nstatus: active\naliases: [p-00000a]\n---\n');
  store(f, { agents: { project: 'p-000009' }, home: { featuredProject: 'p-00000a' } });
  const view = f.view();
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.agentsProject, { id: 'p-000009', missing: true });
  assert.deepEqual(view.featuredProject, { id: 'p-00000a', missing: true });
  store(f, { agents: { project: 'p-000007' }, home: { featuredProject: 'p-000008' } });
  const exact = f.view();
  assert.deepEqual([exact.agentsProject.missing, exact.featuredProject.missing], [false, false]);
});

test('odd hand-written values do not throw', (t) => {
  const f = fixture(t);
  silent(t);
  const cases = [
    [{ agents: { project: 'not-an-id' } }, [{ id: null, missing: false }, { id: null, missing: false }]],
    [{ home: 'odd' }, [{ id: null, missing: false }, { id: null, missing: false }]],
    [{ home: { featuredProject: 123 } }, [{ id: null, missing: false }, { id: null, missing: false }]],
    [{ agents: { project: 'p-000001' }, home: { featuredProject: 'p-000001' } },
      [{ id: 'p-000001', missing: false }, { id: 'p-000001', missing: false }]],
  ];
  for (const [patch, [agents, featured]] of cases) {
    store(f, { agents: undefined, home: undefined, ...patch });
    const view = f.view();
    assert.equal(view.state, 'ready', JSON.stringify(patch));
    assert.deepEqual([view.agentsProject, view.featuredProject], [agents, featured], JSON.stringify(patch));
  }
});

test('saving the stored project again is a redirect and records nothing', async (t) => {
  const f = fixture(t);
  for (const [path, , , saved] of ROUTES) {
    const first = await f.send(path, { project: path === AGENTS ? 'p-000001' : 'p-000002' });
    assert.equal(first.status, 303);
    const count = f.events().length, before = f.stored();
    const again = await f.send(path, { project: path === AGENTS ? 'p-000001' : 'p-000002' });
    assert.equal(again.status, 303, path);
    assert.equal(again.headers.location, saved);
    assert.equal(f.events().length, count, path);
    assert.equal(f.stored(), before, path);
  }
});
