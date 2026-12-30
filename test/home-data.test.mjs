import assert from 'node:assert/strict';
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { boardView } from '../cli/views.mjs';
import { openContext } from '../core/context.mjs';
import { __setFsHooks } from '../core/fsx.mjs';
import { refresh } from '../core/index.mjs';
import { heatCuts, heatLevel, homeJournal } from '../server/home.mjs';
import { createRead } from '../server/read.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const today = '2027-01-02';
const jobs = (count) => Array.from({ length: count }, (_, i) => `## Job ${i + 1}\n`).join('');

function fixture(t, { zone = 'UTC', instant = '2027-01-02T12:00:00Z' } = {}) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  const dataDir = tempDir(t);
  seedDataDir(dataDir, { register: false });
  const put = (path, data, body = '') => {
    mkdirSync(dirname(join(dataDir, path)), { recursive: true });
    writeFileSync(join(dataDir, path), `---\n${Object.entries(data)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n${body}`);
  };
  const configPath = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const open = () => openContext({ mode: 'read', dataDir, home: dataDir, env: {}, clock: fixedClock(instant) });
  const read = (ctx) => createRead({ open: () => ctx, render: () => ({ html: '' }) });
  return {
    dataDir, put, open, read,
    day: (date, body, path = date) => put(`journal/${path}.md`, { date }, body),
    configure: (options) => writeFileSync(configPath, JSON.stringify({ ...config, ...options })),
  };
}

function journalOpens(t, dataDir) {
  const reads = new Map();
  __setFsHooks({ openSync(path, ...args) {
    const name = relative(dataDir, path).split(sep).join('/');
    if (name.startsWith('journal/')) reads.set(name, (reads.get(name) ?? 0) + 1);
    return openSync(path, ...args);
  } });
  t.after(() => __setFsHooks());
  return reads;
}

test('heat cuts use nearest-rank quartiles once eight days are recorded', () => {
  assert.deepEqual(heatCuts([]), [2, 5, 9]);
  assert.deepEqual(heatCuts([1, 2, 3, 4, 5, 6, 7]), [2, 5, 9]);
  assert.deepEqual(heatCuts([8, 7, 6, 5, 4, 3, 2, 1]), [2, 4, 6]);
  assert.deepEqual([1, 2, 3, 6, 7, 40].map((n) => heatLevel(n, [2, 4, 6])), [1, 1, 2, 3, 4, 4]);
  assert.equal(heatLevel(3, heatCuts(Array(20).fill(3))), 1);
});

test('Home groups recorded days and previews the last six jobs in reverse file order', async (t) => {
  const f = fixture(t, { zone: 'America/Los_Angeles', instant: '2027-01-03T02:00:00Z' });
  f.day(today, jobs(6));
  f.day(today, '## Extra\tjob\u200B\n\n```md\n## Fenced heading\n```', 'extra');
  f.put('journal/2027-01-01.md', { date: '2027-02-30' }, '# Empty day');
  f.day('2027-01-03', jobs(15));
  const ctx = f.open();
  const { days, recent, warnings } = homeJournal(ctx, today);
  assert.equal(days.length, 35);
  assert.equal(days[0].date, '2026-11-30');
  assert.equal(days.filter((day) => day.today).length, 1);
  assert.deepEqual(days.filter((day) => day.future),
    [{ date: '2027-01-03', jobs: null, level: 0, today: false, future: true }]);
  assert.deepEqual(days.at(-2), { date: today, jobs: 7, level: 3, today: true, future: false });
  assert.deepEqual(days.at(-3), { date: '2027-01-01', jobs: 0, level: 1, today: false, future: false });
  assert.deepEqual(recent, [
    { date: today, jobs: ['Extra job', 'Job 6', 'Job 5', 'Job 4', 'Job 3', 'Job 2'], total: 7 },
    { date: '2027-01-01', jobs: [], total: 0 },
  ]);
  assert.deepEqual(warnings, []);
  const result = await f.read(ctx).home();
  assert.equal(result.data.today, today);
  assert.deepEqual(result.data.heat, days);
  assert.deepEqual(result.data.recentDays, recent);
  assert.equal(result.data.agentJobs, null);
  assert.deepEqual(result.data.overall, { total: 0, done: 0, doing: 0, todo: 0 });
});

