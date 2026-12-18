import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { readFile } from '../core/store.mjs';
import { addEntry, entries, sections } from '../core/journal.mjs';
import { create } from '../core/entity.mjs';
import { parseFile } from '../core/frontmatter.mjs';
import { journalMonthResult } from '../server/read.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

function fixture(t) {
  const root = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(root, { home, env: {}, clock });
  const ctx = openContext({ mode: 'write', dataDir: root, home, env: {}, clock });
  ctx.config.language = 'en';
  return ctx;
}

const day = (ctx) => readFile(ctx, 'journal/2026-11-01.md').text;
const add = (ctx, fields, opts) => addEntry(ctx, { date: '2026-11-01', title: 'Deploy', ...fields }, opts);

test('a keyed journal entry is written once and updated in place on a retry', (t) => {
  const ctx = fixture(t);
  add(ctx, { title: 'Before', entries: [{ type: null, text: 'Kept' }] });
  const first = add(ctx, { key: 'run-42', entries: [{ type: 'decision', text: 'Ship on Friday' }] });
  assert.equal(first.keyed, 'added');
  add(ctx, { title: 'After', entries: [{ type: null, text: 'Also kept' }] });
  const text = day(ctx);
  assert.ok(text.includes('<!-- cairn:key run-42 -->\n- **Decision:** Ship on Friday\n<!-- /cairn:key run-42 -->\n'));

  // The same key again replaces the keyed items, keeps their place and leaves the rest of the day alone.
  const second = add(ctx, { key: 'run-42', entries: [{ type: 'decision', text: 'Ship on Monday' },
    { type: 'pitfall', text: 'Two\nlines' }] });
  assert.equal(second.keyed, 'updated');
  const updated = day(ctx);
  assert.equal(updated, text.replace('- **Decision:** Ship on Friday\n',
    '- **Decision:** Ship on Monday\n- **Pitfall:** Two\n  lines\n'));
  assert.equal(updated.split('## Deploy').length, 2);
  assert.deepEqual(entries(ctx).map(({ text: value }) => value), ['Kept', 'Ship on Monday', 'Two\nlines', 'Also kept']);
  assert.deepEqual(sections(parseFile(updated).body).map(({ title }) => title), ['Before', 'Deploy', 'After']);

  // An identical retry changes no byte.
  assert.equal(add(ctx, { key: 'run-42', entries: [{ type: 'decision', text: 'Ship on Monday' },
    { type: 'pitfall', text: 'Two\nlines' }] }).keyed, 'unchanged');
  assert.equal(day(ctx), updated);

  // A different key in the same job is a new block; an unkeyed add still appends.
  add(ctx, { key: 'run-43', entries: [{ type: null, text: 'Other run' }] });
  add(ctx, { entries: [{ type: null, text: 'Plain' }] });
  assert.deepEqual(entries(ctx).map(({ text: value }) => value),
    ['Kept', 'Ship on Monday', 'Two\nlines', 'Other run', 'Plain', 'Also kept']);
});

test('a journal key is scoped to its day and its job, and checks its markers', (t) => {
  const ctx = fixture(t);
  add(ctx, { key: 'k1', entries: [{ type: null, text: 'One' }] });
  // Another day has its own keys.
  assert.equal(addEntry(ctx, { date: '2026-11-02', title: 'Deploy', key: 'k1', entries: [{ type: null, text: 'Two' }] })
    .keyed, 'added');
  // The key belongs to the Deploy job; another title does not move it.
  assert.throws(() => add(ctx, { title: 'Other', key: 'k1', entries: [{ type: null, text: 'x' }] }),
    { code: 'validation', message: 'This journal key belongs to another job.' });
  for (const key of ['', ' k', 'a b', 'x-->', '-lead', 'a'.repeat(129), 7]) {
    assert.throws(() => add(ctx, { key, entries: [{ type: null, text: 'x' }] }), { code: 'validation' }, String(key));
  }
  assert.throws(() => addEntry(ctx, { date: '2026-11-01', key: 'k2', summary: 'Only a summary', entries: [] }),
    { code: 'validation' });

  // A start marker without its end, or a key written twice by hand, is refused rather than guessed.
  const path = join(ctx.root, 'journal/2026-11-03.md');
  fs.writeFileSync(path, '---\ndate: 2026-11-03\n---\n## Deploy\n<!-- cairn:key open -->\n- a\n\n## Next\n- b\n');
  assert.throws(() => addEntry(ctx, { date: '2026-11-03', title: 'Deploy', key: 'open', entries: [] }),
    { code: 'validation', message: 'Journal key block is not closed.' });
  fs.writeFileSync(path, '---\ndate: 2026-11-03\n---\n## Deploy\n<!-- cairn:key twice -->\n<!-- /cairn:key twice -->\n'
    + '<!-- cairn:key twice -->\n<!-- /cairn:key twice -->\n');
  assert.throws(() => addEntry(ctx, { date: '2026-11-03', title: 'Deploy', key: 'twice', entries: [] }),
    { code: 'validation', message: 'Journal key appears more than once.' });

  // An item that leaves a code block open would hide every later key, so a keyed add refuses it, and a day that
  // already ends inside an open code block takes no keyed entry.
  assert.throws(() => add(ctx, { key: 'k9', entries: [{ type: null, text: 'x\n```\nfoo' }] }),
    { code: 'validation', message: 'Journal items with a key must close every code block they open.' });
  add(ctx, { title: 'Loose', entries: [{ type: null, text: 'x\n```\nfoo' }] });
  const open = day(ctx);
  assert.throws(() => add(ctx, { title: 'Later', key: 'k9', entries: [{ type: null, text: 'y' }] }),
    {
      code: 'validation',
      message: 'Journal day has an unclosed code block; a keyed entry cannot be found in it safely.',
    });
  assert.equal(day(ctx), open);
  // A closed code block in an item is fine, and its retry still finds the key.
  const closed = { date: '2026-11-05', title: 'Code', key: 'k8', entries: [{ type: null, text: 'a\n```js\nb\n```' }] };
  assert.equal(addEntry(ctx, closed).keyed, 'added');
  assert.equal(addEntry(ctx, closed).keyed, 'unchanged');

  // Markers inside a fenced block are text, not keys.
  fs.writeFileSync(path, '---\ndate: 2026-11-03\n---\n## Deploy\n```\n<!-- cairn:key fenced -->\n```\n');
  const fenced = addEntry(ctx, { date: '2026-11-03', title: 'Deploy', key: 'fenced',
    entries: [{ type: null, text: 'x' }] });
  assert.equal(fenced.keyed, 'added');
});

