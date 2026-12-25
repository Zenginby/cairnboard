import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as fs from '../core/fsx.mjs';
import { tempDir } from './support/env.mjs';
import { PRESETS } from '../core/presets.mjs';
import {
  openIndex, refresh, rows, rowsWithDuplicates, withReadCache, search, searchBody, searchCount, findById, backlinks,
  outlinks, journalEntries, indexPath, dropPath,
} from '../core/index.mjs';

function setup(t, preset = 'default') {
  const root = tempDir(t);
  return { root, schema: structuredClone(PRESETS[preset]), warnings: [], indexPath: join(root, '.cairn/index.db'), indexTimeoutMs: 10 };
}

function put(ctx, path, text) {
  fs.mkdirSync(dirname(join(ctx.root, path)), { recursive: true });
  fs.writeFileSync(join(ctx.root, path), text);
}

function query(ctx, sql) {
  const index = openIndex(ctx);
  try { return index.db.prepare(sql).all(); } finally { index.close(); }
}

test('the writable index disables SQLite flushes only in fast test mode', (t) => {
  const ctx = setup(t);
  const skipped = process.env.CAIRN_TEST_NO_FSYNC === '1';
  assert.equal(fs.testFsyncSkipped(), skipped);
  assert.equal(query(ctx, 'PRAGMA synchronous')[0].synchronous === 0, skipped);
  fs.__setTestFsync(false);
  t.after(() => fs.__setTestFsync());
  assert.notEqual(query(ctx, 'PRAGMA synchronous')[0].synchronous, 0);
});

test('refresh caches metadata, detects ctime edits and removals, and searches Turkish words safely', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '---\nid: n-acme12\n---\n# IŞIK\nşapka');
  put(ctx, 'notes/b.md', '---\nid: n-acme12\n---\nOther');
  const path = join(ctx.root, 'notes/a.md');
  fs.utimesSync(path, 1, 1);
  assert.equal(refresh(ctx).added, 2);
  let reads = 0;
  fs.__setFsHooks({ afterCheck: (path) => { if (path.endsWith('.md')) reads++; } });
  t.after(() => fs.__setFsHooks());
  assert.deepEqual(refresh(ctx), { added: 0, updated: 0, removed: 0, skipped: [] });
  assert.equal(reads, 0);
  assert.equal(search(ctx, 'ISIK sapka')[0].path, 'notes/a.md');
  assert.deepEqual(search(ctx, '" OR *'), []);
  assert.deepEqual(findById(ctx, 'n-acme12'), ['notes/a.md', 'notes/b.md']);
  const before = fs.statSync(path);
  put(ctx, 'notes/a.md', '---\nid: n-acme12\n---\n# IŞIK\nkalemi');
  fs.utimesSync(path, before.atime, before.mtime);
  assert.equal(fs.statSync(path).size, before.size);
  assert.equal(fs.statSync(path).mtimeMs, before.mtimeMs);
  assert.notEqual(fs.statSync(path).ctimeMs, before.ctimeMs);
  assert.equal(refresh(ctx).updated, 1);
  assert.equal(search(ctx, 'kalemi').length, 1);
  fs.unlinkSync(join(ctx.root, 'notes/b.md'));
  assert.equal(refresh(ctx).removed, 1);
  assert.deepEqual(findById(ctx, 'n-acme12'), ['notes/a.md']);
  assert.equal(rows(ctx, 'note')[0].body, null);
  // Windows has no POSIX permission bits.
  if (process.platform !== 'win32') assert.equal(fs.statSync(dirname(ctx.indexPath)).mode & 0o777, 0o700);
});

