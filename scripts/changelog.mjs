import { readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Each pull request adds its CHANGELOG lines as a fragment file in changelog.d/ instead of editing
// CHANGELOG.md, so open pull requests do not conflict on the same lines. The release step folds the
// fragments (and any lines still written under ## [Unreleased]) into one dated section.

export const FRAGMENT_DIR = 'changelog.d';

// Section order in a release; the file name's type picks the section.
export const SECTIONS = Object.freeze([
  Object.freeze({ type: 'breaking', heading: '### Breaking' }),
  Object.freeze({ type: 'added', heading: '### Added' }),
  Object.freeze({ type: 'changed', heading: '### Changed' }),
  Object.freeze({ type: 'fixed', heading: '### Fixed' }),
]);

const TYPES = SECTIONS.map((section) => section.type);
const FRAGMENT_NAME_RE = new RegExp(`^([a-z0-9][a-z0-9-]*)\\.(${TYPES.join('|')})\\.md$`);
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const UNRELEASED = '## [Unreleased]';

// Files in changelog.d/ that are not fragments.
const IGNORED_FILES = new Set(['README.md']);

/** @returns {{ name: string, key: string, type: string } | null} */
export function parseFragmentName(name) {
  const match = FRAGMENT_NAME_RE.exec(name);
  return match ? { name, key: match[1], type: match[2] } : null;
}

export function isValidDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Splits Markdown list text into entries: a "- " line starts one, indented lines continue it, and a blank
// line before an indented line stays inside the entry (a second paragraph). firstLine numbers the problems.
export function parseEntries(text, source, firstLine = 1) {
  const entries = [];
  const problems = [];
  let blank = false;
  for (const [index, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) {
      blank = true;
      continue;
    }
    if (line.startsWith('- ')) {
      entries.push(line.trimEnd());
    } else if (/^\s+\S/.test(line) && entries.length) {
      entries[entries.length - 1] += `${blank ? '\n' : ''}\n${line.trimEnd()}`;
    } else {
      problems.push(`${source}:${firstLine + index}: expected a "- " list item or an indented continuation line`);
    }
    blank = false;
  }
  if (!entries.length && !problems.length) problems.push(`${source}: no "- " list item`);
  return { entries, problems };
}

function compareKeys(a, b) {
  const numA = /^\d+$/.test(a.key) ? Number(a.key) : Infinity;
  const numB = /^\d+$/.test(b.key) ? Number(b.key) : Infinity;
  if (numA !== numB) return numA - numB;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Reads changelog.d/ under root.
 * @returns {{ fragments: { name: string, type: string, entries: string[] }[], problems: string[] }}
 */
export function readFragments(root) {
  const dir = join(root, FRAGMENT_DIR);
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { fragments: [], problems: [] };
    throw error;
  }
  const fragments = [];
  const problems = [];
  for (const dirent of names) {
    if (IGNORED_FILES.has(dirent.name) || dirent.name.startsWith('.')) continue;
    const parsed = dirent.isFile() ? parseFragmentName(dirent.name) : null;
    if (!parsed) {
      problems.push(`${FRAGMENT_DIR}/${dirent.name}: name must be <issue>.<${TYPES.join('|')}>.md`);
      continue;
    }
    const source = `${FRAGMENT_DIR}/${dirent.name}`;
    const result = parseEntries(readFileSync(join(dir, dirent.name), 'utf8'), source);
    problems.push(...result.problems);
    fragments.push({ ...parsed, entries: result.entries });
  }
  fragments.sort(compareKeys);
  return { fragments, problems };
}

export function fragmentEntryCount(fragments) {
  return fragments.reduce((sum, fragment) => sum + fragment.entries.length, 0);
}

// Finds the lines of the ## [Unreleased] section (without its heading).
function unreleasedRange(lines) {
  const start = lines.indexOf(UNRELEASED);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end++;
  return { start, end };
}

// Parses lines written directly under ## [Unreleased] (starting at file line firstLine) into entries per type.
function parseUnreleased(lines, firstLine, problems) {
  const byType = new Map();
  let current = null;
  let block = [];
  let blockLine = firstLine;
  const flush = () => {
    const text = block.join('\n');
    block = [];
    if (!text.trim()) return;
    const result = parseEntries(text, 'CHANGELOG.md', blockLine);
    problems.push(...result.problems);
    if (current?.type) byType.get(current.type).push(...result.entries);
    else if (!current && result.entries.length) {
      problems.push(`CHANGELOG.md:${blockLine}: lines under ${UNRELEASED} need a ### section heading`);
    }
  };
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('### ')) {
      flush();
      const heading = line.trimEnd();
      current = SECTIONS.find((section) => section.heading === heading) ?? { unknown: true };
      if (current.unknown) {
        problems.push(`CHANGELOG.md:${firstLine + index}: unknown section "${heading}" under ${UNRELEASED}`);
      } else if (!byType.has(current.type)) {
        byType.set(current.type, []);
      }
      blockLine = firstLine + index + 1;
      continue;
    }
    block.push(line);
  }
  flush();
  return byType;
}

