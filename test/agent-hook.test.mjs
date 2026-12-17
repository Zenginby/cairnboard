import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { installHook, hookStatus, cliInvocation, repoRoot } from '../core/agent.mjs';
import { checkData } from '../core/doctor.mjs';
import { initDataDir } from '../core/roots.mjs';
import { ensureCliBuild } from './support/cli-build.mjs';
import { runCli } from './support/cli.mjs';
import { tempDir, fixedClock } from './support/env.mjs';

const clock = fixedClock('2026-11-01T12:34:56Z');
before(ensureCliBuild);
const invocation = 'node "/acme/cairnboard/dist/cairn.mjs"';
const command = `${invocation} wiki hook`;
const settingsOf = (home) => join(home, '.claude/settings.json');
const read = (home) => JSON.parse(fs.readFileSync(settingsOf(home), 'utf8'));
const entries = (settings) => settings.hooks.PreToolUse.flatMap((group) => group.hooks.map((hook) => [group.matcher, hook.command]))
  .filter(([, c]) => c.endsWith(' wiki hook'));

function setup(t, settings) {
  const home = tempDir(t);
  if (settings !== undefined) {
    fs.mkdirSync(join(home, '.claude'));
    fs.writeFileSync(settingsOf(home), typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2));
  }
  let stderr = '';
  return { home, io: { env: {}, clock, stderr: { write: (text) => { stderr += text; } } }, err: () => stderr };
}

test('install adds one Write|Edit PreToolUse entry to empty settings, atomically, with no backup', (t) => {
  const f = setup(t);
  const result = installHook({ home: f.home, invocation, io: f.io });
  assert.equal(result.path, settingsOf(f.home));
  assert.deepEqual(read(f.home), { hooks: { PreToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command }] }] } });
  assert.deepEqual(fs.readdirSync(join(f.home, '.claude')), ['settings.json']);
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: {} }), { installed: true, current: true });
});

test('install keeps other hooks and settings, backs up the old file and stays single on repeat', (t) => {
  const other = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] };
  const stale = { matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'node "/old/place/dist/cairn.mjs" wiki hook' }, { type: 'command', command: 'lint.sh' }] };
  const original = { model: 'opus', permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [other, stale], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const f = setup(t, original);
  const before = fs.readFileSync(settingsOf(f.home), 'utf8');
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: {} }), { installed: true, current: false });
  const result = installHook({ home: f.home, invocation, io: f.io });
  assert.match(result.diff, /^-.*\/old\/place/mu);
  assert.match(result.diff, /^\+.*\/acme\/cairnboard/mu);
  const after = read(f.home);
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.permissions, original.permissions);
  assert.deepEqual(after.hooks.Stop, original.hooks.Stop);
  assert.deepEqual(after.hooks.PreToolUse.filter((group) => group.matcher === 'Bash'), [other]);
  assert.ok(after.hooks.PreToolUse.some((group) => group.hooks.some((hook) => hook.command === 'lint.sh')));
  assert.deepEqual(entries(after), [['Write|Edit', command]]);
  const backup = join(f.home, '.claude/settings.json.cairnboard-20261101123456.bak');
  assert.equal(fs.readFileSync(backup, 'utf8'), before);
  const second = installHook({ home: f.home, invocation, io: f.io });
  assert.equal(second.diff, '');
  assert.deepEqual(entries(read(f.home)), [['Write|Edit', command]]);
  assert.deepEqual(fs.readdirSync(join(f.home, '.claude')).sort(), ['settings.json', 'settings.json.cairnboard-20261101123456.bak']);
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: {} }), { installed: true, current: true });
});

