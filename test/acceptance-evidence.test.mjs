import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptanceItems, setAcceptance } from '../core/frontmatter.mjs';
import { runCli } from './support/cli.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';

const clock = fixedClock('2026-11-20T12:00:00Z');
const PR = 'https://github.com/acme/orbit/pull/12';

async function setup(t, { evidence = false } = {}) {
  const home = tempDir(t), root = tempDir(t);
  seedDataDir(root, { home, env: {}, clock });
  const cli = (args, opts = {}) => runCli([...args, '--data', root], { home, clock, ...opts });
  const write = async (args, opts = {}) => cli([...args, '--actor', 'codex', '--json'], opts);
  const project = (await write(['project', 'add', '--title', 'Orbit',
    ...(evidence ? ['--evidence', 'required'] : [])])).json.data;
  const card = (await write(['card', 'add', '--title', 'Ship it', '--project', project.id, '--body', '-'],
    { stdin: '## Acceptance\n\n- [ ] Tests pass\n- [ ] Docs updated\n\n## Notes\n\nx\n' })).json.data;
  await write(['card', 'claim', card.id]);
  const file = () => {
    const name = readdirSync(join(root, 'cards')).find((entry) => entry.endsWith('.md'));
    return readFileSync(join(root, 'cards', name), 'utf8');
  };
  return { cli, write, root, project, card, file };
}

test('evidence lines sit below their item and do not count as items', () => {
  const body = '## Acceptance\n\n- [x] One\n  - Evidence: https://x.test/1\n- [ ] Two\n    - [ ] Nested\n'
    + '- [x] Three\n- Evidence: not indented\n\n## Comments\n  - Evidence: elsewhere\n';
  assert.deepEqual(acceptanceItems(body).map(({ checked, text, evidence }) => [checked, text, evidence]), [
    [true, 'One', 'https://x.test/1'], [false, 'Two', null], [false, 'Nested', null], [true, 'Three', null]]);
  const text = '---\ntitle: T\n---\n## Acceptance\r\n- [ ] One\r\n- [ ] Two';
  const once = setAcceptance(text, 1, true, '[[note]]');
  assert.equal(once, '---\ntitle: T\n---\n## Acceptance\r\n- [x] One\r\n  - Evidence: [[note]]\r\n- [ ] Two');
  assert.equal(setAcceptance(once, 1, true, '[[other]]'),
    '---\ntitle: T\n---\n## Acceptance\r\n- [x] One\r\n  - Evidence: [[other]]\r\n- [ ] Two');
  assert.equal(setAcceptance(once, 2, true, PR).endsWith(`- [x] Two\r\n  - Evidence: ${PR}`), true);
  // Unchecking keeps the reference; checking without evidence keeps it too.
  assert.match(setAcceptance(once, 1, false), /- \[ \] One\r\n {2}- Evidence: \[\[note\]\]/u);
});

test('card check records evidence and the JSON envelope carries it', async (t) => {
  const { write, cli, card, project, file } = await setup(t);
  const checked = await write(['card', 'check', card.id, '1', '--evidence', PR]);
  assert.equal(checked.code, 0, checked.stdout);
  assert.ok(file().includes(`- [x] Tests pass\n  - Evidence: ${PR}\n- [ ] Docs`));
  // An entity reference must resolve and is stored by id.
  await write(['card', 'check', card.id, '2', '--evidence', project.id]);
  assert.match(file(), new RegExp(`- \\[x\\] Docs updated\\n {2}- Evidence: ${project.id}\\n`, 'u'));
  const shown = (await cli(['card', 'show', card.id, '--json'])).json.data;
  assert.deepEqual(shown.meta.acceptance, { done: 2, total: 2,
    items: [{ n: 1, checked: true, evidence: PR }, { n: 2, checked: true, evidence: project.id }] });
  for (const bad of ['nothing-here', 'two words', 'javascript:alert(1)', 'ftp://x.test/a', '']) {
    const refused = await write(['card', 'check', card.id, '1', `--evidence=${bad}`]);
    assert.equal(refused.code, 5, bad);
    assert.match(refused.json.error.message, /Evidence must be/u);
  }
  const both = await write(['card', 'check', card.id, '1', '--uncheck', '--evidence', PR]);
  assert.equal(both.code, 5);
  // A wiki link is kept as written, and an existing line is replaced rather than added again.
  await write(['card', 'check', card.id, '1', '--evidence', '[[2026-11-20#Ship it]]']);
  assert.equal(file().match(/Evidence:/gu).length, 2);
  assert.match(file(), /- \[x\] Tests pass\n {2}- Evidence: \[\[2026-11-20#Ship it\]\]\n/u);
});

test('a project that requires evidence stops card done on a checked item without it', async (t) => {
  const { write, cli, card, project } = await setup(t, { evidence: true });
  assert.equal((await cli(['project', 'show', project.id, '--json'])).json.data.meta.evidence, 'required');
  await write(['card', 'check', card.id, '1', '--evidence', PR]);
  await write(['card', 'check', card.id, '2']);
  const stopped = await write(['card', 'done', card.id]);
  assert.equal(stopped.code, 5);
  assert.match(stopped.json.error.message, /requires evidence.*item 2 has none/u);
  // Unchecked items still only warn.
  await write(['card', 'check', card.id, '2', '--uncheck']);
  const done = await write(['card', 'done', card.id]);
  assert.equal(done.code, 0, done.stdout);
  assert.deepEqual(done.json.warnings, ['acceptance_open:1/2']);
});

test('evidence is off by default and the project setting can be turned off again', async (t) => {
  const { write, card, project } = await setup(t);
  await write(['card', 'check', card.id, '1']);
  assert.equal((await write(['card', 'done', card.id], { })).code, 0);
  assert.equal((await write(['project', 'update', project.id, '--evidence', 'maybe'])).code, 5);
  await write(['project', 'update', project.id, '--evidence', 'required']);
  const off = await write(['project', 'update', project.id, '--evidence', 'off']);
  assert.equal(off.code, 0);
  assert.equal(off.json.data.meta.evidence, undefined);
});

test('existing cards without evidence keep working', async (t) => {
  const { write, root, card, file } = await setup(t, { evidence: true });
  const name = readdirSync(join(root, 'cards')).find((entry) => entry.endsWith('.md'));
  writeFileSync(join(root, 'cards', name), file().replace('- [ ] Tests pass', '- [X] Tests pass'));
  const stopped = await write(['card', 'done', card.id]);
  assert.equal(stopped.code, 5);
  assert.match(stopped.json.error.message, /item 1 has none/u);
});
