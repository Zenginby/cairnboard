import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSync } from 'node:fs';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { addEntry } from '../core/journal.mjs';
import { exportJournal } from '../core/journal-export.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

function fixture(t, preset = 'default') {
  const root = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(root, { home, env: {}, clock, preset });
  const ctx = openContext({ mode: 'write', dataDir: root, home, env: {}, clock });
  ctx.config.language = 'en';
  return { ctx, root, home, clock };
}

const statuses = (result) => Object.fromEntries(result.files.map(({ file, status }) => [file, status]));

test('journal export writes one marked Markdown file per day and updates only its own files', (t) => {
  const { ctx } = fixture(t);
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: 'decision', text: 'First' }],
    summary: 'A day' });
  addEntry(ctx, { date: '2026-11-02', title: 'Work', entries: [{ type: null, text: 'Second' }] });
  const vault = join(tempDir(t), 'vault', 'Daily');

  const first = exportJournal(ctx, { to: vault });
  assert.deepEqual(statuses(first), { '2026-11-01.md': 'created', '2026-11-02.md': 'created' });
  const text = fs.readFileSync(join(vault, '2026-11-01.md'), 'utf8');
  assert.match(text,
    /^---\ndate: 2026-11-01\nsummary: A day\ncairnboard: journal-export\ncairnboard-rev: [0-9a-f]{16}\n---\n/u);
  if (process.platform !== 'win32') assert.equal(fs.statSync(join(vault, '2026-11-01.md')).mode & 0o777, 0o644);
  assert.ok(text.endsWith('## Work\n\n<!-- cairn:time 2026-11-01T12:00:00Z -->\n\n- **Decision:** First\n'));

  // A second run with nothing new touches nothing.
  const mtime = fs.statSync(join(vault, '2026-11-01.md')).mtimeMs;
  assert.deepEqual(statuses(exportJournal(ctx, { to: vault })),
    { '2026-11-01.md': 'unchanged', '2026-11-02.md': 'unchanged' });
  assert.equal(fs.statSync(join(vault, '2026-11-01.md')).mtimeMs, mtime);

  // A changed day is rewritten; a hand-written file with a journal day's name is left alone and reported.
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'Later' }] });
  addEntry(ctx, { date: '2026-11-03', title: 'Work', entries: [{ type: null, text: 'Third' }] });
  fs.writeFileSync(join(vault, '2026-11-03.md'), '# My own note\n');
  const third = exportJournal(ctx, { to: vault });
  assert.deepEqual(statuses(third),
    { '2026-11-01.md': 'updated', '2026-11-02.md': 'unchanged', '2026-11-03.md': 'skipped' });
  assert.equal(third.files.find(({ file }) => file === '2026-11-03.md').reason, 'not_generated');
  assert.deepEqual(third.warnings, ['journal_export_skipped']);
  assert.equal(fs.readFileSync(join(vault, '2026-11-03.md'), 'utf8'), '# My own note\n');
  assert.ok(fs.readFileSync(join(vault, '2026-11-01.md'), 'utf8').includes('- Later\n'));

  // A marked file edited in the other app is not overwritten either.
  fs.appendFileSync(join(vault, '2026-11-02.md'), '- Added in the vault\n');
  addEntry(ctx, { date: '2026-11-02', title: 'Work', entries: [{ type: null, text: 'Newer' }] });
  const edited = exportJournal(ctx, { to: vault });
  assert.equal(edited.files.find(({ file }) => file === '2026-11-02.md').reason, 'edited');
  assert.ok(fs.readFileSync(join(vault, '2026-11-02.md'), 'utf8').endsWith('- Added in the vault\n'));
  fs.rmSync(join(vault, '2026-11-02.md'));
  assert.equal(statuses(exportJournal(ctx, { to: vault }))['2026-11-02.md'], 'created');

  // --since leaves earlier days out; dry-run reports and writes nothing.
  assert.deepEqual(Object.keys(statuses(exportJournal(ctx, { to: vault, since: '2026-11-02' }))),
    ['2026-11-02.md', '2026-11-03.md']);
  const fresh = join(tempDir(t), 'dry');
  assert.deepEqual(statuses(exportJournal(ctx, { to: fresh, dryRun: true })),
    { '2026-11-01.md': 'created', '2026-11-02.md': 'created', '2026-11-03.md': 'created' });
  assert.equal(fs.existsSync(fresh), false);
  // The data folder is not changed by an export.
  assert.deepEqual(fs.readdirSync(join(ctx.root, 'journal')).sort(),
    ['2026-11-01.md', '2026-11-02.md', '2026-11-03.md']);
});

