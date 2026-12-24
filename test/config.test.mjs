import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, extensions, loadConfig, migrate, needsMigration, validate } from '../core/config.mjs';
import { __setFsHooks } from '../core/fsx.mjs';
import { PRESETS } from '../core/presets.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

function fixture(t, config = defaultConfig('en')) {
  const root = tempDir(t, 'cairn-data-');
  mkdirSync(join(root, '.cairn'));
  writeFileSync(join(root, '.cairn', 'config.json'), JSON.stringify(config));
  return root;
}

test('default config has stable keys, roles, localized labels and lease', () => {
  for (const [language, labels] of [['en', ['Backlog', 'Doing', 'Review', 'Done']], ['tr', ['Bekleyen', 'Yapılıyor', 'İncelemede', 'Bitti']]]) {
    const config = defaultConfig(language);
    assert.deepEqual(config, {
      formatVersion: 1,
      language,
      columns: ['backlog', 'doing', 'review', 'done'].map((key, index) => ({ key, label: labels[index], role: ['todo', 'doing', 'doing', 'done'][index] })),
      leaseMinutes: 120,
    });
  }
  const config = defaultConfig('en');
  config.columns[0].label = 'Changed';
  assert.equal(defaultConfig('en').columns[0].label, 'Backlog');
  assert.throws(() => defaultConfig('xx'), { code: 'validation' });
});

test('config loads only valid schema and rejects future versions distinctly', (t) => {
  const root = fixture(t);
  assert.deepEqual(loadConfig(root), defaultConfig('en'));
  const file = join(root, '.cairn', 'config.json');
  const valid = defaultConfig('en');
  for (const invalid of [null, [], { ...valid, formatVersion: -1 }, { ...valid, formatVersion: 1.5 },
    { ...valid, language: 'xx' }, { ...valid, columns: [] }, { ...valid, leaseMinutes: 0 },
    { ...valid, leaseMinutes: '120' }, { ...valid, columns: [{ key: 'a', label: 'A', role: 'other' }] },
    { ...valid, columns: [valid.columns[0], valid.columns[0]] }]) {
    writeFileSync(file, JSON.stringify(invalid));
    assert.throws(() => loadConfig(root), { code: 'validation' });
  }
  writeFileSync(file, '{');
  assert.throws(() => loadConfig(root), { code: 'validation' });
  writeFileSync(file, JSON.stringify({ formatVersion: 2 }));
  assert.throws(() => loadConfig(root), { code: 'format_too_new' });
  rmSync(file);
  assert.throws(() => loadConfig(root), { code: 'not_found' });
});

test('extensions default to off', () => {
  assert.deepEqual(extensions({}), { pomodoro: false, focusWorkspace: false });
});

test('a new data folder starts with every side tool off, whatever its preset', (t) => {
  for (const preset of Object.keys(PRESETS)) {
    const root = tempDir(t, 'cairn-data-');
    seedDataDir(root, { preset, register: false });
    assert.deepEqual([...new Set(Object.values(extensions(loadConfig(root))))], [false], preset);
  }
});

test('extensions reject unknown names and non-booleans', () => {
  const base = defaultConfig();
  for (const extensions of [{ foo: true }, { pomodoro: 'yes' }, [], null]) {
    assert.throws(() => validate({ ...base, extensions }),
      { code: 'validation', message: /^Invalid configuration: extensions/u });
  }
});

test('config validates optional schemas without changing the saved representation', (t) => {
  const schema = structuredClone(PRESETS['tr-wiki']);
  const config = { ...defaultConfig(), schema };
  const root = fixture(t, config);
  assert.deepEqual(loadConfig(root), config);
  const file = join(root, '.cairn', 'config.json');
  const before = readFileSync(file, 'utf8');
  loadConfig(root);
  assert.equal(readFileSync(file, 'utf8'), before);
  schema.fields.tags = 'tur';
  writeFileSync(file, JSON.stringify(config));
  assert.throws(() => loadConfig(root), { code: 'validation' });
  schema.schemaVersion = 2;
  writeFileSync(file, JSON.stringify(config));
  assert.throws(() => loadConfig(root), { code: 'format_too_new' });
});

test('migration backs up exact config bytes and never overwrites an earlier attempt', (t) => {
  const old = { ...defaultConfig('en'), formatVersion: 0 };
  const root = fixture(t, old);
  const file = join(root, '.cairn', 'config.json');
  const bytes = JSON.stringify(old, null, 4) + '\n';
  writeFileSync(file, bytes);
  const clock = fixedClock('2026-11-01T10:20:30Z');
  const migrations = { 0: (config) => ({ ...config, formatVersion: 1, leaseMinutes: 60 }) };
  assert.ok(needsMigration(loadConfig(root)));
  const first = migrate(root, { migrations, clock });
  assert.equal(first.from, 0);
  assert.equal(first.to, 1);
  assert.equal(first.backup, join(root, '.cairn', 'backup', '2026-11-01T102030-v0'));
  assert.equal(readFileSync(join(first.backup, 'config.json'), 'utf8'), bytes);
  assert.equal(loadConfig(root).leaseMinutes, 60);
  assert.equal(needsMigration(loadConfig(root)), false);
  assert.deepEqual(migrate(root, { migrations, clock }), { from: 1, to: 1, backup: null });
  writeFileSync(file, bytes);
  const second = migrate(root, { migrations, clock });
  assert.notEqual(second.backup, first.backup);
  assert.equal(readFileSync(join(first.backup, 'config.json'), 'utf8'), bytes);
});

