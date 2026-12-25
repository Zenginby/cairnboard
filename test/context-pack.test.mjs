import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openContext } from '../core/context.mjs';
import { buildContext, formatContext, formatSessionContext } from '../core/context-pack.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli, spawnCli } from './support/cli.mjs';
import { stateDir } from '../core/roots.mjs';
import { reconcileExternal } from '../core/changes.mjs';
import { appendEvent, readEvents } from '../core/events.mjs';
import { withLock } from '../core/lock.mjs';
import { readSettings, setFeature } from '../core/settings.mjs';
import { revision } from '../core/store.mjs';
import { TARGETS, packageVersion, renderSkill } from '../core/agent.mjs';
import { wrapUntrusted } from '../core/untrusted.mjs';
import { commands } from '../cli/registry.mjs';

const clock = () => fixedClock('2026-11-01T12:00:00Z');
const names = (pack) => pack.sections.map((section) => section.name);
const text = (pack, name) => pack.sections.find((section) => section.name === name)?.content.text;

function make(t, entries, { actor = null, preset = 'default' } = {}) {
  const dir = tempDir(t);
  for (const [path, body] of Object.entries(entries)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  const ctx = openContext({ mode: 'read', dataDir: dir, home: tempDir(t), env: {}, clock: clock(),
    platform: process.platform, preset, actor });
  return { dir, ctx };
}

const overview = (wake) => `---\nkind: overview\ntags: [a]\nupdated: 2026-10-30\n---\n# Genel\n\n## Uyanış (2026-10-30)\n${wake}\n\n## Other\nx\n`;
const concept = (title, body = '') => `---\nkind: concept\ntags: [a]\nupdated: 2026-10-30\n---\n# ${title}\n${body}\n`;

async function full(t) {
  const data = tempDir(t), home = tempDir(t);
  const opts = { home, data, clock: clock() };
  const run = async (args, extra) => {
    const r = await runCli([...args, '--json'], { ...opts, ...extra });
    assert.equal(r.code, 0, `${args.join(' ')} ${r.stdout}${r.stderr}`);
    return r.json.data;
  };
  seedDataDir(data, { home, env: {}, clock: clock() });
  return { data, home, run, opts };
}

const stamp = (version) => `---\nname: cairnboard\n---\n<!-- cairnboard-skill ${version} -->\n`;
const sealedOld = (target) => renderSkill({ version: `${packageVersion}-old`,
  invocation: 'node "/install/dist/cairn.mjs"', actor: TARGETS[target].actor, commands });

function writeSkill(home, target, text) {
  const path = join(home, TARGETS[target].path.slice(2));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  // Releases up to 0.11.0 wrote SKILL.md alone; the current one comes with its command list.
  if (text.includes(`cairnboard-skill ${packageVersion} `)) {
    writeFileSync(join(dirname(path), 'commands.md'), `<!-- cairnboard-skill ${packageVersion} -->\n`);
  }
}

test('context warns about mismatched and missing stamps even if another skill cannot be read', async (t) => {
  const { home, opts } = await full(t);
  const oldVersion = `${packageVersion}-old`;
  mkdirSync(join(home, TARGETS.claude.path.slice(2)), { recursive: true });
  writeSkill(home, 'agents', stamp(oldVersion));
  writeSkill(home, 'antigravity-cli', '# Unstamped skill\n');

  const json = await runCli(['context', '--json'], opts);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.warnings, ['agent_skill_outdated']);
  assert.deepEqual(json.json.data.outdatedSkills, [
    { target: 'agents', installed: oldVersion, current: packageVersion, refresh: 'agent-install' },
    { target: 'antigravity-cli', installed: null, current: packageVersion, refresh: 'agent-install' },
  ]);

  const plain = await runCli(['context'], opts);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(
    plain.stderr,
    `warning: 2 agent skills are out of date (agents ${oldVersion}, antigravity-cli unknown version),`
      + ` Cairnboard is ${packageVersion}; run cairn agent install --target agents --target antigravity-cli.\n`,
  );
});