test('web Home counts distinct dated journal days rather than files', async (t) => {
  const f = fixture(t);
  f.day(today, jobs(1));
  f.day(today, jobs(2), 'same-day');
  f.put('journal/undated.md', { title: 'Undated entry' });
  const { data } = await f.read(f.open()).home();
  assert.equal(data.journalCount, 1);
  assert.equal(data.heat.find((day) => day.today).jobs, 3);
});

test('the calendar starts four weeks before the Monday of this week on every day of the week', (t) => {
  const ctx = fixture(t).open();
  const first = (day) => homeJournal(ctx, day).days[0].date;
  assert.deepEqual(['2027-01-03', '2027-01-04', '2027-01-10'].map(first), ['2026-11-30', '2026-12-07', '2026-12-07']);
});

test('recorded days without a job count for the cuts', (t) => {
  const f = fixture(t);
  for (let n = 20; n <= 25; n++) f.day(`2026-12-${n}`, '# No job');
  f.day('2026-12-26', jobs(1));
  f.day('2026-12-27', jobs(2));
  const { days } = homeJournal(f.open(), today);
  assert.equal(days.find((day) => day.date === '2026-12-26').level, 4, 'the cuts are 0, 0 and 0');
});

test('the cuts include today and the preceding 83 days and exclude future and damaged files', async (t) => {
  const f = fixture(t);
  f.day('2026-10-03', jobs(40));
  f.day('2026-10-10', jobs(40));
  f.day('2026-10-11', jobs(4));
  for (let n = 1; n <= 4; n++) f.day(`2026-12-2${n}`, jobs(n));
  f.day('2026-12-25', jobs(4));
  f.day('2026-12-31', jobs(5));
  f.day(today, jobs(7));
  f.day('2027-01-03', jobs(40));
  writeFileSync(join(f.dataDir, 'journal/2026-10-09.md'), '---\ndate: [\n---\n## Broken\n');
  const ctx = f.open();
  const reader = f.read(ctx);
  assert.ok(!(await reader.home()).warnings.includes('journal_unreadable'), 'old damage stays silent');
  writeFileSync(join(f.dataDir, 'journal/2027-01-01.md'), '---\ndate: [\n---\n## Broken\n');
  refresh(ctx);
  const { days, recent, warnings } = homeJournal(ctx, today);
  assert.equal(days.find((day) => day.date === '2026-12-23').level, 2, 'the cutoff excludes the previous day');
  assert.equal(days.find((day) => day.date === '2026-12-31').level, 4, 'the cutoff day supplies the eighth count');
  assert.equal(days.at(-3).jobs, null);
  assert.deepEqual(recent.map(({ date }) => date), [today, '2026-12-31']);
  assert.deepEqual(warnings, ['journal_unreadable']);
  assert.equal((await reader.home()).warnings.filter((code) => code === 'journal_unreadable').length, 1);
});

test('Home reuses warm journal titles, reloads only a changed revision, and drops a deleted day', async (t) => {
  const f = fixture(t);
  f.day(today, '## Today');
  f.day('2027-01-01', '## Original');
  f.day('2026-12-31', '## Previous');
  f.day('2026-10-03', '## Out of range');
  const ctx = f.open();
  refresh(ctx);
  const reads = journalOpens(t, f.dataDir);
  const reader = f.read(ctx);
  await reader.home();
  assert.deepEqual([...reads].sort(), [
    ['journal/2026-12-31.md', 1], ['journal/2027-01-01.md', 1], ['journal/2027-01-02.md', 1],
  ]);
  reads.clear();
  await reader.home();
  assert.deepEqual([...reads], [], 'a warm Home does not reopen any journal day');

  f.day('2027-01-01', '## Original\n## Added');
  rmSync(join(f.dataDir, 'journal/2026-12-31.md'));
  refresh(ctx);
  reads.clear(); // The index has seen the changes. Count only opens for the Home request.
  const { data } = await reader.home();
  assert.deepEqual([...reads], [['journal/2027-01-01.md', 1]]);
  assert.deepEqual(data.recentDays[1], { date: '2027-01-01', jobs: ['Added', 'Original'], total: 2 });
  assert.equal(data.heat.at(-3).jobs, 2);
  assert.equal(data.heat.at(-4).jobs, null);
  assert.equal(data.journalCount, 3);
});

