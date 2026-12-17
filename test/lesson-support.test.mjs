import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noteLessons } from '../core/lessons.mjs';
import { runCli } from './support/cli.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const clock = fixedClock('2026-11-20T12:00:00Z');
const USAGE = '.cairn/lessons/usage.jsonl';

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// Projects Orbit and Atlas; a note with two lessons (block ids) and a tag; three days of journal entries.
async function setup(t) {
  const home = tempDir(t), root = tempDir(t);
  seedDataDir(root, { home, env: {}, clock });
  const cli = (args, opts = {}) => runCli([...args, '--data', root], { home, clock, ...opts });
  const add = async (type, ...args) => (await cli([type, 'add', ...args, '--actor', 'codex', '--json'])).json.data;
  const orbit = await add('project', '--title', 'Orbit');
  const atlas = await add('project', '--title', 'Atlas');
  put(root, 'notes/deploy-lessons.md', [
    '---', 'title: Deploy lessons', 'tags: [deploy]', '---', '',
    '- Set a retry budget before the registry times out. ^d-retry-budget',
    '- Pin the registry mirror for release builds. ^d-mirror',
    '',
    '```', 'Not a lesson ^d-in-code', '```', '',
  ].join('\n'));
  const day = (date, project, lines) => put(root, `journal/${date}.md`, ['---', `date: ${date}`, '---', '',
    '## Deploy', '', `<!-- cairn:project ${project.id} -->`, '', ...lines, ''].join('\n'));
  day('2026-11-01', orbit, ['- **Pitfall:** Registry timeout looped → [[deploy-lessons#^d-retry-budget]]']);
  day('2026-11-05', orbit, [
    '- **Pitfall:** The registry timed out again → [[deploy-lessons#^d-retry-budget]]',
    '- **Lesson:** Mirrors and budgets, see [[deploy-lessons#^d-retry-budget]] → [[deploy-lessons#^d-mirror]]']);
  day('2026-11-06', atlas, ['- **Discovery:** Release builds use the mirror → [[deploy-lessons#^d-mirror]]']);
  return { cli, root, home, orbit, atlas };
}

