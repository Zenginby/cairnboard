import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openContext } from '../core/context.mjs';
import { addCard, claimCard, commentCard, doneCard, moveCard } from '../core/card.mjs';
import { resolve, update } from '../core/entity.mjs';
import { addEntry } from '../core/journal.mjs';
import { readEvents } from '../core/events.mjs';
import { reconcileExternal } from '../core/changes.mjs';
import { notificationsView } from '../cli/views.mjs';
import { awaySummary } from '../server/away.mjs';
import { createApi } from '../server/api.mjs';
import { awayResult } from '../server/read.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const start = '2026-11-20T10:00:00.000Z';

function fixture(t) {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-20T09:00:00Z');
  seedDataDir(dataDir, { home, register: false });
  const configPath = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.agents = { project: 'p-000001' };
  const save = () => writeFileSync(configPath, JSON.stringify(config));
  save();
  mkdirSync(join(dataDir, 'projects'), { recursive: true });
  writeFileSync(join(dataDir, 'projects/helpers.md'), '---\nid: p-000001\ntitle: Helpers\n---\n');
  const options = { dataDir, home, clock, env: {} };
  const open = () => openContext({ ...options, mode: 'read' });
  const actor = (name = 'cli:worker') => openContext({ ...options, mode: 'write', actor: name });
  const add = (title, fields = {}) => addCard(actor(), { title, column: 'backlog', ...fields }).entity.id;
  const summary = (since = start) => {
    const ctx = open();
    return awaySummary(ctx, { since, attention: notificationsView(ctx) });
  };
  return { open, actor, add, summary, clock, config, save, dataDir };
}

test('empty, future, clipped and disabled windows have empty groups', (t) => {
  const f = fixture(t);
  const empty = { jobs: { finished: { count: 0, items: [] },
    failed: { count: 0, items: [] } },
    moved: { count: 0, items: [] }, decisions: { count: 0, items: [] } };
  assert.deepEqual(f.summary(), { since: start, trail: true, ...empty });
  assert.deepEqual(f.summary('2026-11-20T08:00:00Z'), { since: '2026-11-20T08:00:00.000Z', trail: true, ...empty });
  assert.deepEqual(f.summary('2025-01-01T00:00:00Z'), { since: '2026-10-21T09:00:00.000Z', trail: true, ...empty });
  f.config.features = { changeTrail: false };
  f.save();
  assert.deepEqual(f.summary(), { since: start, trail: false, ...empty });
});

test('away jobs agree with notifications and moves exclude owner, renewed claims and round trips', (t) => {
  const f = fixture(t);
  const finished = f.add('Finished', { project: 'p-000001' });
  const failed = f.add('Failed');
  const web = f.add('Owner move'), renewed = f.add('Renewed'), roundTrip = f.add('Round trip');
  const moved = f.add('Moved'), claimed = f.add('Claimed');
  const webFinished = f.add('Owner finished', { project: 'p-000001' });
  claimCard(f.actor(), renewed);
  f.clock.advance(7200000);
  doneCard(f.actor(), finished);
  update(f.actor(), 'card', failed, { tags: ['failed'] });
  moveCard(f.actor('web:owner'), web, { column: 'doing' });
  claimCard(f.actor(), renewed, { renew: true });
  moveCard(f.actor(), roundTrip, { column: 'doing' });
  moveCard(f.actor(), roundTrip, { column: 'backlog' });
  moveCard(f.actor(), moved, { column: 'doing' });
  claimCard(f.actor(), claimed);
  doneCard(f.actor('web:owner'), webFinished);
  const summary = f.summary();
  assert.equal(f.summary('2026-11-21T00:00:00Z').jobs.finished.count, 0);
  const attention = notificationsView(f.open()).items.filter((item) => item.card.id !== webFinished);
  assert.deepEqual(summary.jobs.finished.items, attention.filter((item) => item.kind === 'finished'));
  assert.deepEqual(summary.jobs.failed.items, attention.filter((item) => item.kind === 'failed'));
  assert.deepEqual(new Set(summary.moved.items.map((item) => item.id)), new Set([moved, claimed]));
  assert.equal(summary.moved.items.find((item) => item.id === claimed).from, 'Backlog');
  assert.equal(summary.moved.items.find((item) => item.id === moved).to, 'Doing');
});

