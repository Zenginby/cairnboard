import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assembleRelease, fragmentEntryCount, parseEntries, parseFragmentName, readFragments,
} from '../scripts/changelog.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = join(root, 'scripts/changelog.mjs');

const CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  '## [0.2.0] - 2026-11-15',
  '',
  '### Added',
  '',
  '- Old feature.',
  '',
].join('\n');

function withUnreleased(text) {
  return CHANGELOG.replace('## [Unreleased]\n', `## [Unreleased]\n\n${text}`);
}

function tempRoot(t, files = {}, changelog = CHANGELOG) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-changelog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'changelog.d'));
  writeFileSync(join(dir, 'CHANGELOG.md'), changelog);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'changelog.d', name), text);
  return dir;
}

test('repository changelog fragments are valid', () => {
  const { problems } = readFragments(root);
  assert.deepEqual(problems, []);
});

test('lines under [Unreleased] in the repository CHANGELOG.md can be released', () => {
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const fragments = [{ name: '1.fixed.md', key: '1', type: 'fixed', entries: ['- Probe.'] }];
  assert.deepEqual(assembleRelease({ changelog, fragments, version: '99.0.0', date: '2026-12-13' }).problems, []);
});

test('fragment names carry an issue or short name and a section type', () => {
  assert.deepEqual(parseFragmentName('161.fixed.md'), { name: '161.fixed.md', key: '161', type: 'fixed' });
  assert.deepEqual(parseFragmentName('pomodoro-sound.added.md')?.type, 'added');
  for (const name of ['161.md', '161.fix.md', '161.fixed.txt', 'Big.added.md', '.added.md', '161.fixed.md.bak']) {
    assert.equal(parseFragmentName(name), null, name);
  }
});

test('entries are list items with indented continuation lines', () => {
  const { entries, problems } = parseEntries('- One\n  continued.\n\n- Two.\n', 'x');
  assert.deepEqual(problems, []);
  assert.deepEqual(entries, ['- One\n  continued.', '- Two.']);
  assert.match(parseEntries('Plain text.\n', 'x.md').problems[0], /^x\.md:1: expected a "- " list item/);
  assert.match(parseEntries('\n', 'x.md').problems[0], /no "- " list item/);
  assert.match(parseEntries('- A.\nloose\n', 'x.md', 10).problems[0], /^x\.md:11:/);
  assert.deepEqual(parseEntries('\uFEFF- With a BOM.\n', 'x').entries, ['- With a BOM.']);
});

test('a blank line before an indented line keeps a second paragraph in the entry', () => {
  assert.deepEqual(parseEntries('- One.\n\n  Second paragraph.\n\n- Two.\n', 'x').entries,
    ['- One.\n\n  Second paragraph.', '- Two.']);
});

test('readFragments sorts by issue number and reports bad files', (t) => {
  const dir = tempRoot(t, {
    'README.md': 'Not a fragment.\n',
    '120.fixed.md': '- B.\n',
    '9.fixed.md': '- A.\n',
    'docs-note.changed.md': '- C.\n',
    'oops.md': '- D.\n',
  });
  const { fragments, problems } = readFragments(dir);
  assert.deepEqual(fragments.map((fragment) => fragment.name), ['9.fixed.md', '120.fixed.md', 'docs-note.changed.md']);
  assert.equal(fragmentEntryCount(fragments), 3);
  assert.deepEqual(problems, ['changelog.d/oops.md: name must be <issue>.<breaking|added|changed|fixed>.md']);
  assert.deepEqual(readFragments(join(dir, 'missing')), { fragments: [], problems: [] });
});

test('assembleRelease writes one dated section in section order', (t) => {
  const dir = tempRoot(t, {
    '12.fixed.md': '- Fix twelve (#12).\n',
    '7.added.md': '- Add seven (#7),\n  over two lines.\n',
    '30.breaking.md': '- Break thirty (#30).\n',
    '3.fixed.md': '- Fix three (#3).\n',
  });
  const { fragments } = readFragments(dir);
  const result = assembleRelease({ changelog: CHANGELOG, fragments, version: '0.3.0', date: '2026-12-13' });
  assert.deepEqual(result.problems, []);
  assert.equal(result.changelog, [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [0.3.0] - 2026-12-13',
    '',
    '### Breaking',
    '',
    '- Break thirty (#30).',
    '',
    '### Added',
    '',
    '- Add seven (#7),',
    '  over two lines.',
    '',
    '### Fixed',
    '',
    '- Fix three (#3).',
    '- Fix twelve (#12).',
    '',
    '## [0.2.0] - 2026-11-15',
    '',
    '### Added',
    '',
    '- Old feature.',
    '',
  ].join('\n'));
});

