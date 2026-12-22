import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { __setFsHooks } from '../core/fsx.mjs';
import { readUpdate, writeUpdate } from '../core/updates.mjs';
import { createUpdates } from '../server/updates.mjs';
import { tempDir } from './support/env.mjs';

const now = Date.parse('2026-12-22T12:00:00.000Z');
const daysAgo = (days) => new Date(now - days * 86_400_000).toISOString();

function fixture(t, version = '0.12.0') {
  const root = tempDir(t);
  const dir = join(root, 'state');
  const notesDir = join(root, 'release-notes');
  mkdirSync(notesDir);
  for (const version of ['0.10.0', '0.11.0', '0.12.0']) {
    writeFileSync(join(notesDir, `${version}.json`), JSON.stringify({ en: [version], tr: [version] }));
  }
  return { dir, updates: createUpdates({ dir, root, version, now: () => now }) };
}

function assertNotes(updates, fresh, versions) {
  const notes = updates.notes();
  assert.equal(notes.version, versions[0]);
  assert.equal(notes.fresh, fresh);
  assert.deepEqual(notes.items, versions.map((version) => ({ version, en: [version], tr: [version] })));
  return notes;
}

test('an upgrade records the old version and offers the intervening notes newest first', (t) => {
  const { dir, updates } = fixture(t);
  writeUpdate(dir, 'version', { running: '0.10.0' });
  updates.recordVersion();
  assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: '0.10.0', at: daysAgo(0) });
  assert.equal(assertNotes(updates, true, ['0.12.0', '0.11.0']).at, daysAgo(0));
  const config = { features: { updateCheck: false } };
  assert.equal(updates.status(config), null);
  assert.deepEqual(updates.view(config, false).notes, updates.notes());
});

for (const [days, fresh] of [[13, true], [14, false]]) {
  test(`the same version leaves its ${days}-day-old state unchanged`, (t) => {
    const { dir, updates } = fixture(t);
    const state = { running: '0.12.0', from: '0.11.0', at: daysAgo(days) };
    writeUpdate(dir, 'version', state);
    const path = join(dir, 'update-version.json');
    const before = readFileSync(path, 'utf8');
    let writes = 0;
    __setFsHooks({ rename() { writes++; throw new Error('Unexpected write.'); } });
    t.after(() => __setFsHooks());
    updates.recordVersion();
    assert.equal(assertNotes(updates, fresh, ['0.12.0']).at, state.at);
    assertNotes(updates, fresh, ['0.12.0']);
    assert.equal(writes, 0);
    assert.equal(readFileSync(path, 'utf8'), before);
  });
}

test('a downgrade clears the previous version and timestamp', (t) => {
  const { dir, updates } = fixture(t);
  writeUpdate(dir, 'version', { running: '0.13.0' });
  updates.recordVersion();
  assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: null, at: null });
  assertNotes(updates, false, ['0.12.0']);
});

for (const name of ['check', 'result']) {
  test(`existing update ${name} state makes the first recorded version fresh`, (t) => {
    const { dir, updates } = fixture(t);
    writeUpdate(dir, name, {});
    updates.recordVersion();
    assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: null, at: daysAgo(0) });
    assertNotes(updates, true, ['0.12.0']);
    assert.deepEqual(readUpdate(dir, name), {});
  });
}

test('a new installation records the version without a timestamp', (t) => {
  const { dir, updates } = fixture(t);
  updates.recordVersion();
  assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: null, at: null });
  assertNotes(updates, false, ['0.12.0']);
  assert.deepEqual(readdirSync(dir), ['update-version.json']);
});

test('damaged JSON counts as missing in an existing installation', (t) => {
  const { dir, updates } = fixture(t);
  writeUpdate(dir, 'check', {});
  writeFileSync(join(dir, 'update-version.json'), '{');
  updates.recordVersion();
  assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: null, at: daysAgo(0) });
  assertNotes(updates, true, ['0.12.0']);
});

test('bad field types, versions and dates count as missing', (t) => {
  const { dir, updates } = fixture(t);
  writeUpdate(dir, 'check', {});
  const state = { running: '0.12.0', from: '0.10.0', at: daysAgo(13) };
  for (const invalid of [
    { running: 12 }, { from: 10 }, { at: 0 }, { running: 'invalid' }, { from: 'invalid' }, { at: 'invalid' },
    { at: '2026-02-30T12:00:00.000Z' },
  ]) {
    writeUpdate(dir, 'version', { ...state, ...invalid });
    updates.recordVersion();
    assert.deepEqual(readUpdate(dir, 'version'), { running: '0.12.0', from: null, at: daysAgo(0) });
    assertNotes(updates, true, ['0.12.0']);
  }
});

test('a timestamp in the future does not make notes fresh', (t) => {
  const { dir, updates } = fixture(t);
  const state = { running: '0.12.0', from: '0.10.0', at: daysAgo(-1) };
  writeUpdate(dir, 'version', state);
  updates.recordVersion();
  assertNotes(updates, false, ['0.12.0', '0.11.0']);
  assert.deepEqual(readUpdate(dir, 'version'), state);
});

test('notes are null when the running version has no notes file', (t) => {
  const { dir, updates } = fixture(t, '0.12.1');
  writeUpdate(dir, 'version', { running: '0.10.0' });
  updates.recordVersion();
  assert.equal(updates.notes(), null);
  assert.equal(updates.view({ features: { updateCheck: false } }, false).notes ?? null, null);
});

test('a regular file at the state path does not prevent listing the running notes', (t) => {
  const { dir, updates } = fixture(t);
  writeFileSync(dir, 'blocked');
  assert.doesNotThrow(() => updates.recordVersion());
  assertNotes(updates, false, ['0.12.0']);
  assert.equal(readFileSync(dir, 'utf8'), 'blocked');
});

test('an unsaved upgrade lists its notes without marking them fresh', (t) => {
  const { dir, updates } = fixture(t);
  const state = { running: '0.10.0', from: null, at: null };
  writeUpdate(dir, 'version', state);
  let writes = 0;
  __setFsHooks({ rename() { writes++; throw Object.assign(new Error('Read-only state.'), { code: 'EROFS' }); } });
  t.after(() => __setFsHooks());
  assert.doesNotThrow(() => updates.recordVersion());
  assertNotes(updates, false, ['0.12.0', '0.11.0']);
  assert.equal(writes, 1);
  assert.deepEqual(readUpdate(dir, 'version'), state);
});