test('link targets change without rereading source pages, with ambiguity and exact names', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'a.md', '[[b]] [[Sistem 1]] [[CLAUDE]] [[wiki/kavramlar/b.md#Part]]');
  put(ctx, 'CLAUDE.md', 'ignored');
  put(ctx, 'wiki/kavramlar/sistem-1.md', '# Concept');
  refresh(ctx);
  assert.deepEqual(outlinks(ctx, 'a.md').map((link) => link.status), ['unresolved', 'unresolved', 'resolved', 'unresolved']);
  let sourceReads = 0;
  fs.__setFsHooks({ afterCheck: (path) => { if (path === join(ctx.root, 'a.md')) sourceReads++; } });
  t.after(() => fs.__setFsHooks());
  put(ctx, 'wiki/kavramlar/b.md', '# B');
  refresh(ctx);
  assert.equal(sourceReads, 0);
  assert.equal(outlinks(ctx, 'a.md')[0].target_path, 'wiki/kavramlar/b.md');
  assert.deepEqual(backlinks(ctx, 'wiki/kavramlar/b.md'), [{ src_path: 'a.md', line: 1, field: null }]);
  assert.deepEqual(backlinks(ctx, 'CLAUDE.md'), []);
  put(ctx, 'b.md', '# B');
  indexPath(ctx, 'b.md');
  const ambiguous = outlinks(ctx, 'a.md')[0];
  assert.equal(ambiguous.status, 'ambiguous');
  assert.deepEqual(ambiguous.candidates, ['b.md', 'wiki/kavramlar/b.md']);
  fs.unlinkSync(join(ctx.root, 'b.md'));
  dropPath(ctx, 'b.md');
  assert.equal(outlinks(ctx, 'a.md')[0].status, 'resolved');
});

test('catalog, canonical frontmatter links and journal entries are indexed', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'index.md', '[[wiki/kavramlar/a]]');
  put(ctx, 'wiki/kavramlar/a.md', '---\nkaynaklar: ["[[b]]"]\n---\n# A');
  put(ctx, 'b.md', '# B');
  put(ctx, 'wiki/gunluk-loglar/2026-11-01.md', '---\ndate: 2026-11-01\n---\n## Work · acme\n- **Ders:** Learn\n- Tuzak: Trap → [[b]]');
  refresh(ctx);
  assert.equal(rows(ctx).some((row) => row.path === 'index.md'), false);
  assert.equal(outlinks(ctx, 'wiki/kavramlar/a.md')[0].field, 'sources');
  assert.deepEqual(query(ctx, 'SELECT target_name, line FROM catalog').map((row) => ({ ...row })), [{ target_name: 'wiki/kavramlar/a', line: 1 }]);
  assert.equal(journalEntries(ctx, { unprocessed: true }).length, 1);
  assert.equal(journalEntries(ctx, { type: 'pitfall', since: '2026-11-01' })[0].processed, true);
  assert.deepEqual(journalEntries(ctx, { since: '2026-11-02' }), []);
  assert.equal(rows(ctx, 'note', { kind: 'concept' }).length, 1);
});

test('journal time comments stay out of search and indexed items', (t) => {
  const ctx = setup(t);
  const path = 'journal/2026-11-01.md';
  const kept = '## Other\n\n<!-- cairn:time 2026-11-01T12:34:00Z --> kept text <!-- end -->\n';
  put(ctx, 'journal/2026-11-02.md', kept);
  put(ctx, path, '## Work\n<!-- cairn:time 2026-11-01T12:34:00Z -->\n- Checkpoint\n');
  refresh(ctx);
  assert.doesNotMatch(search(ctx, 'Checkpoint', { type: 'journal' })[0].snippet, /cairn:time/u);
  assert.deepEqual(search(ctx, '34', { type: 'journal' }).map((hit) => hit.path), ['journal/2026-11-02.md']);
  assert.equal(searchBody(ctx, path), '## Work\n\n- Checkpoint\n');
  assert.equal(searchBody(ctx, 'journal/2026-11-02.md'), kept);
  assert.deepEqual(journalEntries(ctx).map(({ line, text }) => [line, text]), [[3, 'Checkpoint']]);
});

