import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as fs from '../core/fsx.mjs';
import {
  TARGETS, checkAgents, cliInvocation, installAgent, packageVersion, prepareHookRepair, prepareRefresh,
  renderCommands, renderSkill,
  installedAgentSkills, repoRoot, skillSeal,
} from '../core/agent.mjs';
import { commands } from '../cli/registry.mjs';
import { ensureCliBuild } from './support/cli-build.mjs';
import { runCli } from './support/cli.mjs';
import { tempDir, fixedClock } from './support/env.mjs';

before(ensureCliBuild);
const clock = fixedClock('2026-11-01T12:34:56Z');

function fixture(t) {
  const home = tempDir(t), root = tempDir(t);
  fs.mkdirSync(join(root, 'dist'));
  fs.writeFileSync(join(root, 'dist/cairn.mjs'), '');
  return { home, repoRoot: root, commands };
}

// A skill as an older release would have written it: same invocation, older version, sealed or not.
function oldSkill(f, target, { seal = true } = {}) {
  const text = renderSkill({ version: '0.0.1', invocation: cliInvocation(resolve(f.repoRoot)),
    actor: TARGETS[target].actor, commands });
  return seal ? text : text.replace(/ sha256:[0-9a-f]{16} -->/u, ' -->');
}

function put(f, target, text) {
  const path = join(f.home, TARGETS[target].path.slice(2));
  fs.mkdirSync(join(path, '..'), { recursive: true });
  fs.writeFileSync(path, text);
  return path;
}

