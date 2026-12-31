import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadConfig } from '../core/config.mjs';
import { openContext } from '../core/context.mjs';
import { documentRoots } from '../core/documents.mjs';
import { CairnError } from '../core/errors.mjs';
import {
  encodePath, locateLink, markCurrent, projectDocTree, readDoc, wikiResolutions,
} from '../core/project-docs.mjs';
import { initDataDir } from '../core/roots.mjs';
import { createRead } from '../server/read.mjs';
import { withoutDocLines } from '../core/project-summary.mjs';
import { createRenderPool } from '../server/render-pool.mjs';
import { fixedClock, tempDir } from './support/env.mjs';

const projectId = 'p-000001';
const docsBase = '/projects/p-000001/docs';
const github = 'https://github.com/acme-labs/orbit';
const vaultHref = (file) => `obsidian://open?${new URLSearchParams({ vault: 'Atlas', file })}`;

function put(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function fixture(t) {
  const root = tempDir(t);
  const data = join(root, 'data'), vault = join(root, 'vault'), repo = join(root, 'repo');
  for (const folder of [data, vault, repo]) mkdirSync(folder);
  const documents = { vaults: { Atlas: '../vault', Remote: '../missing' }, repos: { 'acme-labs/orbit': '../repo' } };
  return { data, vault, repo, documents, roots: documentRoots({ root: data, config: { documents } }) };
}

test('locateLink recognizes configured vault notes and GitHub Markdown files and folders', (t) => {
  const { roots } = fixture(t);
  const [vault, , repo] = roots;
  for (const [href, expected] of [
    [vaultHref('Field Notes/Plan'), { root: vault, rel: 'Field Notes/Plan.md', folder: false }],
    [vaultHref('Plan.md'), { root: vault, rel: 'Plan.md', folder: false }],
    [vaultHref('/Plan'), { root: vault, rel: 'Plan.md', folder: false }],
    [vaultHref('/guides//'), { root: vault, rel: 'guides', folder: true }],
    [vaultHref('/'), { root: vault, rel: '', folder: true }],
    [vaultHref(''), { root: vault, rel: '', folder: true }],
    ['obsidian://open?vault=Unknown&file=Plan', null],
    ['https://github.com/ACME-LABS/ORBIT/blob/main/Field%20Notes/Plan.md',
      { root: repo, rel: 'Field Notes/Plan.md', folder: false }],
    [`${github}/blob/main/logo.png`, null],
    [`${github}/tree/main/guides`, { root: repo, rel: 'guides', folder: true }],
    [github, { root: repo, rel: '', folder: true }],
    ['https://example.com/acme-labs/orbit/blob/main/Plan.md', null],
  ]) {
    assert.deepEqual(locateLink(href, roots), expected, href);
  }
});

test('GitHub refs use the first local path match, fall back to a single segment and keep the section', (t) => {
  const { roots, repo } = fixture(t);
  const href = `${github}/blob/feature/docs/README.md#First%20Step`;
  const links = [{ href, label: 'First step' }];
  assert.equal(locateLink(href, roots).rel, 'docs/README.md');
  put(repo, 'README.md', '## First step');
  assert.equal(locateLink(href, roots).rel, 'README.md');
  const { items } = projectDocTree(projectId, links, roots);
  assert.equal(items[0].href, `${docsBase}/repo-orbit/README.md#sec-first-step`);
  put(repo, 'docs/README.md', '');
  assert.equal(locateLink(href, roots).rel, 'docs/README.md');
  assert.equal(locateLink(`${github}/tree/feature/docs/docs`, roots).rel, 'docs');
});

test('projectDocTree groups Markdown, preserves unrelated links and reports unavailable documents', (t) => {
  const { roots, vault, repo } = fixture(t);
  put(vault, 'Field Notes.md', '# Notes');
  for (const path of [
    'guides/README.md', 'guides/Part 10.md', 'guides/Part 2.md', 'guides/setup/First.md',
    'guides/.hidden/Secret.md', 'guides/node_modules/Package.md', 'guides/illustration.png',
  ]) {
    put(repo, path, path === 'guides/README.md' ? '# Start here' : '');
  }
  const note = { label: 'Field notes', href: vaultHref('Field Notes') };
  const guides = { label: 'Guides', href: `${github}/tree/main/guides` };
  const missingSource = { label: 'Remote plan', href: 'obsidian://open?vault=Remote&file=Plan' };
  const missingFile = { label: 'Draft', href: `${github}/blob/main/Draft.md` };
  const unrelated = { label: 'Status', href: 'https://example.com/status' };

  const { items, links, truncated } = projectDocTree(projectId,
    [note, guides, missingSource, missingFile, unrelated], roots);
  assert.deepEqual(links, [unrelated]);
  assert.equal(truncated, false);
  assert.equal(items.length, 4);
  assert.deepEqual(items[0], { type: 'doc', label: 'Field notes', key: 'vault-atlas', rel: 'Field Notes.md',
    href: `${docsBase}/vault-atlas/Field%20Notes.md` });
  assert.deepEqual(items[1], { type: 'group', label: 'Guides', key: 'repo-orbit', rel: 'guides',
    href: `${docsBase}/repo-orbit/guides`, children: [
      { type: 'doc', label: 'Start here', key: 'repo-orbit', rel: 'guides/README.md',
        href: `${docsBase}/repo-orbit/guides/README.md` },
      { type: 'group', label: 'setup', key: 'repo-orbit', rel: 'guides/setup',
        href: `${docsBase}/repo-orbit/guides/setup`, children: [
          { type: 'doc', label: 'First', key: 'repo-orbit', rel: 'guides/setup/First.md',
            href: `${docsBase}/repo-orbit/guides/setup/First.md` },
        ] },
      { type: 'doc', label: 'Part 2', key: 'repo-orbit', rel: 'guides/Part 2.md',
        href: `${docsBase}/repo-orbit/guides/Part%202.md` },
      { type: 'doc', label: 'Part 10', key: 'repo-orbit', rel: 'guides/Part 10.md',
        href: `${docsBase}/repo-orbit/guides/Part%2010.md` },
    ] });
  assert.deepEqual(items.slice(2), [
    { ...missingSource, type: 'unavailable', reason: 'source_missing' },
    { ...missingFile, type: 'unavailable', reason: 'file_missing' },
  ]);

  assert.equal(markCurrent(items, 'repo-orbit', 'guides/setup/First.md'), true);
  assert.equal(items[1].open, true);
  const [readme, setup] = items[1].children;
  assert.equal(setup.open, true);
  assert.equal(setup.children[0].current, true);
  assert.equal(readme.current, undefined);
  assert.equal(items[0].current, undefined);
});

test('projectDocTree includes the fourth folder level but truncates deeper folders', (t) => {
  const { roots, repo } = fixture(t);
  put(repo, 'one/two/three/Last.md', '');
  put(repo, 'one/two/three/four/Hidden by depth.md', '');
  const { items: [root], truncated } = projectDocTree(projectId, [{ label: 'Repo', href: github }], roots);
  assert.equal(truncated, true);
  const one = root.children[0], two = one.children[0], three = two.children[0];
  assert.deepEqual([one.label, two.label, three.label], ['one', 'two', 'three']);
  assert.deepEqual(three.children.map(({ rel }) => rel), ['one/two/three/Last.md']);
});

test('folder listings put README ahead of index and sort numbered documents numerically', (t) => {
  const { roots, repo } = fixture(t);
  for (const name of ['index.md', 'README.md', 'Part 10.md', 'Part 2.md']) put(repo, name, '');
  assert.deepEqual(readDoc(projectId, roots[2], '').items.map(({ rel }) => rel),
    ['README.md', 'index.md', 'Part 2.md', 'Part 10.md']);
});

test('projectDocTree truncates after 300 Markdown files in a folder', (t) => {
  const { roots, repo } = fixture(t);
  const links = [{ label: 'Repo', href: github }];
  for (let index = 1; index <= 300; index++) put(repo, `Part ${index}.md`, '');
  put(repo, 'zz.png', '');
  assert.equal(projectDocTree(projectId, links, roots).truncated, false);
  put(repo, 'Part 301.md', '');
  const { items: [group], truncated } = projectDocTree(projectId, links, roots);
  assert.equal(truncated, true);
  assert.equal(group.children.length, 300);
  assert.equal(group.children.at(-1).rel, 'Part 300.md');
  put(repo, 'appendix/Extra.md', '');
  const appendix = { label: 'Appendix', href: `${github}/tree/main/appendix` };
  const capped = projectDocTree(projectId, [...links, appendix], roots);
  assert.equal(capped.truncated, true);
  assert.deepEqual(capped.items[1].children, []);
  assert.equal(capped.items[1].href, `${docsBase}/repo-orbit/appendix`);
});

test('vault wiki matching uses NFC while links keep the stored path spelling', (t) => {
  const { vault, roots: [root] } = fixture(t);
  put(vault, 'Cafe\u0301/De\u0301part.md', '');
  const [dir] = readdirSync(vault);
  const [file] = readdirSync(join(vault, dir));
  const encoded = `${encodeURIComponent(dir)}/${encodeURIComponent(file)}`;
  assert.deepEqual(wikiResolutions(projectId, root, '[[Café/Départ]] [[De\u0301part]]'), [
    ['["Café/Départ",""]', { type: 'href', href: `${docsBase}/vault-atlas/${encoded}` }],
    ['["Départ",""]', { type: 'href', href: `${docsBase}/vault-atlas/${encoded}` }],
  ]);
});

test('document URLs encode reserved characters within each path segment', () => {
  assert.equal(encodePath('R&D/C#?/100%.md'), 'R%26D/C%23%3F/100%25.md');
});

test('document trees skip symlinks and readDoc rejects symlinked files and directories', (t) => {
  if (process.platform === 'win32') {
    t.skip('Symlinks may require elevated privileges on Windows.');
    return;
  }
  const { roots, repo } = fixture(t);
  const target = put(repo, 'real/Plan.md', '# Plan');
  symlinkSync(target, join(repo, 'Alias.md'));
  symlinkSync(dirname(target), join(repo, 'alias'), 'dir');
  const { items: [group] } = projectDocTree(projectId, [{ label: 'Repo', href: github }], roots);
  assert.deepEqual(group.children.map(({ rel }) => rel), ['real']);

  for (const rel of ['Alias.md', 'alias', 'alias/Plan.md']) {
    assert.throws(() => readDoc(projectId, roots[2], rel), { name: CairnError.name, code: 'not_found' }, rel);
  }
});

test('readDoc chooses heading, frontmatter and filename titles in order and can list a folder', (t) => {
  const { roots: [root], vault } = fixture(t);
  put(vault, 'guides/Plan.md', '---\ntitle: Metadata title\n---\n# Field plan\n\n## Steps\n');
  put(vault, 'guides/Checklist.md', '---\ntitle: Packing list\n---\nPack a spare.\n');
  put(vault, 'guides/Spare parts.md', 'Check supplies.\n');

  for (const [rel, title, body] of [
    ['guides/Plan.md', 'Field plan', '\n## Steps\n'],
    ['guides/Checklist.md', 'Packing list', 'Pack a spare.\n'],
    ['guides/Spare parts.md', 'Spare parts', 'Check supplies.\n'],
  ]) {
    const doc = readDoc(projectId, root, rel);
    assert.deepEqual([doc.kind, doc.rel, doc.title, doc.body], ['doc', rel, title, body]);
  }

  const folder = readDoc(projectId, root, 'guides');
  assert.deepEqual([folder.kind, folder.title, folder.rel], ['folder', 'guides', 'guides']);
  assert.deepEqual(folder.items.map(({ label }) => label), ['Packing list', 'Field plan', 'Spare parts']);
});

test('readDoc rejects traversal, absolute paths, hidden components, non-Markdown and oversized files', (t) => {
  const { roots: [root], vault, repo } = fixture(t);
  const absolute = put(vault, 'Plan.md', '# Plan');
  put(repo, 'Outside.md', '# Outside');
  put(vault, '.hidden/Plan.md', '# Hidden');
  put(vault, 'Plan.txt', 'Not Markdown.');
  truncateSync(put(vault, 'Large.md', ''), 5 * 1024 * 1024 + 1);
  for (const rel of ['../repo/Outside.md', absolute, '.hidden/Plan.md', 'Plan.txt', 'Large.md']) {
    assert.throws(() => readDoc(projectId, root, rel), { name: CairnError.name, code: 'not_found' }, rel);
  }
});

test('wikiResolutions uses the shortest matching vault path and falls back to Obsidian for unknown notes', (t) => {
  const { roots: [vault, , repo], vault: folder } = fixture(t);
  for (const path of ['archive/field/Plan.md', 'field/Plan.md', 'Plan.md', 'Overview.md', 'Notes.md.md']) {
    put(folder, path, '');
  }
  const body = '[[Overview]] [[Plan]] [[field/Plan#Steps]] [[Missing Note]] [[Notes.md.md]]';
  assert.deepEqual(wikiResolutions(projectId, vault, body), [
    ['["Overview",""]', { type: 'href', href: `${docsBase}/vault-atlas/Overview.md` }],
    ['["Plan",""]', { type: 'href', href: `${docsBase}/vault-atlas/Plan.md` }],
    ['["field/Plan","Steps"]', { type: 'href', href: `${docsBase}/vault-atlas/field/Plan.md` }],
    ['["Missing Note",""]', { type: 'href', href: 'obsidian://open?vault=Atlas&file=Missing+Note' }],
    ['["Notes.md",""]', { type: 'href', href: `${docsBase}/vault-atlas/Notes.md.md` }],
  ]);
  assert.deepEqual(wikiResolutions(projectId, repo, body), []);
});

test('withoutDocLines removes a link-only line when every link was consumed', () => {
  const a = vaultHref('Plan'), b = `${github}/tree/main/guides`, c = 'https://example.com/status';
  const docLine = `Docs: [a](${a}) · [b](${b})`;
  const mixed = `Docs: [a](${a}) · [status](${c})`;
  const list = `- [b](${b}) · [status](${c})`;
  const prose = `Read [a](${a}) before starting.`;
  const body = [docLine, mixed, list, prose].join('\n');
  assert.equal(withoutDocLines(body, new Set([a, b])), [mixed, list, prose].join('\n'));
  assert.equal(withoutDocLines(body, new Set([a])), body);
});

test('withoutDocLines preserves backtick, tilde and indented Markdown examples', () => {
  const href = `${github}/blob/main/README.md`;
  const line = `Docs: [Guide](${href})`;
  const examples = ['````md', '```', line, '````', '', '~~~md', line, '~~~', '', `    ${line}`, '', `\t${line}`];
  assert.equal(withoutDocLines([line, '', ...examples].join('\n'), new Set([href])), ['', ...examples].join('\n'));
});

test('project and projectDoc expose the document tree, rendered note and folder view', async (t) => {
  const { data, documents, repo } = fixture(t);
  const home = tempDir(t), clock = fixedClock('2026-11-12T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  put(data, '.cairn/config.json', JSON.stringify({ ...loadConfig(data), documents }));
  put(repo, 'guides/Plan.md', '# Field plan\n\n## First steps\n\nCheck the seal.\n');
  const folderHref = `${github}/tree/main/guides`;
  const project = '---\nid: p-000001\ntitle: Atlas\n---\nOverview.\n\n'
    + `Docs: [Guides](${folderHref})\n\n[Status](https://example.com/status)\n`;
  put(data, 'projects/atlas.md', project);

  const pool = createRenderPool();
  t.after(() => pool.close());
  const open = () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock });
  const read = createRead({ open, render: pool.render });
  const cover = (await read.project(projectId)).data;
  const folderItem = { type: 'doc', label: 'Field plan', key: 'repo-orbit', rel: 'guides/Plan.md',
    href: `${docsBase}/repo-orbit/guides/Plan.md` };
  assert.deepEqual(cover.docs, { truncated: false, items: [
    { type: 'group', label: 'Guides', key: 'repo-orbit', rel: 'guides', href: `${docsBase}/repo-orbit/guides`,
      children: [folderItem] },
  ] });
  assert.deepEqual(cover.links.map(({ href }) => href), ['https://example.com/status']);
  assert.match(cover.content.html, /Overview\./u);
  assert.match(cover.content.html, /href="https:\/\/example\.com\/status"/u);
  assert.doesNotMatch(cover.content.html, /Docs:|Guides/u);

  const page = (await read.projectDoc(projectId, 'repo-orbit/guides/Plan.md')).data;
  assert.equal(page.group, 'Guides');
  assert.deepEqual([page.doc.kind, page.doc.title], ['doc', 'Field plan']);
  assert.match(page.doc.html, /<h2 id="sec-first-steps">First steps<\/h2>/u);
  assert.match(page.doc.html, /Check the seal\./u);
  assert.doesNotMatch(page.doc.html, /Field plan/u);
  assert.deepEqual(page.doc.toc, [{ id: 'sec-first-steps', level: 2, text: 'First steps' }]);
  assert.equal(page.doc.source.href, `${github}/blob/HEAD/guides/Plan.md`);
  assert.equal(page.tree[0].open, true);
  assert.equal(page.tree[0].children[0].current, true);

  const folder = (await read.projectDoc(projectId, 'repo-orbit/guides')).data;
  assert.deepEqual([folder.doc.kind, folder.doc.title, folder.doc.items], ['folder', 'Guides', [folderItem]]);
  assert.equal(folder.tree[0].current, true);

  for (const path of ['repo-unknown/guides/Plan.md', 'repo-orbit/../vault/Plan.md']) {
    await assert.rejects(read.projectDoc(projectId, path), { code: 'entity_not_found' }, path);
  }
});