test('assembleRelease keeps lines still written under [Unreleased], before fragment lines', () => {
  const changelog = CHANGELOG.replace('## [Unreleased]\n', [
    '## [Unreleased]',
    '',
    '### Fixed',
    '',
    '- Written in CHANGELOG.md,',
    '  with a second line.',
    '',
    '### Added',
    '',
    '- Added in CHANGELOG.md.',
    '',
  ].join('\n'));
  const fragments = [{ name: '5.fixed.md', key: '5', type: 'fixed', entries: ['- From a fragment.'] }];
  const result = assembleRelease({ changelog, fragments, version: '0.3.0', date: '2026-12-13' });
  assert.deepEqual(result.problems, []);
  const release = result.changelog.split('## [0.3.0] - 2026-12-13\n')[1].split('## [0.2.0]')[0];
  assert.equal(release, [
    '',
    '### Added',
    '',
    '- Added in CHANGELOG.md.',
    '',
    '### Fixed',
    '',
    '- Written in CHANGELOG.md,',
    '  with a second line.',
    '- From a fragment.',
    '',
    '',
  ].join('\n'));
  assert.match(result.changelog, /## \[Unreleased\]\n\n## \[0\.3\.0\]/);
});

test('assembleRelease refuses bad input and leaves the changelog unchanged', () => {
  const fragments = [{ name: '1.fixed.md', key: '1', type: 'fixed', entries: ['- Fix.'] }];
  const cases = [
    [{ version: '0.3', date: '2026-12-13' }, /invalid version "0\.3"/],
    [{ version: '0.3.0', date: '13.12.2026' }, /invalid date "13\.12\.2026"/],
    [{ version: '0.3.0', date: '2026-02-30' }, /invalid date "2026-02-30"/],
    [{ version: '0.2.0', date: '2026-12-13' }, /0\.2\.0 already has a section/],
    [{ version: '0.3.0', date: '2026-12-13', changelog: '# Changelog\n' }, /missing ## \[Unreleased\]/],
    [{ version: '0.3.0', date: '2026-12-13', fragments: [] }, /nothing to release/],
    [{ version: '0.3.0', date: '2026-12-13', changelog: withUnreleased('### Misc\n\n- X.\n') },
      /unknown section "### Misc"/],
    [{ version: '0.3.0', date: '2026-12-13', changelog: withUnreleased('- No heading.\n') },
      /need a ### section heading/],
  ];
  for (const [input, expected] of cases) {
    const changelog = input.changelog ?? CHANGELOG;
    const result = assembleRelease({ fragments, ...input, changelog });
    assert.ok(result.problems.some((problem) => expected.test(problem)), `${expected}: ${result.problems}`);
    assert.equal(result.changelog, changelog);
  }
});

test('unknown sections and loose lines under [Unreleased] name the CHANGELOG.md line', () => {
  const fragments = [{ name: '1.fixed.md', key: '1', type: 'fixed', entries: ['- Fix.'] }];
  const unknown = assembleRelease({ changelog: withUnreleased('### Security\n\n- X.\n'), fragments,
    version: '0.3.0', date: '2026-12-13' });
  assert.deepEqual(unknown.problems, ['CHANGELOG.md:5: unknown section "### Security" under ## [Unreleased]']);
  const loose = assembleRelease({ changelog: withUnreleased('### Fixed\n\n- X.\nloose\n'), fragments,
    version: '0.3.0', date: '2026-12-13' });
  assert.deepEqual(loose.problems,
    ['CHANGELOG.md:8: expected a "- " list item or an indented continuation line']);
});

test('assembleRelease keeps CRLF files CRLF and handles a first release', () => {
  const fragments = [{ name: '1.added.md', key: '1', type: 'added', entries: ['- First.'] }];
  const first = assembleRelease({ changelog: '# Changelog\n\n## [Unreleased]\n', fragments,
    version: '0.1.0', date: '2026-12-13' });
  assert.equal(first.changelog, '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-13\n\n### Added\n\n- First.\n');
  const crlf = assembleRelease({ changelog: CHANGELOG.replace(/\n/g, '\r\n'), fragments,
    version: '0.3.0', date: '2026-12-13' });
  assert.deepEqual(crlf.problems, []);
  assert.equal(/(^|[^\r])\n/.test(crlf.changelog), false, 'no bare LF');
  assert.match(crlf.changelog, /- First\.\r\n\r\n## \[0\.2\.0\]/);
});

test('CLI --release writes CHANGELOG.md and removes the fragments it used', (t) => {
  const dir = tempRoot(t, { 'README.md': 'Kept.\n', '4.fixed.md': '- Fix four (#4).\n' });
  const result = spawnSync(process.execPath, [script, '--release', '0.3.0', '--date', '2026-12-13'],
    { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const changelog = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
  assert.ok(changelog.includes(
    '## [Unreleased]\n\n## [0.3.0] - 2026-12-13\n\n### Fixed\n\n- Fix four (#4).\n\n## [0.2.0]'), changelog);
  assert.equal(existsSync(join(dir, 'changelog.d', '4.fixed.md')), false);
  assert.equal(existsSync(join(dir, 'changelog.d', 'README.md')), true);
});

test('CLI stops on a bad fragment without touching anything', (t) => {
  const dir = tempRoot(t, { '4.fixed.md': '- Fix.\n', '5.fixed.md': 'not a list\n' });
  const check = spawnSync(process.execPath, [script, '--check'], { cwd: dir, encoding: 'utf8' });
  assert.equal(check.status, 1);
  assert.match(check.stderr, /changelog\.d\/5\.fixed\.md:1:/);
  const release = spawnSync(process.execPath, [script, '--release', '0.3.0'], { cwd: dir, encoding: 'utf8' });
  assert.equal(release.status, 1);
  assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), CHANGELOG);
  assert.equal(existsSync(join(dir, 'changelog.d', '4.fixed.md')), true);
});

test('CLI rejects unknown options and missing values', (t) => {
  const dir = tempRoot(t, { '4.fixed.md': '- Fix.\n' });
  const cases = [
    [['--bogus'], /Unknown option: --bogus/],
    [['--release'], /--release needs a version/],
    [['--release', '--date', '2026-12-13'], /--release needs a version/],
    [['--release', '0.3.0', '--date'], /--date needs a date/],
    [['--release', '0.3.0', '--date', '2026-02-30'], /invalid date "2026-02-30"/],
  ];
  for (const [args, expected] of cases) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, expected);
  }
  assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), CHANGELOG);
  assert.equal(existsSync(join(dir, 'changelog.d', '4.fixed.md')), true);
});
