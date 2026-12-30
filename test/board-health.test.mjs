import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boardHealth } from '../core/board-health.mjs';
import { openContext } from '../core/context.mjs';
import { runCli } from './support/cli.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { snapshot } from './support/vault.mjs';

const revisions = (data) => [...snapshot(data)]
  .filter(([path]) => !/^\.cairn\/index\.db(?:-wal|-shm|-journal)?$/u.test(path)).sort();

function fixture(t, agents, columns = []) {
  const data = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const put = (path, fields) => {
    const file = join(data, path);
    mkdirSync(dirname(file), { recursive: true });
    const yaml = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n');
    writeFileSync(file, `---\n${yaml}\n---\n`);
  };
  if (agents || columns.length) {
    const path = join(data, '.cairn/config.json');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    if (agents) {
      config.agents = agents;
      config.columns.push({ key: 'archive', label: 'Archive', role: 'done', hidden: true });
    }
    config.columns.push(...columns);
    writeFileSync(path, JSON.stringify(config));
  }
  const ctx = () => openContext({ mode: 'inspect', home, env: {}, clock });
  const card = (id, fields) => put(`cards/${id}.md`, { id: `c-${id}`, title: `Card ${id}`, ...fields });
  const run = (args, extra) => runCli(args, { home, clock, ...extra });
  return { data, ctx, card, put, run };
}

test('board health reports every kind, includes per-card commands, and leaves revisions intact', async (t) => {
  const f = fixture(t, { project: 'p-000001', archiveAfterDays: 10 });
  f.put('projects/agents.md', { id: 'p-000001', title: 'Agents' });
  f.card('000001', { column: 'doing', position: 'a0', assignee: 'bot', lease: '2026-11-01T11:54:59Z' });
  f.card('000002', { column: 'review', position: 'a0', assignee: 'bot', lease: '2026-11-01T11:55:00Z',
    updated: 'unreadable', created: '2026-10-25T12:00:00Z' });
  f.card('000003', { column: 'done', position: 'a0', project: '@projects/agents.md', updated: '2026-10-21' });
  f.card('000004', { column: 'backlog', position: 'a0' });
  f.card('000005', { column: 'backlog', position: 'a0' });
  f.card('000006', { column: 'backlog' });
  f.card('000007', { column: 'doing', position: 'a1' });
  f.card('000008', { column: 'done', position: 'a1', assignee: 'bot', lease: '2026-11-01T13:00:00Z' });
  f.card('000009', { column: 'done', position: 'a2', project: 'p-000001', updated: '2026-10-22T12:00:00Z' });
  f.card('000010', { column: 'archive', position: 'a0', project: 'p-000001', updated: '2026-10-01' });
  f.card('000011', { column: 'done', position: 'a3', project: 'p-000002', updated: '2026-10-01' });

  const before = revisions(f.data);
  const findings = boardHealth(f.ctx());
  assert.deepEqual(findings.map(({ kind, severity, card, fix }) => [kind, severity, card.id, fix]), [
    ['claim_ended', 'warning', 'c-000001', 'cairn card release c-000001'],
    ['stale_doing', 'warning', 'c-000002', "cairn card update c-000002 --now '<current status>'"],
    ['state_mismatch', 'warning', 'c-000008', 'cairn card release c-000008'],
    ['archive_ready', 'warning', 'c-000003', 'cairn card move c-000003 archive'],
    ['position_missing', 'warning', 'c-000006', 'cairn card move c-000006 backlog'],
    ['position_tie', 'warning', 'c-000005', 'cairn card move c-000005 backlog --after c-000004'],
    ['doing_unclaimed', 'info', 'c-000007', 'cairn card claim c-000007'],
  ]);
  assert.deepEqual(findings[0], {
    kind: 'claim_ended', severity: 'warning', card: { id: 'c-000001', title: 'Card 000001', column: 'doing' },
    detail: 'claim ended (bot)', fix: 'cairn card release c-000001',
  });

  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.equal(json.json.ok, true);
  assert.ok(json.json.data.checks.every(({ ok }) => ok));
  assert.deepEqual(json.json.data.findings, findings);
  const counts = { claim_ended: 1, stale_doing: 1, state_mismatch: 1, archive_ready: 1,
    position_missing: 1, position_tie: 1 };
  assert.deepEqual(json.json.data.counts, { ...counts, doing_unclaimed: 1 });
  assert.equal(json.json.data.total, 7);

  const text = await f.run(['doctor', '--board']);
  assert.equal(text.code, 0, text.stdout);
  assert.match(text.stdout, /position_tie \(1\):\n  c-000005 /u);
  assert.match(text.stdout, /    cairn card move c-000005 backlog --after c-000004/u);
  assert.match(text.stdout, /\nInfo:\ndoing_unclaimed \(1\):\n  c-000007 [^\n]+\n    cairn card claim c-000007\n/u);
  assert.match(text.stdout, /Board health: 7 findings\./u);
  assert.match(text.stdout, /Suggested writes require --actor with your actor name\./u);
  const explicit = await f.run(['doctor', '--board', '--json', '--data', f.data]);
  assert.equal(explicit.code, 0, explicit.stdout);
  assert.deepEqual(explicit.json.data.findings.map(({ fix }) => fix),
    findings.map(({ fix }) => `${fix} --data '${f.data}'`));
  assert.deepEqual(revisions(f.data), before);

  const context = await f.run(['context', '--dry-run', '--json']);
  assert.equal(context.code, 0, context.stdout);
  const health = context.json.data.sections.find(({ name }) => name === 'board_health');
  assert.equal(health.content.text,
    `${Object.entries(counts).map(([kind, count]) => `${kind}: ${count}`).join(', ')}. Run cairn doctor --board.`);
  const tight = await f.run(['context', '--dry-run', '--budget', '0', '--json']);
  assert.equal(tight.json.data.sections.find(({ name }) => name === 'board_health').truncated, true);
});