test('corruption, schema version and schema fingerprint rebuild the cache', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  fs.mkdirSync(dirname(ctx.indexPath));
  fs.writeFileSync(ctx.indexPath, 'broken database');
  assert.equal(refresh(ctx).added, 1);
  let index = openIndex(ctx);
  index.db.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
  index.close();
  assert.equal(refresh(ctx).added, 1);
  ctx.schema.ignore.push('notes/a.md');
  assert.equal(refresh(ctx).added, 0);
  assert.deepEqual(rows(ctx), []);
  index = openIndex(ctx);
  assert.equal(index.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '11');
  index.close();
});

test('version 8 caches reclassify unchanged loose Markdown before the next read', (t) => {
  const ctx = setup(t);
  put(ctx, 'Other/deep.md', '# Lantern');
  refresh(ctx);
  const index = openIndex(ctx);
  // Model the old cache: the path is a link target but has no entity or search row.
  index.db.exec("DELETE FROM files; DELETE FROM fts; UPDATE meta SET value = '8' WHERE key = 'schema_version'");
  index.close();
  const fresh = { ...ctx, warnings: [] };
  assert.equal(rows(fresh, 'note')[0].path, 'Other/deep.md');
  assert.equal(search(fresh, 'Lantern')[0].ref, rows(fresh, 'note')[0].ref);
});

test('version 9 caches normalize ids and recover note keys without file changes', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/external.md', '---\nid: zettel-42\n---\n# External');
  put(ctx, 'notes/upper.md', '---\nid: N-ABC123\n---\n# Upper');
  refresh(ctx);
  const index = openIndex(ctx);
  index.db.exec("UPDATE files SET id = 'zettel-42' WHERE path = 'notes/external.md';"
    + "UPDATE files SET id = 'N-ABC123' WHERE path = 'notes/upper.md';"
    + "UPDATE meta SET value = '9' WHERE key = 'schema_version'");
  index.close();
  // Reuse the already-fresh context too: the schema reset must invalidate its old stamp.
  const [external, upper] = rows(ctx, 'note');
  assert.equal(external.id, null);
  assert.equal(external.data.id, 'zettel-42');
  assert.match(external.ref, /^n-[0-9a-f]{16}$/u);
  assert.equal(search(ctx, 'External')[0].ref, external.ref);
  assert.equal(upper.id, 'n-abc123');
  assert.deepEqual(findById(ctx, 'n-abc123'), ['notes/upper.md']);
  assert.deepEqual(findById(ctx, 'zettel-42'), []);
});

test('busy databases fall back to source files and cache hooks never break writes', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# Old\n[[b]]');
  refresh(ctx);
  const ref = rows(ctx)[0].ref;
  const before = fs.statSync(ctx.indexPath).ino;
  const blocker = new DatabaseSync(ctx.indexPath);
  // Windows cannot delete an open database, and temp folders are removed by an earlier hook.
  t.after(() => { if (blocker.isOpen) blocker.close(); });
  blocker.exec('BEGIN IMMEDIATE');
  put(ctx, 'notes/a.md', '# New\nışık');
  const fresh = { ...ctx, warnings: [] };
  assert.equal(rows(fresh)[0].title, 'New');
  assert.equal(rows(fresh)[0].ref, ref);
  assert.equal(search(fresh, 'ISIK').length, 1);
  assert.equal(search(fresh, 'ISIK')[0].ref, ref);
  assert.doesNotThrow(() => indexPath(fresh, 'notes/a.md'));
  assert.doesNotThrow(() => dropPath(fresh, 'notes/a.md'));
  assert.ok(fresh.warnings.includes('index_unavailable'));
  assert.equal(fs.statSync(ctx.indexPath).ino, before);
  blocker.exec('ROLLBACK');
  assert.equal(refresh(fresh).updated, 1);
  blocker.close();
});

test('non-Markdown, symlinks and oversized Markdown are handled conservatively', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.png', 'image');
  put(ctx, 'notes/huge.md', `---\ntitle: Huge\n---\n${'x'.repeat(6 * 1024 * 1024)}`);
  fs.symlinkSync(join(ctx.root, 'notes/huge.md'), join(ctx.root, 'notes/link.md'));
  const result = refresh(ctx);
  assert.deepEqual(result.skipped.map(({ path, reason }) => [path, reason]).sort(), [
    ['notes/a.png', 'not-markdown'], ['notes/huge.md', 'too-large'], ['notes/link.md', 'symlink'],
  ]);
  assert.equal(rows(ctx)[0].title, 'Huge');
  assert.equal(rows(ctx)[0].body, null);
  assert.deepEqual(search(ctx, 'xxxx'), []);
});

