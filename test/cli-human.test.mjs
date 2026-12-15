import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { boardHuman, checkHuman, homeHuman, human, initHuman, linkHuman, lintHuman, openHuman, statusHuman }
  from '../cli/output.mjs';
import { writeServerState } from '../server/state.mjs';
import * as fs from '../core/fsx.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const card = (id, column, title, meta = {}) => ({ id, type: 'card', ref: id, meta: { column, position: 'a0',
  acceptance: { done: 0, total: 0 }, ...meta }, content: { title } });

test('lists of cards, projects, notes and research read as a table with the ref first', () => {
  assert.equal(human({ items: [
    card('c-000001', 'backlog', 'First'),
    card('c-000002', 'doing', 'Second', { priority: 'urgent', assignee: 'codex', acceptance: { done: 1, total: 3 } }),
  ] }), 'c-000001  backlog  First\nc-000002  doing    Second  urgent  @codex  1/3');
  const research = { id: null, type: 'research', ref: '@research/a', meta: {},
    content: { title: 'Source', category: 'web' } };
  const note = { id: 'n-1', type: 'note', ref: 'n-1', meta: {}, content: { title: 'Note' } };
  assert.deepEqual(human({ items: [research, note] }).split('\n'), ['@research/a  Source  web', 'n-1          Note']);
  // Items that are not entities keep their one-line form.
  assert.equal(human({ items: ['plain', { type: 'journal', content: { text: 'An entry' } }] }), 'plain\nAn entry');
});

test('one item shows its ref and readable meta instead of a JSON line', () => {
  assert.equal(human({ ...card('c-000001', 'backlog', 'Card', { updated: '2026-11-01T12:00:00.000Z', pinned: false }),
    content: { title: 'Card', body: 'Body' } }),
  'Card\nc-000001  column: backlog  updated: 2026-11-01 12:00 UTC\nBody');
});

test('lists and records in meta read as words or a count, never JSON', () => {
  const note = { id: 'n-1', type: 'note', ref: 'n-1', content: { title: 'Note', body: '' }, meta: {
    kind: 'note', tags: ['alpha', 'beta'], labels: [], backlinks: [{ src_path: 'notes/a.md', line: 3 },
      { src_path: 'notes/b.md', line: 1 }], links: [], parent: null, size: { words: 12, nested: { a: 1 } },
    seen: '2026-11-01T12:00:00+03:00' } };
  assert.equal(human(note).split('\n')[1],
    'n-1  kind: note  tags: alpha, beta  backlinks: 2  size: words 12  seen: 2026-11-01 12:00 +03:00');
});

test('board, status and init have their own short views', () => {
  assert.equal(boardHuman({ columns: [
    { key: 'backlog', label: 'Backlog', cards: [card('c-000001', 'backlog', 'First')], total: 1 },
    { key: 'done', label: 'Done', cards: [card('c-000002', 'done', 'Old')], total: 60 },
    { key: 'review', label: 'Review', cards: [], total: 0 },
  ] }), 'Backlog (1)\n  c-000001  First\nDone (1 of 60)\n  c-000002  Old\nReview (0)\n  -');
  assert.equal(statusHuman({ dataDir: '/data', ephemeral: false,
    counts: { projects: 1, notes: 2, research: 0, cards: { backlog: 3, done: 1 } } }),
  'Data: /data\nProjects: 1  Notes: 2  Research: 0\nCards: backlog 3, done 1');
  const config = { language: 'tr', columns: [{ key: 'a', label: 'A' }, { key: 'b' }] };
  assert.equal(initHuman({ path: '/data', config }, { dryRun: true }),
    'Would initialize /data\nLanguage: tr\nColumns: A, b');
});

