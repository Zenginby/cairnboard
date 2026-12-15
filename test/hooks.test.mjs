import { after, before, test as baseTest } from 'node:test';

// The sandbox builds a POSIX PATH and fake gitleaks shell script; Git for Windows runs the real hooks with its own sh.
const test = process.platform === 'win32' ? baseTest.skip : baseTest;
import assert from 'node:assert/strict';
import {
  accessSync, chmodSync, constants, cpSync, mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedGitEnv, makeRepo, commit } from './support/git.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let templateBase = null;
let templateRepo = null;
let tools = null;

before(() => {
  if (process.platform === 'win32') return;
  tools = ['git', 'sh', 'cat', 'awk'].map((name) => [name, which(name)]);
  templateBase = mkdtempSync(join(tmpdir(), 'hooks-tpl-'));
  templateRepo = makeRepo({ home: templateBase });
  // Copied with the modes Git checked out, so a hook that lost its executable bit is skipped here too.
  cpSync(join(repoRoot, 'security'), join(templateRepo, 'security'), { recursive: true });
  commit(templateRepo, {}, 'base');
  spawnSync('git', ['config', 'core.hooksPath', 'security/hooks'], {
    cwd: templateRepo, env: isolatedGitEnv(templateBase), encoding: 'utf8',
  });
});

after(() => {
  if (templateBase) rmSync(templateBase, { recursive: true, force: true });
});

// The first executable `name` on this process's PATH.
function which(name) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {}
  }
  throw new Error(`hooks test needs ${name} on PATH`);
}

// A throwaway repository wired to this repository's hooks, with a fake gitleaks on PATH. The sandbox PATH is only
// its own bin folder, holding links to the tools the hooks call, so a real gitleaks on the machine is never found.
function sandbox(t, { gitleaks = 'ok', denylist = 'zorblax\n' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hooks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  cpSync(templateRepo, repo, { recursive: true });
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  for (const [name, file] of tools) symlinkSync(file, join(bin, name));
  if (gitleaks === 'ok' || gitleaks === 'leak') {
    writeFileSync(join(bin, 'gitleaks'), `#!/bin/sh\nexit ${gitleaks === 'ok' ? 0 : 1}\n`);
    chmodSync(join(bin, 'gitleaks'), 0o755);
  }
  const list = join(dir, 'list.txt');
  if (denylist !== null) writeFileSync(list, denylist);
  const env = {
    ...isolatedGitEnv(dir),
    PATH: bin,
    CAIRN_DENYLIST: denylist === null ? '' : list,
    CAIRN_ALLOW_IDENTITIES: '',
  };
  const git = (...args) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
  const change = (file, content, message = 'change') => {
    writeFileSync(join(repo, file), content);
    git('add', '-A');
    return git('commit', '-q', '-m', message);
  };
  return { repo, git, commit: change, dir, env };
}

// Git skips a hook without the executable bit, only printing a hint. Checked in the index, so it runs on Windows too.
baseTest('every hook is executable in the index', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const listed = spawnSync('git', ['ls-files', '-s', '--', 'security/hooks'], { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  const modes = listed.stdout.trim().split('\n').map((line) => {
    const [meta, path] = line.split('\t');
    return [path, meta.split(' ')[0]];
  });
  assert.ok(modes.length >= 4, listed.stdout);
  for (const [path, mode] of modes) assert.equal(mode, '100755', `${path} is not executable`);
});

test('post-merge warns about a pending release after a merge on main only', (t) => {
  const s = sandbox(t);
  mkdirSync(join(s.repo, 'scripts'));
  for (const file of ['release-version.mjs', 'changelog.mjs']) {
    cpSync(join(repoRoot, 'scripts', file), join(s.repo, 'scripts', file));
  }
  writeFileSync(join(s.repo, 'package.json'), '{ "version": "1.0.0" }\n');
  writeFileSync(join(s.repo, 'CHANGELOG.md'),
    '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n- First.\n');
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'release tooling').status, 0);
  for (const branch of ['side', 'other']) {
    s.git('checkout', '-q', '-b', branch, 'main');
    mkdirSync(join(s.repo, 'changelog.d'), { recursive: true });
    writeFileSync(join(s.repo, 'changelog.d', `${branch}.fixed.md`), '- A fix.\n');
    s.git('add', '-A');
    assert.equal(s.git('commit', '-q', '--no-verify', '-m', branch).status, 0);
  }
  s.git('checkout', '-q', 'main');
  const onMain = s.git('merge', '--no-ff', '--no-edit', 'side');
  assert.equal(onMain.status, 0, onMain.stderr);
  assert.doesNotMatch(onMain.stderr, /ignored because it's not set as executable/);
  assert.match(onMain.stderr, /release pending: 1 CHANGELOG line\(s\) .* since 1\.0\.0/);
  s.git('checkout', '-q', '-b', 'topic', 'other');
  const elsewhere = s.git('merge', '--no-ff', '--no-edit', 'side');
  assert.equal(elsewhere.status, 0, elsewhere.stderr);
  assert.doesNotMatch(elsewhere.stderr, /release pending/);
});

test('clean commit passes', (t) => {
  const s = sandbox(t);
  assert.equal(s.commit('a.txt', 'hello\n').status, 0);
});

test('denylisted content, file name or message is blocked without echoing the term', (t) => {
  const s = sandbox(t);
  for (const [file, content, message] of [['a.txt', 'Zorblax notes\n', 'x'], ['zorblax plan.txt', 'x\n', 'x'], ['b.txt', 'x\n', 'about zorblax']]) {
    const r = s.commit(file, content, message);
    assert.notEqual(r.status, 0, file);
    assert.doesNotMatch(r.stderr + r.stdout, /zorblax/i);
    s.git('reset', '-q', '--hard', 'HEAD');
    s.git('clean', '-qfd');
  }
});

test('personal data patterns are blocked', (t) => {
  const s = sandbox(t);
  assert.notEqual(s.commit('a.txt', 'mail ali@corp.test\n').status, 0); // cairn-scan:allow-fixture
});

test('missing denylist or gitleaks blocks every commit', (t) => {
  assert.notEqual(sandbox(t, { denylist: null }).commit('a.txt', 'x\n').status, 0);
  // A real gitleaks elsewhere on the machine (Homebrew, apt, next to Node) must not stand in for the missing one.
  const none = sandbox(t, { gitleaks: 'none' }).commit('a.txt', 'x\n');
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /blocked: install gitleaks/);
  assert.notEqual(sandbox(t, { gitleaks: 'leak' }).commit('a.txt', 'x\n').status, 0);
});

