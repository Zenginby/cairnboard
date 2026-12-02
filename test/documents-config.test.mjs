import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.mjs';
import { openContext } from '../core/context.mjs';
import { documentRoots, validateDocuments } from '../core/documents.mjs';
import { CairnError } from '../core/errors.mjs';
import { readEvents } from '../core/events.mjs';
import { initDataDir } from '../core/roots.mjs';
import { setConfig } from '../core/settings.mjs';
import { revision } from '../core/store.mjs';
import { runCli } from './support/cli.mjs';
import { fixedClock, tempDir } from './support/env.mjs';

function fixture(t) {
  const root = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-15T12:00:00Z');
  const data = join(root, 'data');
  initDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const bytes = () => readFileSync(file);
  const open = () => openContext({ mode: 'write', dataDir: data, home, env: {}, clock, actor: 'cli:owner' });
  const run = (args) => runCli(args, { home, data, clock });
  return { data, file, bytes, open, run };
}

test('document sources are optional, and invalid documents fail validation and config loading', (t) => {
  const { data, file } = fixture(t);
  const config = loadConfig(data);
  assert.equal(config.documents, undefined);
  assert.doesNotThrow(() => validateDocuments(undefined));

  const vaults = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`Vault ${index}`, '../vault']));
  const repos = { 'acme-labs/orbit': '../repo' };
  const valid = { vaults, repos: {} };
  writeFileSync(file, JSON.stringify({ ...config, documents: valid }));
  assert.deepEqual(loadConfig(data).documents, valid);

  for (const documents of [
    [], { vaults: [] }, { folders: {} }, { vaults: { '': '../vault' } },
    { repos: { orbit: '../repo' } }, { vaults: { Atlas: '' } }, { vaults: { Atlas: '../vault\nnext' } },
    { vaults, repos },
  ]) {
    const error = { code: 'validation', message: /documents/u };
    assert.throws(() => validateDocuments(documents), error, JSON.stringify(documents));
    writeFileSync(file, JSON.stringify({ ...config, documents }));
    assert.throws(() => loadConfig(data), error, JSON.stringify(documents));
  }
});

test('document roots resolve sibling folders and keep distinct stable keys for colliding slugs', (t) => {
  const root = tempDir(t);
  const data = join(root, 'data'), vault = join(root, 'vault'), repo = join(root, 'repo');
  for (const folder of [data, vault, repo]) mkdirSync(folder);
  writeFileSync(join(root, 'file.md'), 'A file instead of a folder.');
  const config = { documents: {
    vaults: { 'Atlas Notes': '../vault', 'Atlas-Notes': '../missing', Draft: '../file.md' },
    repos: { 'acme-labs/orbit': '../repo', 'dune-labs/orbit': '../missing', 'dune-labs/ledger': '../missing' },
  } };
  const roots = documentRoots({ root: data, config });
  assert.match(roots[0].key, /^vault-atlas-notes-[0-9a-f]{12}$/u);
  assert.match(roots[1].key, /^vault-atlas-notes-[0-9a-f]{12}$/u);
  assert.notEqual(roots[0].key, roots[1].key);
  assert.deepEqual(roots, [
    { kind: 'vault', name: 'Atlas Notes', key: roots[0].key, path: vault },
    { kind: 'vault', name: 'Atlas-Notes', key: roots[1].key, path: null },
    { kind: 'vault', name: 'Draft', key: 'vault-draft', path: null },
    { kind: 'repo', name: 'acme-labs/orbit', key: 'repo-acme-labs-orbit', path: repo },
    { kind: 'repo', name: 'dune-labs/orbit', key: 'repo-dune-labs-orbit', path: null },
    { kind: 'repo', name: 'dune-labs/ledger', key: 'repo-ledger', path: null },
  ]);
  const reversed = Object.fromEntries(Object.entries(config.documents)
    .map(([kind, sources]) => [kind, Object.fromEntries(Object.entries(sources).reverse())]));
  const keys = (roots) => Object.fromEntries(roots.map(({ name, key }) => [name, key]));
  assert.deepEqual(keys(documentRoots({ root: data, config: { documents: reversed } })), keys(roots));
});