test('clean boards omit the context section and report zero findings', async (t) => {
  const f = fixture(t, { archiveAfterDays: 10 });
  f.card('000001', { column: 'backlog', position: 'a0' });
  assert.deepEqual(boardHealth(f.ctx()), []);
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data.findings, []);
  assert.deepEqual(json.json.data.counts, {});
  assert.equal(json.json.data.total, 0);
  const context = await f.run(['context', '--json']);
  assert.ok(context.json.data.sections.every(({ name }) => name !== 'board_health'));
});

test('disabled staleness and archive leave expired claims reportable', (t) => {
  const f = fixture(t, { staleAfterDays: 0, project: 'p-000001', archiveAfterDays: 0 });
  f.put('projects/agents.md', { id: 'p-000001', title: 'Agents' });
  f.card('000001', { column: 'doing', position: 'a0', assignee: 'bot', lease: '2026-10-01', updated: '2026-10-01' });
  f.card('000002', { column: 'done', position: 'a0', project: 'p-000001', updated: '2026-10-01' });
  assert.deepEqual(boardHealth(f.ctx()).map(({ kind }) => kind), ['claim_ended']);
});

test('context omits board health when the board only has intentionally unclaimed doing cards', async (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'doing', position: 'a0' });
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data.findings, [{
    kind: 'doing_unclaimed', severity: 'info', card: { id: 'c-000001', title: 'Card 000001', column: 'doing' },
    detail: 'doing card has no claim; claim it or leave it if this is intentional', fix: 'cairn card claim c-000001',
  }]);
  const context = await f.run(['context', '--json']);
  assert.equal(context.code, 0, context.stdout);
  assert.ok(context.json.data.sections.every(({ name }) => name !== 'board_health'));
});

test('doing claim findings use the lease and only suggest claims in the first doing column', async (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'doing', position: 'a0', assignee: 'bot' });
  f.card('000002', { column: 'doing', position: 'a1', assignee: '   ', lease: '2026-10-01' });
  f.card('000003', { column: 'doing', position: 'a2', assignee: 'bot', lease: '2026-10-01' });
  f.card('000004', { column: 'doing', position: 'a3', assignee: 'bot', lease: '2026-11-02' });
  f.card('000005', { column: 'review', position: 'a0', assignee: 'bot', lease: 'invalid' });
  f.card('000006', { column: 'done', position: 'a0', assignee: '\t ', lease: '2026-11-02' });
  f.card('000007', { column: 'doing', position: 'a4', assignee: '\t ', lease: '2026-11-02' });
  const findings = boardHealth(f.ctx());
  assert.deepEqual(findings.map(({ kind, card, fix }) => [kind, card.id, fix]), [
    ['claim_ended', 'c-000003', 'cairn card release c-000003'],
    ['doing_unclaimed', 'c-000001', 'cairn card claim c-000001'],
    ['doing_unclaimed', 'c-000002', 'cairn card claim c-000002'],
    ['doing_unclaimed', 'c-000005', null],
    ['doing_unclaimed', 'c-000007', 'cairn card claim c-000007'],
  ]);
  assert.match(findings.find(({ card }) => card.id === 'c-000005').detail, /claiming would move it to doing/u);
  const context = await f.run(['context', '--json']);
  assert.equal(context.code, 0, context.stdout);
  const stale = context.json.data.sections.find(({ name }) => name === 'stale_cards').content.text;
  assert.match(stale, /c-000003/u);
  assert.doesNotMatch(stale, /c-000002/u);
  const claimed = await f.run(['card', 'claim', 'c-000007', '--actor', 'bot', '--json']);
  assert.equal(claimed.code, 0, claimed.stdout);
});