test('pre-push scans every outgoing commit, including ones made with --no-verify', (t) => {
  const s = sandbox(t);
  const bare = join(s.dir, 'remote.git');
  spawnSync('git', ['init', '-q', '--bare', bare], { env: s.env });
  s.git('remote', 'add', 'origin', bare);
  assert.equal(s.git('push', '-q', 'origin', 'main').status, 0, 'clean push');
  writeFileSync(join(s.repo, 'c.txt'), 'zorblax\n');
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'sneaky').status, 0);
  const r = s.git('push', '-q', 'origin', 'main');
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /zorblax/i);
});

test('content introduced only by a merge commit is scanned on push', (t) => {
  const s = sandbox(t);
  const bare = join(s.dir, 'remote.git');
  spawnSync('git', ['init', '-q', '--bare', bare], { env: s.env });
  s.git('remote', 'add', 'origin', bare);
  assert.equal(s.git('push', '-q', 'origin', 'main').status, 0, 'clean push');
  s.git('checkout', '-q', '-b', 'side');
  assert.equal(s.commit('side.txt', 'side\n').status, 0);
  s.git('checkout', '-q', 'main');
  assert.equal(s.commit('main.txt', 'main\n').status, 0);
  s.git('merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFileSync(join(s.repo, 'evil.txt'), 'zorblax\n');
  s.git('add', 'evil.txt');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'merge').status, 0);
  assert.notEqual(s.git('push', '-q', 'origin', 'main').status, 0);
});

function hook(s, mode, { input, env = s.env, cwd = s.repo } = {}) {
  return spawnSync(process.execPath, [join(s.repo, 'security', 'hook.mjs'), mode], { cwd, env, input, encoding: 'utf8' });
}

