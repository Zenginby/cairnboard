import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { suggestCommand } from '../cli/registry.mjs';
import { openContext } from '../core/context.mjs';
import * as entity from '../core/entity.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

// The hint line of human output; `--json` carries the same text in `error.hint`.
const hintOf = (response) => /\nhint: (.*)\n$/u.exec(response.stderr)?.[1];

function fixture(t, initialized = true) {
  const home = tempDir(t), data = tempDir(t), cwd = tempDir(t);
  const clock = fixedClock('2026-11-01T12:00:00Z');
  if (initialized) seedDataDir(data, { home, env: {}, clock });
  const opts = { home, data, cwd, clock };
  return { ...opts, opts, run: (args, extra) => runCli(args, { ...opts, ...extra }) };
}

test('uninitialized data error hints cairn init and cairnboard in human and JSON output', async (t) => {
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
    error: { code: 'validation', message: 'Initialization is required.', hint: hintOf(withFlag) },
    warnings: [],
  });
});

test('actor_required hints --actor and CAIRN_ACTOR=owner in human and JSON output', async (t) => {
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
      error: { code: 'actor_required', message, hint: hintOf(human) },
      warnings: [],
    });
  }
});

test('a write without an actor is the owner\'s only in a person\'s own terminal', async (t) => {
  const f = fixture(t);
  const add = (title, extra = [], opts = {}) => f.run(['card', 'add', '--title', title, ...extra], opts);
  const own = await add('Own', [], { isTTY: true });
  assert.equal(own.code, 0, own.stderr);
  assert.equal((await add('Named', [], { isTTY: true, env: { CAIRN_ACTOR: 'acme' } })).code, 0);
  const actors = (await f.run(['changes', '--json'])).json.data.changes.map((item) => item.actor);
  assert.deepEqual([...new Set(actors)].sort(), ['cli:acme', 'cli:owner']);
  assert.equal((await f.run(['card', 'list', '--assignee', 'me'], { isTTY: true })).code, 0);
  assert.equal((await f.run(['export', 'board'], { isTTY: true })).code, 0);
  for (const actor of ['', 'Not Valid']) {
    const refused = await f.run(['export', 'board', '--actor', actor], { isTTY: true });
    assert.match(refused.stderr, /^actor_required: /u);
  }

  for (const [extra, opts] of [
    [[], {}],
    [['--json'], { isTTY: true }],
    [['--actor', ''], { isTTY: true }],
    [[], { isTTY: true, stdout: { isTTY: false } }],
    [[], { isTTY: true, env: { CLAUDECODE: '1' } }],
    [[], { isTTY: true, env: { CODEX_THREAD_ID: 'fixture' } }],
  ]) {
    const refused = await add('Refused', extra, opts);
    assert.equal(refused.code, 2, JSON.stringify([extra, opts]));
    assert.match(refused.stdout + refused.stderr, /actor_required/u);
  }
});

