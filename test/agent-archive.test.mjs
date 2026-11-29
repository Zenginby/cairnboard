import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { readEvents } from '../core/events.mjs';
import { addCard } from '../core/card.mjs';
import * as entity from '../core/entity.mjs';
import { create as createProject } from '../core/project.mjs';
import { archiveAgentCards } from '../core/agent-archive.mjs';
import { loadConfig } from '../core/config.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const DAY = 24 * 60 * 60 * 1000;
const ARCHIVE = { key: 'archive', label: 'Archive', role: 'done', hidden: true };

// Cards are created over thirty days of a fixed clock; the final clock reading is day 30.
function fixture(t, { agents = true, archive = true, days } = {}) {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const config = loadConfig(data);
  const open = () => openContext({ mode: 'write', dataDir: data, home, env: {}, clock, actor: 'cli:bot' });
  const setup = open();
  const agentId = createProject(setup, { title: 'Agents work' }).entity.id;
  const otherId = createProject(setup, { title: 'Other work' }).entity.id;
  const next = { ...config, columns: archive ? [...config.columns, ARCHIVE] : config.columns };
  if (agents) next.agents = { project: agentId, ...(days === undefined ? {} : { archiveAfterDays: days }) };
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  const ctx = open();
  const add = (title, project, column) => addCard(ctx, { title, project, column }).entity;
  const cards = {
    old: add('Oldest done', agentId, 'done'),
    todo: add('Old todo', agentId, 'backlog'),
    doing: add('Old doing', agentId, 'doing'),
    other: add('Other done', otherId, 'done'),
    archived: archive ? add('Already archived', agentId, 'archive') : null,
  };
  clock.advance(DAY);
  cards.second = add('Second done', agentId, 'done');
  clock.advance(24 * DAY);
  cards.fresh = add('Fresh done', agentId, 'done');
  clock.advance(5 * DAY);
  const state = (card) => entity.resolve(ctx, 'card', card.id).data.column;
  const run = (args) => runCli(['agent', 'archive', '--actor', 'bot', ...args], { home, data, clock });
  return { ctx, data, home, clock, cards, state, run, agentId, open };
}

test('archives only old finished cards of the agents project, oldest first', (t) => {
  const f = fixture(t);
  const result = archiveAgentCards(f.ctx, { days: 10 });
  assert.deepEqual(result, { days: 10, column: 'archive', moved: [
    { id: f.cards.old.id, title: 'Oldest done' }, { id: f.cards.second.id, title: 'Second done' }] });
  assert.equal(f.state(f.cards.old), 'archive');
  assert.equal(f.state(f.cards.second), 'archive');
  assert.equal(f.state(f.cards.fresh), 'done');
  assert.equal(f.state(f.cards.todo), 'backlog');
  assert.equal(f.state(f.cards.doing), 'doing');
  assert.equal(f.state(f.cards.other), 'done');
  assert.equal(f.state(f.cards.archived), 'archive');
  const moves = readEvents(f.ctx).filter((item) => item.op === 'card.move');
  assert.equal(moves.length, 2);
  assert.deepEqual(moves.map((item) => item.actor), ['cli:bot', 'cli:bot']);
  assert.deepEqual(moves.map((item) => item.to), ['archive', 'archive']);
  // A second run finds nothing.
  assert.deepEqual(archiveAgentCards(f.ctx, { days: 10 }).moved, []);
});

test('the age limit is strict: a card exactly N days old stays', (t) => {
  const f = fixture(t);
  assert.deepEqual(archiveAgentCards(f.ctx, { days: 30 }).moved.map(({ title }) => title), []);
  assert.deepEqual(archiveAgentCards(f.ctx, { days: 29 }).moved.map(({ title }) => title), ['Oldest done']);
});

