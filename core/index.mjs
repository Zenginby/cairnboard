import { DatabaseSync } from './sqlite.mjs';
import { randomBytes, createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import * as fs from './fsx.mjs';
import { checkedPath, openForRead, readChecked, safeRelative } from './paths.mjs';
import { parseFile } from './frontmatter.mjs';
import { classify, fingerprint, isRawPath, unknownKind } from './schema.mjs';
import { firstSentence, foldTr, pathKey, ftsTerm, hasTerm } from './text.mjs';
import { revision } from './store.mjs';
import { CairnError } from './errors.mjs';
import { extract } from './extract.mjs';
import { entityRef, normalizeId } from './ids.mjs';
import { linkTarget, parseLinks, parseJournal, journalSearchText } from './links.mjs';
import { secretText } from './secret-text.mjs';

const SCHEMA_VERSION = 12;
const UNREADABLE_FS = new Set(['EACCES', 'EPERM', 'EISDIR', 'ELOOP', 'ENOTDIR', 'EBUSY', 'ERR_FS_FILE_TOO_LARGE']);
export const MAX_SIZE = 5 * 1024 * 1024;
export const SKIPPED_DIRS = new Set(['.cairn', '.git', 'node_modules']);
const fresh = new WeakMap();
const readCache = new WeakMap();
const readOnlySnapshots = new WeakMap();
const handles = new Map();
const nameKey = (name) => pathKey(name).replace(/\.md$/u, '');
const fileName = (path) => nameKey(path).split('/').at(-1);
const signature = (ctx) => `${ctx.indexPath}:${fingerprint(ctx.schema)}`;
const emptyResult = () => ({ added: 0, updated: 0, removed: 0, skipped: [] });

// The cache may be busy, locked, corrupt, unwritable or unopenable; then queries read the files. Anything else is a
// bug and must surface instead of silently turning every query into a full scan.
const UNAVAILABLE_SQLITE = new Set([5, 6, 8, 10, 11, 13, 14, 26]);
const UNAVAILABLE_FS = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EBUSY', 'unsafe_path']);
export function unavailable(error) {
  return error?.indexUnavailable === true || UNAVAILABLE_SQLITE.has(error?.errcode & 255) || UNAVAILABLE_FS.has(error?.code);
}

function warn(ctx, warning = 'index_unavailable') {
  ctx.warnings ??= [];
  if (!ctx.warnings.includes(warning)) ctx.warnings.push(warning);
}

function skipRead(ctx, path, error, skipped) {
  const unreadable = UNREADABLE_FS.has(error.code);
  if (!unreadable && !['ENOENT', 'unsafe_path', 'not_found'].includes(error.code)) throw error;
  skipped.push({ path, reason: unreadable ? 'unreadable' : 'changed' });
  if (unreadable) warn(ctx, 'unreadable');
  return unreadable;
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const TABLES = ['meta', 'files', 'links', 'catalog', 'journal_entries', 'fts', 'targets', 'raw_digests',
  'raw_docs', 'secret_findings'];

function createSchema(db, schema) {
  transaction(db, () => createTables(db, schema));
}

// A schema or version change empties the cache inside one write transaction. Other processes keep using the same
// file (SQLite re-prepares their statements); replacing a file someone has open is what corrupts databases.
function resetSchema(db, schema) {
  transaction(db, () => {
    for (const name of TABLES) db.exec(`DROP TABLE IF EXISTS ${name}`);
    createTables(db, schema);
  });
}

function createTables(db, schema) {
  {
    db.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE files(path TEXT PRIMARY KEY, type TEXT, kind TEXT, id TEXT,
        mtime_ms REAL, ctime_ms REAL, size INTEGER, ino TEXT, hash TEXT, title TEXT,
        data_json TEXT, acc_done INTEGER, acc_total INTEGER, error TEXT, untitled INTEGER, conflicts TEXT, bad_encoding INTEGER, summary TEXT);
      CREATE TABLE secret_findings(path TEXT, line INTEGER, target TEXT, PRIMARY KEY (path, line, target));
      CREATE TABLE links(src_path TEXT, field TEXT, expr TEXT, target_name TEXT,
        target_path TEXT, status TEXT, heading TEXT, line INTEGER);
      CREATE INDEX links_name ON links(target_name);
      CREATE INDEX links_target ON links(target_path);
      CREATE INDEX links_source ON links(src_path);
      CREATE TABLE catalog(target_name TEXT, line INTEGER);
      CREATE TABLE journal_entries(path TEXT, date TEXT, heading TEXT, label TEXT, type TEXT,
        line INTEGER, text TEXT, links_json TEXT, processed INTEGER);
      CREATE INDEX journal_path ON journal_entries(path);
      CREATE VIRTUAL TABLE fts USING fts5(path UNINDEXED, type UNINDEXED, title, body, tokenize='unicode61');
      CREATE TABLE targets(path TEXT PRIMARY KEY, name TEXT, mtime_ms REAL, ctime_ms REAL,
        size INTEGER, ino TEXT, hash TEXT);
      CREATE INDEX targets_name ON targets(name);
      CREATE TABLE raw_digests(path TEXT PRIMARY KEY, mtime_ms REAL, ctime_ms REAL, size INTEGER, ino TEXT, sha256 TEXT);
      CREATE TABLE raw_docs(path TEXT PRIMARY KEY, mtime_ms REAL, ctime_ms REAL, size INTEGER, ino TEXT, sha256 TEXT, text_ok INTEGER);
    `);
    const insert = db.prepare('INSERT INTO meta VALUES (?, ?)');
    insert.run('schema_version', String(SCHEMA_VERSION));
    insert.run('schema_fp', fingerprint(schema));
    // A new generation tells contexts that were fresh against an earlier cache to refresh.
    insert.run('generation', randomBytes(8).toString('hex'));
  }
}

function generation(db) {
  return db.prepare("SELECT value FROM meta WHERE key = 'generation'").get()?.value ?? '';
}

function indexLocation(ctx) {
  const path = resolve(ctx.indexPath);
  const missing = [];
  let parent = dirname(path);
  while (!fs.existsSync(parent)) {
    missing.unshift(basename(parent));
    parent = dirname(parent);
  }
  // Check the existing ancestor before mkdir can follow a misplaced symlink.
  checkedPath(parent, '.index-probe');
  for (const part of missing) {
    const next = checkedPath(parent, part);
    fs.mkdirSync(next, { mode: 0o700 });
    parent = next;
  }
  fs.chmodSync(parent, 0o700);
  return checkedPath(parent, basename(path));
}

function connect(path, ctx) {
  const db = new DatabaseSync(path, { timeout: ctx.indexTimeoutMs ?? 5000 });
  if (fs.testFsyncSkipped()) {
    try { db.exec('PRAGMA synchronous=OFF'); } catch (error) { db.close(); throw error; }
  }
  let closed = false;
  const index = { db, close() {
    if (closed) return;
    db.close();
    closed = true;
    handles.get(path)?.delete(index);
    if (!handles.get(path)?.size) handles.delete(path);
  } };
  if (!handles.has(path)) handles.set(path, new Set());
  handles.get(path).add(index);
  return index;
}

function rebuild(ctx, path) {
  for (const index of [...(handles.get(path) ?? [])]) index.close();
  const temp = `${path}.${randomBytes(8).toString('hex')}`;
  let index;
  try {
    index = connect(temp, ctx);
    index.db.exec('PRAGMA journal_mode=WAL');
    createSchema(index.db, ctx.schema);
    index.close();
    fs.chmodSync(temp, 0o600);
    // Both database handles are closed; the replacement never unlinks an open database.
    fs.rename(temp, path);
  } finally {
    index?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(temp + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return connect(path, ctx);
}

// `PRAGMA quick_check` reads the whole database (about 0.2 s for a few MB), and a web request opens the index
// several times. Each index file is checked once per process: a rebuilt index is a new file (rename) and is checked
// again; `cairn doctor` still runs the full check on demand.
const checkedFiles = new Set();
const fileKey = (path) => {
  try { const { dev, ino } = fs.statSync(path); return `${path}\0${dev}:${ino}`; } catch { return null; }
};

export function openIndex(ctx) {
  const path = indexLocation(ctx);
  const existed = fs.existsSync(path);
  let index;
  let replace = false;
  try {
    index = connect(path, ctx);
    index.db.exec('PRAGMA journal_mode=WAL');
    if (!existed) {
      createSchema(index.db, ctx.schema);
      fs.chmodSync(path, 0o600);
    } else {
      const key = fileKey(path);
      if (!key || !checkedFiles.has(key)) {
        const check = index.db.prepare('PRAGMA quick_check').all();
        replace = check.some((row) => row.quick_check !== 'ok');
        if (!replace && key) checkedFiles.add(key);
      }
      if (!replace) {
        const meta = index.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
        const values = meta ? Object.fromEntries(index.db.prepare('SELECT key, value FROM meta').all().map((row) => [row.key, row.value])) : {};
        if (values.schema_version !== String(SCHEMA_VERSION) || values.schema_fp !== fingerprint(ctx.schema)) {
          resetSchema(index.db, ctx.schema);
        }
      }
    }
  } catch (error) {
    index?.close();
    index = undefined;
    // Only a database SQLite cannot read at all is replaced; busy, locked and I/O failures never are.
    if (![11, 26].includes(error.errcode & 255) && !['SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes(error.code)) throw error;
    replace = true;
  }
  if (!replace) return index;
  index?.close();
  invalidate(ctx);
  try {
    return rebuild(ctx, path);
  } catch (error) {
    warn(ctx);
    error.indexUnavailable = true;
    throw error;
  }
}

// Raw sources (wiki spec §5) are searchable text, never pages: `.md` and `.txt` files under `raw/` or `sourceRoots`.
const rawText = (ctx, path) => /\.(?:md|txt)$/iu.test(path) && isRawPath(ctx.schema, path);

function inventory(ctx, skipped, raw = []) {
  const found = [];
  checkedPath(ctx.root, '.index-probe');
  function walk(dir, prefix, quiet = false) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = prefix + entry.name;
      const abs = join(dir, entry.name);
      if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) {
        // Never link targets, and large enough (objects, packages) to make every refresh slow.
        continue;
      } else if (entry.name.includes('\\')) {
        // A POSIX name may contain a backslash, which path handling reads as a separator: `a\.cairn\x.md` would
        // become an alias of the hidden `a/.cairn/x.md`. Windows cannot create such names, so skip them everywhere.
        if (!quiet) skipped.push({ path, reason: 'unsafe-path' });
      } else if (entry.isSymbolicLink()) {
        skipped.push({ path, reason: 'symlink' });
      } else if (entry.isDirectory()) {
        // Other metadata folders (.obsidian) still supply target names, without diagnostics for their files.
        const internal = quiet || entry.name.startsWith('.');
        try { walk(checkedPath(ctx.root, path), `${path}/`, internal); } catch (error) {
          if (error.code === 'unsafe_path') skipped.push({ path, reason: 'unsafe-path' });
          else if (UNREADABLE_FS.has(error.code)) {
            skipped.push({ path, reason: 'unreadable' }); warn(ctx, 'unreadable');
          }
          else throw error;
        }
      } else if (!entry.isFile() || !/\.md$/iu.test(entry.name)) {
        if (!quiet && entry.isFile() && rawText(ctx, path)) rawStat(raw, path, abs, skipped);
        else if (!quiet) skipped.push({ path, reason: 'not-markdown' });
      } else {
        try {
          const classification = classify(ctx.schema, path, null);
          const stat = fs.lstatSync(abs);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            skipped.push({ path, reason: 'symlink' });
            continue;
          }
          found.push({ path, name: fileName(path), mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs,
            // NTFS file ids exceed 2^53, which SQLite would refuse to hand back as a JavaScript number.
            size: stat.size, ino: String(stat.ino), ignored: quiet || !!classification.ignored });
          if (!quiet && rawText(ctx, path)) raw.push({ ...found.at(-1) });
        } catch (error) {
          // Schema classification wraps an invalid file spelling as validation; it is still a per-path skip.
          if (error.code === 'validation') {
            try { safeRelative(path); } catch (pathError) {
              if (pathError.code !== 'unsafe_path') throw pathError;
              skipped.push({ path, reason: 'unsafe-path' });
              continue;
            }
          }
          if (error.code !== 'unsafe_path') throw error;
          skipped.push({ path, reason: 'unsafe-path' });
        }
      }
    }
  }
  walk(ctx.root, '');
  raw.sort((a, b) => a.path.localeCompare(b.path));
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

function rawStat(raw, path, abs, skipped) {
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink() || !stat.isFile()) return void skipped.push({ path, reason: 'symlink' });
  raw.push({ path, mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs, size: stat.size, ino: String(stat.ino) });
}

// Only a raw source whose stat changed is read again. Oversized files are recorded from their stat alone, and text that
// is not UTF-8 is recorded but never searchable (`text_ok = 0`).
function collectRaw(ctx, items, previous, verify, skipped) {
  const changes = [];
  for (const item of items) {
    if (!verify && sameStat(item, previous.get(item.path))) continue;
    if (item.size > MAX_SIZE) {
      changes.push({ ...item, sha256: null, text: null });
      continue;
    }
    let bytes;
    let fd;
    try {
      fd = openForRead(ctx.root, item.path);
      const stat = fs.fstatSync(fd);
      bytes = stat.size <= MAX_SIZE ? fs.readFileSync(fd) : null;
    } catch (error) {
      if (skipRead(ctx, item.path, error, skipped)) changes.push({ ...item, sha256: null, text: null });
      continue;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    if (bytes === null) {
      changes.push({ ...item, sha256: null, text: null });
      continue;
    }
    let text = null;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      // Not UTF-8: recorded, never searchable.
    }
    changes.push({ ...item, sha256: createHash('sha256').update(bytes).digest('hex'), text });
  }
  return changes;
}

const rawTitle = (path) => basename(path).replace(/\.(?:md|txt)$/iu, '');

function readSource(ctx, item, onBytes) {
  const fd = openForRead(ctx.root, item.path);
  try {
    // The size that decides is the opened file's, not the inventory's: the file may have changed in between.
    if (fs.fstatSync(fd).size <= MAX_SIZE) {
      const bytes = fs.readFileSync(fd);
      onBytes?.(item.path, bytes);
      try {
        return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), large: false };
      } catch {
        // Not UTF-8: the page is still indexed (links, classification) but its text never enters the search index.
        return { text: bytes.toString('utf8'), large: false, invalid: true };
      }
    }
    // Oversized pages contribute at most a bounded frontmatter block, never their body.
    const buffer = Buffer.alloc(64 * 1024);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const prefix = buffer.toString('utf8', 0, length);
    const file = parseFile(prefix);
    const text = file.hasFrontmatter && !file.error ? prefix.slice(0, file.bodyStart) : '';
    const digest = createHash('sha256');
    let position = 0;
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, position))) {
      digest.update(buffer.subarray(0, count));
      position += count;
    }
    return { text, large: true, hash: digest.digest('hex').slice(0, 16) };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The unfolded body the index searched for a page, read with the indexer's own path and size rules; `null` when the
 * file is over 5 MB, not UTF-8, no longer a page or cannot be read. Used to show search snippets in original spelling.
 * @param {*} ctx @param {string} path
 * @returns {string | null}
 */
export function searchBody(ctx, path) {
  try {
    const source = readSource(ctx, { path });
    if (source.large || source.invalid) return null;
    const row = extract(ctx.schema, path, source.text);
    return row?.type === 'journal' ? journalSearchText(row.body) : row?.body ?? null;
  } catch {
    return null;
  }
}

function sourceData(ctx, item, source) {
  /** @type {ReturnType<typeof extract> & { badEncoding?: boolean }} */
  const row = extract(ctx.schema, item.path, source.text);
  const file = parseFile(source.text);
  if (row && source.invalid) {
    row.body = null;
    row.badEncoding = true;
  }
  if (source.large && row) {
    row.body = null;
    row.error = 'too-large';
  }
  if (row?.type === 'journal' && row.body !== null) row.body = journalSearchText(row.body);
  return { row, secrets: row ? secretText(source.text) : [],
    summary: row?.type === 'note' && row.kind !== 'note' && !source.invalid && !source.large
      ? firstSentence(file.body) : '',
    links: parseLinks(source.text, { frontmatter: file.error ? null : row?.data ?? file.data,
    frontmatterText: file.error ? source.text.slice(file.yamlStart, file.yamlEnd) : null }),
  entries: row?.type === 'journal' ? parseJournal(source.text, ctx.schema.entryTypes) : [] };
}

const sameStat = (a, b) => b && ['mtime_ms', 'ctime_ms', 'size', 'ino'].every((key) => a[key] === b[key]);

function collect(ctx, previous = new Map(), verify = false,
  { raw = true, previousRaw = new Map(), onBytes = undefined } = {}) {
  const skipped = [];
  const rawItems = [];
  const items = inventory(ctx, skipped, rawItems);
  const changes = [];
  for (const item of items) {
    if (item.size > MAX_SIZE && !item.ignored) {
      skipped.push({ path: item.path, reason: 'too-large' });
      warn(ctx, 'too-large');
    }
    const before = previous.get(item.path);
    if (!verify && sameStat(item, before)) continue;
    if (item.ignored && pathKey(item.path) !== pathKey(ctx.schema.catalog ?? '')) {
      changes.push({ item, hash: null, data: null });
      continue;
    }
    let source;
    try {
      source = readSource(ctx, item, onBytes);
    } catch (error) {
      // Removed or replaced since the inventory: the next refresh sees its new state.
      if (skipRead(ctx, item.path, error, skipped)) changes.push({ item, hash: null, data: null });
      continue;
    }
    const hash = source.hash ?? revision(source.text);
    if (before?.hash === hash && !source.invalid) {
      changes.push({ item, hash, data: undefined });
      continue;
    }
    let data;
    try {
      data = sourceData(ctx, item, source);
    } catch {
      // Untrusted content (cyclic YAML aliases and the like) must not stop every other file from being indexed.
      skipped.push({ path: item.path, reason: 'unreadable' });
      warn(ctx, 'unreadable');
      data = null;
    }
    changes.push({ item, hash, data });
  }
  return { items, changes, skipped, rawItems,
    rawChanges: raw ? collectRaw(ctx, rawItems, previousRaw, verify, skipped) : [] };
}

function removeSource(db, path) {
  db.prepare('DELETE FROM files WHERE path = ?').run(path);
  db.prepare('DELETE FROM secret_findings WHERE path = ?').run(path);
  db.prepare("DELETE FROM fts WHERE path = ? AND type IS NOT 'raw'").run(path);
  db.prepare('DELETE FROM links WHERE src_path = ?').run(path);
  db.prepare('DELETE FROM journal_entries WHERE path = ?').run(path);
}

function saveSource(db, ctx, item, hash, data) {
  if (data === undefined) {
    db.prepare('UPDATE files SET mtime_ms = ?, ctime_ms = ?, size = ?, ino = ? WHERE path = ?')
      .run(item.mtime_ms, item.ctime_ms, item.size, item.ino, item.path);
    return;
  }
  removeSource(db, item.path);
  if (pathKey(item.path) === pathKey(ctx.schema.catalog ?? '')) {
    db.exec('DELETE FROM catalog');
    const insert = db.prepare('INSERT INTO catalog VALUES (?, ?)');
    for (const link of data?.links ?? []) insert.run(nameKey(link.targetName), link.line);
  }
  if (!data?.row) return;
  const row = data.row;
  db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(row.path, row.type, row.kind, row.id, item.mtime_ms, item.ctime_ms, item.size, item.ino, hash,
      row.title, JSON.stringify(row.data), row.acceptance.done, row.acceptance.total, row.error,
      Number(row.untitled), row.conflicts.length ? JSON.stringify(row.conflicts) : null, Number(!!row.badEncoding), data.summary);
  if (!row.badEncoding) db.prepare('INSERT INTO fts VALUES (?, ?, ?, ?)').run(row.path, row.type, foldTr(row.title), foldTr(row.body ?? ''));
  if (data.secrets.length) {
    const insert = db.prepare('INSERT INTO secret_findings VALUES (?, ?, ?)');
    for (const { line, target } of data.secrets) insert.run(row.path, line, target);
  }
  const linkInsert = db.prepare('INSERT INTO links VALUES (?, ?, ?, ?, NULL, ?, ?, ?)');
  for (const link of data.links) linkInsert.run(row.path, link.field, link.expr, nameKey(link.targetName), 'unresolved', link.heading, link.line);
  const entryInsert = db.prepare('INSERT INTO journal_entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const date = row.data.date ?? basename(row.path, '.md');
  for (const entry of data.entries) entryInsert.run(row.path, String(date), entry.heading, entry.label,
    entry.type, entry.line, entry.text, JSON.stringify(entry.links), Number(entry.processed));
}

function saveRaw(db, collected) {
  const present = new Set(collected.rawItems.map((item) => item.path));
  const removeRaw = (path) => {
    db.prepare('DELETE FROM raw_docs WHERE path = ?').run(path);
    db.prepare("DELETE FROM fts WHERE path = ? AND type = 'raw'").run(path);
  };
  for (const { path } of db.prepare('SELECT path FROM raw_docs').all()) if (!present.has(path)) removeRaw(path);
  const insert = db.prepare('INSERT INTO raw_docs VALUES (?, ?, ?, ?, ?, ?, ?)');
  const text = db.prepare("INSERT INTO fts VALUES (?, 'raw', ?, ?)");
  for (const item of collected.rawChanges) {
    removeRaw(item.path);
    insert.run(item.path, item.mtime_ms, item.ctime_ms, item.size, item.ino, item.sha256, Number(item.text !== null));
    if (item.text !== null) text.run(item.path, foldTr(rawTitle(item.path)), foldTr(item.text));
  }
}

export function resolver(paths) {
  const names = new Map();
  const full = new Map();
  for (const path of paths) {
    /** @type {[Map<string, string[]>, string][]} */
    const entries = [[names, fileName(path)], [full, nameKey(path)]];
    for (const [map, key] of entries) {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(path);
    }
  }
  return (name) => {
    const key = nameKey(name);
    const candidates = (key.includes('/') ? full : names).get(key) ?? [];
    return { target_path: candidates.length === 1 ? candidates[0] : null,
      status: candidates.length === 1 ? 'resolved' : candidates.length ? 'ambiguous' : 'unresolved',
      ...(candidates.length > 1 ? { candidates: [...candidates].sort() } : {}) };
  };
}

function resolveLinks(db, affected, changedSources) {
  const resolveTarget = resolver(db.prepare('SELECT path FROM targets').all().map((item) => item.path));
  const update = db.prepare('UPDATE links SET target_path = ?, status = ? WHERE rowid = ?');
  const pending = new Map();
  for (const name of affected) {
    for (const link of db.prepare('SELECT rowid, target_name FROM links WHERE target_name = ?').all(name)) pending.set(link.rowid, link);
  }
  for (const path of changedSources) {
    for (const link of db.prepare('SELECT rowid, target_name FROM links WHERE src_path = ?').all(path)) pending.set(link.rowid, link);
  }
  for (const link of pending.values()) {
    const result = resolveTarget(link.target_name);
    update.run(result.target_path, result.status, link.rowid);
  }
}

// The stamp ties freshness to this cache's generation, so a cache rebuilt by another process is noticed.
const stamp = (ctx, db) => `${signature(ctx)}#${generation(db)}`;

function clearReadCache(ctx) {
  const state = readCache.get(ctx);
  if (!state) return;
  state.stamp = null;
  state.all = null;
  state.byType.clear();
  state.duplicates = null;
}

function invalidate(ctx) {
  fresh.delete(ctx);
  clearReadCache(ctx);
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value !== null && typeof value === 'object') {
    const copy = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__') {
        Object.defineProperty(copy, key, {
          value: cloneValue(item), enumerable: true, configurable: true, writable: true,
        });
      } else copy[key] = cloneValue(item);
    }
    return copy;
  }
  return value;
}

const cloneRow = (row) => ({ ...row, data: cloneValue(row.data), acceptance: { ...row.acceptance } });

function duplicatesOf(items) {
  const seen = new Set();
  const duplicates = new Set();
  for (const item of items) {
    if (item.id === null) continue;
    if (seen.has(item.id)) duplicates.add(item.id);
    else seen.add(item.id);
  }
  return duplicates;
}

/**
 * Reuse indexed row queries for the duration of one read operation on `ctx` while the cache stamp is unchanged.
 * Invalidated automatically if `refresh` or an index failure runs on `ctx`.
 * @template T
 * @param {*} ctx @param {() => T} fn
 * @returns {T}
 */
export function withReadCache(ctx, fn) {
  if (!ctx || typeof ctx !== 'object') return fn();
  let state = readCache.get(ctx);
  if (!state) {
    state = { depth: 0, stamp: null, all: null, byType: new Map(), duplicates: null };
    readCache.set(ctx, state);
  }
  state.depth++;
  const release = () => {
    if (--state.depth <= 0 && readCache.get(ctx) === state) readCache.delete(ctx);
  };
  try {
    const value = fn();
    if (value && typeof (/** @type {any} */ (value)).then === 'function') {
      return /** @type {T} */ (Promise.resolve(value).finally(release));
    }
    release();
    return value;
  } catch (error) {
    release();
    throw error;
  }
}

/** @param {*} ctx @param {{ verify?: boolean, onBytes?: (path: string, bytes: Buffer) => void }} [options] */
export function refresh(ctx, { verify = false, onBytes } = {}) {
  let index;
  invalidate(ctx);
  try {
    index = openIndex(ctx);
    const db = index.db;
    // Walking and reading files happens outside the write lock; only applying the result holds it.
    const previous = new Map(db.prepare('SELECT * FROM targets').all().map((item) => [item.path, item]));
    const previousRaw = new Map(db.prepare('SELECT * FROM raw_docs').all().map((item) => [item.path, item]));
    const collected = collect(ctx, previous, verify, { previousRaw, onBytes });
    const result = transaction(db, () => {
      const current = new Set(db.prepare('SELECT path FROM targets').all().map((item) => item.path));
      const result = { ...emptyResult(), skipped: collected.skipped };
      const existing = new Set(db.prepare('SELECT path FROM files').all().map((row) => row.path));
      const present = new Set(collected.items.map((item) => item.path));
      const affected = new Set();
      const changedSources = new Set();
      function affect(path) { affected.add(fileName(path)); affected.add(nameKey(path)); }
      for (const path of current) {
        if (present.has(path)) continue;
        removeSource(db, path);
        db.prepare('DELETE FROM targets WHERE path = ?').run(path);
        if (pathKey(path) === pathKey(ctx.schema.catalog ?? '')) db.exec('DELETE FROM catalog');
        if (existing.has(path)) result.removed++;
        affect(path);
      }
      const targetInsert = db.prepare('INSERT OR REPLACE INTO targets VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const { item, hash, data } of collected.changes) {
        targetInsert.run(item.path, item.name, item.mtime_ms, item.ctime_ms, item.size, item.ino, hash);
        if (!current.has(item.path)) affect(item.path);
        saveSource(db, ctx, item, hash, data);
        if (data !== undefined) {
          changedSources.add(item.path);
          if (data?.row) result[existing.has(item.path) ? 'updated' : 'added']++;
          else if (existing.has(item.path)) result.removed++;
        }
      }
      resolveLinks(db, affected, changedSources);
      saveRaw(db, collected);
      fresh.set(ctx, stamp(ctx, db));
      return result;
    });
    return result;
  } catch (error) {
    invalidate(ctx);
    if (!unavailable(error)) throw error;
    warn(ctx);
    return emptyResult();
  } finally {
    index?.close();
  }
}

// A healthy watcher can lend its last successful refresh to a new read context. ensureFresh still checks generation.
export function reuseFresh(ctx, source) {
  if (ctx.root === source.root && signature(ctx) === signature(source) && fresh.has(source) && ensureFresh(source)) {
    fresh.set(ctx, fresh.get(source));
  }
}

export function ensureFresh(ctx) {
  if (readOnlySnapshots.has(ctx)) return true;
  let index;
  try {
    index = openIndex(ctx);
    if (fresh.get(ctx) === stamp(ctx, index.db)) return true;
  } catch (error) {
    if (!unavailable(error)) throw error;
    warn(ctx);
    return false;
  } finally {
    index?.close();
  }
  refresh(ctx);
  return fresh.has(ctx);
}

// Hooks deliberately refresh metadata too: other processes may have changed link targets.
export function indexPath(ctx, path) {
  try { refresh(ctx); } catch { invalidate(ctx); warn(ctx); }
}

export function dropPath(ctx, path) {
  try { refresh(ctx); } catch { invalidate(ctx); warn(ctx); }
}

function rowFrom(ctx, item) {
  const data = JSON.parse(item.data_json);
  const badKind = item.type === 'note' && item.kind === 'note' ? unknownKind(ctx.schema, data) : undefined;
  return { path: item.path, type: item.type, kind: item.kind, id: item.id, ref: entityRef(item),
    title: item.title, data, body: null, revision: item.hash, acceptance: { done: item.acc_done, total: item.acc_total }, error: item.error,
    ...(item.bad_encoding ? { badEncoding: true } : {}),
    ...(badKind === undefined ? {} : { unknownKind: badKind }) };
}

function snapshot(ctx, { raw = false } = {}) {
  const collected = collect(ctx, new Map(), false, { raw });
  const resolveTarget = resolver(collected.items.map((item) => item.path));
  const result = { rows: [], links: [], entries: [], secrets: [],
    raw: collected.rawChanges.filter((item) => item.text !== null).map((item) => ({ path: item.path, title: rawTitle(item.path), body: item.text })) };
  for (const { item, hash, data } of collected.changes) {
    if (!data?.row) continue;
    result.rows.push({ ...data.row, revision: hash });
    for (const match of data.secrets) result.secrets.push({ path: item.path, ...match });
    result.links.push(...data.links.map((link) => ({ ...link, src_path: item.path, ...resolveTarget(link.targetName) })));
    result.entries.push(...data.entries.map((entry) => ({ ...entry, path: item.path,
      date: String(data.row.data.date ?? basename(item.path, '.md')) })));
  }
  return result;
}

// Share one filesystem scan across the context pack's queries without opening the on-disk index.
/** @template T @param {*} ctx @param {() => T} fn @returns {T} */
export function withReadOnlySnapshot(ctx, fn) {
  if (readOnlySnapshots.has(ctx)) return fn();
  readOnlySnapshots.set(ctx, snapshot(ctx));
  try { return fn(); } finally { readOnlySnapshots.delete(ctx); }
}

function openFreshIndex(ctx) {
  let index;
  try {
    index = openIndex(ctx);
    if (fresh.get(ctx) === stamp(ctx, index.db)) return index;
    index.close();
    index = undefined;
    refresh(ctx);
    if (!fresh.has(ctx)) return null;
    index = openIndex(ctx);
    if (fresh.get(ctx) === stamp(ctx, index.db)) return index;
    // Another process may have rebuilt the cache since refresh.
    index.close();
    index = undefined;
    refresh(ctx);
    if (!fresh.has(ctx)) return null;
    return openIndex(ctx);
  } catch (error) {
    index?.close();
    throw error;
  }
}

function query(ctx, indexed, fallback, snapshotOptions) {
  const readOnly = readOnlySnapshots.get(ctx);
  if (readOnly) return fallback(snapshotOptions?.raw ? snapshot(ctx, snapshotOptions) : readOnly);
  let index;
  try {
    index = openFreshIndex(ctx);
    if (index) return indexed(index.db);
  } catch (error) {
    invalidate(ctx);
    if (!unavailable(error)) throw error;
    warn(ctx);
  } finally {
    index?.close();
  }
  return fallback(snapshot(ctx, snapshotOptions));
}

// Strict access for commands that must not fall back to scanning files (`wiki lint`, `wiki index`): the cache is
// refreshed first, and an unusable cache is an error instead of a warning.
export function withIndex(ctx, fn) {
  const unusable = () => new CairnError('index_unavailable', 'The index cache is unavailable.');
  let index;
  try {
    index = openFreshIndex(ctx);
    if (!index) throw unusable();
    return fn(index.db);
  } catch (error) {
    invalidate(ctx);
    if (error instanceof CairnError) throw error;
    if (!unavailable(error)) throw error;
    warn(ctx);
    throw unusable();
  } finally {
    index?.close();
  }
}

export const indexedSecrets = (db) => db.prepare(
  'SELECT path, line, target FROM secret_findings ORDER BY path, line, target',
).all().map(({ path, line, target }) => ({ path: String(path), line: Number(line), target: String(target) }));

export function secretFindings(ctx) {
  return query(ctx, indexedSecrets, (snap) => snap.secrets);
}

export function findById(ctx, id) {
  return query(ctx, (db) => db.prepare('SELECT path FROM files WHERE id = ? ORDER BY path').all(id).map((row) => row.path),
    (data) => data.rows.filter((row) => row.id === id).map((row) => row.path).sort());
}

// Count matches across all file types before accepting a unique id of the requested type.
export function uniqueIdsOfType(ctx, ids, type) {
  if (!ids.size) return new Set();
  const marks = [...ids].map(() => '?').join(', ');
  return query(ctx, (db) => {
    const sql = `SELECT id FROM files WHERE id IN (${marks}) GROUP BY id HAVING count(*) = 1 AND min(type) = ?`;
    return new Set(db.prepare(sql).all(...ids, type).map((row) => row.id));
  }, (data) => {
    const rows = data.rows.filter((row) => ids.has(row.id));
    const duplicates = duplicatesOf(rows);
    return new Set(rows.filter((row) => row.type === type && !duplicates.has(row.id)).map((row) => row.id));
  });
}

/** @param {*} ctx @param {{ byteSafe?: boolean }} [options] */
export function targetRevisions(ctx, { byteSafe = false } = {}) {
  // Raw Markdown is ignored as a page, but raw indexing already caches its byte hash.
  const sql = byteSafe
    ? `SELECT t.path, CASE WHEN r.sha256 IS NOT NULL THEN substr(r.sha256, 1, 16)
         WHEN f.path IS NULL OR f.bad_encoding = 1 THEN NULL ELSE t.hash END AS hash
       FROM targets t LEFT JOIN files f ON f.path = t.path LEFT JOIN raw_docs r ON r.path = t.path ORDER BY t.path`
    : 'SELECT path, hash FROM targets ORDER BY path';
  return withIndex(ctx, (db) => new Map(db.prepare(sql).all()
    .map(({ path, hash }) => [path, hash])));
}

function cachedRows(ctx, type, kind, needDuplicates) {
  const cache = readCache.get(ctx);
  if (!cache || cache.stamp === null || cache.stamp !== fresh.get(ctx)) return null;
  const filter = (items) => {
    const out = [];
    for (const row of items) {
      if ((type === undefined || row.type === type) && (kind === undefined || row.kind === kind)) {
        out.push(cloneRow(row));
      }
    }
    return out;
  };
  if (cache.all !== null) {
    return needDuplicates ? { rows: filter(cache.all), duplicates: new Set(cache.duplicates) } : filter(cache.all);
  }
  if (type !== undefined && cache.byType.has(type) && (!needDuplicates || cache.duplicates !== null)) {
    const items = filter(cache.byType.get(type));
    return needDuplicates ? { rows: items, duplicates: new Set(cache.duplicates) } : items;
  }
  return null;
}

function storeReadCache(ctx, type, loaded, duplicates) {
  const cache = readCache.get(ctx);
  const current = fresh.get(ctx);
  if (!cache || !current) return;
  if (cache.stamp !== current) {
    clearReadCache(ctx);
    cache.stamp = current;
  }
  if (type === undefined) {
    cache.all = loaded;
    cache.duplicates = duplicates ?? duplicatesOf(loaded);
  } else {
    cache.byType.set(type, loaded);
    if (duplicates) cache.duplicates = duplicates;
  }
}

/** @param {*} ctx @param {string} [type] @param {{ kind?: string }} [filters] */
export function rows(ctx, type, { kind } = {}) {
  const hit = cachedRows(ctx, type, kind, false);
  if (hit) return hit;
  const matches = (row) => (type === undefined || row.type === type) && (kind === undefined || row.kind === kind);
  // Filtering by type in SQL spares parsing every other row; `matches` still applies the kind.
  const select = (db) => (type === undefined ? db.prepare('SELECT * FROM files ORDER BY path').all()
    : db.prepare('SELECT * FROM files WHERE type = ? ORDER BY path').all(type));
  return query(ctx, (db) => {
    const loaded = select(db).map((row) => rowFrom(ctx, row));
    if (readCache.has(ctx)) {
      storeReadCache(ctx, type, loaded, null);
      return loaded.filter(matches).map(cloneRow);
    }
    return loaded.filter(matches);
  }, (data) => data.rows.filter(matches).map((row) => ({ ...row, body: null })));
}

/**
 * Like `rows`, plus the set of ids shared by more than one indexed page across all types, read from one snapshot.
 * @param {*} ctx @param {string} [type] @param {{ kind?: string }} [filters]
 */
export function rowsWithDuplicates(ctx, type, { kind } = {}) {
  const hit = cachedRows(ctx, type, kind, true);
  if (hit) return hit;
  const matches = (row) => (type === undefined || row.type === type) && (kind === undefined || row.kind === kind);
  return query(ctx, (db) => {
    const loaded = (type === undefined ? db.prepare('SELECT * FROM files ORDER BY path').all()
      : db.prepare('SELECT * FROM files WHERE type = ? ORDER BY path').all(type)).map((row) => rowFrom(ctx, row));
    const duplicates = type === undefined ? duplicatesOf(loaded)
      : new Set(db.prepare('SELECT id FROM files WHERE id IS NOT NULL GROUP BY id HAVING count(*) > 1').all()
        .map((row) => row.id));
    if (readCache.has(ctx)) {
      storeReadCache(ctx, type, loaded, duplicates);
      return { rows: loaded.filter(matches).map(cloneRow), duplicates: new Set(duplicates) };
    }
    return { rows: loaded.filter(matches), duplicates };
  }, (data) => ({
    rows: data.rows.filter(matches).map((row) => ({ ...row, body: null })),
    duplicates: duplicatesOf(data.rows),
  }));
}

/**
 * The rows of the given paths only (same shape as `rows`), without scanning the whole table.
 * @param {*} ctx @param {string[]} paths
 */
export function rowsByPath(ctx, paths) {
  const wanted = [...new Set(paths)];
  if (!wanted.length) return [];
  const marks = wanted.map(() => '?').join(', ');
  return query(ctx, (db) => db.prepare(`SELECT * FROM files WHERE path IN (${marks}) ORDER BY path`).all(...wanted)
    .map((row) => rowFrom(ctx, row)),
  (data) => data.rows.filter((row) => wanted.includes(row.path)).map((row) => ({ ...row, body: null })));
}

export function backlinks(ctx, path) {
  return query(ctx, (db) => db.prepare(`SELECT DISTINCT src_path, line, field FROM links
    WHERE target_path = ? AND EXISTS (SELECT 1 FROM files WHERE path = ?) ORDER BY src_path, line`).all(path, path).map((row) => ({ ...row })),
  (data) => data.rows.some((row) => row.path === path) ? data.links.filter((link) => link.target_path === path)
    .filter((link, at, links) => links.findIndex((other) => other.src_path === link.src_path && other.line === link.line && other.field === link.field) === at)
    .map(({ src_path, line, field }) => ({ src_path, line, field })) : []);
}

// FTS is only a candidate filter; callers verify literal phrases against the original visible lines.
export function mentionCandidates(ctx, path, names) {
  const phrases = names.map(foldTr).filter((name) => name.trim());
  if (!phrases.length) return [];
  const match = phrases.map((name) => `"${name.replace(/"/gu, '""')}"`).join(' OR ');
  // Punctuation-only names have no FTS tokens, so they need every otherwise eligible page.
  const all = phrases.some((name) => !/[\p{L}\p{N}]/u.test(name));
  // unicode61 includes private-use characters in tokens; our word boundary only includes letters/numbers.
  const privateUse = '*[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]*';
  return query(ctx, (db) => db.prepare(`SELECT files.path, files.type, files.title FROM files
    WHERE files.path != ? AND files.bad_encoding = 0 AND files.error IS NOT 'too-large'
      AND NOT EXISTS (SELECT 1 FROM links WHERE src_path = files.path AND target_path = ?)
      ${all ? '' : `AND files.path IN (SELECT path FROM fts WHERE fts MATCH ? AND type IS NOT 'raw'
        UNION SELECT path FROM fts WHERE body GLOB ? AND type IS NOT 'raw')`}
    ORDER BY files.path`).all(...(all ? [path, path] : [path, path, match, privateUse])).map((row) => ({ ...row })),
  (data) => {
    const linked = new Set(data.links.filter((link) => link.target_path === path).map((link) => link.src_path));
    return data.rows.filter((row) => row.path !== path && !row.badEncoding && row.error !== 'too-large' && !linked.has(row.path))
      .map(({ path, type, title }) => ({ path, type, title }));
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function outlinks(ctx, path) {
  return query(ctx, (db) => {
    const resolveTarget = resolver(db.prepare('SELECT path FROM targets').all().map((item) => item.path));
    return db.prepare('SELECT * FROM links WHERE src_path = ? ORDER BY line, rowid').all(path).map((link) => ({
      field: link.field, expr: link.expr, targetName: linkTarget(link.expr).targetName, heading: link.heading, line: link.line,
      ...resolveTarget(link.target_name),
    }));
  }, (data) => data.links.filter((link) => link.src_path === path).map(({ src_path, ...link }) => link));
}

// Journal links already resolved by the index or the filesystem snapshot, grouped by source path and target name.
export function journalNoteTargets(ctx) {
  const groupBySource = (links) => {
    const bySource = new Map();
    for (const { src_path, expr, target_path, title } of links) {
      if (!bySource.has(src_path)) bySource.set(src_path, new Map());
      bySource.get(src_path).set(linkTarget(expr).targetName, { path: target_path, title });
    }
    return bySource;
  };
  return query(ctx, (db) => groupBySource(db.prepare(`SELECT link.src_path, link.expr, link.target_path, note.title
    FROM files AS source JOIN links AS link ON link.src_path = source.path
    JOIN files AS note ON note.path = link.target_path AND note.type = 'note'
    WHERE source.type = 'journal'`).all()), (data) => {
    const journals = new Set(data.entries.map((entry) => entry.path));
    const titles = new Map(data.rows.filter((row) => row.type === 'note').map((row) => [row.path, row.title]));
    return groupBySource(data.links.filter((link) => journals.has(link.src_path) && titles.has(link.target_path))
      .map((link) => ({ ...link, title: titles.get(link.target_path) })));
  });
}

export function hasJournalEntries(ctx) {
  return query(ctx, (db) => !!db.prepare('SELECT 1 FROM journal_entries LIMIT 1').get(),
    (data) => data.entries.length > 0);
}

/** @param {*} ctx @param {{ type?: string, unprocessed?: boolean, since?: string }} [filters] */
export function journalEntries(ctx, { type, unprocessed = false, since } = {}) {
  const matches = (entry) => (type === undefined || entry.type === type)
    && (!unprocessed || (['discovery', 'pitfall', 'lesson'].includes(entry.type) && !entry.processed))
    && (since === undefined || entry.date >= since);
  return query(ctx, (db) => db.prepare('SELECT * FROM journal_entries ORDER BY date, path, line').all().map((entry) => {
    const { links_json, processed, ...rest } = entry;
    return { ...rest, links: JSON.parse(links_json), processed: !!processed };
  }).filter(matches), (data) => data.entries.filter(matches).sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path) || a.line - b.line));
}

export const SEARCH_TYPES = Object.freeze(['project', 'card', 'note', 'research', 'journal', 'raw']);

const searchTerms = (q) => [...new Set(foldTr(q).match(/[\p{L}\p{N}]+/gu) ?? [])];
// The fallback scan's rule, the same as the FTS query's: each term matches a word that starts with it (see `ftsTerm`),
// or only a whole word when `prefix` is false.
const searchMatch = (terms, any, prefix = true) => (title, body) => {
  const words = new Set(foldTr(`${title}\n${body ?? ''}`).match(/[\p{L}\p{N}]+/gu));
  const has = prefix ? (term) => hasTerm(words, term) : (term) => words.has(term);
  return any ? terms.some(has) : terms.every(has);
};

function validSearchIds(db, enabled) {
  if (!enabled) return '';
  db.function('search_id', { deterministic: true }, normalizeId);
  // Detail lookup normalizes the selector, then compares it with the stored id exactly.
  return ' AND files.id = search_id(files.id)';
}

const validSearchId = (id) => id !== null && normalizeId(id) === id;

/**
 * Bounded page count without ranking, snippets or body reads from the index. `validIdsOnly` matches the detail
 * route's id validation, just as in `search`; note keys need no such restriction.
 * @param {*} ctx @param {string} q
 * @param {{ type?: string, limit?: number, validIdsOnly?: boolean }} [options]
 */
export function searchCount(ctx, q, { type, limit = 1001, validIdsOnly = false } = {}) {
  const terms = searchTerms(q);
  if (!terms.length) return 0;
  limit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 1001;
  if (!limit) return 0;
  const match = terms.map(ftsTerm).join(' AND ');
  const hit = searchMatch(terms, false);
  return query(ctx, (db) => Number(db.prepare(`SELECT count(*) AS total FROM (
    SELECT 1 FROM fts JOIN files ON files.path = fts.path
    WHERE fts MATCH ? AND fts.type IS NOT 'raw' AND (? IS NULL OR files.type = ?)${validSearchIds(db, validIdsOnly)}
    LIMIT ?)`).get(match, type ?? null, type ?? null, limit).total), (data) => {
    let count = 0;
    for (const row of data.rows) {
      if (!row.badEncoding && (type == null || row.type === type) && (!validIdsOnly || validSearchId(row.id))
        && hit(row.title, row.body)) {
        if (++count === limit) break;
      }
    }
    return count;
  });
}

/**
 * Full-text search. Pages by default (optionally one `type`); `type: 'raw'` searches raw sources instead (wiki spec §5),
 * which are never pages. All terms must match, or any term with `any` (ranked by relevance). Each term matches the
 * start of a word; `prefix: false` matches whole words only.
 * With `mark` ([open, close]) the FTS snippet wraps hits in those strings and each result gets `marked: true`;
 * the fallback scan cannot mark hits and returns `marked: false`. Without `mark` the result shape is unchanged.
 * `validIdsOnly` filters pages by the detail route's normalized-id lookup before the limit and normalizes refs.
 * @param {*} ctx @param {string} q
 * @param {{ type?: string, limit?: number, any?: boolean, prefix?: boolean, mark?: [string, string],
 *   validIdsOnly?: boolean }} [options]
 */
export function search(ctx, q, { type, limit = 20, any = false, prefix = true, mark, validIdsOnly = false } = {}) {
  const terms = searchTerms(q);
  if (!terms.length) return [];
  limit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 20;
  const match = terms.map(prefix ? ftsTerm : (term) => `"${term}"`).join(any ? ' OR ' : ' AND ');
  const hit = searchMatch(terms, any, prefix);
  const [open, close] = mark ?? ['', ''];
  const flag = (marked) => mark ? { marked } : {};
  if (type === 'raw') {
    return query(ctx, (db) => db.prepare(`SELECT path, title, snippet(fts, 3, ?, ?, '…', 24) AS snippet
      FROM fts WHERE fts MATCH ? AND type = 'raw' ORDER BY rank, path LIMIT ?`).all(open, close, match, limit)
      .map((row) => ({ path: row.path, type: 'raw', id: null, ref: null, title: rawTitle(row.path),
        snippet: row.snippet, ...flag(true) })),
    (data) => data.raw.filter((row) => hit(row.title, row.body)).slice(0, limit)
      .map(({ path, title, body }) => ({ path, type: 'raw', id: null, ref: null, title,
        snippet: foldTr(body).slice(0, 160), ...flag(false) })),
    { raw: true });
  }
  return query(ctx, (db) => db.prepare(`SELECT files.path, files.type, files.id, files.title,
      snippet(fts, 3, ?, ?, '…', 24) AS snippet
    FROM fts JOIN files ON files.path = fts.path
    WHERE fts MATCH ? AND fts.type IS NOT 'raw' AND (? IS NULL OR files.type = ?)${validSearchIds(db, validIdsOnly)}
    ORDER BY rank, files.path LIMIT ?`).all(open, close, match, type ?? null, type ?? null, limit)
    .map((row) => ({ ...row, ref: validIdsOnly ? normalizeId(row.id) : entityRef(row), ...flag(true) })),
  (data) => data.rows.filter((row) => !row.badEncoding && (type == null || row.type === type)
    && (!validIdsOnly || validSearchId(row.id)) && hit(row.title, row.body))
    .slice(0, limit).map(({ path, type, id, ref, title, body }) => ({ path, type, id,
      ref: validIdsOnly ? normalizeId(id) : ref, title, snippet: foldTr(body ?? '').slice(0, 160), ...flag(false) })));
}
