import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createGuard, guard } from '../server/guard.mjs';
import { createSettings } from '../server/settings.mjs';
import { createUpdates } from '../server/updates.mjs';
import { readUpdate, writeUpdate } from '../core/updates.mjs';
import { BEFORE_UPDATE, createBackup, snapshotName } from '../core/backup.mjs';
import { createWrites } from '../server/writes.mjs';
import { cookieName, csrfToken, mintCookie, siteHost, verifyCsrf } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { __setFsHooks } from '../core/fsx.mjs';
import { commands } from '../cli/registry.mjs';
import { cliInvocation, packageVersion, renderCommands, renderSkill, TARGETS } from '../core/agent.mjs';
import { readEvents } from '../core/events.mjs';
import { features, loadConfig } from '../core/config.mjs';
import { readSettings, setFeature, setLanguage } from '../core/settings.mjs';
import { reconcileExternal } from '../core/changes.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { integrationUnavailable, missingAppBuild } from './support/live.mjs';

// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4330, key = Buffer.alloc(32, 7), instance = 'run-aaaaaaaaaaaaaaaa';
const site = `${siteHost(key)}:${port}`;
const built = existsSync(join(repo, 'dist/app/server/entry.mjs'));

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

function fixture(t, { handler, cairn, updates, switchLanguage, locals = {} } = {}) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  seedDataDir(dataDir, { home, env: {}, clock });
  const options = { dataDir, home, env: {}, clock };
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
  let time = 1_900_000_000_000;
  // Each test that changes the language gets the file's language back, whatever it left behind.
  t.after(() => { process.env.CAIRN_LANGUAGE = 'tr'; });
  const settings = createSettings({ key, port, open, openWrite, home, updates, now: () => time, switchLanguage });
  // The server's write table, as in server/start.mjs: the baseline guard alone knows only the feature paths.
  const { writable } = createWrites({ key, port, routes: settings.routes });
  const app = createApp({ root: repo, guard: createGuard({ port, key, instance, writable }), writes: settings.handle,
    handler: handler ?? ((req, res, next) => next()),
    api: createApi({ open, updates, live: settings.liveUpdates,
      events: { handle(req, res, path) {
        if (path !== '/api/events') return false;
        res.writeHead(200); res.end('stream'); return true;
      } } }),
    locals: { settings, cairn: cairn ?? { home: async () => ({ data: { pinned: [], recentNotes: [], openCards: [],
      projects: [],
      featuredProject: null, journal: null }, warnings: [] }) }, ...locals } });
  const configFile = join(dataDir, '.cairn/config.json');
  const session = () => mintCookie(key, port);
  const revision = () => readSettings(open()).revision;
  const form = (fields) => new URLSearchParams(fields).toString();
  /** A fully valid write; each test spoils one thing. */
  const post = (fields = {}, { path = '/settings/feature', cookie = session(), token, headers = {}, ...rest } = {}) => {
    const fresh = fields?.revision === undefined && fields !== null ? { revision: revision() } : {};
    const body = fields === null ? undefined : form({ csrf: token ?? csrfToken(key, port, cookie),
      name: 'liveUpdates', value: 'off', ...fresh, ...fields });
    return call(app, { method: 'POST', path, body, ...rest, headers: {
      origin: `http://${site}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded',
      cookie: `${cookieName(port)}=${cookie}`, ...headers } });
  };
  return { dataDir, home, open, openWrite, settings, app, configFile, session, revision, post, form,
    tick: (ms) => { time += ms; },
    stored: () => readFileSync(configFile, 'utf8'), actors: () => readEvents(open()).map((event) => event.actor) };
}

test('The Settings view reports current, outdated and unknown skills', async (t) => {
  const { home, settings, session } = fixture(t);
  const view = () => settings.view(`${cookieName(port)}=${session()}`);
  assert.deepEqual((await view()).agentSkills, []);

  const oldVersion = '0.0.0-rc.1+build.2';
  const stamps = [
    ['claude', packageVersion, '\uFEFF'],
    ['agents', oldVersion, ''],
    ['antigravity-cli', `${packageVersion}\u202E`, ''],
  ];
  for (const [target, version, bom] of stamps) {
    const path = join(home, TARGETS[target].path.slice(2));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, target === 'agents' ? renderSkill({ version, invocation: 'node "/install/dist/cairn.mjs"',
      actor: null, commands: [] }) : `${bom}---\nname: cairnboard\n---\n<!-- cairnboard-skill ${version} -->\n`);
    if (target !== 'claude') continue;
    writeFileSync(join(dirname(path), 'commands.md'), `<!-- cairnboard-skill ${version} -->\n`);
  }
  const skills = (await view()).agentSkills;
  for (const skill of skills.filter((item) => item.outdated)) assert.match(skill.fingerprint, /^[a-f0-9]{64}$/u);
  assert.deepEqual(skills.map(({ fingerprint, ...skill }) => skill), [
    { target: 'claude', version: packageVersion, outdated: false },
    { target: 'agents', version: oldVersion, outdated: true, refresh: 'post-update' },
    { target: 'antigravity-cli', version: null, outdated: true, refresh: 'agent-install' },
  ]);
});

function skillFixture(t, text, handler) {
  const f = fixture(t, { handler });
  const file = join(f.home, TARGETS.claude.path.slice(2));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const cookie = f.session(), headers = { cookie: `${cookieName(port)}=${cookie}` };
  const view = () => f.settings.view(headers.cookie).agentSkills[0];
  const { fingerprint } = view();
  const send = (fields = {}, options = {}) => f.post(null, { path: '/settings/updates/skill', cookie,
    body: f.form({ csrf: csrfToken(key, port, cookie), target: 'claude', fingerprint, ...fields }), ...options });
  const get = (path) => call(f.app, { path: path.split('#')[0], headers });
  return { ...f, file, view, send, get, fingerprint };
}

test('Settings refreshes only the intact target with the CLI commands and active features', async (t) => {
  const old = renderSkill({ version: '0.0.1', invocation: 'cairn', actor: 'claude', commands: [] });
  const f = skillFixture(t, old);
  const other = join(f.home, TARGETS.agents.path.slice(2));
  mkdirSync(dirname(other), { recursive: true });
  writeFileSync(other, old);
  assert.equal((await f.post({ name: 'mentions' })).status, 303);
  const result = await f.send();
  assert.equal(result.status, 303);
  assert.equal(result.headers.location, '/settings?saved=updates#settings-updates');
  assert.equal(readFileSync(f.file, 'utf8'), renderSkill({ version: packageVersion, invocation: cliInvocation(repo),
    actor: 'claude', commands, features: { mentions: false } }));
  assert.deepEqual(readdirSync(dirname(f.file)).sort(), ['SKILL.md', 'commands.md']);
  assert.equal(readFileSync(join(dirname(f.file), 'commands.md'), 'utf8'),
    renderCommands({ version: packageVersion, actor: 'claude', commands, features: { mentions: false } }));
  assert.equal(readFileSync(other, 'utf8'), old);
  assert.equal(f.view().outdated, false);
  assert.equal((await f.send()).status, 409);
});

test('an unsealed skill needs a second Settings form and keeps a byte-for-byte backup', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const original = Buffer.concat([Buffer.from('Local instructions\r\n'), Buffer.alloc(70 * 1024, 0xff)]);
  const f = skillFixture(t, original, handler);
  const page = await f.get('/settings');
  assert.ok(page.body.includes(`name="fingerprint" value="${f.fingerprint}"`));
  assert.doesNotMatch(page.body, /id="skill-warning"/u);
  const first = await f.send();
  assert.equal(first.status, 303);
  const confirm = await f.get(first.headers.location);
  assert.match(confirm.body, /id="skill-warning"[^>]*>[^<]*yedek/u);
  assert.match(confirm.body, /name="confirm" value="yes"/u);
  assert.ok(confirm.body.includes(`name="fingerprint" value="${f.fingerprint}"`));
  assert.deepEqual(readFileSync(f.file), original);
  assert.deepEqual(readdirSync(dirname(f.file)), ['SKILL.md']);
  const saved = await f.send({ confirm: 'yes' });
  assert.equal(saved.status, 303);
  assert.match((await f.get(saved.headers.location)).body, /data-settings-saved-for="settings-updates"/u);
  const backups = readdirSync(dirname(f.file)).filter((name) => name.startsWith('SKILL.md.bak-'));
  assert.equal(backups.length, 1);
  const backup = join(dirname(f.file), backups[0]);
  assert.deepEqual(readFileSync(backup), original);
  if (process.platform !== 'win32') assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(f.view().outdated, false);
});

function manySkills(t, texts, handler) {
  const f = fixture(t, { handler });
  const file = (target) => join(f.home, TARGETS[target].path.slice(2));
  for (const [target, text] of Object.entries(texts)) {
    mkdirSync(dirname(file(target)), { recursive: true });
    writeFileSync(file(target), text);
  }
  const cookie = f.session(), headers = { cookie: `${cookieName(port)}=${cookie}` };
  const view = () => f.settings.view(headers.cookie);
  const send = ({ fingerprint = view().skillsFingerprint, ...fields } = {}) => f.post(null, {
    path: '/settings/updates/skills', cookie,
    body: f.form({ csrf: csrfToken(key, port, cookie), fingerprint, ...fields }) });
  const get = (path) => call(f.app, { path: path.split('#')[0], headers });
  const outdated = () => view().agentSkills.filter((skill) => skill.outdated).map(({ target }) => target);
  const backups = (target) => readdirSync(dirname(file(target))).filter((name) => name.includes('.bak-'));
  return { ...f, file, view, send, get, outdated, backups };
}
const oldSkill = renderSkill({ version: '0.0.1', invocation: 'cairn', actor: null, commands: [] });

test('refresh all updates every intact skill with one form', async (t) => {
  const f = manySkills(t, { claude: oldSkill, agents: oldSkill, 'antigravity-cli': oldSkill });
  assert.equal(f.outdated().length, 3);
  assert.equal((await f.send()).headers.location, '/settings?saved=updates#settings-updates');
  assert.deepEqual(f.outdated(), []);
  assert.deepEqual(f.backups('claude'), []);
  assert.equal((await f.send()).status, 409, 'nothing is left to refresh');
});

test('refresh all writes intact skills at once and asks once for the edited and unsealed ones', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = manySkills(t, { claude: oldSkill, agents: `${oldSkill}edit`, 'antigravity-cli': 'unsealed' }, handler);
  assert.match((await f.get('/settings')).body, /action="\/settings\/updates\/skills"/u);
  const first = await f.send();
  assert.equal(first.headers.location,
    `/settings?confirmSkills=${f.view().skillsFingerprint}#settings-updates`);
  assert.deepEqual(f.outdated(), ['agents', 'antigravity-cli']);
  assert.equal(readFileSync(f.file('agents'), 'utf8'), `${oldSkill}edit`);
  const page = await f.get(first.headers.location);
  assert.match(page.body, /id="skills-warning"[^>]*>[^<]*agents, antigravity-cli/u);
  assert.equal((await f.send({ confirm: 'yes' })).headers.location, '/settings?saved=updates#settings-updates');
  assert.deepEqual(f.outdated(), []);
  assert.deepEqual(f.backups('claude'), []);
  for (const [target, text] of [['agents', `${oldSkill}edit`], ['antigravity-cli', 'unsealed']]) {
    assert.equal(f.backups(target).length, 1);
    assert.equal(readFileSync(join(dirname(f.file(target)), f.backups(target)[0]), 'utf8'), text);
  }
});

test('refresh all hands a single edited skill to its own confirmation', async (t) => {
  const f = manySkills(t, { claude: oldSkill, agents: 'unsealed' });
  const { location } = (await f.send()).headers;
  const { fingerprint } = f.view().agentSkills.find(({ target }) => target === 'agents');
  assert.equal(location, `/settings?confirmSkill=${fingerprint}#settings-updates`);
});

test('refresh all replaces nothing when a skill changed after the warning', async (t) => {
  const f = manySkills(t, { claude: 'mine', agents: 'also mine' });
  await f.send();
  const { skillsFingerprint: fingerprint } = f.view();
  writeFileSync(f.file('agents'), 'newer edit');
  assert.equal((await f.send({ fingerprint, confirm: 'yes' })).status, 409);
  assert.equal(readFileSync(f.file('claude'), 'utf8'), 'mine');
  assert.equal(readFileSync(f.file('agents'), 'utf8'), 'newer edit');
  assert.equal((await f.send({ target: 'claude' })).status, 400);
});

test('a failing intact skill does not hide the confirmation for an edited one', async (t) => {
  const f = manySkills(t, { claude: oldSkill, agents: 'mine' });
  const { skillsFingerprint: fingerprint } = f.view();
  t.after(() => __setFsHooks());
  // The list is read in order, so claude changes after it was listed and before it is refreshed.
  __setFsHooks({ afterCheck(path) {
    if (path === f.file('agents')) writeFileSync(f.file('claude'), `${oldSkill}newer edit`);
  } });
  const { location } = (await f.send({ fingerprint })).headers;
  assert.match(location, /failedSkills=claude&confirmSkills=[0-9a-f]{64}#/u);
  assert.equal(readFileSync(f.file('claude'), 'utf8'), `${oldSkill}newer edit`);
  assert.equal(readFileSync(f.file('agents'), 'utf8'), 'mine');
});

test('two targets that share one folder count as refreshed', async (t) => {
  if (process.platform === 'win32') return t.skip('directory symlinks need a privilege on Windows');
  const f = manySkills(t, { claude: oldSkill });
  symlinkSync(join(f.home, '.claude'), join(f.home, '.agents'));
  assert.deepEqual(f.outdated(), ['claude', 'agents']);
  assert.equal((await f.send()).headers.location, '/settings?saved=updates#settings-updates');
  assert.deepEqual(f.outdated(), []);
});

test('refresh all goes on after a failure and names the skill that failed', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = manySkills(t, { claude: 'mine', agents: 'also mine' }, handler);
  const stamp = Date.now();
  t.mock.method(Date, 'now', () => stamp);
  writeFileSync(`${f.file('claude')}.bak-${stamp}`, 'older edit');
  const { location } = (await f.send({ confirm: 'yes' })).headers;
  assert.equal(location, '/settings?failedSkills=claude#settings-updates');
  assert.deepEqual(f.outdated(), ['claude']);
  assert.equal(readFileSync(f.file('claude'), 'utf8'), 'mine');
  assert.match((await f.get(location)).body, /role="alert">[^<]*: claude\./u);
});

test('a backup name collision preserves both the existing backup and the original', async (t) => {
  const f = skillFixture(t, 'local edit');
  const stamp = Date.now();
  t.mock.method(Date, 'now', () => stamp);
  const backup = `${f.file}.bak-${stamp}`;
  writeFileSync(backup, 'older edit');
  assert.equal((await f.send({ confirm: 'yes' })).status, 400);
  assert.equal(readFileSync(backup, 'utf8'), 'older edit');
  assert.equal(readFileSync(f.file, 'utf8'), 'local edit');
});

test('an edited commands.md needs confirmation and keeps its own backup', async (t) => {
  const f = skillFixture(t, renderSkill({ version: '0.0.1', invocation: 'cairn', actor: 'claude', commands: [] }));
  const list = join(dirname(f.file), 'commands.md');
  writeFileSync(list, 'My list');
  assert.equal((await f.send()).status, 409, 'a new second file changes the fingerprint');
  const { fingerprint } = f.view();
  assert.match((await f.send({ fingerprint })).headers.location, /confirmSkill=/u);
  assert.equal((await f.send({ fingerprint, confirm: 'yes' })).status, 303);
  const backups = readdirSync(dirname(f.file)).filter((name) => name.includes('.bak-'));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^commands\.md\.bak-/u);
  assert.equal(readFileSync(join(dirname(f.file), backups[0]), 'utf8'), 'My list');
  assert.equal(f.view().outdated, false);
});

test('a change after the warning invalidates confirmation without creating a backup', async (t) => {
  const edited = renderSkill({ version: '0.0.1', invocation: 'cairn', actor: 'claude', commands: [] }) + 'edit';
  const f = skillFixture(t, edited);
  assert.match((await f.send()).headers.location, /confirmSkill=/u);
  writeFileSync(f.file, 'new edit');
  assert.equal((await f.send({ confirm: 'yes' })).status, 409);
  assert.deepEqual(readdirSync(dirname(f.file)), ['SKILL.md']);
  assert.equal(readFileSync(f.file, 'utf8'), 'new edit');
});

test('a change during the post-backup check leaves no backup and preserves the edit', async (t) => {
  const f = skillFixture(t, 'local edit');
  t.after(() => __setFsHooks());
  __setFsHooks({ afterCheck(path) {
    if (path !== f.file || !readdirSync(dirname(path)).some((name) => name.startsWith('SKILL.md.bak-'))) return;
    writeFileSync(path, 'new edit');
  } });
  assert.equal((await f.send({ confirm: 'yes' })).status, 409);
  assert.deepEqual(readdirSync(dirname(f.file)), ['SKILL.md']);
  assert.equal(readFileSync(f.file, 'utf8'), 'new edit');
});

test('a failed replacement removes this attempt’s backup and preserves an earlier backup', async (t) => {
  const f = skillFixture(t, 'local edit');
  const earlier = `${f.file}.bak-1`;
  writeFileSync(earlier, 'earlier edit');
  t.after(() => __setFsHooks());
  __setFsHooks({ rename() {
    assert.equal(readdirSync(dirname(f.file)).filter((name) => name.startsWith('SKILL.md.bak-')).length, 2);
    throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
  } });
  assert.equal((await f.send({ confirm: 'yes' })).status, 400);
  assert.deepEqual(readdirSync(dirname(f.file)).sort(), ['SKILL.md', 'SKILL.md.bak-1']);
  assert.equal(readFileSync(earlier, 'utf8'), 'earlier edit');
  assert.equal(readFileSync(f.file, 'utf8'), 'local edit');
});

test('skill refresh rejects unknown, absent and unsafe targets and extra fields', async (t) => {
  const f = skillFixture(t, 'original');
  assert.equal((await f.send({ target: 'constructor' })).status, 400);
  assert.equal((await f.send({ target: 'agents' })).status, 400);
  assert.equal(existsSync(join(f.home, '.agents')), false);
  assert.equal((await f.send({ path: f.file })).status, 400);
  assert.equal((await f.send({ confirm: 'no' })).status, 400);
  mkdirSync(join(f.home, '.agents'));
  symlinkSync(join(f.home, '.claude/skills'), join(f.home, '.agents/skills'), 'junction');
  const unsafe = await f.send({ target: 'agents', confirm: 'yes' });
  assert.equal(unsafe.status, 400);
  assert.match(unsafe.body, /sembolik/u);
  assert.equal(readFileSync(f.file, 'utf8'), 'original');
  assert.deepEqual(readdirSync(dirname(f.file)), ['SKILL.md']);
});

test('skill refresh requires the owner session and Settings CSRF token', async (t) => {
  const f = skillFixture(t, 'original');
  assert.equal((await f.send({ confirm: 'yes' }, { headers: { cookie: undefined } })).status, 401);
  assert.equal((await f.send({ confirm: 'yes', csrf: 'bad' })).status, 403);
  assert.equal(readFileSync(f.file, 'utf8'), 'original');
  assert.deepEqual(readdirSync(dirname(f.file)), ['SKILL.md']);
});

test('a valid settings write redirects, stores the value and records the web owner', (t) => {
  const f = fixture(t);
  return f.post().then((response) => {
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, '/settings?saved=liveUpdates');
    assert.equal(loadConfig(f.dataDir).features.liveUpdates, false);
    const [event] = readEvents(f.open());
    assert.deepEqual([event.op, event.feature, event.after, event.actor],
      ['config.change', 'liveUpdates', false, 'web:owner']);
    assert.equal(features(loadConfig(f.dataDir)).mentions, true);
  });
});