function refInput(s, ref = 'refs/heads/main') {
  return `${ref} ${s.git('rev-parse', 'HEAD').stdout.trim()} ${ref} ${'0'.repeat(40)}\n`;
}

test('push combines the staged noreply list, local email and extra identities', (t) => {
  const s = sandbox(t);
  const listed = '123+guest[bot]@users.noreply.github.com';
  const extra = 'extra@example.com';
  for (const address of [listed, extra]) {
    const commit = s.git('commit', '-q', '--allow-empty', '--no-verify', '--author', `Guest <${address}>`,
      '-m', 'guest');
    assert.equal(commit.status, 0, commit.stderr);
  }
  const file = 'security/identity-allowlist.txt';
  writeFileSync(join(s.repo, file), `# reviewed\n\n${listed}\n`);
  assert.equal(s.git('add', file).status, 0);
  writeFileSync(join(s.repo, file), 'ignored@example.com\n');
  const env = { ...s.env, CAIRN_ALLOW_IDENTITIES: extra };
  const result = hook(s, 'push', { input: refInput(s), env });
  assert.equal(result.status, 0, result.stderr);
});

test('staged hook rejects an invalid identity by line number without echoing it', (t) => {
  const s = sandbox(t);
  const address = 'private@example.com';
  const file = 'security/identity-allowlist.txt';
  writeFileSync(join(s.repo, file), `# reviewed\n\n${address}\n`);
  assert.equal(s.git('add', file).status, 0);
  const result = hook(s, 'staged');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /security\/identity-allowlist\.txt:3 /);
  assert.ok(!(result.stdout + result.stderr).includes(address));
});

test('push findings use numbered labels without leaking the ref name', (t) => {
  const s = sandbox(t);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'about zorblax').status, 0);
  const result = hook(s, 'push', { input: refInput(s, 'refs/heads/zorblax') });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /push ref #1/);
  assert.doesNotMatch(result.stdout + result.stderr, /zorblax/);
});

test('hook startup failures hide paths and Git diagnostics', (t) => {
  const s = sandbox(t);
  const missing = join(s.dir, 'zorblax-list.txt');
  const result = hook(s, 'staged', { env: { ...s.env, CAIRN_DENYLIST: missing } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /ENOENT/);
  assert.doesNotMatch(result.stdout + result.stderr, /zorblax/);
  const outside = hook(s, 'staged', { cwd: s.dir });
  assert.equal(outside.status, 2);
  assert.doesNotMatch(outside.stderr, /fatal:|Error:|node:|zorblax/);
});

test('push scans annotated tag names, identities and messages', (t) => {
  const s = sandbox(t);
  s.git('config', 'user.name', 'Zorblax');
  s.git('config', 'user.email', 'dev@corp.test'); // cairn-scan:allow-fixture
  assert.equal(s.git('tag', '-a', 'v0', '-m', 'about acme').status, 0);
  s.git('config', 'user.email', 't@example.com');
  const sha = s.git('rev-parse', 'v0').stdout.trim();
  const input = `refs/tags/v0 ${sha} refs/tags/v0 ${'0'.repeat(40)}\n`;
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /identity/);
  assert.match(result.stderr, /denylist:0/);
  assert.doesNotMatch(result.stdout + result.stderr, /Zorblax|corp\.test/);
});

test('push accepts an allowed tagger and scans the tag message', (t) => {
  const s = sandbox(t);
  assert.equal(s.git('tag', '-a', 'v0', '-m', 'about acme').status, 0);
  assert.equal(s.git('tag', '-a', 'v1', '-m', 'about zorblax').status, 0);
  for (const [tag, status] of [['v0', 0], ['v1', 1]]) {
    const sha = s.git('rev-parse', tag).stdout.trim();
    const input = `refs/tags/${tag} ${sha} refs/tags/${tag} ${'0'.repeat(40)}\n`;
    const result = hook(s, 'push', { input });
    assert.equal(result.status, status);
    assert.doesNotMatch(result.stderr, /identity|zorblax/);
    if (status) assert.match(result.stderr, /denylist:0/);
  }
});

