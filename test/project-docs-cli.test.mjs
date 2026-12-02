import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { initDataDir } from '../core/roots.mjs';
import { clearDocCaches } from '../core/project-docs.mjs';
import { tempDir, fixedClock } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

// A data folder with a project whose "Docs:" line points into a vault, a repository clone and a missing source.
function setup(t) {
  clearDocCaches();
  const data = tempDir(t);
  const home = tempDir(t);
  const vault = tempDir(t);
  const repo = tempDir(t);
  const outside = tempDir(t);
  const clock = fixedClock('2026-11-12T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  const configPath = join(data, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  writeFileSync(configPath, JSON.stringify({ ...config, documents: {
    vaults: { Atlas: vault, Gone: join(data, 'no-such-folder') }, repos: { 'acme-labs/orbit': repo } } }, null, 2));
  const write = (base, path, text) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  write(vault, 'projects/orbit.md', '---\ntags: [space]\n---\n# Orbit overview\n\nIntro.\n\n## Goals\n\nShip.\n');
  write(repo, 'README.md', '# Orbit\n\nThe readme.\n');
  write(repo, 'docs/decisions/README.md', '# Decision records\n');
  write(repo, 'docs/decisions/0001-start.md', '# ADR-0001 Start\n\nWe start.\n');
  write(repo, 'docs/decisions/notes.txt', 'not markdown');
  write(outside, 'secret.md', '# Secret\n');
  symlinkSync(join(outside, 'secret.md'), join(repo, 'docs/linked.md'));
  write(data, 'projects/orbit.md', '---\nid: p-000001\ntitle: Orbit\n---\nOrbit keeps the launch notes.\n\n'
    + 'Docs: [Overview](obsidian://open?vault=Atlas&file=projects%2Forbit) · '
    + '[README](https://github.com/acme-labs/orbit/blob/main/README.md) · '
    + '[Decisions](https://github.com/acme-labs/orbit/tree/main/docs/decisions) · '
    + '[Old wiki](obsidian://open?vault=Gone&file=orbit)\n\n- [Status page](https://status.example.com/orbit)\n');
  const run = (args) => runCli([...args, '--data', data], { home, clock });
  return { run, repo, vault };
}

test('project docs lists the tree with addresses, local files and unavailable links', async (t) => {
  const { run, repo, vault } = setup(t);
  const result = await run(['project', 'docs', 'Orbit', '--json']);
  assert.equal(result.code, 0, result.stdout);
  const { data } = result.json;
  assert.deepEqual(data.project, { id: 'p-000001', title: 'Orbit' });
  assert.deepEqual(data.items.map(({ type, label, path }) => [type, label, path ?? null]), [
    ['doc', 'Overview', 'vault-atlas/projects/orbit.md'],
    ['doc', 'README', 'repo-orbit/README.md'],
    ['group', 'Decisions', 'repo-orbit/docs/decisions'],
    ['unavailable', 'Old wiki', null],
  ]);
  assert.equal(data.items[0].file, join(vault, 'projects/orbit.md'));
  assert.equal(data.items[1].file, join(repo, 'README.md'));
  assert.deepEqual(data.items[2].children.map(({ label, path }) => [label, path]), [
    ['Decision records', 'repo-orbit/docs/decisions/README.md'],
    ['ADR-0001 Start', 'repo-orbit/docs/decisions/0001-start.md'],
  ]);
  assert.equal(data.items[3].reason, 'source_missing');
  assert.equal(data.items[3].href, 'obsidian://open?vault=Gone&file=orbit');
  assert.deepEqual(data.links, [{ label: 'Status page', href: 'https://status.example.com/orbit' }]);
  assert.deepEqual(data.sources.map(({ key, available }) => [key, available]),
    [['vault-atlas', true], ['vault-gone', false], ['repo-orbit', true]]);

  const compact = await run(['project', 'docs', 'p-000001', '--compact', '--json']);
  assert.deepEqual(compact.json.data.items.slice(0, 3), ['doc\tvault-atlas/projects/orbit.md\tOverview',
    'doc\trepo-orbit/README.md\tREADME', 'group\trepo-orbit/docs/decisions\tDecisions']);
  const text = await run(['project', 'docs', 'Orbit']);
  assert.match(text.stdout, /^ {2}ADR-0001 Start\trepo-orbit\/docs\/decisions\/0001-start\.md$/mu);
});

test('project doc reads a document by address or by the project link, body only', async (t) => {
  const { run } = setup(t);
  const byPath = await run(['project', 'doc', 'Orbit', 'vault-atlas/projects/orbit.md', '--json']);
  assert.equal(byPath.code, 0, byPath.stdout);
  const doc = byPath.json.data;
  assert.equal(doc.kind, 'doc');
  assert.equal(doc.title, 'Orbit overview');
  assert.deepEqual(doc.frontmatter, { tags: ['space'] });
  assert.match(doc.body, /## Goals/u);
  assert.doesNotMatch(doc.body, /# Orbit overview|tags:/u);
  assert.equal(doc.original, 'obsidian://open?vault=Atlas&file=projects%2Forbit');

  const byLink = await run(['project', 'doc', 'Orbit', 'https://github.com/acme-labs/orbit/blob/main/README.md',
    '--json']);
  assert.equal(byLink.json.data.path, 'repo-orbit/README.md');
  assert.match(byLink.json.data.body, /The readme/u);

  const folder = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/decisions', '--json']);
  assert.equal(folder.json.data.kind, 'folder');
  assert.equal(folder.json.data.items.length, 2);

  const limited = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/decisions/0001-start.md', '--json',
    '--max-bytes', '4']);
  assert.equal(limited.json.data.body.length <= 4, true);
  assert.deepEqual(limited.json.warnings, ['truncated']);

  const text = await run(['project', 'doc', 'Orbit', 'repo-orbit/README.md']);
  assert.match(text.stdout, /^Orbit\nrepo-orbit\/README\.md\t/u);
});

test('project doc refuses paths outside the sources, other files and missing sources', async (t) => {
  const { run } = setup(t);
  for (const target of ['repo-orbit/../secret.md', 'repo-orbit/docs/linked.md', 'repo-orbit/docs/decisions/notes.txt',
    'repo-orbit/.git/config.md', 'repo-nope/README.md', 'vault-gone/orbit.md',
    'https://github.com/someone/else/blob/main/README.md', 'obsidian://open?vault=Gone&file=orbit']) {
    const result = await run(['project', 'doc', 'Orbit', target, '--json']);
    assert.equal(result.code, 3, `${target}: ${result.stdout}`);
    assert.equal(result.json.error.code, 'not_found', target);
  }
  const unknown = await run(['project', 'docs', 'Nobody', '--json']);
  assert.equal(unknown.code, 3);
});
