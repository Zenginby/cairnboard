import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeTime, duration } from '../src/components/relative-time.mjs';

const now = Date.parse('2026-11-14T12:00:00Z');

test('relativeTime picks the largest whole unit and keeps the full date for the title', () => {
  assert.equal(relativeTime('2026-11-14T11:59:40Z', { now }).text, 'şimdi');
  assert.equal(relativeTime('2026-11-14T11:15:00Z', { now }).text, '45 dk. önce');
  assert.equal(relativeTime('2026-11-14T09:00:00Z', { now }).text, '3 sa. önce');
  assert.equal(relativeTime('2026-11-13T09:00:00Z', { now }).text, 'dün');
  assert.equal(relativeTime('2026-11-10T09:00:00Z', { now }).text, '4 gün önce');
  assert.equal(relativeTime('2026-10-01T09:00:00Z', { now }).text, 'geçen ay');
  assert.equal(relativeTime('2026-11-14T09:00:00Z', { now, locale: 'en' }).text, '3 hr. ago');
  const result = relativeTime('2026-11-14T09:00:00Z', { now });
  assert.equal(result.iso, '2026-11-14T09:00:00Z');
  assert.match(result.full, /14 Kasım 2026/u);
});

test('relativeTime returns null for a missing or broken date', () => {
  assert.equal(relativeTime(undefined, { now }), null);
  assert.equal(relativeTime('yesterday-ish', { now }), null);
});

test('duration shows the two largest units of time spent and an ISO 8601 duration', () => {
  assert.deepEqual(duration(30), { iso: 'PT0H0M', text: '0 dk.' });
  assert.deepEqual(duration(8100), { iso: 'PT2H15M', text: '2 sa. 15 dk.' });
  assert.deepEqual(duration(400000, { locale: 'en' }), { iso: 'P4DT15H6M', text: '4 days 15 hr' });
  assert.equal(duration(-1), null);
  assert.equal(duration(Number.NaN), null);
});