test('push peels nested annotated tags', (t) => {
  const s = sandbox(t);
  s.git('config', 'user.email', 'dev@corp.test'); // cairn-scan:allow-fixture
  assert.equal(s.git('tag', '-a', 'inner', '-m', 'inner').status, 0);
  s.git('config', 'user.email', 't@example.com');
  assert.equal(s.git('tag', '-a', 'outer', '-m', 'outer', 'inner').status, 0);
  const sha = s.git('rev-parse', 'outer').stdout.trim();
  const input = `refs/tags/outer ${sha} refs/tags/outer ${'0'.repeat(40)}\n`;
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /identity/);
  assert.doesNotMatch(result.stdout + result.stderr, /corp\.test/);
});

test('push scans the tag name embedded in the tag object', (t) => {
  const s = sandbox(t);
  const head = s.git('rev-parse', 'HEAD').stdout.trim();
  const object = `object ${head}\ntype commit\ntag zorblax\ntagger t <t@example.com> 0 +0000\n\nclean\n`;
  const sha = spawnSync('git', ['hash-object', '-t', 'tag', '-w', '--stdin'], { cwd: s.repo, env: s.env, input: object, encoding: 'utf8' }).stdout.trim();
  const input = `refs/tags/v9 ${sha} refs/tags/v9 ${'0'.repeat(40)}\n`;
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /denylist:0/);
});

test('push keeps object-like message lines and exempts only signature blocks from token rules', (t) => {
  const s = sandbox(t);
  const head = s.git('rev-parse', 'HEAD').stdout.trim();
  const tag = (message) => {
    const email = s.git('config', 'user.email').stdout.trim();
    const object = `object ${head}\ntype commit\ntag v9\ntagger t <${email}> 0 +0000\n\n${message}`;
    const sha = spawnSync('git', ['hash-object', '-t', 'tag', '-w', '--stdin'], { cwd: s.repo, env: s.env, input: object, encoding: 'utf8' }).stdout.trim();
    return hook(s, 'push', { input: `refs/tags/v9 ${sha} refs/tags/v9 ${'0'.repeat(40)}\n` });
  };
  const hex = '1a2b'.repeat(16); // cairn-scan:allow-fixture
  assert.match(tag(`release\nobject ${hex}\n`).stderr, /token/);
  const base64 = 'Zx9Q'.repeat(16); // cairn-scan:allow-fixture
  const signature = `-----BEGIN PGP SIGNATURE-----\n\n${base64}\n=ab12\n-----END PGP SIGNATURE-----\n`;
  assert.equal(tag(`release\n${signature}`).status, 0);
  assert.match(tag(`release\n${signature.replace('=ab12', 'zorblax')}`).stderr, /denylist:0/);
});

test('push finds deleted Unicode file names in history', (t) => {
  const s = sandbox(t);
  writeFileSync(join(s.repo, 'zörblax.md'), 'clean\n');
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'add').status, 0);
  s.git('rm', '-q', 'zörblax.md');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'remove').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /denylist:0/);
  assert.doesNotMatch(result.stdout + result.stderr, /zörblax/);
});

for (const kind of ['binary', 'textconv']) {
  test(`push scans raw ${kind} contents`, (t) => {
    const s = sandbox(t);
    if (kind === 'textconv') {
      const converter = join(s.dir, 'converter');
      writeFileSync(converter, "#!/bin/sh\nprintf 'clean\\n'\n");
      chmodSync(converter, 0o755);
      assert.equal(s.git('config', 'diff.mask.textconv', converter).status, 0);
      writeFileSync(join(s.repo, '.gitattributes'), 'payload.dat diff=mask\n');
    }
    writeFileSync(join(s.repo, 'payload.dat'), kind === 'binary' ? Buffer.from('\0zorblax\n') : 'zorblax\n');
    s.git('add', '-A');
    assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'payload').status, 0);
    const result = hook(s, 'push', { input: refInput(s) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /denylist:0/);
    assert.doesNotMatch(result.stdout + result.stderr, /zorblax/);
  });
}

