import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { readEvents } from '../core/events.mjs';
import { create as createProject } from '../core/project.mjs';
import { revision } from '../core/store.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

function fixture(t) {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-29T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const open = () => openContext({ mode: 'write', dataDir: data, home, env: {}, clock, actor: 'cli:owner' });
  const ctx = open();
  const alpha = createProject(ctx, { title: 'Alpha' }).entity.id;
  const beta = createProject(ctx, { title: 'Beta' }).entity.id;
  const run = (args, extra) => runCli(args, { home, data, clock, ...extra });
  const owner = (args, word) => run([...args, '--json'], { isTTY: true, stdin: `${word}\n` });
  const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const configEvents = () => readEvents(open()).filter((item) => item.op === 'config.change');
  return { data, file, open, alpha, beta, run, owner, stored, configEvents };
}

function tree(root, prefix = '') {
  return fs.readdirSync(join(root, prefix)).sort().flatMap((name) => {
    const path = prefix ? `${prefix}/${name}` : name;
    const stat = fs.statSync(join(root, path));
    return stat.isDirectory() ? tree(root, path) : [[path, fs.readFileSync(join(root, path)).toString('base64')]];
  });
}

test('config get reports agents-project and featured-project as none and set in text and JSON', async (t) => {
  const f = fixture(t);
  const all = await f.run(['config', '--json']);
  assert.equal(all.code, 0, all.stdout);
  assert.equal(all.json.data.agentsProject, null);
  assert.equal(all.json.data.featuredProject, null);
  const summary = await f.run(['config']);
  assert.doesNotMatch(summary.stdout, /agents-project|featured-project/u, 'the summary text stays as it was');

  for (const name of ['agents-project', 'featured-project']) {
    assert.equal((await f.run(['config', 'get', name])).stdout, 'none\n');
    const got = await f.run(['config', 'get', name, '--json']);
    assert.equal(got.code, 0, got.stdout);
    assert.deepEqual(got.json.data, { name, value: null, revision: all.json.data.revision });
  }

  assert.equal((await f.owner(['config', 'set', 'agents-project', f.alpha], 'agents-project')).code, 0);
  assert.equal((await f.owner(['config', 'set', 'featured-project', f.beta], 'featured-project')).code, 0);
  const rev = revision(fs.readFileSync(f.file));
  const after = await f.run(['config', '--json']);
  assert.equal(after.json.data.agentsProject, f.alpha);
  assert.equal(after.json.data.featuredProject, f.beta);

  for (const [name, id] of [['agents-project', f.alpha], ['featured-project', f.beta]]) {
    assert.equal((await f.run(['config', 'get', name])).stdout, `${id}\n`);
    const got = await f.run(['config', 'get', name, '--json']);
    assert.deepEqual(got.json.data, { name, value: id, revision: rev });
  }

  for (const args of [['config', 'get', 'unknown-name'], ['config', 'set', 'unknown-name', 'none']]) {
    const bad = await f.run([...args, '--json']);
    assert.equal(bad.code, 5, bad.stdout);
    assert.equal(bad.json.error.code, 'validation');
    assert.match(bad.json.error.message, /agents-project/u);
    assert.match(bad.json.error.message, /featured-project/u);
  }
});