test('a rendered skill carries a seal that detects any change to the file', () => {
  const skill = renderSkill({ version: '1.2.3', invocation: cliInvocation(join('acme', 'Proje Notları')),
    actor: 'claude', commands });
  assert.match(skill, /^---\n[\s\S]*?\n---\n<!-- cairnboard-skill 1\.2\.3 sha256:[0-9a-f]{16} -->\n# Cairnboard\n/u);
  assert.equal(skillSeal(skill), 'intact');
  assert.equal(skillSeal(`\uFEFF${skill}`), 'edited');
  assert.equal(skillSeal(skill.replace('# Cairnboard', '# Cairnboard!')), 'edited');
  assert.equal(skillSeal(skill.replaceAll('\n', '\r\n')), 'edited');
  assert.equal(skillSeal(skill.replace(/sha256:([0-9a-f])/u, (match, digit) => `sha256:${digit === '0' ? '1' : '0'}`)),
    'edited');
  assert.equal(skillSeal(skill.replace(/ sha256:[0-9a-f]{16}/u, '')), 'unsealed');
  for (const text of [null, '', 'Old\n', skill.replace(/ sha256:[0-9a-f]{16}/u, ' sha256:XYZ')]) {
    assert.equal(skillSeal(text), 'unsealed');
  }
  // The same input renders the same seal, so an untouched install stays `unchanged`.
  assert.equal(renderSkill({ version: '1.2.3', invocation: cliInvocation(join('acme', 'Proje Notları')),
    actor: 'claude', commands }), skill);
});

test('agent check reads the version from a sealed stamp', (t) => {
  const f = fixture(t);
  installAgent({ ...f, targets: ['claude'] });
  const [claude] = checkAgents(f);
  assert.equal(claude.installed, packageVersion);
  assert.equal(claude.ok, true);
});

test('refresh overwrites unedited skills, keeps edited and unsealed ones and creates none', (t) => {
  const f = fixture(t);
  const claude = put(f, 'claude', oldSkill(f, 'claude'));
  const edited = `${oldSkill(f, 'agents')}My own note.\n`;
  const agents = put(f, 'agents', edited);
  const legacy = oldSkill(f, 'antigravity-cli', { seal: false });
  const antigravity = put(f, 'antigravity-cli', legacy);
  const plan = prepareRefresh(f);
  assert.deepEqual(plan.data, [
    { target: 'claude', path: claude, status: 'refreshed' },
    { target: 'agents', path: agents, status: 'kept', reason: 'edited' },
    { target: 'antigravity-cli', path: antigravity, status: 'kept', reason: 'unsealed' },
  ]);
  const refreshHints = () => installedAgentSkills(f.home).map(({ target, refresh }) => [target, refresh]);
  assert.deepEqual(refreshHints(), [
    ['claude', 'post-update'], ['agents', 'agent-install'], ['antigravity-cli', 'agent-install'],
  ]);
  assert.match(fs.readFileSync(claude, 'utf8'), /cairnboard-skill 0\.0\.1 /u, 'planning writes nothing');
  plan.apply();
  const current = renderSkill({ version: packageVersion, invocation: cliInvocation(resolve(f.repoRoot)),
    actor: 'claude', commands });
  assert.equal(fs.readFileSync(claude, 'utf8'), current);
  assert.equal(fs.readFileSync(join(claude, '../commands.md'), 'utf8'),
    renderCommands({ version: packageVersion, actor: 'claude', commands }), 'an older one-file skill gains its list');
  assert.ok(!fs.existsSync(join(agents, '../commands.md')));
  assert.equal(fs.readFileSync(agents, 'utf8'), edited);
  assert.equal(fs.readFileSync(antigravity, 'utf8'), legacy);
  assert.deepEqual(refreshHints(), [
    ['claude', undefined], ['agents', 'agent-install'], ['antigravity-cli', 'agent-install'],
  ]);
  assert.deepEqual(prepareRefresh(f).data.map(({ status }) => status), ['unchanged', 'kept', 'kept']);
});

test('a stale skill larger than the skill budget is left to agent install without a full read', (t) => {
  const f = fixture(t);
  put(f, 'claude', oldSkill(f, 'claude') + 'x'.repeat(30 * 1024));
  assert.deepEqual(installedAgentSkills(f.home).map(({ target, refresh }) => [target, refresh]),
    [['claude', 'agent-install']]);
});

test('refresh with no installed skill plans nothing and writes nothing', (t) => {
  const f = fixture(t);
  const plan = prepareRefresh(f);
  assert.deepEqual(plan.data, []);
  plan.apply();
  assert.deepEqual(fs.readdirSync(f.home), []);
});

test('refresh refuses a skill edited between planning and writing', (t) => {
  const f = fixture(t);
  const path = put(f, 'claude', oldSkill(f, 'claude'));
  const plan = prepareRefresh(f);
  fs.writeFileSync(path, 'Edited meanwhile\n');
  assert.throws(() => plan.apply(), { code: 'conflict' });
  assert.equal(fs.readFileSync(path, 'utf8'), 'Edited meanwhile\n');
});

test('refresh needs a built CLI and a stable install path', (t) => {
  const f = fixture(t);
  fs.rmSync(join(f.repoRoot, 'dist/cairn.mjs'));
  assert.throws(() => prepareRefresh(f), { code: 'validation' });
  const npx = join(tempDir(t), '_npx', '0123456789abcdef', 'node_modules', 'cairnboard');
  assert.throws(() => prepareRefresh({ ...f, repoRoot: npx }), { code: 'usage' });
});

test('refresh reports an unsafe target and still refreshes the others', { skip: process.platform === 'win32' }, (t) => {
  const f = fixture(t);
  const claude = put(f, 'claude', oldSkill(f, 'claude'));
  fs.mkdirSync(join(f.home, '.agents/skills'), { recursive: true });
  fs.symlinkSync(tempDir(t), join(f.home, '.agents/skills/cairnboard'));
  const plan = prepareRefresh(f);
  assert.deepEqual(plan.data.map(({ target, status, reason }) => [target, status, reason]),
    [['claude', 'refreshed', undefined], ['agents', 'skipped', 'unsafe_path']]);
});

const invocation = 'node "/acme/cairnboard/dist/cairn.mjs"';
const settingsOf = (home) => join(home, '.claude/settings.json');

function withSettings(t, settings) {
  const home = tempDir(t);
  if (settings !== undefined) {
    fs.mkdirSync(join(home, '.claude'));
    fs.writeFileSync(settingsOf(home), typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2));
  }
  return { home, io: { env: {}, clock } };
}