test('context keeps the single-target skill warning when only one skill is out of date', async (t) => {
  const { home, opts } = await full(t);
  const oldVersion = `${packageVersion}-old`;
  writeSkill(home, 'claude', stamp(packageVersion));

  const old = sealedOld('agents');
  for (const [skill, command] of [[old, 'cairn post-update'], [`${old}My edit.\n`,
    'cairn agent install --target agents']]) {
    writeSkill(home, 'agents', skill);
    const plain = await runCli(['context'], opts);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.stderr, `warning: Agent skill for agents is ${oldVersion}, Cairnboard is ${packageVersion};`
      + ` run ${command}.\n`);
  }
});

test('context reports stamps with hidden or control characters as unknown', async (t) => {
  const { home, opts } = await full(t);
  writeSkill(home, 'claude', stamp(`${packageVersion}\u200B`));
  writeSkill(home, 'agents', stamp(`${packageVersion}\x1B`));

  const json = await runCli(['context', '--json', '--raw'], opts);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data.outdatedSkills, [
    { target: 'claude', installed: null, current: packageVersion, refresh: 'agent-install' },
    { target: 'agents', installed: null, current: packageVersion, refresh: 'agent-install' },
  ]);
  const plain = await runCli(['context'], opts);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(
    plain.stderr,
    `warning: 2 agent skills are out of date (claude unknown version, agents unknown version),`
      + ` Cairnboard is ${packageVersion}; run cairn agent install --target claude --target agents.\n`,
  );
});

test('context has no skill warnings for missing files or matching versions, including with a BOM', async (t) => {
  const { home, opts } = await full(t);
  async function assertNoWarning() {
    const json = await runCli(['context', '--json'], opts);
    assert.equal(json.code, 0, json.stdout);
    assert.deepEqual(json.json.warnings, []);
    assert.equal(json.json.data.outdatedSkills, undefined);
    const plain = await runCli(['context'], opts);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.stderr, '');
  }
  await assertNoWarning();
  writeSkill(home, 'claude', stamp(packageVersion));
  writeSkill(home, 'agents', `\uFEFF${stamp(packageVersion)}`);
  await assertNoWarning();
});

test('context --hook session-start prints Claude Code SessionStart JSON with warnings inside the text', async (t) => {
  const { data, home, opts } = await full(t);
  const plain = await runCli(['context'], opts);
  const args = ['context', '--hook', 'session-start'];
  const hook = await runCli(args, { ...opts, data: undefined });
  assert.equal(hook.code, 0, hook.stderr);
  assert.equal(hook.stderr, '');
  assert.ok(hook.stdout.endsWith('}\n'));
  assert.deepEqual(hook.json, {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: plain.stdout },
  });
  const agy = await runCli(['context', '--hook', 'antigravity-session-start'], opts);
  assert.equal(agy.stderr, '');
  const board = wrapUntrusted(plain.stdout, 'Cairnboard board');
  assert.equal(agy.json.injectSteps[0].systemMessage.systemMessage, board + '\n');
  assert.ok(Buffer.byteLength(hook.stdout) < 8 * 1024);
  const json = await runCli([...args, '--json'], opts);
  assert.deepEqual(json.json, hook.json);
  writeSkill(home, 'claude', sealedOld('claude'));
  writeSkill(home, 'agents', `${sealedOld('agents')}My edit.\n`);
  writeFileSync(join(data, '.cairn/pending/fixture.json'), '{}');
  const warned = await runCli([...args, '--dry-run'], opts);
  assert.equal(warned.code, 0, warned.stderr);
  assert.equal(warned.stderr, '');
  const { additionalContext } = warned.json.hookSpecificOutput;
  assert.match(additionalContext, /\nwarning: pending_recovery\n/u);
  const notice = `warning: 2 agent skills are out of date (claude ${packageVersion}-old, agents ${packageVersion}-old),`
    + ` Cairnboard is ${packageVersion}; run cairn post-update and cairn agent install --target agents.\n`;
  const marked = await runCli(['context', '--hook', 'antigravity-session-start'], opts);
  const message = marked.json.injectSteps[0].systemMessage.systemMessage;
  assert.ok(message.endsWith(`</untrusted-content>\nwarning: pending_recovery\n${notice}`));
  assert.ok(additionalContext.endsWith(`\n${notice}`), additionalContext);
});