test('extension route switches pomodoro on and off', async (t) => {
  const f = fixture(t);
  const path = '/settings/extension';
  for (const value of ['on', 'off']) {
    const response = await f.post({ name: 'pomodoro', value }, { path });
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, '/settings?saved=extension-pomodoro');
    assert.deepEqual(loadConfig(f.dataDir).extensions, { pomodoro: value === 'on' });
    assert.deepEqual(f.settings.extensions(), { focusWorkspace: false, pomodoro: value === 'on' });
  }
  assert.deepEqual(readEvents(f.open()).map(({ op, fields, actor }) => [op, fields, actor]),
    Array.from({ length: 2 }, () => ['config.change', ['extensions'], 'web:owner']));
});

test('extension route refuses unknown names, extra fields and stale revisions', async (t) => {
  const f = fixture(t);
  const path = '/settings/extension';
  const stale = f.revision();
  await f.post({ name: 'pomodoro', value: 'on' }, { path });
  const before = f.stored();
  for (const [fields, status] of [[{ name: 'foo' }, 400], [{ extra: 'yes' }, 400], [{ revision: stale }, 409]]) {
    assert.equal((await f.post({ name: 'pomodoro', ...fields }, { path })).status, status);
    assert.equal(f.stored(), before);
  }
});

test('extensions() is off when the folder cannot be read', () => {
  const open = () => { throw new Error('unreadable'); };
  const settings = createSettings({ key, port, open, openWrite: open });
  assert.deepEqual(settings.extensions(), { pomodoro: false, focusWorkspace: false });
});

