import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, openSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runStart } from '../cli/commands/start.mjs';
import { packageVersion } from '../core/agent.mjs';
import { BEFORE_UPDATE, createBackup, listBackups, snapshotName } from '../core/backup.mjs';
import { openContext } from '../core/context.mjs';
import { __setFsHooks, __setTestFsync } from '../core/fsx.mjs';
import { stateDir } from '../core/roots.mjs';
import { cleanMain, installType, npmCliPath, readUpdate, updateAvailable, updateCommands, updateNpm,
  writeUpdate } from '../core/updates.mjs';
import { createUpdates } from '../server/updates.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const snapshot = snapshotName(new Date('2026-11-08T12:00:00Z')) + BEFORE_UPDATE;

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
  assert.deepEqual(updates.status({}), { checkedAt: new Date(now).toISOString(), latest: '99.0.0',
    error: true, available: true });
  assert.equal(calls, 2);
  await updates.check();
  assert.ok(updates.status({}).available);
  assert.equal(calls, 3);
});

test('startup checks only when enabled and the saved check is missing or an hour old', async (t) => {
  const now = Date.UTC(2026, 0, 1);
  const hour = 3_600_000;
  for (const { name, age, enabled = true, error = false, expected } of [
    { name: 'disabled', enabled: false, expected: 0 },
    { name: 'fresh', age: hour - 1, expected: 0 },
    { name: 'stale', age: hour, expected: 1 },
    { name: 'missing', expected: 1 },
    { name: 'network error', error: true, expected: 1 },
  ]) {
    await t.test(name, async (t) => {
      const dir = tempDir(t);
      const config = { features: { updateCheck: enabled } };
      if (age !== undefined) {
        writeUpdate(dir, 'check', { checkedAt: new Date(now - age).toISOString(), latest: packageVersion });
      }
      let calls = 0;
      const updates = createUpdates({ dir, now: () => now, fetch: async () => {
        calls++;
        if (error) throw new Error('offline');
        return Response.json({ version: '99.0.0' });
      } });
      const before = updates.status(config, { startup: true });
      assert.equal(before?.latest ?? null, age === undefined ? null : packageVersion);
      assert.equal(calls, expected);
      if (expected) {
        await updates.check();
        assert.equal(calls, 1);
        assert.equal(updates.status(config).error, error);
      }
    });
  }
});

test('an offline startup keeps the last release and refuses an install handoff', async (t) => {
  const dir = tempDir(t), now = Date.UTC(2026, 0, 1);
  writeUpdate(dir, 'check', { checkedAt: new Date(now - 3_600_000).toISOString(), latest: '99.0.0' });
  const updates = createUpdates({ dir, now: () => now, npm: { cli: 'npm-cli.js' },
    fetch: async () => { throw new Error('offline'); },
    onLatestChange: () => assert.fail('The known version did not change'),
    shutdown: () => assert.fail('A failed check cannot start an install'),
    backup: () => assert.fail('A failed check cannot start a backup'),
  });
  assert.ok(updates.status({}, { startup: true }).available);
  await updates.check();
  const cache = { checkedAt: new Date(now).toISOString(), latest: '99.0.0', error: true };
  assert.deepEqual(readUpdate(dir, 'check'), cache);
  const reopened = createUpdates({ dir, now: () => now });
  assert.deepEqual(reopened.status({}, { background: false }), { ...cache, available: true });
  assert.equal(updates.view({}).canInstall, false);
  assert.deepEqual(updates.request({ config: {} }), { refused: true });
});

test('a registry body above 64 KiB aborts the request and caches an error', async (t) => {
  const dir = tempDir(t), now = Date.now();
  let signal;
  const updates = createUpdates({ dir, now: () => now, fetch: async (_url, options) => {
    signal = options.signal;
    const body = new ReadableStream({ start(stream) {
      stream.enqueue(Buffer.from(JSON.stringify({ version: '99.0.0' }).padEnd(64 * 1024)));
      stream.enqueue(Buffer.from(' '));
      stream.close();
    } });
    return new Response(body);
  } });
  await updates.check();
  assert.ok(signal.aborted);
  assert.deepEqual(readUpdate(dir, 'check'), { checkedAt: new Date(now).toISOString(), latest: null, error: true });
});

