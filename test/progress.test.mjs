import { test } from 'node:test';
import assert from 'node:assert/strict';
import { donePercent, percentText, stoneFills } from '../src/components/progress.mjs';

test('only zero done or fully done produces the end percentages', () => {
  assert.deepEqual([[0, 9], [1, 200], [38, 43], [199, 200], [9, 9], [0, 0]].map(([d, t]) => donePercent(d, t)),
    [0, 1, 88, 99, 100, null]);
});

test('the percentage follows the interface language', () => {
  assert.deepEqual([percentText(88, 'en'), percentText(88, 'tr'), percentText(null, 'tr')], ['88%', '%88', '–']);
});

test('the stones fill left to right with at most one partial fill', () => {
  assert.deepEqual(stoneFills(38), [1, 1, 1, 0.8, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(stoneFills(null), Array(10).fill(0));
  assert.deepEqual(stoneFills(100), Array(10).fill(1));
});