test('cards.token supplies the card form token without reading the folder', () => {
  const open = () => assert.fail('Reading a token opened the data folder');
  const cards = createCards({ key, port, open, openWrite: open });
  const session = mintCookie(key, port);
  assert.equal(cards.token(`${cookieName(port)}=${session}`), csrfToken(key, port, session, 'card'));
  assert.equal(cards.token(''), '');
});

test('writes without a real same-origin request are refused and change nothing', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  const other = mintCookie(key, port);
  const cases = [
    ['no Origin', { headers: { origin: undefined } }, 403],
    ['another Origin', { headers: { origin: 'http://evil.test' } }, 403],
    ['Origin null', { headers: { origin: 'null' } }, 403],
    ['same host, other port', { headers: { origin: `http://${siteHost(key)}:${port + 1}` } }, 403],
    ['cross-site', { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    ['same-site only', { headers: { 'sec-fetch-site': 'same-site' } }, 403],
    ['no cookie', { headers: { cookie: undefined } }, 401],
    ['no cookie, wrong Origin', { headers: { cookie: undefined, origin: 'http://evil.test' } }, 401],
    ["another session's token", { token: csrfToken(key, port, other) }, 403],
    ['no token', { token: '' }, 403],
    ['a token of another key', { token: csrfToken(Buffer.alloc(32, 8), port, 'x') }, 403],
    ['wrong content type', { headers: { 'content-type': 'application/json' } }, 415],
    ['no content type', { headers: { 'content-type': undefined } }, 415],
  ];
  for (const [label, options, status] of cases) assert.equal((await f.post({}, options)).status, status, label);
  assert.equal(f.stored(), before, 'nothing was written');
});

test('fields are strict: unknown, repeated, missing and malformed ones are 400; an old revision is 409', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  for (const fields of [{ extra: '1' }, { value: 'yes' }, { value: 'true' }, { name: 'formatVersion' },
    { name: '__proto__' }, { revision: 'abc' }, { revision: 'A'.repeat(16) }, { value: '' }]) {
    assert.equal((await f.post(fields)).status, 400, JSON.stringify(fields));
  }
  // A repeated name and a missing field cannot be built with the helper's merge.
  const cookie = f.session(), csrf = csrfToken(key, port, cookie);
  const raw = (body) => call(f.app, { method: 'POST', path: '/settings/feature', body, headers: {
    origin: `http://${site}`, 'content-type': 'application/x-www-form-urlencoded',
    cookie: `${cookieName(port)}=${cookie}` } });
  const common = `csrf=${csrf}&name=liveUpdates&value=off&revision=${f.revision()}`;
  assert.equal((await raw(`${common}&value=on`)).status, 400);
  assert.equal((await raw(`csrf=${csrf}&name=liveUpdates&value=off`)).status, 400);
  assert.equal((await raw(`csrf=${csrf}&value=off&revision=${f.revision()}`)).status, 400);
  assert.equal((await f.post({ revision: '0123456789abcdef' })).status, 409);
  assert.equal(f.stored(), before);
});

test('the body is capped at 4 KiB and reading stops at the limit', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  const pad = 'x'.repeat(4097);
  assert.equal((await f.post(null, { body: pad })).status, 413);
  const chunked = await f.post(null, { body: pad, length: false });
  assert.equal(chunked.status, 413, 'no Content-Length: counted while reading');
  const exact = await f.post(null, { body: `csrf=${csrfToken(key, port, 'x')}&pad=${'x'.repeat(4096 - 64)}` });
  assert.equal(exact.status, 403, 'a body at the limit is read in full');
  assert.equal(f.stored(), before);
});

