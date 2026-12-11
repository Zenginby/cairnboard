import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, formatClock, initialState, markHandled, parseState, pause, remainingMs, reset, resume,
  setLengths, start } from '../src/scripts/pomodoro-state.js';

test('parseState falls back to idle', () => {
  const idle = initialState();
  for (const raw of [null, '{', '{"v":9}', JSON.stringify({ ...idle, focusMin: -1 }),
    JSON.stringify({ ...idle, phase: 'x' }), JSON.stringify({ ...idle, card: { id: 'c-000001' } }),
    JSON.stringify({ ...idle, phase: 'focus', endsAt: 1000, remainingMs: 1000 }),
    JSON.stringify({ ...idle, phase: 'break' }), JSON.stringify({ ...idle, endsAt: 1000 })]) {
    assert.deepEqual(parseState(raw), idle, String(raw));
  }
  const running = start(idle, 0);
  for (const state of [idle, running, pause(running, 1000), advance(running, running.endsAt).state]) {
    assert.deepEqual(parseState(JSON.stringify(state)), state);
  }
});

test('start runs focus for the set length', () => {
  const idle = initialState();
  const running = start(idle, 0);
  assert.equal(running.endsAt, 25 * 60_000);
  assert.equal(running.phase, 'focus');
  assert.equal(start(setLengths(idle, 50, 10), 0).endsAt, 50 * 60_000);
  assert.equal(idle.phase, 'idle');
  const unchanged = start(running, 1000);
  assert.deepEqual(unchanged, running);
  assert.notEqual(unchanged, running);
});

test('pause and resume keep the remaining time', () => {
  const running = start(initialState(), 0);
  const paused = pause(running, 60_000);
  assert.equal(paused.endsAt, null);
  assert.equal(paused.remainingMs, 24 * 60_000);
  assert.equal(remainingMs(paused, 500_000), 24 * 60_000);
  const resumed = resume(paused, 500_000);
  assert.equal(resumed.endsAt, 500_000 + 24 * 60_000);
  assert.equal(resumed.remainingMs, null);
  assert.equal(remainingMs(resumed, 500_001), 24 * 60_000 - 1);
});

test('advance ends focus once', () => {
  const running = start(initialState(), 0);
  assert.equal(advance(running, running.endsAt - 1).ended, null);
  const { state, ended } = advance(running, running.endsAt);
  assert.equal(state.phase, 'focusDone');
  assert.equal(state.endsAt, null);
  assert.deepEqual(ended, { phase: 'focus', id: `focus:${running.endsAt}`, minutes: 25 });
  assert.equal(advance(state, running.endsAt + 1).ended, null);
  assert.equal(remainingMs(running, running.endsAt + 1), 0);
  assert.equal(markHandled(state, ended.id).handled, ended.id);
  assert.equal(state.handled, null);
});

test('start after focus runs a break, after a break runs focus', () => {
  const focus = start(initialState(), 0);
  const focusDone = advance(focus, focus.endsAt).state;
  const rest = start(focusDone, focus.endsAt);
  assert.equal(rest.phase, 'break');
  assert.equal(rest.endsAt, focus.endsAt + 5 * 60_000);
  const { state, ended } = advance(rest, rest.endsAt + 1000);
  assert.equal(state.phase, 'breakDone');
  assert.deepEqual(ended, { phase: 'break', id: `break:${rest.endsAt}`, minutes: 5 });
  assert.equal(start(state, rest.endsAt + 1000).phase, 'focus');
});

test('setLengths refuses while running and outside limits', () => {
  const idle = initialState(), running = start(idle, 0);
  assert.equal(setLengths(running, 50, 10), null);
  assert.equal(setLengths(pause(running, 1000), 50, 10), null);
  for (const [focus, rest] of [[0, 5], [181, 5], [25, 61], [25.5, 5]]) {
    assert.equal(setLengths(idle, focus, rest), null);
  }
  assert.deepEqual(setLengths(idle, 50, 10), { ...idle, focusMin: 50, breakMin: 10 });
  const done = advance(running, running.endsAt).state;
  assert.deepEqual(setLengths(done, 180, 60), { ...done, focusMin: 180, breakMin: 60 });
});

test('reset keeps lengths, card, choices and whether the panel is open', () => {
  const preferences = { focusMin: 50, breakMin: 10, card: { id: 'c-000001', title: 'Draft' },
    comment: false, sound: true, open: true };
  const running = start({ ...initialState(), ...preferences, handled: 'break:1000' }, 2000);
  assert.deepEqual(reset(running), { ...initialState(), ...preferences });
});

test('formatClock pads and rounds up partial seconds', () => {
  assert.equal(formatClock(65_000), '01:05');
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(60_001), '01:01');
  assert.equal(formatClock(120 * 60_000), '120:00');
});

test('parseState keeps old states without notify', () => {
  const { notify, ...old } = { ...start(initialState(), 0), sound: true };
  assert.equal(notify, false, 'a new state starts with notifications off');
  const parsed = parseState(JSON.stringify(old));
  assert.equal(parsed.notify, false);
  assert.deepEqual(parsed, { ...old, notify: false });
  assert.equal(parseState(JSON.stringify({ ...old, notify: true })).notify, true);
  assert.deepEqual(parseState(JSON.stringify({ ...old, notify: 'yes' })), initialState());
});
