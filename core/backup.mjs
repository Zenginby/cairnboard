// Backups (#77): a snapshot is a folder holding `cairn-backup.json` and a `data/` copy of the data folder. The search
// index and other rebuildable or temporary files are left out; restore checks every file against the manifest first.
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { checkedPath, readChecked, realRoot, safeRelative } from './paths.mjs';
import { ensureDataIgnore } from './roots.mjs';
import { loadConfig } from './config.mjs';
import { pathKey } from './text.mjs';

export const MANIFEST = 'cairn-backup.json';
export const DEFAULT_DIR = '.cairn/backup';
const FORMAT = 1;
// `--keep` prunes only these; the snapshot saved before `restore --replace` ends in `-before-restore` and stays.
const SNAPSHOT_NAME = /^snapshot-\d{4}-\d{2}-\d{2}T\d{6}Z(?:-\d+)?$/u;
const BEFORE_RESTORE = '-before-restore';
// Rebuildable (the index, agent read cursors), temporary (locks, unfinished writes, atomic-save files) or already a
// backup. A data folder kept in git is copied without its `.git` folder.
const SKIPPED = [/^\.cairn\/index\.db(?:-.*)?$/u, /^\.cairn\/(?:locks|pending|backup|agents)(?:\/|$)/u,
  /^\.git(?:\/|$)/u, /(?:^|\/)\.tmp-[^/]*$/u];
// Folders an initialized data folder always has; a restore creates the ones a snapshot leaves out.
const DATA_DIRS = ['.cairn/events', '.cairn/history', '.cairn/pending', '.cairn/trash', '.cairn/locks',
  '.cairn/backup'];

const invalid = (message) => new CairnError('validation', message);
const skipped = (path) => SKIPPED.some((pattern) => pattern.test(path));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// macOS and Windows fold case (and Unicode form), so a --to that differs only in case is still the same folder.
const key = (path) => (['darwin', 'win32'].includes(process.platform) ? pathKey(path) : path.normalize('NFC'))
  .replace(/\\/gu, '/');
const inside = (child, parent) => {
  const [a, b] = [key(child), key(parent)];
  return a === b || a.startsWith(b.endsWith('/') ? b : b + '/');
};
// A path is inside the data folder when its nearest existing ancestor resolves into it; checked before anything is
// created, so a refused folder leaves nothing behind.
function insideRoot(path, root) {
  let existing = path;
  while (!fs.existsSync(existing)) existing = dirname(existing);
  return inside(join(realRoot(existing), relative(existing, path)), root);
}

/** The snapshot name for a time: `snapshot-YYYY-MM-DDTHHMMSSZ`, in UTC. */
export function snapshotName(date) {
  return `snapshot-${date.toISOString().slice(0, 19).replace(/:/gu, '')}Z`;
}

// The files a snapshot holds, as posix paths relative to `root`. Symbolic links and other non-regular files are
// skipped and reported, because following one could copy files from outside the data folder.
function backupFiles(root, warnings, rel = '') {
  const dir = rel ? checkedPath(root, rel) : root;
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (skipped(path)) return [];
    if (entry.isDirectory()) return backupFiles(root, warnings, path);
    if (entry.isFile()) return [path];
    warnings.push(`backup_skipped:${path}`);
    return [];
  });
}

function unfinishedWrite(root) {
  let names;
  try {
    names = fs.readdirSync(checkedPath(root, '.cairn/pending'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return names.some((name) => name.endsWith('.json'));
}

function writeNew(path, bytes) {
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
}

function readManifest(dir) {
  let manifest;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return null;
    manifest = JSON.parse(fs.readFileSync(join(dir, MANIFEST), 'utf8'));
  } catch {
    return null;
  }
  if (!manifest || manifest.format !== FORMAT || typeof manifest.created !== 'string'
    || !Number.isFinite(Date.parse(manifest.created)) || !Array.isArray(manifest.files)) return null;
  return manifest;
}

const summary = (dir, name, manifest) => ({ name, path: join(dir, name), created: manifest.created,
  files: manifest.files.length, bytes: manifest.files.reduce((sum, file) => sum + (Number(file?.size) || 0), 0),
  source: typeof manifest.source === 'string' ? manifest.source : null });

/** Snapshots in `dir`, newest first; anything without a readable manifest is left out. */
export function listBackups(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .flatMap((entry) => {
      const manifest = readManifest(join(dir, entry.name));
      return manifest ? [summary(dir, entry.name, manifest)] : [];
    })
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.name < b.name ? 1 : -1));
}

/** Parses `--keep`: a whole number of snapshots, at least 1. */
export function parseKeep(value) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d{0,5}$/u.test(value)) throw invalid('Keep must be a whole number from 1.');
  return Number(value);
}