test('journal export refuses a folder inside the data folder, a bad date and unsafe targets', (t) => {
  const { ctx, root, home, clock } = fixture(t);
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'One' }] });
  assert.throws(() => exportJournal(ctx, { to: ctx.root }), { code: 'validation' });
  assert.throws(() => exportJournal(ctx, { to: join(ctx.root, 'exported') }), { code: 'validation' });
  assert.throws(() => exportJournal(ctx, { to: tempDir(t), since: '2026-13-01' }), { code: 'validation' });
  const vault = tempDir(t);
  fs.writeFileSync(join(vault, 'elsewhere.md'), 'outside\n');
  fs.symlinkSync(join(vault, 'elsewhere.md'), join(vault, '2026-11-01.md'));
  const result = exportJournal(ctx, { to: vault });
  assert.deepEqual(statuses(result), { '2026-11-01.md': 'skipped' });
  assert.equal(result.files[0].reason, 'not_a_file');
  assert.equal(fs.readFileSync(join(vault, 'elsewhere.md'), 'utf8'), 'outside\n');
  const file = join(vault, 'file.txt');
  fs.writeFileSync(file, '');
  assert.throws(() => exportJournal(ctx, { to: file }), { code: 'validation' });
  assert.throws(() => exportJournal(ctx, { to: join(file, 'sub') }), { code: 'validation' });
  assert.throws(() => exportJournal(ctx, { to: join(file, 'sub'), dryRun: true }), { code: 'validation' });

  // Two journal files for one date: the first is exported and the second is reported.
  fs.writeFileSync(join(ctx.root, 'journal/extra.md'), '---\ndate: 2026-11-01\n---\n## Other\n- Two\n');
  // A new process opens a new context, which notices the file written behind this one's back.
  const later = openContext({ mode: 'write', dataDir: root, home, env: {}, clock });
  later.config.language = 'en';
  const other = tempDir(t);
  const twice = exportJournal(later, { to: other });
  assert.equal(twice.files.length, 1);
  assert.ok(fs.readFileSync(join(other, '2026-11-01.md'), 'utf8').includes('- One\n'));
  assert.ok(twice.warnings.includes('journal_export_duplicate_date'));
});

test('journal export reads journals under a custom schema folder', (t) => {
  const { ctx } = fixture(t, 'tr-wiki');
  addEntry(ctx, { date: '2026-11-01', title: 'İş', entries: [{ type: null, text: 'Bir' }] });
  const vault = tempDir(t);
  assert.deepEqual(statuses(exportJournal(ctx, { to: vault })), { '2026-11-01.md': 'created' });
});

test('journal export preserves user comments on and after the revision line', (t) => {
  const { ctx } = fixture(t);
  const vault = tempDir(t);
  const edit = (date, text) => addEntry(ctx, { date, title: 'Work', entries: [{ type: null, text }] });
  const dates = ['2026-11-01', '2026-11-02'];
  for (const date of dates) edit(date, 'Before');
  exportJournal(ctx, { to: vault });
  const edited = dates.map((date, index) => {
    const path = join(vault, `${date}.md`);
    const text = fs.readFileSync(path, 'utf8').replace(/^(cairnboard-rev: .+)$/mu,
      `$1${index === 0 ? ' ' : '\n'}# Reviewed`);
    fs.writeFileSync(path, text);
    edit(date, 'After');
    return text;
  });
  for (const dryRun of [true, false]) {
    const { files } = exportJournal(ctx, { to: vault, dryRun });
    assert.deepEqual(files.map(({ reason }) => reason), ['edited', 'edited']);
    assert.deepEqual(dates.map((date) => fs.readFileSync(join(vault, `${date}.md`), 'utf8')), edited);
  }
});

test('journal export can refresh a day that already carries a source revision field', (t) => {
  const { ctx } = fixture(t);
  const vault = tempDir(t);
  const day = '2026-11-01.md';
  const folder = join(ctx.root, 'journal');
  const source = join(folder, day);
  const text = '---\ndate: 2026-11-01\ncairnboard-rev: old\n---\n## Work\n- Before\n';
  fs.mkdirSync(folder);
  fs.writeFileSync(source, text);
  assert.equal(statuses(exportJournal(ctx, { to: vault }))[day], 'created');
  assert.equal(fs.readFileSync(source, 'utf8'), text);
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'After' }] });
  assert.equal(statuses(exportJournal(ctx, { to: vault }))[day], 'updated');
  assert.match(fs.readFileSync(join(vault, day), 'utf8'), /- After\n/u);
});