for (const state of ['advertised', 'unavailable', 'unknown']) {
  test(`push ignores forged tracking refs when remote is ${state}`, (t) => {
    const s = sandbox(t);
    const bare = join(s.dir, 'remote.git');
    if (state !== 'unavailable') {
      const cloned = spawnSync('git', ['clone', '-q', '--bare', s.repo, bare], { env: s.env });
      assert.equal(cloned.status, 0);
      if (state === 'unknown') {
        const tree = s.git('rev-parse', 'HEAD^{tree}').stdout.trim();
        const extra = spawnSync('git', ['--git-dir', bare, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', tree, '-m', 'remote'], { env: s.env, encoding: 'utf8' });
        assert.equal(extra.status, 0, extra.stderr);
        assert.equal(spawnSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/other', extra.stdout.trim()], { env: s.env }).status, 0);
      }
    }
    s.git('remote', 'add', 'origin', bare);
    assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'zorblax').status, 0);
    assert.equal(s.git('update-ref', 'refs/remotes/origin/forged', 'HEAD').status, 0);
    const result = hook(s, 'push', { input: refInput(s) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /denylist:0/);
    assert.doesNotMatch(result.stdout + result.stderr, /zorblax|fatal:/);
  });
}

test('push excludes history actually advertised by the remote without tracking refs', (t) => {
  const s = sandbox(t);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'zorblax').status, 0);
  const bare = join(s.dir, 'remote.git');
  assert.equal(spawnSync('git', ['clone', '-q', '--bare', s.repo, bare], { env: s.env }).status, 0);
  s.git('remote', 'add', 'origin', bare);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'clean').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 0, result.stderr);
});

test('a branch update that merges history the remote already has scans only its own commits', (t) => {
  const { s, input } = mergedElsewhere(t);
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 0, result.stderr);
});

test('an update is scanned in full when the queried remote does not show the reported tip', (t) => {
  const { s, input } = mergedElsewhere(t);
  // The queried repository shows feature somewhere else than the tip git push reported (as after a URL rewrite).
  const bare = join(s.dir, 'remote.git');
  const moved = spawnSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/feature', 'refs/heads/main'],
    { env: s.env });
  assert.equal(moved.status, 0);
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /identity/);
});

// Builds a repo whose origin already advertises a commit by another identity, then adds a clean local commit.
function mergedElsewhere(t) {
  const s = sandbox(t);
  const base = s.git('rev-parse', 'HEAD').stdout.trim();
  s.env.GIT_AUTHOR_EMAIL = 'other@example.com'; // cairn-scan:allow-fixture
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'merged elsewhere').status, 0);
  delete s.env.GIT_AUTHOR_EMAIL;
  const bare = join(s.dir, 'remote.git');
  assert.equal(spawnSync('git', ['clone', '-q', '--bare', s.repo, bare], { env: s.env }).status, 0);
  // The remote's feature branch is still at base; main already carries the other identity's commit.
  const feature = spawnSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/feature', base], { env: s.env });
  assert.equal(feature.status, 0);
  s.git('remote', 'add', 'origin', bare);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'mine').status, 0);
  return { s, input: refInput(s, 'refs/heads/feature').replace(/0{40}\n$/, `${base}\n`) };
}

test('exclusions come from the push destination, not the fetch remote', (t) => {
  const { s, input } = mergedElsewhere(t);
  const target = join(s.dir, 'push-target.git');
  assert.equal(spawnSync('git', ['init', '-q', '--bare', target], { env: s.env }).status, 0);
  const result = spawnSync(process.execPath, [join(s.repo, 'security', 'hook.mjs'), 'push', target],
    { cwd: s.repo, env: s.env, input, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /identity/);
});

test('grafts make the push hook refuse', (t) => {
  const { s, input } = mergedElsewhere(t);
  writeFileSync(join(s.repo, '.git', 'info', 'grafts'), `${s.git('rev-parse', 'HEAD').stdout.trim()}\n`);
  const result = hook(s, 'push', { input });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /grafts or shallow history/);
});