test('at most five writes per second per session', async (t) => {
  const f = fixture(t);
  const cookie = f.session();
  for (let i = 0; i < 5; i += 1) assert.equal((await f.post({ value: 'bad' }, { cookie })).status, 400);
  const sixth = await f.post({ value: 'bad' }, { cookie });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers['retry-after'], '1');
  assert.equal((await f.post({ value: 'bad' })).status, 400, 'another session has its own budget');
  f.tick(1001);
  assert.equal((await f.post({ value: 'bad' }, { cookie })).status, 400);
});

test('only the two settings paths accept POST; everything else stays 405 and GET never writes', async (t) => {
  const f = fixture(t);
  const before = f.stored();
  for (const path of ['/settings', '/', '/api/board', '/api/events', '/settings/feature/', '/settings/feature?x=1',
    '/settings/clear-shadow?x=1', '/settings//feature', '/Settings/feature']) {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await f.post({}, { path, method });
      assert.equal(response.status, 405, `${method} ${path}`);
    }
  }
  const body = f.form({ name: 'liveUpdates', value: 'off', revision: f.revision() });
  const cookie = { cookie: `${cookieName(port)}=${f.session()}` };
  for (const path of ['/settings/feature', `/settings/feature?${body}`]) {
    const response = await call(f.app, { path, headers: cookie });
    assert.equal(response.status, 404, 'no page answers a GET here');
  }
  assert.equal(f.stored(), before);
  for (const target of ['/settings/feature', '/settings/clear-shadow']) {
    const res = { setHeader() {}, writeHead() { assert.fail('the baseline guard must let it pass'); }, end() {} };
    assert.equal(guard({ method: 'POST', url: target, headers: {} }, res), true);
  }
});

test('clearing the shadow needs the confirmation box', async (t) => {
  const f = fixture(t);
  const path = '/settings/clear-shadow';
  for (const fields of [{}, { confirm: 'no' }, { confirm: 'yes', name: 'x' }]) {
    const response = await f.post(null, { path, body: f.form({ csrf: csrfToken(key, port, 'ignored'), ...fields }) });
    assert.ok([400, 403].includes(response.status));
  }
  const cookie = f.session(), csrf = csrfToken(key, port, cookie);
  const send = (fields) => f.post(null, { path, cookie, body: f.form({ csrf, ...fields }) });
  assert.equal((await send({})).status, 400);
  assert.equal((await send({ confirm: 'no' })).status, 400);
  assert.equal((await send({ confirm: 'yes', name: 'x' })).status, 400);
  assert.deepEqual(readEvents(f.open()), []);
  const done = await send({ confirm: 'yes' });
  assert.equal(done.status, 303);
  assert.equal(done.headers.location, '/settings?saved=shadow');
  assert.deepEqual(readEvents(f.open()).map((event) => [event.op, event.actor]), [['shadow.clear', 'web:owner']]);
});

test('two tabs changing settings: the second gets 409 and the file stays valid', async (t) => {
  const f = fixture(t);
  const stale = f.revision();
  assert.equal((await f.post({ name: 'mentions', value: 'off', revision: stale })).status, 303);
  const second = await f.post({ name: 'changeTrail', value: 'off', revision: stale });
  assert.equal(second.status, 409);
  assert.match(second.body, /sayfayı yenile/u);
  assert.deepEqual(features(loadConfig(f.dataDir)),
    { changeTrail: true, changeContent: true, liveUpdates: true, mentions: false, updateCheck: true });
  assert.equal((await f.post({ name: 'changeTrail', value: 'off' })).status, 303, 'with the fresh revision it works');
});

test('a hand-broken features block is reported, never crashes, and blocks writes', async (t) => {
  for (const broken of [{ foo: true }, { mentions: 'false' }, 'false', []]) {
    const f = fixture(t);
    const config = JSON.parse(f.stored());
    const revision = f.revision();
    writeFileSync(f.configFile, JSON.stringify({ ...config, features: broken }));
    const view = f.settings.view(null);
    assert.equal(view.state, 'invalid');
    assert.match(view.detail, /^Invalid configuration: features/u);
    const write = await f.post({ revision });
    assert.equal(write.status, 409);
    assert.equal(JSON.parse(f.stored()).features.constructor, JSON.parse(JSON.stringify(broken)).constructor);
    assert.equal(f.settings.liveUpdates(), true, 'unreadable settings keep the default');
    const headers = { cookie: `${cookieName(port)}=${f.session()}` };
    assert.equal((await call(f.app, { path: '/api/events', headers })).status, 200);
  }
});

test('/api/events answers 404 once live updates are off, for GET and HEAD', async (t) => {
  const f = fixture(t);
  const headers = { cookie: `${cookieName(port)}=${f.session()}` };
  assert.equal((await call(f.app, { path: '/api/events', headers })).status, 200);
  setFeature(f.openWrite(), { name: 'liveUpdates', value: false, expectedRevision: f.revision() });
  assert.equal((await call(f.app, { path: '/api/events', headers })).status, 404);
  assert.equal((await call(f.app, { path: '/api/events', method: 'HEAD', headers })).status, 404);
  setFeature(f.openWrite(), { name: 'liveUpdates', value: true, expectedRevision: f.revision() });
  assert.equal((await call(f.app, { path: '/api/events', headers })).status, 200);
});

test('the CSRF token is bound to the key, the port and the session cookie', () => {
  const cookie = mintCookie(key, port), token = csrfToken(key, port, cookie);
  assert.equal(csrfToken(key, port, cookie), token, 'stable per session so the page and the write agree');
  assert.equal(verifyCsrf(key, port, cookie, token), true);
  assert.equal(verifyCsrf(key, port + 1, cookie, token), false);
  assert.equal(verifyCsrf(Buffer.alloc(32, 9), port, cookie, token), false);
  assert.equal(verifyCsrf(key, port, mintCookie(key, port), token), false);
  for (const bad of [undefined, null, '', 'x', token.slice(1), `${token}x`, 5, [token]]) {
    assert.equal(verifyCsrf(key, port, cookie, bad), false, String(bad));
  }
  assert.equal(verifyCsrf(key, port, null, token), false);
  assert.throws(() => csrfToken(key, port, ''), TypeError);
});

