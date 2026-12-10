import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { suggestCommand } from '../cli/registry.mjs';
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
  const human = await f.run(['status', '--data', missing]);
  assert.equal(human.code, 5);
  assert.equal(human.stdout, '');
  assert.match(human.stderr, /^validation: Initialization is required\.\nhint: .*cairn init.*cairnboard/u);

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
});

test('unknown commands suggest the closest command in human output without changing JSON', async (t) => {
  const f = fixture(t, false);
  for (const [args, suggestion] of [
    [['card', 'ad'], 'card add'],
    [['card', 'showw', 'c-000001'], 'card show'],
    [['help', 'card', 'ad'], 'card add'],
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

  for (const args of [['absent'], ['card', 'del'], ['card', 'xx'], ['foo', 'bar']]) {
    const human = await f.run(args);
    assert.equal(human.code, 2);
    assert.equal(human.stderr, 'usage: Unknown or missing command. Run `cairn help`\n');
  }

  assert.equal(suggestCommand(['card', 'ad']), 'card add');
  assert.equal(suggestCommand(['CARD', 'AD']), 'card add');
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