test('an advertised commit missing locally does not drop the other exclusions', (t) => {
  const s = sandbox(t);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'zorblax').status, 0);
  const bare = join(s.dir, 'remote.git');
  assert.equal(spawnSync('git', ['clone', '-q', '--bare', s.repo, bare], { env: s.env }).status, 0);
  const tree = s.git('rev-parse', 'HEAD^{tree}').stdout.trim();
  const extra = spawnSync('git', ['--git-dir', bare, '-c', 'user.name=t', '-c', 'user.email=t@example.com',
    'commit-tree', tree, '-m', 'remote'], { env: s.env, encoding: 'utf8' });
  assert.equal(extra.status, 0, extra.stderr);
  const ref = spawnSync('git', ['--git-dir', bare, 'update-ref', 'refs/pull/1/head', extra.stdout.trim()],
    { env: s.env });
  assert.equal(ref.status, 0);
  s.git('remote', 'add', 'origin', bare);
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'clean').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 0, result.stderr);
});

for (const role of ['author', 'committer']) {
  for (const email of ['other@example.com', '']) {
    test(`push rejects ${email ? 'unapproved' : 'empty'} ${role} identities throughout the range`, (t) => {
      const s = sandbox(t);
      const base = s.git('rev-parse', 'HEAD').stdout.trim();
      const key = `GIT_${role.toUpperCase()}_EMAIL`;
      s.env[key] = email;
      assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'earlier').status, 0);
      delete s.env[key];
      assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'latest').status, 0);
      for (const remoteSha of ['0'.repeat(40), base]) {
        const input = refInput(s).replace(/0{40}\n$/, `${remoteSha}\n`);
        const result = hook(s, 'push', { input });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /identity/);
        assert.doesNotMatch(result.stdout + result.stderr, /other@example\.com/); // cairn-scan:allow-fixture
      }
    });
  }
}

test('push finds historical content hidden by a blob replacement', (t) => {
  const s = sandbox(t);
  writeFileSync(join(s.repo, 'payload.txt'), 'zorblax\n');
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'payload').status, 0);
  const original = s.git('rev-parse', 'HEAD:payload.txt').stdout.trim();
  writeFileSync(join(s.repo, 'payload.txt'), 'clean\n');
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'clean').status, 0);
  assert.equal(s.git('replace', original, 'HEAD:payload.txt').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /denylist:0/);
  assert.doesNotMatch(result.stdout + result.stderr, /zorblax/);
});

test('push honours the fixture marker only in test/ files, not in forged message diffs', (t) => {
  const marked = `${['ali', 'corp.test'].join('@')} // ${['cairn-scan', 'allow-fixture'].join(':')}\n`;
  const s = sandbox(t);
  mkdirSync(join(s.repo, 'test'));
  writeFileSync(join(s.repo, 'test', 'a.mjs'), marked);
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'fixture').status, 0);
  assert.equal(hook(s, 'push', { input: refInput(s) }).status, 0);
  const forged = ['subject', '', 'diff --git a/test/f b/test/f', '--- /dev/null', '+++ b/test/f', '@@ -0,0 +1 @@', `+${marked}`].join('\n');
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', forged).status, 0);
  assert.equal(hook(s, 'push', { input: refInput(s) }).status, 1);
  writeFileSync(join(s.repo, 'b.mjs'), marked);
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'outside').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /email/);
});

test('push skips reviewed binaries but still reads the next commit message', (t) => {
  const s = sandbox(t);
  // The bytes of a reviewed font can spell an address at random; it is on security/binary-allowlist.txt.
  const font = 'src/styles/fonts/inter-latin-wght-normal.woff2';
  mkdirSync(join(s.repo, 'src/styles/fonts'), { recursive: true });
  writeFileSync(join(s.repo, font), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(' ali@corp.test '), Buffer.from([0])])); // cairn-scan:allow-fixture
  s.git('add', '-A');
  assert.equal(s.git('commit', '-q', '--no-verify', '-m', 'font').status, 0);
  assert.equal(hook(s, 'push', { input: refInput(s) }).status, 0, 'allowlisted binary passes');
  assert.equal(s.git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'about zorblax').status, 0);
  const result = hook(s, 'push', { input: refInput(s) });
  assert.equal(result.status, 1, 'the message after a binary section is still scanned');
  assert.doesNotMatch(result.stdout + result.stderr, /zorblax/);
});