test('a POSIX file name with backslashes cannot alias a hidden file', { skip: process.platform === 'win32' }, (t) => {
  const ctx = setup(t);
  put(ctx, 'archive/.cairn/snapshot.md', 'SECRET');
  fs.writeFileSync(join(ctx.root, 'archive\\.cairn\\snapshot.md'), '');
  const result = refresh(ctx);
  assert.deepEqual(result.skipped.map(({ reason }) => reason), ['unsafe-path']);
  assert.deepEqual(rows(ctx).map((row) => row.path), []);
  assert.deepEqual(search(ctx, 'secret'), []);
});

test('verify hashes every source, keeps unchanged rows and clears removed source records', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'a.md', '[[b]]');
  put(ctx, 'b.md', '# B');
  put(ctx, 'index.md', '[[a]]');
  put(ctx, 'wiki/gunluk-loglar/2026-11-01.md', '## Work\n- Lesson: Learn [[b]]');
  refresh(ctx);
  let reads = 0;
  fs.__setFsHooks({ afterCheck: (path) => { if (path.endsWith('.md')) reads++; } });
  t.after(() => fs.__setFsHooks());
  assert.deepEqual(refresh(ctx, { verify: true }), { added: 0, updated: 0, removed: 0, skipped: [] });
  assert.equal(reads, 4);
  fs.unlinkSync(join(ctx.root, 'a.md'));
  fs.unlinkSync(join(ctx.root, 'index.md'));
  fs.unlinkSync(join(ctx.root, 'wiki/gunluk-loglar/2026-11-01.md'));
  assert.equal(refresh(ctx).removed, 2);
  assert.deepEqual(outlinks(ctx, 'a.md'), []);
  assert.deepEqual(backlinks(ctx, 'b.md'), []);
  assert.deepEqual(journalEntries(ctx), []);
  assert.deepEqual(query(ctx, 'SELECT * FROM catalog'), []);
});

test('ephemeral caches stay outside the data root, and names use case and NFC without slug folding', (t) => {
  const root = tempDir(t);
  const cache = tempDir(t);
  const ctx = { root, schema: PRESETS.default, warnings: [], ephemeral: true,
    indexPath: join(cache, 'cache/acme/index.db') };
  put(ctx, 'notes/Öğe.md'.normalize('NFD'), '# Title');
  put(ctx, 'notes/a.md', '[[ÖĞE.md]] [[OGE]]');
  assert.equal(rows(ctx).length, 2);
  assert.deepEqual(outlinks(ctx, 'notes/a.md').map((link) => link.status), ['resolved', 'unresolved']);
  assert.deepEqual(fs.readdirSync(root), ['notes']);
  // Windows has no POSIX permission bits.
  if (process.platform !== 'win32') assert.equal(fs.statSync(dirname(ctx.indexPath)).mode & 0o777, 0o700);
});

test('a busy version mismatch and a failed replacement of a corrupt cache preserve the old file', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  refresh(ctx);
  let blocker = new DatabaseSync(ctx.indexPath);
  t.after(() => blocker?.close());
  blocker.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'; BEGIN IMMEDIATE");
  const ino = fs.statSync(ctx.indexPath).ino;
  assert.equal(rows({ ...ctx, warnings: [] }).length, 1);
  assert.equal(fs.statSync(ctx.indexPath).ino, ino);
  blocker.exec('ROLLBACK');
  blocker.close();
  blocker = undefined;
  // Only a corrupt cache is replaced; when that replacement fails the old file stays and queries read the files.
  fs.writeFileSync(ctx.indexPath, 'broken database');
  fs.__setFsHooks({ rename: () => { throw new Error('Replacement unavailable.'); } });
  t.after(() => fs.__setFsHooks());
  const fresh = { ...ctx, warnings: [] };
  assert.equal(rows(fresh).length, 1);
  assert.equal(fs.statSync(ctx.indexPath).ino, ino);
  assert.ok(fresh.warnings.includes('index_unavailable'));
  assert.deepEqual(fs.readdirSync(dirname(ctx.indexPath)), ['index.db']);
});