test('journal export leaves a new note created after the final absence check in place', (t) => {
  const { ctx } = fixture(t);
  const vault = tempDir(t);
  const path = join(vault, '2026-11-01.md');
  const note = '# Concurrent note\n';
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'One' }] });
  let checks = 0;
  t.after(() => fs.__setFsHooks());
  fs.__setFsHooks({ openSync(file, ...args) {
    try {
      return openSync(file, ...args);
    } catch (error) {
      if (file === path && error.code === 'ENOENT' && ++checks === 2) fs.writeFileSync(path, note);
      throw error;
    }
  } });
  const { files } = exportJournal(ctx, { to: vault });
  assert.equal(checks, 2);
  assert.equal(fs.readFileSync(path, 'utf8'), note);
  assert.deepEqual(files, [{ date: '2026-11-01', file: '2026-11-01.md', status: 'skipped', reason: 'changed' }]);
  assert.deepEqual(fs.readdirSync(vault), ['2026-11-01.md']);
});

test('journal export works on a drive without hard links and still replaces nothing there', (t) => {
  const { ctx } = fixture(t);
  const vault = tempDir(t);
  const path = join(vault, '2026-11-01.md');
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'One' }] });
  let appear = false;
  t.after(() => fs.__setFsHooks());
  fs.__setFsHooks({ link() {
    if (appear) fs.writeFileSync(path, '# Concurrent note\n');
    throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' });
  } });
  assert.equal(statuses(exportJournal(ctx, { to: vault }))['2026-11-01.md'], 'created');
  assert.match(fs.readFileSync(path, 'utf8'), /- One\n/u);
  fs.unlinkSync(path);
  appear = true;
  assert.equal(exportJournal(ctx, { to: vault }).files[0].reason, 'changed');
  assert.equal(fs.readFileSync(path, 'utf8'), '# Concurrent note\n');
  assert.deepEqual(fs.readdirSync(vault), ['2026-11-01.md']);
});

test('journal export and its dry run leave an unindexed data folder alone', async (t) => {
  const { root, home, clock } = fixture(t);
  const vault = tempDir(t);
  fs.mkdirSync(join(root, 'journal'));
  fs.writeFileSync(join(root, 'journal/2026-11-01.md'), '---\ndate: 2026-11-01\n---\n## Work\n- One\n');
  const before = fs.readdirSync(root, { recursive: true }).sort();
  for (const options of [['--dry-run'], []]) {
    const done = await runCli(['journal', 'export', '--to', vault, '--json', ...options], { home, data: root, clock });
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.json.data.files[0].status, 'created');
    assert.deepEqual(fs.readdirSync(root, { recursive: true }).sort(), before);
  }
});

test('journal export refuses a dangling destination symlink or ancestor in both modes', (t) => {
  const { ctx } = fixture(t);
  const vault = tempDir(t);
  const link = join(vault, 'link');
  addEntry(ctx, { date: '2026-11-01', title: 'Work', entries: [{ type: null, text: 'One' }] });
  fs.symlinkSync(join(vault, 'missing'), link, 'dir');
  for (const to of [link, join(link, 'sub')]) {
    for (const dryRun of [true, false]) {
      assert.throws(() => exportJournal(ctx, { to, dryRun }), { code: 'validation' });
    }
  }
});

test('cairn journal export resolves --to against the working folder and needs no actor', async (t) => {
  const home = tempDir(t), data = tempDir(t), cwd = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const run = (args) => runCli([...args, '--data', data], { home, data, cwd, clock });
  assert.equal((await run(['journal', 'add', '--date', '2026-11-01', '--title', 'Work', '--item', 'One',
    '--actor', 'owner', '--json'])).code, 0);
  const done = await run(['journal', 'export', '--to', 'vault', '--json']);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.json.data.to, join(cwd, 'vault'));
  assert.deepEqual(done.json.data.files, [{ date: '2026-11-01', file: '2026-11-01.md', status: 'created' }]);
  assert.ok(fs.readFileSync(join(cwd, 'vault', '2026-11-01.md'), 'utf8').includes('cairnboard: journal-export'));
  const human = await run(['journal', 'export', '--to', 'vault']);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /1 unchanged/u);
  const missing = await run(['journal', 'export', '--json']);
  assert.equal(missing.code, 2);
  assert.equal(missing.json.error.code, 'usage');
});
