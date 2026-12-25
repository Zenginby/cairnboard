import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { cliInvocation, renderSkill, repoRoot } from '../core/agent.mjs';
import { shellWord } from '../cli/confirm.mjs';
import { initDataDir, stateDir } from '../core/roots.mjs';
import { ensureCliBuild } from './support/cli-build.mjs';
import { runCli } from './support/cli.mjs';
import { tempDir } from './support/env.mjs';

before(ensureCliBuild);

function fixture(t, agents = ['.claude', '.codex']) {
  const home = tempDir(t);
  for (const agent of agents) fs.mkdirSync(join(home, agent), { recursive: true });
  const env = { PATH: '', CODEX_HOME: undefined };
  const run = (args = [], options = {}) => runCli(['setup', ...args], {
    home, isTTY: true, stdin: 'yes\n', ...options, env: { ...env, ...options.env },
  });
  const read = (path) => fs.readFileSync(join(home, path), 'utf8');
  const put = (path, text) => {
    fs.mkdirSync(dirname(join(home, path)), { recursive: true });
    fs.writeFileSync(join(home, path), text);
  };
  const snapshot = () => fs.readdirSync(home, { recursive: true }).sort()
    .filter((name) => !name.includes('index.db')).map((name) => {
      const stat = fs.statSync(join(home, name));
      return stat.isFile() ? [name, stat.mtimeMs, read(name)] : [name];
    });
  return { home, run, read, put, snapshot };
}

const quotedBoard = process.platform === 'win32' ? '"my board"' : "'my board'";
const during = (change) => Readable.from((function* () { change(); yield 'yes\n'; })());
const links = { skip: process.platform === 'win32' };

const settings = '.claude/settings.json';
const skill = '.claude/skills/cairnboard/SKILL.md';
const commands = '.claude/skills/cairnboard/commands.md';
const config = 'Cairn/.cairn/config.json';
const session = ' context --hook session-start';

test('one plan and one confirmation, then no changes or prompt', async (t) => {
  const { run, read, snapshot } = fixture(t);
  const first = await run(['--language', 'en']);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, `Found: Claude Code, Codex

Cairnboard will:
  create  ~/Cairn                       data folder (English), remembered as default
  create  ~/.claude/skills/cairnboard   skill for Claude Code
  create  ~/.agents/skills/cairnboard   skill for Codex
  create  ~/.claude/settings.json       board summary at session start
  create  ~/.codex/hooks.json           board summary at session start

Apply these changes? Type yes: `.replaceAll('/', sep));
  assert.equal(first.stdout,
    'Done, checks passed. Restart open agent sessions. Run `cairnboard` to open your board.\n'
    + 'Codex runs a new hook only after you review it with `/hooks`.\n');
  assert.equal(JSON.parse(read(config)).language, 'en');
  assert.match(read(skill), /cairnboard-skill/u);
  assert.match(read('.agents/skills/cairnboard/commands.md'), /cairn card list/u);
  const { hooks } = JSON.parse(read(settings));
  assert.deepEqual(Object.keys(hooks), ['SessionStart']);
  assert.equal(hooks.SessionStart[0].hooks[0].command, cliInvocation(repoRoot) + session);
  const before = snapshot();
  const second = await run(['--language', 'tr'], { stdin: '' });
  assert.equal(second.stderr, 'Found: Claude Code, Codex\n');
  assert.equal(second.stdout, 'Everything is up to date; nothing was changed. Checks passed.\n');
  const preview = await run(['--dry-run']);
  assert.equal(preview.stderr, 'Found: Claude Code, Codex\nEverything is up to date.\n');
  assert.deepEqual(snapshot(), before);
  assert.equal((await run([], { env: { CLAUDECODE: '1' } })).code, 7);
});