test('a read after cache corruption rebuilds and populates even with an already fresh context', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  assert.equal(rows(ctx).length, 1);
  fs.writeFileSync(ctx.indexPath, 'broken database');
  assert.equal(rows(ctx).length, 1);
});

test('fallback queries retain ids, resolved links, journal filters and schema kinds', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '---\nid: n-acme12\n---\n[[wiki/concepts/b]]\nfoo_bar');
  put(ctx, 'wiki/concepts/b.md', '# B');
  put(ctx, 'journal/2026-11-01.md', '## Work\n- Discovery: New [[a]]');
  refresh(ctx);
  assert.equal(search(ctx, 'foo').length, 1);
  const blocker = new DatabaseSync(ctx.indexPath);
  // Windows cannot delete an open database, and temp folders are removed by an earlier hook.
  t.after(() => { if (blocker.isOpen) blocker.close(); });
  blocker.exec('BEGIN IMMEDIATE');
  const fresh = { ...ctx, warnings: [] };
  assert.deepEqual(findById(fresh, 'n-acme12'), ['notes/a.md']);
  assert.equal(search(fresh, 'foo').length, 1);
  assert.equal(rows(fresh, 'note', { kind: 'concept' }).length, 1);
  assert.equal(outlinks(fresh, 'notes/a.md')[0].status, 'resolved');
  assert.deepEqual(backlinks(fresh, 'wiki/concepts/b.md'), [{ src_path: 'notes/a.md', line: 4, field: null }]);
  assert.equal(journalEntries(fresh, { type: 'discovery', unprocessed: true })[0].text, 'New [[a]]');
  blocker.exec('ROLLBACK');
  blocker.close();
});

test('ignored Markdown supplies only target names, including ignored directories', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'a.md', '[[.obsidian/template]] [[raw/source]]');
  put(ctx, '.obsidian/template.md', '---\nkind: note\n---\n[[a]]');
  put(ctx, 'raw/source.md', '[[a]]');
  const read = [];
  fs.__setFsHooks({ afterCheck: (path) => { if (path.endsWith('.md')) read.push(path); } });
  t.after(() => fs.__setFsHooks());
  refresh(ctx);
  // A raw source is read once more, only for raw search (wiki spec §5); it never becomes a page or a link source.
  assert.deepEqual(read, [join(ctx.root, 'a.md'), join(ctx.root, 'raw/source.md')]);
  assert.deepEqual(outlinks(ctx, 'a.md').map((link) => link.status), ['resolved', 'resolved']);
  assert.equal(rows(ctx).length, 1);
  assert.deepEqual(backlinks(ctx, 'raw/source.md'), []);
});

test('git, dependency and cairn folders are never walked', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'a.md', '[[readme]] [[hook]]');
  put(ctx, 'node_modules/pkg/readme.md', 'x');
  put(ctx, '.git/hook.md', 'x');
  const seen = [];
  fs.__setFsHooks({ afterCheck: (path) => { seen.push(path); } });
  t.after(() => fs.__setFsHooks());
  refresh(ctx);
  assert.equal(seen.some((path) => /node_modules|[/\\]\.git[/\\]/u.test(path)), false);
  assert.deepEqual(outlinks(ctx, 'a.md').map((link) => link.status), ['unresolved', 'unresolved']);
});

test('search is answered by the index, with the original title', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# IŞIK\nmetin');
  refresh(ctx);
  const [hit] = search(ctx, 'isik');
  assert.equal(hit.title, 'IŞIK');
  assert.deepEqual(ctx.warnings, []);
});

