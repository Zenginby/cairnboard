import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { parseFile, setFields } from './frontmatter.mjs';
import { checkedPath, readChecked } from './paths.mjs';
import { readFile } from './store.mjs';
import { list as entityList, validateDate } from './entity.mjs';

const invalid = (message) => new CairnError('validation', message);

// Marks a file this command wrote, as `cairnboard: export` marks board.md; only marked files are replaced.
export const JOURNAL_EXPORT_MARKER = 'journal-export';

// macOS and Windows fold case (and macOS Unicode forms) in paths, so containment compares folded paths there.
const fold = (path) => (process.platform === 'darwin' ? path.normalize('NFC').toLowerCase()
  : process.platform === 'win32' ? path.toLowerCase() : path);

function inside(child, parent) {
  const rel = relative(fold(parent), fold(child));
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel));
}

// The real path of `path`, or of its nearest existing parent with the missing parts added back.
function realOrParent(path) {
  const missing = [];
  let current = path;
  for (;;) {
    try {
      return join(fs.realpathSync(current), ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT' || dirname(current) === current) throw error;
      missing.push(basename(current));
      current = dirname(current);
    }
  }
}

const isoDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  try { validateDate(value); return value; } catch { return null; }
};

// Every journal day once, oldest first, from `since` on.
function journalDays(ctx, since) {
  const days = new Map();
  for (const item of entityList(ctx, 'journal')) {
    const date = isoDay(String(item.data.date ?? basename(item.path, '.md')));
    if (date !== null && (since === undefined || date >= since) && !days.has(date)) days.set(date, item.path);
  }
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * Writes one Markdown file per journal day (`YYYY-MM-DD.md`) into `to`, an absolute folder outside the data folder,
 * one way (#78). Each file is the day's journal file with `cairnboard: journal-export` added to its frontmatter. A file
 * already there is replaced only when it carries that mark; any other file is left alone and reported as skipped.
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
    if (!fs.statSync(target).isDirectory()) throw invalid('Export folder is not a folder.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    exists = false;
  }
  if (!exists && !dryRun) fs.mkdirSync(target, { recursive: true });
  const folder = exists || !dryRun ? fs.realpathSync(target) : target;
  // A symbolic link on the way can still lead into the data folder.
  if (inside(folder, root)) throw invalid('Export folder must be outside the data folder.');

  const files = [];
  for (const [date, path] of journalDays(ctx, since)) {
    const file = `${date}.md`;
    const skip = (reason) => files.push({ date, file, status: 'skipped', reason });
    const source = readFile(ctx, path);
    let text;
    try {
      if (source === null || parseFile(source.text).error) { skip('unreadable'); continue; }
      text = setFields(source.text, { cairnboard: JOURNAL_EXPORT_MARKER });
    } catch (error) {
      if (!(error instanceof CairnError)) throw error;
      skip('unreadable');
      continue;
    }
    let before = null;
    if (exists) {
      try {
        before = readChecked(folder, file, 'utf8');
      } catch (error) {
        // A symbolic link or a folder with the day's name is not this command's file.
        if (!(error instanceof CairnError) || error.code !== 'unsafe_path') throw error;
        skip('not_a_file');
        continue;
      }
    }
    if (before !== null && parseFile(before).data?.cairnboard !== JOURNAL_EXPORT_MARKER) {
      skip('not_generated');
      continue;
    }
    if (before === text) { files.push({ date, file, status: 'unchanged' }); continue; }
    if (!dryRun) {
      try {
        fs.writeFileAtomic(checkedPath(folder, file), text, () => {
          if (readChecked(folder, file, 'utf8') !== before) throw new CairnError('conflict', 'Exported file changed.');
        });
      } catch (error) {
        if (!(error instanceof CairnError) || !['conflict', 'unsafe_path'].includes(error.code)) throw error;
        skip('changed');
        continue;
      }
    }
    files.push({ date, file, status: before === null ? 'created' : 'updated' });
  }
  const warnings = files.some(({ status }) => status === 'skipped') ? ['journal_export_skipped'] : [];
  return { to: folder, dryRun, files, warnings };
}
