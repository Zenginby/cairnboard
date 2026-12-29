import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFile, setFields } from '../core/frontmatter.mjs';
import {
  cardTopic, closestTopics, findTopic, readTopics, topicKey, topicsField, unknownTopic, withLabel, withoutTopic,
  withTopic,
} from '../core/topic-names.mjs';

const two = [{ key: 'payments', label: 'Payments' }, { key: 'new-site', label: 'New site' }];

test('reads a map and a hand-written list in display order', () => {
  assert.deepEqual(readTopics({ payments: 'Payments', 'new-site': 'New site' }), two);
  assert.deepEqual(readTopics(['Payments', 'New site']), two);
  assert.deepEqual(readTopics({ 'New Site': 'New site' }), [two[1]]);
  assert.deepEqual(readTopics(['Site', 'site', { a: 1 }, '']), [{ key: 'site', label: 'Site' }]);
  assert.deepEqual(readTopics(['Site', '支付']).map(({ key }) => key), ['site', 'topic-2']);
  assert.deepEqual(readTopics({ payments: null, none: 'None' }), [{ key: 'payments', label: 'payments' }]);
  for (const value of ['Payments', 3, 0, true, false]) assert.deepEqual(readTopics(value), readTopics([value]));
  for (const value of [undefined, null, '']) assert.deepEqual(readTopics(value), []);
});

test('keys survive YAML and object order', () => {
  assert.equal(topicKey('2026'), 'topic-2026');
  assert.equal(topicKey('支付'), null);
  let topics = two;
  for (const label of ['2026', 'True', '支付', '配送']) ({ topics } = withTopic(topics, label));
  assert.deepEqual(topics.map(({ key }) => key),
    ['payments', 'new-site', 'topic-2026', 'true', 'topic-5', 'topic-6']);
  const text = setFields('---\ntitle: A\n---\n', { topics: topicsField(topics) });
  assert.deepEqual(readTopics(parseFile(text).data.topics), topics);
});

test('a card value is a key, then a slug, else an unknown topic', () => {
  assert.deepEqual(cardTopic(two, 'payments'), { ...two[0], known: true });
  assert.deepEqual(cardTopic(two, 'Payments'), { ...two[0], known: true });
  assert.deepEqual(cardTopic(two, 'POS'), { key: 'POS', label: 'POS', known: false });
  assert.deepEqual(cardTopic([{ key: 'topic-2026', label: '2026' }], 2026),
    { key: 'topic-2026', label: '2026', known: true });
  assert.deepEqual(cardTopic(two, ['a']), { key: '["a"]', label: '["a"]', known: false });
  for (const value of [undefined, null, '', ' ', 'none']) assert.equal(cardTopic(two, value), null);
});

test('names cannot become ambiguous', () => {
  const renamed = withLabel(two, 'payments', 'Billing');
  assert.deepEqual(renamed[0], { key: 'payments', label: 'Billing' });
  const reason = (fn) => { try { fn(); } catch (error) { return error.details.reason; } return null; };
  assert.equal(reason(() => withTopic(renamed, 'Payments')), 'topic_taken');
  assert.equal(reason(() => withTopic(renamed, 'BILLING')), 'topic_taken');
  assert.equal(reason(() => withLabel(renamed, 'new-site', 'Billing')), 'topic_taken');
  assert.equal(reason(() => withLabel(renamed, 'payments', 'Payments')), null);
  assert.equal(reason(() => withTopic(two, 'None')), 'topic_reserved');
  for (const label of ['', ' ', 'a\nb', 'x'.repeat(61)]) {
    assert.equal(reason(() => withTopic(two, label)), 'topic_label');
  }
  const full = Array.from({ length: 50 }, (_, i) => ({ key: `t${i}`, label: `T${i}` }));
  assert.equal(reason(() => withTopic(full, 'One more')), 'topics_full');
});

test('one long label typed by hand does not block the others', () => {
  const topics = readTopics({ long: 'x'.repeat(80), site: 'Site' });
  assert.equal(topics[0].label.length, 80);
  assert.equal(withTopic(topics, 'Payments').topics.length, 3);
});

test('finds by key, slug and label, and ranks the closest', () => {
  const topics = withLabel(two, 'payments', 'Billing');
  for (const ref of ['payments', 'Payments', 'billing']) assert.equal(findTopic(topics, ref).key, 'payments');
  assert.equal(findTopic(topics, 'POS'), null);
  assert.deepEqual(closestTopics(two, 'site').map(({ key }) => key), ['new-site', 'payments']);
  assert.equal(closestTopics(two, 'Payment')[0].key, 'payments');
});

test('a renamed label reserves its slug too, but cards only match keys', () => {
  const topics = withLabel(two, 'payments', 'Ödeme planı');
  assert.throws(() => withTopic(topics, 'odeme-plani'), (error) => {
    assert.equal(error.details.reason, 'topic_taken');
    assert.match(error.details.hint, /payments/);
    return true;
  });
  assert.equal(cardTopic(topics, 'Ödeme planı').known, false);
  const error = unknownTopic(two, 'Pay');
  assert.equal(error.details.reason, 'topic_unknown');
  assert.match(error.details.hint, /payments \(Payments\).*Add it with `cairn topic add` 'Pay'/s);
});

test('numbered keys skip occupied names and removing the last topic clears the field', () => {
  const topics = readTopics({ constructor: 'Builder', 'topic-3': 'Third' });
  assert.equal(withTopic(topics, '支付').topic.key, 'topic-4');
  assert.equal(topicsField(withoutTopic(topics, 'topic-3')).constructor, 'Builder');
  assert.equal(topicsField(withoutTopic([two[0]], 'payments')), undefined);
});