/**
 * Folds fragments and lines under ## [Unreleased] into a dated release section.
 * @returns {{ changelog: string, problems: string[] }}
 */
export function assembleRelease({ changelog, fragments, version, date }) {
  const problems = [];
  if (!SEMVER_RE.test(version ?? '')) problems.push(`invalid version "${version ?? ''}", expected X.Y.Z`);
  if (!isValidDate(date)) problems.push(`invalid date "${date ?? ''}", expected YYYY-MM-DD`);
  const eol = changelog.includes('\r\n') ? '\r\n' : '\n';
  const lines = changelog.split(/\r?\n/);
  const range = unreleasedRange(lines);
  if (!range) problems.push(`CHANGELOG.md: missing ${UNRELEASED}`);
  if (lines.some((line) => line === `## [${version}]` || line.startsWith(`## [${version}] `))) {
    problems.push(`CHANGELOG.md: ${version} already has a section`);
  }
  if (problems.length) return { changelog, problems };

  const byType = parseUnreleased(lines.slice(range.start + 1, range.end), range.start + 2, problems);
  for (const fragment of fragments) {
    if (!byType.has(fragment.type)) byType.set(fragment.type, []);
    byType.get(fragment.type).push(...fragment.entries);
  }
  const sections = SECTIONS.filter((section) => byType.get(section.type)?.length)
    .map((section) => `${section.heading}\n\n${byType.get(section.type).join('\n')}\n`);
  if (!sections.length) problems.push('nothing to release: no fragments and no lines under ## [Unreleased]');
  if (problems.length) return { changelog, problems };

  const release = [`## [${version}] - ${date}`, '', sections.join('\n')].join('\n');
  const before = lines.slice(0, range.start + 1).join('\n');
  const after = lines.slice(range.end).join('\n');
  const text = after ? `${before}\n\n${release}\n${after}` : `${before}\n\n${release}`;
  return { changelog: eol === '\n' ? text : text.replace(/\n/g, eol), problems };
}

// The release date is the maintainer's local day.
function today() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function takeValue(args, option, what) {
  const value = args[0];
  if (value === undefined || value.startsWith('--')) throw new Error(`${option} needs ${what}`);
  return args.shift();
}

const USAGE = 'Usage: changelog.mjs --check | --release X.Y.Z [--date YYYY-MM-DD]';

function main(argv = process.argv.slice(2), root = process.cwd()) {
  const args = [...argv];
  let mode = null;
  let version = null;
  let date = today();
  try {
    while (args.length) {
      const arg = args.shift();
      if (arg === '--check') mode = 'check';
      else if (arg === '--release') { mode = 'release'; version = takeValue(args, '--release', 'a version X.Y.Z'); }
      else if (arg === '--date') date = takeValue(args, '--date', 'a date YYYY-MM-DD');
      else throw new Error(`Unknown option: ${arg}`);
    }
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    return 1;
  }
  if (!mode) {
    console.error(USAGE);
    return 1;
  }

  const { fragments, problems } = readFragments(root);
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    return 1;
  }
  if (mode === 'check') {
    console.log(`${fragments.length} changelog fragment(s), ${fragmentEntryCount(fragments)} line(s)`);
    return 0;
  }

  const path = join(root, 'CHANGELOG.md');
  const result = assembleRelease({ changelog: readFileSync(path, 'utf8'), fragments, version, date });
  if (result.problems.length) {
    for (const problem of result.problems) console.error(problem);
    return 1;
  }
  writeFileSync(path, result.changelog);
  const left = [];
  for (const fragment of fragments) {
    try {
      unlinkSync(join(root, FRAGMENT_DIR, fragment.name));
    } catch (error) {
      left.push(`${FRAGMENT_DIR}/${fragment.name} (${error.code ?? error.message})`);
    }
  }
  console.log(`CHANGELOG.md: ${version} - ${date} written from ${fragments.length} fragment(s)`);
  if (left.length) {
    console.error(`could not delete, remove by hand before committing: ${left.join(', ')}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
