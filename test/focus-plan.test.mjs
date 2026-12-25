import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToDay, chooseTask, dayItems, localDay, markCardDone, moveInDay, nextTask, parsePlans, planTask,
  reconcileTasks, removeFromDay, setTarget, unplanTask, validDay } from '../src/scripts/focus-plan.js';
import { advance, initialState, parseState, pause, reset, skipBreak, start } from '../src/scripts/focus-state.js';

test('daily plans add once, set bounded targets and reorder without changing persistent filters', () => {
  let s = initialState();
  const day = '2026-12-15';
  for (const id of ['c-000001', 'c-000002', 'c-000003', 'c-000001']) s = addToDay(s, day, id);
  s = setTarget(s, day, 'c-000002', 3);
  assert.equal(setTarget(s, day, 'c-000002', 0), s);
  assert.equal(setTarget(s, day, 'c-000002', 25), s);
  assert.equal(setTarget(s, day, 'c-000002', 1.5), s);
  s = moveInDay(s, day, 'c-000001', 'c-000003', true);
  assert.deepEqual(dayItems(s, day).map((item) => [item.taskId, item.target]),
    [['c-000002', 3], ['c-000003', 1], ['c-000001', 1]]);
  const before = s.view;
  s = removeFromDay(s, day, 'c-000002');
  assert.equal(dayItems(s, day).length, 2);
  assert.equal(s.view, before);
  assert.deepEqual(dayItems(s, '2026-12-16'), []);
});

test('completed focus counts once on its start day across midnight; breaks and resets never count', () => {
  const now = new Date(2026, 11, 15, 23, 50).getTime();
  const day = localDay(now);
  let s = addToDay(initialState(), day, 'c-000001');
  s.taskId = 'c-000001';
  s = start(s, now, 'first');
  const result = advance(parseState(JSON.stringify(s)), s.endsAt, 'rest');
  assert.notEqual(localDay(s.endsAt), day);
  assert.equal(dayItems(result.state, day)[0].done, 1);
  assert.deepEqual(dayItems(result.state, localDay(s.endsAt)), []);
  assert.equal(dayItems(advance(result.state, s.endsAt, 'unused').state, day)[0].done, 1);
  assert.equal(dayItems(reset(pause(s, now + 1000)), day)[0].done, 0);
  const rest = start(result.state, s.endsAt, 'break');
  assert.equal(dayItems(advance(rest, rest.endsAt, 'next').state, day)[0].done, 1);
});

test('plan storage rejects malformed dates and content, deduplicates IDs and limits retention', () => {
  assert.equal(validDay('2026-02-30'), false);
  assert.equal(validDay('2024-02-29'), true);
  assert.equal(validDay({}), false);
  assert.deepEqual(parsePlans([{ date: '2026-12-15', items: [null, { taskId: 'bad' },
    { taskId: 'c-000001', title: 'private', token: 'secret', target: 2, done: 4 },
    { taskId: 'c-000001', target: 9 }, { taskId: 'c-000002', target: 99, done: -1 }] }]),
  [{ date: '2026-12-15', items: [{ taskId: 'c-000001', target: 2, done: 4 },
    { taskId: 'c-000002', target: 1, done: 0 }] }]);
  let s = initialState();
  for (let n = 1; n <= 9; n++) s = addToDay(s, '2026-12-0' + n, 'c-000001');
  assert.equal(s.plans.length, 7);
  assert.deepEqual(dayItems(s, '2026-12-01'), []);
  assert.deepEqual(parseState(JSON.stringify(s)).plans, s.plans);
  assert.deepEqual(parseState(JSON.stringify({ ...initialState(), plans: undefined })).plans, []);
});

test('focus keeps its allocation, then advances after the break and stops when all targets are filled', () => {
  let now = new Date(2026, 11, 15, 10).getTime();
  const day = localDay(now);
  let s = initialState();
  for (const id of ['c-000001', 'c-000002', 'c-000003']) s = addToDay(s, day, id);
  s = setTarget(s, day, 'c-000001', 2);
  s = markCardDone(s, 'c-000002');
  for (const expected of ['c-000001', 'c-000001', 'c-000003']) {
    s = start(s, now, 'focus-' + now);
    assert.equal(s.taskId, expected);
    const ended = advance(s, s.endsAt, 'completed-' + now);
    assert.equal(ended.ended.taskId, expected);
    s = start(ended.state, s.endsAt, 'break-' + now);
    assert.notEqual(s.phase, 'focus');
    now = s.endsAt;
    s = advance(parseState(JSON.stringify(s)), now, 'rested-' + now).state;
  }
  s = start(s, now, 'overrun');
  assert.equal(s.status, 'idle');
  assert.equal(s.taskId, null);
  assert.deepEqual(dayItems(s, day).map((item) => item.done), [2, 0, 1]);
});

test('automatic phases use the same ordered queue and follow reordering during the break', () => {
  const now = new Date(2026, 11, 15, 10).getTime();
  const day = localDay(now);
  let s = initialState();
  for (const id of ['c-000001', 'c-000002', 'c-000003']) s = addToDay(s, day, id);
  s.prefs.autoFocus = true;
  s.prefs.autoBreak = true;
  s = start(s, now, 'first');
  s = advance(s, s.endsAt, 'break').state;
  assert.equal(s.phase, 'shortBreak');
  assert.equal(s.taskId, 'c-000001', 'the completed task remains linked during its break');
  s = moveInDay(s, day, 'c-000003', 'c-000002');
  s = advance(s, s.endsAt, 'second').state;
  assert.equal(s.phase, 'focus');
  assert.equal(s.status, 'running');
  assert.equal(s.taskId, 'c-000003');
  assert.equal(nextTask({ ...s, taskId: 'c-000004' }, day), 'c-000003',
    'a task outside the plan never takes a planned focus');
});

