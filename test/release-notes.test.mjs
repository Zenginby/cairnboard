import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteProblems, notesBetween, readNotes } from '../core/release-notes.mjs';
import { githubNotes } from '../scripts/release-notes.mjs';
import { tempDir } from './support/env.mjs';

const notes = { en: ['a'], tr: ['b'] };

test('validates matching lists of short, nonblank notes', () => {
  assert.deepEqual(noteProblems(notes), []);
  assert.deepEqual(noteProblems({ en: ['x'.repeat(160)], tr: ['b'] }), []);
  for (const bad of [
    null, {}, { en: ['a'] }, { en: [], tr: [] }, { en: ['a', 'b'], tr: ['c'] },
    { en: [' '], tr: ['b'] }, { en: ['a\nb'], tr: ['b'] }, { en: ['x'.repeat(161)], tr: ['b'] },
    { en: Array(6).fill('a'), tr: Array(6).fill('b') }, { en: [1], tr: ['b'] },
  ]) {
    assert.notEqual(noteProblems(bad).length, 0, JSON.stringify(bad));
  }
});

test('reads valid notes and lists the requested versions newest first', (t) => {
  const root = tempDir(t);
  const dir = join(root, 'release-notes');
  mkdirSync(dir);
  for (const version of ['0.9.0', '0.10.0', '0.11.0', '0.12.0']) {
    writeFileSync(join(dir, `${version}.json`), JSON.stringify(notes));
  }
  writeFileSync(join(dir, '0.10.1.json'), '{');
  writeFileSync(join(dir, '0.10.2.json'), JSON.stringify({ en: ['a'] }));
  writeFileSync(join(root, 'package.json'), JSON.stringify(notes));

  assert.deepEqual(readNotes('0.11.0', root), notes);
  assert.equal(readNotes('../package', root), null);
  assert.equal(readNotes('0.10.1', root), null);
  assert.equal(readNotes('0.10.2', root), null);
  assert.equal(readNotes('0.11.1', root), null);
  assert.deepEqual(notesBetween('0.9.0', '0.11.0', root).map((item) => item.version), ['0.11.0', '0.10.0']);
  assert.deepEqual(notesBetween(null, '0.11.0', root), [{ version: '0.11.0', ...notes }]);
  assert.deepEqual(notesBetween('0.11.0', '0.11.1', root), []);
  assert.deepEqual(notesBetween('0.9.0', '0.11.0', tempDir(t)), []);
});

test('formats the GitHub Release body with English bullets and the update command', () => {
  const version = '0.11.0';
  const spec = ['cairnboard', version].join('@');
  assert.equal(githubNotes(version, { en: ['First.', 'Second.'], tr: ['Birinci.', 'İkinci.'] }), [
    "**What's new**",
    '',
    '- First.',
    '- Second.',
    '',
    'Full list of changes and fixes in the [CHANGELOG](https://github.com/Zenginby/cairnboard/blob/main/CHANGELOG.md).',
    '',
    `Update with the button in Settings → Updates, or run \`npm install -g ${spec}\`, restart the `
      + 'server and run `cairn post-update` to refresh agent skills.',
  ].join('\n'));
});

test('release notes CLI prints valid notes and rejects uneven notes', (t) => {
  const cwd = tempDir(t);
  const dir = join(cwd, 'release-notes');
  const script = fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url));
  mkdirSync(dir);
  writeFileSync(join(dir, '0.11.0.json'), JSON.stringify(notes));
  writeFileSync(join(dir, '0.11.1.json'), JSON.stringify({ en: ['a', 'b'], tr: ['c'] }));
  const run = (version) => spawnSync(process.execPath, [script, version], { cwd, encoding: 'utf8' });

  const valid = run('0.11.0');
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout, githubNotes('0.11.0', notes) + '\n');

  const invalid = run('0.11.1');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /^release-notes\/0\.11\.1\.json: .*same number of lines/u);
});