test('Home still checks for older damaged files when they are candidates for the recent list', (t) => {
  const f = fixture(t);
  f.day(today, jobs(1));
  f.day('2026-10-08', jobs(1));
  writeFileSync(join(f.dataDir, 'journal/2026-10-09.md'), '---\ndate: [\n---\n## Broken\n');
  const { recent, warnings } = homeJournal(f.open(), today);
  assert.deepEqual(recent.map(({ date }) => date), [today, '2026-10-08']);
  assert.deepEqual(warnings, ['journal_unreadable']);
});

test('Home counts visible owner cards and matches agent board order and activity', async (t) => {
  const f = fixture(t);
  f.configure({
    home: { hiddenProjects: ['p-000001'] }, agents: { project: 'p-000004' },
    columns: [
      { key: 'queue', label: 'Queue', role: 'todo' },
      { key: 'work', label: 'Work', role: 'doing' },
      { key: 'review', label: 'Review', role: 'doing' },
      { key: 'done', label: 'Done', role: 'done' },
      { key: 'archive', label: 'Archive', role: 'done', hidden: true },
    ],
  });
  f.put('projects/hidden.md', { id: 'p-000001', title: 'Hidden' });
  f.put('projects/paused.md', { id: 'p-000002', title: 'Paused', status: 'paused' });
  f.put('projects/archived.md', { id: 'p-000003', title: 'Archived', status: 'archived' });
  f.put('projects/agents.md', { id: 'p-000004', title: 'Agents' });
  const card = (n, column, project, extra = {}, body = '') => {
    const id = `c-${String(n).padStart(6, '0')}`;
    f.put(`cards/${n}.md`, { id, title: `Card ${n}`, column, project, ...extra }, body);
  };
  card(1, 'queue', 'p-000001');
  card(2, 'review', 'p-000002');
  card(3, 'done', 'p-000003');
  card(4, 'work', null);
  card(5, 'archive', 'p-000001');
  const claimed = '2027-01-02T09:00:00Z', updated = '2027-01-02T11:00:00Z';
  card(6, 'work', '@projects/agents', { assignee: 'Codex', claimed, lease: '2027-01-02T10:00:00Z', updated },
    '## Comments\n\n- 2027-01-02T10:00:00Z worker: First\n- 2027-01-02T11:00:00Z worker: Latest\n');
  card(7, 'work', 'p-000004', { claimed, done: '2027-01-02T10:00:00Z' });
  card(8, 'review', 'p-000004', { claimed, done: '2027-01-01T10:00:00Z' });
  card(9, 'queue', 'p-000004');
  card(10, 'done', 'p-000004');
  card(11, 'archive', 'p-000004');
  card(12, 'review', 'p-000004');
  const ctx = f.open();
  const { data } = await f.read(ctx).home();
  assert.deepEqual(data.overall, { total: 4, done: 1, doing: 2, todo: 1 });
  const doing = boardView(ctx, {}, { scope: 'agents' }).data.columns.filter((column) => column.role === 'doing');
  assert.deepEqual(data.agentJobs.map(({ id }) => id), doing.flatMap(({ cards }) => cards.map(({ id }) => id)));
  assert.deepEqual(data.agentJobs, [
    { id: 'c-000007', title: 'Card 7', assignee: null, seconds: 3600, lastComment: null,
      claimEnded: false, finished: true, updated: null },
    { id: 'c-000006', title: 'Card 6', assignee: 'Codex', seconds: 3600, claimEnded: true, finished: false,
      lastComment: { at: updated, actor: 'worker', text: 'Latest' }, updated },
    { id: 'c-000012', title: 'Card 12', assignee: null, seconds: null, lastComment: null,
      claimEnded: false, finished: false, updated: null },
    { id: 'c-000008', title: 'Card 8', assignee: null, seconds: 10800, lastComment: null,
      claimEnded: false, finished: false, updated: null },
  ]);
});
