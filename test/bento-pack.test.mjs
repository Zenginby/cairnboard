import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, MID_COLUMNS, homeSlots, homeSpans, midSpans, pack, place, wideSpans }
  from '../src/components/bento-pack.mjs';

// Rows whose boxes do not reach the grid's edge.
const holes = (spans, columns) => {
  const rows = [];
  for (const { row, span } of place(Object.values(spans), columns)) rows[row] = (rows[row] ?? 0) + span;
  return rows.flatMap((filled, row) => (filled === columns ? [] : [`row ${row}: ${filled}`]));
};

// Every combination of optional boxes with and without a project grid.
const layouts = function* () {
  for (let mask = 0; mask < 64; mask += 1) {
    yield { calendar: Boolean(mask & 1), peeks: Boolean(mask & 2), research: Boolean(mask & 4),
      pinned: Boolean(mask & 8), recent: Boolean(mask & 16), projects: Boolean(mask & 32) };
  }
};

test('place starts a new row when a box does not fit', () => {
  assert.deepEqual(place([4, 2, 4, 3]).map(({ row, col }) => [row, col]), [[0, 0], [0, 4], [1, 0], [2, 0]]);
});

test('pack widens the last box of each row to the edge', () => {
  assert.deepEqual(pack([3, 2, 2]), [3, 3, 6]);
  assert.deepEqual(pack([1, 1, 1], MID_COLUMNS), [1, 1, 2]);
});

test('no Home layout leaves a hole, whichever boxes render', () => {
  const failures = [];
  for (const present of layouts()) {
    const found = [
      ...holes(wideSpans(present), COLUMNS),
      ...holes(wideSpans({ ...present, pinned: false }), COLUMNS),
      ...holes(midSpans(present), MID_COLUMNS),
    ];
    if (found.length) failures.push(`${JSON.stringify(present)}: ${found.join(', ')}`);
  }
  assert.deepEqual(failures, []);
});

test('the closing row splits evenly, so no box stands alone in a second row', () => {
  const closing = (present) => {
    const spans = wideSpans({ projects: false, ...present });
    return ['latest-day', 'research', 'pinned', 'recent'].map((id) => spans[id]).filter(Boolean);
  };
  assert.deepEqual(closing({}), [6]);
  assert.deepEqual(closing({ recent: true }), [3, 3]);
  assert.deepEqual(closing({ research: true, recent: true }), [2, 2, 2]);
  assert.deepEqual(closing({ research: true, pinned: true, recent: true }), [3, 3, 3, 3]);
});

test('homeSpans names only spans that differ from the stylesheet, with a set for the open pinned rail', () => {
  const present = { calendar: true, projects: true, research: true, pinned: true,
    recent: true };
  assert.deepEqual(homeSpans({ ...present, pinned: false }), { recent: 'mid-span-2' });
  assert.deepEqual(homeSpans({ ...present, railed: true }), {
    'latest-day': 'span-3 rail-span-2',
    research: 'span-3 rail-span-2',
    pinned: 'span-3',
    recent: 'span-3 rail-span-2',
  });
  assert.equal(homeSpans(present).recent, 'span-3', 'a Pinned box the rail does not replace keeps its place');
});

test('home peeks occupy one full row when the wrapper renders', () => {
  const present = { calendar: true, projects: false };
  assert.equal(wideSpans({ ...present, peeks: true }).peeks, COLUMNS);
  assert.equal(homeSlots(present).some(({ id }) => id === 'peeks'), false);
});

test('the Home project grid occupies one full row', () => {
  const present = { calendar: true, projects: true };
  assert.deepEqual(homeSlots(present).filter(({ id }) => id.startsWith('project')),
    [{ id: 'projects', span: COLUMNS, mid: MID_COLUMNS }]);
  assert.equal(wideSpans(present).projects, COLUMNS);
  assert.equal(midSpans(present).projects, MID_COLUMNS);
});
