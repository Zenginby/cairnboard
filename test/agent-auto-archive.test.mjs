import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { readEvents } from '../core/events.mjs';
import { CairnError } from '../core/errors.mjs';
import { addCard } from '../core/card.mjs';
import * as entity from '../core/entity.mjs';
import { create as createProject } from '../core/project.mjs';
import { autoArchiveAgentCards } from '../core/agent-archive.mjs';
import { loadConfig } from '../core/config.mjs';
import { createAutoArchive } from '../server/auto-archive.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const DAY = 24 * 60 * 60 * 1000;
const ARCHIVE = { key: 'archive', label: 'Archive', role: 'done', hidden: true };

// Two old finished agent cards (30 and 29 days), a fresh one, an old card of another project and an open agent card.
function fixture(t, { days = 10, archive = true } = {}) {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const open = (mode = 'write') => openContext({ mode, dataDir: data, home, env: {}, clock, actor: 'cli:bot' });
  const setup = open();
  const agentId = createProject(setup, { title: 'Agents work' }).entity.id;
  const otherId = createProject(setup, { title: 'Other work' }).entity.id;
  const setConfig = (patch) => {
    const config = loadConfig(data);
    fs.writeFileSync(file, JSON.stringify({ ...config, ...patch(config) }, null, 2) + '\n');
  };
  setConfig((config) => ({ columns: archive ? [...config.columns, ARCHIVE] : config.columns,
    agents: { project: agentId, ...(days ? { archiveAfterDays: days } : {}) } }));
  const ctx = open();
  const add = (title, project, column) => addCard(ctx, { title, project, column }).entity;
  const cards = { old: add('Oldest done', agentId, 'done'), other: add('Other done', otherId, 'done') };
  clock.advance(DAY);
  cards.second = add('Second done', agentId, 'done');
  cards.open = add('Open agent card', agentId, 'doing');
  cards.otherOpen = add('Open other card', otherId, 'doing');
  clock.advance(24 * DAY);
  cards.fresh = add('Fresh done', agentId, 'done');
  clock.advance(5 * DAY);
  const state = (card) => entity.resolve(open('read'), 'card', card.id).data.column;
  const cli = (args) => runCli([...args, '--actor', 'bot', '--json'], { home, data, clock });
  return { data, home, clock, cards, state, cli, open, setConfig, agentId };
}

test('the automatic run uses the saved setting and reports what it moved', (t) => {
  const f = fixture(t);
  const result = autoArchiveAgentCards(f.open());
  assert.deepEqual(result.moved.map(({ title }) => title), ['Oldest done', 'Second done']);
  assert.equal(result.skipped, null);
  assert.equal(f.state(f.cards.old), 'archive');
  assert.equal(f.state(f.cards.fresh), 'done');
  assert.equal(f.state(f.cards.other), 'done');
});

test('the automatic run does nothing when the setting is 0 or unset, or in a dry run', (t) => {
  const off = fixture(t, { days: 0 });
  assert.deepEqual(autoArchiveAgentCards(off.open()), { moved: [], skipped: null });
  assert.equal(off.state(off.cards.old), 'done');
  const dry = fixture(t);
  assert.deepEqual(autoArchiveAgentCards(dry.open('dry-run')), { moved: [], skipped: null });
  assert.equal(dry.state(dry.cards.old), 'done');
});

test('the automatic run never throws: a missing project or archive column is skipped quietly', (t) => {
  const noColumn = fixture(t, { archive: false });
  assert.deepEqual(autoArchiveAgentCards(noColumn.open()), { moved: [], skipped: 'validation' });
  const noProject = fixture(t);
  noProject.setConfig(() => ({ agents: { project: 'p-999999', archiveAfterDays: 10 } }));
  assert.deepEqual(autoArchiveAgentCards(noProject.open()), { moved: [], skipped: 'not_found' });
  // A concurrent write is a conflict: the run stops quietly and the rest waits for the next run; so does any error.
  const raced = fixture(t);
  const conflict = () => { throw new CairnError('conflict', 'Revision mismatch.'); };
  assert.deepEqual(autoArchiveAgentCards(raced.open(), { archive: conflict }), { moved: [], skipped: 'conflict' });
  const broken = () => { throw new Error('disk full'); };
  const failed = autoArchiveAgentCards(raced.open(), { archive: broken });
  assert.deepEqual([failed.moved, failed.skipped, failed.error.message], [[], 'error', 'disk full']);
  assert.equal(raced.state(raced.cards.old), 'done');
});

