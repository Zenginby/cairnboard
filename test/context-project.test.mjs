import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';

const atlas = 'p-000001', orbit = 'p-000002';
const text = (pack, name) => pack.sections.find((section) => section.name === name)?.content.text;

function fixture(t) {
  const data = tempDir(t), home = tempDir(t), cwd = tempDir(t);
  const opts = { data, home, clock: fixedClock('2026-11-01T12:00:00Z') };
  seedDataDir(data, { home, register: false });
  const put = (path, body) => {
    mkdirSync(dirname(join(data, path)), { recursive: true });
    writeFileSync(join(data, path), body);
  };
  const page = (path, fields, body = '') => put(path, '---\n'
    + Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`).join('')
    + `---\n${body}`);
  const project = (body, fields = {}) => page('projects/atlas.md', { id: atlas, title: 'Atlas', ...fields }, body);
  const card = (number, fields = {}) => {
    const id = `c-${String(number).padStart(6, '0')}`;
    page(`cards/${id}.md`, { id, title: `Card ${number}`, column: 'backlog',
      position: `a${number.toString(36)}`, project: atlas, ...fields });
    return id;
  };
  const config = (edit) => {
    const path = join(data, '.cairn/config.json');
    const value = JSON.parse(readFileSync(path, 'utf8'));
    edit(value);
    writeFileSync(path, JSON.stringify(value));
  };
  const link = (id = atlas) => writeFileSync(join(cwd, '.cairn'), `project = ${id}\n`);
  const run = (args = [], extra = {}) => runCli(['context', ...args], { ...opts, ...extra });
  const pack = async (args = [], extra = {}) => {
    const result = await run(['--json', '--dry-run', ...args], extra);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return result.json.data;
  };
  return { data, cwd, put, page, project, card, config, link, run, pack };
}

test('an explicit or linked project adds its section, and the link changes no other section', async (t) => {
  const f = fixture(t);
  f.project('Build a map.\nKeep it small.\n');
  f.page('projects/orbit.md', { id: orbit, title: 'Orbit' }, 'Explore.\n');
  f.card(1, { priority: 'urgent' });
  f.card(2, { priority: 'urgent', project: orbit });
  f.put('journal/2026-10-30.md', '# Journal\n## Orbit job\n- Decision: Launch.\n');
  const unlinked = await f.pack();
  assert.deepEqual(unlinked.sections.map(({ name, content }) => [name, content.text]), [
    ['projects', `- Atlas (active) ${atlas}\n- Orbit (active) ${orbit}`],
    ['urgent_cards', '- c-000001 Card 1 [urgent]\n- c-000002 Card 2 [urgent]'],
    ['decisions', '- 2026-10-30 Launch.'],
    ['pending', 'unprocessed_sources: 0\nunprocessed_lessons: 0'],
  ]);
  f.link();
  for (const pack of [await f.pack(['--project', atlas]), await f.pack([], { cwd: f.cwd })]) {
    const names = pack.sections.map(({ name }) => name);
    assert.equal(names[names.indexOf('projects') + 1], 'project');
    assert.equal(text(pack, 'project'), `Atlas ${atlas}\nBuild a map.\nKeep it small.\nNext: c-000001 Card 1`);
  }
  const linked = await f.pack([], { cwd: f.cwd });
  assert.deepEqual(linked.sections.filter(({ name }) => name !== 'project'), unlinked.sections);
  const explicit = await f.pack(['--project', orbit], { cwd: f.cwd });
  assert.equal(text(explicit, 'project'), `Orbit ${orbit}\nExplore.\nNext: c-000002 Card 2`);
  assert.doesNotMatch(text(explicit, 'projects'), /Atlas/u);
});

test('topic counts ignore hidden columns, ties keep project order, and next cards follow board order', async (t) => {
  const f = fixture(t);
  f.config((config) => config.columns.push(
    { key: 'later', label: 'Later', role: 'todo' },
    { key: 'hidden', label: 'Hidden', role: 'todo', hidden: true },
  ));
  f.project('', { topics: { site: 'New site', docs: 'Docs', payments: 'Payments' } });
  f.card(1, { topic: 'payments', position: 'a2' });
  f.card(2, { topic: 'site', position: 'a1' });
  f.card(3, { topic: 'payments', column: 'doing' });
  f.card(4, { topic: 'docs', column: 'later', position: 'a0' });
  f.card(5, { column: 'later', position: 'a1' });
  f.card(6, { topic: 'site', column: 'hidden' });
  f.card(7, { topic: 'site', column: 'done' });
  const pack = await f.pack(['--project', atlas]);
  assert.equal(text(pack, 'project'), `Atlas ${atlas}\n`
    + 'Topics: Payments 2 open, 1 doing; New site 1 open; Docs 1 open; No topic 1 open\n'
    + 'Next: c-000002 Card 2; c-000001 Card 1; c-000004 Card 4');
});

test('a large project keeps whole topic and card entries within both pack budgets', async (t) => {
  const f = fixture(t);
  const labels = Array.from({ length: 50 }, (_, i) => `Topic ${i} `.padEnd(60, 'x'));
  f.project('x'.repeat(5000), { topics: labels });
  for (let i = 1; i <= 30; i++) {
    f.card(i, { title: `Card ${i} `.padEnd(200, 'x'), priority: 'urgent' });
  }
  f.put('journal/2026-10-31.md', '# Journal\n## Work\n' + Array.from({ length: 10 }, (_, i) =>
    `- Decision: ${`Decision ${i} `.padEnd(180, 'x')}\n`).join(''));
  f.link();
  const pack = await f.pack([], { cwd: f.cwd });
  const section = text(pack, 'project');
  assert.ok(section);
  assert.ok(section.length <= 1800);
  const [, body, topics, next] = section.split('\n');
  assert.ok(body.length <= 1000);
  assert.match(body, /^x+…$/u);
  assert.equal(topics, 'Topics: ' + labels.slice(0, 10).map((label) => `${label} 0 open`).join('; ')
    + '; No topic 30 open; and 40 more topics');
  assert.equal(next, 'Next: ' + [1, 2, 3].map((i) =>
    `c-00000${i} ${`Card ${i} `.padEnd(80, 'x')}`).join('; '));
  assert.ok(pack.sections.reduce((sum, item) => sum + item.content.text.length, 0) <= 4800);
  assert.ok(pack.sections.some(({ truncated }) => truncated));
  const before = readdirSync(f.data, { recursive: true }).sort();
  const hook = await f.run(['--hook', 'session-start'], { cwd: f.cwd });
  assert.equal(hook.code, 0);
  assert.equal(hook.stderr, '');
  const output = hook.json.hookSpecificOutput.additionalContext;
  assert.ok(output.length <= 9000);
  assert.ok(output.includes(`# project\n${section}`));
  assert.deepEqual(readdirSync(f.data, { recursive: true }).sort(), before);
});