test('board, status, init, card add and card list print no JSON without --json', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  const opts = { home, cwd: home, clock: fixedClock('2026-11-01T12:00:00Z') };
  const run = (args) => runCli([...args, '--data', data, '--actor', 'owner'], opts);
  const outputs = [await run(['init', data])];
  outputs.push(await run(['card', 'add', '--title', 'First card']));
  const id = (await runCli(['card', 'list', '--data', data, '--json'], opts)).json.data.items[0].id;
  for (const args of [['card', 'list'], ['board'], ['status']]) outputs.push(await run(args));
  for (const output of outputs) {
    assert.equal(output.code, 0, output.stderr);
    assert.doesNotMatch(output.stdout, /[{}]/u, output.stdout);
  }
  assert.match(outputs[0].stdout, /^Initialized /u);
  const added = `^First card\\n${id}  column: backlog  updated: 2026-11-01 12:00 UTC\\n`;
  assert.match(outputs[1].stdout, new RegExp(added, 'u'));
  assert.equal(outputs[2].stdout, `${id}  backlog  First card\n`);
  assert.match(outputs[3].stdout, new RegExp(`^Backlog \\(1\\)\\n  ${id}  First card\\n`, 'u'));
  assert.match(outputs[4].stdout, /\nCards: backlog 1, doing 0, review 0, done 0\n$/u);
  // --json keeps the full envelope.
  const board = await runCli(['board', '--data', data, '--json'], opts);
  assert.equal(board.json.data.columns[0].cards[0].id, id);
});

test('note show prints backlinks as a count and an unlinked note without them', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  const opts = { home, cwd: home, clock: fixedClock('2026-11-01T12:00:00Z') };
  const run = (args, extra = {}) => runCli([...args, '--data', data, '--actor', 'owner'], { ...opts, ...extra });
  assert.equal((await run(['init', data])).code, 0);
  const target = (await run(['note', 'add', '--title', 'Target', '--json'])).json.data.ref;
  const plain = await run(['note', 'show', target]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /[[\]{}]|backlinks/u, plain.stdout);
  const linked = await run(['note', 'add', '--title', 'Source', '--body', '-'], { stdin: 'See [[Target]]\n' });
  assert.equal(linked.code, 0, linked.stderr);
  const shown = await run(['note', 'show', target]);
  assert.match(shown.stdout, /\n\S+ .*backlinks: 1(?: |\n)/u, shown.stdout);
  assert.doesNotMatch(shown.stdout, /[{}]/u, shown.stdout);
});

test('home lists each section with its count, marks the featured project and names the journal', () => {
  const project = { id: 'p-1', type: 'project', ref: 'p-1', meta: { status: 'active' }, content: { title: 'Acme' } };
  const other = { id: 'p-2', type: 'project', ref: 'p-2', meta: {}, content: { title: 'Orbit' } };
  const note = { id: 'n-1', type: 'note', ref: 'n-1', meta: {}, content: { title: 'Idea' } };
  assert.equal(homeHuman({ pinned: [], openCards: [card('c-000001', 'doing', 'Ship it', { priority: 'urgent' })],
    projects: [project, other], recentNotes: [note], featuredProject: 'p-1', journal: null, journalCount: 0 }), [
    'Pinned (0)', '  -', 'Open cards (1)', '  c-000001  doing  Ship it  urgent',
    'Projects (2)', '  p-1  Acme  featured', '  p-2  Orbit',
    'Recent notes (1)', '  n-1  Idea', 'Journal: -'].join('\n'));
  const journal = { id: null, type: 'journal', ref: '@journal/2026-11-01', meta: {},
    content: { title: '2026-11-01', body: 'x' } };
  assert.match(homeHuman({ pinned: [note], openCards: [], projects: [], recentNotes: [], journal }),
    /^Pinned \(1\)\n {2}n-1 {2}Idea\n[^]*\nJournal: 2026-11-01$/u);
  // --compact items are already lines.
  assert.equal(homeHuman({ pinned: [], openCards: ['c-1\tdoing\t-\t-\t0/0\tShip it'], projects: ['Acme'],
    recentNotes: [], journal: '2026-11-01' }),
  ['Pinned (0)', '  -', 'Open cards (1)', '  c-1\tdoing\t-\t-\t0/0\tShip it', 'Projects (1)', '  Acme',
    'Recent notes (0)', '  -', 'Journal: 2026-11-01'].join('\n'));
  // A compact row whose last field cleaned down to nothing keeps its last tab, so scripts still get six fields.
  assert.equal(homeHuman({ pinned: [], openCards: ['c-2\tdoing\t-\t-\t0/0\t'], projects: [], recentNotes: [],
    journal: null }).split('\n')[3], '  c-2\tdoing\t-\t-\t0/0\t');
});