test('journal decisions compare the first preimage by occurrence, with same-day pruning fallback', (t) => {
  const f = fixture(t);
  const add = (date, texts) => addEntry(f.actor(), { date, title: 'Work',
    entries: texts.map((text) => ({ type: 'decision', text })) });
  add('2026-11-20', ['Existing', 'Repeated']);
  f.clock.advance(7200000);
  add('2026-11-20', ['Repeated', 'New']);
  add('2026-11-21', ['Later day']);
  assert.deepEqual(f.summary().decisions, { count: 3, items: [
    { date: '2026-11-21', text: 'Later day' }, { date: '2026-11-20', text: 'New' },
    { date: '2026-11-20', text: 'Repeated' },
  ] });
  const event = readEvents(f.open()).find((event) => event.op === 'journal.add' && event.ts >= start);
  unlinkSync(join(f.dataDir, '.cairn/history', event.tx + '.json'));
  assert.deepEqual(f.summary().decisions.items.map((item) => item.text),
    ['Later day', 'New', 'Repeated', 'Repeated', 'Existing']);
});

test('away API validates an ISO timestamp before opening the folder', async (t) => {
  const f = fixture(t);
  const api = createApi({ open: f.open, render: () => assert.fail('No rendering for away') });
  const request = async (url, handler = api) => {
    let body;
    const res = { setHeader() {}, end(value) { body = JSON.parse(value); } };
    assert.equal(await handler({ url, method: 'GET' }, res, '/api/away'), true);
    return { status: res.statusCode, body };
  };
  const invalid = createApi({ open: () => assert.fail('Invalid since must not open the folder') });
  for (const query of ['', '?since=1', '?since=tomorrow', '?since=2026-02-30T00:00:00Z', '?since=2026-11-20']) {
    const response = await request('/api/away' + query, invalid);
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'validation');
  }
  const response = await request('/api/away?since=' + encodeURIComponent(start));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, f.summary());
});

test('external journal edits use the retained before text for the same day', (t) => {
  const f = fixture(t);
  addEntry(f.actor(), { date: '2026-11-20', title: 'Work', entries: [{ type: 'decision', text: 'Old' }] });
  reconcileExternal(f.actor());
  f.clock.advance(7200000);
  const path = join(f.dataDir, 'journal/2026-11-20.md');
  writeFileSync(path, readFileSync(path, 'utf8') + '- **Decision:** New externally\n');
  reconcileExternal(f.actor());
  assert.deepEqual(f.summary().decisions.items, [{ date: '2026-11-20', text: 'New externally' }]);
});