test('failed or missing migrations preserve the original configuration', (t) => {
  const root = fixture(t, { ...defaultConfig('en'), formatVersion: 0 });
  const file = join(root, '.cairn', 'config.json');
  const before = readFileSync(file, 'utf8');
  const clock = fixedClock('2026-11-01T10:20:30Z');
  for (const migrations of [{}, { 0() { throw new Error('failed'); } }, { 0: () => ({ formatVersion: 1 }) }]) {
    assert.throws(() => migrate(root, { migrations, clock }));
    assert.equal(readFileSync(file, 'utf8'), before);
  }
});

test('migration backs up Markdown bytes and paths, excluding metadata and symlinks', (t) => {
  const root = fixture(t, { ...defaultConfig('en'), formatVersion: 0 });
  mkdirSync(join(root, 'cards'));
  mkdirSync(join(root, 'notes', 'nested'), { recursive: true });
  const card = Buffer.from('# İş\r\n\r\nCard\r\n');
  const note = Buffer.from('# Note\n\nText\n');
  writeFileSync(join(root, 'cards', 'a.md'), card);
  writeFileSync(join(root, 'notes', 'b.md'), note);
  writeFileSync(join(root, 'notes', 'nested', 'c.md'), note);
  writeFileSync(join(root, 'root.md'), card);
  writeFileSync(join(root, 'notes', 'image.png'), 'image');
  writeFileSync(join(root, '.cairn', 'private.md'), 'metadata');
  const outside = tempDir(t, 'cairn-data-');
  writeFileSync(join(outside, 'outside.md'), 'outside');
  symlinkSync(join(outside, 'outside.md'), join(root, 'notes', 'link.md'));
  symlinkSync(outside, join(root, 'linked'), 'dir');
  symlinkSync(root, join(root, 'cycle'), 'dir');
  const { backup } = migrate(root, {
    migrations: { 0: (config) => ({ ...config, formatVersion: 1 }) },
    clock: fixedClock('2026-11-01T10:20:30Z'),
  });
  assert.deepEqual(readFileSync(join(backup, 'cards', 'a.md')), card);
  assert.deepEqual(readFileSync(join(backup, 'notes', 'b.md')), note);
  assert.deepEqual(readFileSync(join(backup, 'notes', 'nested', 'c.md')), note);
  assert.deepEqual(readFileSync(join(backup, 'root.md')), card);
  for (const rel of ['.cairn', 'notes/link.md', 'notes/image.png', 'linked', 'cycle']) {
    assert.equal(existsSync(join(backup, rel)), false, rel);
  }
});

test('rename failures leave original bytes intact and clean up temporary files', (t) => {
  const root = fixture(t, { ...defaultConfig('en'), formatVersion: 0 });
  const file = join(root, '.cairn', 'config.json');
  const before = readFileSync(file, 'utf8');
  t.after(() => __setFsHooks({}));
  __setFsHooks({ rename(from, to) {
    if (to === file) throw new Error('rename failed');
    renameSync(from, to);
  } });
  assert.throws(() => migrate(root, {
    migrations: { 0: (config) => ({ ...config, formatVersion: 1 }) },
    clock: fixedClock('2026-11-01T10:20:30Z'),
  }), /rename failed/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(readdirSync(join(root, '.cairn')).sort(), ['backup', 'config.json']);
});

test('migration detects an external edit before replacing configuration', (t) => {
  const root = fixture(t, { ...defaultConfig('en'), formatVersion: 0 });
  const file = join(root, '.cairn', 'config.json');
  const edited = JSON.stringify({ ...defaultConfig('tr'), formatVersion: 0 });
  assert.throws(() => migrate(root, {
    migrations: { 0(config) {
      writeFileSync(file, edited);
      return { ...config, formatVersion: 1 };
    } },
    clock: fixedClock('2026-11-01T10:20:30Z'),
  }), { code: 'conflict' });
  assert.equal(readFileSync(file, 'utf8'), edited);
  assert.deepEqual(readdirSync(join(root, '.cairn')).sort(), ['backup', 'config.json']);
});

test('config.lint accepts a severity per code and staleDays, and rejects anything else', (t) => {
  const config = { ...defaultConfig(), lint: { orphan: 'off', broken_link: 'error', filename: 'warn', staleDays: 0 } };
  const root = fixture(t, config);
  assert.deepEqual(loadConfig(root).lint, config.lint);
  const file = join(root, '.cairn', 'config.json');
  for (const lint of [[], 'warn', { orphan: 'loud' }, { not_a_code: 'warn' }, { staleDays: -1 }, { staleDays: 1.5 }, { staleDays: '9' }]) {
    writeFileSync(file, JSON.stringify({ ...config, lint }));
    assert.throws(() => loadConfig(root), { code: 'validation' }, JSON.stringify(lint));
  }
});