test('wiki lint and wiki check print one row per finding and the counts', () => {
  assert.equal(lintHuman({ findings: [
    { code: 'broken_link', severity: 'warn', path: 'notes/a.md', line: 10, target: 'Missing',
      content: { excerpt: '[[Missing]]' } },
    { code: 'ambiguous_link', severity: 'warn', path: 'notes/b.md', line: 2, target: 'Go',
      candidates: ['tools/go.md', 'notes/go.md'] },
    { code: 'invalid_validity', severity: 'warn', path: 'notes/c.md', target: 'valid_from',
      content: { excerpt: '2026-13-01' } },
    { code: 'orphan', severity: 'info', path: 'projects/p.md' },
  ], counts: { error: 0, warn: 3, info: 1 } }), [
    'notes/a.md:10  warn  broken_link       Missing',
    'notes/b.md:2   warn  ambiguous_link    Go  (tools/go.md, notes/go.md)',
    'notes/c.md     warn  invalid_validity  valid_from  2026-13-01',
    'projects/p.md  info  orphan',
    '0 errors, 3 warnings, 1 info'].join('\n'));
  // Only a link finding drops its excerpt; a lesson that starts with a link keeps its text.
  assert.equal(lintHuman({ findings: [{ code: 'unprocessed_lesson', severity: 'info', path: 'journal/a.md', line: 3,
    content: { excerpt: '[[Tool]] breaks' } }], counts: { info: 1 } }),
  'journal/a.md:3  info  unprocessed_lesson  [[Tool]] breaks\n0 errors, 0 warnings, 1 info');
  // A field finding names the field as its target and keeps the value to fix, even when it looks like a link.
  assert.equal(lintHuman({ findings: [{ code: 'invalid_validity', severity: 'warn', path: 'notes/d.md',
    target: 'valid_from', content: { excerpt: '[[Date]]' } }], counts: { warn: 1 } }),
  'notes/d.md  warn  invalid_validity  valid_from  [[Date]]\n0 errors, 1 warning, 0 info');
  assert.equal(lintHuman({ findings: [], counts: { error: 0, warn: 0, info: 0 } }),
    'No findings.\n0 errors, 0 warnings, 0 info');
  assert.equal(checkHuman({ errors: [{ rule: 'required', detail: 'Missing field: title.', field: 'title' }],
    warnings: [{ rule: 'links', detail: 'Link target not found.', line: 7, content: { target: 'Gone' } }] }), [
    'error  required  Missing field: title.',
    'warn   links     line 7: Link target not found.  Gone',
    '1 error, 1 warning'].join('\n'));
  assert.equal(checkHuman({ errors: [], warnings: [] }), 'No problems found.\n0 errors, 0 warnings');
});

test('open and mentions --link say what happened in a line', () => {
  assert.equal(openHuman({ url: 'http://127.0.0.1:4322/' }), 'Opened http://127.0.0.1:4322/');
  assert.equal(openHuman({}), 'Opened the web interface');
  assert.equal(linkHuman({ path: 'notes/a.md', revision: 'abc', seq: 4, dryRun: false, warnings: [] }, 'notes/a.md:3'),
    'Linked the mention at notes/a.md:3\nRevision: abc');
  const preview = { path: 'notes/a.md', revision: 'abc', seq: null, dryRun: true, warnings: ['rule:links'] };
  assert.equal(linkHuman(preview, 'notes/a.md:3'),
    'Would link the mention at notes/a.md:3\nRevision: abc\nWarnings: rule:links');
});