test('context --hook session-start fails open with no output; an unknown hook is a usage error', async (t) => {
  const home = tempDir(t), state = tempDir(t), parent = tempDir(t);
  const env = { XDG_STATE_HOME: state, LOCALAPPDATA: state };
  const missing = { home, data: join(parent, 'missing'), env, clock: clock() };
  for (const extra of [[], ['--json']]) {
    const response = await runCli(['context', '--hook', 'session-start', ...extra], missing);
    assert.deepEqual([response.code, response.stdout, response.stderr], [0, '', '']);
  }
  const agy = await runCli(['context', '--hook=antigravity-session-start'], missing);
  assert.deepEqual([agy.code, agy.stdout, agy.stderr], [0, '{}\n', '']);
  const defaultMissing = await runCli(['context', '--hook', 'session-start'], { home, env });
  assert.deepEqual([defaultMissing.code, defaultMissing.stdout, defaultMissing.stderr], [0, '', '']);
  for (const path of [home, state, parent]) assert.deepEqual(readdirSync(path), []);
  const normal = await runCli(['context', '--json'], missing);
  assert.equal(normal.json.error.code, 'validation');
  const unknown = await runCli(['context', '--hook', 'pre-tool-use', '--json'], missing);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.json.error.code, 'usage');
});

test('session hook fails open when SQLite is unavailable at startup', async (t) => {
  const home = tempDir(t);
  const opts = { home, env: { NODE_OPTIONS: '--no-experimental-sqlite' } };
  for (const args of [
    ['context', '--hook', 'session-start'],
    ['--data', 'context', '--hook=session-start', 'context', '--json'],
  ]) {
    const result = await spawnCli(args, opts);
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
  }
  const agy = await spawnCli(['context', '--hook=antigravity-session-start'], opts);
  assert.deepEqual([agy.code, agy.stdout, agy.stderr], [0, '{}\n', '']);
  const normal = await spawnCli(['context', '--json'], opts);
  assert.equal(normal.code, 5);
  assert.equal(normal.json.error.code, 'runtime_unsupported');
});