test('decline, non-terminal, agent shell and preview leave the home untouched', async (t) => {
  const { run, home, snapshot } = fixture(t);
  const before = snapshot();
  assert.equal((await run([], { stdin: 'no\n' })).code, 7);
  assert.equal((await run([], { isTTY: false })).code, 7);
  const env = { CODEX_THREAD_ID: '1' };
  const refused = await run(['--data', 'my board', '--no-hooks'], { env });
  assert.equal(refused.code, 7);
  assert.equal(refused.stderr, 'confirmation_required: A coding agent cannot run setup.\n'
    + `hint: Run \`cairn setup --data ${quotedBoard} --no-hooks\` yourself in a terminal.\n`);
  const preview = await run(['--dry-run', '--json'], { env, isTTY: false });
  assert.equal(preview.code, 0);
  assert.match(preview.stderr, /Cairnboard will/u);
  assert.doesNotMatch(preview.stderr, /Type yes/u);
  assert.equal(preview.json.data.steps[0].path, join(home, 'Cairn'));
  assert.deepEqual(preview.json.data.checks, []);
  assert.deepEqual(snapshot(), before);
});

test('agent evidence from folders, settings, overrides or PATH shares one agents target', async (t) => {
  const { home, run, put } = fixture(t, ['.gemini']);
  const preview = async (env) => (await run(['--dry-run', '--json'], { env })).json.data;
  assert.deepEqual((await preview()).found, []);
  const names = ['Claude Code', 'Codex', 'Gemini CLI', 'Cursor', 'Antigravity CLI'];
  for (const command of ['claude', 'codex', 'gemini', 'cursor-agent', 'agy']) {
    const path = 'bin/' + command + (process.platform === 'win32' ? '.CMD' : '');
    put(path, '');
    fs.chmodSync(join(home, path), 0o700);
  }
  const fromPath = await preview({ PATH: join(home, 'bin'), PATHEXT: '.CMD' });
  assert.deepEqual(fromPath.found, names);
  assert.equal(fromPath.steps.filter(({ target }) => target === 'agents').length, 1);
  assert.deepEqual(fromPath.steps.slice(-3).map(({ target }) => target),
    ['claude-session-hook', 'codex-session-hook', 'antigravity-session-hook']);
  assert.match(fromPath.steps[2].description, /Codex, Gemini CLI, Cursor/u);
  put('.gemini/settings.json', '{}');
  for (const dir of ['code', 'codex', '.cursor', '.gemini/antigravity-cli']) fs.mkdirSync(join(home, dir));
  const custom = await preview({ CLAUDE_CONFIG_DIR: join(home, 'code'), CODEX_HOME: join(home, 'codex') });
  assert.deepEqual(custom.found, names);
  assert.deepEqual(custom.steps.slice(-3).map(({ path }) => path), [
    join(home, 'code/settings.json'), join(home, 'codex/hooks.json'), join(home, '.gemini/config/hooks.json'),
  ]);
});

test('locale sets the initial language without agents, explicit language wins, hooks are optional', async (t) => {
  for (const [locale, language] of [['tr-TR', 'tr'], ['en-US', 'en']]) {
    const mock = t.mock.method(Intl.DateTimeFormat.prototype, 'resolvedOptions', () => ({ locale }));
    const { run, read } = fixture(t, []);
    const result = await run();
    assert.match(result.stderr, /No coding agent found.*cairn setup/u);
    assert.equal(JSON.parse(read(config)).language, language);
    const other = fixture(t);
    const override = language === 'tr' ? 'en' : 'tr';
    const setup = await other.run(['--no-hooks', '--language', override]);
    assert.equal(setup.code, 0, setup.stderr);
    assert.equal(JSON.parse(other.read(config)).language, override);
    assert.equal(fs.existsSync(join(other.home, settings)), false);
    mock.mock.restore();
  }
});

test('explicit data records only the first default and warns about a different one', async (t) => {
  const { run, home, read } = fixture(t, []);
  const first = await run([], { env: { CAIRN_DATA: 'first' } });
  assert.match(first.stderr, /remembered as default/u);
  const second = await run(['--data', 'second', '--language', 'tr']);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stderr, /Agents will use .*first.*cairn init --set-default/u);
  assert.doesNotMatch(second.stderr, /remembered as default/u);
  assert.equal(JSON.parse(read('second/.cairn/config.json')).language, 'tr');
  const state = join(stateDir({ home, env: {} }), 'state.json');
  assert.equal(JSON.parse(fs.readFileSync(state)).data, join(home, 'first'));
});