test('project context counts only its warnings, including ties with cards from another project', async (t) => {
  const f = fixture(t);
  f.put('projects/one.md', { id: 'p-000001', title: 'Project One' });
  f.put('projects/two.md', { id: 'p-000002', title: 'Project Two' });
  f.put('projects/three.md', { id: 'p-000003', title: 'Project Three' });
  f.card('000001', { column: 'backlog', position: 'a0', project: 'p-000002' });
  f.card('000002', { column: 'backlog', position: 'a0', project: '@projects/one.md' });
  f.card('000003', { column: 'backlog', project: 'p-000002' });
  f.card('000004', { column: 'done', project: '@projects/one', assignee: 'bot', lease: '2026-11-02' });
  const summary = async (project) => {
    const result = await f.run(['context', '--project', project, '--json']);
    assert.equal(result.code, 0, result.stdout);
    return result.json.data.sections.find(({ name }) => name === 'board_health')?.content.text;
  };
  assert.equal(await summary('Project One'), 'state_mismatch: 1, position_tie: 1. Run cairn doctor --board.');
  assert.equal(await summary('p-000002'), 'position_missing: 1. Run cairn doctor --board.');
  assert.equal(await summary('p-000003'), undefined);
});

test('position checks skip done columns and hidden working columns', (t) => {
  const f = fixture(t, undefined, [{ key: 'later', label: 'Later', role: 'todo', hidden: true }]);
  f.card('000001', { column: 'done' });
  f.card('000002', { column: 'done', position: 'a0' });
  f.card('000003', { column: 'done', position: 'a0' });
  f.card('000004', { column: 'later' });
  f.card('000005', { column: 'later', position: 'a0' });
  f.card('000006', { column: 'later', position: 'a0' });
  assert.deepEqual(boardHealth(f.ctx()), []);
});

test('each suggested position fix preserves the displayed order when run in report order', async (t) => {
  const f = fixture(t);
  // Path and ID order disagree. The board breaks equal positions by path.
  const positions = [null, null, 'a0', 'a0', null, 'a0', 'a1'];
  positions.forEach((position, index) => {
    f.put(`cards/backlog-${index}.md`, {
      id: `c-00000${7 - index}`, title: `Planning card ${index}`, column: 'backlog', position,
    });
  });
  const claimed = { column: 'review', assignee: 'bot', lease: '2026-11-02' };
  f.card('000008', { ...claimed, position: 'Zz' });
  f.card('000009', claimed);
  f.card('000010', claimed);

  const workingColumns = async () => {
    const board = await f.run(['board', '--json']);
    assert.equal(board.code, 0, board.stdout);
    return board.json.data.columns.filter(({ key }) => ['backlog', 'review'].includes(key));
  };
  const order = (columns) => columns.map(({ cards }) => cards.map(({ id }) => id));
  const before = order(await workingColumns());
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  const fixes = json.json.data.findings.map(({ fix }) => fix);
  assert.deepEqual(fixes, [
    'cairn card move c-000002 backlog --after c-000003',
    'cairn card move c-000003 backlog --after c-000004',
    'cairn card move c-000004 backlog --after c-000005',
    'cairn card move c-000007 backlog --before c-000006',
    'cairn card move c-000006 backlog --after c-000007',
    'cairn card move c-000010 review',
    'cairn card move c-000009 review --after c-000008',
  ]);
  const text = await f.run(['doctor', '--board']);
  assert.equal(text.code, 0, text.stdout);
  assert.deepEqual(text.stdout.split('\n').filter((line) => line.startsWith('    cairn ')).map((line) => line.trim()),
    fixes);
  for (const fix of fixes) {
    const moved = await f.run([...fix.split(' ').slice(1), '--actor', 'bot', '--json']);
    assert.equal(moved.code, 0, `${fix}: ${moved.stdout}`);
    assert.deepEqual(order(await workingColumns()), before);
  }
  for (const { cards } of await workingColumns()) {
    const keys = cards.map(({ meta }) => meta.position);
    assert.ok(keys.every(Boolean));
    assert.equal(new Set(keys).size, cards.length);
  }
});

