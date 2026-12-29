import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { initDataDir } from '../core/roots.mjs';
import { clearDocCaches } from '../core/project-docs.mjs';
import { tempDir, fixedClock } from './support/env.mjs';
import { PLAN, bigPlan } from './support/topics-fixture.mjs';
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
  write(vault, 'projects/orbit.md', '---\ntags: [space]\nreviewed: !!timestamp 2026-11-12\n---\n# Orbit overview\n\n'
    + 'Intro.\n\n## Goals\n\nShip.\n');
  write(repo, 'README.md', '# Orbit\n\nThe readme.\n');
  write(repo, 'docs/decisions/README.md', '# Decision records\n');
  write(repo, 'docs/decisions/0001-start.md', '# ADR-0001 Start\n\nWe start.\n');
  write(repo, 'docs/decisions/notes.txt', 'not markdown');
  write(repo, 'docs/turkish.md', '# Notes\n\nçğüşöı tail\n');
  write(repo, '.git/config.md', '# Git internals\n');
  write(repo, 'notes.md/inside.md', '# A folder named like a file\n');
  write(outside, 'secret.md', '# Secret\n');
  write(data, 'projects/orbit.md', '---\nid: p-000001\ntitle: Orbit\n---\nOrbit keeps the launch notes.\n\n'
    + 'Docs: [Overview](obsidian://open?vault=Atlas&file=projects%2Forbit) · '
    + '[README](https://github.com/acme-labs/orbit/blob/main/README.md) · '
    + '[Decisions](https://github.com/acme-labs/orbit/tree/main/docs/decisions) · '
    + '[Old wiki](obsidian://open?vault=Gone&file=orbit)\n\n- [Status page](https://status.example.com/orbit)\n');
  const run = (args) => runCli([...args, '--data', data], { home, clock });
  return { run, repo, vault, outside, write };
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
  assert.ok(!('outline' in doc));
  assert.equal(doc.kind, 'doc');
  assert.equal(doc.title, 'Orbit overview');
  assert.deepEqual(doc.frontmatter, { tags: ['space'], reviewed: '2026-11-12T00:00:00.000Z' });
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

  // Bodies are cut on UTF-8 bytes without splitting a character: "\nçğ" is 5 bytes, the next "ü" would make 7.
  const limited = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/turkish.md', '--json', '--max-bytes', '6']);
  assert.equal(limited.json.data.body, '\nçğ');
  assert.equal(Buffer.byteLength(limited.json.data.body), 5);
  assert.deepEqual(limited.json.warnings, ['truncated']);

  const compact = await run(['project', 'doc', 'Orbit', 'repo-orbit/README.md', '--compact', '--json']);
  assert.deepEqual(compact.json.data.items, ['doc\trepo-orbit/README.md\tOrbit']);

  const text = await run(['project', 'doc', 'Orbit', 'repo-orbit/README.md']);
  assert.match(text.stdout, /^Orbit\nrepo-orbit\/README\.md\t/u);
});

test('project doc lists sections and reads one by anchor or unique heading', async (t) => {
  const { run, vault, write } = setup(t);
  write(vault, 'plans/launch.md', PLAN);
  const doc = ['project', 'doc', 'Orbit', 'vault-atlas/plans/launch.md'];
  const outline = await run([...doc, '--outline', '--json']);
  assert.equal(outline.code, 0, outline.stdout);
  assert.deepEqual(outline.json.data.sections.map((s) => s.anchor), ['intro', 'sec-rules', 'sec-launch',
    'sec-ground-team', 'sec-parts', 'sec-ground-team-2', 'sec-archive']);
  assert.deepEqual(Object.keys(outline.json.data.sections[2]),
    ['anchor', 'heading', 'level', 'bytes', 'open', 'closed', 'moved']);
  const compact = await run([...doc, '--outline', '--compact', '--json']);
  assert.equal(compact.json.data.items[1], 'sec-rules\t0\t0\t0\t25\tRules');
  for (const name of ['sec-rules', '#sec-rules', 'rules']) {
    const one = await run([...doc, '--section', name, '--json']);
    assert.equal(one.json.data.body, '## Rules\n\nKeep it short.\n');
  }
  const twice = await run([...doc, '--section', 'Ground team', '--json']);
  assert.equal(twice.code, 3);
  assert.match(twice.json.error.hint, /sec-ground-team, sec-ground-team-2/u);
  assert.equal((await run([...doc, '--section', 'x', '--outline', '--json'])).code, 2);
  assert.equal((await run(['project', 'doc', 'Orbit', 'vault-atlas/plans', '--outline', '--json'])).code, 2);
});