test('dry run writes nothing, shows the diff on stderr; invalid JSON is refused untouched', (t) => {
  const f = setup(t, { model: 'opus' });
  const before = fs.readFileSync(settingsOf(f.home), 'utf8');
  installHook({ home: f.home, invocation, io: f.io, dryRun: true });
  assert.match(f.err(), /\+.*wiki hook/u);
  assert.equal(fs.readFileSync(settingsOf(f.home), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(join(f.home, '.claude')), ['settings.json']);
  for (const bad of ['{ "hooks": ', '[]', '{"hooks": []}', '{"hooks":{"PreToolUse":{}}}']) {
    const g = setup(t, bad);
    assert.throws(() => installHook({ home: g.home, invocation, io: g.io }), { code: 'validation' });
    assert.equal(fs.readFileSync(settingsOf(g.home), 'utf8'), bad);
    assert.deepEqual(fs.readdirSync(join(g.home, '.claude')), ['settings.json']);
  }
});

test('two changed installs in the same second preserve both settings backups', (t) => {
  const f = setup(t, { model: 'opus' });
  const before = fs.readFileSync(settingsOf(f.home), 'utf8');
  installHook({ home: f.home, invocation, io: f.io });
  const first = fs.readFileSync(settingsOf(f.home), 'utf8');
  const moved = 'node "/moved/cairnboard/dist/cairn.mjs"';
  installHook({ home: f.home, invocation: moved, io: f.io });
  const backups = fs.readdirSync(join(f.home, '.claude')).filter((name) => name.endsWith('.bak'));
  assert.equal(backups.length, 2);
  assert.deepEqual(backups.map((name) => fs.readFileSync(join(f.home, '.claude', name), 'utf8')).sort(), [before, first].sort());
  assert.equal(fs.readFileSync(join(f.home, '.claude/settings.json.cairnboard-20261101123456.bak'), 'utf8'), before);
  assert.deepEqual(hookStatus({ home: f.home, invocation: moved, env: {} }), { installed: true, current: true });
});

test('CLAUDE_CONFIG_DIR decides the settings file; a symlinked settings.json is refused', (t) => {
  const f = setup(t), config = tempDir(t);
  installHook({ home: f.home, invocation, io: { ...f.io, env: { CLAUDE_CONFIG_DIR: config } } });
  assert.deepEqual(entries(JSON.parse(fs.readFileSync(join(config, 'settings.json'), 'utf8'))), [['Write|Edit', command]]);
  assert.equal(fs.existsSync(join(f.home, '.claude')), false);
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: { CLAUDE_CONFIG_DIR: config } }), { installed: true, current: true });
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: {} }), { installed: false, current: false });
  const g = setup(t, {});
  const target = join(g.home, 'real.json');
  fs.writeFileSync(target, '{}');
  fs.rmSync(settingsOf(g.home));
  fs.symlinkSync(target, settingsOf(g.home));
  assert.throws(() => installHook({ home: g.home, invocation, io: g.io }), { code: 'unsafe_path' });
});

test('agent install --hooks: refuses without a terminal, previews with --dry-run, installs with yes; check and doctor report it', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  initDataDir(data, { home, env: {}, clock });
  const opts = { home, data, clock, cwd: home };
  const plain = await runCli(['agent', 'install', '--hooks', '--json'], opts);
  assert.equal(plain.code, 7);
  assert.equal(fs.existsSync(join(home, '.claude')), false);
  const dry = await runCli(['agent', 'install', '--hooks', '--dry-run', '--json'], opts);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.match(dry.stderr, /wiki hook/u);
  assert.equal(fs.existsSync(join(home, '.claude')), false);
  const declined = await runCli(['agent', 'install', '--hooks', '--json'], { ...opts, isTTY: true, stdin: 'no\n' });
  assert.equal(declined.code, 7);
  const done = await runCli(['agent', 'install', '--hooks', '--json'], { ...opts, isTTY: true, stdin: 'yes\n' });
  assert.equal(done.code, 0, done.stdout + done.stderr);
  assert.ok(done.json.data.some((item) => item.target === 'claude-hook' && item.status === 'new'));
  const settings = read(home);
  assert.equal(entries(settings).length, 1);
  assert.match(entries(settings)[0][1], / wiki hook$/u);
  const check = await runCli(['agent', 'check', '--json'], opts);
  const hook = check.json.data.find((item) => item.target === 'claude-hook');
  assert.equal(hook.installed, true);
  assert.equal(hook.current, true);
  assert.equal(hook.ok, true);
  const doctor = checkData({ dataDir: data, env: {}, home, cwd: home, clock });
  assert.equal(doctor.find((item) => item.name === 'hook').ok, true);
  const absent = await runCli(['agent', 'check', '--json'], { ...opts, env: { CLAUDE_CONFIG_DIR: tempDir(t) } });
  assert.equal(absent.json.data.find((item) => item.target === 'claude-hook').installed, false);
  assert.equal(absent.json.data.find((item) => item.target === 'claude-hook').ok, true);
});

const session = `${invocation} context --hook session-start`;
const sessionEntries = (settings) => (settings.hooks.SessionStart ?? [])
  .flatMap((group) => group.hooks.map((hook) => [group.matcher, hook.command]))
  .filter(([, c]) => c.endsWith(' context --hook session-start'));