test('skipping a pending break uses the task queue and never starts beyond the daily allocation', () => {
  const now = new Date(2026, 11, 15, 10).getTime();
  const day = localDay(now);
  let s = addToDay(addToDay(initialState(), day, 'c-000001'), day, 'c-000002');
  s = start(s, now, 'first');
  s = advance(s, s.endsAt, 'completed').state;
  const counts = s.plans;
  s = skipBreak(s, now + 25 * 60_000, 'second');
  assert.equal(s.taskId, 'c-000002');
  assert.equal(s.completed, 1);
  assert.deepEqual(s.plans, counts);
  const deadline = s.endsAt;
  s = advance(s, deadline, 'completed-second').state;
  const finished = skipBreak(s, deadline, 'overrun');
  assert.equal(finished.phase, 'focus');
  assert.equal(finished.status, 'idle');
  assert.equal(finished.completed, 2);
  assert.deepEqual(dayItems(finished, day).map((item) => item.done), [1, 1]);
});

test('board completion and missing cards are skipped without inventing completed Pomodoros', () => {
  const day = '2026-12-15';
  let s = initialState();
  for (const id of ['c-000001', 'c-000002', 'c-000003']) s = addToDay(s, day, id);
  const tasks = new Map([['c-000001', { status: 'done' }], ['c-000003', { status: 'todo' }]]);
  s = reconcileTasks(s, tasks);
  assert.equal(nextTask(s, day), 'c-000003');
  assert.deepEqual(dayItems(s, day).map((item) => item.done), [0, 0, 0]);
  assert.equal(dayItems(s, day)[0].cardDone, true);
  assert.equal(dayItems(s, day)[1].unavailable, true);
  assert.deepEqual(parseState(JSON.stringify(s)).plans, s.plans);
  assert.equal(reconcileTasks(s, tasks), s, 'unchanged availability does not cause repeated storage writes');
  tasks.set('c-000001', { status: 'todo' });
  assert.equal(reconcileTasks(s, tasks), s, 'stale page markup cannot reopen a completed card');
  const refreshed = reconcileTasks(s, tasks, { fresh: true });
  assert.equal(nextTask(refreshed, day), 'c-000001', 'a fresh response can reopen a card');
});

test('the first task added goes on the timer, removing it clears the choice and an active phase keeps its task', () => {
  const day = '2026-12-15';
  let s = planTask(initialState(), day, 'c-000001', false);
  assert.equal(s.taskId, 'c-000001');
  s = planTask(s, day, 'c-000002', false);
  assert.equal(s.taskId, 'c-000001', 'a later task does not replace the choice');
  assert.equal(unplanTask(s, day, 'c-000002', false).taskId, 'c-000001');
  assert.equal(unplanTask(s, day, 'c-000001', false).taskId, null);
  assert.equal(unplanTask(s, day, 'c-000001', true).taskId, 'c-000001');
  assert.equal(planTask({ ...initialState(), taskId: null }, day, 'c-000001', true).taskId, null);
  assert.equal(planTask(s, '2026-12-16', 'c-000003', false).taskId, 'c-000003',
    'yesterday’s choice does not block a new day');
  assert.equal(planTask(s, day, 'invalid', false).taskId, 'c-000001');
});

test('a row opened from stale markup cannot choose a task that was removed, completed or replaced by a phase', () => {
  const day = '2026-12-15';
  const s = addToDay(addToDay(initialState(), day, 'c-000001'), day, 'c-000002');
  assert.equal(chooseTask(s, day, 'c-000002', false).taskId, 'c-000002');
  assert.equal(chooseTask(s, day, 'c-000002', true), s);
  const removed = removeFromDay(s, day, 'c-000002');
  assert.equal(chooseTask(removed, day, 'c-000002', false), removed);
  const completed = markCardDone(s, 'c-000002');
  assert.equal(chooseTask(completed, day, 'c-000002', false), completed);
});

test('a task from another day or an older saved selection does not follow the timer into a new plan', () => {
  const now = new Date(2026, 11, 15, 23, 50).getTime();
  const tomorrow = '2026-12-16';
  const s = addToDay(addToDay(initialState(), localDay(now), 'c-000001'), tomorrow, 'c-000002');
  const saved = parseState(JSON.stringify({ ...start(s, now, 'night'), explicitTask: true }));
  assert.equal(saved.explicitTask, undefined);
  assert.equal(nextTask(saved, tomorrow), 'c-000002');
});

test('an unavailable card can be removed from a full plan to free a slot', () => {
  const day = '2026-12-15';
  let s = initialState();
  for (let n = 0; n < 100; n++) s = addToDay(s, day, 'c-' + String(n).padStart(6, '0'));
  s = reconcileTasks(s, new Map());
  assert.equal(dayItems(addToDay(s, day, 'c-000100'), day).at(-1).taskId, 'c-000099');
  s = removeFromDay(s, day, 'c-000001');
  assert.equal(dayItems(addToDay(s, day, 'c-000100'), day).at(-1).taskId, 'c-000100');
});