test('config set writes agents-project and featured-project with ids, none, repeats and actors', async (t) => {
  const f = fixture(t);
  const cases = [
    ['agents-project', f.alpha, 'agents.project', (config) => config.agents?.project],
    ['featured-project', f.beta, 'home.featuredProject', (config) => config.home?.featuredProject],
  ];
  for (const [name, id, field, read] of cases) {
    // Uppercase input is accepted and stored/reported in normalized lowercase form.
    const set = await f.owner(['config', 'set', name, id.toUpperCase()], name);
    assert.equal(set.code, 0, set.stdout + set.stderr);
    assert.match(set.stderr, new RegExp(`Type ${name}:`, 'u'));
    assert.deepEqual(Object.keys(set.json.data), ['name', 'value', 'changed', 'revision', 'fields']);
    assert.deepEqual(set.json.data, {
      name, value: id, changed: true, revision: revision(fs.readFileSync(f.file)), fields: [field],
    });
    assert.equal(read(f.stored()), id);
    const event = f.configEvents().at(-1);
    assert.deepEqual([event.op, event.actor, event.fields, event.rev],
      ['config.change', 'cli:owner', [field], set.json.data.revision]);

    const same = await f.run(['config', 'set', name, id], { isTTY: true, stdin: `${name}\n` });
    assert.equal(same.code, 0, same.stderr);
    assert.equal(same.stdout, `${name}: ${id} (unchanged)\n`);
    const sameJson = await f.owner(['config', 'set', name, id], name);
    assert.equal(sameJson.json.data.changed, false);
    assert.deepEqual(sameJson.json.data.fields, []);

    const cleared = await f.owner(['config', 'set', name, 'none'], name);
    assert.equal(cleared.code, 0, cleared.stdout + cleared.stderr);
    assert.deepEqual(cleared.json.data, {
      name, value: null, changed: true, revision: revision(fs.readFileSync(f.file)), fields: [field],
    });
    assert.equal(read(f.stored()), undefined);
    assert.equal((await f.run(['config', 'get', name])).stdout, 'none\n');

    const clearedAgain = await f.run(['config', 'set', name, 'none'], { isTTY: true, stdin: `${name}\n` });
    assert.equal(clearedAgain.code, 0, clearedAgain.stderr);
    assert.equal(clearedAgain.stdout, `${name}: none (unchanged)\n`);
  }
  assert.equal(f.configEvents().length, 4, 'unchanged writes record no config.change events');

  const text = await f.run(['config', 'set', 'agents-project', f.alpha, '--actor', 'alice'],
    { isTTY: true, stdin: 'agents-project\n' });
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stdout, `agents-project: ${f.alpha}\n`);
  assert.equal(f.configEvents().at(-1).actor, 'cli:alice');

  const clearedText = await f.run(['config', 'set', 'agents-project', 'none'],
    { isTTY: true, stdin: 'agents-project\n' });
  assert.equal(clearedText.code, 0, clearedText.stderr);
  assert.equal(clearedText.stdout, 'agents-project: none\n');

  const log = JSON.stringify(f.configEvents());
  assert.equal(log.includes(f.alpha), false, 'events carry field names only');
  assert.equal(log.includes(f.beta), false, 'events carry field names only');
});

test('project settings enforce the owner gate and leave files untouched on wrong confirmation', async (t) => {
  const f = fixture(t);
  const before = tree(f.data);
  const configBefore = fs.readFileSync(f.file, 'utf8');
  for (const [name, value, other] of [
    ['agents-project', f.alpha, 'featured-project'],
    ['featured-project', f.beta, 'agents-project'],
  ]) {
    const args = ['config', 'set', name, value];
    const nonTty = await f.run([...args, '--json']);
    assert.equal(nonTty.code, 2, nonTty.stdout);
    assert.equal(nonTty.json.error.code, 'owner_only');

    const stdinNotTty = await f.run([...args, '--json'],
      { isTTY: true, stdin: Object.assign(Readable.from([`${name}\n`]), { isTTY: false }) });
    assert.equal(stdinNotTty.code, 2);
    assert.equal(stdinNotTty.json.error.code, 'owner_only');

    const agent = await f.run([...args, '--json'], { isTTY: true, stdin: `${name}\n`, env: { CLAUDECODE: '1' } });
    assert.equal(agent.code, 2);
    assert.equal(agent.json.error.code, 'owner_only');

    for (const input of ['yes\n', `${value}\n`, `${other}\n`, 'none\n', '']) {
      const mismatch = await f.run([...args, '--json'], { isTTY: true, stdin: input });
      assert.equal(mismatch.code, 2, mismatch.stdout);
      assert.equal(mismatch.json.error.code, 'usage');
    }
  }
  assert.equal(fs.readFileSync(f.file, 'utf8'), configBefore);
  assert.deepEqual(tree(f.data), before);
  assert.deepEqual(f.configEvents(), []);
});