test('edited and unsealed skills are kept, intact old skills and missing command lists are refreshed', async (t) => {
  const { run, put, read, home } = fixture(t, ['.claude']);
  const old = renderSkill({ version: '0.0.1', actor: 'claude', invocation: cliInvocation(repoRoot) });
  for (const text of ['unsealed', old + 'edited']) {
    put(skill, text);
    const result = await run();
    assert.equal(result.code, 5);
    assert.match(result.stderr, /kept.*cairn agent install --target claude/u);
    assert.match(result.stdout, text === 'unsealed' ? /^Changes applied\.\nfail +agent: Run/u
      : /^Nothing was changed\.\nfail +agent: Run/u);
    assert.equal(read(skill), text);
  }
  put(skill, old);
  const updated = await run();
  assert.equal(updated.code, 0, updated.stdout);
  assert.match(updated.stderr, /update .*claude/u);
  assert.notEqual(read(skill), old);
  const reference = read(commands);
  fs.unlinkSync(join(home, commands));
  assert.equal((await run()).code, 0);
  assert.equal(read(commands), reference);
});

test('a detected agent also refreshes an existing skill for another target', async (t) => {
  const { run, read, put } = fixture(t, ['.claude']);
  const path = '.agents/skills/cairnboard/SKILL.md';
  const old = renderSkill({ version: '0.0.1', actor: null, invocation: cliInvocation(repoRoot) });
  put(path, old);
  const result = await run(['--json']);
  assert.deepEqual(result.json.data.found, ['Claude Code']);
  assert.equal(result.json.data.steps.find(({ target }) => target === 'agents').status, 'update');
  assert.notEqual(read(path), old);
});

test('unsafe skill destinations and unwritable data fail before confirmation',
  { skip: process.platform === 'win32' }, async (t) => {
    const { home, run } = fixture(t);
    const folder = join(home, 'private');
    fs.mkdirSync(folder, { mode: 0o500 });
    try {
      const result = await run(['--data', folder]);
      assert.equal(result.code, 5);
      assert.doesNotMatch(result.stderr, /Type yes/u);
    } finally {
      fs.chmodSync(folder, 0o700);
    }
    fs.symlinkSync(folder, join(home, '.claude/skills'), 'dir');
    const result = await run();
    assert.equal(result.code, 5);
    assert.doesNotMatch(result.stderr, /Type yes/u);
    assert.deepEqual(fs.readdirSync(folder), []);
    assert.equal(fs.existsSync(join(home, 'Cairn')), false);
  });

test('stale session path is repaired with backup, preserving write hook and unrelated settings', async (t) => {
  const { run, put, read, home } = fixture(t);
  const write = [{ matcher: 'Write|Edit',
    hooks: [{ type: 'command', command: cliInvocation(repoRoot) + ' wiki hook' }] }];
  const group = { matcher: 'startup|clear|compact',
    hooks: [{ type: 'command', command: 'node "/old/dist/cairn.mjs"' + session }] };
  const text = JSON.stringify({ theme: 'dark', hooks: { PreToolUse: write, SessionStart: [group] } });
  put(settings, text);
  const result = await run();
  assert.equal(result.code, 0);
  assert.ok(result.stderr.includes('change  ~/.claude/settings.json'.replaceAll('/', sep)));
  assert.match(result.stderr, /board summary at session start \(backup kept\)/u);
  const backup = fs.readdirSync(join(home, '.claude')).find((name) => name.endsWith('.bak'));
  assert.equal(read('.claude/' + backup), text);
  group.hooks[0].command = cliInvocation(repoRoot) + session;
  assert.deepEqual(JSON.parse(read(settings)), { theme: 'dark', hooks: { PreToolUse: write, SessionStart: [group] } });
  for (const command of ['wrapper' + session, 'node "/old/dist/cairn.mjs"' + session]) {
    const manual = JSON.stringify({ hooks: { SessionStart: [{ matcher: 'custom',
      hooks: [{ type: 'command', command }] }] } });
    put(settings, manual);
    const result = await run();
    assert.equal(result.code, 5);
    assert.match(result.stderr, /manual or customized/u);
    assert.equal(read(settings), manual);
  }
});

