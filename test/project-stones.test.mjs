import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stoneHops, waveStones, settlingDelay, readStoneMemory, startingShare } from '../src/components/progress.mjs';

test('only newly laid or extended stones hop on an increase', () => {
  for (const [old, next, expected] of [
    [null, 10, [0]], [0, 0, []], [10, 20, [1]], [38, 39, [3]],
    [38, 61, [3, 4, 5, 6]], [99, 100, [9]], [100, 100, []], [61, 38, []], [10, null, []],
  ]) assert.deepEqual(stoneHops(old, next), expected);
});

test('a wave staggers laid stones by one step and boxes by two, giving the last stone its own lift', () => {
  assert.deepEqual(waveStones(21, 2, 83), [
    { index: 0, delay: 332, last: false }, { index: 1, delay: 415, last: false },
    { index: 2, delay: 498, last: true },
  ]);
  assert.deepEqual(waveStones(10, 0, 83), [{ index: 0, delay: 0, last: true }]);
  assert.deepEqual(waveStones(0, 0, 83), []);
  assert.deepEqual(waveStones(null, 0, 83), []);
  assert.equal(waveStones(100, 0, 83).length, 10);
});

test('settling starts in pairs with the fifth and subsequent boxes starting together', () => {
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => settlingDelay(i, 0, 40, 5)),
    [0, 0, 60, 60, 120, 120, 180, 180, 240, 240]);
  assert.equal(settlingDelay(0, 4, 40, 5), 160);
  assert.equal(settlingDelay(9, 9, 40, 5), 400);
});

test('memory accepts only an object of valid percentages and remembers projects without cards', () => {
  for (const raw of [null, '', 'broken', 'null', '[]', '1', '{"a":-1}', '{"a":101}', '{"a":"9"}', '{"a":9.5}']) {
    assert.equal(readStoneMemory(raw), null);
  }
  assert.deepEqual(readStoneMemory('{}'), new Map());
  const memory = readStoneMemory('{"projects/a.md":23,"projects/b.md":null,"__proto__":100}');
  assert.deepEqual(memory, new Map([['projects/a.md', 23], ['projects/b.md', null], ['__proto__', 100]]));
  assert.equal(startingShare(memory, 'projects/a.md', 35, false), 23);
  assert.equal(startingShare(memory, 'projects/b.md', 10, false), null);
  assert.equal(startingShare(memory, 'projects/c.md', 35, false), 35);
  assert.equal(startingShare(new Map(), 'projects/c.md', 35, true), 0);
  assert.equal(startingShare(new Map(), 'projects/c.md', null, true), null);
  assert.equal(startingShare(new Map(), 'projects/c.md', 35, false), 35);
});
