import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { addCard, claimCard, listCards } from '../core/card.mjs';
import { openContext } from '../core/context.mjs';
import { create, resolve, update } from '../core/entity.mjs';
import { undo } from '../core/history.mjs';
import { refresh } from '../core/index.mjs';
import { addTopic, removeTopic, renameTopic, topicCounts, usedKeys } from '../core/topic.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { snapshot } from './support/vault.mjs';

function fixture(t) {
  const root = tempDir(t), home = tempDir(t);
  seedDataDir(root, { home, env: {} });
  const path = join(root, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.columns.push({ key: 'archive', role: 'done', hidden: true, label: 'Archive' });
  writeFileSync(path, JSON.stringify(config));
  const ctx = openContext({ mode: 'write', dataDir: root, home, env: {}, actor: 'cli:acme' });
  mkdirSync(join(root, 'cards'), { recursive: true });
  const project = (title) => create(ctx, 'project', { title, topics: { payments: 'Payments' } }).entity;
  const add = (title, fields) => addCard(ctx, { title, ...fields }).entity;
  const files = () => new Map([...snapshot(root)].filter(([path]) => path.endsWith('.md')));
  const topicOf = (card) => resolve(ctx, 'card', card.id).data.topic;
  return { ctx, acme: project('Acme'), orbit: project('Orbit'), add, files, topicOf };
}

test('renaming changes one file and leaves a claimed card alone', (t) => {
  const { ctx, acme, add, files } = fixture(t);
  const card = add('Provider answer', { project: acme.id, topic: 'Payments' });
  assert.equal(card.data.topic, 'payments');
  claimCard({ ...ctx, actor: 'cli:codex' }, card.id);
  assert.throws(() => update(ctx, 'card', card.id, { topic: '' }), { code: 'claimed' });
  const before = files();
  renameTopic(ctx, acme.id, 'payments', 'Billing');
  const after = files();
  assert.notEqual(after.get(acme.path), before.get(acme.path));
  before.set(acme.path, after.get(acme.path));
  assert.deepEqual(after, before);
  assert.equal(topicCounts(ctx, acme).topics[0].label, 'Billing');
  assert.equal(topicCounts(ctx, acme).topics[0].doing, 1);
});

test('an unknown topic is refused with the closest ones', (t) => {
  const { acme, add } = fixture(t);
  assert.throws(() => add('A', { project: acme.id, topic: 'Paymnt' }), (error) => error.exit === 5
    && error.details.reason === 'topic_unknown' && /payments \(Payments\).*cairn topic add/su.test(error.details.hint));
  assert.throws(() => add('A', { topic: 'payments' }), (error) => error.details.reason === 'topic_no_project');
});

test('another project removes the topic, the same project does not', (t) => {
  const { ctx, acme, orbit, add, topicOf } = fixture(t);
  const card = add('A', { project: acme.id, topic: 'payments' });
  const same = update(ctx, 'card', card.id, { project: `@${acme.path.slice(0, -3)}` });
  assert.equal(topicOf(card), 'payments');
  assert.ok(!same.warnings.includes('topic_removed'));
  const moved = update(ctx, 'card', card.id, { project: orbit.id });
  assert.equal(topicOf(card), undefined);
  assert.ok(moved.warnings.includes('topic_removed'));
  update(ctx, 'card', card.id, { project: acme.id, topic: 'payments' });
  assert.equal(topicOf(card), 'payments');
  undo(ctx);
  assert.equal(topicOf(card), undefined);
});

test('remove waits for open cards, keeps finished ones and adding again counts them', (t) => {
  const { ctx, acme, add } = fixture(t);
  const open = add('Open', { project: acme.id, topic: 'payments' });
  add('Finished', { project: acme.id, topic: 'payments', column: 'done' });
  assert.throws(() => removeTopic(ctx, acme.id, 'payments'), (error) => error.details.reason === 'topic_in_use'
    && error.details.hint.includes(open.id));
  update(ctx, 'card', open.id, { topic: undefined });
  removeTopic(ctx, acme.id, 'payments');
  assert.deepEqual(topicCounts(ctx, acme).topics, []);
  assert.deepEqual(addTopic(ctx, acme.id, 'Payments').cards, { open: 0, done: 1 });
});

test('counts leave out hidden columns and list an unknown topic while it is open', (t) => {
  const { ctx, acme, orbit, add } = fixture(t);
  const project = acme.id, fields = { project, topic: 'payments' };
  add('Archived', { ...fields, column: 'archive' });
  add('First', fields);
  add('Second', fields);
  add('Other', { ...fields, project: orbit.id });
  add('No topic', { project });
  const card = add('Unknown', { project });
  const manual = (path, text) => writeFileSync(join(ctx.root, path), `---\nproject: ${project}\n${text}\n---\n`);
  manual(card.path, `id: ${card.id}\ntitle: Unknown\ntopic: POS`);
  for (let i = 0; i < 60; i++) {
    manual(`cards/done-${i}.md`, `title: Done ${i}\ncolumn: done\ntopic: Payments`);
  }
  refresh(ctx);
  const { topics, none } = topicCounts(ctx, acme);
  assert.deepEqual(topics, [
    { key: 'payments', label: 'Payments', known: true, todo: 2, doing: 0, done: 60 },
    { key: 'POS', label: 'POS', known: false, todo: 1, doing: 0, done: 0 },
  ]);
  assert.deepEqual(none, { todo: 1, doing: 0, done: 0 });
  for (const { key, todo, doing, done } of [...topics, { key: 'none', ...none }]) {
    assert.equal(listCards(ctx, { project, topic: key, includeDone: true }).length, todo + doing + done);
  }
  assert.throws(() => listCards(ctx, { topic: 'payments' }), { code: 'validation' });
  update(ctx, 'card', card.id, { column: 'done' });
  assert.deepEqual(topicCounts(ctx, acme).topics, [topics[0]]);
});

test('a hand-written list becomes a map with the next topic command', (t) => {
  const { ctx, acme } = fixture(t);
  update(ctx, 'project', acme.id, { topics: ['Payments', 'Site'] });
  addTopic(ctx, acme.id, 'Docs');
  assert.deepEqual(resolve(ctx, 'project', acme.id).data.topics, { payments: 'Payments', site: 'Site', docs: 'Docs' });
});

test('a numbered key is never given to another topic', (t) => {
  const { ctx, acme, add } = fixture(t);
  assert.equal(addTopic(ctx, acme.id, '支付').topic.key, 'topic-2');
  add('Finished', { project: acme.id, topic: 'topic-2', column: 'done' });
  removeTopic(ctx, acme.id, 'topic-2');
  assert.equal(addTopic(ctx, acme.id, '配送').topic.key, 'topic-3');
  assert.ok(topicCounts(ctx, acme).topics.every(({ done }) => done === 0));
  add('Hidden', { project: acme.id, topic: 'topic-3', column: 'archive' });
  assert.ok(usedKeys(ctx, acme).has('topic-3'));
});

test('a dry run and a stale revision write nothing', (t) => {
  const { ctx, acme, files } = fixture(t);
  addTopic(ctx, acme.id, 'Docs');
  const before = files();
  addTopic(ctx, acme.id, 'Site', { dryRun: true });
  assert.throws(() => addTopic(ctx, acme.id, 'Site', { ifRevision: acme.revision }), { code: 'conflict' });
  assert.deepEqual(files(), before);
});

test('explicit empty topics never warn, implicit removal warns only once', (t) => {
  const { ctx, acme, add, topicOf } = fixture(t);
  for (const topic of [undefined, null, '']) {
    const card = add('Empty', { project: acme.id, topic });
    assert.equal(topicOf(card), undefined);
    update(ctx, 'card', card.id, { topic: 'payments' });
    assert.deepEqual(update(ctx, 'card', card.id, { project: undefined, topic }).warnings, []);
    assert.equal(topicOf(card), undefined);
    assert.deepEqual(update(ctx, 'card', card.id, { project: acme.id }).warnings, []);
    update(ctx, 'card', card.id, { topic: 'payments' });
    assert.deepEqual(update(ctx, 'card', card.id, { project: undefined }).warnings, ['topic_removed']);
  }
});

test('an external project id and both paths refer to the same project topics', (t) => {
  const { ctx, acme, add, topicOf } = fixture(t);
  writeFileSync(join(ctx.root, acme.path), '---\nid: external-42\ntitle: Acme\n---\n');
  refresh(ctx);
  const project = resolve(ctx, 'project', 'Acme');
  addTopic(ctx, 'Acme', 'Payments');
  const card = add('External', { project: project.id, topic: 'Payments' });
  assert.equal(topicOf(card), 'payments');
  assert.equal(topicCounts(ctx, project).topics[0].todo, 1);
  for (const ref of [`@${project.path}`, `@${project.path.slice(0, -3)}`, project.id]) {
    assert.deepEqual(update(ctx, 'card', card.id, { project: ref }).warnings, []);
    assert.equal(topicOf(card), 'payments');
  }
  assert.throws(() => removeTopic(ctx, 'Acme', 'payments'), (error) => error.details.reason === 'topic_in_use');
});

test('adding a topic preserves a single hand-written project topic', (t) => {
  const { ctx, acme } = fixture(t);
  update(ctx, 'project', acme.id, { topics: 'Payments' });
  addTopic(ctx, acme.id, 'Docs');
  assert.deepEqual(resolve(ctx, 'project', acme.id).data.topics, { payments: 'Payments', docs: 'Docs' });
});

for (const project of ['missing', '@../outside']) {
  test(`a card with project ${project} keeps its topic until the project changes`, (t) => {
    const { ctx, acme, topicOf } = fixture(t);
    const card = { id: 'c-000001' };
    const text = `---\nid: ${card.id}\ntitle: Manual\nproject: "${project}"\ntopic: POS\n---\n`;
    writeFileSync(join(ctx.root, 'cards/manual.md'), text);
    refresh(ctx);
    assert.deepEqual(update(ctx, 'card', card.id, { project, title: 'Edited' }).warnings, []);
    assert.equal(topicOf(card), 'POS');
    assert.deepEqual(update(ctx, 'card', card.id, { project: acme.id }).warnings, ['topic_removed']);
    assert.equal(topicOf(card), undefined);
  });
}

test('reserved topic spellings clear the topic silently', (t) => {
  const { ctx, acme, add, topicOf } = fixture(t);
  for (const topic of ['none', ' None ', 'NÖNE']) {
    const card = add('Clear', { project: acme.id, topic: 'payments' });
    assert.deepEqual(update(ctx, 'card', card.id, { topic }).warnings, []);
    assert.equal(topicOf(card), undefined);
  }
});

test('a hand-written numbered key reserves its slug too', (t) => {
  const { ctx, acme } = fixture(t);
  const text = `---\ntitle: Manual\nproject: ${acme.id}\ncolumn: done\ntopic: Topic-2\n---\n`;
  writeFileSync(join(ctx.root, 'cards/manual.md'), text);
  refresh(ctx);
  const keys = usedKeys(ctx, acme);
  assert.ok(keys.has('Topic-2'));
  assert.ok(keys.has('topic-2'));
  assert.equal(addTopic(ctx, acme.id, '配送').topic.key, 'topic-3');
});

test('a card uses the latest topics even before the index refreshes', (t) => {
  const { ctx, acme, add } = fixture(t);
  const card = add('A', { project: acme.id });
  const path = join(ctx.root, acme.path);
  writeFileSync(path, readFileSync(path, 'utf8').replace('Payments', 'Billing'));
  update(ctx, 'card', card.id, { topic: 'Billing' });
  assert.equal(resolve(ctx, 'card', card.id).data.topic, 'payments');
});

test('setting a topic names the missing project', (t) => {
  const { ctx, add } = fixture(t);
  const card = add('A', { project: 'missing' });
  assert.throws(() => update(ctx, 'card', card.id, { topic: 'payments' }), {
    code: 'not_found', message: 'Project was not found. Enter a project id or name.', details: { ref: 'missing' },
  });
});