test('card done and card move into a done column run the archive for agent cards only', async (t) => {
  const f = fixture(t);
  const other = await f.cli(['card', 'done', f.cards.otherOpen.id]);
  assert.equal(other.code, 0, other.stdout);
  assert.equal(f.state(f.cards.old), 'done', 'another project does not trigger it');
  const dry = await f.cli(['card', 'done', f.cards.open.id, '--dry-run']);
  assert.equal(dry.code, 0, dry.stdout);
  assert.equal(f.state(f.cards.old), 'done', 'a dry run does not trigger it');
  const done = await f.cli(['card', 'done', f.cards.open.id]);
  assert.equal(done.code, 0, done.stdout);
  assert.equal(f.state(f.cards.open), 'done', 'the card just finished is fresh and stays');
  assert.equal(f.state(f.cards.old), 'archive');
  assert.equal(f.state(f.cards.second), 'archive');

  const g = fixture(t);
  assert.equal((await g.cli(['card', 'move', g.cards.open.id, 'review'])).code, 0);
  assert.equal(g.state(g.cards.old), 'done', 'a move to a doing column does not trigger it');
  assert.equal((await g.cli(['card', 'move', g.cards.open.id, 'done'])).code, 0);
  assert.equal(g.state(g.cards.old), 'archive');

  const h = fixture(t);
  assert.equal((await h.cli(['card', 'update', h.cards.open.id, '--column', 'done'])).code, 0);
  assert.equal(h.state(h.cards.old), 'archive', 'card update --column done triggers it too');
});

test('a failed automatic run never fails the command that triggered it', async (t) => {
  const f = fixture(t, { archive: false });
  const done = await f.cli(['card', 'done', f.cards.open.id]);
  assert.equal(done.code, 0, done.stdout);
  assert.equal(done.json.ok, true);
  assert.equal(f.state(f.cards.open), 'done');
});

test('the server runs the archive at start and then once an hour, and survives errors', async (t) => {
  const f = fixture(t);
  const timers = [];
  const errors = [];
  let opens = 0;
  const auto = createAutoArchive({
    openWrite: () => {
      opens++;
      if (opens === 2) throw new Error('disk failure');
      if (opens === 3) throw new CairnError('not_found', 'No data folder.');
      return f.open();
    },
    setInterval: (fn, ms) => {
      const timer = { fn, ms, unref() { this.unrefed = true; } };
      timers.push(timer);
      return timer;
    },
    clearInterval: (timer) => { timer.cleared = true; },
    log: (error) => errors.push(error),
  });
  await auto.ready;
  assert.equal(f.state(f.cards.old), 'archive', 'the start run archived the old cards');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60 * 60 * 1000);
  assert.equal(timers[0].unrefed, true);
  timers[0].fn();
  assert.equal(errors.length, 1, 'an error is logged, not thrown');
  timers[0].fn();
  assert.equal(errors.length, 1, 'a data folder that is not there yet stays quiet');
  timers[0].fn();
  assert.equal(opens, 4);
  auto.close();
  assert.equal(timers[0].cleared, true);
});

test('the server archive writes as system:archive', async (t) => {
  const f = fixture(t);
  const auto = createAutoArchive({ openWrite: () => openContext({ mode: 'write', dataDir: f.data, home: f.home,
    env: {}, clock: f.clock, actor: 'system:archive' }), setInterval: () => ({}), clearInterval: () => {},
  log: (error) => { throw error; } });
  await auto.ready;
  assert.equal(f.state(f.cards.old), 'archive');
  const moves = readEvents(f.open('read')).filter((event) => event.op === 'card.move');
  assert.deepEqual([...new Set(moves.map((event) => event.actor))], ['system:archive']);
});