test('the built Settings page shows the forms, reflects the state and drops the live script when off', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const f = fixture(t, { handler });
  const cookie = f.session();
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  const home = await call(f.app, { path: '/', headers });
  assert.equal(home.status, 200);
  assert.match(home.body, /live-updates[^"]*\.js/u, 'live script present while on');
  assert.match(home.body, /data-live-status/u);
  const page = await call(f.app, { path: '/settings', headers });
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  assert.match(page.body, /<meta name="referrer" content="same-origin"/u);
  // Settings is a round icon button beside search, not a tab.
  const settingsButton = new RegExp('<a class="shell-icon" href="/settings" data-settings-open'
    + ' aria-label="[^"]+" title="[^"]+"'
    + ' aria-current="page">', 'u');
  assert.match(page.body, settingsButton);
  assert.doesNotMatch(page.body, /<div class="app-tabs">[^]*?href="\/settings"[^]*?<\/nav>/u);
  assert.equal([...page.body.matchAll(/<form method="post" action="\/settings\/feature"/gu)].length, 5);
  assert.match(page.body, /<div class="settings" data-settings-panel>/u);
  const sections = ['general', 'board', 'agents', 'wiki', 'features', 'updates'].map((name) => `settings-${name}`);
  const rows = ['look', 'language', 'home', 'extensions', 'shadow', 'danger'].map((name) => `settings-${name}`);
  for (const id of [...sections, ...rows]) {
    assert.equal([...page.body.matchAll(new RegExp(`id="${id}"`, 'gu'))].length, 1, 'unique section id');
  }
  // The section list exists once, beside the page's cards, and every link lands on a section.
  assert.equal([...page.body.matchAll(/<nav class="settings-nav"/gu)].length, 1);
  const nav = page.body.match(/<nav class="settings-nav"[^]*?<\/nav>/u)[0];
  assert.deepEqual([...nav.matchAll(/href="#([^"]+)"/gu)].map((match) => match[1]), sections);
  assert.ok(page.body.indexOf('<nav class="settings-nav"') < page.body.indexOf('data-settings-panel'));
  assert.match(page.body, /<div[^>]*id="settings-look"[^>]*data-glass-choice hidden/u);
  // The dialog imports only this subtree; the page layout stays outside it.
  const panel = page.body.match(
    /<div class="settings" data-settings-panel>[^]*<section id="settings-updates"[^]*?<\/section>\s*<\/div>/u);
  assert.ok(panel);
  assert.doesNotMatch(panel[0], /settings-page|settings-nav/u);
  const forms = [...panel[0].matchAll(/<form method="post" action="([^"]+)"[^>]*>([^]*?)<\/form>/gu)];
  // Forms are found by their action, not by count or position, so a later section may add its own.
  const byAction = (action) => forms.filter((form) => form[1] === action);
  const [languageForm] = byAction('/settings/language'), [clearForm] = byAction('/settings/clear-shadow');
  assert.equal(byAction('/settings/language').length, 1, 'the dialog keeps the language form');
  assert.equal(byAction('/settings/clear-shadow').length, 1, 'and the clear form');
  assert.deepEqual(byAction('/settings/feature').map((form) => form[2].match(/name="name" value="([^"]+)"/u)[1]),
    ['changeTrail', 'changeContent', 'liveUpdates', 'mentions', 'updateCheck'], 'and the five feature forms');
  assert.match(clearForm[2], /<button type="submit" class="action-link">/u, 'clear remains secondary');
  // The language card sits above the features, with both choices and the stored one checked.
  assert.ok(page.body.indexOf('id="settings-language"') < page.body.indexOf('id="settings-features"'));
  assert.match(page.body, /<h3 id="settings-language-choice">Arayüz dili<\/h3>/u);
  assert.deepEqual([...languageForm[2].matchAll(/<input type="radio" name="language" value="([a-z]+)"( checked)?>/gu)]
    .map((match) => [match[1], Boolean(match[2])]), [['en', true], ['tr', false]]);
  assert.match(languageForm[2], /<span lang="en">English<\/span>/u);
  assert.match(languageForm[2], /<span lang="tr">Türkçe<\/span>/u);
  assert.ok(languageForm[2].includes('Günlük etiketleri ve Türkçe yazım kuralları da bunu izler.'));
  assert.ok(languageForm[2].includes('Pano sütun adları çevrilmez.'));
  assert.ok(languageForm[2].includes(`name="revision" value="${f.revision()}"`));
  assert.match(page.body, /<h2 id="settings-features-title">Özellikler<\/h2>/u);
  assert.match(page.body, /<h3 id="settings-danger-title">Değişiklik izi deposunu temizle<\/h3>/u);
  assert.doesNotMatch(page.body, /settings-last/u, 'no last change to show yet');
  assert.equal([...page.body.matchAll(/<li class="settings-row">/gu)].length, 7);
  assert.equal([...page.body.matchAll(/role="switch" aria-checked="true"/gu)].length, 5);
  assert.doesNotMatch(page.body, /class="panel settings-row"/u);
  assert.match(home.body, /<dialog class="settings-dialog" data-settings-dialog/u);
  assert.match(home.body, /<svg class="settings-icon"[^]*?<path fill-rule="evenodd"/u);
  assert.doesNotMatch(page.body, /<style\b|\sstyle=/u, 'no inline styles: the CSP stays as it is');
  const tokens = [...page.body.matchAll(/name="csrf" value="([^"]+)"/gu)].map((match) => match[1]);
  assert.equal(tokens.length, [...page.body.matchAll(/<form method="post"/gu)].length, 'every form carries a token');
  assert.ok(tokens.length >= 6 && tokens.every((token) => verifyCsrf(key, port, cookie, token)));
  assert.ok(page.body.includes(`name="revision" value="${f.revision()}"`));
  for (const name of ['Değişiklik izi', 'Ne değişti', 'Canlı güncelleme', 'Bağlantısız anmalar',
    'Depoyu temizle']) {
    assert.ok(page.body.includes(name), name);
  }
  assert.doesNotMatch(page.body, /<button[^>]*disabled/u);
  assert.doesNotMatch(page.body, /<script(?![^>]*src=)/u, 'no inline script: the CSP stays as it is');

  const saved = await call(f.app, { path: '/settings?saved=liveUpdates', headers });
  assert.match(saved.body, /role="status"[^>]*>Kaydedildi: Canlı güncelleme/u);
  assert.doesNotMatch((await call(f.app, { path: '/settings?saved=%3Cb%3E', headers })).body, /Kaydedildi/u);
  assert.match((await call(f.app, { path: '/settings?saved=language', headers })).body,
    /role="status"[^>]*>Kaydedildi: Dil/u);

  assert.equal((await f.post({ name: 'liveUpdates', value: 'off' }, { cookie })).status, 303);
  assert.equal((await f.post({ name: 'changeTrail', value: 'off' }, { cookie })).status, 303);
  const off = await call(f.app, { path: '/settings', headers });
  const content = off.body.match(/<button[^>]*aria-label="Ne değişti: Kapat"[^>]*>/u)[0];
  assert.match(content, /\bdisabled\b/u);
  assert.match(off.body, /data-state="off"/u);
  assert.match(off.body, /<p class="settings-last">[^]*?Değişiklik izi → Kapalı/u);
  assert.equal([...off.body.matchAll(/role="switch" aria-checked="false"/gu)].length, 4);
  assert.doesNotMatch(off.body, /live-updates|data-live-status|data-live=/u);
  const homeOff = await call(f.app, { path: '/', headers });
  assert.equal(homeOff.status, 200);
  assert.doesNotMatch(homeOff.body, /live-updates|data-live-status|data-live=/u);
  assert.equal((await call(f.app, { path: '/api/events', headers })).status, 404);

  const config = JSON.parse(f.stored());
  writeFileSync(f.configFile, JSON.stringify({ ...config, features: { mentions: 'false' } }));
  const invalid = await call(f.app, { path: '/settings', headers });
  assert.equal(invalid.status, 200);
  assert.match(invalid.body, /Invalid configuration: features\.mentions/u);
  assert.match(invalid.body, /features/u);
  assert.match(invalid.body, /data-settings-panel/u);
  assert.doesNotMatch(invalid.body, /class="settings-nav"/u, 'no links to unavailable sections');
  assert.doesNotMatch(invalid.body, /<form/u);
  for (const [state, status] of [['notReady', 409], ['busy', 503], ['error', 500]]) {
    f.settings.view = () => ({ state });
    const response = await call(f.app, { path: '/settings', headers });
    assert.equal(response.status, status, state);
    assert.match(response.body, /data-settings-panel/u, `${state} stays in the shared panel`);
    assert.doesNotMatch(response.body, /class="settings-nav"/u);
    assert.doesNotMatch(response.body, /<form/u);
  }
});

test('the Settings page without a session is the sign-in page', async (t) => {
  const f = fixture(t);
  assert.equal((await call(f.app, { path: '/settings' })).status, 401);
});

test('web settings survive a corrupt shadow manifest and repair it on clear-shadow', async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.dataDir, 'notes'), { recursive: true });
  writeFileSync(join(f.dataDir, 'notes/a.md'), 'alpha');
  reconcileExternal(f.openWrite());
  const manifestPath = join(f.dataDir, '.cairn/shadow/manifest.json');
  writeFileSync(manifestPath, '{broken');

  const viewed = f.settings.view(`${cookieName(port)}=${f.session()}`);
  assert.equal(viewed.state, 'ready');
  assert.deepEqual(viewed.shadow, { blobs: 1, bytes: 5 });

  const toggled = await f.post({ name: 'changeTrail', value: 'off' });
  assert.equal(toggled.status, 303);
  assert.equal(toggled.headers.location, '/settings?saved=changeTrail');
  assert.equal(features(loadConfig(f.dataDir)).changeTrail, false);

  const cookie = f.session();
  const cleared = await f.post(null, {
    path: '/settings/clear-shadow',
    cookie,
    body: f.form({ csrf: csrfToken(key, port, cookie), confirm: 'yes' }),
  });
  assert.equal(cleared.status, 303);
  assert.equal(cleared.headers.location, '/settings?saved=shadow');
  assert.deepEqual(readdirSync(join(f.dataDir, '.cairn/shadow/blobs')), []);
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')), { v: 1, initialized: false, entries: {} });
  assert.equal(readEvents(f.open()).at(-1).manifestReset, true);
});

