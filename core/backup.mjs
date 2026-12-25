// Backups (#77): a snapshot is a folder holding `cairn-backup.json` and a `data/` copy of the data folder. The search
// index and other rebuildable or temporary files are left out; restore checks every file against the manifest first.
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { checkedPath, filesystemPathKey, hasShortAlias, readChecked, realRoot, safeRelative } from './paths.mjs';
import { ensureDataIgnore } from './roots.mjs';
import { loadConfig } from './config.mjs';
import { requireNoFolderLock, withFolderLock, withLock } from './lock.mjs';
import { readPending } from './store.mjs';
import { pathKey } from './text.mjs';

export const MANIFEST = 'cairn-backup.json';
export const DEFAULT_DIR = '.cairn/backup';
export const BEFORE_UPDATE = '-before-update';
const FORMAT = 1;
const SNAPSHOT_NAME = /^snapshot-\d{4}-\d{2}-\d{2}T\d{6}Z(?:-\d+)?$/u;
const BEFORE_RESTORE = '-before-restore';
// Rebuildable (the index, agent read cursors), temporary (locks, unfinished writes, atomic-save files) or already a
// backup. A data folder kept in git is copied without its `.git` folder.
const SKIPPED = [/^\.cairn\/index\.db(?:[.-].*)?$/u, /^\.cairn\/(?:locks|pending|backup|agents)(?:\/|$)/u,
  /^\.cairn\/history\/[^/]+\.pending\.json$/u, /(?:^|\/)\.[^/]+\.t-[0-9a-z]+(?:-\d+)?\.tmp$/u,
  /^\.git(?:\/|$)/u, /(?:^|\/)\.tmp-[^/]*$/u];
// Folders an initialized data folder always has; a restore creates the ones a snapshot leaves out.
const DATA_DIRS = ['.cairn/events', '.cairn/history', '.cairn/pending', '.cairn/trash', '.cairn/locks',
  '.cairn/backup'];

const invalid = (message) => new CairnError('validation', message);
function skipped(path) {
  const folded = pathKey(path);
  return SKIPPED.some((pattern) => pattern.test(folded));
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// macOS and Windows fold case (and Unicode form), so a --to that differs only in case is still the same folder.
const platformKey = (path) => (['darwin', 'win32'].includes(process.platform) ? pathKey(path) : path)
  .replace(/\\/gu, '/');
const inside = (child, parent) => {
  const [a, b] = [platformKey(child), platformKey(parent)];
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

/** Checks a complete snapshot name with exactly the requested suffix. */
export function isSnapshotName(value, suffix = '') {
  return typeof value === 'string' && value.endsWith(suffix)
    && SNAPSHOT_NAME.test(value.slice(0, value.length - suffix.length));
}

// The files a snapshot holds, as posix paths relative to `root`. Symbolic links and other non-regular files are
// skipped and reported, because following one could copy files from outside the data folder.
function backupFiles(root, warnings, rel = '') {
  const dir = rel ? checkedPath(root, rel) : root;
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (skipped(path)) return [];
    let safe = false;
    try {
      safe = !hasShortAlias(path) && safeRelative(path).split(sep).join('/') === path;
    } catch (error) {
      if (error.code !== 'unsafe_path') throw error;
    }
    if (safe && entry.isDirectory()) return backupFiles(root, warnings, path);
    if (safe && entry.isFile()) return [path];
    warnings.push(`backup_skipped:${path}`);
    return [];
  });
}

