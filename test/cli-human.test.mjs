import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardHuman, human, initHuman, statusHuman } from '../cli/output.mjs';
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
    content: { title: 'Card', body: 'Body' } }), 'Card\nc-000001  column: backlog  updated: 2026-11-01 12:00\nBody');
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
  const added = `^First card\\n${id}  column: backlog  updated: 2026-11-01 12:00\\n`;
  assert.match(outputs[1].stdout, new RegExp(added, 'u'));
  assert.equal(outputs[2].stdout, `${id}  backlog  First card\n`);
  assert.match(outputs[3].stdout, new RegExp(`^Backlog \\(1\\)\\n  ${id}  First card\\n`, 'u'));
  assert.match(outputs[4].stdout, /\nCards: backlog 1, doing 0, review 0, done 0\n$/u);
  // --json keeps the full envelope.
  const board = await runCli(['board', '--data', data, '--json'], opts);
  assert.equal(board.json.data.columns[0].cards[0].id, id);
});