test('search marks FTS snippet hits only when asked', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# Trip\nİstanbul toplantısı notları');
  refresh(ctx);
  const plain = search(ctx, 'istanbul');
  assert.equal(plain[0].snippet.includes('\uE000'), false);
  assert.equal(plain[0].marked, undefined, 'the default result shape is unchanged');
  // The index stores folded text, so the snippet carries the folded word between the marks.
  const marked = search(ctx, 'ISTANBUL', { mark: ['\uE000', '\uE001'] });
  assert.match(marked[0].snippet, /\uE000istanbul\uE001/u);
  assert.equal(marked[0].marked, true);
  const blocker = new DatabaseSync(ctx.indexPath);
  t.after(() => { if (blocker.isOpen) blocker.close(); });
  blocker.exec('BEGIN IMMEDIATE');
  const fallback = search({ ...ctx, warnings: [] }, 'istanbul', { mark: ['\uE000', '\uE001'] });
  assert.equal(fallback[0].marked, false);
  assert.equal(fallback[0].snippet.includes('\uE000'), false);
  blocker.exec('ROLLBACK');
  blocker.close();
});

test('search counts eligible matches without snippets and stops at the ceiling', (t) => {
  const ctx = setup(t);
  put(ctx, 'cards/a.md', '---\nid: legacy-42\ntitle: Needle\n---\nNeedle');
  put(ctx, 'cards/b.md', '---\ntitle: Needle\n---\nNeedle');
  put(ctx, 'cards/c.md', '---\nid: c-000001\n---\nNeedle');
  put(ctx, 'cards/d.md', '---\nid: c-000002\n---\nNeedle');
  put(ctx, 'notes/a.md', '# Needle');
  refresh(ctx);
  const check = (context) => {
    assert.equal(searchCount(context, 'needle', { type: 'card', validIdsOnly: true }), 2);
    assert.equal(searchCount(context, 'needle', { type: 'card', validIdsOnly: true, limit: 1 }), 1);
    assert.equal(searchCount(context, 'needle', { type: 'card', validIdsOnly: true, limit: 0 }), 0);
    assert.equal(searchCount(context, 'needle', { type: 'note' }), 1);
    assert.equal(searchCount(context, 'needle', { type: 'card' }), 4);
    assert.equal(searchCount(context, 'missing', { type: 'card', validIdsOnly: true }), 0);
    assert.equal(searchCount(context, '%%', { type: 'card', validIdsOnly: true }), 0);
    assert.equal(search(context, 'needle', { type: 'card', limit: 1 })[0].id, 'legacy-42',
      'CLI search keeps external ids');
  };
  check(ctx);
  const blocker = new DatabaseSync(ctx.indexPath);
  t.after(() => { if (blocker.isOpen) blocker.close(); });
  blocker.exec('BEGIN IMMEDIATE');
  check({ ...ctx, warnings: [] });
  blocker.exec('ROLLBACK');
  blocker.close();
});

test('a schema change resets the cache in place instead of replacing the file', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  refresh(ctx);
  const ino = fs.statSync(ctx.indexPath).ino;
  const db = new DatabaseSync(ctx.indexPath);
  db.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
  db.close();
  assert.equal(refresh(ctx).added, 1);
  assert.equal(fs.statSync(ctx.indexPath).ino, ino);
  assert.deepEqual(ctx.warnings, []);
});

test('a file that shrinks below the size limit during refresh is indexed from what was read', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/b.md', '# B');
  put(ctx, 'notes/big.md', `# Big\n${'x'.repeat(6 * 1024 * 1024)}`);
  let swapped = false;
  fs.__setFsHooks({ afterCheck: (path) => {
    if (!swapped && path.endsWith('big.md')) { swapped = true; fs.writeFileSync(path, '# Small\n[[b]]'); }
  } });
  t.after(() => fs.__setFsHooks());
  refresh(ctx);
  fs.__setFsHooks();
  const row = rows(ctx).find((item) => item.path === 'notes/big.md');
  assert.equal(row.title, 'Small');
  assert.equal(row.error, null);
  assert.deepEqual(backlinks(ctx, 'notes/b.md').map((link) => link.src_path), ['notes/big.md']);
});