test('removing a vault uses its exact stored name first, then a unique NFC match', (t) => {
  const f = fixture(t);
  const composed = 'Café', decomposed = 'Cafe\u0301';
  const config = loadConfig(f.data);
  writeFileSync(f.file, JSON.stringify({ ...config,
    documents: { vaults: { [composed]: '../first', [decomposed]: '../second' } } }));
  const ctx = f.open();
  const remove = (name) => setConfig(ctx, { expectedRevision: revision(f.bytes()),
    changes: { documentSource: { kind: 'vault', name, folder: null } } });

  assert.equal(remove(decomposed).changed, true);
  assert.deepEqual(loadConfig(f.data).documents.vaults, { [composed]: '../first' });
  writeFileSync(f.file, JSON.stringify({ ...config, documents: { vaults: { [decomposed]: '../second' } } }));
  assert.equal(remove(composed).changed, true);
  assert.equal(loadConfig(f.data).documents, undefined);
});

test('removing a vault with an ambiguous NFC match leaves both stored keys intact', (t) => {
  const f = fixture(t);
  const config = loadConfig(f.data);
  const vaults = { 'éö': '../first', 'e\u0301ö': '../second' };
  writeFileSync(f.file, JSON.stringify({ ...config, documents: { vaults } }));
  const result = setConfig(f.open(), { expectedRevision: revision(f.bytes()),
    changes: { documentSource: { kind: 'vault', name: 'éo\u0308', folder: null } } });
  assert.equal(result.changed, false);
  assert.deepEqual(loadConfig(f.data).documents.vaults, vaults);
});

test('setConfig adds, changes and removes a document source, with no event for the same value', (t) => {
  const f = fixture(t);
  const ctx = f.open();
  const set = (folder) => setConfig(ctx, { expectedRevision: revision(f.bytes()),
    changes: { documentSource: { kind: 'vault', name: 'Atlas', folder } } });

  for (const folder of ['../vault', '../other-vault']) {
    const result = set(folder);
    assert.equal(result.changed, true);
    assert.deepEqual(result.fields, ['documents']);
    assert.deepEqual(loadConfig(f.data).documents, { vaults: { Atlas: folder } });
  }

  const before = f.bytes();
  const events = readEvents(ctx);
  assert.equal(events.length, 2);
  assert.deepEqual(set('../other-vault'), { changed: false, revision: revision(before), fields: [] });
  assert.deepEqual(f.bytes(), before);
  assert.deepEqual(readEvents(ctx), events);

  assert.equal(set(null).changed, true);
  assert.equal(Object.hasOwn(loadConfig(f.data), 'documents'), false);
  assert.deepEqual(readEvents(ctx).map(({ op, fields }) => [op, fields]), [
    ['config.change', ['documents']],
    ['config.change', ['documents']],
    ['config.change', ['documents']],
  ]);
});

test('setConfig refuses invalid document kinds, names and folders without writing', (t) => {
  const f = fixture(t);
  const ctx = f.open();
  const before = f.bytes();
  const expectedRevision = revision(before);
  for (const patch of [
    { kind: 'folder' }, { name: '' }, { kind: 'repo', name: 'orbit' },
    { folder: '' }, { folder: '../vault\u0000next' },
  ]) {
    const documentSource = { kind: 'vault', name: 'Atlas', folder: '../vault', ...patch };
    assert.throws(() => setConfig(ctx, { changes: { documentSource }, expectedRevision }),
      { name: CairnError.name, code: 'validation' }, JSON.stringify(documentSource));
  }
  assert.deepEqual(f.bytes(), before);
  assert.deepEqual(readEvents(ctx), []);
});

test('CLI lists documents and previews setting or removing a vault without writing', async (t) => {
  const f = fixture(t);
  const ctx = f.open();
  const source = { kind: 'vault', name: 'Atlas', folder: '../vault' };
  setConfig(ctx, { changes: { documentSource: source }, expectedRevision: revision(f.bytes()) });
  const before = f.bytes();
  const events = readEvents(ctx);
  const rev = revision(before);
  const get = await f.run(['config', 'get', 'documents']);
  assert.equal(get.code, 0, get.stdout);
  assert.equal(get.stdout, 'vault\tAtlas\t../vault\n');

  const json = await f.run(['config', 'get', 'documents', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data, { name: 'documents', value: [source], revision: rev });

  const name = 'documents.vault.Atlas';
  const dry = await f.run(['config', 'set', name, '../other-vault', '--dry-run', '--json']);
  assert.equal(dry.code, 0, dry.stdout);
  assert.deepEqual(dry.json.data, { name, value: '../other-vault', changed: true, revision: rev,
    fields: ['documents'] });

  const remove = await f.run(['config', 'set', name, 'none', '--dry-run', '--json']);
  assert.equal(remove.code, 0, remove.stdout);
  assert.deepEqual(remove.json.data, { name, value: null, changed: true, revision: rev, fields: ['documents'] });
  assert.deepEqual(f.bytes(), before);
  assert.deepEqual(readEvents(ctx), events);
});