test('hook repair repoints installed hooks and adds none', (t) => {
  const old = cliInvocation('/old/place "$`\\', 'linux');
  const manual = { matcher: 'Write|Edit',
    hooks: [{ type: 'command', command: 'node "/custom/wiki-validator.mjs" wiki hook' }] };
  const f = withSettings(t, { model: 'opus', hooks: {
    PreToolUse: [manual, { matcher: 'Write|Edit', hooks: [{ type: 'command', command: `${old} wiki hook` }] }],
  } });
  const before = fs.readFileSync(settingsOf(f.home), 'utf8');
  const plan = prepareHookRepair({ home: f.home, invocation, io: f.io });
  assert.deepEqual(plan.data, [{ target: 'claude-hook', path: settingsOf(f.home), status: 'repaired' }]);
  plan.apply();
  const after = JSON.parse(fs.readFileSync(settingsOf(f.home), 'utf8'));
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.hooks, {
    PreToolUse: [manual, { matcher: 'Write|Edit', hooks: [{ type: 'command', command: `${invocation} wiki hook` }] }],
  });
  assert.equal(fs.readFileSync(join(f.home, '.claude/settings.json.cairnboard-20261101123456.bak'), 'utf8'), before);
  assert.deepEqual(prepareHookRepair({ home: f.home, invocation, io: f.io }).data,
    [{ target: 'claude-hook', path: settingsOf(f.home), status: 'unchanged' }]);
});

test('hook repair leaves absent and manual hooks alone', (t) => {
  for (const settings of [undefined, {}, { hooks: {
    PreToolUse: [{ matcher: 'Write|Edit',
      hooks: [{ type: 'command', command: 'node "/custom/wiki-validator.mjs" wiki hook' }] }],
    SessionStart: [{ matcher: 'startup',
      hooks: [{ type: 'command', command: 'my-wrapper context --hook session-start' }] }],
  } }]) {
    const f = withSettings(t, settings);
    const read = () => (fs.existsSync(settingsOf(f.home)) ? fs.readFileSync(settingsOf(f.home), 'utf8') : null);
    const text = read();
    const plan = prepareHookRepair({ home: f.home, invocation, io: f.io });
    assert.deepEqual(plan.data, []);
    plan.apply();
    assert.equal(read(), text);
  }
});