test('a cache write failure limits background attempts to once an hour', async (t) => {
  const dir = join(tempDir(t), 'state');
  writeFileSync(dir, '');
  let now = Date.UTC(2026, 0, 1), calls = 0;
  const updates = createUpdates({ dir, now: () => now, fetch: async () => {
    calls++;
    return Response.json({ version: '99.0.0' });
  } });
  updates.status({});
  await updates.check();
  assert.equal(calls, 1);
  assert.deepEqual(updates.status({}), { checkedAt: new Date(now).toISOString(), latest: null,
    error: true, available: false });
  now += 3_600_000 - 1;
  updates.status({});
  assert.equal(calls, 1);
  now++;
  rmSync(dir);
  updates.status({});
  await updates.check();
  assert.equal(calls, 2);
  assert.ok(updates.status({}).available);
  assert.equal(calls, 2);
});

test('only the actual global install is eligible among node_modules installations', (t) => {
  const home = tempDir(t), modules = join(home, 'global', 'node_modules');
  const global = join(modules, 'cairnboard'), local = join(home, 'project', 'node_modules', 'cairnboard');
  for (const dir of [global, local]) mkdirSync(dir, { recursive: true });
  const alias = join(home, 'alias');
  symlinkSync(global, alias, 'junction');
  assert.equal(installType(global, () => modules), 'global');
  assert.equal(installType(alias, () => modules), 'global');
  assert.equal(installType(local, () => modules), 'unknown');
  assert.equal(installType(global), 'unknown');
  const cached = 'C:\\cache\\_npx\\a\\node_modules\\cairnboard';
  assert.equal(installType(cached, () => assert.fail('unexpected probe')), 'npx');
  assert.deepEqual(updateCommands('linked'), [['git', 'pull', '--ff-only'], ['npm', 'ci'],
    ['npm', 'run', 'build:cli'], ['npm', 'run', 'build:app']]);
  for (const type of ['npx', 'unknown']) assert.deepEqual(updateCommands(type), []);
});

test('the update view only offers manual commands for a newer version and a known install', (t) => {
  const dir = tempDir(t), now = Date.UTC(2026, 0, 1), checkedAt = new Date(now).toISOString();
  const modules = join(dir, 'node_modules'), global = join(modules, 'cairnboard');
  const linked = join(dir, 'checkout'), unknown = join(dir, 'project/node_modules/cairnboard');
  for (const path of [global, join(linked, '.git'), unknown]) mkdirSync(path, { recursive: true });
  const view = (root, config = {}) => createUpdates({ dir, root, now: () => now,
    npm: { globalRoot: () => modules }, fetch: async () => Response.error() }).view(config);
  for (const cache of [{ latest: null, error: true }, { latest: packageVersion }]) {
    writeUpdate(dir, 'check', { checkedAt, ...cache });
    assert.deepEqual(view(global).commands, []);
    assert.deepEqual(view(linked).commands, []);
  }
  writeUpdate(dir, 'check', { checkedAt, latest: '99.0.0' });
  assert.deepEqual(view(global, { features: { updateCheck: false } }).commands, []);
  assert.deepEqual(view(linked).commands, [
    'git pull --ff-only', 'npm ci', 'npm run build:cli', 'npm run build:app', 'cairn post-update',
  ]);
  const local = view(unknown);
  assert.equal(local.type, 'unknown');
  assert.equal(local.available, true);
  assert.deepEqual(local.commands, []);
});

test('resolves npm beside Node and probes its global root once without a shell', (t) => {
  assert.equal(npmCliPath('/prefix/bin/node', 'linux'), '/prefix/lib/node_modules/npm/bin/npm-cli.js');
  assert.equal(npmCliPath('C:\\Node\\node.exe', 'win32'), 'C:\\Node\\node_modules\\npm\\bin\\npm-cli.js');
  const home = tempDir(t);
  const node = join(home, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  const cli = npmCliPath(node), modules = join(home, 'global');
  const missing = updateNpm({ home, node, spawnSync: () => assert.fail('npm is missing') });
  assert.equal(missing.cli, null);
  assert.equal(missing.globalRoot(), null);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '');
  let calls = 0;
  const npm = updateNpm({ home, node, spawnSync(command, args, options) {
    calls++;
    assert.equal(command, node);
    assert.deepEqual(args, [cli, 'root', '-g']);
    assert.equal(options.cwd, home);
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 2000);
    return { status: 0, stdout: modules + '\n' };
  } });
  assert.equal(npm.cli, cli);
  assert.equal(npm.globalRoot(), modules);
  assert.equal(npm.globalRoot(), modules);
  assert.equal(calls, 1);
});