test('a maximum-length numeric label keeps its prefixed key after a rename and reload', () => {
  const digits = '9'.repeat(60);
  const { topics, topic } = withTopic([], digits);
  const renamed = withLabel(topics, topic.key, 'Year');
  assert.deepEqual(readTopics(topicsField(renamed)), renamed);
});

test('numbered keys leave room for later map keys and list names', () => {
  const map = readTopics({ a: 'A', '支付': '支付', 'topic-2': '配送' });
  assert.deepEqual(map, [
    { key: 'a', label: 'A' }, { key: 'topic-3', label: '支付' }, { key: 'topic-2', label: '配送' },
  ]);
  assert.deepEqual(readTopics(['Site', '支付', 'Topic 2']).map(({ key }) => key), ['site', 'topic-3', 'topic-2']);
});

test('non-Latin names keep distinctive marks and match canonical equivalents', () => {
  for (const [first, second] of [['ハン', 'パン'], ['мои', 'мой']]) {
    const initial = readTopics([first]);
    assert.equal(findTopic(initial, second), null);
    const { topics, topic } = withTopic(initial, second);
    assert.equal(findTopic(topics, second.normalize('NFD')), topic);
    assert.throws(() => withTopic(topics, second.toUpperCase()), (error) => error.details.reason === 'topic_taken');
  }
});

test('Latin names still ignore accents, case and hidden characters', () => {
  const topics = withLabel(two, 'payments', 'Ödeme');
  assert.throws(() => withTopic(two, 'Pay\u200Dments'), (error) => error.details.reason === 'topic_taken');
  for (const name of ['odeme', 'ÖDEME']) {
    assert.equal(findTopic(topics, name), topics[0]);
    assert.throws(() => withTopic(topics, name), (error) => error.details.reason === 'topic_taken');
  }
});

test('keys carried by cards only block numbered keys', () => {
  const used = new Set(['topic-1', 'topic-2', 'payments']);
  assert.equal(withTopic([], '支付', used.values()).topic.key, 'topic-3');
  assert.equal(withTopic([], 'Payments', used).topic.key, 'payments');
});

test('boolean list entries survive YAML parsing', () => {
  assert.deepEqual(readTopics(['Payments', true]), [two[0], { key: 'true', label: 'true' }]);
});

test('the reserved card topic ignores case', () => {
  assert.equal(cardTopic(two, 'None'), null);
});

test('invisible labels cannot be added or matched by empty input', () => {
  for (const label of ['\u200D', '\u3164']) {
    assert.throws(() => withTopic(two, label), { details: { reason: 'topic_label' } });
    assert.equal(findTopic([{ key: 'a', label }], ''), null);
    assert.equal(cardTopic(two, label), null);
  }
});

test('the suggested topic argument quotes shell expansions and apostrophes', () => {
  const error = unknownTopic([], "Sam's $HOME `pwd`");
  assert.equal(error.details.hint, "Add it with `cairn topic add` 'Sam'\\''s $HOME `pwd`'");
});

test('non-Latin names ignore invisible characters and width', () => {
  const topics = readTopics(['ハン']);
  for (const name of ['ハ\u200Dン', 'ﾊﾝ']) {
    assert.throws(() => withTopic(topics, name), (error) => error.details.reason === 'topic_taken');
    assert.equal(findTopic(topics, name), topics[0]);
  }
  assert.equal(findTopic([{ key: 'a', label: '\u200D' }], '\u200D'), null);
});

test('a leading variation selector cannot break the suggested argument', () => {
  assert.equal(unknownTopic([], ' \uFE0FPOS').details.hint, "Add it with `cairn topic add` 'POS'");
});

test('a key must retain every folded letter and digit', () => {
  for (const label of ['API 文档', 'API 测试', 'Øre', 'Łódź', 'API कि', 'API का', 'A٢']) {
    assert.equal(topicKey(label), null, label);
  }
  assert.equal(topicKey('Ódź'), 'odz');
  assert.equal(topicKey('C++'), 'c');
  assert.equal(topicKey('🚀 Launch'), 'launch');
  assert.equal(topicKey('Ödeme altyapısı'), 'odeme-altyapisi');
});

test('mixed names keep their letters and marks in lists and lookups', () => {
  const names = ['API 文档', 'API 测试'];
  const topics = readTopics(names);
  assert.deepEqual(topics, [{ key: 'topic-1', label: names[0] }, { key: 'topic-2', label: names[1] }]);
  assert.equal(findTopic(topics, 'api 文档'), topics[0]);
  assert.equal(findTopic(topics, names[1]), topics[1]);
  assert.throws(() => withTopic(topics, 'api 文档'), (error) => error.details.reason === 'topic_taken');
  assert.equal(cardTopic(readTopics(['API']), names[1]).known, false);
  for (const [first, second] of [['Øre', 'Re'], ['API कि', 'API का'], ['Łódź', 'Ódź']]) {
    const initial = withTopic([], first).topics;
    assert.equal(findTopic(initial, second), null);
    const added = withTopic(initial, second);
    assert.equal(findTopic(added.topics, second), added.topic);
  }
});

test('unknown topic hints only offer valid additions', () => {
  for (const name of ['None', 'x'.repeat(61), 'two\nlines', 'Payments']) {
    assert.doesNotMatch(unknownTopic(two, name).details.hint, /cairn topic add/u);
  }
});
