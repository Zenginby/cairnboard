import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gt, lte, rcompare } from 'semver';
import { validVersion } from './updates.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

/** @typedef {{ en: string[], tr: string[] }} ReleaseNotes */

/** @param {unknown} value */
export function noteProblems(value) {
  if (value === null || value === undefined) return ['missing or invalid JSON'];
  if (typeof value !== 'object' || Array.isArray(value)) return ['expected a notes object'];

  const en = 'en' in value ? value.en : undefined;
  const tr = 'tr' in value ? value.tr : undefined;
  const problems = [];
  for (const [language, lines] of [['en', en], ['tr', tr]]) {
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > 5) {
      problems.push(`${language}: expected 1 to 5 lines`);
      continue;
    }
    for (const [index, line] of lines.entries()) {
      if (typeof line !== 'string' || !line.trim() || /[\r\n\u2028\u2029]/u.test(line) || [...line].length > 160) {
        problems.push(`${language}: line ${index + 1} must be nonblank, single-line text of at most 160 characters`);
      }
    }
  }
  if (Array.isArray(en) && Array.isArray(tr) && en.length !== tr.length) {
    problems.push('en and tr must have the same number of lines');
  }
  return problems;
}

/**
 * Reads the raw JSON so release tools can report validation problems.
 * @param {string} version
 * @returns {unknown}
 */
export function readNotesJson(version, root = repoRoot) {
  if (!validVersion(version)) return null;
  try {
    return JSON.parse(readFileSync(join(root, 'release-notes', `${version}.json`), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @param {string} version
 * @returns {ReleaseNotes | null}
 */
export function readNotes(version, root = repoRoot) {
  const value = readNotesJson(version, root);
  if (noteProblems(value).length) return null;
  const { en, tr } = /** @type {ReleaseNotes} */ (value);
  return { en, tr };
}

/**
 * @param {string | null} from
 * @param {string} running
 * @returns {Array<{ version: string } & ReleaseNotes>}
 */
export function notesBetween(from, running, root = repoRoot) {
  if (!validVersion(running)) return [];
  if (from === null) {
    const notes = readNotes(running, root);
    return notes ? [{ version: running, ...notes }] : [];
  }
  if (!validVersion(from)) return [];

  let files;
  try {
    files = readdirSync(join(root, 'release-notes'));
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .filter((version) => validVersion(version) && gt(version, from) && lte(version, running))
    .sort(rcompare)
    .flatMap((version) => {
      const notes = readNotes(version, root);
      return notes ? [{ version, ...notes }] : [];
    });
}
