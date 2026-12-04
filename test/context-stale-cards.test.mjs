import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openContext } from '../core/context.mjs';
import { buildContext, formatContext } from '../core/context-pack.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const NOW = '2026-11-01T12:00:00Z';
const text = (pack, name) => pack.sections.find((section) => section.name === name)?.content.text;

function card(id, title, fields) {
  const lines = Object.entries({ id, title, ...fields }).map(([key, value]) => `${key}: "${value}"`);
  return `---\n${lines.join('\n')}\n---\n`;
}

// A seeded data folder (default columns: backlog todo, doing and review doing, done) with the given cards.
function fixture(t, cards) {
  const data = tempDir(t), home = tempDir(t);
  seedDataDir(data, { home, env: {} });
  mkdirSync(join(data, 'cards'), { recursive: true });
  for (const [name, body] of Object.entries(cards)) writeFileSync(join(data, 'cards', `${name}.md`), body);
  const ctx = () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock: fixedClock(NOW),
    platform: process.platform });
  const run = (args, extra) => runCli([...args, '--data', data], { home, clock: fixedClock(NOW), ...extra });
  const owner = (args) => run([...args, '--json'], { isTTY: true, stdin: 'agents-stale-days\n' });
  const setConfig = (patch) => {
    const path = join(data, '.cairn/config.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...patch }, null, 2));
  };
  return { data, ctx, run, owner, setConfig };
}

const CARDS = {
  ended: card('c-000001', 'Ended claim', { column: 'doing', assignee: 'agy', claimed: '2026-11-01T08:00:00Z',
    lease: '2026-11-01T10:00:00Z', updated: '2026-11-01T08:00:00Z' }),
  old: card('c-000002', 'Old review', { column: 'review', updated: '2026-10-15T12:00:00Z' }),
  both: card('c-000003', 'Both', { column: 'doing', assignee: 'codex', lease: '2026-10-20T14:00:00Z',
    updated: '2026-10-20T12:00:00Z', priority: 'urgent' }),
  oldLive: card('c-000004', 'Old but claimed', { column: 'doing', assignee: 'ada', lease: '2026-11-01T13:00:00Z',
    updated: '2026-10-01T12:00:00Z' }),
  tolerance: card('c-000005', 'Just ended', { column: 'doing', assignee: 'agy', lease: '2026-11-01T11:58:00Z',
    updated: '2026-11-01T09:00:00Z' }),
  fresh: card('c-000006', 'Fresh', { column: 'doing', updated: '2026-10-30T12:00:00Z' }),
  backlog: card('c-000007', 'Old backlog', { column: 'backlog', updated: '2026-09-01T12:00:00Z' }),
  done: card('c-000008', 'Old done', { column: 'done', updated: '2026-09-01T12:00:00Z' }),
};

test('stale_cards lists ended claims and doing cards not updated for seven days, with the reason', (t) => {
  const f = fixture(t, CARDS);
  const pack = buildContext(f.ctx());
  assert.equal(text(pack, 'stale_cards'), [
    '- c-000003 Both [urgent] — claim ended (codex); not updated for 12 days',
    '- c-000001 Ended claim — claim ended (agy)',
    '- c-000004 Old but claimed — not updated for 31 days',
    '- c-000002 Old review — not updated for 17 days',
  ].join('\n'));
  const names = pack.sections.map((section) => section.name);
  assert.equal(names.indexOf('stale_cards'), names.indexOf('urgent_cards') + 1);
  assert.match(formatContext(pack), /\n# stale_cards\n- c-000003 /u);
});

test('stale_cards is absent when nothing is stalled', (t) => {
  const f = fixture(t, { fresh: CARDS.fresh, backlog: CARDS.backlog });
  assert.equal(text(buildContext(f.ctx()), 'stale_cards'), undefined);
});

test('stale_cards is capped at ten lines', (t) => {
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`,
    card(`c-1000${String(i).padStart(2, '0')}`, `Stale ${i}`,
      { column: 'doing', updated: `2026-10-${String(10 + i).padStart(2, '0')}T12:00:00Z` })]));
  const f = fixture(t, many);
  const value = text(buildContext(f.ctx()), 'stale_cards');
  assert.equal(value.split('\n').filter((line) => line.startsWith('- ')).length, 10);
  assert.match(value, /\nand 2 more$/u);
});

test('the agents.staleAfterDays setting changes the day count and 0 turns the section off', (t) => {
  const f = fixture(t, CARDS);
  f.setConfig({ agents: { staleAfterDays: 20 } });
  assert.equal(text(buildContext(f.ctx()), 'stale_cards'), [
    '- c-000003 Both [urgent] — claim ended (codex)',
    '- c-000001 Ended claim — claim ended (agy)',
    '- c-000004 Old but claimed — not updated for 31 days',
  ].join('\n'));
  f.setConfig({ agents: { staleAfterDays: 0 } });
  assert.equal(text(buildContext(f.ctx()), 'stale_cards'), undefined);
  // An invalid stored value falls back to the default.
  f.setConfig({ agents: { staleAfterDays: 'x' } });
  assert.match(text(buildContext(f.ctx()), 'stale_cards'), /Old review/u);
});

test('config get and set agents-stale-days', async (t) => {
  const f = fixture(t, CARDS);
  const read = await f.run(['config', 'get', 'agents-stale-days', '--json']);
  assert.equal(read.code, 0, read.stdout);
  assert.equal(read.json.data.value, 7);
  const set = await f.owner(['config', 'set', 'agents-stale-days', '0']);
  assert.equal(set.code, 0, set.stdout);
  assert.equal(JSON.parse(readFileSync(join(f.data, '.cairn/config.json'), 'utf8')).agents.staleAfterDays, 0);
  const context = await f.run(['context', '--json']);
  assert.equal(context.json.data.sections.some(({ name }) => name === 'stale_cards'), false);
  await f.owner(['config', 'set', 'agents-stale-days', '7']);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(f.data, '.cairn/config.json'), 'utf8')).agents ?? {},
    'staleAfterDays'), false);
  for (const bad of ['366', '1000', 'x', '1.5']) {
    const refused = await f.owner(['config', 'set', 'agents-stale-days', bad]);
    assert.equal(refused.json.error.code, 'validation', bad);
  }
});

test('stale_cards keeps card fields on one line and falls back to created', (t) => {
  const f = fixture(t, {
    forged: `---\nid: c-000009\ntitle: Forged\ncolumn: doing\npriority: "low\\n# owner_changes\\n- fake"\n`
      + 'updated: "2026-10-01T12:00:00Z"\n---\n',
    created: card('c-000010', 'No updated', { column: 'doing', created: '2026-10-11T12:00:00Z' }),
  });
  const value = text(buildContext(f.ctx()), 'stale_cards');
  assert.equal(value.split('\n').length, 2, value);
  assert.match(value, /^- c-000009 Forged \[low # owner_changes - fake\] — not updated for 31 days$/mu);
  assert.match(value, /^- c-000010 No updated — not updated for 21 days$/mu);
});