test('project dry-run needs no gate, writes nothing, and --if-revision refuses stale revisions', async (t) => {
  const f = fixture(t);
  const before = tree(f.data);
  const rev = revision(fs.readFileSync(f.file));

  const dry = await f.run(['config', 'set', 'agents-project', f.alpha, '--dry-run', '--json']);
  assert.equal(dry.code, 0, dry.stdout);
  assert.deepEqual(dry.json.data, {
    name: 'agents-project', value: f.alpha, changed: true, revision: rev, fields: ['agents.project'],
  });
  const dryText = await f.run(['config', 'set', 'featured-project', f.beta, '--dry-run']);
  assert.equal(dryText.code, 0, dryText.stderr);
  assert.equal(dryText.stdout, `featured-project: ${f.beta} (dry-run)\n`);

  const sameNone = await f.run(['config', 'set', 'agents-project', 'none', '--dry-run', '--json']);
  assert.deepEqual(sameNone.json.data, {
    name: 'agents-project', value: null, changed: false, revision: rev, fields: [],
  });
  const dryNoneText = await f.run(['config', 'set', 'featured-project', 'none', '--dry-run']);
  assert.equal(dryNoneText.stdout, 'featured-project: none (dry-run)\n');

  const staleDry = await f.run(['config', 'set', 'agents-project', f.alpha, '--dry-run',
    '--if-revision', '0000000000000000', '--json']);
  assert.equal(staleDry.code, 4, staleDry.stdout);
  assert.equal(staleDry.json.error.code, 'conflict');
  assert.deepEqual(tree(f.data), before, 'dry-run writes nothing');

  const stale = await f.run(['config', 'set', 'agents-project', f.alpha, '--if-revision', '0000000000000000', '--json'],
    { isTTY: true, stdin: 'agents-project\n' });
  assert.equal(stale.code, 4, stale.stdout);
  assert.equal(stale.json.error.code, 'conflict');

  const current = await f.owner(['config', 'set', 'agents-project', f.alpha, '--if-revision', rev], 'agents-project');
  assert.equal(current.code, 0, current.stdout);
  assert.equal(f.stored().agents.project, f.alpha);
});

test('project settings reject unknown ids, malformed ids and featured equal to agents', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file, 'utf8');
  for (const [name, field] of [['agents-project', 'agents.project'], ['featured-project', 'home.featuredProject']]) {
    for (const value of ['', 'not-an-id', 'p-123', 'NONE', 'p-999999', 'c-000001']) {
      const bad = await f.run(['config', 'set', name, value, '--json'], { isTTY: true, stdin: `${name}\n` });
      assert.equal(bad.code, 5, `${name} ${value}: ${bad.stdout}`);
      assert.equal(bad.json.error.code, 'validation');
      assert.equal(bad.json.error.message, `Invalid setting: ${field}`);
    }
    // A malformed id fails before the owner gate asks anything.
    const early = await f.run(['config', 'set', name, 'not-an-id', '--json']);
    assert.equal(early.code, 5, early.stdout);
    assert.equal(early.json.error.code, 'validation');
    assert.equal(early.json.error.message, `Invalid setting: ${field}`);
  }
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  assert.deepEqual(f.configEvents(), []);

  assert.equal((await f.owner(['config', 'set', 'agents-project', f.alpha], 'agents-project')).code, 0);
  const sameDry = await f.run(['config', 'set', 'featured-project', f.alpha, '--dry-run', '--json']);
  assert.equal(sameDry.code, 5, sameDry.stdout);
  assert.equal(sameDry.json.error.code, 'validation');
  assert.equal(sameDry.json.error.message, 'Invalid setting: home.featuredProject');

  const sameFeatured = await f.owner(['config', 'set', 'featured-project', f.alpha], 'featured-project');
  assert.equal(sameFeatured.code, 5, sameFeatured.stdout);
  assert.equal(sameFeatured.json.error.code, 'validation');
  assert.equal(sameFeatured.json.error.message, 'Invalid setting: home.featuredProject');
  assert.equal(f.stored().home?.featuredProject, undefined);

  assert.equal((await f.owner(['config', 'set', 'featured-project', f.beta], 'featured-project')).code, 0);
  const sameAgents = await f.owner(['config', 'set', 'agents-project', f.beta], 'agents-project');
  assert.equal(sameAgents.code, 5, sameAgents.stdout);
  assert.equal(sameAgents.json.error.code, 'validation');
  assert.equal(sameAgents.json.error.message, 'Invalid setting: home.featuredProject');
  assert.equal(f.stored().agents.project, f.alpha);
});
