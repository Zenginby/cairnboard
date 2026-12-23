import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, dialLayers, dialMinutes, dialSelection, duration, initialState, parseState, pause, remaining,
  reset, resume, setPhase, skipBreak, start, storageKey, updatePrefs } from '../src/scripts/focus-state.js';
import { extensions, features } from '../core/config.mjs';

test('Pomodoro is opt-in without changing existing feature defaults', () => {
  assert.equal(extensions({}).focusWorkspace, false);
  assert.equal(features({}).liveUpdates, true);
  assert.equal(extensions({ extensions: { focusWorkspace: true } }).focusWorkspace, true);
});

test('deadline survives pause, reload and resume', () => {
  const started = start(initialState(), 1000, 'focus-1');
  assert.equal(remaining(started, 61_000), 24 * 60_000);
  const paused = pause(started, 61_000);
  const restored = parseState(JSON.stringify(paused));
  assert.equal(remaining(restored, 10_000_000), 24 * 60_000);
  const resumed = resume(restored, 10_000_000);
  assert.equal(resumed.endsAt, 10_000_000 + 24 * 60_000);
});

test('expired focus completes once and next start is a short break', () => {
  const s = start(initialState(), 1000, 'focus-1');
  const result = advance(s, s.endsAt, 'break-1');
  assert.equal(result.ended.id, 'focus-1');
  assert.equal(result.state.completed, 1);
  assert.equal(advance(result.state, s.endsAt + 1000, 'unused').ended, null);
  const rest = start(result.state, s.endsAt + 1000, 'break-1');
  assert.equal(rest.phase, 'shortBreak');
  assert.equal(duration(rest), 5 * 60_000);
});

test('every fourth completed focus offers a long break and auto-start never backfills sessions', () => {
  let s = { ...initialState(), completed: 3 };
  s = updatePrefs(s, { autoBreak: true });
  s = start(s, 0, 'fourth');
  const result = advance(s, 24 * 60 * 60_000, 'long-rest');
  assert.equal(result.state.phase, 'longBreak');
  assert.equal(result.state.completed, 4);
  assert.equal(result.state.endsAt, 24 * 60 * 60_000 + 15 * 60_000);
});

test('duration changes validate limits and cannot rewrite a running or paused session', () => {
  const s = updatePrefs(initialState(), { focusMinutes: 40, breakMinutes: 10, volume: 2, dialColor: 'url(bad)' });
  assert.equal(s.prefs.focusMinutes, 40);
  assert.equal(s.prefs.volume, 0.35);
  assert.equal(s.prefs.dialColor, 'tone-6');
  const started = start(s, 0, 'one');
  assert.equal(updatePrefs(started, { focusMinutes: 5 }).prefs.focusMinutes, 40);
  assert.equal(updatePrefs(pause(started, 1000), { focusMinutes: 5 }).prefs.focusMinutes, 40);
  assert.equal(setPhase(started, 'shortBreak'), started);
});

test('skipping short and long breaks starts a fresh focus without counting a completion', () => {
  const now = 1000;
  for (const phase of ['shortBreak', 'longBreak']) {
    const idle = { ...initialState(), phase, completed: 2, lastCompletion: 'previous-focus' };
    const running = start(idle, now, 'discarded-break');
    for (const state of [idle, running, pause(running, now + 500),
      { ...idle, status: 'complete' }]) {
      const next = skipBreak(parseState(JSON.stringify(state)), now + 1000, 'next-focus');
      assert.equal(next.phase, 'focus');
      assert.equal(next.status, 'running');
      assert.equal(next.endsAt, now + 1000 + 25 * 60_000);
      assert.equal(next.sessionId, 'next-focus');
      assert.equal(next.completed, 2);
      assert.equal(next.lastCompletion, 'previous-focus');
      assert.equal(advance(next, running.endsAt, 'old-deadline').ended, null);
      assert.equal(skipBreak(next, now + 2000, 'repeated'), next, 'repeated clicks cannot reset the new focus');
    }
  }
  const idle = initialState();
  const focus = start(idle, now, 'focus');
  for (const state of [idle, focus, pause(focus, now + 500)]) {
    assert.equal(skipBreak(state, now + 1000, 'unused'), state, 'an unfinished focus cannot be skipped as a break');
  }
});

test('storage is scoped and does not trust extra fields or private search text', () => {
  assert.notEqual(storageKey('a'.repeat(64)), storageKey('b'.repeat(64)));
  assert.throws(() => storageKey('bad'));
  const s = { ...initialState(), title: 'private title', token: 'private-token',
    view: { ...initialState().view, query: 'private search', hiddenTasks: ['c-000000', 'invalid'] } };
  const restored = parseState(JSON.stringify(s));
  assert.equal(restored.title, undefined);
  assert.equal(restored.token, undefined);
  assert.equal(restored.view.query, '');
  assert.deepEqual(restored.view.hiddenTasks, ['c-000000']);
  assert.equal(restored.prefs.comment, false);
});

test('malformed storage is safe and resetting never counts as completion', () => {
  for (const raw of [null, '{', 'null', '{}', JSON.stringify({ ...initialState(), phase: 'invalid' })]) {
    assert.deepEqual(parseState(raw), initialState());
  }
  assert.equal(reset(start(initialState(), 0, 'one')).completed, 0);
});

test('winding crosses noon in both directions and clamps at the duration limits', () => {
  assert.equal(dialMinutes(59, 6, 354), 61);
  assert.equal(dialMinutes(61, 354, 6), 59);
  assert.equal(dialMinutes(180, 12, 0), 180);
  assert.equal(dialMinutes(1, 0, 12), 1);
});

test('clicking a minute mark selects it in the current hour, including exact hour boundaries', () => {
  assert.equal(dialSelection(25, 270), 45);
  assert.equal(dialSelection(45, 60), 10);
  assert.equal(dialSelection(60, 270), 105);
  assert.equal(dialSelection(120, 270), 165);
  assert.equal(dialSelection(150, 180), 150);
  assert.equal(dialSelection(150, 270), 165);
  assert.equal(dialSelection(180, 270), 165);
  assert.equal(dialSelection(55, 0), 60);
  assert.equal(dialSelection(15, 0), 0);
  assert.equal(dialSelection(90, 0, 90), 60);
  assert.equal(dialMinutes(0, 90, 0, 180, 0), 15, 'dragging from noon has no extra minute');
});

test('each completed hour adds a full layer and the current hour adds only its sector', () => {
  for (const [minutes, expected] of [
    [0, [0, 0, 0]], [45, [0.75, 0, 0]], [60, [1, 0, 0]],
    [90, [1, 0.5, 0]], [120, [1, 1, 0]], [150, [1, 1, 0.5]], [180, [1, 1, 1]],
  ]) assert.deepEqual(dialLayers(minutes), expected, String(minutes));
  assert.deepEqual(dialLayers(-1), [0, 0, 0]);
  assert.deepEqual(dialLayers(240), [1, 1, 1]);
});

test('the list opens in board order; a sort saved before grouping is left behind with its direction', () => {
  const saved = (view) => parseState(JSON.stringify({ ...initialState(), view })).view;
  const old = saved({ sort: 'priority', descending: true, project: 'p-000001' });
  assert.deepEqual([old.order, old.descending, old.project, old.sort], ['board', false, 'p-000001', undefined]);
  const current = saved({ order: 'title', descending: true });
  assert.deepEqual([current.order, current.descending], ['title', true]);
  assert.equal(saved({ order: 'status' }).order, 'board');
});
