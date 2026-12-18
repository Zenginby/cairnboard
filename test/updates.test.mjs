import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runStart } from '../cli/commands/start.mjs';
import { packageVersion } from '../core/agent.mjs';
import { stateDir } from '../core/roots.mjs';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands, writeUpdate,
  LATEST_SPEC } from '../core/updates.mjs';
import { createUpdates } from '../server/updates.mjs';
import { tempDir } from './support/env.mjs';

test('update precedence follows semver and only prerelease installations see prereleases', () => {
  assert.ok(updateAvailable('1.9.9', '1.10.0'));
  assert.ok(!updateAvailable('2.0.0', '1.10.0'));
  assert.ok(!updateAvailable('1.2.3', '2.0.0-alpha'));
  assert.ok(updateAvailable('2.0.0-rc.9', '2.0.0-rc.10'));
  assert.ok(updateAvailable('2.0.0-rc.10', '2.0.0'));
  assert.ok(!updateAvailable('1.0.0+one', '1.0.0+two'));
  for (const version of ['invalid', '2.0.0/other', '01.0.0', '2.0', null]) {
    assert.ok(!updateAvailable('1.0.0', version));
  }
});

test('checks return cached status immediately, share a request, and cache failures for a day', async (t) => {
  const dir = tempDir(t);
  let now = Date.UTC(2026, 0, 1), calls = 0;
  const updates = createUpdates({ dir, now: () => now, fetch: async (url, options) => {
    calls++;
    assert.equal(url, 'https://registry.npmjs.org/cairnboard/latest');
    assert.deepEqual(options.headers, { 'User-Agent': 'Cairnboard' });
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    if (calls === 2) throw new Error('offline');
    return Response.json({ version: '99.0.0', other: 'ignored' });
  } });
  const off = { features: { updateCheck: false } };
  assert.equal(updates.status(off), null);
  assert.equal(calls, 0);
  assert.equal(updates.status({}), null);
  assert.equal(updates.status({}), null);
  await updates.check();
  assert.deepEqual(readUpdate(dir, 'check'), { checkedAt: new Date(now).toISOString(), latest: '99.0.0' });
  assert.equal(updates.status(off), null);
  now += 86_400_000 - 1;
  assert.ok(updates.status({}).available);
  assert.equal(calls, 1);
  now++;
  assert.ok(updates.status({}).available);
  assert.equal(calls, 2);
  await updates.check();
  assert.deepEqual(updates.status({}), { checkedAt: new Date(now).toISOString(), latest: null,
    error: true, available: false });
  assert.equal(calls, 2);
  await updates.check();
  assert.ok(updates.status({}).available);
  assert.equal(calls, 3);
});

test('only global installs and git checkouts have an update command', () => {
  assert.equal(installType('/lib/node_modules/cairnboard/', false), 'global');
  assert.equal(installType('C:\\cache\\_npx\\a\\node_modules\\cairnboard', false), 'npx');
  assert.equal(installType('/tmp/cairnboard', false), 'unknown');
  assert.equal(installType('/lib/node_modules/cairnboard', true), 'linked');
  assert.deepEqual(updateCommands('linked'), [['git', 'pull', '--ff-only'], ['npm', 'ci'],
    ['npm', 'run', 'build:cli'], ['npm', 'run', 'build:app']]);
  for (const type of ['npx', 'unknown']) assert.deepEqual(updateCommands(type), []);
});

test('linked updates require a clean main checkout, including untracked files', (t) => {
  const root = tempDir(t);
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q', '-b', 'main');
  assert.equal(installType(root), 'linked');
  assert.ok(cleanMain(root, spawnSync));
  const dir = tempDir(t);
  const updates = createUpdates({ dir, root, spawnSync, shutdown() {}, fetch: async () => Response.error() });
  writeUpdate(dir, 'check', { checkedAt: new Date().toISOString(), latest: '99.0.0' });
  git('switch', '-q', '-c', 'topic');
  assert.equal(updates.request({}), false);
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  writeFileSync(join(root, 'new.txt'), 'new');
  assert.ok(!cleanMain(root, spawnSync));
  git('add', 'new.txt');
  assert.equal(updates.request({}), false);
  assert.equal(readUpdate(dir, 'request'), null);
});

