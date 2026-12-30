import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, spawnCli } from './support/cli.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';

async function fixture(t) {
  const data = tempDir(t), home = tempDir(t), cwd = tempDir(t);
  seedDataDir(data, { home });
  const opts = { data, home, cwd };
  const flags = ['--actor', 'codex', '--json'];
  const run = (...args) => runCli([...args, ...flags], opts);
  const ok = async (...args) => {
    const result = await run(...args);
    assert.equal(result.code, 0, result.stdout);
    return result.json.data;
  };
  const project = (title) => ok('project', 'add', '--title', title);
  const acme = await project('Acme');
  const topic = (...args) => ok('topic', ...args, '--project', acme.id);
  const add = (title, ...args) => ok('card', 'add', '--title', title, '--project', acme.id, ...args);
  const titles = async (value, ...args) => {
    const { items } = await ok('card', 'list', '--project', acme.id, '--topic', value, ...args);
    return items.map((item) => item.content.title);
  };
  return { opts, flags, run, ok, project, acme, topic, add, titles };
}

test('an agent adds a topic, files a card and reads the counts', async (t) => {
  const { topic, add, titles, acme } = await fixture(t);
  const added = await topic('add', 'Payments');
  assert.deepEqual(added.topic, { key: 'payments', label: 'Payments' });
  assert.deepEqual(added.cards, { open: 0, done: 0 });
  assert.equal(added.id, acme.id);
  await add('A', '--topic', 'payments');
  await add('B', '--topic', '');
  const data = await topic('list');
  assert.deepEqual(data.project, { id: acme.id, title: 'Acme' });
  assert.deepEqual(data.items, [{ key: 'payments', label: 'Payments', known: true, todo: 1, doing: 0, done: 0 }]);
  assert.deepEqual(data.none, { todo: 1, doing: 0, done: 0 });
  assert.deepEqual((await topic('list', '--compact')).items, ['payments\tPayments\t1/0/0', 'none\t\t1/0/0']);
  assert.deepEqual(await titles('payments'), ['A']);
  for (const name of ['none', 'None', 'NONE', '']) assert.deepEqual(await titles(name), ['B']);
});

test('spaces around a topic that only a done card still has do not matter', async (t) => {
  const { ok, topic, titles, add } = await fixture(t);
  await topic('add', 'Payments');
  const card = await add('A', '--topic', 'payments');
  await ok('card', 'done', card.id);
  await topic('rm', 'payments');
  assert.deepEqual(await titles('payments', '--all'), ['A']);
  assert.deepEqual(await titles(' payments ', '--all'), ['A']);
});

test('a wrong topic exits 5, a missing project exits 2', async (t) => {
  const { run, topic, acme } = await fixture(t);
  await topic('add', 'Payments');
  const wrong = await run('card', 'list', '--project', acme.id, '--topic', 'POS');
  assert.equal(wrong.code, 5);
  assert.match(wrong.json.error.hint, /payments \(Payments\)/u);
  for (const args of [['card', 'list', '--topic', 'payments'], ['topic', 'list']]) {
    const result = await run(...args);
    assert.equal(result.code, 2);
    assert.equal(result.json.error.message, 'Choose a project with --project.');
  }
});

test('moving a card reports the removed topic and undo brings it back', async (t) => {
  const { run, ok, topic, add, project } = await fixture(t);
  const orbit = await project('Orbit');
  await topic('add', 'Payments');
  const card = await add('A');
  const update = (...args) => ok('card', 'update', card.id, ...args);
  const preview = await update('--topic', 'Payments', '--dry-run');
  assert.equal(preview.content.topic, 'payments');
  await update('--topic', 'Payments');
  assert.equal((await update('--project', orbit.id, '--dry-run')).content.topic, undefined);
  const moved = await run('card', 'update', card.id, '--project', orbit.id);
  assert.ok(moved.json.warnings.includes('topic_removed'));
  await ok('undo');
  assert.equal((await ok('card', 'show', card.id)).content.topic, 'payments');
  for (const value of ['', 'none']) {
    await update('--topic', 'payments');
    assert.equal((await update('--topic', value)).content.topic, undefined);
  }
});

test('topics added at the same moment are all kept', async (t) => {
  const { opts, flags, acme, topic } = await fixture(t);
  const labels = ['Payments', 'Site'];
  const results = await Promise.all(labels.map((label) =>
    spawnCli(['topic', 'add', label, '--project', acme.id, ...flags], opts)));
  for (const result of results) assert.equal(result.code, 0, result.stdout);
  assert.deepEqual((await topic('list')).items.map(({ label }) => label).sort(), labels);
});

test('the linked project is the default', async (t) => {
  const { opts, acme, ok } = await fixture(t);
  mkdirSync(join(opts.cwd, '.git'));
  writeFileSync(join(opts.cwd, '.cairn'), `project = ${acme.id}\n`);
  await ok('topic', 'add', 'Payments');
  await ok('card', 'add', '--title', 'A', '--topic', 'payments');
  assert.equal((await ok('topic', 'list')).items[0].todo, 1);
  assert.equal((await ok('card', 'list', '--topic', 'Payments')).items.length, 1);
});