test('linked updates require a clean main checkout, including untracked files', (t) => {
  const root = tempDir(t);
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q', '-b', 'main');
  assert.equal(installType(root), 'linked');
  assert.ok(cleanMain(root, spawnSync));
  const dir = tempDir(t);
  const updates = createUpdates({ dir, root, spawnSync, npm: { cli: 'npm-cli.js' },
    shutdown() {}, fetch: async () => Response.error(), backup: () => assert.fail('ineligible checkout') });
  writeUpdate(dir, 'check', { checkedAt: new Date().toISOString(), latest: '99.0.0' });
  git('switch', '-q', '-c', 'topic');
  assert.deepEqual(updates.request({ config: {} }), { refused: true });
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  writeFileSync(join(root, 'new.txt'), 'new');
  assert.ok(!cleanMain(root, spawnSync));
  git('add', 'new.txt');
  assert.deepEqual(updates.request({ config: {} }), { refused: true });
  assert.equal(readUpdate(dir, 'request'), null);
});

function requestFixture(t, backup) {
  const dir = tempDir(t), dataDir = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  const modules = join(dir, 'node_modules'), root = join(modules, 'cairnboard');
  mkdirSync(root, { recursive: true });
  const options = { home: dir, dataDir, clock, env: {} };
  seedDataDir(dataDir, options);
  const ctx = openContext({ ...options, mode: 'write' });
  const now = () => clock.now().getTime();
  writeUpdate(dir, 'check', { checkedAt: new Date(now()).toISOString(), latest: '99.0.0' });
  const shutdown = () => assert.fail('a request must wait for the response before shutdown');
  const updates = createUpdates({ dir, root, now, npm: { cli: 'npm-cli.js', globalRoot: () => modules },
    shutdown, backup });
  return { dir, ctx, updates, shutdown, backups: () => listBackups(join(ctx.root, '.cairn/backup')) };
}

test('the snapshot is complete before the update request is published and only one request is made', (t) => {
  let calls = 0;
  const f = requestFixture(t, (ctx, options) => {
    calls++;
    assert.equal(ctx, f.ctx);
    assert.deepEqual(options, { keep: 3, suffix: '-before-update' });
    assert.deepEqual(f.updates.request(ctx), { refused: true });
    return createBackup(ctx, options);
  });
  const requestFile = join(f.dir, 'update-request.json');
  t.after(() => __setFsHooks());
  __setFsHooks({ rename(from, to) {
    if (to === requestFile) {
      assert.equal(existsSync(requestFile), false);
      assert.deepEqual(f.backups().map(({ name }) => name), [snapshot]);
      assert.ok(existsSync(join(f.backups()[0].path, 'data/.cairn/config.json')));
    }
    renameSync(from, to);
  } });
  assert.deepEqual(f.updates.request(f.ctx), { afterFinish: f.shutdown });
  assert.equal(readUpdate(f.dir, 'request').snapshot, snapshot);
  assert.deepEqual(f.updates.request(f.ctx), { refused: true });
  assert.equal(calls, 1);
});

test('the update refuses a change in eligibility during the backup', (t) => {
  const f = requestFixture(t, (ctx, options) => {
    const result = createBackup(ctx, options);
    writeUpdate(f.dir, 'check', { checkedAt: ctx.clock.now().toISOString(), latest: packageVersion });
    return result;
  });
  assert.deepEqual(f.updates.request(f.ctx), { refused: true });
  assert.equal(f.backups().length, 1);
  assert.equal(existsSync(join(f.dir, 'update-request.json')), false);
});

test('backup failures leave no update request and allow a retry', (t) => {
  for (const [reason, codes] of Object.entries({ busy: ['conflict', 'locked'], space: ['ENOSPC', 'EDQUOT'],
    permission: ['EACCES', 'EPERM', 'EROFS'], failed: ['EIO', undefined] })) {
    for (const code of codes) {
      let attempts = 0;
      const f = requestFixture(t, (ctx, options) => {
        if (++attempts === 1) throw Object.assign(new Error('Backup error'), { code });
        return createBackup(ctx, options);
      });
      assert.deepEqual(f.updates.request(f.ctx), { backup: reason }, code);
      assert.equal(existsSync(join(f.dir, 'update-request.json')), false);
      assert.deepEqual(f.backups(), []);
      assert.deepEqual(f.updates.request(f.ctx), { afterFinish: f.shutdown });
      assert.equal(readUpdate(f.dir, 'request').snapshot, snapshot);
    }
  }
});