test('invalid settings, foreign default, protected home and missing recorded folder fail before preview', async (t) => {
  for (const kind of ['settings', 'foreign', 'protected', 'missing']) {
    const { run, put, home, snapshot } = fixture(t);
    if (kind === 'settings') put(settings, '{');
    if (kind === 'foreign') put('Cairn/file', 'mine');
    if (kind === 'missing') {
      const state = stateDir({ home, env: {} });
      fs.mkdirSync(state, { recursive: true });
      fs.writeFileSync(join(state, 'state.json'), JSON.stringify({ data: join(home, 'offline') }));
    }
    const before = snapshot();
    const result = await run(kind === 'protected' ? ['--data', home] : []);
    assert.equal(result.code, 5, result.stderr);
    assert.doesNotMatch(result.stderr, /Type yes|Cairnboard will/u);
    if (kind === 'missing') assert.match(result.stderr, /offline/u);
    if (kind === 'foreign') assert.match(result.stderr, /--data/u);
    assert.deepEqual(snapshot(), before);
  }
});

test('setup detects data and settings conflicts and retries only remaining steps', async (t) => {
  const { home, put, read, run } = fixture(t);
  const conflict = await run([], { stdin: during(() => fs.mkdirSync(join(home, 'Cairn'))) });
  assert.equal(conflict.code, 4, conflict.stderr);
  assert.deepEqual(fs.readdirSync(join(home, 'Cairn')), []);
  const partial = await run([], { stdin: during(() => put(settings, '{}')) });
  assert.equal(partial.code, 4);
  assert.match(partial.stderr, /Completed: data, claude, agents.*\nhint: Run `cairn setup` again/u);
  assert.equal(read(settings), '{}');
  const retry = await run(['--json']);
  assert.equal(retry.code, 0);
  assert.deepEqual(retry.json.data.steps.map((step) => step.status),
    ['unchanged', 'unchanged', 'unchanged', 'change', 'create']);
  assert.ok(retry.json.data.checks.every(({ ok }) => ok));
});

test('a partial failure preserves the quoted path and options in the retry hint', async (t) => {
  const { run, put } = fixture(t);
  const stdin = Readable.from((function* () { put(skill, 'manual'); yield 'yes\n'; })());
  const options = ['--data', 'my board', '--language', 'tr', '--no-hooks'];
  const interrupted = await run(options, { stdin });
  assert.equal(interrupted.code, 4);
  assert.ok(interrupted.stderr.includes(`Run \`cairn setup --data ${quotedBoard} --language tr --no-hooks\` again`));
});

test('only an incomplete setup skeleton is safe to resume in the default folder', async (t) => {
  for (const extra of ['history/note.md', 'foreign', '.tmp-other', null]) {
    const { home, put, run, snapshot } = fixture(t, []);
    fs.mkdirSync(join(home, 'Cairn/.cairn/history'), { recursive: true });
    put('Cairn/.cairn/.gitignore', 'index.db*\n');
    put('Cairn/.cairn/.tmp-0123456789abcdef', 'partial');
    if (extra) put('Cairn/.cairn/' + extra, 'mine');
    const before = snapshot();
    const result = await run();
    if (extra) {
      assert.equal(result.code, 5);
      assert.deepEqual(snapshot(), before);
    } else {
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stderr, /create +~.*Cairn/u);
    }
  }
});