test('unreadable fields are treated as missing and path selectors identify cards without IDs', (t) => {
  const f = fixture(t, { project: 'p-000001', archiveAfterDays: 10 });
  f.put('projects/agents.md', { id: 'p-000001', title: 'Agents' });
  f.put('cards/odd name.md', { id: { invalid: true }, title: ['bad'], column: 'doing',
    position: { toString: null }, updated: { toString: null }, assignee: ['bot'], lease: '2026-11-02' });
  f.card('000001', { column: 'done', position: 'a0', project: 'p-000001', updated: '2026-10-01' });
  assert.deepEqual(boardHealth(f.ctx()).map(({ kind, card, fix }) => [kind, card.id, fix]), [
    ['archive_ready', 'c-000001', 'cairn card move c-000001 archive'],
    ['position_missing', null, "cairn card move '@cards/odd name.md' doing"],
    ['doing_unclaimed', null, "cairn card claim '@cards/odd name.md'"],
  ]);
});

test('malformed neighbors are reported without suggesting an invalid placement', async (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'backlog', position: 'bad!' });
  f.card('000002', { column: 'backlog', position: 'bad?' });
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data.findings.map(({ kind, fix }) => [kind, fix]), [
    ['position_missing', null], ['position_missing', null],
  ]);
});

test('position findings reject non-ASCII keys and withhold repairs that would generate an invalid key', (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'backlog', position: 'aſ' });
  f.card('000002', { column: 'doing', position: '!', assignee: 'bot', lease: '2026-11-02' });
  f.card('000003', { column: 'doing', position: `A${'0'.repeat(25)}1`, assignee: 'bot', lease: '2026-11-02' });
  assert.deepEqual(boardHealth(f.ctx()).map(({ kind, card, fix }) => [kind, card.id, fix]), [
    ['position_missing', 'c-000001', 'cairn card move c-000001 backlog'],
    // Prepending before the first integer would create the reserved minimum key.
    ['position_missing', 'c-000002', null],
  ]);
});

test('duplicate IDs block their own moves and dependent moves in their position group', async (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'backlog', position: 'a0' });
  f.card('000002', { column: 'backlog', position: 'a0' });
  f.card('000003', { column: 'backlog', position: 'a0' });
  f.card('000004', { column: 'backlog', position: 'a1' });
  f.card('000005', { column: 'backlog', position: 'a1' });
  f.put('cards/duplicate.md', { id: 'c-000002', title: 'Copied card', column: 'review',
    assignee: 'bot', lease: '2026-11-02' });
  const result = await f.run(['doctor', '--board', '--json']);
  assert.equal(result.code, 5, result.stdout);
  const findings = result.json.data.findings;
  assert.deepEqual(findings.map(({ kind, card, fix }) => [kind, card.id, fix]), [
    ['position_tie', 'c-000005', 'cairn card move c-000005 backlog --after c-000004'],
    ['position_tie', 'c-000002', null],
    ['position_tie', 'c-000003', null],
    ['position_missing', 'c-000002', null],
  ]);
  assert.ok(findings.slice(1).every(({ detail }) => detail.includes('duplicate id must be fixed first')));
});

