import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { readEvents } from '../core/events.mjs';
import { openContext } from '../core/context.mjs';
import { revision } from '../core/store.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const NAME = 'agents-archive-days';

function fixture(t) {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-29T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const run = (args, extra) => runCli(args, { home, data, clock, ...extra });
  const owner = (args, word = NAME) => run([...args, '--json'], { isTTY: true, stdin: `${word}\n` });
  const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const events = () => readEvents(openContext({ mode: 'write', dataDir: data, home, env: {}, clock,
    actor: 'cli:owner' })).filter((item) => item.op === 'config.change');
  const rev = () => revision(fs.readFileSync(file));
  return { data, file, run, owner, stored, events, rev };
}

test('config get reports agents-archive-days as 0 until set, in text and JSON', async (t) => {
  const f = fixture(t);
  assert.equal((await f.run(['config', 'get', NAME])).stdout, '0\n');
  const got = await f.run(['config', 'get', NAME, '--json']);
  assert.deepEqual(got.json.data, { name: NAME, value: 0, revision: f.rev() });
  assert.equal((await f.run(['config', '--json'])).json.data.agentsArchiveDays, 0);
  const set = await f.owner(['config', 'set', NAME, '30']);
  assert.equal(set.code, 0, set.stdout);
  assert.deepEqual(set.json.data, { name: NAME, value: 30, changed: true, revision: f.rev(),
    fields: ['agents.archiveAfterDays'] });
  assert.deepEqual(f.stored().agents, { archiveAfterDays: 30 });
  assert.equal((await f.run(['config', 'get', NAME])).stdout, '30\n');
  assert.equal((await f.run(['config', 'get', NAME, '--json'])).json.data.value, 30);
  assert.equal((await f.run(['config', '--json'])).json.data.agentsArchiveDays, 30);
});

test('config set writes text output, repeats as unchanged and 0 removes the property', async (t) => {
  const f = fixture(t);
  assert.equal((await f.owner(['config', 'set', NAME, '7'])).code, 0);
  const text = await f.run(['config', 'set', NAME, '7'], { isTTY: true, stdin: `${NAME}\n` });
  assert.equal(text.stdout.trim().split('\n').at(-1), `${NAME}: 7 (unchanged)`);
  const count = f.events().length;
  assert.equal(count, 1);
  assert.deepEqual(f.events()[0].fields, ['agents.archiveAfterDays']);
  const cleared = await f.owner(['config', 'set', NAME, '0']);
  assert.equal(cleared.json.data.value, 0);
  assert.equal(cleared.json.data.changed, true);
  assert.equal(Object.hasOwn(f.stored().agents ?? {}, 'archiveAfterDays'), false);
  assert.equal(f.events().length, 2);
});

test('config set refuses values outside 0 to 365 and needs the owner confirmation', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  for (const bad of ['366', '1.5', 'x', '', '07x', '1e2']) {
    const refused = await f.owner(['config', 'set', NAME, bad]);
    assert.equal(refused.code, 5, bad);
    assert.equal(refused.json.error.code, 'validation');
    assert.equal(refused.json.error.message, 'Invalid setting: agents.archiveAfterDays');
  }
  const wrong = await f.run(['config', 'set', NAME, '5', '--json'], { isTTY: true, stdin: 'nope\n' });
  assert.notEqual(wrong.code, 0);
  const piped = await f.run(['config', 'set', NAME, '5', '--json']);
  assert.notEqual(piped.code, 0);
  assert.deepEqual(fs.readFileSync(f.file), before);
});

test('config set --dry-run and --if-revision', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  const preview = await f.run(['config', 'set', NAME, '14', '--dry-run', '--json']);
  assert.equal(preview.code, 0, preview.stdout);
  assert.deepEqual(preview.json.data, { name: NAME, value: 14, changed: true, revision: f.rev(),
    fields: ['agents.archiveAfterDays'] });
  assert.equal((await f.run(['config', 'set', NAME, '14', '--dry-run'])).stdout, `${NAME}: 14 (dry-run)\n`);
  assert.deepEqual(fs.readFileSync(f.file), before);
  const stale = await f.owner(['config', 'set', NAME, '14', '--if-revision', '0000000000000000']);
  assert.equal(stale.json.error.code, 'conflict');
  assert.deepEqual(fs.readFileSync(f.file), before);
  const ok = await f.owner(['config', 'set', NAME, '14', '--if-revision', f.rev()]);
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(f.stored().agents.archiveAfterDays, 14);
});