test('rename and rm take a label', async (t) => {
  const { topic } = await fixture(t);
  await topic('add', 'Payments');
  await topic('rename', 'Payments', 'Billing');
  assert.deepEqual((await topic('rm', 'Billing')).topic, { key: 'payments', label: 'Billing' });
  assert.deepEqual((await topic('list')).items, []);
});

test('after a rename the old name is refused for a new topic', async (t) => {
  const { topic, run, acme } = await fixture(t);
  await topic('add', 'Payments');
  await topic('rename', 'payments', 'Billing');
  assert.equal((await run('topic', 'add', 'Payments', '--project', acme.id)).code, 5);
});

test('a stale --if-revision exits 4 and --dry-run writes nothing', async (t) => {
  const { topic, run, acme } = await fixture(t);
  await topic('add', 'Payments');
  const preview = await topic('add', 'Site', '--dry-run');
  assert.deepEqual(preview.content.topics, { payments: 'Payments', site: 'Site' });
  const stale = await run('topic', 'add', 'Site', '--project', acme.id, '--if-revision', acme.revision);
  assert.equal(stale.code, 4);
  assert.equal((await topic('list')).items.length, 1);
});

test('card show prints the topic', async (t) => {
  const { opts, topic, add } = await fixture(t);
  await topic('add', 'Payments');
  const card = await add('A', '--topic', 'payments', '--needs', 'Review');
  assert.match((await runCli(['card', 'show', card.id], opts)).stdout, /^needs: Review\ntopic: payments$/mu);
});

test('an external project id works by title and path, including unknown topics', async (t) => {
  const { opts, acme, ok, run } = await fixture(t);
  writeFileSync(join(opts.data, acme.path), '---\nid: external-42\ntitle: Acme\n---\n');
  const path = `@${acme.path.slice(0, -3)}`;
  await ok('topic', 'add', 'Payments', '--project', 'Acme');
  const card = await ok('card', 'add', '--title', 'A', '--project', path, '--topic', 'Payments');
  const list = (...args) => ok('card', 'list', '--project', 'Acme', '--topic', ...args);
  assert.equal((await list('payments')).items.length, 1);
  const manual = '---\ntitle: Manual\nproject: external-42\ntopic: POS\n';
  writeFileSync(join(opts.data, card.path), manual + '---\n');
  const table = await runCli(['topic', 'list', '--project', path], opts);
  assert.match(table.stdout, /Key +Topic +To do +Doing +Done/u);
  assert.match(table.stdout, /POS \(not in the project\)/u);
  const compact = await ok('topic', 'list', '--project', path, '--compact');
  assert.ok(compact.items.includes('POS\tPOS (not in the project)\t1/0/0'));
  assert.equal((await list('POS')).items.length, 1);
  assert.equal((await run('card', 'list', '--project', path, '--topic', 'pos')).code, 5);
  writeFileSync(join(opts.data, card.path), manual + 'column: done\n---\n');
  assert.equal((await list('POS')).items.length, 0);
  assert.equal((await list('POS', '--all')).items.length, 1);
});

test('topic writes print the key, label and counts', async (t) => {
  const { opts, acme, add, ok } = await fixture(t);
  const print = async (...args) => (await runCli(
    ['topic', ...args, '--project', acme.id, '--actor', 'codex'], opts)).stdout;
  assert.match(await print('add', 'Ödeme'), /^topic: odeme \(Ödeme\) · 0 open, 0 done$/mu);
  const card = await add('A', '--topic', 'odeme');
  assert.match(await print('rename', 'odeme', 'Billing'), /^topic: odeme \(Billing\) · 1 open, 0 done$/mu);
  await ok('card', 'done', card.id);
  assert.match(await print('rm', 'odeme'), /^topic: odeme \(Billing\) · 0 open, 1 done$/mu);
});

test('card show prints numeric and boolean topics', async (t) => {
  const { opts, add } = await fixture(t);
  const card = await add('A');
  for (const value of [2026, false]) {
    writeFileSync(join(opts.data, card.path), `---\nid: ${card.id}\ntitle: A\ntopic: ${value}\n---\n`);
    assert.ok((await runCli(['card', 'show', card.id], opts)).stdout.includes(`topic: ${value}`));
  }
});

test('mixed names address separate topics for filing, renaming and removal', async (t) => {
  const { topic, add, titles, opts } = await fixture(t);
  await topic('add', 'API 文档');
  await topic('add', 'API 测试');
  const card = await add('Check', '--topic', 'API 测试');
  assert.match(readFileSync(join(opts.data, card.path), 'utf8'), /^topic: topic-2$/mu);
  assert.deepEqual(await titles('API 文档'), []);
  await topic('rename', 'API 测试', 'Tests');
  await topic('rm', 'API 文档');
  assert.deepEqual(await titles('Tests'), ['Check']);
});