test('the Home project picker write stores hidden ids and refuses malformed fields', async (t) => {
  const f = fixture(t);
  const cookie = f.session();
  const send = (fields, token = csrfToken(key, port, cookie, 'home-projects')) => {
    f.tick(1000); // stay under five writes per second
    const body = new URLSearchParams({ csrf: token, revision: f.revision(), ...fields }).toString();
    return call(f.app, { method: 'POST', path: '/settings/home-projects', body, headers: {
      origin: `http://${site}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded',
      cookie: `${cookieName(port)}=${cookie}` } });
  };
  mkdirSync(join(f.dataDir, 'projects'), { recursive: true });
  writeFileSync(join(f.dataDir, 'projects/third.md'), '---\nid: p-000003\ntitle: Third\n---\n');
  const before = f.stored();
  for (const fields of [{ 'listed:p-000001': '1', 'project:p-000001': 'yes' }, { 'listed:p-000001': 'on' },
    { 'listed:bad id': '1' }, { 'project:p-000002': 'on' }, { project: 'on' }, { 'p-000001': 'on' }, { extra: '1' },
    { revision: 'abc' }]) {
    assert.equal((await send(fields)).status, 400, JSON.stringify(fields));
  }
  // A token for the settings form does not work here.
  assert.equal((await send({ 'listed:p-000001': '1' }, csrfToken(key, port, cookie))).status, 403);
  assert.equal(f.stored(), before);
  const ok = await send({ 'listed:p-000001': '1', 'listed:P-OOOOO2': '1', 'listed:p-000003': '1',
    'project:P-OOOOO2': 'on' });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, '/?saved=projects');
  assert.deepEqual(loadConfig(f.dataDir).home.hiddenProjects, ['p-000001', 'p-000003']);
  const [event] = readEvents(f.open());
  assert.deepEqual([event.op, event.fields, event.actor], ['config.change', ['home.hiddenProjects'], 'web:owner']);
  f.tick(1000);
  const old = new URLSearchParams({ csrf: csrfToken(key, port, cookie, 'home-projects'), revision: 'a'.repeat(16) });
  assert.equal((await call(f.app, { method: 'POST', path: '/settings/home-projects', body: old.toString(), headers: {
    origin: `http://${site}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded',
    cookie: `${cookieName(port)}=${cookie}` } })).status, 409);
  assert.equal((await send({ 'listed:p-000001': '1', 'project:p-000001': 'on' })).status, 303);
  assert.deepEqual(loadConfig(f.dataDir).home.hiddenProjects, ['p-000003'], 'only the listed project changed');
});

test('the built Home shows the project picker with a home-projects token and the saved notice', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const project = (id, title, path) => ({ type: 'project', id, path, meta: {}, content: { title, snippet: '' } });
  const homeData = { pinned: [], recentNotes: [], openCards: [], journal: null, featuredProject: null,
    projects: [project('p-000002', 'Shown project', 'projects/shown.md')], projectCards: {},
    projectChoices: [{ id: 'p-000001', path: 'projects/hidden.md', title: '<b>Hidden</b>', tone: 2, shown: false },
      { id: 'p-000002', path: 'projects/shown.md', title: 'Shown project', tone: 5, shown: true },
      { id: 'p-000002', path: 'projects/duplicate.md', title: 'Duplicate id', tone: 5, shown: true }],
    hiddenProjects: ['p-000001'] };
  const f = fixture(t, { handler, cairn: { home: async () => ({ data: structuredClone(homeData), warnings: [] }) } });
  const cookie = f.session();
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  const home = await call(f.app, { path: '/', headers });
  assert.equal(home.status, 200);
  assert.equal(home.headers['referrer-policy'], 'same-origin');
  assert.match(home.body, /<form class="picker-form" method="post" action="\/settings\/home-projects">/u);
  const token = home.body
    .match(/action="\/settings\/home-projects">\s*<input type="hidden" name="csrf" value="([^"]+)"/u)[1];
  assert.ok(verifyCsrf(key, port, cookie, token, 'home-projects'));
  assert.ok(home.body.includes(`name="revision" value="${f.revision()}"`));
  assert.match(home.body, /<input type="hidden" name="listed:p-000001" value="1">/u);
  assert.match(home.body, /<input id="home-picker-projects%2Fhidden.md" type="checkbox" name="project:p-000001">/u);
  assert.match(home.body,
    /<input id="home-picker-projects%2Fshown.md" type="checkbox" name="project:p-000002" checked>/u);
  assert.match(home.body, /&lt;b&gt;Hidden&lt;\/b&gt;/u);
  assert.match(home.body, /id="home-picker-projects%2Fduplicate.md" type="checkbox"/u);
  assert.match(home.body, /id="home-picker-summary"/u);
  assert.match(home.body, /id="home-picker-save"/u);
  assert.match(home.body, />2\/3</u);
  assert.match(home.body, /href="\/projects">Tüm projeler/u);
  assert.doesNotMatch(home.body, /picker-saved/u);
  assert.match((await call(f.app, { path: '/?saved=projects', headers })).body,
    /role="status">Ana sayfa projeleri kaydedildi/u);
  homeData.projects = [];
  homeData.hiddenProjects = ['p-000001', 'p-000002'];
  assert.match((await call(f.app, { path: '/', headers })).body, /Ana sayfada gösterilecek proje seçmedin/u);
  // Without a session the page is the sign-in page; the picker never renders a form with an empty token.
  assert.equal((await call(f.app, { path: '/' })).status, 401);
});

test('the language write stores the code, records the web owner and switches the running interface', async (t) => {
  const switched = [];
  const f = fixture(t, { switchLanguage: (language) => switched.push(language) });
  const path = '/settings/language';
  const cookie = f.session(), csrf = csrfToken(key, port, cookie);
  const send = (fields, options = {}) => {
    f.tick(1000); // stay under five writes per second
    return f.post(null, { path, cookie, ...options,
      body: f.form({ csrf, language: 'tr', revision: f.revision(), ...fields }) });
  };
  const before = f.stored();

  // Fields are exactly `language` and `revision`.
  for (const fields of [{ language: 'de' }, { language: 'TR' }, { language: '' }, { language: 'on' },
    { extra: '1' }, { name: 'language' }, { revision: 'abc' }, { revision: 'A'.repeat(16) }]) {
    assert.equal((await send(fields)).status, 400, JSON.stringify(fields));
  }
  const raw = (body) => {
    f.tick(1000);
    return f.post(null, { path, cookie, body });
  };
  assert.equal((await raw(`csrf=${csrf}&revision=${f.revision()}`)).status, 400, 'no language');
  assert.equal((await raw(`csrf=${csrf}&language=tr`)).status, 400, 'no revision');
  assert.equal((await raw(`csrf=${csrf}&language=tr&language=en&revision=${f.revision()}`)).status, 400, 'repeated');

  // The shared guards: token, session, origin and content type.
  assert.equal((await raw(`language=tr&revision=${f.revision()}`)).status, 403, 'missing CSRF token');
  assert.equal((await send({ csrf: csrfToken(key, port, mintCookie(key, port)) })).status, 403);
  assert.equal((await send({ csrf: csrfToken(key, port, cookie, 'home-projects') })).status, 403, 'another form');
  assert.equal((await send({}, { headers: { origin: 'http://evil.test' } })).status, 403);
  assert.equal((await send({}, { headers: { cookie: undefined } })).status, 401);
  assert.equal((await send({}, { headers: { 'content-type': 'application/json' } })).status, 415);
  const stale = await send({ revision: '0123456789abcdef' });
  assert.equal(stale.status, 409);
  assert.match(stale.body, /sayfayı yenile/u);
  assert.equal(f.stored(), before, 'nothing was written');
  assert.deepEqual(readEvents(f.open()), []);
  assert.deepEqual(switched, [], 'a refused write never switches the interface');

  const done = await send({});
  assert.equal(done.status, 303);
  assert.equal(done.headers.location, '/settings?saved=language');
  assert.equal(loadConfig(f.dataDir).language, 'tr');
  assert.deepEqual(switched, ['tr']);
  const events = readEvents(f.open());
  assert.deepEqual(events.map((event) => [event.op, event.actor, event.fields, event.before, event.after]),
    [['config.change', 'web:owner', ['language'], undefined, undefined]]);
  assert.equal(f.settings.view(null).language, 'tr');
  assert.equal(features(loadConfig(f.dataDir)).mentions, true, 'the features are untouched');

  // Saving the stored value again writes and logs nothing, but still brings the interface in line with the file.
  const again = await send({});
  assert.equal(again.status, 303);
  assert.equal(readEvents(f.open()).length, 1);
  assert.deepEqual(switched, ['tr', 'tr']);
  assert.equal(readEvents(f.open()).some((event) => event.op === 'config.external'), false);
  // GET never writes and the path takes no query or trailing slash.
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  assert.equal((await call(f.app, { path: `${path}?language=en&revision=${f.revision()}`, headers })).status, 404);
  for (const target of [`${path}/`, `${path}?x=1`]) assert.equal((await send({}, { path: target })).status, 405);
  assert.equal(loadConfig(f.dataDir).language, 'tr');
});