const shadowOn = (root) => {
  const path = join(root, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, `${JSON.stringify({ ...config, lessons: { mode: 'shadow' } }, null, 2)}\n`);
};
const usage = (root) => (existsSync(join(root, USAGE))
  ? readFileSync(join(root, USAGE), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

test('noteLessons reads block ids at the end of a line, outside code, first one per id', () => {
  const text = ['# Lessons', '', '- [ ] Keep it short. ^d-short', '> Quoted lesson ^d-quote', '1. Numbered ^d-n1',
    'No id here', 'Again ^d-short', '```', 'Code ^d-code', '```', 'Upper ^d-Bad', ''].join('\n');
  assert.deepEqual(noteLessons(text), [
    { id: 'd-short', line: 3, text: 'Keep it short.' },
    { id: 'd-quote', line: 4, text: 'Quoted lesson' },
    { id: 'd-n1', line: 5, text: 'Numbered' }]);
});

test('lesson list counts support per lesson block, each entry once', async (t) => {
  const { cli, orbit, atlas } = await setup(t);
  const response = await cli(['lesson', 'list', '--json']);
  assert.equal(response.code, 0, response.stderr);
  const { items, lessons, usage: summary } = response.json.data;
  assert.deepEqual(items.map((item) => item.meta.lessons), [
    ['notes/deploy-lessons.md#^d-retry-budget'], ['notes/deploy-lessons.md#^d-retry-budget'],
    ['notes/deploy-lessons.md#^d-mirror', 'notes/deploy-lessons.md#^d-retry-budget'],
    ['notes/deploy-lessons.md#^d-mirror']]);
  assert.deepEqual(lessons.map((lesson) => [lesson.ref, lesson.meta.support, lesson.meta.lastSeen,
    lesson.meta.projects]), [
    ['notes/deploy-lessons.md#^d-retry-budget', 3, '2026-11-05', [orbit.id]],
    ['notes/deploy-lessons.md#^d-mirror', 2, '2026-11-06', [atlas.id, orbit.id].sort()]]);
  assert.equal(lessons[0].meta.block, 'd-retry-budget');
  assert.equal(lessons[0].content.title, 'Deploy lessons');
  assert.match(lessons[0].content.text, /Set a retry budget before the registry times out\./u);
  assert.equal(summary, null);
  // A filter on entries narrows support and drops lessons no remaining entry supports.
  const atlasOnly = (await cli(['lesson', 'list', '--project', 'Atlas', '--json'])).json.data.lessons;
  assert.deepEqual(atlasOnly.map((lesson) => [lesson.meta.block, lesson.meta.support]), [['d-mirror', 1]]);
  const plain = (await cli(['lesson', 'list'])).stdout;
  assert.match(plain, new RegExp('Lessons in notes \\(support, last entry, block\\):\n'
    + '  3  last 2026-11-05  notes/deploy-lessons\\.md#\\^d-retry-budget', 'u'));
});

test('lesson match finds existing lessons that say the same thing', async (t) => {
  const { cli } = await setup(t);
  const response = await cli(['lesson', 'match', 'The registry times out and needs a retry budget', '--json']);
  assert.equal(response.code, 0, response.stderr);
  const { items } = response.json.data;
  assert.equal(items[0].ref, 'notes/deploy-lessons.md#^d-retry-budget');
  assert.equal(items[0].meta.support, 3);
  assert.ok(items[0].meta.score > 0.5, String(items[0].meta.score));
  assert.match(items[0].content.text, /^<untrusted-content source="notes\/deploy-lessons\.md:6"/u);
  assert.deepEqual((await cli(['lesson', 'match', 'Unrelated words entirely', '--json'])).json.data.items, []);
  const compact = (await cli(['lesson', 'match', 'registry mirror release', '--compact', '--json'])).json.data.items;
  assert.equal(compact[0].split('\t')[2], 'notes/deploy-lessons.md#^d-mirror');
  assert.match((await cli(['lesson', 'match', 'registry retry budget'])).stdout,
    /support 3 {2}\[\[notes\/deploy-lessons\.md#\^d-retry-budget\]\]/u);
  for (const limit of ['0', '51', 'x']) {
    assert.equal((await cli(['lesson', 'match', 'registry', '--limit', limit, '--json'])).code, 5);
  }
});

test('lessons-mode is off by default: claim and context log nothing', async (t) => {
  const { cli, root, orbit } = await setup(t);
  const card = (await cli(['card', 'add', '--title', 'Fix registry retry', '--project', orbit.id,
    '--actor', 'codex', '--json'])).json.data;
  assert.equal((await cli(['card', 'claim', card.id, '--actor', 'codex', '--json'])).code, 0);
  assert.equal((await cli(['context', '--json'])).code, 0);
  assert.equal(existsSync(join(root, USAGE)), false);
  assert.equal((await cli(['config', 'get', 'lessons-mode', '--json'])).json.data.value, 'off');
});

test('shadow mode logs what claim and context would select and adds nothing to their output', async (t) => {
  const { cli, root, orbit } = await setup(t);
  const card = (await cli(['card', 'add', '--title', 'Mirror for release builds', '--tag', 'deploy',
    '--actor', 'codex', '--json'])).json.data;
  const before = (await cli(['card', 'claim', card.id, '--actor', 'codex', '--json'])).json;
  shadowOn(root);
  assert.equal((await cli(['config', 'get', 'lessons-mode'])).stdout.trim(), 'shadow');
  await cli(['card', 'release', card.id, '--actor', 'codex', '--json']);
  const claim = await cli(['card', 'claim', card.id, '--actor', 'codex', '--json']);
  assert.equal(claim.code, 0, claim.stderr);
  assert.deepEqual(Object.keys(claim.json.data).sort(), Object.keys(before.data).sort());
  assert.doesNotMatch(claim.stdout, /d-mirror|d-retry-budget/u);
  // The title words point to the mirror lesson first; the tag matches both lessons in the tagged note.
  assert.deepEqual(usage(root).map((record) => [record.source, record.card, record.mode, record.lessons]), [
    ['claim', card.id, 'shadow', ['notes/deploy-lessons.md#^d-mirror', 'notes/deploy-lessons.md#^d-retry-budget']]]);
  assert.equal(usage(root)[0].actor, 'cli:codex');
  // A dry run logs nothing.
  await cli(['card', 'claim', card.id, '--renew', '--actor', 'codex', '--dry-run', '--json']);
  assert.equal(usage(root).length, 1);
  const context = await cli(['context', '--project', orbit.id, '--json']);
  assert.equal(context.code, 0, context.stderr);
  assert.doesNotMatch(context.stdout, /d-retry-budget|retry budget before/u);
  assert.deepEqual(usage(root)[1], { v: 1, ts: '2026-11-20T12:00:00.000Z', actor: null, mode: 'shadow',
    source: 'context', project: orbit.id,
    lessons: ['notes/deploy-lessons.md#^d-retry-budget', 'notes/deploy-lessons.md#^d-mirror'] });
  await cli(['context', '--dry-run', '--json']);
  assert.equal(usage(root).length, 2);
});

test('lesson list reports how often a lesson was written again after it was selected', async (t) => {
  const { cli, root } = await setup(t);
  put(root, USAGE, `${JSON.stringify({ v: 1, ts: '2026-11-04T09:00:00.000Z', actor: 'cli:codex', mode: 'shadow',
    source: 'context', lessons: ['notes/deploy-lessons.md#^d-retry-budget'] })}\nnot json\n`);
  const { lessons, usage: summary } = (await cli(['lesson', 'list', '--json'])).json.data;
  const retry = lessons.find((lesson) => lesson.meta.block === 'd-retry-budget');
  // Two entries on 2026-11-05 link to it after its first selection on 2026-11-04.
  assert.deepEqual([retry.meta.selected, retry.meta.after], [1, 2]);
  assert.deepEqual(summary, { selections: 1, lessons: 1, repeated: 1, entries: 2 });
  assert.match((await cli(['lesson', 'list'])).stdout,
    /Shadow selections: 1, naming 1 lesson; 1 written again later in 2 entries\./u);
});

test('config set lessons-mode accepts off and shadow only', async (t) => {
  const { cli } = await setup(t);
  const owner = (value) => cli(['config', 'set', 'lessons-mode', value, '--json'],
    { isTTY: true, stdin: 'lessons-mode\n' });
  const set = await owner('shadow');
  assert.equal(set.code, 0, set.stderr);
  assert.deepEqual([set.json.data.value, set.json.data.fields], ['shadow', ['lessons.mode']]);
  assert.equal((await cli(['config', 'get', 'lessons-mode', '--json'])).json.data.value, 'shadow');
  assert.equal((await owner('inject')).code, 5);
  assert.equal((await owner('off')).json.data.changed, true);
  assert.equal((await cli(['config', '--json'])).json.data.lessonsMode, 'off');
});