test('fixes use the absolute quoted data directory selected by a relative flag or CAIRN_DATA', async (t) => {
  const f = fixture(t);
  const cwd = tempDir(t), name = "board's files", data = join(cwd, name);
  seedDataDir(data, { register: false });
  mkdirSync(join(data, 'cards'));
  writeFileSync(join(data, 'cards/card.md'), '---\nid: c-000001\ncolumn: backlog\n---\n# Card\n');
  const expected = `cairn card move c-000001 backlog --data '${data.replaceAll("'", "'\\''")}'`;
  for (const [args, extra] of [
    [['--data', name], { cwd, data: f.data }],
    [[], { cwd, env: { CAIRN_DATA: name } }],
  ]) {
    const json = await f.run(['doctor', '--board', '--json', ...args], extra);
    assert.equal(json.code, 0, json.stdout);
    assert.equal(json.json.data.findings[0].fix, expected);
    const text = await f.run(['doctor', '--board', ...args], extra);
    assert.equal(text.code, 0, text.stdout);
    assert.ok(text.stdout.split('\n').includes(`    ${expected}`));
  }
});

test('selectors that cannot be rendered on one line are omitted as targets and anchors', async (t) => {
  const f = fixture(t);
  for (const [index, separator] of ['\u2028', '\u2029', '\u0085', '\u200b'].entries()) {
    f.put(`cards/weird${separator}${index}.md`, { title: `Odd card ${index}`, column: 'doing', position: `a${index}` });
  }
  f.put('cards/000000\u2028anchor.md', { title: 'Anchor', column: 'backlog', position: 'a0' });
  f.card('000001', { column: 'backlog', position: 'a0' });
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 0, json.stdout);
  assert.deepEqual(json.json.data.counts, { position_tie: 1, doing_unclaimed: 4 });
  assert.equal(json.json.data.findings[0].card.id, 'c-000001');
  assert.ok(json.json.data.findings.every(({ fix }) => fix === null));
  const text = await f.run(['doctor', '--board']);
  assert.doesNotMatch(text.stdout, /    cairn card/u);
});

test('archive suggestions distinguish same-title cards without IDs', (t) => {
  const f = fixture(t, { project: 'p-000001', archiveAfterDays: 10 });
  f.put('projects/agents.md', { id: 'p-000001', title: 'Agents' });
  const card = { title: 'Recurring work', column: 'done', project: 'p-000001' };
  f.put('cards/first.md', { ...card, position: 'a0', updated: '2026-10-31' });
  f.put('cards/second.md', { ...card, position: 'a1', updated: '2026-10-01' });
  assert.deepEqual(boardHealth(f.ctx()).map(({ kind, fix }) => [kind, fix]), [
    ['archive_ready', 'cairn card move @cards/second.md archive'],
  ]);
});

test('doctor retains its failure exit when there is a data problem', async (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'unknown' });
  const json = await f.run(['doctor', '--board', '--json']);
  assert.equal(json.code, 5, json.stdout);
  assert.equal(json.json.ok, true);
  assert.ok(json.json.data.checks.some(({ name, ok }) => name === 'unknown_column' && !ok));
  assert.equal(json.json.data.findings[0].kind, 'position_missing');
});

test('only an open card with an unknown project topic needs a fix', (t) => {
  const f = fixture(t, null, [{ key: 'archive', label: 'Archive', role: 'done', hidden: true }]);
  const project = 'p-000001';
  f.put('projects/acme.md', { id: project, title: 'Acme', topics: ['Payments'] });
  f.card('000001', { column: 'backlog', project, topic: 'POS' });
  f.card('000002', { column: 'done', project, topic: 'POS' });
  f.card('000003', { column: 'archive', project, topic: 'POS' });
  f.card('000004', { column: 'backlog', topic: 'POS' });
  f.card('000005', { column: 'backlog', project, topic: 'Payments' });
  const issues = boardHealth(f.ctx()).filter(({ kind }) => kind === 'topic_unknown');
  assert.deepEqual(issues, [{
    kind: 'topic_unknown', severity: 'warning', detail: 'topic POS is not in its project',
    card: { id: 'c-000001', title: 'Card 000001', column: 'backlog' },
    fix: "cairn card update c-000001 --topic '<topic>'",
  }]);
});

test('the claim suggestion names the visible doing column that card claim uses', (t) => {
  const f = fixture(t);
  f.card('000001', { column: 'doing', position: 'a0' });
  const ctx = f.ctx();
  ctx.config = { ...ctx.config, columns: [{ key: 'parked', label: 'Parked', role: 'doing', hidden: true },
    ...ctx.config.columns] };
  const [finding] = boardHealth(ctx).filter(({ kind }) => kind === 'doing_unclaimed');
  assert.equal(finding.fix, 'cairn card claim c-000001');
});