test('not_found repeats the searched ref in human and JSON output', async (t) => {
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
      error: { code: 'not_found', message, hint: hintOf(human) },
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

test('unknown commands suggest the closest command in human and JSON output', async (t) => {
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
      error: { code: 'usage', message: 'Unknown or missing command. Run `cairn help`', hint: hintOf(human) },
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
    error: { code: 'usage', message: 'Invalid arguments for config.', hint: hintOf(prefixTypo) },
    warnings: [],
  });

  for (const args of [['absent'], ['foo', 'bar']]) {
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

test('positional titles and missing --title hint --title in human and JSON output', async (t) => {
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
      error: { code: 'usage', message: `Invalid arguments for ${type} add.`, hint: hintOf(human) },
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
    error: { code: 'validation', message: 'Title is required.', hint: hintOf(missingTitle) },
    warnings: [],
  });
});

test('common verbs, plurals and swapped words point at the real command; other words list the group', async (t) => {
  const f = fixture(t, false);
  for (const [args, suggestion] of [
    [['card', 'create'], 'card add'], [['card', 'del', 'c-1'], 'card rm'], [['note', 'edit'], 'note update'],
    [['project', 'get'], 'project show'], [['cards'], 'card list'], [['notes', 'new'], 'note add'],
    [['add', 'card'], 'card add'], [['list', 'cards'], 'card list'], [['help', 'cards'], 'card list'],
  ]) assert.equal(hintOf(await f.run(args)), `did you mean \`${suggestion}\`?`, args.join(' '));
  assert.match(hintOf(await f.run(['card', 'xx'])), /^`card` commands: list, show, add, .*check\.$/u);
  const hidden = hintOf(await f.run(['wiki', 'hok']));
  assert.match(hidden, /^`wiki` commands: /u);
  assert.ok(!hidden.includes('hook'), 'internal commands stay out');
});

test('a command group lists its commands from a bare word, --help and help', async (t) => {
  const f = fixture(t, false);
  const [bare, flag, help] = [await f.run(['card']), await f.run(['card', '--help']), await f.run(['help', 'card'])];
  assert.equal(bare.code, 0);
  assert.match(bare.stdout, /^Usage: cairn card <command> \[options\]\n/u);
  for (const name of ['list', 'show <ref>', 'claim <ref>', 'check <ref> <n>']) {
    assert.ok(bare.stdout.includes(`\n  card ${name} `), name);
  }
  assert.ok(!bare.stdout.includes('note add'));
  assert.equal(flag.stdout, bare.stdout);
  assert.equal(help.stdout, bare.stdout);
  // Forgetting the command word must not look like a successful write.
  const forgotten = await f.run(['card', '--title', 'x', '--json']);
  assert.equal(forgotten.code, 2);
  assert.match(forgotten.json.error.hint, /^`card` commands: /u);
  const json = await f.run(['card', '--json']);
  assert.ok(json.json.data.commands.every(({ name }) => name.startsWith('card ')));
  const config = await f.run(['help', 'config']);
  assert.match(config.stdout, /^Usage: cairn config \[options\]\n[^]*Related commands:\n {2}config get /u);
});

test('command help marks required options and leaves out general options without effect', async (t) => {
  const f = fixture(t, false);
  const help = async (...args) => (await f.run(['help', ...args])).stdout;
  const add = await help('card', 'add');
  assert.match(add, /^Usage: cairn card add --title <value> \[options\]\n/u);
  assert.match(add, /--title <value> +Set the title\. Required\./u);
  assert.ok(add.indexOf('--column') < add.indexOf('General options:'), 'its own options come first');
  const start = await help('start');
  for (const name of ['if-revision', 'dry-run', 'actor', 'json', 'project']) {
    assert.ok(!start.includes(`--${name}`), name);
  }
  assert.match(await help('card', 'list'), /--actor/u, '--assignee me needs an actor');
  assert.match(await help('card', 'done'), /--if-revision/u);
  for (const [name, shown, left] of [
    ['context', ['actor', 'dry-run', 'project'], ['if-revision']],
    ['journal export', ['dry-run'], ['actor', 'if-revision', 'project']],
    ['config set', ['actor', 'if-revision'], ['project']],
    ['config clear-shadow', ['actor', 'dry-run'], ['if-revision', 'project']],
    ['export board', ['actor'], ['if-revision', 'project']],
    ['journal add', ['if-revision', 'project'], []],
    ['card add', ['project', 'actor'], ['if-revision']],
    ['restore', ['actor'], ['dry-run', 'if-revision', 'project']],
    ['agent archive', ['actor', 'dry-run'], ['if-revision', 'project']],
    ['search', ['raw'], ['project', 'actor']],
  ]) {
    const text = await help(...name.split(' '));
    for (const option of shown) assert.match(text, new RegExp(`^ {2}--${option}\\b`, 'mu'), `${name} --${option}`);
    for (const option of left) {
      assert.doesNotMatch(text, new RegExp(`^ {2}--${option}\\b`, 'mu'), `${name} --${option}`);
    }
  }
  assert.match(await help('ingest'), /^Usage: cairn ingest --title <value> /u);
});

test('option errors name the option and suggest the closest one', async (t) => {
  const f = fixture(t);
  for (const [args, message, hint] of [
    [['card', 'add', '--titel', 'x'], 'Unknown option --titel for card add.', /^did you mean `--title`\?$/u],
    [['card', 'claim', 'c-1', '--now', 'x'], 'Unknown option --now for card claim.', /cairn help card claim/u],
    [['card', 'add', '--title'], '--title needs a value.', /--title=<value>/u],
    [['card', 'add', '--title', '-5'], '--title needs a value.', /--title=<value>/u],
    [['card', 'list', '--all=1'], '--all takes no value.', /cairn help card list/u],
    // Values that are fine must not take the blame for another option.
    [['card', 'add', '--title=-5', '--titel', 'x'], 'Unknown option --titel for card add.', /--title/u],
    [['card', 'comment', 'c-1', '--body', '-', '--now', 'x'], 'Unknown option --now for card comment.', /cairn help/u],
    // No misleading neighbour: another data folder, or `--next` for `--text`.
    [['note', 'add', '--date', 'x'], 'Unknown option --date for note add.', /cairn help note add/u],
    [['card', 'add', '--text', 'x'], 'Unknown option --text for card add.', /cairn help card add/u],
    [['card', 'add', '--constructor', 'x'], 'Unknown option --constructor for card add.', /cairn help card add/u],
  ]) {
    const human = await f.run(args);
    assert.equal(human.code, 2);
    assert.ok(human.stderr.startsWith(`usage: ${message}\n`), human.stderr);
    assert.match(hintOf(human), hint);
  }
  const dirty = await f.run(['card', 'add', '--ti\x1b[31m\u202etel', 'x', '--json']);
  assert.ok(!/[\u001b\u202e]|\\u001b/u.test(dirty.stdout));
});

test('wrong columns and fixed values name the accepted ones', async (t) => {
  const f = fixture(t);
  const card = await f.run(['card', 'add', '--title', 'Acme', '--actor', 'owner', '--json']);
  const columns = /^Columns: backlog \(todo\), doing \(doing\), /u;
  for (const args of [['card', 'add', '--title', 'x', '--column', 'todo'], ['card', 'move', card.json.data.id, 'todo'],
    ['card', 'list', '--column', 'todo'], ['card', 'list', '--column-role', 'backlog']]) {
    const response = await f.run([...args, '--actor', 'owner', '--json']);
    assert.equal(response.code, 5, args.join(' '));
    assert.match(response.json.error.hint, columns);
  }
  for (const [args, hint] of [
    [['card', 'list', '--priority', 'high'], 'Use urgent, important or low.'],
    [['card', 'add', '--priority', 'high'], 'Use urgent, important or low.'],
    [['project', 'add', '--status', 'done'], 'Use active, paused or archived.'],
    [['research', 'add', '--kind', 'web'], 'Use source, review or analysis.'],
  ]) {
    const title = args[1] === 'add' ? ['--title', 'x'] : [];
    assert.equal(hintOf(await f.run([...args, ...title, '--actor', 'owner'])), hint);
  }
});

test('an option that takes a value in one command stays a plain switch in another', async (t) => {
  const f = fixture(t);
  for (const args of [['--code'], ['--evidence'], ['--evidence', '--code'], ['--code', '--strict']]) {
    const response = await f.run(['wiki', 'lint', ...args, '--json']);
    assert.equal(response.code, 0, response.stdout);
    assert.ok(Array.isArray(response.json.data.findings));
  }
  const help = await f.run(['wiki', 'lint', '--code', '--help']);
  assert.match(help.stdout, /^Usage: cairn wiki lint /u);
});