test('an existing default board is registered without rewriting its configuration', async (t) => {
  const { home, run, read } = fixture(t, []);
  const path = join(home, 'Cairn');
  initDataDir(path, { home, env: {}, language: 'tr', register: false });
  const original = read(config);
  const result = await run(['--language', 'en']);
  assert.equal(result.code, 0);
  assert.match(result.stderr, /Turkish.*remembered as default/u);
  assert.equal(read(config), original);
  assert.equal(JSON.parse(fs.readFileSync(join(stateDir({ home, env: {} }), 'state.json'))).data, path);
});

test('a parent alias identifies the recorded board even when the board is missing', links, async (t) => {
  const { home, run } = fixture(t, []);
  const path = join(home, 'disk/board');
  initDataDir(path, { home, env: {} });
  fs.symlinkSync(join(home, 'disk'), join(home, 'alias'), 'dir');
  const result = await run(['--data', 'alias/board']);
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stderr, /Agents will use|Type yes/u);
  fs.renameSync(path, path + '-offline');
  const missing = await run([], { env: { CAIRN_DATA: 'alias/board' } });
  assert.equal(missing.code, 5);
  assert.match(missing.stderr, /recorded data folder/u);
  assert.equal(fs.existsSync(path), false);
});

test('setup follows data and state links and rejects redirected or dangling links', links, async (t) => {
  const { home, run } = fixture(t, []);
  const data = join(home, 'Cairn'), state = dirname(stateDir({ home, env: {} }));
  fs.mkdirSync(dirname(state), { recursive: true });
  for (const dir of ['board', 'state', 'other']) fs.mkdirSync(join(home, dir));
  const link = (name, dir) => fs.symlinkSync(join(home, dir), name, 'dir');
  link(data, 'board');
  link(state, 'state');
  for (const [path, dest] of [[data, 'board'], [state, 'state']]) {
    const redirect = (dir) => { fs.unlinkSync(path); link(path, dir); };
    const result = await run([], { stdin: during(() => redirect('other')) });
    assert.equal(result.code, 4, result.stderr);
    redirect('missing');
    assert.equal((await run()).code, 5);
    redirect(dest);
  }
  assert.equal((await run()).code, 0);
  assert.ok(fs.existsSync(join(home, 'board/.cairn/config.json')));
  assert.ok(fs.existsSync(join(stateDir({ home, env: {} }), 'state.json')));
});

test('setup refuses symlinks at and inside board metadata', links, async (t) => {
  for (const path of ['.cairn', '.cairn/history']) {
    const { home, run } = fixture(t, []);
    const link = join(home, 'Cairn', path);
    fs.mkdirSync(dirname(link), { recursive: true });
    fs.symlinkSync(home, link, 'dir');
    const result = await run();
    assert.equal(result.code, 5);
    assert.doesNotMatch(result.stderr, /Type yes/u);
  }
});

test('setup refreshes external edits but still reports an unavailable index', async (t) => {
  const { home, run, put } = fixture(t, []);
  assert.equal((await run()).code, 0);
  put('Cairn/notes/external.md', '# External\n');
  const refreshed = await run();
  assert.equal(refreshed.code, 0, refreshed.stdout);
  const index = join(home, 'Cairn/.cairn/index.db');
  fs.renameSync(index, index + '.old');
  fs.mkdirSync(index);
  const failed = await run();
  assert.equal(failed.code, 5);
  assert.match(failed.stdout, /^Nothing was changed\.\nfail +index_/u);
});

test('without detected agents setup refreshes an installed shared skill', async (t) => {
  const { run, put, read } = fixture(t, []);
  const path = '.agents/skills/cairnboard/SKILL.md';
  const old = renderSkill({ version: '0.0.1', actor: null, invocation: cliInvocation(repoRoot) });
  put(path, old);
  const result = await run();
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stderr, /update .*agents/u);
  assert.notEqual(read(path), old);
});

test('an edited commands.md protects both files even when the skill itself is intact', async (t) => {
  const { run, put, read } = fixture(t, ['.claude']);
  const old = renderSkill({ version: '0.0.1', actor: 'claude', invocation: cliInvocation(repoRoot) });
  put(skill, old);
  put(commands, 'personal reference');
  assert.match((await run()).stderr, /kept.*--target claude/u);
  assert.equal(read(skill), old);
  assert.equal(read(commands), 'personal reference');
});

