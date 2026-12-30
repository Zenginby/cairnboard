import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownTitle } from '../src/components/shown-title.mjs';

const show = (title, names = ['Atlas', 'atlas-api'], locale = 'tr') => shownTitle(title, names, locale);

test('shown titles remove the project or alias and separate a trailing issue number', () => {
  assert.deepEqual(show('Atlas: ilk sürüm (#84)'), { text: 'İlk sürüm', issue: 84 });
  assert.deepEqual(show('ATLAS-API · login limit', undefined, 'en'), { text: 'Login limit', issue: null });
  assert.equal(show('Atlas - ılık renkler').text, 'Ilık renkler');
  assert.equal(show('Atlasta gezinti').text, 'Atlasta gezinti');
  assert.equal(show('Atlas-API: keys').text, 'Keys');
  assert.equal(show('Atlas: ').text, 'Atlas:');
  assert.equal(show('(#12)').text, '(#12)');
  assert.equal(show('A: b', ['A']).text, 'B');
  assert.equal(show('İLA: site', ['ila']).text, 'Site');
});

test('shown titles respect delimiters, locale and the longest matching name', () => {
  assert.equal(show('Atlas - API: keys', ['Atlas', 'Atlas - API']).text, 'Keys');
  assert.equal(show('Atlas - - keys', ['Atlas', 'Atlas -']).text, 'Keys');
  assert.equal(show('Atlas·site').text, 'Atlas·site');
  assert.equal(show('Atlas-site').text, 'Atlas-site');
  assert.equal(show('Atlas -site').text, 'Atlas -site');
  assert.equal(show('Aboard: keys', ['A']).text, 'Aboard: keys');
  assert.equal(show('Atlas').text, 'Atlas');
  assert.equal(show('i̇la: site', ['ila']).text, 'Site');
  assert.equal(show('İ̇la   · site', ['ila']).text, 'Site');
  assert.equal(show('Atlas: first', undefined, 'en').text, 'First');
  assert.deepEqual(show('  ilk adım (#7) sonra  ', []), { text: 'ilk adım (#7) sonra', issue: null });
  assert.deepEqual(show('(#12)'), { text: '(#12)', issue: null });
});

test('capitalisation applies only to a leading letter after a removed name', () => {
  assert.equal(show('iPhone ayarları').text, 'iPhone ayarları');
  assert.equal(show('Atlas: 2. sürüm').text, '2. sürüm');
  assert.equal(show('Atlas: `npm` ayarı').text, '`npm` ayarı');
  assert.equal(show('Atlas: ').text, 'Atlas:');
});

test('spaced en and em dashes separate a name from the title', () => {
  assert.equal(show('Atlas – keys').text, 'Keys');
  assert.equal(show('Atlas — keys').text, 'Keys');
  assert.equal(show('Atlas–keys').text, 'Atlas–keys');
  assert.equal(show('Atlas —keys').text, 'Atlas —keys');
});

for (const [label, title, expected] of [
  ['colons', `Atlas${':'.repeat(60_000)}`, ':'.repeat(59_999)],
  ['spaces', `A${' '.repeat(60_000)}B`, `A${' '.repeat(60_000)}B`],
]) {
  test(`shown titles handle 60,000 ${label} in under a second`, () => {
    const start = performance.now();
    assert.deepEqual(show(title), { text: expected, issue: null });
    assert.ok(performance.now() - start < 1000, `60,000 ${label} took at least one second`);
  });
}