test('project text hides secrets before cutting and never splits a surrogate pair', async (t) => {
  const f = fixture(t);
  const key = 'ghp' + '_' + 'Ab3d'.repeat(9);
  f.project('x'.repeat(980) + ' password: ' + key + '\n' + 'x'.repeat(100));
  const pack = await f.pack(['--project', atlas]);
  const section = text(pack, 'project');
  assert.ok(section);
  assert.ok(!section.includes(key.slice(0, 8)));
  assert.match(section, /\[hidden\]…$/u);
  f.project('x'.repeat(998) + '😀 tail');
  const cut = text(await f.pack(['--project', atlas]), 'project');
  assert.equal(cut, `Atlas ${atlas}\n${'x'.repeat(998)}…`);
});

test('configured document links, empty headings and absent topics leave no empty parts', async (t) => {
  const f = fixture(t);
  f.config((config) => { config.documents = { repos: { 'atlas/docs': 'missing-documents' } }; });
  f.project('## Goal and scope\n\nDocs: [Plan](https://github.com/atlas/docs/blob/main/plan.md)\n\n'
    + '## Current decisions\n');
  f.card(1);
  assert.equal(text(await f.pack(['--project', atlas]), 'project'), `Atlas ${atlas}\nNext: c-000001 Card 1`);
  f.project('## Goal and scope\n\nKeep [a public link](https://example.com/plan).\n\n## Current decisions\n');
  assert.equal(text(await f.pack(['--project', atlas]), 'project'), `Atlas ${atlas}\n`
    + '## Goal and scope\n\nKeep [a public link](https://example.com/plan).\nNext: c-000001 Card 1');
});