test('by default a saved language switches this process, write messages included', async (t) => {
  const f = fixture(t);
  const path = '/settings/language';
  process.env.CAIRN_LANGUAGE = 'en';
  const refused = await f.post(null, { path, body: 'language=tr' });
  assert.equal(refused.status, 403);
  assert.match(refused.body, /<h1>Request refused<\/h1>/u);
  assert.match(refused.body, /<html lang="en">/u);
  const cookie = f.session(), csrf = csrfToken(key, port, cookie);
  const saved = await f.post(null, { path, cookie, body: f.form({ csrf, language: 'tr', revision: f.revision() }) });
  assert.equal(saved.status, 303);
  assert.equal(process.env.CAIRN_LANGUAGE, 'tr');
  const after = await f.post(null, { path, body: 'language=tr' });
  assert.match(after.body, /<h1>İstek reddedildi<\/h1>/u, 'the small write pages follow at once');
  assert.match(after.body, /<html lang="tr">/u);
  // A language set outside the web is not watched: the interface keeps its language until a restart or a save.
  setLanguage(f.openWrite(), { language: 'en', expectedRevision: f.revision(), actor: 'cli:owner' });
  assert.equal(process.env.CAIRN_LANGUAGE, 'tr');
  assert.equal(f.settings.view(null).language, 'en');
});

test('the built pages are in the new language right after the language POST, without a restart', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const { createRead } = await import('../server/read.mjs');
  const { createRenderPool } = await import('../server/render-pool.mjs');
  const pool = createRenderPool();
  t.after(() => pool.close());
  let f;
  const read = createRead({ open: () => f.open(), render: pool.render });
  const cairn = read;
  f = fixture(t, { handler, cairn, locals: { journal: { view: () => ({ state: 'off' }) } } });
  // A journal day whose body goes through the render pool's worker thread, started before the switch.
  mkdirSync(join(f.dataDir, 'journal'), { recursive: true });
  writeFileSync(join(f.dataDir, 'journal/2026-11-08.md'), '## Work\n\nA **bold** step through the worker.\n');
  const cookie = f.session();
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  const get = (path) => call(f.app, { path, headers });
  const save = (language) => f.post(null, { path: '/settings/language', cookie,
    body: f.form({ csrf: csrfToken(key, port, cookie), language, revision: f.revision() }) });
  const pages = ['/', '/settings', '/board', '/journal/2026-11-08', '/does-not-exist'];
  const expected = {
    tr: { title: 'Ayarlar', features: 'Özellikler', notFound: 'Sayfa bulunamadı',
      serverError: 'Bir şeyler ters gitti', saved: 'Kaydedildi: Dil' },
    en: { title: 'Settings', features: 'Features', notFound: 'Page not found',
      serverError: 'Something went wrong', saved: 'Saved: Language' },
  };
  const check = async (language, stored = language) => {
    const text = expected[language];
    for (const path of pages) {
      const response = await get(path);
      assert.match(response.body, new RegExp(`<html lang="${language}"`, 'u'), `${path} in ${language}`);
      assert.match(response.body, new RegExp(`aria-label="${text.title}"`, 'u'), `${path} shell in ${language}`);
    }
    const settings = await get('/settings?saved=language');
    assert.match(settings.body, new RegExp(`<title>${text.title} · Cairnboard</title>`, 'u'));
    assert.match(settings.body, new RegExp(`<h2 id="settings-features-title">${text.features}</h2>`, 'u'));
    assert.match(settings.body, new RegExp(`role="status"[^>]*>${text.saved}`, 'u'));
    assert.match(settings.body, new RegExp(`name="language" value="${stored}" checked`, 'u'));
    // A page that throws inside the app answers 500 with the app's own error page, rendered now, in this language.
    // (/settings reads its view without a catch of its own, so a throw there escapes the page.)
    const view = f.settings.view;
    f.settings.view = () => { throw new Error('settings view failed'); };
    const logged = t.mock.method(console, 'error', () => {});
    const broken = await get('/settings');
    logged.mock.restore();
    f.settings.view = view;
    assert.equal(broken.status, 500);
    assert.match(broken.body, new RegExp(`<html lang="${language}"`, 'u'));
    assert.match(broken.body,
      new RegExp(`<h1 id="state-title">${text.serverError}</h1>`, 'u'));
    const missing = await get('/does-not-exist');
    assert.equal(missing.status, 404);
    assert.match(missing.body, new RegExp(`<h1 id="state-title">${text.notFound}</h1>`, 'u'));
    // Markdown is rendered in the worker thread; it carries no interface text, and the page around it follows.
    const day = await get('/journal/2026-11-08');
    assert.equal(day.status, 200);
    assert.match(day.body, /<strong>bold<\/strong> step through the worker/u);
  };

  // The file's interface language is Turkish while the fresh data folder says English, as after a CLI change.
  await check('tr', 'en');
  const first = await save('en');
  assert.equal(first.status, 303);
  assert.equal(first.headers.location, '/settings?saved=language');
  assert.equal(readEvents(f.open()).length, 0, 'the stored value was already English');
  await check('en');
  f.tick(1000);
  assert.equal((await save('tr')).status, 303);
  assert.equal(loadConfig(f.dataDir).language, 'tr');
  await check('tr');
  f.tick(1000);
  assert.equal((await save('en')).status, 303);
  await check('en');
  assert.deepEqual(readEvents(f.open()).map((event) => [event.op, event.fields]),
    [['config.change', ['language']], ['config.change', ['language']]]);
});

test('update writes share the guard, CSRF and rate limit and recheck eligibility', async (t) => {
  const dir = tempDir(t), root = join(dir, 'node_modules/cairnboard');
  mkdirSync(root, { recursive: true });
  let checks = 0, stops = 0;
  const options = { dir, root, npm: { cli: 'npm-cli.js', globalRoot: () => dirname(root) }, fetch: async () => {
    checks++;
    return Response.json({ version: '99.0.0' });
  } };
  const updates = createUpdates({ ...options, shutdown: () => { stops++; } });
  const f = fixture(t, { updates });
  const send = (target, action, extra = {}) => {
    const cookie = target.session();
    return target.post(null, { path: `/settings/updates/${action}`, cookie,
      body: target.form({ csrf: csrfToken(key, port, cookie) }), ...extra });
  };
  const install = (extra) => send(f, 'install', extra);
  assert.equal((await install()).status, 409, 'no cached update');
  const cached = (latest) => writeUpdate(dir, 'check', { checkedAt: new Date().toISOString(), latest });
  cached(packageVersion);
  assert.equal((await install()).status, 409, 'already current');
  cached('99.0.0');
  assert.equal((await send(fixture(t, { updates: createUpdates(options) }), 'install')).status, 409);
  const withoutNpm = createUpdates({ ...options, npm: { cli: null, globalRoot: () => null }, shutdown() {} });
  assert.equal((await send(fixture(t, { updates: withoutNpm }), 'install')).status, 409);
  assert.deepEqual(withoutNpm.view({}).commands, []);
  assert.equal(withoutNpm.view({}).canInstall, false);
  assert.equal((await install({ body: '' })).status, 403);
  assert.equal((await install({ headers: { origin: 'https://example.org' } })).status, 403);
  assert.equal((await install({ headers: { cookie: '' } })).status, 401);
  assert.equal((await f.post({ command: 'npm' }, { path: '/settings/updates/install' })).status, 400);
  assert.equal((await f.post({ name: 'updateCheck', value: 'off' })).status, 303);
  assert.equal((await install()).status, 409);
  assert.equal((await send(f, 'check')).status, 400);
  assert.equal(checks, 0);
  assert.equal(stops, 0);
  assert.equal(readUpdate(dir, 'request'), null);
  assert.equal((await f.post({ name: 'updateCheck', value: 'on' })).status, 303);
  const checked = await send(f, 'check');
  assert.equal(checked.headers.location, '/settings#settings-updates');
  assert.equal(checks, 1, 'a manual check bypasses the daily cache');
  const cookie = f.session();
  for (let i = 0; i < 5; i++) assert.equal((await install({ cookie, body: '' })).status, 403);
  assert.equal((await install({ cookie, body: '' })).status, 429);
  assert.equal((await install()).status, 202);
  assert.equal(stops, 1);
  const { requestedAt, ...request } = readUpdate(dir, 'request');
  assert.ok(Number.isFinite(Date.parse(requestedAt)));
  const snapshot = snapshotName(new Date('2026-11-08T12:00:00Z')) + BEFORE_UPDATE;
  assert.deepEqual(request, { from: packageVersion, to: '99.0.0', type: 'global', snapshot });
  assert.ok(existsSync(join(f.dataDir, '.cairn/backup', snapshot, 'cairn-backup.json')));
  assert.equal((await install()).status, 409, 'one handoff only');
  const { routes } = createSettings({ key, port, open: f.open, home: f.home, updates,
    openWrite: () => assert.fail('a refused update must not open the data folder for writing') });
  assert.equal(routes.find(({ path }) => path === '/settings/updates/install').run({ values: {} }).status, 409);
});