test('session hook keeps urgent and stale cards with a long wakeup and cleans --raw output', async (t) => {
  const { data, run, opts } = await full(t);
  mkdirSync(join(data, 'wiki'), { recursive: true });
  const path = 'wiki/over\u202Eview.md';
  writeFileSync(join(data, path), overview(`Wake\u001Bup ${'x'.repeat(12_000)}`));
  const urgent = await run(['card', 'add', '--title', 'Review \u202Epolicy\u001B',
    '--priority', 'urgent', '--actor', 'agent']);
  const stale = await run(['card', 'add', '--title', 'Stale card', '--actor', 'agent']);
  await run(['card', 'claim', stale.id, '--actor', 'agent']);
  const later = { ...opts, clock: fixedClock('2026-11-20T12:00:00Z') };
  const plain = await runCli(['context', '--raw'], later);
  assert.match(plain.stdout, /over\u202Eview/u);
  const hook = await runCli(['context', '--hook', 'session-start', '--raw'], later);
  assert.equal(hook.code, 0, hook.stderr);
  const { additionalContext } = hook.json.hookSpecificOutput;
  assert.ok(additionalContext.length <= 9_000);
  assert.doesNotMatch(additionalContext, /[\u202E\u001B]/u);
  assert.match(additionalContext, /# urgent_cards\n- .*Review policy/u);
  assert.match(additionalContext, /# stale_cards\n- .*Stale card/u);
  assert.match(additionalContext, /warning: section_cut:wakeup/u);
  assert.match(additionalContext, new RegExp(urgent.id, 'u'));
});

test('the session hook discovers the default folder and leaves data, state and agent cursors untouched', async (t) => {
  const home = tempDir(t), data = join(home, 'Cairn');
  const state = tempDir(t), env = { XDG_STATE_HOME: state, LOCALAPPDATA: state, CAIRN_ACTOR: 'agent' };
  seedDataDir(data, { home, register: false });
  mkdirSync(join(data, 'cards'), { recursive: true });
  writeFileSync(join(data, 'cards/card.md'), [
    '---', 'id: c-000001', 'title: Default folder card', 'column: doing', 'priority: urgent',
    'assignee: agent', 'lease: 2026-11-30T00:00:00Z', '---', '',
  ].join('\n'));
  const before = readdirSync(data, { recursive: true }).sort();
  const opts = { home, env, clock: clock() };
  const args = ['context', '--hook', 'session-start'];
  const result = await runCli(args, opts);
  assert.equal(result.code, 0, result.stderr);
  const { additionalContext } = result.json.hookSpecificOutput;
  assert.match(additionalContext, /Default folder card/u);
  assert.doesNotMatch(additionalContext, /# my_cards/u);
  assert.equal((await runCli([...args, '--actor', 'agent'], opts)).stdout, result.stdout);
  assert.deepEqual(readdirSync(data, { recursive: true }).sort(), before);
  assert.equal(existsSync(stateDir({ env, home })), false);
});

test('context --hook session-start stays silent when data permissions deny access', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async (t) => {
  const { data, opts } = await full(t);
  chmodSync(data, 0o000);
  try {
    const response = await runCli(['context', '--hook', 'session-start'], opts);
    assert.deepEqual([response.code, response.stdout, response.stderr], [0, '', '']);
  } finally {
    chmodSync(data, 0o700);
  }
});

test('sections come in priority order with sources and a cleaned, bounded shape', async (t) => {
  const { data, run, opts } = await full(t);
  mkdirSync(join(data, 'wiki'), { recursive: true });
  writeFileSync(join(data, 'wiki/genel.md'), overview('Bugün: derle.'));
  writeFileSync(join(data, 'wiki/a.md'), concept('Hub A', 'x'));
  writeFileSync(join(data, 'wiki/b.md'), concept('Kenar', '[[a]]'));
  writeFileSync(join(data, 'wiki/c.md'), concept('Kenar 2', '[[a]]'));
  await run(['project', 'add', '--title', 'acme', '--actor', 'codex']);
  const urgent = await run(['card', 'add', '--title', 'acil is', '--priority', 'urgent', '--actor', 'codex']);
  const mine = await run(['card', 'add', '--title', 'benim', '--actor', 'codex']);
  await run(['card', 'add', '--title', 'dusuk', '--priority', 'low', '--actor', 'codex']);
  await run(['card', 'claim', mine.id, '--actor', 'codex']);
  await run(['journal', 'add', '--title', 't', '--label', 'l', '--date', '2026-10-30', '--decision', 'Sürüm sabit', '--actor', 'codex']);
  const ctx = openContext({ mode: 'read', dataDir: data, home: opts.home, env: {}, clock: clock(), platform: process.platform,
    actor: 'cli:codex' });
  const pack = buildContext(ctx, {});
  assert.deepEqual(names(pack), ['wakeup', 'projects', 'my_cards', 'urgent_cards', 'decisions', 'hubs', 'pending']);
  assert.equal(pack.sections[0].source.path, 'wiki/genel.md');
  assert.match(pack.sections[0].source.revision, /^[0-9a-f]{16}$/u);
  assert.equal(text(pack, 'wakeup'), 'Bugün: derle.');
  assert.match(text(pack, 'my_cards'), /benim/u);
  assert.equal(text(pack, 'my_cards').includes('acil is'), false);
  assert.match(text(pack, 'urgent_cards'), new RegExp(urgent.id, 'u'));
  assert.equal(text(pack, 'urgent_cards').includes('dusuk'), false);
  assert.match(text(pack, 'decisions'), /Sürüm sabit/u);
  assert.equal(text(pack, 'hubs'), '- Hub A (wiki/a.md)');
  assert.match(text(pack, 'pending'), /unprocessed_sources: 0/u);
  assert.ok(pack.sections.every((section) => section.truncated === false));
  assert.deepEqual(pack.warnings, []);
  assert.match(formatContext(pack), /^# wakeup \(wiki\/genel\.md\)\nBugün: derle\.\n\n# projects\n/u);
  // Without an actor there is no my_cards section.
  const anonymous = buildContext(openContext({ mode: 'read', dataDir: data, home: opts.home, env: {}, clock: clock(),
    platform: process.platform }), {});
  assert.equal(names(anonymous).includes('my_cards'), false);
  const cli = await runCli(['context', '--data', data, '--json'], opts);
  assert.equal(cli.code, 0, cli.stderr);
  assert.deepEqual(Object.keys(cli.json.data), ['sections']);
});

test('pending counts every unprocessed lesson, the same as lint, and names the older ones', (t) => {
  const { ctx } = make(t, {
    'journal/2026-10-28.md': '# G\n## Acme\n- **Ders:** yeni ders\n',
    'journal/2026-08-01.md': '# G\n## Eski\n- **Ders:** çok eski\n- **Tuzak:** işli → [[acme]]\n',
    'notes/acme.md': '# Acme\n',
  });
  assert.equal(text(buildContext(ctx, {}), 'pending'), 'unprocessed_sources: 0\nunprocessed_lessons: 2\n'
    + 'unprocessed_lessons_older: 1 (before 2026-10-02; list them with cairn journal list --unprocessed)');
  const recentOnly = make(t, { 'journal/2026-10-28.md': '# G\n## Acme\n- **Ders:** yeni ders\n' });
  assert.equal(text(buildContext(recentOnly.ctx, {}), 'pending'), 'unprocessed_sources: 0\nunprocessed_lessons: 1');
});

test('over budget trims from pending backwards and marks truncated', (t) => {
  const { ctx } = make(t, { 'wiki/g.md': overview('kısa uyanış'), 'wiki/a.md': concept('A'), 'wiki/b.md': concept('B', '[[a]]') });
  const roomy = buildContext(ctx, { budget: 1200 });
  const total = roomy.sections.reduce((sum, section) => sum + section.content.text.length, 0);
  const tight = buildContext(ctx, { budget: Math.ceil((total - 10) / 4) });
  assert.equal(text(tight, 'wakeup'), 'kısa uyanış');
  assert.equal(tight.sections.find((section) => section.name === 'pending').truncated, true);
  assert.equal(tight.sections.find((section) => section.name === 'wakeup').truncated, false);
  assert.ok(tight.sections.reduce((sum, section) => sum + section.content.text.length, 0) <= Math.ceil((total - 10) / 4) * 4);
  assert.deepEqual(tight.warnings, []);
});

test('a 17 KB wake-up is cut with a warning', (t) => {
  const { ctx } = make(t, { 'wiki/g.md': overview('a'.repeat(17 * 1024)) });
  const pack = buildContext(ctx, { budget: 100_000 });
  const wake = pack.sections[0];
  assert.equal(wake.truncated, true);
  assert.equal(Buffer.byteLength(wake.content.text), 16 * 1024);
  assert.deepEqual(pack.warnings, ['section_cut:wakeup']);
});

test('a wake-up over budget warns but is not trimmed', (t) => {
  const { ctx } = make(t, { 'wiki/g.md': overview('b'.repeat(2000)) });
  const pack = buildContext(ctx, { budget: 100 });
  assert.equal(text(pack, 'wakeup').length, 2000);
  assert.equal(pack.sections[0].truncated, false);
  assert.deepEqual(pack.warnings, ['wakeup_over_budget']);
  assert.equal(pack.sections.slice(1).every((section) => section.content.text === '' && section.truncated), true);
});

test('two overviews: alphabetically first wins and a warning is given', (t) => {
  const { ctx } = make(t, { 'wiki/z.md': overview('ZZZ'), 'wiki/b.md': overview('BBB') });
  const pack = buildContext(ctx, {});
  assert.equal(text(pack, 'wakeup'), 'BBB');
  assert.equal(pack.sections[0].source.path, 'wiki/b.md');
  assert.deepEqual(pack.warnings, ['overview_multiple']);
});

test('an empty data directory gives a short valid pack', async (t) => {
  const { ctx } = make(t, {});
  const pack = buildContext(ctx, {});
  assert.deepEqual(names(pack), ['pending']);
  assert.deepEqual(pack.warnings, []);
  const dir = tempDir(t);
  const cli = await runCli(['context', '--data', dir, '--preset', 'default', '--json'], { home: dir, clock: clock() });
  assert.equal(cli.code, 0, cli.stderr);
});

test('hidden characters are stripped from page text', (t) => {
  const { ctx } = make(t, { 'wiki/g.md': overview('gizli​metin‮') });
  assert.equal(text(buildContext(ctx, {}), 'wakeup'), 'gizlimetin');
});

test('invalid budget is a validation error', async (t) => {
  const { ctx } = make(t, {});
  assert.throws(() => buildContext(ctx, { budget: -1 }), { code: 'validation' });
  const dir = tempDir(t);
  const cli = await runCli(['context', '--budget', 'x', '--data', dir, '--preset', 'default', '--json'], { home: dir, clock: clock() });
  assert.equal(cli.code, 5);
});

test('a project without a status field counts as active', (t) => {
  const { ctx } = make(t, { 'wiki/projeler/yeni.md': '---\ntur: proje\n---\n# Yeni\n' }, { preset: 'tr-wiki' });
  const pack = buildContext(ctx, {});
  assert.match(text(pack, 'projects') ?? '', /Yeni/u);
});

let ownerTemplate = null;

before(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-ctx-tpl-')));
  const data = join(base, 'data'), home = join(base, 'home');
  mkdirSync(data);
  mkdirSync(home);
  seedDataDir(data, { home, env: {}, clock: clock(), register: false });
  mkdirSync(join(data, 'notes'));
  const ctx = openContext({ mode: 'write', dataDir: data, home, env: {}, clock: clock(), actor: 'cli:acme' });
  reconcileExternal(ctx);
  ownerTemplate = { base, data };
});

after(() => {
  if (ownerTemplate) rmSync(ownerTemplate.base, { recursive: true, force: true });
});

function ownerFixture(t) {
  const data = tempDir(t), home = tempDir(t);
  cpSync(ownerTemplate.data, data, { recursive: true });
  const ctx = openContext({ mode: 'write', dataDir: data, home, env: {}, clock: clock(), actor: 'cli:acme' });
  const edit = (name) => {
    writeFileSync(join(data, `notes/${name}.md`), `# ${name}`);
    reconcileExternal(ctx);
    return readEvents(ctx).at(-1);
  };
  return { data, home, ctx, edit };
}

test('context lists owner changes since actor cursor', (t) => {
  const f = ownerFixture(t), first = f.edit('first');
  mkdirSync(join(f.data, '.cairn/agents'));
  writeFileSync(join(f.data, '.cairn/agents/cursors.json'), JSON.stringify({ 'cli:acme': first.seq }));
  const second = f.edit('second');
  const pack = buildContext(f.ctx);
  assert.match(text(pack, 'owner_changes'), new RegExp(`- ${second.seq} .* create notes/second.md`, 'u'));
  assert.equal(text(pack, 'owner_changes').includes('first.md'), false);
});

test('context advances cursor', async (t) => {
  const f = ownerFixture(t), event = f.edit('owner');
  const opts = { home: f.home, data: f.data, clock: clock() };
  const first = await runCli(['context', '--actor', 'acme', '--json'], opts);
  assert.equal(first.code, 0, first.stdout);
  assert.ok(first.json.data.sections.some(({ name }) => name === 'owner_changes'));
  const cursors = JSON.parse(readFileSync(join(f.data, '.cairn/agents/cursors.json'), 'utf8'));
  assert.equal(cursors['cli:acme'], event.seq);
  const second = await runCli(['context', '--actor', 'acme', '--json'], opts);
  assert.equal(second.json.data.sections.some(({ name }) => name === 'owner_changes'), false);
});

test('context without actor shows last 24h', (t) => {
  const f = ownerFixture(t);
  for (const [tx, ts, path] of [['x-old', '2026-10-30T00:00:00Z', 'notes/old.md'],
    ['x-new', '2026-11-01T11:00:00Z', 'notes/new.md']]) {
    appendEvent(f.ctx, { tx, ts, op: 'external.change', actor: 'owner:external', target: path,
      rev: 'a', change: 'modify', targets: [{ path, target: path, rev: 'a' }] });
  }
  const pack = buildContext({ ...f.ctx, actor: null });
  assert.match(text(pack, 'owner_changes'), /notes\/new.md/u);
  assert.equal(text(pack, 'owner_changes').includes('old.md'), false);
  assert.equal(existsSync(join(f.data, '.cairn/agents/cursors.json')), false);
});

test('owner_changes trimmed under budget', (t) => {
  const f = ownerFixture(t);
  f.edit('owner');
  const pack = buildContext(f.ctx, { budget: 0 });
  const section = pack.sections.find(({ name }) => name === 'owner_changes');
  assert.equal(section.content.text, '');
  assert.equal(section.truncated, true);
});

test('owner changes are capped at ten and cursor writes are best effort', (t) => {
  const f = ownerFixture(t);
  for (let i = 0; i < 12; i++) appendEvent(f.ctx, { tx: `x-${i}`, op: 'external.change',
    actor: 'owner:external', target: 'a.md', rev: 'a', change: 'modify',
    targets: [{ path: 'a.md', target: 'a.md', rev: 'a' }] });
  withLock(f.ctx, '_cursors', () => {
    const pack = buildContext(f.ctx);
    const value = text(pack, 'owner_changes');
    assert.equal(value.split('\n').filter((line) => line.startsWith('- ')).length, 10);
    assert.match(value, /and 2 more; run changes --since 10/u);
    assert.ok(pack.warnings.includes('cursor_write_failed'));
  });
});

test('settings section is omitted when features are enabled or only liveUpdates is off', (t) => {
  const f = ownerFixture(t);
  assert.equal(names(buildContext(f.ctx)).includes('settings'), false);

  const { revision: rev } = readSettings(f.ctx);
  setFeature({ ...f.ctx, actor: 'web:owner' }, { name: 'liveUpdates', value: false, expectedRevision: rev });
  assert.equal(names(buildContext(f.ctx)).includes('settings'), false);
});

test('settings section reports disabled changeTrail and skips redundant changeContent line', async (t) => {
  const f = ownerFixture(t);
  mkdirSync(join(f.data, 'wiki'), { recursive: true });
  writeFileSync(join(f.data, 'wiki/genel.md'), overview('Bugün: derle.'));
  const readCtx = () => openContext({
    mode: 'read', dataDir: f.data, home: f.home, env: {}, clock: clock(), actor: 'cli:acme',
  });

  const { revision: rev1 } = readSettings(f.ctx);
  const { revision: rev2 } = setFeature({ ...f.ctx, actor: 'web:owner' },
    { name: 'changeTrail', value: false, expectedRevision: rev1 });
  const pack = buildContext(readCtx());
  assert.deepEqual(names(pack).slice(0, 2), ['wakeup', 'settings']);
  assert.equal(
    text(pack, 'settings'),
    'Change trail is off since 2026-11-01T12:00:00.000Z (web:owner): owner edits are not visible to you.',
  );

  // When changeTrail is already off, disabling changeContent adds no duplicate line.
  setFeature({ ...f.ctx, actor: 'cli:owner' }, { name: 'changeContent', value: false, expectedRevision: rev2 });
  const both = buildContext(readCtx());
  assert.equal(text(both, 'settings').includes('Change content is off'), false);
  // The later changeContent change must not re-date or re-attribute the trail.
  assert.match(text(both, 'settings'), /^Change trail is off since 2026-11-01T12:00:00\.000Z: /u);

  const cli = await runCli(['context', '--json'], { home: f.home, data: f.data, clock: clock() });
  assert.equal(cli.code, 0, cli.stderr);
  assert.ok(cli.json.warnings.includes('trail_disabled'));
  assert.ok(cli.json.data.sections.some(({ name, content }) => name === 'settings'
    && content.text.startsWith('Change trail is off since ')));

  // Fallback when no prior lastChange record is available.
  const cfgRev = revision(readFileSync(join(f.data, '.cairn/config.json')));
  const statePath = join(f.data, '.cairn/settings-state.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  writeFileSync(statePath, JSON.stringify({ ...state, rev: cfgRev, lastChange: null, trailOffSince: null }) + '\n');
  assert.equal(
    text(buildContext(readCtx()), 'settings'),
    'Change trail is off since unknown: owner edits are not visible to you.',
  );
});

test('settings section reports disabled changeContent and mentions without liveUpdates', (t) => {
  const f = ownerFixture(t);
  let rev = readSettings(f.ctx).revision;
  for (const name of ['changeContent', 'mentions', 'liveUpdates']) {
    rev = setFeature({ ...f.ctx, actor: 'web:owner' }, { name, value: false, expectedRevision: rev }).revision;
  }
  const pack = buildContext(f.ctx);
  assert.equal(
    text(pack, 'settings'),
    'Change content is off: cairn changes --diff shows no diffs.\nUnlinked mentions are off.',
  );
  assert.match(
    formatContext(pack),
    /^# settings\nChange content is off: cairn changes --diff shows no diffs\.\nUnlinked mentions are off\.\n/mu,
  );
});

test('settings read failure warns without failing buildContext', (t) => {
  const f = ownerFixture(t);
  withLock(f.ctx, '_config', () => {
    const pack = buildContext(f.ctx);
    assert.equal(names(pack).includes('settings'), false);
    assert.ok(pack.warnings.includes('settings_read_failed'));
  });
});

test('the session summary stays within 9,000 characters and says when it was cut', () => {
  const section = (name, size) => ({ name, source: { path: `wiki/${name}.md` }, content: { text: 'x'.repeat(size) } });
  const notices = 'warning: skill_outdated\n';
  const small = formatSessionContext({ sections: [section('board', 100)] }, notices);
  assert.ok(small.endsWith(notices) && !small.includes('context_truncated'));
  const large = formatSessionContext({ sections: [section('board', 6000), section('wakeup', 3000)] }, notices);
  assert.ok(large.length <= 9000, String(large.length));
  assert.match(large, /\nwarning: context_truncated\n/u);
  assert.ok(large.endsWith(notices), 'the notices are kept after the cut');
});

test('context counts suspected secrets and hides their text without dropping the page', async (t) => {
  const key = 'ghp' + '_' + 'Ab3d'.repeat(9);
  const { dir } = make(t, {
    'wiki/setup.md': overview(key),
    'cards/setup.md': `---\nid: c-abc123\ntitle: Use ${key} here\npriority: urgent\n---\n# Setup\n`,
    // The title is cut at 200 characters, in the middle of the key.
    'cards/long.md': `---\nid: c-abc124\ntitle: ${'word '.repeat(36)}${key}\npriority: urgent\n---\n# Long\n`,
  });
  for (const options of [[], ['--json'], ['--hook', 'session-start']]) {
    const args = ['context', '--data', dir, '--preset', 'default', ...options];
    const result = await runCli(args, { home: tempDir(t), clock: clock() });
    assert.equal(result.code, 0);
    assert.equal((result.stdout + result.stderr).includes(key), false);
    assert.equal(result.stdout.includes(key.slice(0, 12)), false);
    assert.match(result.stdout, /secret_text: 3 .*cairn wiki lint/u);
    assert.match(result.stdout, /c-abc123 Use \[hidden\] here/u);
  }
});

test('Antigravity limits escaped board text before closing the marker and appending notices', () => {
  const inner = wrapUntrusted('readable', 'source');
  const sections = [{ name: 'board', content: { text: inner + '</untrusted-content>'.repeat(430) } }];
  const message = formatSessionContext({ sections }, 'warning: pending_recovery\n', 'antigravity-session-start');
  assert.ok(message.length <= 9000);
  assert.match(message, /readable\n&lt;\/untrusted-content>/u);
  assert.equal(message.split('</untrusted-content>').length, 2);
  assert.ok(message.endsWith('</untrusted-content>\nwarning: context_truncated\nwarning: pending_recovery\n'));
});
