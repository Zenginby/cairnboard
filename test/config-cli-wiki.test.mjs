import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { readEvents } from '../core/events.mjs';
import { openContext } from '../core/context.mjs';
import { revision } from '../core/store.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const DAYS = 'wiki-stale-days';
const LINKS = 'wiki-rule.links';

function fixture(t) {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-12-16T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const file = join(data, '.cairn/config.json');
  const run = (args, extra) => runCli(args, { home, data, clock, ...extra });
  const owner = (args, word = args[2]) => run([...args, '--json'], { isTTY: true, stdin: `${word}\n` });
  const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const events = () => readEvents(openContext({ mode: 'write', dataDir: data, home, env: {}, clock,
    actor: 'cli:owner' })).filter((item) => item.op === 'config.change');
  const rev = () => revision(fs.readFileSync(file));
  return { file, run, owner, stored, events, rev };
}

test('config get and set wiki-stale-days, 180 until set and removed again at 180', async (t) => {
  const f = fixture(t);
  assert.equal((await f.run(['config', 'get', DAYS])).stdout, '180\n');
  assert.deepEqual((await f.run(['config', 'get', DAYS, '--json'])).json.data, { name: DAYS, value: 180,
    revision: f.rev() });
  const set = await f.owner(['config', 'set', DAYS, '30']);
  assert.equal(set.code, 0, set.stdout);
  assert.deepEqual(set.json.data, { name: DAYS, value: 30, changed: true, revision: f.rev(),
    fields: ['lint.staleDays'] });
  assert.equal(f.stored().lint.staleDays, 30);
  assert.equal((await f.run(['config', '--json'])).json.data.wikiStaleDays, 30);
  const back = await f.owner(['config', 'set', DAYS, '180']);
  assert.equal(back.json.data.changed, true);
  assert.equal(Object.hasOwn(f.stored().lint ?? {}, 'staleDays'), false);
  assert.deepEqual(f.events().map((item) => item.fields), [['lint.staleDays'], ['lint.staleDays']]);
});

test('config set wiki-stale-days refuses values outside 0 to 3650 without a write', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  for (const bad of ['3651', '10000', '1.5', 'x', '']) {
    const refused = await f.owner(['config', 'set', DAYS, bad]);
    assert.equal(refused.code, 5, bad);
    assert.equal(refused.json.error.message, 'Invalid setting: lint.staleDays');
  }
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal((await f.owner(['config', 'set', DAYS, '3650'])).code, 0);
  assert.equal(f.stored().lint.staleDays, 3650);
  const agents = await f.owner(['config', 'set', 'agents-stale-days', '1000']);
  assert.equal(agents.code, 5, 'the agents days keep their 365 limit');
});

test('config get wiki-rules lists every write rule with its severity and whether it is the default', async (t) => {
  const f = fixture(t);
  const lines = (await f.run(['config', 'get', 'wiki-rules'])).stdout.trim().split('\n');
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line.endsWith('\tdefault')), lines.join('|'));
  const set = await f.owner(['config', 'set', LINKS, 'error']);
  assert.equal(set.code, 0, set.stdout);
  assert.deepEqual(set.json.data, { name: LINKS, value: 'error', changed: true, revision: f.rev(),
    fields: ['rules'] });
  assert.deepEqual(f.stored().rules, { links: 'error' });
  const text = (await f.run(['config', 'get', 'wiki-rules'])).stdout;
  assert.match(text, /^links\terror$/mu);
  const json = (await f.run(['config', 'get', 'wiki-rules', '--json'])).json.data;
  assert.deepEqual(json.value.find((rule) => rule.name === 'links'),
    { name: 'links', stored: 'error', severity: 'error', default: 'warn' });
  const cleared = await f.owner(['config', 'set', LINKS, 'default']);
  assert.equal(cleared.json.data.value, null);
  assert.equal(Object.hasOwn(f.stored(), 'rules'), false);
});

test('config set wiki-rule refuses unknown rules and severities, and keeps dry-run and if-revision', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  const bad = await f.owner(['config', 'set', LINKS, 'info']);
  assert.equal(bad.code, 5);
  assert.equal(bad.json.error.message, 'Invalid rule severity. Use error, warn, off or default.');
  const unknown = await f.owner(['config', 'set', 'wiki-rule.stale', 'off']);
  assert.notEqual(unknown.code, 0);
  assert.equal((await f.run(['config', 'get', LINKS])).code === 0, false, 'single rules are set-only');
  const preview = await f.run(['config', 'set', LINKS, 'off', '--dry-run', '--json']);
  assert.equal(preview.code, 0, preview.stdout);
  assert.deepEqual(preview.json.data.fields, ['rules']);
  const stale = await f.owner(['config', 'set', LINKS, 'off', '--if-revision', '0000000000000000']);
  assert.equal(stale.json.error.code, 'conflict');
  const piped = await f.run(['config', 'set', LINKS, 'off', '--json']);
  assert.notEqual(piped.code, 0, 'the owner confirmation is needed');
  assert.deepEqual(fs.readFileSync(f.file), before);
});
