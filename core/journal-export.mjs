import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { parseFile, setFields } from './frontmatter.mjs';
import { checkedPath, readChecked } from './paths.mjs';
import { readFile } from './store.mjs';
import { withReadOnlySnapshot } from './index.mjs';
import { list as entityList, validateDate } from './entity.mjs';

const invalid = (message) => new CairnError('validation', message);

// Marks a file this command wrote, as `cairnboard: export` marks board.md; only marked files are replaced.
export const JOURNAL_EXPORT_MARKER = 'journal-export';
// The hash of the file as written, without this line: a marked file whose text no longer matches it was edited
// in the other app and is left alone.
const REV_FIELD = 'cairnboard-rev';
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

function exported(source) {
  const marked = setFields(source, { cairnboard: JOURNAL_EXPORT_MARKER, [REV_FIELD]: undefined });
  return setFields(marked, { [REV_FIELD]: digest(marked) });
}

// Whether `text` is a file this command wrote and nobody changed since.
function untouched(text) {
  const file = parseFile(text);
  const rev = file.error ? undefined : file.data?.[REV_FIELD];
  if (file.data?.cairnboard !== JOURNAL_EXPORT_MARKER || typeof rev !== 'string') return false;
  try {
    const withoutRev = setFields(text, { [REV_FIELD]: undefined });
    // Round-trip the marker too: deleting a YAML field can also remove neighboring comments.
    return digest(withoutRev) === rev && setFields(withoutRev, { [REV_FIELD]: rev }) === text;
  } catch (error) {
    if (error instanceof CairnError) return false;
    throw error;
  }
}

const notFolder = () => invalid('Export folder is not a folder.');

// macOS and Windows fold case (and macOS Unicode forms) in paths, so containment compares folded paths there.
const fold = (path) => (process.platform === 'darwin' ? path.normalize('NFC').toLowerCase()
  : process.platform === 'win32' ? path.toLowerCase() : path);

function inside(child, parent) {
  const rel = relative(fold(parent), fold(child));
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel));
}

// The real path of `path`, or of its nearest existing parent with the missing parts added back. That parent must be a
// folder: Windows reports a path under a file as missing (ENOENT), not as ENOTDIR.
function realOrParent(path) {
  const missing = [];
  let current = path;
  for (;;) {
    let real;
    try {
      real = fs.realpathSync(current);
    } catch (error) {
      if (error.code === 'ENOTDIR') throw notFolder();
      if (error.code !== 'ENOENT' || dirname(current) === current) throw error;
      if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw notFolder();
      missing.push(basename(current));
      current = dirname(current);
      continue;
    }
    if (missing.length > 0 && !fs.statSync(real).isDirectory()) throw notFolder();
    return join(real, ...missing.reverse());
  }
}

const isoDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  try { validateDate(value); return value; } catch { return null; }
};

// Every journal day, oldest first, from `since` on. With two files for one date, the one named after the date wins
// (otherwise the first by path) and the date is reported as a duplicate.
function journalDays(ctx, since) {
  const days = new Map();
  const duplicates = [];
  const named = (path, date) => basename(path, '.md') === date;
  const items = entityList(ctx, 'journal').sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const item of items) {
    const date = isoDay(String(item.data.date ?? basename(item.path, '.md')));
    if (date === null || (since !== undefined && date < since)) continue;
    if (days.has(date)) duplicates.push(date);
    if (!days.has(date) || (named(item.path, date) && !named(days.get(date), date))) days.set(date, item.path);
  }
  return { days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)), duplicates };
}

/**
 * Writes one Markdown file per journal day (`YYYY-MM-DD.md`) into `to`, an absolute folder outside the data folder,
 * one way (#78). Each file is the day's journal file with `cairnboard: journal-export` and `cairnboard-rev` (a hash of
 * the file as written) added to its frontmatter. A file already there is replaced only when it carries the mark and
 * still matches its hash; any other file, an edited export included, is left alone and reported as skipped.
 * Files of days that are no longer in the journal are kept. The data folder is only read.
 * @param {*} ctx @param {{ to: string, since?: string, dryRun?: boolean }} options
 */
export function exportJournal(ctx, { to, since, dryRun = false }) {
  if (typeof to !== 'string' || !isAbsolute(to)) throw invalid('Export folder must be an absolute path.');
  if (since !== undefined) validateDate(since);
  const root = fs.realpathSync(ctx.root);
  const target = resolve(to);
  if (inside(realOrParent(target), root)) throw invalid('Export folder must be outside the data folder.');
  let exists = true;
  try {
    if (!fs.statSync(target).isDirectory()) throw notFolder();
  } catch (error) {
    if (error.code === 'ENOTDIR') throw notFolder();
    if (error.code !== 'ENOENT') throw error;
    exists = false;
  }
  if (!exists && !dryRun) {
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch (error) {
      if (error.code === 'ENOTDIR' || error.code === 'EEXIST') throw notFolder();
      throw error;
    }
  }
  const folder = exists || !dryRun ? fs.realpathSync(target) : target;
  // A symbolic link on the way can still lead into the data folder.
  if (inside(folder, root)) throw invalid('Export folder must be outside the data folder.');

  const files = [];
  const { days, duplicates } = withReadOnlySnapshot(ctx, () => journalDays(ctx, since));
  for (const [date, path] of days) {
    const file = `${date}.md`;
    const skip = (reason) => files.push({ date, file, status: 'skipped', reason });
    const source = readFile(ctx, path);
    let text;
    try {
      if (source === null || parseFile(source.text).error) { skip('unreadable'); continue; }
      text = exported(source.text);
    } catch (error) {
      if (!(error instanceof CairnError)) throw error;
      skip('unreadable');
      continue;
    }
    let before = null;
    if (exists) {
      try {
        before = readChecked(folder, file);
      } catch (error) {
        // A symbolic link or a folder with the day's name is not this command's file (Windows may say EISDIR/EPERM).
        const refused = error instanceof CairnError ? error.code === 'unsafe_path'
          : ['EISDIR', 'EPERM', 'EACCES'].includes(error.code);
        if (!refused) throw error;
        skip('not_a_file');
        continue;
      }
    }
    if (before !== null) {
      if (before.equals(Buffer.from(text))) { files.push({ date, file, status: 'unchanged' }); continue; }
      const previous = before.toString('utf8');
      if (!before.equals(Buffer.from(previous)) || !untouched(previous)) {
        skip(parseFile(previous).data?.cairnboard === JOURNAL_EXPORT_MARKER ? 'edited' : 'not_generated');
        continue;
      }
    }
    if (!dryRun) {
      try {
        fs.writeFileAtomic(checkedPath(folder, file), text, () => {
          const current = readChecked(folder, file);
          if (before === null ? current !== null : current === null || !before.equals(current)) {
            throw new CairnError('conflict', 'Exported file changed.');
          }
        }, { replace: before !== null });
        // The atomic write creates its file private to the owner; a vault file is readable like the user's others.
        try { fs.chmodSync(checkedPath(folder, file), 0o644); } catch {}
      } catch (error) {
        if (!(before === null && error.code === 'EEXIST')
          && (!(error instanceof CairnError) || !['conflict', 'unsafe_path'].includes(error.code))) throw error;
        skip('changed');
        continue;
      }
    }
    files.push({ date, file, status: before === null ? 'created' : 'updated' });
  }
  const warnings = [...(files.some(({ status }) => status === 'skipped') ? ['journal_export_skipped'] : []),
    ...(duplicates.length ? ['journal_export_duplicate_date'] : [])];
  return { to: folder, dryRun, files, warnings };
}
