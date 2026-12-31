import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { starterText, summaryIsEmpty, withoutEmptyHeadings, withStarter } from '../core/project-summary.mjs';
import { parseFile } from '../core/frontmatter.mjs';
import { runCli } from './support/cli.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';

const starters = { en: '## Goal and scope\n\n## Current decisions\n', tr: '## Amaç ve kapsam\n\n## Güncel kararlar\n' };

test('starter text follows the data folder language', () => {
  for (const [language, body] of Object.entries(starters)) assert.equal(starterText(language), body);
});

test('empty sections disappear while parents with content and code examples remain', () => {
  assert.equal(withoutEmptyHeadings('## A\n\n## B\ntext\n'), '## B\ntext\n');
  assert.equal(withoutEmptyHeadings('# P\n## C\ntext\n'), '# P\n## C\ntext\n');
  assert.equal(withoutEmptyHeadings('# P\n## C\n\n# Q\ntext\n'), '# Q\ntext\n');
  const example = '## Example\n```md\n## x\n```\n';
  assert.equal(withoutEmptyHeadings(`## Empty\n\n${example}`), example);
  const windows = 'Intro.\r\n\r\nEmpty\r\n-----\r\n\r\n  ## B\r\ntext  \r\n';
  assert.equal(withoutEmptyHeadings(windows), 'Intro.\r\n\r\n  ## B\r\ntext  \r\n');
  assert.equal(withoutEmptyHeadings('\uFEFF## Empty\n\n## B\ntext\n'), '\uFEFF## B\ntext\n');
  assert.equal(withoutEmptyHeadings('## Empty\n<!-- keep -->\n'), '<!-- keep -->\n');
  const large = `## Empty\n\n## Text\n${'x'.repeat(5 * 1024 * 1024)}`;
  assert.equal(withoutEmptyHeadings(large), large);
});

test('summary emptiness ignores consumed document links, headings, comments and invisible characters', () => {
  const href = 'https://example.test/docs';
  const hrefs = new Set([href]);
  for (const body of ['', starters.tr, `## Docs\n\n[Plan](${href})\n\n## Goal\n`,
    '## Goal\n<!-- hidden -->\n\u200b\u200d\n', '<!-- hidden -->', '\u200b\u200d']) {
    assert.equal(summaryIsEmpty(body, hrefs), true, body);
  }
  for (const body of ['Ship it.', '[Plan](https://example.test/other)', '```md\n<!-- example -->\n```\n']) {
    assert.equal(summaryIsEmpty(body, hrefs), false, body);
  }
});

test('starter headings are added once, using existing Markdown headings and line endings', () => {
  const body = '## Goal and scope\r\nShip it.\r\n';
  assert.equal(withStarter(body, 'en'), `${body}\r\n## Current decisions\r\n`);
  const tr = 'AMAC VE KAPSAM\n--------------\nShip it.\n';
  assert.equal(withStarter(tr, 'tr'), `${tr}\n## Güncel kararlar\n`);
  assert.equal(withStarter(starters.en, 'en'), starters.en);
  const example = '```md\n## Goal and scope\n```\n';
  assert.equal(withStarter(example, 'en'), `${example}\n${starters.en}`);
  assert.equal(withStarter('', 'en'), starters.en);
});

test('removing an empty heading keeps the blocks around it apart', () => {
  assert.equal(withoutEmptyHeadings('Read [the plan][p].\n## Links\n[p]: https://example.com/plan\n'),
    'Read [the plan][p].\n\n[p]: https://example.com/plan\n');
  assert.equal(withoutEmptyHeadings('Intro\r\n## Empty\r\nTitle\r\n---\r\ntext\r\n'),
    'Intro\r\n\r\nTitle\r\n---\r\ntext\r\n');
});

test('starter headings go before an unclosed comment or code fence, once', () => {
  for (const body of ['<!-- describe the project', '```\ncode']) {
    const text = withStarter(body, 'en');
    assert.equal(text, `${starters.en}\n${body}`);
    assert.equal(withStarter(text, 'en'), text);
  }
});

test('a line with only plain document addresses is a document line, prose around one is not', () => {
  const url = 'https://github.com/atlas/docs/blob/main/plan.md';
  const hrefs = new Set([url]);
  for (const line of [url, `<${url}>`, `- ${url}`, `Docs: ${url}`, `[Plan](${url}), ${url}`]) {
    assert.equal(summaryIsEmpty(`## Docs\n\n${line}\n`, hrefs), true, line);
  }
  for (const line of [`See ${url} now`, `${url}/other`, 'https://example.com/plan']) {
    assert.equal(summaryIsEmpty(`${line}\n`, hrefs), false, line);
  }
});

function fixture(t, language = 'en') {
  const data = tempDir(t), home = tempDir(t), cwd = tempDir(t);
  seedDataDir(data, { home, language });
  const run = (args, stdin = '') => runCli(['project', ...args, '--actor', 'codex', '--json'],
    { data, home, cwd, stdin });
  const file = (result) => parseFile(readFileSync(join(data, result.json.data.path), 'utf8'));
  return { run, file, cwd, data };
}

for (const language of ['en', 'tr']) {
  test(`project add stores the ${language} starter and warns when the body is omitted`, async (t) => {
    const { run, file } = fixture(t, language);
    const result = await run(['add', '--title', 'Atlas']);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(file(result).body, starters[language]);
    assert.ok(result.json.warnings.includes('project_summary_empty'));
  });
}

test('explicit project bodies are stored as given and update does not add a starter', async (t) => {
  const { run, file, cwd } = fixture(t);
  const body = 'Ship it.\r\n';
  writeFileSync(join(cwd, 'body.md'), body);
  writeFileSync(join(cwd, 'empty.md'), '');
  for (const [flags, expected] of [[['--body-file', 'body.md'], body], [['--body', '-'], ''],
    [['--body-file', 'empty.md'], '']]) {
    const added = await run(['add', '--title', 'Atlas', ...flags]);
    assert.equal(added.code, 0, added.stdout);
    assert.equal(file(added).body, expected);
    assert.ok(!added.json.warnings.includes('project_summary_empty'));
    const updated = await run(['update', added.json.data.id, '--title', 'Orbit']);
    assert.equal(updated.code, 0, updated.stdout);
    assert.equal(file(updated).body, expected);
    assert.ok(!updated.json.warnings.includes('project_summary_empty'));
  }
});

test('project add stores repeated topics in order and does not expose the option on update', async (t) => {
  const { run, file } = fixture(t);
  const added = await run(['add', '--title', 'Atlas', '--topic', 'Payments', '--topic', 'New site']);
  assert.equal(added.code, 0, added.stdout);
  assert.deepEqual(Object.entries(file(added).data.topics), [['payments', 'Payments'], ['new-site', 'New site']]);
  assert.equal((await run(['update', added.json.data.id, '--topic', 'Payments'])).code, 2);
});

test('invalid topics and dry runs create no project', async (t) => {
  const { run, data } = fixture(t);
  const projects = join(data, 'projects');
  assert.equal(existsSync(projects), false);
  for (const flags of [['--topic', 'Payments', '--topic', 'payments'], ['--topic', 'none']]) {
    const result = await run(['add', '--title', 'Atlas', ...flags]);
    assert.equal(result.code, 5, result.stdout);
    assert.equal(existsSync(projects), false);
  }
  const preview = await run(['add', '--title', 'Atlas', '--topic', 'Payments', '--dry-run']);
  assert.equal(preview.code, 0, preview.stdout);
  assert.equal(existsSync(projects), false);
});