test('dry run lists the cards and writes nothing', (t) => {
  const f = fixture(t);
  const events = readEvents(f.ctx).length;
  const result = archiveAgentCards(f.ctx, { days: 10, dryRun: true });
  assert.equal(result.moved.length, 2);
  assert.equal(f.state(f.cards.old), 'done');
  assert.equal(readEvents(f.ctx).length, events);
});

test('zero or missing days moves nothing', (t) => {
  const f = fixture(t);
  for (const options of [{ days: 0 }, {}, { days: undefined }]) {
    assert.deepEqual(archiveAgentCards(f.ctx, options).moved, []);
  }
  assert.equal(f.state(f.cards.old), 'done');
});

test('a missing agents project and a missing archive column are errors', (t) => {
  const noProject = fixture(t, { agents: false });
  assert.throws(() => archiveAgentCards(noProject.ctx, { days: 10 }),
    (error) => error.code === 'not_found' && /agents project/iu.test(error.message));
  const noArchive = fixture(t, { archive: false });
  assert.throws(() => archiveAgentCards(noArchive.ctx, { days: 10 }),
    (error) => error.code === 'validation' && /hidden column/iu.test(error.message));
  assert.equal(noArchive.state(noArchive.cards.old), 'done');
});

test('a write error stops the run and keeps the cards already moved', (t) => {
  const f = fixture(t);
  // The second card is claimed by someone else with a live lease, so its move is refused.
  fs.writeFileSync(join(f.data, f.cards.second.path), fs.readFileSync(join(f.data, f.cards.second.path), 'utf8')
    .replace(/^---\n/u, `---\nassignee: someone\nlease: ${new Date(f.clock.now().getTime() + DAY).toISOString()}\n`));
  assert.throws(() => archiveAgentCards(f.open(), { days: 10 }), (error) => error.code === 'claimed');
  assert.equal(f.state(f.cards.old), 'archive');
  assert.equal(f.state(f.cards.second), 'done');
});

test('cli: text output, --json, --dry-run and --days over the setting', async (t) => {
  const f = fixture(t, { days: 10 });
  const preview = await f.run(['--dry-run']);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(preview.stdout, `${f.cards.old.id}  Oldest done\n${f.cards.second.id}  Second done\n`
    + 'would archive 2 cards older than 10 days\n');
  assert.equal(f.state(f.cards.old), 'done');
  const json = await f.run(['--days', '28', '--json']);
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(json.json.data, { moved: [{ id: f.cards.old.id, title: 'Oldest done' },
    { id: f.cards.second.id, title: 'Second done' }], days: 28, column: 'archive' });
  assert.equal(f.state(f.cards.second), 'archive');
  const again = await f.run([]);
  assert.equal(again.stdout, 'archived 0 cards older than 10 days\n');
  // --days overrides the setting: a stricter limit moves the card the setting would have kept.
  const strict = fixture(t, { days: 100 });
  assert.equal((await strict.run([])).stdout, 'archived 0 cards older than 100 days\n');
  const over = await strict.run(['--days', '10']);
  assert.match(over.stdout, /archived 2 cards older than 10 days\n$/u);
});

test('cli: the setting off or --days 0 archives nothing, and bad days are refused', async (t) => {
  const f = fixture(t);
  const off = await f.run([]);
  assert.equal(off.code, 0, off.stderr);
  assert.equal(off.stdout, 'nothing to archive (archive days is off)\n');
  const zero = await f.run(['--days', '0', '--json']);
  assert.deepEqual(zero.json.data, { moved: [], days: 0, column: 'archive' });
  assert.equal(f.state(f.cards.old), 'done');
  for (const bad of ['366', '1.5', 'x', '']) {
    const refused = await f.run(['--days', bad, '--json']);
    assert.equal(refused.code, 2, bad);
    assert.equal(refused.json.error.code, 'usage');
  }
  const anonymous = await runCli(['agent', 'archive', '--days', '5', '--json'],
    { home: f.home, data: f.data, clock: f.clock });
  assert.equal(anonymous.json.error.code, 'actor_required');
});