test('Obsidian folders and slash refs resolve the same way in the cover and the render worker', async (t) => {
  const { data, documents, repo, vault } = fixture(t);
  const home = tempDir(t), clock = fixedClock('2026-11-12T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  put(data, '.cairn/config.json', JSON.stringify({ ...loadConfig(data), documents }));
  put(repo, 'README.md', '## Setup');
  put(vault, 'guides/README.md', '# Guides');
  put(vault, 'plans/README.md', '# Plans');
  put(vault, 'plans.md', '# Plan');
  const links = [
    ['Guides', vaultHref('guides'), 'vault-atlas/guides'],
    ['Plan', vaultHref('/plans'), 'vault-atlas/plans.md'],
    ['Plans folder', vaultHref('/plans/'), 'vault-atlas/plans'],
    ['Root', vaultHref('/'), 'vault-atlas'],
    ['Empty file', vaultHref(''), 'vault-atlas'],
    ['Draft', vaultHref('draft'), null],
    ['Setup', `${github}/blob/feature/docs/README.md#setup`, 'repo-orbit/README.md#sec-setup'],
  ];
  const body = links.map(([label, href]) => `[${label}](${href})`).join('\n\n');
  put(data, 'projects/atlas.md', `---\nid: p-000001\ntitle: Atlas\n---\n${body}`);
  put(vault, 'Start.md', `# Start\n\n${body}\n\n## Setup\n\n[[#Setup]] and [[#Setup|Jump]]`);

  const pool = createRenderPool();
  t.after(() => pool.close());
  const open = () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock });
  const read = createRead({ open, render: pool.render });
  const { docs } = (await read.project(projectId)).data;
  const { doc } = (await read.projectDoc(projectId, 'vault-atlas/Start.md')).data;
  for (const [label, original, target] of links) {
    const href = target ? `${docsBase}/${target}` : original;
    assert.equal(docs.items.find((item) => item.label === label).href, href);
    assert.ok(doc.html.includes(`href="${href.replaceAll('&', '&#x26;')}">${label}</a>`), label);
  }
  assert.match(doc.html, /<a class="wikilink" href="#sec-setup">Setup<\/a>/u);
  assert.match(doc.html, /<a class="wikilink" href="#sec-setup">Jump<\/a>/u);
});

test('vault names match exactly first and by NFC only when one source fits', () => {
  const nfc = { kind: 'vault', name: 'Café', key: 'vault-cafe', path: '/vaults/cafe' };
  const href = 'obsidian://open?vault=Cafe%CC%81&file=Plan';
  assert.equal(locateLink(href, [nfc]).root, nfc);
  const nfd = { kind: 'vault', name: 'Café', key: 'vault-cafe-2', path: '/vaults/cafe-2' };
  assert.equal(locateLink(href, [nfc, nfd]).root, nfd);
  assert.equal(locateLink('obsidian://open?vault=Caf%C3%A9&file=Plan', [nfc, nfd]).root, nfc);
});

test('the current document is marked whichever normal form its path uses', () => {
  const items = [{ type: 'group', label: 'Café', key: 'vault-atlas', rel: 'Café', children: [
    { type: 'doc', label: 'Départ', key: 'vault-atlas', rel: 'Café/Départ.md' },
  ] }];
  assert.equal(markCurrent(items, 'vault-atlas', 'Café/Départ.md'), true);
  assert.equal(items[0].open, true);
  assert.equal(items[0].children[0].current, true);
});
