import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { suggestCommand } from '../cli/registry.mjs';
import { openContext } from '../core/context.mjs';
import * as entity from '../core/entity.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

function fixture(t, initialized = true) {
  const home = tempDir(t), data = tempDir(t), cwd = tempDir(t);
  const clock = fixedClock('2026-11-01T12:00:00Z');
  if (initialized) seedDataDir(data, { home, env: {}, clock });
  const opts = { home, data, cwd, clock };
  return { ...opts, opts, run: (args, extra) => runCli(args, { ...opts, ...extra }) };
}

test('uninitialized data error hints cairn init and cairnboard in human output and keeps JSON unchanged', async (t) => {
  const f = fixture(t, false);
  const missing = join(f.data, 'missing');
  const withFlag = await f.run(['status', '--data', missing]);
  assert.equal(withFlag.code, 5);
  assert.equal(withFlag.stdout, '');
  assert.match(withFlag.stderr,
    new RegExp(`^validation: Initialization is required\\.\\nhint: .*cairn init --data .*cairnboard`, 'u'));
  // Windows temp paths hold `\` and `~`, so they are quoted like any other unsafe word.
  const missingWord = /^[\w@%+=:,./-]+$/u.test(missing) ? missing : `'${missing}'`;
  assert.ok(withFlag.stderr.includes(`\`cairn init --data ${missingWord} --actor owner\``), withFlag.stderr);

  // A path with a space stays one shell word in the copied command.
  const spaced = join(f.data, "my o'cairn");
  const spacedFlag = await f.run(['status', '--data', spaced]);
  assert.equal(spacedFlag.code, 5);
  assert.ok(spacedFlag.stderr.includes(`\`cairn init --data '${join(f.data, "my o'\\''cairn")}' --actor owner\``),
    spacedFlag.stderr);

  const withoutFlag = await f.run(['status'], { data: missing });
  assert.equal(withoutFlag.code, 5);
  assert.ok(withoutFlag.stderr.includes('`cairn init --actor owner`'), withoutFlag.stderr);
  assert.ok(!withoutFlag.stderr.includes('--data'), withoutFlag.stderr);

  const dirty = join(f.data, 'miss\x1b[31m\u009b\u202e\u200bing');
  const dirtyFlag = await f.run(['status', '--data', dirty, '--raw']);
  assert.equal(dirtyFlag.code, 5);
  for (const ch of ['\x1b', '\u009b', '\u202e', '\u200b']) assert.ok(!dirtyFlag.stderr.includes(ch));
  assert.ok(dirtyFlag.stderr.includes(`\`cairn init --data '${join(f.data, 'miss[31ming')}' --actor owner\``),
    dirtyFlag.stderr);

  const json = await f.run(['status', '--data', missing, '--json']);
  assert.equal(json.code, 5);
  assert.equal(json.stderr, '');
  assert.deepEqual(json.json, {
    v: 1,
    ok: false,
    error: { code: 'validation', message: 'Initialization is required.' },
    warnings: [],
  });
});

test('actor_required hints --actor and CAIRN_ACTOR=owner in human output and keeps JSON unchanged', async (t) => {
  const f = fixture(t);
  for (const [args, message] of [
    [['project', 'add', '--title', 'Acme'], 'An actor is required.'],
    [['card', 'list', '--assignee', 'me'], 'An actor is required.'],
    [['export', 'board'], 'Writing board.md requires an actor.'],
  ]) {
    const human = await f.run(args);
    assert.equal(human.code, 2);
    assert.equal(human.stdout, '');
    assert.match(human.stderr, /^actor_required: /u);
    assert.match(human.stderr, /\nhint: .*--actor <name>.*CAIRN_ACTOR.*CAIRN_ACTOR=owner/u);

    const json = await f.run([...args, '--json']);
    assert.equal(json.code, 2);
    assert.equal(json.stderr, '');
    assert.deepEqual(json.json, {
      v: 1,
      ok: false,
      error: { code: 'actor_required', message },
      warnings: [],
    });
  }
});

test('not_found repeats the searched ref in human output and keeps JSON unchanged', async (t) => {
  const f = fixture(t);
  for (const [args, ref, message] of [
    [['card', 'show', 'c-999999'], 'c-999999', 'Entity was not found.'],
    [['card', 'list', '--project', 'MissingProject'], 'MissingProject',
      'Project was not found. Enter a project id or name.'],
    [['journal', 'show', '2026-11-02'], '2026-11-02', 'Entity was not found.'],
    [['trash', 'restore', 't-missing', '--actor', 'owner'], 't-missing', 'Trash item not found.'],
    [['wiki', 'check', 'notes/missing.md'], 'notes/missing.md', 'Page was not found.'],
    [['note', 'add', '--title', 'Acme', '--body-file', 'absent.md', '--actor', 'owner'], 'absent.md',
      'Body file was not found.'],
  ]) {
    const human = await f.run(args);
    assert.equal(human.code, 3);
    assert.equal(human.stdout, '');
    assert.ok(human.stderr.includes(`\nhint: Could not find "${ref}".`), human.stderr);

    const json = await f.run([...args, '--json']);
    assert.equal(json.code, 3);
    assert.equal(json.stderr, '');
    assert.deepEqual(json.json, {
      v: 1,
      ok: false,
      error: { code: 'not_found', message },
      warnings: [],
    });
  }

  const hidden = await f.run(['card', 'show', 'c-12\u200b34']);
  assert.equal(hidden.code, 3);
  assert.ok(!hidden.stderr.includes('\u200b'));
  assert.ok(hidden.stderr.includes('hint: Could not find "c-1234".'));

  const rawControls = await f.run(['card', 'show', 'c-12\x1b[31m\u009b\u202e\u200b34', '--raw']);
  assert.equal(rawControls.code, 3);
  for (const ch of ['\x1b', '\u009b', '\u202e', '\u200b']) assert.ok(!rawControls.stderr.includes(ch));
  assert.ok(rawControls.stderr.includes('hint: Could not find "c-12[31m34".'), rawControls.stderr);

  const onlyHidden = await f.run(['card', 'show', '\u200b\u202e\x1b\u009b', '--raw']);
  assert.equal(onlyHidden.code, 3);
  assert.equal(onlyHidden.stderr, 'not_found: Entity was not found.\n');
});