test('home, wiki lint, wiki check, open and mentions --link print no JSON without --json', async (t) => {
  const home = tempDir(t), data = tempDir(t);
  const opts = { home, cwd: home, clock: fixedClock('2026-11-01T12:00:00Z') };
  const run = (args, extra = {}) => runCli([...args, '--data', data, '--actor', 'owner'], { ...opts, ...extra });
  assert.equal((await run(['init', data])).code, 0);
  assert.equal((await run(['card', 'add', '--title', 'First card'])).code, 0);
  const target = (await run(['note', 'add', '--title', 'Target', '--json'])).json.data.ref;
  fs.writeFileSync(join(data, 'notes', 'source.md'), '---\ntitle: Source\n---\nTarget here.\nSee [[Missing]].\n');
  const { url } = writeServerState({ home, env: {}, port: 4322, instance: 'run-cccccccccccccccc' });
  const outputs = {
    home: await run(['home']), lint: await run(['wiki', 'lint']),
    check: await run(['wiki', 'check', 'notes/source.md']),
    open: await run(['open'], { openBrowser: () => {}, isAlive: () => true }),
    link: await run(['mentions', target, '--link', 'notes/source.md:4'], { isTTY: true, stdin: 'yes\n' }),
  };
  for (const [name, output] of Object.entries(outputs)) {
    assert.equal(output.code, 0, `${name}: ${output.stderr}`);
    assert.doesNotMatch(output.stdout, /[{}]/u, `${name}: ${output.stdout}`);
  }
  assert.match(outputs.home.stdout, /\nOpen cards \(1\)\n {2}\S+ {2}backlog {2}First card\n/u);
  assert.match(outputs.lint.stdout, /^notes\/source\.md:5 +warn +broken_link +Missing$/mu);
  assert.match(outputs.check.stdout,
    /^warn +links +line 5: Link target not found\. {2}Missing\n0 errors, 1 warning\n$/u);
  assert.equal(outputs.open.stdout, `Opened ${url}\n`);
  assert.match(outputs.link.stdout, /^Linked the mention at notes\/source\.md:4\nRevision: \S+\n/u);
  assert.equal(fs.readFileSync(join(data, 'notes', 'source.md'), 'utf8').split('\n')[3], '[[target|Target]] here.');
  // --json keeps the full envelope.
  const lint = await runCli(['wiki', 'lint', '--data', data, '--json'], opts);
  assert.deepEqual(Object.keys(lint.json.data), ['findings', 'counts']);
  const homeJson = await runCli(['home', '--data', data, '--json'], opts);
  assert.equal(homeJson.json.data.openCards[0].content.title, 'First card');
  assert.equal(homeJson.json.data.human, undefined);
  const compact = await run(['home', '--compact']);
  assert.match(compact.stdout, /\nOpen cards \(1\)\n {2}\S+\tbacklog\t-\t-\t0\/0\tFirst card\n/u);
  const check = await runCli(['wiki', 'check', 'notes/source.md', '--data', data, '--json'], opts);
  assert.deepEqual(check.json.data, { errors: [], warnings: [{ rule: 'links', detail: 'Link target not found.', line: 5,
    content: { target: 'Missing' } }] });
  const open = await runCli(['open', '--json'], { ...opts, openBrowser: () => {}, isAlive: () => true });
  assert.deepEqual(open.json, { v: 1, ok: true, data: { url }, warnings: [] });
  fs.writeFileSync(join(data, 'notes', 'other.md'), '---\ntitle: Other\n---\nTarget again.\n');
  const dry = await run(['mentions', target, '--link', 'notes/other.md:4', '--dry-run']);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /^Would link the mention at notes\/other\.md:4\nRevision: \S+\n$/u);
  // The location echoes the --link argument without hidden characters, as the confirmation prompt does.
  fs.writeFileSync(join(data, 'notes', 'o\u202eher.md'), '---\ntitle: Hidden\n---\nTarget again.\n');
  const hidden = await run(['mentions', target, '--link', 'notes/o\u202eher.md:4', '--dry-run']);
  assert.equal(hidden.code, 0, hidden.stderr);
  assert.match(hidden.stdout, /^Would link the mention at notes\/oher\.md:4\n/u);
  const dryJson = await run(['mentions', target, '--link', 'notes/other.md:4', '--dry-run', '--json']);
  assert.equal(dryJson.json.data.dryRun, true);
  assert.equal(dryJson.json.data.path, 'notes/other.md');
});