/**
 * Writes a snapshot of the data folder at `ctx.root`. Without `to` it goes to `.cairn/backup`; `to` must be outside the
 * data folder, so the index never reads a snapshot as pages. The snapshot appears under its final name only when
 * complete. With `keep`, older snapshots in the same folder beyond that number are removed.
 * @param {{ root: string, clock: { now: () => Date }, ephemeral?: boolean }} ctx
 * Only snapshots of this data folder (by the manifest's `source`) count toward `keep`.
 * @param {{ to?: string, keep?: number, suffix?: string }} [options]
 */
export function createBackup(ctx, { to, keep, suffix = '' } = {}) {
  if (ctx.ephemeral) throw invalid('Initialization is required.');
  const root = realRoot(ctx.root);
  let dir;
  if (to === undefined) {
    dir = checkedPath(root, DEFAULT_DIR);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else {
    const wanted = resolve(to);
    if (insideRoot(wanted, root)) {
      throw invalid('Choose a backup folder outside the data folder; without --to, snapshots go to .cairn/backup.');
    }
    fs.mkdirSync(wanted, { recursive: true, mode: 0o700 });
    dir = realRoot(wanted);
  }
  if (unfinishedWrite(root)) {
    throw new CairnError('conflict', 'A write is unfinished; run any write command to recover it, then back up again.');
  }
  const warnings = [];
  const paths = backupFiles(root, warnings);
  const created = ctx.clock.now();
  const temp = join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  fs.mkdirSync(temp, { mode: 0o700 });
  let name;
  try {
    const files = [];
    for (const path of paths) {
      const bytes = readChecked(root, path);
      // Removed while the backup ran: it is simply not part of this snapshot.
      if (bytes === null) continue;
      writeNew(join(temp, 'data', ...path.split('/')), bytes);
      files.push({ path, size: bytes.length, sha256: sha256(bytes) });
    }
    if (unfinishedWrite(root)) {
      throw new CairnError('conflict', 'A write started during the backup; back up again.');
    }
    const manifest = { format: FORMAT, created: created.toISOString(), source: root, files };
    writeNew(join(temp, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
    const base = snapshotName(created);
    for (let attempt = 1; ; attempt++) {
      name = `${base}${attempt === 1 ? '' : `-${attempt}`}${suffix}`;
      if (fs.existsSync(join(dir, name))) continue;
      fs.rename(temp, join(dir, name));
      break;
    }
    fs.syncDirectory(dir);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  const removed = [];
  if (keep !== undefined) {
    const ours = (item) => item.name !== name && SNAPSHOT_NAME.test(item.name) && item.source === root;
    for (const old of listBackups(dir).filter(ours).slice(keep - 1)) {
      fs.rmSync(old.path, { recursive: true, force: true });
      removed.push(old.name);
    }
  }
  const manifest = readManifest(join(dir, name));
  return { data: { ...summary(dir, name, manifest), removed }, warnings };
}

// Resolves a snapshot argument: a name in `from`, or a path when it contains a path separator.
export function findSnapshot(arg, { cwd, from }) {
  if (typeof arg !== 'string' || !arg) throw new CairnError('usage', 'Name a snapshot.');
  const byPath = /[\\/]/u.test(arg);
  const path = byPath ? resolve(cwd, arg) : from && !['.', '..'].includes(arg) ? join(from, arg) : null;
  const manifest = path && readManifest(path);
  if (!manifest) throw new CairnError('not_found', 'Snapshot not found.', { ref: arg });
  return { path: realRoot(path), name: basename(path), manifest };
}

// Checks every manifest entry against the snapshot's files before anything is written.
function verify(snapshot) {
  const data = join(snapshot.path, 'data');
  const seen = new Set();
  const entries = snapshot.manifest.files.map((file) => {
    if (!file || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || typeof file.sha256 !== 'string') {
      throw invalid('The snapshot manifest is damaged.');
    }
    let rel;
    try {
      rel = safeRelative(file.path);
    } catch {
      throw invalid('The snapshot manifest is damaged.');
    }
    const path = rel.split(sep).join('/');
    if (path !== file.path || skipped(path) || seen.has(path)) throw invalid('The snapshot manifest is damaged.');
    seen.add(path);
    return { path, size: file.size, sha256: file.sha256 };
  });
  if (!seen.has('.cairn/config.json')) throw invalid('The snapshot has no .cairn/config.json.');
  let root;
  try {
    root = realRoot(data);
  } catch {
    throw invalid('The snapshot has no data folder.');
  }
  const read = (entry) => {
    let bytes = null;
    try {
      bytes = readChecked(root, entry.path);
    } catch {
      // An unsafe or unreadable file is reported as changed below.
    }
    if (bytes === null || bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
      throw invalid(`The snapshot file ${entry.path} is missing or changed.`);
    }
    return bytes;
  };
  for (const entry of entries) read(entry);
  return { entries, read };
}

/**
 * Restores a snapshot into `target`, a folder that must not exist yet or be empty, and must not be inside the data
 * folder `root` when one is given. Nothing is registered.
 * @param {{ path: string, name: string, manifest: any }} snapshot
 * @param {string} target
 * @param {{ root?: string }} [options]
 */
export function restoreInto(snapshot, target, { root } = {}) {
  const { entries, read } = verify(snapshot);
  target = resolve(target);
  if (root && insideRoot(target, realRoot(root))) {
    throw invalid('Choose a folder outside the data folder to restore into.');
  }
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || fs.readdirSync(target).length)) {
    throw new CairnError('conflict', 'The target folder exists and is not empty; choose a new folder with --to.');
  }
  const parent = dirname(target);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = join(parent, `.tmp-${randomBytes(8).toString('hex')}`);
  fs.mkdirSync(temp, { mode: 0o700 });
  try {
    for (const entry of entries) writeNew(join(temp, ...entry.path.split('/')), read(entry));
    loadConfig(temp);
    for (const rel of DATA_DIRS) fs.mkdirSync(checkedPath(temp, rel), { recursive: true, mode: 0o700 });
    ensureDataIgnore(temp);
    if (stat) fs.rmdirSync(target);
    fs.rename(temp, target);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  return { files: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.size, 0) };
}

// Loads the snapshot's settings in a scratch folder, so a replace never writes settings this version cannot read.
function checkConfig(read, entries) {
  // Real path: on macOS the temp folder sits behind a symbolic link, which checked paths refuse.
  const scratch = realRoot(fs.mkdtempSync(join(tmpdir(), 'cairn-restore-')));
  try {
    const config = entries.find((entry) => entry.path === '.cairn/config.json');
    writeNew(join(scratch, '.cairn', 'config.json'), read(config));
    loadConfig(scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Every path the snapshot writes must be free to take a file: no symbolic link or folder where a file goes, and no
// kept file where a folder goes. Checked before anything changes.
function checkTargets(root, entries, removed) {
  for (const { path } of entries) {
    const parts = path.split('/');
    for (let depth = 1; depth <= parts.length; depth++) {
      const rel = parts.slice(0, depth).join('/');
      const stat = fs.lstatSync(join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (!stat) break;
      const file = depth === parts.length;
      const fits = stat.isSymbolicLink() ? false : file ? stat.isFile() : stat.isDirectory()
        || (stat.isFile() && removed.has(rel));
      if (!fits) {
        const needs = file ? 'a file' : 'a folder';
        throw new CairnError('conflict', `The data folder has ${rel} where the snapshot needs ${needs}; `
          + 'move it away and try again. Nothing was changed.', { path: rel });
      }
    }
  }
}

/**
 * Replaces the backed-up files of the live data folder with a snapshot. Everything is checked first; then the current
 * state is saved as a `-before-restore` snapshot in `.cairn/backup`. Files the snapshot does not hold are removed;
 * skipped paths (the index, locks, backups) stay.
 * @param {{ root: string, clock: { now: () => Date } }} ctx
 */
export function restoreReplace(ctx, snapshot) {
  const { entries, read } = verify(snapshot);
  checkConfig(read, entries);
  const root = realRoot(ctx.root);
  const wanted = new Set(entries.map((entry) => entry.path));
  const removed = new Set(backupFiles(root, []).filter((path) => !wanted.has(path)));
  checkTargets(root, entries, removed);
  const before = createBackup(ctx, { suffix: BEFORE_RESTORE });
  try {
    for (const path of removed) fs.unlinkSync(checkedPath(root, path));
    for (const entry of entries) {
      const current = readChecked(root, entry.path);
      if (current !== null && current.length === entry.size && sha256(current) === entry.sha256) continue;
      const parts = entry.path.split('/');
      for (let depth = 1; depth < parts.length; depth++) {
        fs.mkdirSync(checkedPath(root, parts.slice(0, depth).join('/')), { recursive: true, mode: 0o700 });
      }
      fs.writeFileAtomic(checkedPath(root, entry.path), read(entry));
    }
  } catch (error) {
    const message = `The replace stopped partway; ${before.data.name} in ${DEFAULT_DIR} holds the earlier state.`;
    throw new CairnError(error instanceof CairnError ? error.code : 'internal',
      `${error instanceof CairnError ? `${error.message} ` : ''}${message}`,
      { ...(error instanceof CairnError ? error.details : { cause: error.code ?? null }), before: before.data.name });
  }
  const warnings = [...before.warnings];
  if (unfinishedWrite(root)) warnings.push('write_during_restore');
  return { files: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
    before: before.data.name, warnings };
}