test('hook repair preserves customized matchers and hook options', (t) => {
  const old = 'node "/old/place/dist/cairn.mjs"';
  for (const group of [
    { matcher: 'Write', hooks: [{ type: 'command', command: `${invocation} wiki hook` }] },
    { matcher: 'Write', hooks: [{ type: 'command', command: `${old} wiki hook` }] },
    { matcher: 'Write|Edit', hooks: [{ type: 'command', command: `${old} wiki hook`, timeout: 15 }] },
  ]) {
    const f = withSettings(t, { hooks: { PreToolUse: [group] } });
    const path = settingsOf(f.home);
    const before = fs.readFileSync(path, 'utf8');
    prepareHookRepair({ ...f, invocation }).apply();
    assert.equal(fs.readFileSync(path, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(join(f.home, '.claude')), ['settings.json']);
  }
});

test('hook repair rejects a hook removed during planning', (t) => {
  const f = withSettings(t, { hooks: { PreToolUse: [{ matcher: 'Write|Edit',
    hooks: [{ type: 'command', command: 'node "/old/place/dist/cairn.mjs" wiki hook' }] }] } });
  const path = settingsOf(f.home);
  const edited = '{ "hooks": { "PreToolUse": [] } }\n';
  t.after(() => fs.__setFsHooks());
  fs.__setFsHooks({ readFileSync(file, ...args) {
    const text = readFileSync(file, ...args);
    if (file === path) {
      fs.writeFileSync(path, edited);
      fs.__setFsHooks();
    }
    return text;
  } });
  const plan = prepareHookRepair({ ...f, invocation });
  assert.throws(() => plan.apply(), { code: 'conflict' });
  assert.equal(fs.readFileSync(path, 'utf8'), edited);
  assert.deepEqual(fs.readdirSync(join(f.home, '.claude')), ['settings.json']);
});

test('hook repair skips an unreadable settings file instead of failing', (t) => {
  const f = withSettings(t, '{ not json');
  const plan = prepareHookRepair({ home: f.home, invocation, io: f.io });
  assert.deepEqual(plan.data, [{ target: 'claude-hooks', path: null, status: 'skipped', reason: 'validation' }]);
  plan.apply();
  assert.equal(fs.readFileSync(settingsOf(f.home), 'utf8'), '{ not json');
});

test('cairn post-update previews with --dry-run, then refreshes and repoints without a prompt', async (t) => {
  const home = tempDir(t);
  const current = cliInvocation(resolve(repoRoot));
  const old = renderSkill({ version: '0.0.1', invocation: current, actor: 'claude', commands });
  const skill = join(home, '.claude/skills/cairnboard/SKILL.md');
  fs.mkdirSync(join(skill, '..'), { recursive: true });
  fs.writeFileSync(skill, old);
  fs.writeFileSync(settingsOf(home), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|clear|compact',
    hooks: [{ type: 'command', command: 'node "/old/place/dist/cairn.mjs" context --hook session-start' }] }] } }));
  const preview = await runCli(['post-update', '--dry-run', '--json'], { home, clock });
  assert.equal(preview.code, 0, preview.stdout + preview.stderr);
  assert.deepEqual(preview.json.data, { version: packageVersion,
    skills: [{ target: 'claude', path: skill, status: 'refreshed' }],
    hooks: [{ target: 'claude-session-hook', path: settingsOf(home), status: 'repaired' }] });
  assert.equal(fs.readFileSync(skill, 'utf8'), old);
  const run = await runCli(['post-update'], { home, clock });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, new RegExp(`^Cairnboard ${packageVersion.replaceAll('.', '\\.')}\nclaude: refreshed\n`
    + 'claude-session-hook: repaired\n$', 'u'));
  assert.equal(skillSeal(fs.readFileSync(skill, 'utf8')), 'intact');
  assert.ok(fs.readFileSync(skill, 'utf8').includes(`<!-- cairnboard-skill ${packageVersion} sha256:`));
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).hooks.SessionStart[0].hooks[0].command,
    `${current} context --hook session-start`);
  fs.writeFileSync(skill, `${fs.readFileSync(skill, 'utf8')}Mine.\n`);
  const kept = await runCli(['post-update'], { home, clock });
  assert.match(kept.stdout, /^claude: kept, edited by hand; review with cairn agent install --target claude$/mu);
  const empty = await runCli(['post-update'], { home: tempDir(t), clock });
  assert.match(empty.stdout, /No agent skills or hooks to update\./u);
});

test('cairn post-update skips an unreadable skill and updates the other skill and hook', async (t) => {
  const f = withSettings(t, { hooks: { PreToolUse: [{ matcher: 'Write|Edit',
    hooks: [{ type: 'command', command: 'node "/old/place/dist/cairn.mjs" wiki hook' }] }] } });
  const claude = put(f, 'claude', oldSkill({ repoRoot }, 'claude'));
  const agents = put(f, 'agents', 'Unreadable skill\n');
  t.after(() => fs.__setFsHooks());
  fs.__setFsHooks({ readFileSync(file, ...args) {
    if (file === agents) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
    return readFileSync(file, ...args);
  } });
  const path = settingsOf(f.home);
  const run = await runCli(['post-update', '--json'], { home: f.home, clock });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.deepEqual(run.json.data, { version: packageVersion, skills: [
    { target: 'claude', path: claude, status: 'refreshed' },
    { target: 'agents', path: agents, status: 'skipped', reason: 'EACCES' },
  ], hooks: [{ target: 'claude-hook', path, status: 'repaired' }] });
  assert.equal(fs.readFileSync(claude, 'utf8'), renderSkill({ version: packageVersion,
    invocation: cliInvocation(resolve(repoRoot)), actor: 'claude', commands }));
  assert.equal(readFileSync(agents, 'utf8'), 'Unreadable skill\n');
  assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).hooks.PreToolUse[0].hooks[0].command,
    `${cliInvocation(resolve(repoRoot))} wiki hook`);
});