test('one note with cyclic YAML does not break refresh or queries', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  put(ctx, 'notes/cycle.md', '---\nkind: &x [*x]\n---\n# Cycle');
  const result = refresh(ctx);
  assert.deepEqual(result.skipped, []);
  const indexed = () => rows({ ...ctx, warnings: [] }).map((row) => [row.path, row.error]);
  assert.deepEqual(indexed(), [['notes/a.md', null], ['notes/cycle.md', 'invalid_frontmatter']]);
  fs.writeFileSync(ctx.indexPath, 'broken database');
  fs.__setFsHooks({ rename: () => { throw new Error('no replacement'); } });
  t.after(() => fs.__setFsHooks());
  assert.deepEqual(indexed(), [['notes/a.md', null], ['notes/cycle.md', 'invalid_frontmatter']]);
});

test('a context that was fresh notices a rebuilt cache', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '# A');
  assert.equal(rows(ctx).length, 1);
  fs.writeFileSync(ctx.indexPath, 'broken database');
  // Another process rebuilds the empty cache and has not populated it yet.
  openIndex({ ...ctx, warnings: [] }).close();
  assert.equal(rows(ctx).length, 1);
});

test('broken frontmatter links survive indexing, and outlinks keep the exact target name', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/b.md', '# B');
  put(ctx, 'notes/a`x`.md', '# AX');
  put(ctx, 'notes/a.md', '---\nsources: ["[[b]]"\n---\n# A');
  put(ctx, 'notes/c.md', '---\nsources: ["[[a`x`]]"]\n---\n# C');
  refresh(ctx);
  assert.deepEqual(backlinks(ctx, 'notes/b.md').map((link) => link.src_path), ['notes/a.md']);
  const [link] = outlinks(ctx, 'notes/c.md');
  assert.equal(link.targetName, 'a`x`');
  assert.equal(link.target_path, 'notes/a`x`.md');
});

test('unreadable pages and raw sources are skipped on refresh and fallback', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/acme.md', '# Acme\nsearchable');
  put(ctx, 'notes/good.md', '# Good');
  put(ctx, 'raw/acme.txt', 'searchable');
  refresh(ctx);
  const paths = ['notes/acme.md', 'raw/acme.txt'];
  for (const path of paths) fs.chmodSync(join(ctx.root, path), 0);
  t.after(() => { for (const path of paths) if (fs.existsSync(join(ctx.root, path))) fs.chmodSync(join(ctx.root, path), 0o600); });
  const result = refresh(ctx);
  assert.deepEqual(result.skipped, paths.map((path) => ({ path, reason: 'unreadable' })));
  assert.ok(ctx.warnings.includes('unreadable'));
  assert.deepEqual(rows(ctx).map((item) => item.path), ['notes/good.md']);
  assert.deepEqual(search(ctx, 'searchable'), []);
  assert.deepEqual(search(ctx, 'searchable', { type: 'raw' }), []);
  const blocker = new DatabaseSync(ctx.indexPath);
  t.after(() => { if (blocker.isOpen) blocker.close(); });
  blocker.exec('BEGIN IMMEDIATE');
  const fallback = { ...ctx, warnings: [] };
  assert.deepEqual(rows(fallback).map((item) => item.path), ['notes/good.md']);
  assert.deepEqual(search(fallback, 'searchable', { type: 'raw' }), []);
  assert.ok(fallback.warnings.includes('unreadable'));
  assert.ok(fallback.warnings.includes('index_unavailable'));
  blocker.exec('ROLLBACK');
  blocker.close();
});