test('install adds the SessionStart hook beside the write hook, keeps other hooks and stays single on repeat', (t) => {
  const other = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo hi' }] };
  const keep = { type: 'command', command: 'echo ready' };
  const old = { timeout: 15, statusMessage: 'Board summary', command: session, type: 'command' };
  const stale = { matcher: 'startup', hooks: [keep, old] };
  const stop = [{ hooks: [{ type: 'command', command: 'say done' }] }];
  const f = setup(t, { hooks: { SessionStart: [other, stale], Stop: stop } });
  const status = () => hookStatus({ home: f.home, invocation, env: {}, kind: 'session' });
  assert.deepEqual(status(), { installed: true, current: false });
  const result = installHook({ home: f.home, invocation, io: f.io, kinds: ['write', 'session'] });
  assert.match(result.diff, /^\+.*"startup\|clear\|compact"/mu);
  assert.match(f.err(), /^claude-hook: .* \(new\)\nclaude-session-hook: .* \(changed\)\n/u);
  const after = read(f.home);
  assert.deepEqual(after.hooks.SessionStart[0], other);
  assert.deepEqual(after.hooks.SessionStart.at(-1), { ...stale, hooks: [keep] });
  assert.deepEqual(after.hooks.Stop, stop);
  assert.deepEqual(sessionEntries(after), [['startup|clear|compact', session]]);
  assert.deepEqual(after.hooks.SessionStart[1].hooks, [old]);
  assert.deepEqual(entries(after), [['Write|Edit', command]]);
  const second = installHook({ home: f.home, invocation, io: f.io, kinds: ['write', 'session'] });
  assert.equal(second.diff, '');
  assert.deepEqual(read(f.home), after);
  assert.equal(fs.readdirSync(join(f.home, '.claude')).filter((name) => name.endsWith('.bak')).length, 1);
  assert.deepEqual(status(), { installed: true, current: true });
  assert.deepEqual(hookStatus({ home: f.home, invocation, env: {} }), { installed: true, current: true });
});

test('a write-only install neither adds nor validates SessionStart; a session install leaves PreToolUse alone', (t) => {
  const f = setup(t, { hooks: { SessionStart: {} } });
  installHook({ home: f.home, invocation, io: f.io });
  assert.deepEqual(read(f.home).hooks.SessionStart, {});
  assert.throws(() => installHook({ home: f.home, invocation, io: f.io, kinds: ['session'] }),
    { code: 'validation' });
  const preToolUse = [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }];
  const g = setup(t, { hooks: { PreToolUse: preToolUse } });
  installHook({ home: g.home, invocation, io: g.io, kinds: ['session'] });
  assert.deepEqual(read(g.home).hooks.PreToolUse, preToolUse);
  assert.deepEqual(sessionEntries(read(g.home)), [['startup|clear|compact', session]]);
  assert.deepEqual(hookStatus({ home: g.home, invocation, env: {} }), { installed: false, current: false });
});

test('agent install --hooks selects write, session or both; an unknown value is a usage error', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  initDataDir(data, { home, env: {}, clock });
  const opts = { home, data, clock, cwd: home };
  const install = ['agent', 'install', '--target', 'claude', '--json'];
  const help = await runCli(['agent', 'install', '--help'], opts);
  assert.match(help.stdout, /--hooks \[value\]/u);
  const leading = await runCli(['--hooks', ...install, '--dry-run'], opts);
  assert.equal(leading.code, 0, leading.stdout + leading.stderr);
  assert.deepEqual(leading.json.data.map(({ target }) => target), ['claude', 'claude-hook', 'claude-session-hook']);
  const between = await runCli(['agent', '--hooks', 'install', '--target', 'claude', '--json', '--dry-run'], opts);
  assert.equal(between.code, 0, between.stdout + between.stderr);
  assert.deepEqual(between.json.data.map(({ target }) => target), ['claude', 'claude-hook', 'claude-session-hook']);
  for (const [flags, targets] of [
    [['--hooks', 'write'], ['claude-hook']],
    [['--hooks=session'], ['claude-session-hook']],
    [['--hooks'], ['claude-hook', 'claude-session-hook']],
  ]) {
    const dry = await runCli([...install, ...flags, '--dry-run'], opts);
    assert.equal(dry.code, 0, dry.stdout + dry.stderr);
    assert.deepEqual(dry.json.data.map((item) => item.target), ['claude', ...targets]);
    assert.equal(fs.existsSync(join(home, '.claude')), false);
    const selectedHome = tempDir(t);
    const done = await runCli([...install, ...flags], { ...opts, home: selectedHome, isTTY: true, stdin: 'yes\n' });
    assert.equal(done.code, 0, done.stdout + done.stderr);
    const settings = read(selectedHome);
    assert.equal(settings.hooks.PreToolUse?.length ?? 0, Number(targets.includes('claude-hook')));
    assert.equal(sessionEntries(settings).length, Number(targets.includes('claude-session-hook')));
  }
  const unknown = await runCli(['agent', 'install', '--hooks', 'stop', '--dry-run', '--json'], opts);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.json.error.code, 'usage');
  assert.match(unknown.json.error.message, /--hooks write.*--hooks session/u);
});