test('files left out of the snapshot are named in the terminal', (t) => {
  const f = requestFixture(t, (ctx, options) =>
    ({ ...createBackup(ctx, options), warnings: ['backup_skipped:notes/a\u001b[2Jb\u009b\u202e.md'] }));
  const log = t.mock.method(console, 'error', () => {});
  assert.deepEqual(f.updates.request(f.ctx), { afterFinish: f.shutdown });
  assert.deepEqual(log.mock.calls.map((call) => call.arguments),
    [['Backup before the update:', '["backup_skipped:notes/a\\u001b[2Jb.md"]']]);
});

test('a request write failure leaves the snapshot and permits a retry', (t) => {
  t.mock.method(console, 'error', () => {});
  const f = requestFixture(t);
  const requestFile = join(f.dir, 'update-request.json');
  t.after(() => __setFsHooks());
  __setFsHooks({ rename(from, to) {
    if (to === requestFile) throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    renameSync(from, to);
  } });
  assert.deepEqual(f.updates.request(f.ctx), { refused: true });
  assert.equal(existsSync(requestFile), false);
  assert.equal(f.backups().length, 1);
  __setFsHooks();
  assert.deepEqual(f.updates.request(f.ctx), { afterFinish: f.shutdown });
  assert.equal(f.backups().length, 2);
});

test('a request whose directory flush fails is removed', { skip: process.platform === 'win32' }, (t) => {
  t.mock.method(console, 'error', () => {});
  const f = requestFixture(t);
  const requestFile = join(f.dir, 'update-request.json');
  __setTestFsync(false);
  t.after(() => { __setTestFsync(); __setFsHooks(); });
  __setFsHooks({ syncDirectory(dir) {
    if (dir === f.dir) {
      assert.ok(existsSync(requestFile));
      throw Object.assign(new Error('Flush failed'), { code: 'EIO' });
    }
  } });
  assert.deepEqual(f.updates.request(f.ctx), { refused: true });
  assert.equal(existsSync(requestFile), false);
  assert.equal(f.backups().length, 1);
});

test('pruning errors after a complete snapshot do not stop the update', (t) => {
  const f = requestFixture(t);
  t.after(() => __setFsHooks());
  __setFsHooks({ openSync(path, ...args) {
    if (path === join(f.ctx.root, '.cairn/locks/_backup.lock')) {
      throw Object.assign(new Error('Could not prune'), { code: 'EIO' });
    }
    return openSync(path, ...args);
  } });
  assert.deepEqual(f.updates.request(f.ctx), { afterFinish: f.shutdown });
  assert.equal(readUpdate(f.dir, 'request').snapshot, snapshot);
  assert.equal(f.backups().length, 1);
});

// Simulate the server and updater without starting a listener, contacting npm or replacing the real installation.
async function launchFixture(t, { exit = 75, request = {}, failure = false, interrupt = false,
  unchanged = false, manifest = 'valid', hasNpm = true } = {}) {
  const home = tempDir(t), root = join(home, 'node_modules/cairnboard');
  mkdirSync(join(root, 'dist/app/server'), { recursive: true });
  writeFileSync(join(root, 'dist/app/server/entry.mjs'), '');
  const packageFile = join(root, 'package.json');
  if (manifest !== 'missing') {
    writeFileSync(packageFile, manifest === 'valid' ? JSON.stringify({ version: packageVersion }) : manifest);
  }
  const npm = { cli: hasNpm ? join(home, 'npm-cli.js') : null, globalRoot: () => dirname(root) };
  const env = { HOME: home, GIT_TERMINAL_PROMPT: '1', GIT_SSH_COMMAND: 'custom-ssh' };
  const dir = stateDir({ home, env });
  const calls = [], stdout = new PassThrough(), stderr = new PassThrough();
  // Collect as it arrives: read() on a paused PassThrough can miss a write still in its transform queue.
  const collected = { stdout: '', stderr: '' };
  stdout.on('data', (chunk) => { collected.stdout += chunk; });
  stderr.on('data', (chunk) => { collected.stderr += chunk; });
  const sink = (name) => ({ read: () => Buffer.from(collected[name]) });
  const launch = (command, args, options) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null, kill: () => assert.notEqual(interrupt, 'exited', 'child already exited') });
    queueMicrotask(() => {
      if (args[0] === join(root, 'server/start.mjs')) {
        if (calls.length === 1 && request && exit === 75) {
          writeUpdate(dir, 'request', { requestedAt: new Date().toISOString(), type: 'global',
            from: packageVersion, to: '99.0.0', ...request });
        }
        child.emit('exit', calls.length === 1 ? exit : 0);
      } else {
        if (interrupt === 'exited') child.exitCode = 0;
        if (interrupt) process.emit('SIGINT');
        if (failure) child.stderr.write('x'.repeat(5000) + '\n\x1b[31mfailed\x1b[0m');
        else if (args.includes('post-update')) child.stdout.write('skills refreshed\n');
        else {
          if (!unchanged) writeFileSync(packageFile, JSON.stringify({ version: '99.0.0' }));
          child.stdout.write('installed\n');
        }
        // Like a real child, close only after both pipes have delivered their data.
        child.stdout.end();
        child.stderr.end();
        Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')])
          .then(() => child.emit('close', failure ? 1 : 0));
      }
    });
    return child;
  };
  const result = await runStart(null, [], { data: home }, { env, cwd: home, stdout, stderr }, { root, launch, npm });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readUpdate(dir, 'request'), null);
  assert.equal(calls[0].options.env.CAIRN_SUPERVISED, '1');
  assert.ok(calls.every(({ options }) => options.shell === false));
  return { calls, home, root, npm, exit: result.exit, result: readUpdate(dir, 'result'),
    stdout: sink('stdout'), stderr: sink('stderr') };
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

