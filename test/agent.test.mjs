import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname, win32 } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { parseDocument } from 'yaml';
import {
  TARGETS, cliInvocation, renderCommands, renderSkill, renderAgentsMd, prepareInstall,
  prepareRefresh, installAgent, checkAgents, packageVersion,
  _diffLines,
} from '../core/agent.mjs';
import { commands } from '../cli/registry.mjs';
import { checkData } from '../core/doctor.mjs';
import { initDataDir } from '../core/roots.mjs';
import { tempDir, fixedClock } from './support/env.mjs';

function fixture(t) {
  const home = tempDir(t), repoRoot = tempDir(t);
  fs.mkdirSync(join(repoRoot, 'dist'));
  fs.writeFileSync(join(repoRoot, 'dist/cairn.mjs'), '');
  return { home, repoRoot, commands };
}

function files(root, prefix = '') {
  return fs.readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(root, path) : [path];
  }).sort();
}

test('skill has quoted YAML, a first body version marker and full invocations', () => {
  const invocation = cliInvocation(join('acme', 'Proje Notları'));
  for (const actor of ['claude', null]) {
    const skill = renderSkill({ version: '1.2.3', invocation, actor, commands });
    const [, frontmatter, body] = skill.split('---\n');
    const doc = parseDocument(frontmatter);
    assert.deepEqual(doc.errors, []);
    assert.deepEqual(Object.keys(doc.toJS()), ['name', 'description']);
    assert.equal(doc.toJS().name, 'cairnboard');
    assert.match(frontmatter, /description: ".*"/u);
    assert.match(body, /^<!-- cairnboard-skill 1\.2\.3 sha256:[0-9a-f]{16} -->\n/u);
    const list = renderCommands({ version: '1.2.3', actor, commands });
    assert.match(list, /^<!-- cairnboard-skill 1\.2\.3 sha256:[0-9a-f]{16} -->\n# Cairnboard commands\n/u);
    assert.ok(skill.includes(`${invocation} schema --json`));
    assert.ok(!list.includes(invocation));
    for (const command of commands.filter(({ hidden, agentVisible }) => !hidden && agentVisible !== false)) {
      assert.ok(list.includes(`\`cairn ${command.name}`), command.name);
    }
    for (const command of commands.filter(({ agentVisible }) => agentVisible === false)) {
      assert.ok(!`${skill}${list}`.includes(`cairn ${command.name} `), command.name);
    }
    assert.ok(!`${skill}${list}`.includes('wiki hook'));
    assert.ok(skill.includes('--if-revision'));
    assert.ok(skill.includes('changes --target <ref> --diff'));
    assert.ok(skill.includes("never overwrite the owner's edit blindly"));
    assert.ok(skill.includes(
      'Settings are owner-only. If a feature is off, say so; do not edit `.cairn/config.json`.',
    ));
    assert.ok(!skill.includes('feature:mentions'));
    if (actor === null) assert.match(skill, /codex, gemini, cursor, antigravity/u);
  }
  const snippet = renderAgentsMd({ version: '1.2.3', invocation, commands });
  assert.ok(snippet.includes(`${invocation} card list`));
  assert.ok(snippet.includes('1.2.3'));
  assert.ok(snippet.includes('changes --target <ref> --diff'));
});

test('invocation quotes POSIX metacharacters and uses Windows separators', () => {
  assert.equal(cliInvocation('/acme/a"$`\\b', 'linux'), 'node "/acme/a\\"\\$\\`\\\\b/dist/cairn.mjs"');
  assert.equal(cliInvocation('C:\\acme\\Proje Notları', 'win32'), 'node "C:\\acme\\Proje Notları\\dist\\cairn.mjs"');
});

test('a Windows UNC clone gets a path that Git Bash and PowerShell pass to Node unchanged (#156)', () => {
  const root = '\\\\files.example.com\\share\\Proje Notları';
  const unc = 'node "//files.example.com/share/Proje Notları/dist/cairn.mjs"';
  assert.equal(cliInvocation(root, 'win32'), unc);
  assert.equal(cliInvocation('\\\\?\\UNC\\files.example.com\\share\\Proje Notları', 'win32'), unc);
  assert.equal(cliInvocation('\\\\?\\C:\\acme', 'win32'), 'node "C:\\acme\\dist\\cairn.mjs"');
  assert.throws(() => cliInvocation('\\\\.\\pipe\\acme', 'win32'), /cannot be quoted safely/u);
  if (process.platform === 'win32') return;
  // Claude Code runs hook commands in Git Bash on Windows; sh reads double quotes the same way. Inside them `\\`
  // is one backslash, so a backslash UNC path would reach Node as `\server\share`, a path on the current drive.
  const echo = `"${process.execPath}" -e "process.stdout.write(process.argv[1])" `;
  const argument = (invocation) =>
    execFileSync('sh', ['-c', invocation.replace(/^node /u, echo)], { encoding: 'utf8' });
  assert.equal(win32.resolve(argument(cliInvocation(root, 'win32'))), win32.join(root, 'dist', 'cairn.mjs'));
  const drive = 'C:\\acme\\Proje Notları';
  assert.equal(argument(cliInvocation(drive, 'win32')), win32.join(drive, 'dist', 'cairn.mjs'));
});

test('install previews, writes only selected skill folders and reports unchanged', (t) => {
  const f = fixture(t);
  let stderr = '';
  const options = { ...f, stderr: { write: (text) => { stderr += text; } } };
  const preview = installAgent({ ...options, dryRun: true });
  assert.deepEqual(preview.map(({ target, status }) => [target, status]), [['claude', 'new'], ['agents', 'new']]);
  assert.deepEqual(files(f.home), []);
  assert.match(stderr, /new/u);
  installAgent(options);
  assert.deepEqual(files(f.home), ['.agents/skills/cairnboard/SKILL.md', '.agents/skills/cairnboard/commands.md',
    '.claude/skills/cairnboard/SKILL.md', '.claude/skills/cairnboard/commands.md']);
  assert.ok(checkAgents(f).filter(({ target }) => target !== 'antigravity-cli').every(({ ok }) => ok));
  assert.ok(installAgent(options).every(({ status }) => status === 'unchanged'));
  const path = preview[0].path;
  fs.writeFileSync(path, 'Old\n');
  stderr = '';
  assert.equal(installAgent({ ...options, targets: ['claude'], dryRun: true })[0].status, 'changed');
  assert.match(stderr, /-Old/u);
  assert.match(stderr, /\+---/u);
  assert.equal(fs.readFileSync(path, 'utf8'), 'Old\n');
  const [antigravity] = installAgent({ ...options, targets: ['antigravity-cli'] });
  assert.match(antigravity.path.replaceAll('\\', '/'), /\/\.gemini\/config\/skills\/cairnboard\/SKILL\.md$/u);
  assert.equal(checkAgents(f).find(({ target }) => target === 'antigravity-cli').ok, true);
});

test('install without --target also refreshes an already installed extra target', (t) => {
  const f = fixture(t);
  assert.deepEqual(installAgent({ ...f, dryRun: true }).map(({ target }) => target), ['claude', 'agents']);
  const [antigravity] = installAgent({ ...f, targets: ['antigravity-cli'] });
  fs.writeFileSync(antigravity.path, 'Old\n');
  assert.equal(checkAgents(f).find(({ target }) => target === 'antigravity-cli').ok, false);
  const results = installAgent(f);
  assert.deepEqual(results.map(({ target, status }) => [target, status]),
    [['claude', 'new'], ['agents', 'new'], ['antigravity-cli', 'changed']]);
  assert.ok(checkAgents(f).every(({ ok }) => ok));
});

test('check detects old versions and moved bundles without writing', (t) => {
  const f = fixture(t);
  assert.ok(checkAgents(f).every(({ installed, ok }) => installed === null && !ok));
  installAgent(f);
  const installed = checkAgents(f)[0];
  assert.equal(installed.current, packageVersion);
  fs.writeFileSync(installed.path, fs.readFileSync(installed.path, 'utf8').replace(`cairnboard-skill ${packageVersion}`, `cairnboard-skill ${packageVersion}-old`));
  assert.equal(checkAgents(f)[0].ok, false);
  fs.renameSync(join(f.repoRoot, 'dist/cairn.mjs'), join(f.repoRoot, 'dist/moved.mjs'));
  assert.equal(checkAgents(f)[1].invocationOk, false);
});

test('agent check accepts a leading BOM and rejects invalid version stamps', (t) => {
  const f = fixture(t);
  const [{ path }] = installAgent({ ...f, targets: ['claude'] });
  const skill = fs.readFileSync(path, 'utf8');
  fs.writeFileSync(path, `\uFEFF${skill}`);
  assert.equal(checkAgents(f)[0].ok, true);

  for (const version of ['', 'latest', `${packageVersion}\u200B`, `${packageVersion}\x1B`]) {
    fs.writeFileSync(path, skill.replace(`cairnboard-skill ${packageVersion}`, `cairnboard-skill ${version}`));
    const checked = checkAgents(f)[0];
    assert.equal(checked.installed, null);
    assert.equal(checked.ok, false);
  }
});

test('invalid targets and missing bundle fail before any write', (t) => {
  const f = fixture(t);
  assert.throws(() => installAgent({ ...f, targets: ['claude', 'unknown'] }), { code: 'usage' });
  assert.deepEqual(files(f.home), []);
  fs.renameSync(join(f.repoRoot, 'dist/cairn.mjs'), join(f.repoRoot, 'dist/moved.mjs'));
  assert.throws(() => installAgent(f), (error) => error.code === 'validation' && error.message.includes('npm run build:cli'));
});

test('a long or non-ASCII package path installs for every target', (t) => {
  const f = fixture(t);
  // Up to 0.11.0 the path was repeated in every example and such a folder was refused; stay below Windows MAX_PATH.
  let repoRoot = join(f.repoRoot, 'Proje Notları');
  while (repoRoot.length < 220) repoRoot = join(repoRoot, 'a'.repeat(Math.min(70, 220 - repoRoot.length)));
  fs.mkdirSync(join(repoRoot, 'dist'), { recursive: true });
  fs.writeFileSync(join(repoRoot, 'dist/cairn.mjs'), '');
  installAgent({ ...f, repoRoot, targets: Object.keys(TARGETS) });
  assert.ok(checkAgents(f).every(({ ok }) => ok));
});

test('commands.md is installed, checked, repaired and protected together with SKILL.md', (t) => {
  const f = fixture(t);
  const [{ path }] = installAgent({ ...f, targets: ['claude'] });
  const list = join(dirname(path), 'commands.md'), current = fs.readFileSync(list, 'utf8');
  const check = () => checkAgents({ ...f, includeRefresh: true })[0];
  assert.equal(check().ok, true);

  fs.rmSync(list);
  assert.deepEqual([check().ok, check().installed, check().refresh], [false, null, 'post-update']);
  assert.equal(prepareRefresh(f).data[0].status, 'refreshed');
  let stderr = '';
  const plan = prepareInstall({ ...f, targets: ['claude'], stderr: { write: (text) => { stderr += text; } } });
  assert.equal(plan.data[0].status, 'changed');
  assert.match(stderr, /^claude: .*commands\.md \(new\)\n$/u, 'only the file that changes is shown');
  prepareRefresh(f).apply();
  assert.equal(fs.readFileSync(list, 'utf8'), current);

  fs.writeFileSync(list, `${current}My note.\n`);
  assert.equal(check().ok, true, 'a hand edit of the current version stays valid');
  assert.deepEqual(prepareRefresh(f).data[0], { target: 'claude', path, status: 'kept', reason: 'edited' });

  // A change in the second file while the prompt is open leaves both files alone.
  fs.writeFileSync(path, 'Old\n');
  const pending = prepareInstall({ ...f, targets: ['claude'] });
  fs.writeFileSync(list, 'Mine\n');
  assert.throws(() => pending.apply(), { code: 'conflict' });
  assert.equal(fs.readFileSync(path, 'utf8'), 'Old\n');
  assert.equal(fs.readFileSync(list, 'utf8'), 'Mine\n');
});

test('a failed write of the second file is reported as incomplete and repaired by the next refresh', (t) => {
  const f = fixture(t);
  t.after(() => fs.__setFsHooks());
  let writes = 0;
  fs.__setFsHooks({ rename(from, to) {
    if (++writes === 2) throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    return fs.renameSync(from, to);
  } });
  assert.throws(() => installAgent({ ...f, targets: ['claude'] }), { code: 'ENOSPC' });
  fs.__setFsHooks();
  assert.deepEqual(files(f.home), ['.claude/skills/cairnboard/SKILL.md']);
  assert.equal(checkAgents(f)[0].ok, false);
  prepareRefresh(f).apply();
  assert.equal(checkAgents(f)[0].ok, true);
});

test('a symlinked commands.md is refused without touching its destination', (t) => {
  const f = fixture(t), other = join(tempDir(t), 'other.md');
  const [{ path }] = installAgent({ ...f, targets: ['claude'] });
  const list = join(dirname(path), 'commands.md');
  fs.writeFileSync(other, 'Keep\n');
  fs.rmSync(list);
  try { fs.symlinkSync(other, list); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('File symlinks unavailable.');
    throw error;
  }
  assert.throws(() => installAgent({ ...f, targets: ['claude'] }), { code: 'unsafe_path' });
  assert.equal(prepareRefresh(f).data[0].status, 'skipped');
  assert.equal(checkAgents(f)[0].ok, false);
  assert.equal(fs.readFileSync(other, 'utf8'), 'Keep\n');
});

function dirLink(t, from, to) {
  try { fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir'); return true; }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) { t.skip('Symlinks unavailable.'); return false; }
    throw error;
  }
}

test('a symlinked agent root such as ~/.claude is followed to its real directory', (t) => {
  const f = fixture(t), outside = tempDir(t);
  if (!dirLink(t, outside, join(f.home, '.claude'))) return;
  const [plan] = installAgent({ ...f, targets: ['claude'] });
  assert.equal(plan.path, join(fs.realpathSync(outside), 'skills/cairnboard/SKILL.md'));
  assert.deepEqual(files(outside), ['skills/cairnboard/SKILL.md', 'skills/cairnboard/commands.md']);
  assert.equal(checkAgents({ home: f.home }).find(({ target }) => target === 'claude').installed, packageVersion);
});

test('re-pointing the agent root after the diff was shown aborts the install', (t) => {
  const f = fixture(t), first = tempDir(t), second = tempDir(t), link = join(f.home, '.claude');
  if (!dirLink(t, first, link)) return;
  const plan = prepareInstall({ ...f, targets: ['claude'] });
  fs.rmSync(link, { recursive: false, force: true });
  dirLink(t, second, link);
  assert.throws(() => plan.apply(), { code: 'conflict' });
  assert.deepEqual(files(first), []);
  assert.deepEqual(files(second), []);
});

test('an agent root symlink to a file or a missing target is rejected', (t) => {
  const f = fixture(t), outside = tempDir(t), file = join(outside, 'file');
  fs.writeFileSync(file, '');
  if (!dirLink(t, join(outside, 'missing'), join(f.home, '.claude'))) return;
  assert.throws(() => installAgent({ ...f, targets: ['claude'] }), { code: 'unsafe_path' });
  if (process.platform === 'win32') return;
  fs.symlinkSync(file, join(f.home, '.agents'));
  assert.throws(() => installAgent({ ...f, targets: ['agents'] }), { code: 'unsafe_path' });
  assert.deepEqual(files(outside), ['file']);
});

test('symlinks below the agent root are rejected without touching destinations', (t) => {
  const f = fixture(t), outside = tempDir(t);
  fs.mkdirSync(join(f.home, '.claude'));
  if (!dirLink(t, outside, join(f.home, '.claude/skills'))) return;
  assert.throws(() => installAgent({ ...f, targets: ['claude'] }), { code: 'unsafe_path' });
  assert.deepEqual(files(outside), []);
  const skillPath = join(f.home, TARGETS.agents.path.slice(2));
  fs.mkdirSync(dirname(skillPath), { recursive: true });
  const other = join(outside, 'SKILL.md');
  fs.writeFileSync(other, 'Keep\n');
  try { fs.symlinkSync(other, skillPath); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('File symlinks unavailable.');
    throw error;
  }
  assert.throws(() => installAgent({ ...f, targets: ['agents'] }), { code: 'unsafe_path' });
  assert.equal(fs.readFileSync(other, 'utf8'), 'Keep\n');
});

test('a symlinked ~/.gemini/config fails only the Antigravity check', (t) => {
  const f = fixture(t), outside = tempDir(t);
  fs.mkdirSync(join(f.home, '.gemini'));
  if (!dirLink(t, outside, join(f.home, '.gemini/config'))) return;
  assert.throws(() => installAgent({ ...f, targets: ['antigravity-cli'] }), { code: 'unsafe_path' });
  installAgent({ ...f, targets: ['claude'] });
  const results = checkAgents({ home: f.home });
  assert.equal(results.find(({ target }) => target === 'claude').ok, true);
  const antigravity = results.find(({ target }) => target === 'antigravity-cli');
  assert.equal(antigravity.ok, false);
  assert.match(antigravity.error, /symlink/u);
  assert.deepEqual(files(outside), []);
});

test('doctor treats skills as optional and reports stale or broken installations', (t) => {
  const f = fixture(t), dataDir = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  initDataDir(dataDir, { home: f.home, env: {}, clock });
  const check = () => checkData({ home: f.home, env: {}, dataDir, clock }).find(({ name }) => name === 'agent');
  assert.equal(check().ok, true);
  installAgent(f);
  assert.equal(check().ok, true);
  const [{ target, path }] = checkAgents(f);
  const old = renderSkill({ version: '0.0.1', invocation: cliInvocation(f.repoRoot),
    actor: TARGETS[target].actor, commands });
  fs.writeFileSync(path, old);
  assert.equal(check().hint, 'Run cairn post-update.');
  fs.writeFileSync(path, `${old}My edit.\n`);
  assert.equal(check().hint, 'Run cairn agent install --target claude.');

  installAgent(f);
  fs.renameSync(join(f.repoRoot, 'dist/cairn.mjs'), join(f.repoRoot, 'dist/moved.mjs'));
  assert.equal(check().ok, false);
  assert.equal(check().hint, 'Run cairn post-update.');
});

test('installation preserves edits made while confirmation is pending', (t) => {
  const f = fixture(t);
  installAgent(f);
  const path = checkAgents(f)[0].path;
  fs.writeFileSync(path, 'Old\n');
  const plan = prepareInstall({ ...f, targets: ['claude'] });
  fs.writeFileSync(path, 'New\n');
  assert.throws(() => plan.apply(), { code: 'conflict' });
  assert.equal(fs.readFileSync(path, 'utf8'), 'New\n');
});

test('feature:mentions template markers are stripped with mentions both on and off', () => {
  const invocation = cliInvocation(join('acme', 'board'));
  for (const features of [undefined, { mentions: true }, { mentions: false }]) {
    const skill = renderSkill({ version: '1.2.3', invocation, actor: 'claude', commands, features });
    assert.ok(!skill.includes('feature:mentions'));
    assert.ok(!skill.includes('\n\n\n'));
    assert.ok(skill.includes(
      'Settings are owner-only. If a feature is off, say so; do not edit `.cairn/config.json`.',
    ));
    if (features?.mentions === false) {
      assert.ok(!skill.includes('mentions'));
      assert.match(skill, /wiki check - --path <target-path> --json\n```\n\nKeep conflicting claims/u);
      assert.ok(!renderCommands({ version: '1.2.3', actor: 'claude', commands, features }).includes('mentions'));
    } else {
      assert.ok(skill.includes('cairn mentions <note-id> --json'));
    }
  }
});

test('diffLines uses LCS to emit only inserted, removed and replaced lines in document order', (t) => {
  const identity = (line) => line;
  assert.equal(_diffLines('a\nb\nc\nd', 'a\nX\nb\nc\nd', identity), '+X\n');
  assert.equal(_diffLines('a\nX\nb\nc\nd', 'a\nb\nc\nd', identity), '-X\n');
  assert.equal(_diffLines('a\nb\nc', 'a\nB\nc', identity), '-b\n+B\n');
  assert.equal(_diffLines('a\nb1\nb2\nc', 'a\nB1\nB2\nc', identity), '-b1\n-b2\n+B1\n+B2\n');
  assert.equal(_diffLines('a\nb\nc\nd\ne', 'a\nX\nb\nc\nD\ne', identity), '+X\n-d\n+D\n');
  assert.equal(_diffLines('a\nb\nc', 'a\nB\nc', (line) => `[${line}]`), '-[b]\n+[B]\n');

  const f = fixture(t);
  const [{ path }] = installAgent({ ...f, targets: ['claude'] });
  const skill = fs.readFileSync(path, 'utf8');
  const lines = skill.split('\n');
  const targetIndex = lines.findIndex((line) => line.startsWith('<!-- cairnboard-skill '));
  assert.ok(targetIndex > 0);
  const previewDiff = (beforeText) => {
    fs.writeFileSync(path, beforeText);
    let stderr = '';
    prepareInstall({ ...f, targets: ['claude'], stderr: { write: (text) => { stderr += text; } } });
    return stderr.slice(stderr.indexOf('\n') + 1);
  };
  const removed = [...lines];
  const [dropped] = removed.splice(targetIndex, 1);
  assert.equal(previewDiff(removed.join('\n')), `+${dropped}\n`);
  const inserted = [...lines];
  inserted.splice(targetIndex, 0, 'EXTRA_LINE');
  assert.equal(previewDiff(inserted.join('\n')), '-EXTRA_LINE\n');
  const changed = [...lines];
  changed[targetIndex] = 'CHANGED_LINE';
  assert.equal(previewDiff(changed.join('\n')), `-CHANGED_LINE\n+${lines[targetIndex]}\n`);
});
