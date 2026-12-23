import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToDay, localDay } from '../src/scripts/focus-plan.js';
import { initialState, isActive, pause, start, storageKey } from '../src/scripts/focus-state.js';
import { disableWorkspace, workspaceActive } from '../src/scripts/focus-sync.js';

test('workspace runtime uses current tasks and serializes handoff and cancellation', async (t) => {
  const scope = 'a'.repeat(64);
  const key = storageKey(scope);
  const data = new Map();
  const events = new EventTarget();
  const context = { dataset: { scope } };
  let notifications = 0, tail = Promise.resolve();
  // Node 22 has no navigator.locks; this one runs the holders of the test's single key one after another.
  const locks = { request: (_name, run) => (tail = tail.catch(() => {}).then(run)) };
  const globals = {
    window: events, addEventListener: events.addEventListener.bind(events),
    document: { querySelector: (selector) => selector === '[data-focus-runtime]' ? context : null,
      addEventListener() {} },
    localStorage: { getItem: (name) => data.get(name) ?? null, setItem: (name, value) => data.set(name, value),
      removeItem: (name) => data.delete(name) },
    DOMParser: class {
      parseFromString() {
        return { querySelector: () => context, querySelectorAll: () => [
          { dataset: { taskId: 'c-000001', status: 'done' } }, { dataset: { taskId: 'c-000002', status: 'todo' } },
        ] };
      }
    },
    Notification: class {
      static permission = 'default';
      static async requestPermission() { this.permission = 'granted'; return this.permission; }
      constructor() { notifications++; }
    },
  };
  events.Notification = globals.Notification;
  Object.assign(globalThis, globals);
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  t.after(async () => {
    await disableWorkspace(scope);
    for (const name of Object.keys(globals)) delete globalThis[name];
    delete navigator.locks;
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(''));
  t.mock.property(globalThis, 'BroadcastChannel', undefined);
  const { getTimer } = await import('../src/scripts/focus-runtime.js');
  const timer = getTimer();

  assert.equal(await timer.testNotification(), true);
  assert.equal(notifications, 1);
  assert.equal(timer.state.prefs.notifications, false);

  const { createPlanner } = await import('../src/scripts/focus-planner.js');
  const button = new EventTarget();
  button.dataset = { focusAddToday: 'c-000001', planned: 'false' };
  createPlanner({ timer, active: isActive, tasks: new Map(), texts: { planAdded: '', planRemoved: '' },
    root: { querySelector: () => new EventTarget(), querySelectorAll: () => [button] } });
  button.dispatchEvent(new Event('click'));
  button.dataset.planned = 'true'; // A redraw while the change is waiting for the lock.
  await navigator.locks.request(key, () => {
    assert.equal(timer.state.plans[0].items[0].taskId, 'c-000001');
  });

  const plan = addToDay(addToDay(initialState(), localDay(), 'c-000001'), localDay(), 'c-000002');
  data.set(key, JSON.stringify(plan));
  await timer.update((s, now) => start(s, now, 'manual'), { chooseTask: () => true });
  assert.equal(timer.state.taskId, 'c-000002');
  assert.equal(workspaceActive(key), true);
  await timer.update(pause);
  assert.equal(workspaceActive(key), true);

  const rest = { ...plan, phase: 'shortBreak', prefs: { ...plan.prefs, autoFocus: true } };
  data.set(key, JSON.stringify(start(rest, Date.now() - 600_000, 'break')));
  await timer.update();
  assert.equal(timer.state.phase, 'focus');
  assert.equal(timer.state.taskId, 'c-000002');

  data.set(key, JSON.stringify(start(rest, Date.now() - 600_000, 'offline')));
  fetch.mock.mockImplementation(async () => { throw new Error('Offline'); });
  await timer.update();
  assert.equal(timer.state.status, 'complete', 'a failed refresh must not auto-start a stale task');
  assert.equal(timer.state.prefs.autoFocus, true);

  data.set(key, JSON.stringify(start(plan, Date.now(), 'active')));
  let queued, cancelled;
  await navigator.locks.request(key, () => {
    queued = timer.update(() => assert.fail('a queued change cannot restart a disabled timer'));
    cancelled = disableWorkspace(scope);
    assert.equal(workspaceActive(key), true, 'reset waits for the same lock');
  });
  await Promise.all([queued, cancelled]);
  assert.equal(workspaceActive(key), false);
  assert.equal(timer.disabled, true);
});