test('cairn post-update reports a current hook when no skills are installed', async (t) => {
  const command = `${cliInvocation(resolve(repoRoot))} wiki hook`;
  const { home } = withSettings(t, { hooks: { PreToolUse: [{ matcher: 'Write|Edit',
    hooks: [{ type: 'command', command }] }] } });
  const run = await runCli(['post-update'], { home, clock });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.stdout, `Cairnboard ${packageVersion}\nclaude-hook: unchanged\n`);
  assert.deepEqual(fs.readdirSync(join(home, '.claude')), ['settings.json']);
});

test('post-update is hidden from agent skills', () => {
  const skill = renderSkill({ version: '1.2.3', invocation: 'node "/acme/dist/cairn.mjs"', actor: null, commands });
  assert.doesNotMatch(skill, /post-update/u);
});

test('repair isolates broken settings and preserves session timeouts', (t) => {
  const { home } = fixture(t);
  for (const dir of ['.claude', '.codex', '.gemini/config']) fs.mkdirSync(join(home, dir), { recursive: true });
  fs.writeFileSync(settingsOf(home), '{');
  const old = 'node "/old/dist/cairn.mjs" context --hook ';
  const handler = (name) => ({ type: 'command', command: old + name, timeout: 9 });
  const codex = join(home, '.codex/hooks.json'), agy = join(home, '.gemini/config/hooks.json');
  fs.writeFileSync(codex, JSON.stringify({ hooks: { SessionStart: [
    { matcher: 'startup|clear|compact', hooks: [handler('session-start')] }] } }));
  fs.writeFileSync(agy, JSON.stringify({ cairnboard: { SessionStart: [handler('antigravity-session-start')] } }));
  const invocation = cliInvocation(resolve(repoRoot));
  const plan = prepareHookRepair({ home, invocation });
  assert.deepEqual(plan.data.map(({ status }) => status), ['skipped', 'repaired', 'repaired']);
  plan.apply();
  for (const file of [codex, agy]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(JSON.stringify(invocation).slice(1, -1)));
    assert.match(text, /"timeout": 9/u);
  }
});

test('hook repair continues after a write conflict and reports the first error', (t) => {
  const { home } = fixture(t);
  const old = 'node "/old/dist/cairn.mjs" context --hook ';
  const group = { matcher: 'startup|clear|compact', hooks: [{ type: 'command', command: old + 'session-start' }] };
  for (const dir of ['.claude', '.codex', '.gemini/config']) fs.mkdirSync(join(home, dir), { recursive: true });
  const codex = join(home, '.codex/hooks.json'), agy = join(home, '.gemini/config/hooks.json');
  for (const file of [settingsOf(home), codex]) {
    fs.writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [group] } }));
  }
  const hook = { type: 'command', command: old + 'antigravity-session-start' };
  fs.writeFileSync(agy, JSON.stringify({ cairnboard: { SessionStart: [hook] } }));
  const invocation = cliInvocation(resolve(repoRoot));
  const plan = prepareHookRepair({ home, invocation });
  for (const file of [settingsOf(home), codex]) fs.writeFileSync(file, '{}');
  assert.throws(plan.apply, /Claude settings changed/u);
  assert.equal(JSON.parse(fs.readFileSync(agy, 'utf8')).cairnboard.SessionStart[0].command,
    invocation + ' context --hook antigravity-session-start');
});