test('entity update and remove keep ref on not_found inside write lock', (t) => {
  const f = fixture(t);
  const open = (clock = f.clock) => openContext({
    mode: 'write', dataDir: f.data, home: f.home, env: {}, clock, actor: 'cli:owner',
  });
  const base = open();
  for (const fn of [
    (ctx, id) => entity.update(ctx, 'note', id, { title: 'Updated' }),
    (ctx, id) => entity.remove(ctx, 'note', id),
  ]) {
    const created = entity.create(base, 'note', { title: 'Race target' }, '');
    let ticks = 0;
    const ctx = open({ now: () => {
      if (++ticks === 1) unlinkSync(join(f.data, created.path));
      return f.clock.now();
    } });
    assert.throws(
      () => fn(ctx, created.id),
      (err) => err.code === 'not_found' && err.details.ref === created.id,
    );
  }
});

test('unknown commands suggest the closest command in human output without changing JSON', async (t) => {
  const f = fixture(t, false);
  for (const [args, suggestion] of [
    [['card', 'ad'], 'card add'],
    [['card', 'showw', 'c-000001'], 'card show'],
    [['help', 'card', 'ad'], 'card add'],
    [['confg', 'set', 'language', 'en'], 'config set'],
    [['stats'], 'status'],
    [['hlep'], 'help'],
  ]) {
    const human = await f.run(args);
    assert.equal(human.code, 2);
    assert.equal(human.stdout, '');
    assert.ok(human.stderr.includes(`\nhint: did you mean \`${suggestion}\`?`), human.stderr);

    const json = await f.run([...args, '--json']);
    assert.equal(json.code, 2);
    assert.equal(json.stderr, '');
    assert.deepEqual(json.json, {
      v: 1,
      ok: false,
      error: { code: 'usage', message: 'Unknown or missing command. Run `cairn help`' },
      warnings: [],
    });
  }

  const prefixTypo = await f.run(['config', 'geet', 'language']);
  assert.equal(prefixTypo.code, 2);
  assert.equal(prefixTypo.stdout, '');
  assert.ok(prefixTypo.stderr.includes('\nhint: did you mean `config get`?'), prefixTypo.stderr);

  const prefixTypoJson = await f.run(['config', 'geet', 'language', '--json']);
  assert.equal(prefixTypoJson.code, 2);
  assert.equal(prefixTypoJson.stderr, '');
  assert.deepEqual(prefixTypoJson.json, {
    v: 1,
    ok: false,
    error: { code: 'usage', message: 'Invalid arguments for config.' },
    warnings: [],
  });

  for (const args of [['absent'], ['card', 'del'], ['card', 'xx'], ['foo', 'bar'], ['wiki', 'hok']]) {
    const human = await f.run(args);
    assert.equal(human.code, 2);
    assert.equal(human.stderr, 'usage: Unknown or missing command. Run `cairn help`\n');
  }

  assert.equal(suggestCommand(['card', 'ad']), 'card add');
  assert.equal(suggestCommand(['CARD', 'AD']), 'card add');
  assert.equal(suggestCommand(['confg', 'set', 'language', 'en']), 'config set');
  assert.equal(suggestCommand(['wiki', 'hok']), null);
  assert.equal(suggestCommand(['absent']), null);
  assert.equal(suggestCommand([]), null);
});

test('positional titles and missing --title hint --title in human output and keep JSON unchanged', async (t) => {
  const f = fixture(t);
  for (const type of ['project', 'card', 'note', 'research']) {
    const human = await f.run([type, 'add', 'Acme', '--actor', 'owner']);
    assert.equal(human.code, 2);
    assert.equal(human.stdout, '');
    assert.match(human.stderr, new RegExp(`^usage: Invalid arguments for ${type} add\\.\\nhint: .*--title`, 'u'));

    const json = await f.run([type, 'add', 'Acme', '--actor', 'owner', '--json']);
    assert.equal(json.code, 2);
    assert.equal(json.stderr, '');
    assert.deepEqual(json.json, {
      v: 1,
      ok: false,
      error: { code: 'usage', message: `Invalid arguments for ${type} add.` },
      warnings: [],
    });
  }

  const extraWithTitle = await f.run(['card', 'add', '--title', 'Foo', 'extra', '--actor', 'owner']);
  assert.equal(extraWithTitle.code, 2);
  assert.equal(extraWithTitle.stderr, 'usage: Invalid arguments for card add.\n');

  const missingTitle = await f.run(['project', 'add', '--actor', 'owner']);
  assert.equal(missingTitle.code, 5);
  assert.match(missingTitle.stderr, /^validation: Title is required\.\nhint: Pass `--title <value>`\.\n$/u);

  const missingTitleJson = await f.run(['project', 'add', '--actor', 'owner', '--json']);
  assert.equal(missingTitleJson.code, 5);
  assert.deepEqual(missingTitleJson.json, {
    v: 1,
    ok: false,
    error: { code: 'validation', message: 'Title is required.' },
    warnings: [],
  });
});