test('project doc selects sections before truncation and includes an outline for cut documents', async (t) => {
  const { run, vault, write } = setup(t);
  write(vault, 'plans/big.md', bigPlan());
  const doc = ['project', 'doc', 'Orbit', 'vault-atlas/plans/big.md'];
  const last = await run([...doc, '--section', 'sec-topic-20', '--json']);
  assert.match(last.json.data.body, /^## Topic 20\n/u);
  assert.deepEqual(last.json.warnings, []);
  const cut = await run([...doc, '--json']);
  assert.ok(cut.json.warnings.includes('truncated'));
  assert.equal(cut.json.data.outline.length, 20);
  const short = await run([...doc, '--section', 'sec-topic-20', '--max-bytes', '5', '--json']);
  assert.equal(short.json.data.body, '## To');
  assert.deepEqual(short.json.warnings, ['truncated']);
});

test('project doc cleans headings and resolves local wiki anchors only in vaults', async (t) => {
  const { run, vault, repo, write } = setup(t);
  for (const [root, key, anchor] of [[vault, 'vault-atlas', 'sec-rules'], [repo, 'repo-orbit', 'sec-untitled']]) {
    write(root, 'links.md', '## [[#Rules]]\n\n## Road\u200Bmap\n');
    const result = await run(['project', 'doc', 'Orbit', key + '/links.md', '--outline', '--json']);
    assert.equal(result.json.data.sections[0].anchor, anchor);
    assert.equal(result.json.data.sections[1].heading, 'Roadmap');
  }
});

test('project doc refuses paths outside the sources, other files and missing sources', async (t) => {
  const { run, outside } = setup(t);
  for (const target of [`repo-orbit/../${basename(outside)}/secret.md`, 'repo-orbit/docs/decisions/notes.txt',
    'repo-orbit/.git/config.md', 'repo-nope/README.md', 'vault-gone/orbit.md', `repo-orbit/${'x'.repeat(256)}.md`,
    'https://github.com/someone/else/blob/main/README.md', 'obsidian://open?vault=Gone&file=orbit',
    'https://github.com/acme-labs/orbit/tree/main/README.md',
    'https://github.com/acme-labs/orbit/blob/main/notes.md']) {
    const result = await run(['project', 'doc', 'Orbit', target, '--json']);
    assert.equal(result.code, 3, `${target}: ${result.stdout}`);
    assert.equal(result.json.error.code, 'not_found', target);
  }
  const unknown = await run(['project', 'docs', 'Nobody', '--json']);
  assert.equal(unknown.code, 3);

  for (const [url, expected] of [
    ['https://example.com/docs/missing.md?X-Amz-Signature=secret123#L10',
      'https://example.com/docs/missing.md'],
    ['https://github.com/acme-labs/orbit/blob/main/missing.md?token=secret123#sec',
      'https://github.com/acme-labs/orbit/blob/main/missing.md'],
    ['obsidian://open?vault=Gone&file=orbit&token=secret123#sec',
      'obsidian://open'],
  ]) {
    const human = await run(['project', 'doc', 'Orbit', url]);
    assert.equal(human.code, 3);
    assert.equal(human.stdout, '');
    assert.ok(!human.stderr.includes('top-secret-pw'), human.stderr);
    assert.ok(!human.stderr.includes('secret123'), human.stderr);
    assert.ok(!human.stderr.includes('?'), human.stderr);
    assert.ok(!human.stderr.includes('#'), human.stderr);
    assert.ok(human.stderr.includes(`hint: Could not find "${expected}".`), human.stderr);
  }

  // Stray spaces do not let a link's query or fragment through.
  const spaced = await run(['project', 'doc', 'Orbit', '  https://example.com/a.md?token=secret123#sec ']);
  assert.equal(spaced.code, 3);
  assert.ok(!spaced.stderr.includes('secret123'), spaced.stderr);
  assert.ok(!spaced.stderr.includes('#sec'), spaced.stderr);

  const missingPath = await run(['project', 'doc', 'Orbit', 'repo-nope/README.md']);
  assert.equal(missingPath.code, 3);
  assert.ok(missingPath.stderr.includes('hint: Could not find "repo-nope/README.md".'), missingPath.stderr);
});

test('project doc refuses a symlinked document', async (t) => {
  const { run, repo, outside } = setup(t);
  try {
    symlinkSync(join(outside, 'secret.md'), join(repo, 'docs/linked.md'));
  } catch {
    t.skip('symlinks are not available here');
    return;
  }
  const result = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/linked.md', '--json']);
  assert.equal(result.code, 3, result.stdout);
});

test('folder listings warn when truncated and paths warn when a hidden character was removed', async (t) => {
  const { run, repo, write } = setup(t);
  for (let n = 0; n <= 300; n++) write(repo, `many/${String(n).padStart(3, '0')}.md`, `# Page ${n}\n`);
  const many = await run(['project', 'doc', 'Orbit', 'repo-orbit/many', '--json']);
  assert.equal(many.json.data.items.length, 300);
  assert.equal(many.json.data.truncated, true);
  assert.deepEqual(many.json.warnings, ['truncated']);

  write(repo, 'docs/decisions/Road\u200Bmap.md', '# Roadmap\n');
  const listed = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/decisions', '--json']);
  assert.ok(listed.json.warnings.includes('hidden_in_path'), listed.stdout);
  const raw = await run(['project', 'doc', 'Orbit', 'repo-orbit/docs/decisions', '--json', '--raw']);
  assert.ok(raw.json.data.items.some((item) => item.path === 'repo-orbit/docs/decisions/Road\u200Bmap.md'));
  assert.deepEqual(raw.json.warnings, []);
});

test('search finds project documents with their project, path and local file', async (t) => {
  const { run, repo } = setup(t);
  const all = await run(['search', 'start', '--json']);
  assert.equal(all.code, 0, all.stdout);
  const doc = all.json.data.items.find((item) => item.type === 'doc');
  assert.deepEqual(doc, { id: null, type: 'doc', ref: null, path: 'repo-orbit/docs/decisions/0001-start.md',
    revision: null, meta: { project: 'p-000001', source: 'repo-orbit', updated: doc.meta.updated },
    content: { title: 'ADR-0001 Start', snippet: 'We start.' },
    file: join(repo, 'docs/decisions/0001-start.md') });
  // The path opens the document.
  const opened = await run(['project', 'doc', doc.meta.project, doc.path, '--json']);
  assert.equal(opened.code, 0, opened.stdout);
  assert.equal(opened.json.data.title, 'ADR-0001 Start');

  // Pages come first, documents after; --type doc keeps only documents, other types none.
  const mixed = await run(['search', 'orbit', '--json']);
  const types = mixed.json.data.items.map((item) => item.type);
  assert.equal(types[0], 'project');
  assert.deepEqual(mixed.json.data.items.filter((item) => item.type === 'doc').map((item) => item.path).sort(),
    ['repo-orbit/README.md', 'vault-atlas/projects/orbit.md']);
  assert.ok(types.indexOf('doc') > types.lastIndexOf('project'));
  const docs = await run(['search', 'orbit', '--type', 'doc', '--json']);
  assert.ok(docs.json.data.items.length === 2 && docs.json.data.items.every((item) => item.type === 'doc'));
  const projects = await run(['search', 'orbit', '--type', 'project', '--json']);
  assert.deepEqual(projects.json.data.items.map((item) => item.type), ['project']);
  const raw = await run(['search', 'start', '--type', 'raw', '--json']);
  assert.deepEqual(raw.json.data.items, []);

  const compact = await run(['search', 'start', '--type', 'doc', '--compact', '--json']);
  assert.deepEqual(compact.json.data.items,
    ['doc\tp-000001\trepo-orbit/docs/decisions/0001-start.md\tADR-0001 Start']);
  const text = await run(['search', 'start', '--type', 'doc']);
  assert.equal(text.stdout.trim(), 'ADR-0001 Start\tp-000001\trepo-orbit/docs/decisions/0001-start.md');
  const short = await run(['search', 'start', '--type', 'doc', '--max-bytes', '3', '--json']);
  assert.equal(short.json.data.items[0].content.snippet, 'We ');
  assert.ok(short.json.warnings.includes('truncated'));
  // A word prefix finds pages and documents alike.
  const prefix = await run(['search', 'orbi', '--json']);
  assert.deepEqual([...new Set(prefix.json.data.items.map((item) => item.type))], ['project', 'doc']);
  const bad = await run(['search', 'start', '--type', 'docs', '--json']);
  assert.equal(bad.json.error.code, 'validation');
});

test('search folds Turkish letters in project documents', async (t) => {
  const { run, repo, write } = setup(t);
  write(repo, 'docs/decisions/0002-gecis.md', '# Geçiş\n\nŞubat ayında GÜNCELLEME yapılır.\n');
  const result = await run(['search', 'subat guncelleme', '--type', 'doc', '--json']);
  assert.deepEqual(result.json.data.items.map((item) => [item.path, item.content.snippet]),
    [['repo-orbit/docs/decisions/0002-gecis.md', 'Şubat ayında GÜNCELLEME yapılır.']]);
});

test('section hints accept a leading hash and rank misspellings by distance', async (t) => {
  const { run, vault, write } = setup(t);
  write(vault, 'plan.md', PLAN);
  const section = (name) => run(['project', 'doc', 'Orbit', 'vault-atlas/plan.md', '--json', '--section', name]);
  for (const name of ['#sec-archvie', 'Archvie', '#arch']) {
    assert.equal((await section(name)).json.error.hint.split(', ')[0], 'sec-archive');
  }
  assert.equal((await section('#Archive')).json.data.section.anchor, 'sec-archive');
});

test('section boundaries use original lines after a multiline vault comment', async (t) => {
  const { run, vault, write } = setup(t);
  write(vault, 'plan.md', '%%\n## Hidden\n%%\n\n## Plan\nDetails\n### Next\nLater');
  const result = await run(['project', 'doc', 'Orbit', 'vault-atlas/plan.md', '--section', 'sec-plan', '--json']);
  assert.equal(result.json.data.body, '## Plan\nDetails');
});

test('a cut read includes only the first 100 sections and skips outlines above 1 MB', async (t) => {
  const { run, vault, write } = setup(t);
  const headings = Array.from({ length: 101 }, (_, i) => `## Part ${i}\n`).join('');
  for (const size of [1024 * 1024, 1024 * 1024 + 1]) {
    const path = `plan-${size}.md`;
    write(vault, path, headings + 'ü'.repeat(500000) + 'a'.repeat(size - headings.length - 1000000));
    const cut = await run(['project', 'doc', 'Orbit', 'vault-atlas/' + path, '--max-bytes', '5', '--json']);
    assert.ok(cut.json.warnings.includes('truncated'));
    if (size > 1024 * 1024) assert.ok(!('outline' in cut.json.data));
    else {
      assert.equal(cut.json.data.outline.length, 100);
      assert.equal(cut.json.data.outline.at(-1).anchor, 'sec-part-99');
    }
  }
});