// Simulate the server and updater without starting a listener, contacting npm or replacing the real installation.
async function launchFixture(t, { exit = 75, request = {}, failure = false, interrupt = false } = {}) {
  const home = tempDir(t), root = join(home, 'node_modules/cairnboard');
  mkdirSync(join(root, 'dist/app/server'), { recursive: true });
  writeFileSync(join(root, 'dist/app/server/entry.mjs'), '');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: packageVersion }));
  const env = { HOME: home }, dir = stateDir({ home, env });
  const calls = [], stdout = new PassThrough(), stderr = new PassThrough();
  const launch = (command, args, options) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(),
      kill: () => {} });
    queueMicrotask(() => {
      if (args[0] === join(root, 'server/start.mjs')) {
        if (calls.length === 1 && request && exit === 75) {
          writeUpdate(dir, 'request', { requestedAt: new Date().toISOString(), type: 'global',
            from: packageVersion, to: '99.0.0', ...request });
        }
        child.emit('exit', calls.length === 1 ? exit : 0);
      } else {
        if (interrupt) process.emit('SIGINT');
        if (failure) child.stderr.write('x'.repeat(5000) + '\n\x1b[31mfailed\x1b[0m');
        else child.stdout.write(args.includes('post-update') ? 'skills refreshed\n' : 'installed\n');
        child.emit('close', failure ? 1 : 0);
      }
    });
    return child;
  };
  const result = await runStart(null, [], { data: home }, { env, cwd: home, stdout, stderr }, { root, launch });
  assert.equal(readUpdate(dir, 'request'), null);
  assert.equal(calls[0].options.env.CAIRN_SUPERVISED, '1');
  assert.ok(calls.every(({ options }) => options.shell === false));
  return { calls, root, exit: result.exit, result: readUpdate(dir, 'result'), stdout };
}

test('start passes exit codes through and needs a request as well as exit 75', async (t) => {
  for (const exit of [0, 1, 75]) {
    const run = await launchFixture(t, { exit, request: false });
    assert.equal(run.exit, exit);
    assert.equal(run.calls.length, 1);
    assert.equal(run.result, null);
  }
});

test('start discards stale, mismatched or invalid requests without executing a command', async (t) => {
  for (const request of [{ requestedAt: new Date(0).toISOString() }, { type: 'linked' },
    { from: '0.0.0' }, { to: packageVersion }, { to: 'latest' }]) {
    const run = await launchFixture(t, { request });
    assert.equal(run.exit, 75);
    assert.equal(run.calls.length, 1);
    assert.equal(run.result, null);
  }
});

test('start runs the new CLI after installation, records the summary and restarts without opening', async (t) => {
  const { calls, root, exit, result, stdout } = await launchFixture(t);
  assert.equal(exit, 0);
  assert.equal(calls[1].command, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  assert.deepEqual(calls[1].args, ['install', '-g', LATEST_SPEC]);
  assert.equal(calls[2].command, process.execPath);
  assert.deepEqual(calls[2].args, [join(root, 'cli/cairn.mjs'), 'post-update']);
  assert.deepEqual(calls[3].args, [join(root, 'server/start.mjs'), '--no-open']);
  assert.equal(stdout.read().toString(), 'installed\nskills refreshed\n');
  assert.equal(result.ok, true);
  assert.equal(result.output, 'installed');
  assert.equal(result.postUpdate, 'skills refreshed');
});

test('a failed install skips post-update, records a bounded clean tail and restarts', async (t) => {
  const { result, calls } = await launchFixture(t, { failure: true });
  assert.equal(result.ok, false);
  assert.match(result.output, /failed/u);
  assert.doesNotMatch(result.output, /[\n\x1b]/u);
  assert.ok(Buffer.byteLength(result.output) <= 4096);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args.at(-1), '--no-open');
});

test('Ctrl-C during install stops the loop before post-update or restart', async (t) => {
  const run = await launchFixture(t, { interrupt: true });
  assert.equal(run.exit, 130);
  assert.equal(run.calls.length, 2);
});