test('a backup failure uses the message page and allows another install request', async (t) => {
  const dir = tempDir(t), root = join(dir, 'node_modules/cairnboard');
  mkdirSync(root, { recursive: true });
  writeUpdate(dir, 'check', { checkedAt: new Date().toISOString(), latest: '99.0.0' });
  let stops = 0, attempts = 0;
  const updates = createUpdates({ dir, root, npm: { cli: 'npm-cli.js', globalRoot: () => dirname(root) },
    shutdown: () => { stops++; }, backup(ctx, options) {
      if (++attempts === 1) throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
      assert.equal(ctx.mode, 'write');
      return createBackup(ctx, options);
    } });
  const f = fixture(t, { updates });
  const cookie = f.session();
  const post = () => f.post(null, { path: '/settings/updates/install', cookie,
    body: f.form({ csrf: csrfToken(key, port, cookie) }) });
  const failure = await post();
  assert.equal(failure.status, 503);
  assert.equal(failure.headers['x-cairn-refused'], 'backup-space');
  assert.match(failure.body, /<h1>Güncellemeler<\/h1>/u);
  assert.match(failure.body, /Disk dolu olduğu için yedek alınamadı\. Hiçbir şey kurulmadı\./u);
  assert.match(failure.body, /href="\/settings#settings-updates"/u);
  assert.equal(stops, 0);
  assert.equal(existsSync(join(dir, 'update-request.json')), false);
  assert.equal((await post()).status, 202);
  assert.equal(stops, 1);
});

test('Settings renders manual update steps only for a newer version and explains unknown installs', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const dir = tempDir(t), checkedAt = new Date().toISOString();
  const root = join(dir, 'node_modules/cairnboard');
  mkdirSync(root, { recursive: true });
  const page = async (globalRoot) => {
    const updates = createUpdates({ dir, root, npm: { globalRoot }, fetch: async () => Response.error() });
    const f = fixture(t, { updates, handler });
    const headers = { cookie: `${cookieName(port)}=${f.session()}` };
    const { body } = await call(f.app, { path: '/settings', headers });
    return body.match(/<section id="settings-updates"[^]*?<\/section>/u)[0];
  };
  const globalRoot = () => dirname(root);
  writeUpdate(dir, 'check', { checkedAt, latest: packageVersion });
  assert.doesNotMatch(await page(globalRoot), /npm install|cairn post-update|cairn start/u);
  writeUpdate(dir, 'check', { checkedAt, latest: '99.0.0' });
  const manual = await page(globalRoot);
  const install = ['cairnboard', '99.0.0'].join('@');
  assert.deepEqual([...manual.matchAll(/<code>([^<]+)<\/code>/gu)].map((match) => match[1]),
    [`npm install -g ${install}`, 'cairn post-update', 'cairn start']);
  const unknown = await page(() => null);
  assert.match(unknown, /Kurulum türü bilinmiyor\.[^<]*cairn post-update/u);
  assert.doesNotMatch(unknown, /npm install|cairn start|\/settings\/updates\/install/u);
});

test('Settings and notifications share update availability and only Settings consumes the result', async (t) => {
  if (!built) return integrationUnavailable(t, missingAppBuild);
  const { handler } = await import('../dist/app/server/entry.mjs');
  const dir = tempDir(t), checkedAt = new Date().toISOString();
  const root = join(dir, 'node_modules/cairnboard');
  mkdirSync(root, { recursive: true });
  const updates = createUpdates({ dir, root, npm: { cli: 'npm-cli.js', globalRoot: () => dirname(root) }, shutdown() {},
    fetch: async () => Response.json({ version: '99.0.0' }) });
  const f = fixture(t, { updates, handler });
  const get = (path) => call(f.app, { path, headers: { cookie: `${cookieName(port)}=${f.session()}` } });
  const items = async () => JSON.parse((await get('/api/notifications')).body).data.items;
  writeUpdate(dir, 'check', { checkedAt, latest: packageVersion });
  assert.deepEqual(await items(), []);
  writeUpdate(dir, 'check', { checkedAt, latest: '99.0.0' });
  writeUpdate(dir, 'result', { ok: false, output: '<failure>' });
  assert.deepEqual(await items(), [{ kind: 'update', key: 'update:99.0.0', version: '99.0.0',
    at: checkedAt, href: '/settings#settings-updates' }]);
  const background = await call(f.app, { path: '/settings', headers: { accept: '*/*',
    cookie: `${cookieName(port)}=${f.session()}` } });
  assert.doesNotMatch(background.body, /&lt;failure&gt;/u);
  const page = await get('/settings');
  assert.match(page.body, /releases\/tag\/v99\.0\.0/u);
  assert.match(page.body, /action="\/settings\/updates\/install"/u);
  assert.match(page.body, /<div[^>]*data-backup-manual[^>]*hidden[^>]*>/u);
  assert.match(page.body, /&lt;failure&gt;/u);
  assert.doesNotMatch(page.body, /Güncelleme öncesi yedek:/u);
  assert.doesNotMatch((await get('/settings')).body, /&lt;failure&gt;/u);
  const snapshot = `${snapshotName(new Date('2026-11-08T12:00:00Z'))}-2${BEFORE_UPDATE}`;
  writeUpdate(dir, 'result', { ok: true, postUpdate: 'skills refreshed', snapshot });
  const success = await get('/settings');
  assert.match(success.body, /skills refreshed/u);
  assert.ok(success.body.includes(`Güncelleme öncesi yedek: ${snapshot}`));
  writeUpdate(dir, 'result', { ok: false, snapshot });
  assert.ok((await get('/settings')).body.includes(`Güncelleme öncesi yedek: ${snapshot}`));
  for (const badName of [`../${snapshot}`, `${snapshot}\n`, `${snapshot}-other`, 'snapshot-2026-11-08T120000Z']) {
    writeUpdate(dir, 'result', { ok: false, snapshot: badName });
    assert.doesNotMatch((await get('/settings')).body, /Güncelleme öncesi yedek:/u);
  }
  writeUpdate(dir, 'check', { checkedAt, latest: '99.0.0', error: true });
  assert.equal((await items())[0]?.version, '99.0.0');
  const offline = await get('/settings');
  assert.match(offline.body, /Güncellemeler denetlenemedi/u);
  assert.match(offline.body, /releases\/tag\/v99\.0\.0/u);
  assert.doesNotMatch(offline.body, /action="\/settings\/updates\/install"/u);
  assert.equal((await f.post({ name: 'updateCheck', value: 'off' })).status, 303);
  assert.deepEqual(await items(), []);
  assert.doesNotMatch((await get('/settings')).body, /action="\/settings\/updates\//u);
});