test('agent check and doctor report absent, stale and current session hooks', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  initDataDir(data, { home, env: {}, clock });
  const opts = { home, data, clock, cwd: home };
  const report = async () => (await runCli(['agent', 'check', '--json'], opts))
    .json.data.find((item) => item.target === 'claude-session-hook');
  const doctor = async (exit) => {
    const result = await runCli(['doctor', '--json'], opts);
    assert.equal(result.code, exit, result.stdout + result.stderr);
    return result.json.data.checks.find((item) => item.name === 'session_hook');
  };
  assert.deepEqual(await report(), { target: 'claude-session-hook', installed: false, current: false, ok: true });
  assert.deepEqual(await doctor(0), { name: 'session_hook', ok: true,
    hint: 'The Claude Code session hook is optional and not installed.' });
  const executable = cliInvocation(resolve(repoRoot));
  installHook({ home, invocation: executable, io: { env: {}, clock }, kinds: ['session'] });
  const settings = read(home);
  settings.hooks.SessionStart[0].matcher = 'startup';
  fs.writeFileSync(settingsOf(home), JSON.stringify(settings));
  assert.deepEqual(await report(), { target: 'claude-session-hook', installed: true, current: false, ok: false });
  const stale = await doctor(5);
  assert.equal(stale.ok, false);
  assert.match(stale.hint, /cairn agent install --hooks session/u);
  const done = await runCli(['agent', 'install', '--target', 'claude', '--hooks', 'session', '--json'],
    { ...opts, isTTY: true, stdin: 'yes\n' });
  assert.equal(done.code, 0, done.stdout + done.stderr);
  assert.deepEqual(await report(), { target: 'claude-session-hook', installed: true, current: true, ok: true });
  assert.equal((await doctor(0)).ok, true);
});

test('manual SessionStart commands are reported and kept without adding a second hook', async (t) => {
  const data = tempDir(t);
  const command = `${cliInvocation(resolve(repoRoot))} context --hook session-start`;
  for (const manual of [
    'node "wrapper.mjs" context --hook session-start',
    `${command} --data board --budget 200`,
    'cairn context --hook=session-start',
    'cairn context --hook "session-start"',
    'node "old/dist/cairn.mjs" context --hook session-start --budget 200',
  ]) {
    const group = { matcher: 'startup', hooks: [{ type: 'command', command: manual }] };
    const { home } = setup(t, { hooks: { SessionStart: [group] } });
    initDataDir(data, { home, env: {}, clock });
    const opts = { home, data, clock };
    const before = fs.readFileSync(settingsOf(home), 'utf8');
    const result = await runCli(['agent', 'install', '--target', 'claude', '--hooks', 'session', '--json'],
      { ...opts, isTTY: true, stdin: 'yes\n' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.equal(result.json.data.find(({ target }) => target === 'claude-session-hook').status, 'manual');
    assert.match(result.stderr, /manual or customized/u);
    assert.equal(fs.readFileSync(settingsOf(home), 'utf8'), before);
    assert.ok(!fs.readdirSync(join(home, '.claude')).some((name) => name.endsWith('.bak')));
    const check = await runCli(['agent', 'check', '--json'], opts);
    const hook = check.json.data.find(({ target }) => target === 'claude-session-hook');
    assert.equal(hook.ok, false);
    assert.match(hook.hint, /manual or customized/u);
    const doctor = await runCli(['doctor', '--json'], opts);
    assert.equal(doctor.code, 5);
    assert.equal(doctor.json.data.checks.find(({ name }) => name === 'session_hook').hint, hook.hint);
  }
});

test('a session hook installed from an earlier clone path is refreshed in place, keeping its timeout', async (t) => {
  const data = tempDir(t);
  const old = 'node "/old clone/dist/cairn.mjs" context --hook session-start';
  const group = { matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: old, timeout: 20 }] };
  const { home } = setup(t, { hooks: { SessionStart: [group] } });
  initDataDir(data, { home, env: {}, clock });
  const opts = { home, data, clock };
  const before = await runCli(['agent', 'check', '--json'], opts);
  assert.deepEqual(before.json.data.find(({ target }) => target === 'claude-session-hook'),
    { target: 'claude-session-hook', installed: true, current: false, ok: false });
  const result = await runCli(['agent', 'install', '--target', 'claude', '--hooks', 'session', '--json'],
    { ...opts, isTTY: true, stdin: 'yes\n' });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const hooks = read(home).hooks.SessionStart.flatMap((item) => item.hooks);
  const command = `${cliInvocation(resolve(repoRoot))} context --hook session-start`;
  assert.deepEqual(hooks, [{ type: 'command', command, timeout: 20 }]);
});