test('the bell stays capped at 50 while away counts include older failed cards', (t) => {
  const f = fixture(t);
  f.clock.advance(7200000);
  const events = [];
  mkdirSync(join(f.dataDir, 'cards'), { recursive: true });
  mkdirSync(join(f.dataDir, '.cairn/events'), { recursive: true });
  for (let n = 0; n < 55; n++) {
    const id = 'c-1000' + String(n).padStart(2, '0');
    const path = `cards/card-${n}.md`;
    const ts = new Date(Date.parse(start) + n * 1000).toISOString();
    writeFileSync(join(f.dataDir, path), `---\nid: ${id}\ntitle: Job ${n}\ncolumn: doing\ntags: [failed]\n`
      + `updated: "${ts}"\n---\n`);
    events.push({ v: 1, seq: n + 1, ts, actor: 'cli:worker', op: 'card.update', target: id, rev: null,
      targets: [{ path, target: id, rev: null }] });
  }
  writeFileSync(join(f.dataDir, '.cairn/events/2026-11.jsonl'),
    events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  const bell = notificationsView(f.open());
  assert.deepEqual([bell.items.length, bell.total], [50, 55]);
  const all = notificationsView(f.open(), null, null, { limit: Infinity });
  assert.deepEqual([all.items.length, all.total], [55, 55]);
  assert.deepEqual(all.items.slice(0, 50), bell.items);
  assert.equal(all.items.at(-1).card.title, 'Job 0');
  assert.equal(all.items.at(-1).kind, 'failed');
  const { failed } = awayResult(f.open(), start).data.jobs;
  assert.deepEqual(failed, { count: 55, items: bell.items.slice(0, 5) });
});

test('journal decisions survive real pruning, exclude web additions and retain only current occurrences', (t) => {
  const f = fixture(t);
  const add = (actor, date, text) => addEntry(f.actor(actor), { date, title: 'Work',
    entries: [{ type: 'decision', text }] });
  f.clock.advance(7200000);
  add('cli:worker', '2026-11-20', 'Pruned agent');
  add('web:owner', '2026-11-19', 'Older owner');
  add('web:owner', '2026-11-21', 'Pruned owner only');
  const id = f.add('Other writes');
  for (let n = 0; n < 51; n++) update(f.actor(), 'card', id, { now: String(n) });
  add('web:owner', '2026-11-20', 'Web addition');
  add('cli:worker', '2026-11-20', 'Repeated');
  add('web:owner', '2026-11-20', 'Repeated');
  add('cli:worker', '2026-11-20', 'Removed');
  const path = join(f.dataDir, 'journal/2026-11-20.md');
  reconcileExternal(f.actor());
  writeFileSync(path, readFileSync(path, 'utf8').replace(/^- .*Removed\n/mu, ''));
  reconcileExternal(f.actor());
  assert.deepEqual(f.summary().decisions.items.map((item) => item.text), ['Repeated', 'Pruned agent']);
});

test('moves stop at the first later web move and include column updates only when the start is known', (t) => {
  const f = fixture(t);
  const moved = f.add('Moved'), updated = f.add('Updated'), ordinary = f.add('Ordinary');
  const pruned = f.add('Pruned');
  moveCard(f.actor(), pruned, { column: 'doing' });
  f.clock.advance(7200000);
  moveCard(f.actor(), moved, { column: 'doing' });
  moveCard(f.actor('web:owner'), moved, { column: 'done' });
  moveCard(f.actor('web:owner'), moved, { column: 'backlog' });
  update(f.actor(), 'card', updated, { column: 'doing' });
  update(f.actor(), 'card', ordinary, { now: 'Still here' });
  doneCard(f.actor(), pruned);
  const event = readEvents(f.open()).find((event) => event.op === 'card.done' && event.target === pruned);
  unlinkSync(join(f.dataDir, '.cairn/history', event.tx + '.json'));
  const { items } = f.summary().moved;
  assert.deepEqual(new Set(items.map((item) => item.id)), new Set([moved, updated, pruned]));
  assert.equal(items.find((item) => item.id === moved).to, 'Doing');
  assert.equal(items.find((item) => item.id === updated).from, 'Backlog');
  assert.equal(items.find((item) => item.id === pruned).from, 'Doing');
});

for (const changeContent of [true, false]) test(`a move ends where someone else took over, and a later finish is not
credited to an earlier edit (kept content: ${changeContent})`, (t) => {
  const f = fixture(t);
  f.config.features = { changeContent };
  f.save();
  const file = f.add('File move'), edited = f.add('Only edited');
  reconcileExternal(f.actor());
  f.clock.advance(7200000);
  moveCard(f.actor(), file, { column: 'doing' });
  update(f.actor(), 'card', edited, { now: 'Reading' });
  reconcileExternal(f.actor());
  for (const id of [file, edited]) {
    const path = join(f.dataDir, resolve(f.open(), 'card', id).path);
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^column: .*$/mu, 'column: done'));
  }
  reconcileExternal(f.actor());
  const { items } = f.summary().moved;
  assert.deepEqual(items.map(({ id, from, to }) => [id, from, to]), [[file, 'Backlog', 'Doing']]);
});

test('a file move recorded after a later comment still ends the agent move where the agent left it', (t) => {
  const f = fixture(t);
  const id = f.add('Covered move');
  reconcileExternal(f.actor());
  f.clock.advance(7200000);
  moveCard(f.actor(), id, { column: 'doing' });
  reconcileExternal(f.actor());
  const path = join(f.dataDir, resolve(f.open(), 'card', id).path);
  writeFileSync(path, readFileSync(path, 'utf8').replace(/^column: .*$/mu, 'column: done'));
  commentCard(f.actor('web:owner'), id, 'Done by hand');
  f.clock.advance(1000);
  reconcileExternal(f.actor());
  assert.ok(readEvents(f.open()).some((event) => event.overwrittenBy));
  assert.deepEqual(f.summary().moved.items.map(({ from, to }) => [from, to]), [['Backlog', 'Doing']]);
});

test('the last finishing event determines whether an agent finished the job', (t) => {
  const f = fixture(t);
  const owner = f.add('Owner', { project: 'p-000001' });
  const moved = f.add('Owner move', { project: 'p-000001' });
  const agent = f.add('Agent', { project: 'p-000001' });
  f.clock.advance(7200000);
  for (const id of [owner, moved, agent]) doneCard(f.actor(), id);
  doneCard(f.actor('web:owner'), owner);
  moveCard(f.actor('web:owner'), moved, { column: 'doing' });
  moveCard(f.actor('web:owner'), moved, { column: 'done' });
  moveCard(f.actor('web:owner'), agent, { column: 'doing' });
  moveCard(f.actor(), agent, { column: 'done' });
  assert.deepEqual(f.summary().jobs.finished.items.map((item) => item.card.id), [agent]);
});
