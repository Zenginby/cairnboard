import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, AWAY_GAP, AWAY_KEY, readAway, writeAway } from '../src/scripts/away-state.js';

const start = Date.parse('2026-11-20T09:00:00Z');
const first = () => activity(null, start);
const away = () => activity(first(), start + AWAY_GAP);

function storage(value = null) {
  return { getItem: (key) => { assert.equal(key, AWAY_KEY); return value; },
    setItem: (key, next) => { assert.equal(key, AWAY_KEY); value = next; } };
}

test('first visit and reload preserve the visit; active writes are limited to 30 seconds', () => {
  const store = storage(), state = first();
  assert.deepEqual(state, { active: start, since: null, shown: false, dismissed: false });
  assert.equal(readAway(store), null);
  assert.equal(writeAway(store, state), true);
  assert.deepEqual(readAway(store), state);
  assert.equal(activity(state, start + 29_999), state);
  assert.deepEqual(activity(state, start + 30_000), { ...state, active: start + 30_000 });
  const visit = { ...away(), shown: true };
  writeAway(store, visit);
  assert.deepEqual(activity(readAway(store), visit.active + 1000), visit);
});

test('29 minutes stays in the visit and exactly 30 minutes starts another', () => {
  assert.equal(activity(first(), start + 29 * 60_000).since, null);
  assert.equal(activity(first(), start + AWAY_GAP - 1).since, null);
  assert.deepEqual(away(), { active: start + AWAY_GAP, since: start, shown: false, dismissed: false });
});

test('an unseen summary survives another absence, a shown or dismissed one starts a new window', () => {
  const visit = away(), now = visit.active + AWAY_GAP;
  assert.equal(activity(visit, now).since, start);
  assert.equal(activity({ ...visit, shown: true }, now).since, visit.active);
  const dismissed = { ...visit, dismissed: true };
  assert.deepEqual(activity(dismissed, visit.active + 1000), dismissed);
  assert.deepEqual(activity(dismissed, now), { active: now, since: visit.active, shown: false, dismissed: false });
});

test('an open idle tab has no activity until the owner returns, including overnight', () => {
  const state = activity(first(), start + 30_000), now = start + 12 * 60 * 60_000;
  assert.equal(activity(state, now).since, state.active);
});

test('corrupt or unavailable storage behaves like a first visit', () => {
  for (const invalid of ['{', 'null', '[]', '{}', '{"active":"yesterday"}',
    JSON.stringify({ ...first(), since: 'bad' }), JSON.stringify({ ...first(), dismissed: 1 })]) {
    assert.deepEqual(activity(readAway(storage(invalid)), start), first());
  }
  const broken = { getItem() { throw new Error('unavailable'); }, setItem() { throw new Error('unavailable'); } };
  assert.equal(readAway(broken), null);
  assert.equal(writeAway(broken, first()), false);
});

test('a backwards clock advances again without a false absence or a future summary', () => {
  const state = away(), now = start - 60_000;
  const adjusted = activity(state, now);
  assert.deepEqual(adjusted, { ...state, active: now, since: now });
  assert.equal(activity(adjusted, now + 1000), adjusted);
  assert.equal(activity({ ...adjusted, shown: true }, now + AWAY_GAP).since, now);
});