test('a combined install reports the current hook and adds the missing hook in one file update', async (t) => {
  const executable = cliInvocation(resolve(repoRoot));
  const existing = { hooks: [
    { timeout: 20, statusMessage: 'Checking wiki', command: `${executable} wiki hook`, type: 'command' },
    { type: 'command', command: 'echo ready' },
  ], matcher: 'Write|Edit' };
  const { home } = setup(t, { hooks: { PreToolUse: [existing] } });
  const args = ['agent', 'install', '--target', 'claude', '--hooks', '--json'];
  const opts = { home, clock, isTTY: true, stdin: 'yes\n' };
  const install = await runCli(args, opts);
  assert.equal(install.code, 0, install.stdout + install.stderr);
  const entries = (result) => result.json.data.slice(1).map(({ target, status }) => [target, status]);
  assert.deepEqual(entries(install), [['claude-hook', 'unchanged'], ['claude-session-hook', 'new']]);
  assert.deepEqual(read(home).hooks.PreToolUse, [existing]);
  const bytes = fs.readFileSync(settingsOf(home), 'utf8');
  const second = await runCli(args, opts);
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.deepEqual(entries(second), [['claude-hook', 'unchanged'], ['claude-session-hook', 'unchanged']]);
  assert.equal(fs.readFileSync(settingsOf(home), 'utf8'), bytes);
  assert.equal(fs.readdirSync(join(home, '.claude')).filter((name) => name.endsWith('.bak')).length, 1);
});

test('hooks installed from a Windows UNC clone are recognised as the installer\'s own and refreshed (#156)', (t) => {
  const unc = cliInvocation('\\\\server\\share\\cairnboard', 'win32');
  const earlier = `${cliInvocation('\\\\server\\old\\cairnboard', 'win32')} context --hook session-start`;
  const group = { matcher: 'startup', hooks: [{ type: 'command', command: earlier, timeout: 20 }] };
  const f = setup(t, { hooks: { SessionStart: [group] } });
  const status = (kind) => hookStatus({ home: f.home, invocation: unc, env: {}, kind });
  assert.deepEqual(status('session'), { installed: true, current: false });
  const result = installHook({ home: f.home, invocation: unc, io: f.io, kinds: ['write', 'session'] });
  assert.equal(result.status, 'changed');
  assert.doesNotMatch(f.err(), /manual or customized/u);
  const after = read(f.home);
  assert.deepEqual(after.hooks.SessionStart.flatMap((item) => item.hooks),
    [{ type: 'command', command: `${unc} context --hook session-start`, timeout: 20 }]);
  assert.deepEqual(entries(after), [['Write|Edit', `${unc} wiki hook`]]);
  assert.deepEqual(status('session'), { installed: true, current: true });
  assert.deepEqual(status('write'), { installed: true, current: true });
  assert.equal(installHook({ home: f.home, invocation: unc, io: f.io, kinds: ['write', 'session'] }).diff, '');
  // A drive-letter install from an earlier version is still its own, and a UNC install replaces it.
  const drive = `${cliInvocation('C:\\acme\\cairnboard', 'win32')} context --hook session-start`;
  const g = setup(t, { hooks: { SessionStart: [{ matcher: 'startup',
    hooks: [{ type: 'command', command: drive }] }] } });
  installHook({ home: g.home, invocation: unc, io: g.io, kinds: ['session'] });
  assert.deepEqual(sessionEntries(read(g.home)), [['startup|clear|compact', `${unc} context --hook session-start`]]);
});