test('start skips a requested update without npm or a readable manifest', async (t) => {
  const withoutNpm = await launchFixture(t, { hasNpm: false });
  assert.equal(withoutNpm.exit, 75);
  assert.equal(withoutNpm.calls.length, 1);
  for (const manifest of ['missing', '{', '{}']) {
    const { calls, exit, stderr } = await launchFixture(t, { manifest });
    assert.equal(exit, 75);
    assert.equal(calls.length, 1);
    assert.match(stderr.read().toString(), /^Cannot read [^\n]+\n$/u);
  }
});

test('start runs the new CLI after installation, records the summary and restarts without opening', async (t) => {
  const { calls, home, root, npm, exit, result, stdout } = await launchFixture(t, { request: { snapshot } });
  assert.equal(exit, 0);
  assert.equal(calls[1].command, process.execPath);
  assert.deepEqual(calls[1].args, [npm.cli, 'install', '-g', ['cairnboard', '99.0.0'].join('@')]);
  assert.equal(calls[2].command, process.execPath);
  assert.deepEqual(calls[2].args, [join(root, 'cli/cairn.mjs'), 'post-update']);
  assert.deepEqual(calls[3].args, [join(root, 'server/start.mjs'), '--no-open']);
  for (const { options } of calls.slice(1, 3)) {
    assert.equal(options.cwd, home);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(options.env.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
  }
  assert.equal(stdout.read().toString(), 'installed\nskills refreshed\n');
  assert.equal(result.ok, true);
  assert.equal(result.output, 'installed');
  assert.equal(result.postUpdate, 'skills refreshed');
  assert.equal(result.snapshot, snapshot);
});

test('a failed install skips post-update, records a bounded clean tail and restarts', async (t) => {
  const { result, calls } = await launchFixture(t, { failure: true, request: { snapshot } });
  assert.equal(result.ok, false);
  assert.equal(result.snapshot, snapshot);
  assert.match(result.output, /failed/u);
  assert.doesNotMatch(result.output, /[\n\x1b]/u);
  assert.ok(Buffer.byteLength(result.output) <= 4096);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args.at(-1), '--no-open');
});

test('an unchanged installed version counts as a failure and skips post-update', async (t) => {
  const { calls, result } = await launchFixture(t, { unchanged: true });
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, 'snapshot'), false);
  assert.match(result.output, /Installed version stayed at/u);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args.at(-1), '--no-open');
});

test('Ctrl-C during install stops the loop before post-update or restart', async (t) => {
  const run = await launchFixture(t, { interrupt: true });
  assert.equal(run.exit, 130);
  assert.equal(run.calls.length, 2);
});

test('a signal after the updater exits does not signal the exited child', async (t) => {
  const run = await launchFixture(t, { interrupt: 'exited' });
  assert.equal(run.exit, 130);
  assert.equal(run.calls.length, 2);
});
