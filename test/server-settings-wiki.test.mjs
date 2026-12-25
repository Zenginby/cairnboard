import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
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
import { loadConfig } from '../core/config.mjs';
import { readSettings } from '../core/settings.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import tr from '../src/i18n/tr.json' with { type: 'json' };
// The pages are asserted in Turkish, the way the server sets the language at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4337, key = Buffer.alloc(32, 7), instance = 'run-eeeeeeeeeeeeeeee';
const site = `${siteHost(key)}:${port}`;
const escape = (text) => String(text).replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
const DAYS = '/settings/wiki/stale-days';
const RULE = (name) => `/settings/wiki/rules/${name}`;
const SAVED = '/settings?saved=wiki#settings-wiki';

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
  t.after(() => { process.env.CAIRN_LANGUAGE = 'tr'; });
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
  const columns = () => loadConfig(dataDir).columns;
  return { dataDir, open, openWrite, settings, app, configFile, cookie, revision, stored, send, events, columns,
    tick: (ms) => { time += ms; } };
}

/** The message page for a dictionary key, as `messagePage` escapes it. */
const message = (key) => `<p>${escape(tr[key])}</p>`;
const silent = (t) => t.mock.method(console, 'error', () => {});
// Logged errors only: Node 22 prints its SQLite ExperimentalWarning through console.error once per process.
const loggedErrors = (spy) => spy.mock.calls.map(({ arguments: [first] }) => String(first?.stack ?? first))
  .filter((text) => !/ExperimentalWarning/u.test(text));

const config = (f) => JSON.parse(f.stored());

test('the stale days route stores the count, removes the default 180 and logs the field only', async (t) => {
  const f = fixture(t);
  const response = await f.send(DAYS, { days: '30' });
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, SAVED);
  assert.equal(config(f).lint.staleDays, 30);
  const last = f.events().at(-1);
  assert.deepEqual([last.op, last.actor, last.fields], ['config.change', 'web:owner', ['lint.staleDays']]);
  assert.equal(last.after, undefined);
  assert.equal(readSettings(f.open(), { stats: false }).wikiStaleDays, 30);
  assert.equal((await f.send(DAYS, { days: '0' })).status, 303);
  assert.equal(config(f).lint.staleDays, 0);
  assert.equal((await f.send(DAYS, { days: '3650' })).status, 303);
  assert.equal((await f.send(DAYS, { days: '180' })).status, 303);
  assert.equal(Object.hasOwn(config(f).lint ?? {}, 'staleDays'), false);
});

test('out of range stale days are refused without a write or an echo', async (t) => {
  const f = fixture(t);
  silent(t);
  const marker = 'zzmarkerzz';
  const before = f.stored();
  for (const days of ['3651', '10000', '-1', '1.5', '', '3 0', '1e2', marker]) {
    const response = await f.send(DAYS, { days });
    assert.equal(response.status, 400, days);
    assert.ok(response.body.includes(message('settings.wiki.staleDaysRange')), days);
    assert.equal(response.body.includes(marker), false, days);
  }
  assert.equal(f.stored(), before);
  assert.deepEqual(f.events(), []);
});

test('a rule route stores a severity, default removes it, and other values are refused', async (t) => {
  const f = fixture(t);
  silent(t);
  const response = await f.send(RULE('links'), { severity: 'error' });
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, SAVED);
  assert.deepEqual(config(f).rules, { links: 'error' });
  const last = f.events().at(-1);
  assert.deepEqual([last.op, last.actor, last.fields], ['config.change', 'web:owner', ['rules']]);
  assert.equal((await f.send(RULE('filename'), { severity: 'warn' })).status, 303);
  assert.equal((await f.send(RULE('links'), { severity: 'default' })).status, 303);
  assert.deepEqual(config(f).rules, { filename: 'warn' });
  const before = f.stored();
  for (const fields of [{ severity: 'info' }, { severity: '' }, { severity: 'warn', extra: '1' }, {}]) {
    assert.equal((await f.send(RULE('sources'), fields)).status, 400, JSON.stringify(fields));
  }
  // An unknown rule has no write route.
  assert.equal((await f.send(RULE('spelling'), { severity: 'warn' })).status, 405);
  const stale = f.revision();
  assert.equal((await f.send(RULE('required'), { severity: 'off' })).status, 303);
  assert.equal((await f.send(RULE('sources'), { severity: 'off', revision: stale })).status, 409);
  assert.equal((await f.send(RULE('sources'), { severity: 'off' }, { token: '' })).status, 403);
  assert.deepEqual(JSON.parse(f.stored()).rules, { ...JSON.parse(before).rules, required: 'off' });
});

test('the secret text control saves its own lint severity and keeps other settings', async (t) => {
  const f = fixture(t);
  const path = '/settings/wiki/lint/secret_text';
  assert.equal((await f.send(DAYS, { days: '30' })).status, 303);
  const off = await f.send(path, { severity: 'off' });
  assert.equal(off.headers.location, SAVED);
  assert.deepEqual(config(f).lint, { staleDays: 30, secret_text: 'off' });
  assert.deepEqual(f.events().at(-1).fields, ['lint.secret_text']);
  assert.equal((await f.send(path, { severity: 'unknown' })).status, 400);
  assert.equal((await f.send(path, { severity: 'default' })).status, 303);
  assert.deepEqual(config(f).lint, { staleDays: 30 });
});