function unfinishedWrite(root, warnings) {
  let names;
  try {
    names = fs.readdirSync(checkedPath(root, '.cairn/pending'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return names.some((name) => name.endsWith('.json') && readPending({ root, warnings }, name));
}

function writeNew(path, bytes) {
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
}

function flush(path) {
  // Windows flushes only a handle opened for writing.
  const fd = fs.openSync(path, 'r+');
  try {
    fs.syncFile(fd);
  } finally {
    fs.closeSync(fd);
  }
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

function signature(root, warnings) {
  return new Map(backupFiles(root, warnings).map((path) => {
    const { size, mtimeNs, ino } = fs.lstatSync(join(root, path), { bigint: true });
    return [path, `${size}:${mtimeNs}:${ino}`];
  }));
}

function copyTree(root, temp, warnings) {
  const before = signature(root, warnings);
  const files = [];
  const dirs = new Set();
  for (const path of before.keys()) {
    const bytes = readChecked(root, path);
    if (bytes === null) return null;
    const target = join(temp, 'data', path);
    writeNew(target, bytes);
    for (let dir = dirname(target); dir !== temp; dir = dirname(dir)) dirs.add(dir);
    files.push({ path, size: bytes.length, sha256: sha256(bytes) });
  }
  const after = signature(root, []);
  if (before.size !== after.size || files.some(({ path }) => before.get(path) !== after.get(path))
    || unfinishedWrite(root, [])) return null;
  return { files, dirs };
}

/**
 * Writes a snapshot of the data folder at `ctx.root`. Without `to` it goes to `.cairn/backup`; `to` must be outside the
 * data folder, so the index never reads a snapshot as pages. The snapshot appears under its final name only when
 * complete. With `keep`, snapshots with the same suffix in the same folder count toward retention.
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
  const warnings = [];
  const created = ctx.clock.now();
  const temp = fs.mkdtempSync(join(dir, '.tmp-'));
  let name, manifest;
  try {
    let copy;
    for (let attempt = 0; attempt < 3; attempt++) {
      warnings.length = 0;
      if (unfinishedWrite(root, warnings)) {
        throw new CairnError('conflict', 'A write is unfinished. Let it finish or recover it before backing up.');
      }
      // A replace in progress leaves a mix of old and new files even while nothing changes.
      requireNoFolderLock(ctx);
      try {
        copy = copyTree(root, temp, warnings);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      requireNoFolderLock(ctx);
      if (copy) break;
      fs.rmSync(join(temp, 'data'), { recursive: true, force: true });
    }
    if (!copy) throw new CairnError('conflict', 'Files kept changing during backup. Pause writes and try again.');
    // Flushed only now: it takes most of the time, and a write that lands meanwhile no longer spoils the copy.
    for (const { path } of copy.files) flush(join(temp, 'data', path));
    for (const dir of copy.dirs) fs.syncDirectory(dir);
    manifest = { format: FORMAT, created: created.toISOString(), source: root, files: copy.files };
    writeNew(join(temp, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
    flush(join(temp, MANIFEST));
    fs.syncDirectory(temp);
    const base = snapshotName(created);
    for (let attempt = 1; ; attempt++) {
      name = `${base}${attempt === 1 ? '' : `-${attempt}`}${suffix}`;
      if (fs.existsSync(join(dir, name))) continue;
      try {
        fs.rename(temp, join(dir, name));
      } catch (error) {
        if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) continue;
        throw error;
      }
      break;
    }
    fs.syncDirectory(dir);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  const removed = [];
  if (keep !== undefined) {
    const beforeUpdate = suffix === BEFORE_UPDATE;
    const ours = (item) => isSnapshotName(item.name, suffix) && item.source === root
      && Date.parse(item.created) < created.getTime();
    let pruning = false;
    try {
      // Under a lock, so a replace cannot start while the snapshot it reads is being removed. The snapshot is saved by
      // now; when the lock cannot be taken (a replace runs, or the data folder is read-only) the old ones just stay.
      withLock({ ...ctx, root, mode: 'write' }, '_backup', () => {
        pruning = true;
        for (const old of listBackups(dir).filter(ours).slice(keep - 1)) {
          fs.rmSync(old.path, { recursive: true, force: true });
          removed.push(old.name);
        }
      });
    } catch (error) {
      // For a manual backup, report a deletion that may have left half a snapshot as an error.
      if (!beforeUpdate && (pruning || !['locked', 'EROFS', 'EACCES', 'EPERM'].includes(error.code))) throw error;
      warnings.push('backup_prune_skipped');
    }
  }
  return { data: { ...summary(dir, name, manifest), removed }, warnings, manifest };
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
function verify(snapshot, key = platformKey) {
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
    if (path !== file.path || hasShortAlias(path) || skipped(path) || seen.has(key(path))) {
      throw invalid('The snapshot manifest is damaged.');
    }
    seen.add(key(path));
    return { path, size: file.size, sha256: file.sha256 };
  });
  if (!seen.has('.cairn/config.json')) throw invalid('The snapshot has no .cairn/config.json.');
  for (const { path } of entries) {
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (seen.has(key(parent))) throw invalid('The snapshot has conflicting paths.');
    }
  }
  if (!fs.lstatSync(data, { throwIfNoEntry: false })?.isDirectory()) {
    throw invalid('The snapshot has no data folder.');
  }
  const root = realRoot(data);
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
  const temp = join(realRoot(parent), `.tmp-${randomBytes(8).toString('hex')}`);
  fs.mkdirSync(temp, { mode: 0o700 });
  try {
    for (const entry of entries) writeNew(join(temp, ...entry.path.split('/')), read(entry));
    for (const entry of entries) flush(join(temp, ...entry.path.split('/')));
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
function checkConfig(read, entries, key) {
  // Real path: on macOS the temp folder sits behind a symbolic link, which checked paths refuse.
  const scratch = realRoot(fs.mkdtempSync(join(tmpdir(), 'cairn-restore-')));
  try {
    const config = entries.find((entry) => key(entry.path) === '.cairn/config.json');
    writeNew(join(scratch, '.cairn', 'config.json'), read(config));
    loadConfig(scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Every path the snapshot writes must be free to take a file: no symbolic link or folder where a file goes, and no
// kept file where a folder goes. Checked before anything changes.
function checkTargets(root, entries, removed, key) {
  for (const { path } of entries) {
    const parts = path.split('/');
    for (let depth = 1; depth <= parts.length; depth++) {
      const rel = parts.slice(0, depth).join('/');
      const stat = fs.lstatSync(join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (!stat) break;
      const file = depth === parts.length;
      if (!file && stat.isFile() && removed.has(key(rel))) break;
      const fits = file ? stat.isFile() : stat.isDirectory();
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
 * A CLI write context can run recovery or migration, so open it only after verifying the input.
 */
export function restoreReplace(ctx, snapshot, open = () => ctx) {
  const root = realRoot(ctx.root);
  if (inside(snapshot.path, root) && !skipped(relative(root, snapshot.path))) {
    throw invalid('Move the snapshot outside the files being replaced.');
  }
  const key = (path) => filesystemPathKey(ctx, path);
  const { entries, read } = verify(snapshot, key);
  checkConfig(read, entries, key);
  const live = open();
  return withFolderLock(live, () => {
    // Again under the lock: a `backup --keep` may have removed the snapshot since the first check.
    verify(snapshot, key);
    return replaceFiles(live, entries, read, key);
  });
}

function replaceFiles(ctx, entries, read, key) {
  const { root } = ctx;
  const wanted = new Set(entries.map((entry) => key(entry.path)));
  const removed = new Set(backupFiles(root, []).map(key).filter((path) => !wanted.has(path)));
  checkTargets(root, entries, removed, key);
  const before = createBackup(ctx, { suffix: BEFORE_RESTORE });
  const saved = new Map(before.manifest.files.map((file) => [key(file.path), file.sha256]));
  const unchanged = (path) => {
    const bytes = readChecked(root, path);
    if ((bytes === null ? undefined : sha256(bytes)) !== saved.get(key(path))) {
      throw new CairnError('conflict', `File changed during restore: ${path}.`, { path });
    }
  };
  const remove = (path) => {
    const target = checkedPath(root, path);
    fs.unlinkSync(target);
    fs.syncDirectory(dirname(target));
  };
  try {
    const cursors = '.cairn/agents/cursors.json';
    if (readChecked(root, cursors) !== null) remove(cursors);
    for (const { path } of before.manifest.files) {
      if (wanted.has(key(path))) continue;
      unchanged(path);
      remove(path);
    }
    for (const entry of entries) {
      const current = readChecked(root, entry.path);
      if (current !== null && current.length === entry.size && sha256(current) === entry.sha256) continue;
      const parts = entry.path.split('/');
      for (let depth = 1; depth < parts.length; depth++) {
        fs.mkdirSync(checkedPath(root, parts.slice(0, depth).join('/')), { recursive: true, mode: 0o700 });
      }
      fs.writeFileAtomic(checkedPath(root, entry.path), read(entry), () => unchanged(entry.path));
    }
  } catch (error) {
    const message = `The replace stopped partway; ${before.data.name} in ${DEFAULT_DIR} holds the earlier state.`;
    throw new CairnError(error instanceof CairnError ? error.code : 'internal',
      `${error instanceof CairnError ? `${error.message} ` : ''}${message}`,
      { ...(error instanceof CairnError ? error.details : { cause: error.code ?? null }), before: before.data.name });
  }
  const warnings = [...(ctx.warnings ?? []), ...before.warnings];
  return { files: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
    before: before.data.name, warnings };
}