test('a keyed entry keeps CRLF, links a project and dry-run writes nothing', (t) => {
  const ctx = fixture(t);
  const path = join(ctx.root, 'journal/2026-11-01.md');
  fs.mkdirSync(join(ctx.root, 'journal'));
  fs.writeFileSync(path, '---\r\ndate: 2026-11-01\r\n---\r\n## Deploy\r\n- Manual\r\n');
  add(ctx, { key: 'k', entries: [{ type: null, text: 'First' }] });
  assert.equal(day(ctx), '---\r\ndate: 2026-11-01\r\n---\r\n## Deploy\r\n- Manual\r\n'
    + '<!-- cairn:key k -->\r\n- First\r\n<!-- /cairn:key k -->\r\n');
  const before = day(ctx);
  assert.equal(add(ctx, { key: 'k', entries: [{ type: null, text: 'Second' }] }, { dryRun: true }).keyed, 'updated');
  assert.equal(day(ctx), before);
  add(ctx, { key: 'k', entries: [] });
  assert.equal(day(ctx), before.replace('- First\r\n', ''));

  const project = create(ctx, 'project', { title: 'Keyed' }).entity.id;
  addEntry(ctx, { date: '2026-11-04', title: 'Linked', key: 'k', project, entries: [{ type: null, text: 'A' }] });
  addEntry(ctx, { date: '2026-11-04', title: 'Linked', key: 'k', project, entries: [{ type: null, text: 'B' }] });
  const linked = readFile(ctx, 'journal/2026-11-04.md').text;
  assert.ok(linked.includes(`## Linked\n\n<!-- cairn:project ${project} -->\n\n`
    + '<!-- cairn:key k -->\n- B\n<!-- /cairn:key k -->\n'));
  assert.deepEqual(sections(parseFile(linked).body).map((section) => section.project), [project]);
});

test('journal add --key over the CLI is safe to retry and reports what it did', async (t) => {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const run = (args) => runCli([...args, '--data', data, '--actor', 'owner', '--json'], { home, data, clock });
  const args = ['journal', 'add', '--date', '2026-11-01', '--title', 'Deploy', '--key', 'run-7', '--item', 'Done'];
  const first = await run(args);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.json.data.keyed, 'added');
  const second = await run(args);
  assert.equal(second.json.data.keyed, 'unchanged');
  const third = await run([...args.slice(0, -1), 'Done twice']);
  assert.equal(third.json.data.keyed, 'updated');
  assert.equal((fs.readFileSync(join(data, 'journal/2026-11-01.md'), 'utf8').match(/^- Done/gmu) ?? []).length, 1);
  const bad = await run([...args.slice(0, 6), '--key', 'has space', '--item', 'x']);
  assert.equal(bad.code, 5);
  assert.equal(bad.json.error.code, 'validation');
});

test('the journal page does not show key markers as items', (t) => {
  const ctx = fixture(t);
  add(ctx, { key: 'k', entries: [{ type: null, text: 'Visible' }] });
  const { data } = journalMonthResult(ctx, { month: '2026-11', day: '2026-11-01' });
  const jobs = data.day?.jobs ?? data.selected?.jobs ?? data.jobs;
  assert.ok(Array.isArray(jobs), JSON.stringify(Object.keys(data)));
  assert.deepEqual(jobs.flatMap((job) => job.items), ['Visible']);
});