test('a current session hook with a timeout is unchanged', async (t) => {
  const { run, put, read } = fixture(t);
  await run();
  const value = JSON.parse(read(settings));
  value.hooks.SessionStart[0].hooks[0].timeout = 10;
  put(settings, JSON.stringify(value));
  const result = await run(['--json']);
  assert.equal(result.json.data.steps.at(-1).status, 'unchanged');
  assert.equal(read(settings), JSON.stringify(value));
});

test('detection tolerates a non-directory parent and skill read errors name the path', async (t) => {
  const { run, put, home } = fixture(t, ['.claude']);
  put('file', '');
  const result = await run(['--dry-run', '--json'], { env: { CODEX_HOME: join(home, 'file/config') } });
  assert.deepEqual(result.json.data.found, ['Claude Code']);
  for (const file of [skill, commands, '.agents/skills/cairnboard/SKILL.md']) {
    fs.mkdirSync(join(home, file), { recursive: true });
    const error = await run();
    assert.equal(error.code, 5);
    assert.match(error.stderr, /^validation:/u);
    assert.ok(error.stderr.includes(join(home, file)), error.stderr);
    assert.doesNotMatch(error.stderr, /Type yes/u);
    fs.rmdirSync(join(home, file));
  }
});

test('invalid and linked settings offer a quoted retry without hooks', async (t) => {
  const { run, put, home } = fixture(t);
  put(settings, '{');
  const check = async () => {
    const result = await run(['--data', 'my board', '--language', 'tr']);
    assert.equal(result.code, 5);
    assert.doesNotMatch(result.stderr, /Type yes/u);
    assert.ok(result.stderr.includes(`cairn setup --data ${quotedBoard} --language tr --no-hooks`));
  };
  await check();
  assert.equal((await run(['--no-hooks'])).code, 0);
  if (process.platform === 'win32') return;
  fs.renameSync(join(home, settings), join(home, 'original'));
  fs.symlinkSync(join(home, 'original'), join(home, settings));
  await check();
});

test('two skill targets sharing a folder are refused before confirmation', links, async (t) => {
  const { run, home } = fixture(t);
  fs.symlinkSync(join(home, '.claude'), join(home, '.agents'), 'dir');
  const result = await run();
  assert.equal(result.code, 5);
  assert.match(result.stderr, /claude and agents share the same folder/u);
  assert.doesNotMatch(result.stderr, /Type yes/u);
});

test('setup hints use Windows double quotes and preserve POSIX single quotes', () => {
  assert.equal(shellWord('my board', 'win32'), '"my board"');
  assert.equal(shellWord('my board', 'linux'), "'my board'");
  assert.equal(shellWord('C:\\my board\\', 'win32'), '"C:\\my board\\\\"');
  for (const value of ['a $(calc)', 'a `n', '%PATH%', 'a "b', 'a!b', 'a^b', 'a\nb',
    'a\u201c;b', 'a\u201d;b', 'a\u201e;b']) {
    assert.equal(shellWord(value, 'win32'), '<value>', value);
  }
});

test('an undetected target linked to a detected one is skipped on every run', links, async (t) => {
  for (const [dir, alias] of [['.claude', '.agents'], ['.agents', '.claude']]) {
    const { run, home, snapshot } = fixture(t, [dir]);
    fs.symlinkSync(join(home, dir), join(home, alias), 'dir');
    const env = dir === '.agents' ? { CODEX_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'none') } : {};
    const first = await run(['--no-hooks'], { env });
    assert.equal(first.code, 0, first.stderr + first.stdout);
    const before = snapshot();
    const second = await run(['--no-hooks'], { env, stdin: '' });
    assert.equal(second.code, 0, second.stderr + second.stdout);
    assert.deepEqual(snapshot(), before);
  }
});