test('per-file read errors do not hide healthy pages or unexpected failures', (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/acme.md', '# Acme');
  put(ctx, 'notes/good.md', '# Good');
  t.after(() => fs.__setFsHooks());
  for (const code of ['EACCES', 'EPERM', 'EISDIR', 'ELOOP']) {
    fs.__setFsHooks({ afterCheck: (path) => {
      if (path === join(ctx.root, 'notes/acme.md')) throw Object.assign(new Error('Unreadable file.'), { code });
    } });
    assert.deepEqual(refresh(ctx, { verify: true }).skipped, [{ path: 'notes/acme.md', reason: 'unreadable' }]);
    assert.deepEqual(rows(ctx).map((item) => item.path), ['notes/good.md']);
  }
  fs.__setFsHooks({ afterCheck: (path) => {
    if (path === join(ctx.root, 'notes/acme.md')) throw Object.assign(new Error('Unexpected failure.'), { code: 'EIO' });
  } });
  assert.throws(() => refresh(ctx, { verify: true }), { code: 'EIO' });
});

test('indexed rows retain unknownKind and cross-type duplicate ids without full re-classification', (t) => {
  const ctx = setup(t, 'tr-wiki');
  put(ctx, 'pano.md', '---\nid: n-000001\ntur: pano\n---\n# Pano');
  put(ctx, 'wiki/kavramlar/k.md', '---\nid: n-000002\ntur: kavram\n---\n# Concept');
  put(ctx, 'cards/c.md', '---\nid: n-000001\ntitle: Colliding card\ncolumn: planned\n---\n');
  refresh(ctx);
  const all = rows(ctx);
  assert.equal(all.find((row) => row.path === 'pano.md').unknownKind, 'pano');
  assert.equal(all.find((row) => row.path === 'wiki/kavramlar/k.md').unknownKind, undefined);
  assert.equal(all.find((row) => row.path === 'cards/c.md').unknownKind, undefined);
  const notes = rowsWithDuplicates(ctx, 'note');
  assert.deepEqual(notes.rows.map((row) => row.path), ['pano.md', 'wiki/kavramlar/k.md']);
  assert.deepEqual([...notes.duplicates], ['n-000001']);
});

test('withReadCache reuses rows per scope, isolates mutations and invalidates on refresh or exit', async (t) => {
  const ctx = setup(t);
  put(ctx, 'notes/a.md', '---\nid: n-000001\ntags: [one]\n---\n# A');
  put(ctx, 'cards/c.md', '---\nid: c-000001\ntitle: Card\ncolumn: planned\n---\n');
  refresh(ctx);
  const prepare = DatabaseSync.prototype.prepare;
  let fileQueries = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (sql.startsWith('SELECT * FROM files')) fileQueries++;
    return prepare.call(this, sql, ...args);
  });
  await withReadCache(ctx, async () => {
    const first = rows(ctx);
    assert.equal(fileQueries, 1);
    const note = first.find((row) => row.path === 'notes/a.md');
    note.title = 'Mutated';
    note.data.tags.push('mutated');
    note.acceptance.done = 99;
    first.reverse();
    const notes = rows(ctx, 'note');
    assert.equal(fileQueries, 1);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'A');
    assert.deepEqual(notes[0].data.tags, ['one']);
    assert.equal(notes[0].acceptance.done, 0);
    const cards = rowsWithDuplicates(ctx, 'card');
    assert.equal(fileQueries, 1);
    assert.equal(cards.rows.length, 1);
    cards.duplicates.add('injected');
    assert.equal(rowsWithDuplicates(ctx, 'card').duplicates.size, 0);
    // Refresh inside the scope clears cached rows immediately.
    put(ctx, 'notes/a.md', '---\nid: n-000001\ntags: [two]\n---\n# Updated');
    refresh(ctx);
    const afterRefresh = rows(ctx, 'note');
    assert.equal(fileQueries, 2);
    assert.equal(afterRefresh[0].title, 'Updated');
  });
  // After the scope exits, subsequent reads query SQLite fresh.
  assert.equal(rows(ctx, 'note')[0].title, 'Updated');
  assert.equal(fileQueries, 3);
  // Rejecting async scopes still release their cache.
  await assert.rejects(withReadCache(ctx, async () => {
    rows(ctx, 'note');
    throw new Error('boom');
  }), /boom/u);
  assert.equal(fileQueries, 4);
  rows(ctx, 'note');
  assert.equal(fileQueries, 5);
});