test('a stale or broken repository link warns without losing the pack, including in a read-only hook', async (t) => {
  const f = fixture(t);
  f.project('Atlas map.\n');
  for (const id of [orbit, 'broken']) {
    f.link(id);
    const before = readdirSync(f.data, { recursive: true }).sort();
    const hook = await f.run(['--hook', 'session-start'], { cwd: f.cwd });
    assert.equal(hook.code, 0);
    assert.equal(hook.stderr, '');
    const output = hook.json.hookSpecificOutput.additionalContext;
    assert.match(output, /# projects\n- Atlas/u);
    assert.match(output, /warning: invalid_project_link/u);
    assert.doesNotMatch(output, /# project\n/u);
    assert.deepEqual(readdirSync(f.data, { recursive: true }).sort(), before);
    const result = await f.run(['--json', '--dry-run'], { cwd: f.cwd });
    assert.equal(result.code, 0);
    assert.ok(result.json.warnings.includes('invalid_project_link'));
    assert.equal(text(result.json.data, 'project'), undefined);
  }
});

test('explicit project decisions are the last ten of its jobs by id or path, without a seven-day cutoff', async (t) => {
  const f = fixture(t);
  f.project('Build a map.\n');
  f.page('projects/orbit.md', { id: orbit, title: 'Orbit' });
  f.put('journal/2026-09-21.md', `# Journal\n## Atlas job\n<!-- cairn:project ${atlas} -->\n- Decision: Too old\n`);
  f.put('journal/2026-09-22.md', '# Journal\n## Atlas job\n'
    + '<!-- cairn:project @projects/atlas.md -->\n- Decision: Atlas 0\n');
  f.put('journal/2026-10-28.md', `# Journal\n## Atlas job\n<!-- cairn:project ${atlas} -->\n`
    + [1, 2, 3].map((i) => `- Decision: Atlas ${i}\n`).join(''));
  f.put('journal/2026-10-31.md', '---\ndate: 2026-10-31\n---\n# Journal\n'
    + '## Atlas job\n<!-- cairn:project @projects/atlas -->\n'
    + [4, 5, 6].map((i) => `- Decision: Atlas ${i}\n`).join('')
    + `## Orbit job\n<!-- cairn:project ${orbit} -->\n- Decision: Orbit only\n`
    + '## Unlinked job\n- Decision: No project\n'
    + `## Atlas again\n<!-- cairn:project ${atlas} -->\n`
    + [7, 8, 9].map((i) => `- Decision: Atlas ${i}\n`).join(''));
  const recent = (date, numbers) => numbers.map((i) => `- ${date} Atlas ${i}`);
  const expected = [...recent('2026-10-31', [9, 8, 7, 6, 5, 4]), ...recent('2026-10-28', [3, 2, 1]),
    '- 2026-09-22 Atlas 0'].join('\n');
  f.link(orbit);
  for (const ref of [atlas, '@projects/atlas']) {
    const explicit = await f.pack(['--project', ref], { cwd: f.cwd });
    assert.equal(text(explicit, 'decisions'), expected);
  }
  const hook = await f.run(['--project', atlas, '--hook', 'session-start'], { cwd: f.cwd });
  assert.equal(hook.code, 0);
  assert.equal(hook.stderr, '');
  assert.ok(hook.json.hookSpecificOutput.additionalContext.includes(`# decisions\n${expected}`));

  const global = [...recent('2026-10-31', [9, 8, 7]), '- 2026-10-31 No project', '- 2026-10-31 Orbit only',
    ...recent('2026-10-31', [6, 5, 4]), ...recent('2026-10-28', [3, 2])].join('\n');
  for (const extra of [{}, { cwd: f.cwd }]) {
    assert.equal(text(await f.pack([], extra), 'decisions'), global);
  }
});