test('an unreachable recorded folder still refuses itself but not an explicit folder elsewhere', links, async (t) => {
  const { run, home } = fixture(t, []);
  const state = stateDir({ home, env: {} });
  fs.mkdirSync(state, { recursive: true });
  fs.symlinkSync(join(home, 'unplugged'), join(home, 'disk'), 'dir');
  fs.writeFileSync(join(state, 'state.json'), JSON.stringify({ data: join(home, 'disk/board') }));
  for (const args of [[], ['--data', 'disk/board'], ['--data', 'unplugged/board']]) {
    const refused = await run(args);
    assert.equal(refused.code, 5);
    assert.doesNotMatch(refused.stderr, /Type yes/u);
  }
  const other = await run(['--data', 'other']);
  assert.equal(other.code, 0, other.stderr);
  assert.match(other.stderr, /Agents will use/u);
  assert.equal(fs.existsSync(join(home, 'unplugged')), false);
});

test('a kept skill does not hide that the index was only refreshed', async (t) => {
  const { run, put } = fixture(t, ['.claude']);
  await run();
  put(skill, 'mine');
  put('Cairn/notes/external.md', '# External\n');
  const result = await run(['--json']);
  assert.deepEqual(result.json.data.checks.filter(({ ok }) => !ok).map(({ name }) => name), ['agent']);
});

test('a linked command list of an undetected target does not block setup', links, async (t) => {
  const { run, put, home } = fixture(t, ['.claude']);
  put('.agents/skills/cairnboard/SKILL.md', 'mine');
  put('list.md', 'mine');
  fs.symlinkSync(join(home, 'list.md'), join(home, '.agents/skills/cairnboard/commands.md'));
  const result = await run();
  assert.match(result.stdout, /^Changes applied\.|^Done/u);
  assert.doesNotMatch(result.stderr, /unsafe_path/u);
});

test('setup names invalid hook files and --no-hooks leaves them untouched', async (t) => {
  for (const [dir, file] of [['.codex', '.codex/hooks.json'],
    ['.gemini/antigravity-cli', '.gemini/config/hooks.json']]) {
    const { run, put, read } = fixture(t, [dir]);
    put(file, '{');
    const error = await run();
    assert.match(error.stderr, /hooks\.json.*\n.*--no-hooks/u);
    assert.equal((await run(['--no-hooks'])).code, 0);
    assert.equal(read(file), '{');
  }
});

test('session hook installation refuses symlinks and concurrent edits for both hooks.json files', links, async (t) => {
  for (const [dir, file] of [['.codex', '.codex/hooks.json'],
    ['.gemini/antigravity-cli', '.gemini/config/hooks.json']]) {
    const { home, run, put, read } = fixture(t, [dir]);
    put(file, '{}');
    const result = await run([], { stdin: during(() => put(file, '{"changed":true}')) });
    assert.equal(result.code, 4, result.stderr);
    assert.equal(read(file), '{"changed":true}');
    fs.renameSync(join(home, file), join(home, 'original'));
    fs.symlinkSync(join(home, 'original'), join(home, file));
    assert.match((await run()).stderr, /symlink.*\n.*--no-hooks/u);
    assert.equal(read('original'), '{"changed":true}');
  }
});

test('doctor advises about unreadable optional hooks without failing setup for other agents', async (t) => {
  const { home, run, put } = fixture(t, ['.claude']);
  put('.gemini/config/hooks.json', '{');
  const first = await run(['--json']);
  assert.equal(first.code, 0, first.stdout);
  const check = first.json.data.checks.find(({ name }) => name === 'session_hook');
  assert.match(check.hint, /Antigravity.*hooks\.json/u);
  put('.codex/hooks.json', '[]');
  const doctor = await runCli(['doctor', '--json'], { home, data: first.json.data.steps[0].path });
  assert.equal(doctor.code, 0, doctor.stdout);
  assert.match(doctor.json.data.checks.find(({ name }) => name === 'session_hook').hint, /Codex.*hooks\.json/u);
});
