import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { commands } from '../cli/registry.mjs';
import { cliInvocation, packageVersion, renderCommands, renderSkill, renderAgentsMd } from '../core/agent.mjs';
import { initDataDir } from '../core/roots.mjs';
import { writeServerState } from '../server/state.mjs';
import { runCli } from './support/cli.mjs';
import { tempDir, fixedClock } from './support/env.mjs';
import { snapshot } from './support/vault.mjs';

// Parse only quoted arguments and escapes; no shell expansion or execution.
function split(line) {
  const args = [];
  let word = '', quote = null, started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '\\' && quote !== "'") { word += line[++i]; started = true; }
    else if (quote) { if (char === quote) quote = null; else word += char; }
    else if (char === '"' || char === "'") { quote = char; started = true; }
    else if (/\s/u.test(char)) { if (started) args.push(word); word = ''; started = false; }
    else { word += char; started = true; }
  }
  assert.equal(quote, null);
  if (started) args.push(word);
  return args;
}

test('every fenced skill command succeeds with real fixtures and dry-run', async (t) => {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  writeServerState({ port: 4321, instance: 'run-dddddddddddddddd', home, env: {} });
  // A configured repository clone, so the project document commands read a real file.
  const clone = tempDir(t);
  fs.writeFileSync(join(clone, 'README.md'), '# Orbit\n\n## Setup\n');
  const configPath = join(data, '.cairn/config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  fs.writeFileSync(configPath, JSON.stringify({ ...config, documents: { repos: { 'acme-labs/orbit': clone } } }));
  const opts = { home, data, clock, env: { CAIRN_DEBUG: '1' }, openBrowser: () => {} };
  const run = async (args, extra) => {
    const response = await runCli(args, { ...opts, ...extra });
    assert.equal(response.code, 0, `${args.join(' ')}\n${response.stdout}${response.stderr}`);
    return response.json.data;
  };
  const ids = {};
  for (const type of ['project', 'card', 'note', 'research']) {
    const item = await run([type, 'add', '--title', 'acme', '--actor', 'codex', '--json',
      ...(type === 'card' ? ['--body', '-'] : [])], { stdin: '## Acceptance\n- [ ] First\n- [ ] Second\n' });
    ids[`<${type}-id>`] = item.id;
  }
  await run(['topic', 'add', 'Payments', '--project', ids['<project-id>'], '--actor', 'codex', '--json']);
  await run(['journal', 'add', '--title', 'acme', '--label', 'acme', '--date', '2026-11-01', '--item', 'x', '--actor', 'codex', '--json']);
  const note = await run(['note', 'add', '--title', 'zorblax', '--actor', 'codex', '--json']);
  await run(['note', 'rm', note.id, '--actor', 'codex', '--json']);
  const trash = await run(['trash', 'list', '--json']);
  const values = { ...ids, '<date>': '2026-11-01', '<text>': 'x', '<query>': 'x', '<column>': 'doing', '<n>': '1',
    '<topic>': 'payments', '<label>': 'New site',
    '<todo-column>': 'backlog', '<section>': 'sec-setup',
    '<feature>': 'live-updates', '<path>': tempDir(t), '<doc-path>': 'repo-orbit/README.md',
    '<target-path>': 'wiki/concepts/draft.md', '<actor>': 'codex',
    '<revision>': (await run(['card', 'show', ids['<card-id>'], '--json'])).revision,
    '<trash-id>': trash.items[0].trashId };
  const invocation = cliInvocation(join(home, 'Proje Notları'));
  const skill = renderSkill({ version: '1.2.3', invocation, actor: null, commands });
  const list = renderCommands({ version: '1.2.3', actor: null, commands });
  // Fenced lines of SKILL.md, then one `cairn …` line per command in commands.md; both use the short form.
  const examples = [...skill.matchAll(/```[^\n]*\n([\s\S]*?)```/gu)].flatMap(([, block]) => block.trim().split('\n'));
  assert.equal(examples[0], `${invocation} schema --json`, 'the full command is shown once');
  examples[0] = 'cairn schema --json';
  const listed = [...list.matchAll(/^- (.+)\n {2}`(cairn .+)`$/gmu)];
  assert.equal(listed.length, list.match(/^- /gmu).length, 'every entry carries one runnable line');
  examples.push(...listed.filter(([, summary]) => !summary.endsWith('Human only.')).map(([, , line]) => line));
  const before = snapshot(data);
  const seen = new Set();
  let count = 0;
  for (const line of examples) {
    const lessonText = 'The registry timed out';
    const isLessonMatch = line.startsWith('cairn lesson match ');
    const args = split(isLessonMatch ? line.replace('<text>', lessonText) : line);
    assert.equal(args.shift(), 'cairn', line);
    if (isLessonMatch) assert.deepEqual(args, ['lesson', 'match', lessonText, '--json']);
    const filled = args.map((arg) => Object.hasOwn(values, arg) ? values[arg] : arg);
    assert.ok(filled.every((arg) => typeof arg === 'string' && !/<[^>]+>/u.test(arg)), line);
    const command = [...commands].reverse().find(({ name }) => name.split(' ').every((word, i) => filled[i] === word));
    assert.ok(command, line);
    if (command.name === 'research update' && filled.includes('--if-revision')) {
      const { revision } = await run(['research', 'show', ids['<research-id>'], '--json']);
      filled[filled.indexOf('--if-revision') + 1] = revision;
    }
    assert.ok(command.dangerous !== true, line);
    assert.ok(!filled.includes('--steal'), line);
    seen.add(command.name);
    const result = await run([...filled, '--dry-run'], {
      stdin: command.name === 'wiki check'
        ? '---\nkind: concept\ntags: [acme]\nupdated: 2026-11-01\nsources: [acme]\n---\n# Draft\n'
        : 'A fictional raw source.\n',
    });
    if (command.name === 'wiki check') assert.deepEqual(result, { errors: [], warnings: [] });
    if (command.name === 'ingest') assert.ok(result.raw.path.startsWith('raw/'));
    count++;
  }
  const visible = commands.filter(({ hidden, agentVisible }) => !hidden && agentVisible !== false);
  assert.ok(count >= visible.length - 3);
  for (const command of visible.filter(({ dangerous }) => dangerous !== true)) {
    assert.ok(seen.has(command.name), command.name);
  }
  const sources = (map) => [...map].filter(([path]) => !/^\.cairn\/index\.db/u.test(path)).sort();
  assert.deepEqual(sources(snapshot(data)), sources(before), 'skill dry-runs changed source or state files');
  assert.deepEqual(fs.readdirSync(home).filter((name) => ['.claude', '.agents', '.gemini'].includes(name)), []);
});

test('the skill tells agents where project summaries, jobs and decisions belong', () => {
  const skill = renderSkill({ version: '1.2.3', invocation: 'cairn', actor: 'codex', commands });
  assert.ok(skill.includes("The project's text is its summary"));
  assert.match(skill, /project add[^\n]*--body/u);
  assert.match(skill, /project doc --outline`?, then `?--section/u);
  assert.doesNotMatch(skill, /put long plan text in a note/u);
});

test('the skill tells agents to suggest answers to a decision', () => {
  const skill = renderSkill({ version: '1.2.3', invocation: 'cairn', actor: 'codex', commands });
  assert.match(skill, /When `--needs` asks for a decision, always suggest the likely answers/u);
  assert.match(skill, /recommendation first/u);
  assert.match(skill, /Wait for the owner's actual answer/u);
});

test('the skill stays small with a 200-character package path, and a longer path still installs', () => {
  for (const actor of ['claude', null]) {
    const options = { version: packageVersion, actor, commands };
    const skill = renderSkill({ ...options, invocation: cliInvocation(`/${'a'.repeat(199)}`) });
    assert.ok(Buffer.byteLength(skill) <= 12 * 1024, `${Buffer.byteLength(skill)} bytes`);
    assert.equal(skill.split('a'.repeat(199)).length, 2, 'the path appears once');
    assert.ok(Buffer.byteLength(renderCommands(options)) <= 12 * 1024);
  }
});

test('wiki workflow gives runnable context, capture, draft check, index and lint commands for every agent', () => {
  const invocation = cliInvocation(join('acme', 'Proje Notları'));
  for (const actor of ['claude', 'antigravity', null]) {
    const skill = renderSkill({ version: '1.2.3', invocation, actor, commands });
    const wiki = skill.match(/^## Wiki\n([\s\S]*?)(?=^## |$(?![\s\S]))/mu)?.[1];
    assert.ok(wiki, `${actor}: missing Wiki workflow`);
    for (const command of ['context --json', 'ingest --title', 'wiki check - --path', 'wiki index --json', 'wiki lint --json']) {
      assert.ok(wiki.includes(`cairn ${command}`), `${actor}: missing ${command}`);
    }
    const fragment = renderAgentsMd({ version: '1.2.3', invocation, commands });
    assert.ok(fragment.includes(`${invocation} context --json`));
    assert.match(fragment, /wiki check/u);
    assert.match(wiki, /research update <research-id> --processed --if-revision <revision>/u);
    assert.match(fragment, /--processed/u);
    const noMentions = renderSkill({
      version: '1.2.3', invocation, actor, commands, features: { mentions: false },
    });
    assert.ok(!noMentions.includes('feature:mentions'));
    assert.ok(noMentions.includes('cairn wiki lint --json'));
  }
});

test('the documented source completion command clears lint and pending counts without changing raw bytes', async (t) => {
  const home = tempDir(t), data = tempDir(t), clock = fixedClock('2026-11-01T12:00:00Z');
  initDataDir(data, { home, env: {}, clock });
  const run = async (args, stdin = '') => {
    const response = await runCli([...args, '--json'], { home, data, clock, stdin });
    assert.equal(response.code, 0, response.stdout + response.stderr);
    return response.json.data;
  };
  const captured = await run(['ingest', '--title', 'acme source', '--body', '-', '--actor', 'codex'], 'A fictional source.\n');
  const ref = `@${captured.research.path.slice(0, -3)}`;
  const raw = fs.readFileSync(join(data, captured.raw.path));
  const summary = await run(['research', 'update', ref, '--body', '-', '--if-revision', captured.research.revision, '--actor', 'codex'],
    '# Acme summary\nA short source summary.\n');
  const pending = async () => (await run(['context'])).sections.find((section) => section.name === 'pending').content.text;
  assert.match(await pending(), /unprocessed_sources: 1/u);
  assert.equal((await run(['wiki', 'lint', '--only', 'unprocessed_source'])).findings.length, 1);
  const invocation = cliInvocation(join(home, 'acme'));
  const skill = renderSkill({ version: '1.2.3', invocation, actor: 'codex', commands });
  const line = skill.split('\n').find((text) => text.startsWith('cairn research update <research-id> --processed'));
  assert.ok(line, 'missing runnable source completion command');
  const filled = { '<research-id>': ref, '<revision>': summary.revision };
  const args = split(line).slice(1).map((arg) => filled[arg] ?? arg);
  const before = snapshot(data);
  await run([...args, '--dry-run']);
  const sources = (map) => [...map].filter(([path]) => !/^\.cairn\/index\.db/u.test(path)).sort();
  assert.deepEqual(sources(snapshot(data)), sources(before));
  await run(args);
  assert.equal((await run(['wiki', 'lint', '--only', 'unprocessed_source'])).findings.length, 0);
  assert.match(await pending(), /unprocessed_sources: 0/u);
  assert.deepEqual(fs.readFileSync(join(data, captured.raw.path)), raw);
});
