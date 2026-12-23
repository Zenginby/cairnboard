import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import nodeFs from 'node:fs';
import { hostname } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { openContext } from '../core/context.mjs';
import { tempDir, fixedClock, seedDataDir } from './support/env.mjs';
import { runCli } from './support/cli.mjs';
import { BEFORE_UPDATE, createBackup, snapshotName } from '../core/backup.mjs';

function fixture(t) {
  const home = tempDir(t), parent = tempDir(t), cwd = tempDir(t);
  const data = join(parent, 'data');
  fs.mkdirSync(data);
  const clock = fixedClock('2026-11-01T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const put = (path, text) => {
    fs.mkdirSync(dirname(join(data, path)), { recursive: true });
    fs.writeFileSync(join(data, path), text);
  };
  const run = (args, extra) => runCli(args, { home, data, cwd, clock, ...extra });
  return { home, parent, data, cwd, clock, put, run };
}

// Every regular file under `root`, as sorted posix paths.
function files(root, prefix = '') {
  return fs.readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(root, path) : entry.isFile() ? [path] : [];
  }).sort();
}

async function seeded(t) {
  const f = fixture(t);
  assert.equal((await f.run(['card', 'add', '--title', 'Water the plants', '--actor', 'acme', '--json'])).code, 0);
  assert.equal((await f.run(['ingest', '--title', 'Field notes', '--body', '-', '--actor', 'acme', '--json'],
    { stdin: 'Seen at example.com\n' })).code, 0);
  f.put('notes/plain.md', '# Plain\n');
  f.put('attachments/photo.bin', Buffer.from([0, 1, 2, 255]));
  return f;
}

const backup = async (f, args = []) => {
  const response = await f.run(['backup', ...args, '--json']);
  assert.equal(response.code, 0, response.stdout + response.stderr);
  return response.json.data;
};

test('backup writes a dated snapshot of data, settings and history, without index or temporary files', async (t) => {
  const f = await seeded(t);
  f.put('.cairn/locks/f-0000000000000000.lock', '{}');
  f.put('.cairn/pending/t-unfinished.tmp', 'x');
  f.put('.cairn/agents/cursors.json', '{}');
  f.put('cards/.tmp-0123456789abcdef', 'half-written');
  f.put('.git/HEAD', 'ref: refs/heads/main\n');
  f.put('.cairn/backup/migration-v0/config.json', '{}');
  assert.ok(fs.existsSync(join(f.data, '.cairn/index.db')));

  const data = await backup(f);
  assert.equal(data.name, 'snapshot-2026-11-01T120000Z');
  assert.equal(data.path, join(f.data, '.cairn/backup', data.name));
  assert.equal(data.created, '2026-11-01T12:00:00.000Z');
  assert.deepEqual(data.removed, []);

  const saved = files(join(data.path, 'data'));
  for (const path of ['.cairn/config.json', '.cairn/.gitignore', 'cards/water-the-plants.md', 'notes/plain.md',
    'research/field-notes.md', 'attachments/photo.bin']) assert.ok(saved.includes(path), path);
  assert.ok(saved.some((path) => path.startsWith('raw/')), 'raw source');
  assert.ok(saved.some((path) => path.startsWith('.cairn/history/')), 'history');
  assert.ok(saved.some((path) => path.startsWith('.cairn/events/')), 'events');
  for (const path of saved) {
    assert.doesNotMatch(path, /^\.cairn\/(?:index\.db|locks\/|pending\/|backup\/|agents\/)|^\.git\//u, path);
    assert.doesNotMatch(path, /(?:^|\/)\.tmp-/u, path);
  }
  assert.deepEqual(fs.readFileSync(join(data.path, 'data/attachments/photo.bin')), Buffer.from([0, 1, 2, 255]));

  const manifest = JSON.parse(fs.readFileSync(join(data.path, 'cairn-backup.json'), 'utf8'));
  assert.equal(manifest.format, 1);
  assert.equal(manifest.created, '2026-11-01T12:00:00.000Z');
  assert.deepEqual(manifest.files.map(({ path }) => path).sort(), saved);
  assert.equal(data.files, saved.length);
  assert.equal(data.bytes, manifest.files.reduce((sum, { size }) => sum + size, 0));
  assert.ok(manifest.files.every(({ sha256 }) => /^[0-9a-f]{64}$/u.test(sha256)));
  // Nothing half-written is left beside the snapshot.
  assert.deepEqual(fs.readdirSync(join(f.data, '.cairn/backup')).sort(), ['migration-v0', data.name]);

  const human = await f.run(['backup']);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^Saved snapshot-2026-11-01T120000Z-2 \(\d+ files, .+\) in /u);
});

test('backup --to writes outside the data folder and refuses a folder inside it', async (t) => {
  const f = await seeded(t);
  const target = join(f.parent, 'backups');
  const data = await backup(f, ['--to', target]);
  assert.equal(data.path, join(target, 'snapshot-2026-11-01T120000Z'));
  assert.ok(fs.existsSync(join(data.path, 'data/cards/water-the-plants.md')));

  for (const inside of [join(f.data, 'backups'), f.data, join(f.data, '.cairn/backup')]) {
    const refused = await f.run(['backup', '--to', inside, '--json']);
    assert.equal(refused.code, 5, inside);
    assert.equal(refused.json.error.code, 'validation');
  }
  assert.ok(!fs.existsSync(join(f.data, 'backups')));
});

test('backup refuses while a write is unfinished', async (t) => {
  const f = await seeded(t);
  f.put('.cairn/pending/t-unfinished.json', JSON.stringify({
    tx: 't-unfinished', items: [{ path: 'notes/a', before: null, after: 'new' }],
  }));
  const response = await f.run(['backup', '--json']);
  assert.equal(response.code, 4);
  assert.equal(response.json.error.code, 'conflict');
  assert.deepEqual(fs.readdirSync(join(f.data, '.cairn/backup')), []);
});

test('backup skips symbolic links and says so', { skip: process.platform === 'win32' }, async (t) => {
  const f = await seeded(t);
  const outside = join(f.parent, 'outside.md');
  fs.writeFileSync(outside, 'secret');
  fs.symlinkSync(outside, join(f.data, 'notes/link.md'));
  const response = await f.run(['backup', '--json']);
  assert.equal(response.code, 0, response.stdout);
  assert.deepEqual(response.json.warnings, ['backup_skipped:notes/link.md']);
  assert.ok(!fs.existsSync(join(response.json.data.path, 'data/notes/link.md')));
});

test('backup list shows snapshots newest first and --keep removes the oldest', async (t) => {
  const f = await seeded(t);
  f.put('.cairn/backup/migration-v0/config.json', '{}');
  const first = await backup(f);
  f.clock.advance(60_000);
  const second = await backup(f);
  f.clock.advance(60_000);
  const third = await backup(f, ['--keep', '2']);
  assert.deepEqual(third.removed, [first.name]);
  assert.ok(!fs.existsSync(first.path));
  assert.ok(fs.existsSync(join(f.data, '.cairn/backup/migration-v0')), 'migration backups are not snapshots');

  const list = await f.run(['backup', 'list', '--json']);
  assert.equal(list.code, 0, list.stdout);
  assert.equal(list.json.data.dir, join(f.data, '.cairn/backup'));
  assert.deepEqual(list.json.data.items.map(({ name }) => name), [third.name, second.name]);
  assert.deepEqual(Object.keys(list.json.data.items[0]), ['name', 'path', 'created', 'files', 'bytes', 'source']);
  assert.equal(list.json.data.items[0].source, fs.realpathSync(f.data));
  const human = await f.run(['backup', 'list']);
  assert.match(human.stdout.split('\n')[0],
    /^snapshot-2026-11-01T120200Z {2}2026-11-01T12:02:00\.000Z {2}\d+ files {2}/u);

  for (const keep of ['0', 'x', '1.5']) {
    const invalid = await f.run(['backup', '--keep', keep, '--json']);
    assert.equal(invalid.code, 5, keep);
  }

  const outside = join(f.parent, 'backups');
  await backup(f, ['--to', outside]);
  const elsewhere = await f.run(['backup', 'list', '--from', outside, '--json', '--data', join(f.parent, 'missing')]);
  assert.equal(elsewhere.code, 0, elsewhere.stdout);
  assert.equal(elsewhere.json.data.items.length, 1);
  const empty = await f.run(['backup', 'list', '--from', join(f.parent, 'none')]);
  assert.equal(empty.code, 0);
  assert.match(empty.stdout, /^No snapshots in /u);
});

test('restore writes a snapshot into a new folder and leaves the live folder alone', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  f.put('cards/later.md', '---\ntitle: Later\n---\n');
  const live = files(f.data);

  const response = await f.run(['restore', snapshot.name, '--json']);
  assert.equal(response.code, 0, response.stdout + response.stderr);
  const target = join(f.parent, snapshot.name.replace('snapshot-', 'data-restored-'));
  assert.deepEqual(response.json.data, { snapshot: snapshot.name, path: target, files: snapshot.files,
    bytes: snapshot.bytes, replaced: false, before: null });
  assert.deepEqual(files(f.data), live);
  assert.equal(fs.readFileSync(join(target, 'cards/water-the-plants.md'), 'utf8'),
    fs.readFileSync(join(f.data, 'cards/water-the-plants.md'), 'utf8'));
  assert.ok(!fs.existsSync(join(target, 'cards/later.md')));
  for (const dir of ['locks', 'pending', 'trash', 'backup']) assert.ok(fs.existsSync(join(target, '.cairn', dir)), dir);

  const status = await f.run(['card', 'list', '--json', '--data', target]);
  assert.equal(status.code, 0, status.stdout);
  assert.deepEqual(status.json.data.items.map(({ content }) => content.title), ['Water the plants']);

  // A path to the snapshot folder works without a data folder.
  const other = join(f.parent, 'copy');
  const byPath = await f.run(['restore', snapshot.path, '--to', other, '--json', '--data', join(f.parent, 'missing')]);
  assert.equal(byPath.code, 0, byPath.stdout);
  assert.equal(byPath.json.data.path, other);

  const human = await f.run(['restore', snapshot.name, '--to', join(f.parent, 'third')]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^Restored snapshot-2026-11-01T120000Z into .+third/u);
});

test('restore refuses a non-empty target, an unknown snapshot and a changed file', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  const busy = join(f.parent, 'busy');
  fs.mkdirSync(busy);
  fs.writeFileSync(join(busy, 'keep.md'), 'mine');
  const occupied = await f.run(['restore', snapshot.name, '--to', busy, '--json']);
  assert.equal(occupied.code, 4);
  assert.deepEqual(fs.readdirSync(busy), ['keep.md']);

  const missing = await f.run(['restore', 'snapshot-1999-01-01T000000Z', '--json']);
  assert.equal(missing.code, 3);

  const both = await f.run(['restore', snapshot.name, '--to', join(f.parent, 'x'), '--replace', '--actor', 'acme',
    '--json']);
  assert.equal(both.code, 2);

  fs.appendFileSync(join(snapshot.path, 'data/cards/water-the-plants.md'), 'changed');
  const target = join(f.parent, 'tampered');
  const changed = await f.run(['restore', snapshot.name, '--to', target, '--json']);
  assert.equal(changed.code, 5);
  assert.match(changed.json.error.message, /cards\/water-the-plants\.md/u);
  assert.ok(!fs.existsSync(target));
  assert.deepEqual(fs.readdirSync(f.parent).filter((name) => name.startsWith('.tmp-')), []);

  const nested = await f.run(['restore', snapshot.name, '--to', join(f.data, 'restored'), '--json']);
  assert.equal(nested.code, 5);
  assert.ok(!fs.existsSync(join(f.data, 'restored')));
});

// Rewrites one file in a snapshot and its manifest entry, as a damaged or hand-edited snapshot would look.
function rewrite(snapshot, path, text, rename = path) {
  const manifestPath = join(snapshot.path, 'cairn-backup.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entry = manifest.files.find((file) => file.path === path);
  const bytes = Buffer.from(text);
  fs.writeFileSync(join(snapshot.path, 'data', path), bytes);
  Object.assign(entry, { path: rename, size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
}

test('restore refuses a manifest path outside the snapshot', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  rewrite(snapshot, 'notes/plain.md', '# Plain\n', '../escaped.md');
  const response = await f.run(['restore', snapshot.name, '--to', join(f.parent, 'out'), '--json']);
  assert.equal(response.code, 5);
  assert.ok(!fs.existsSync(join(f.parent, 'escaped.md')));
  assert.ok(!fs.existsSync(join(f.parent, 'out')));
});

test('restore --replace needs confirmation and an actor, and saves the current state first', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  f.put('cards/later.md', '---\ntitle: Later\n---\n');
  f.put('notes/plain.md', '# Edited\n');

  const declined = await f.run(['restore', snapshot.name, '--replace', '--actor', 'acme', '--json']);
  assert.equal(declined.code, 7);
  const agent = await f.run(['restore', snapshot.name, '--replace', '--actor', 'acme', '--json'],
    { isTTY: true, stdin: 'yes\n', env: { CLAUDECODE: '1' } });
  assert.equal(agent.code, 7);
  const anonymous = await f.run(['restore', snapshot.name, '--replace', '--json'], { isTTY: true, stdin: 'yes\n' });
  assert.equal(anonymous.code, 2);
  assert.ok(fs.existsSync(join(f.data, 'cards/later.md')));

  f.clock.advance(60_000);
  const response = await f.run(['restore', snapshot.name, '--replace', '--actor', 'acme', '--json'],
    { isTTY: true, stdin: 'yes\n' });
  assert.equal(response.code, 0, response.stdout + response.stderr);
  assert.equal(response.json.data.replaced, true);
  assert.equal(response.json.data.path, f.data);
  assert.equal(response.json.data.before, `${snapshotName(new Date('2026-11-01T12:01:00Z'))}-before-restore`);
  assert.ok(!fs.existsSync(join(f.data, 'cards/later.md')));
  assert.equal(fs.readFileSync(join(f.data, 'notes/plain.md'), 'utf8'), '# Plain\n');
  const before = join(f.data, '.cairn/backup', response.json.data.before, 'data');
  assert.ok(fs.existsSync(join(before, 'cards/later.md')));
  assert.equal(fs.readFileSync(join(before, 'notes/plain.md'), 'utf8'), '# Edited\n');

  const list = await f.run(['card', 'list', '--json']);
  assert.deepEqual(list.json.data.items.map(({ content }) => content.title), ['Water the plants']);
});

test('restore --replace checks everything before it changes the data folder', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  f.put('cards/later.md', '---\ntitle: Later\n---\n');
  const live = files(f.data);
  const yes = { isTTY: true, stdin: 'yes\n' };
  const replace = (extra = []) => f.run(['restore', snapshot.name, '--replace', '--actor', 'acme', ...extra, '--json'],
    yes);
  const backups = () => fs.readdirSync(join(f.data, '.cairn/backup'));

  const dry = await replace(['--dry-run']);
  assert.equal(dry.code, 2);
  assert.deepEqual(files(f.data), live);

  // A folder where the snapshot has a file, and a symbolic link where it has a folder.
  fs.unlinkSync(join(f.data, 'notes/plain.md'));
  fs.mkdirSync(join(f.data, 'notes/plain.md'));
  const folder = await replace();
  assert.equal(folder.code, 4, folder.stdout);
  assert.match(folder.json.error.message, /has notes\/plain\.md where/u);
  fs.rmdirSync(join(f.data, 'notes/plain.md'));
  f.put('notes/plain.md', '# Plain\n');
  fs.renameSync(join(f.data, 'notes'), join(f.parent, 'notes-elsewhere'));
  fs.symlinkSync(join(f.parent, 'notes-elsewhere'), join(f.data, 'notes'));
  const linked = await replace();
  assert.equal(linked.code, 4, linked.stdout);
  assert.match(linked.json.error.message, /has notes where/u);
  assert.ok(fs.existsSync(join(f.data, 'cards/later.md')));
  assert.deepEqual(backups(), [snapshot.name]);
  fs.unlinkSync(join(f.data, 'notes'));
  fs.renameSync(join(f.parent, 'notes-elsewhere'), join(f.data, 'notes'));

  // Settings this version cannot read are refused before anything is written.
  rewrite(snapshot, '.cairn/config.json', JSON.stringify({ formatVersion: 99 }));
  const newer = await replace();
  assert.equal(newer.code, 5, newer.stdout);
  assert.equal(newer.json.error.code, 'format_too_new');
  assert.deepEqual(files(f.data), live);
  assert.deepEqual(backups(), [snapshot.name]);
});

test('backup --keep leaves the snapshot saved before a replace and other data folders\' snapshots', async (t) => {
  const f = await seeded(t);
  const snapshot = await backup(f);
  f.clock.advance(60_000);
  const replaced = await f.run(['restore', snapshot.name, '--replace', '--actor', 'acme', '--json'],
    { isTTY: true, stdin: 'yes\n' });
  assert.equal(replaced.code, 0, replaced.stdout + replaced.stderr);
  f.clock.advance(60_000);
  const latest = await backup(f, ['--keep', '1']);
  assert.deepEqual(latest.removed, [snapshot.name]);
  assert.ok(fs.existsSync(join(f.data, '.cairn/backup', replaced.json.data.before)));

  const shared = join(f.parent, 'shared');
  const other = fixture(t);
  const theirs = await backup(other, ['--to', shared]);
  f.clock.advance(60_000);
  await backup(f, ['--to', shared]);
  f.clock.advance(60_000);
  const ours = await backup(f, ['--to', shared, '--keep', '1']);
  assert.equal(ours.removed.length, 1);
  assert.ok(fs.existsSync(theirs.path), 'another data folder\'s snapshot stays');
});

test('update retention prunes only complete snapshots of this source with the exact suffix', async (t) => {
  const f = fixture(t);
  const ctx = openContext({ mode: 'read', dataDir: f.data, home: f.home, env: {}, clock: f.clock });
  const suffix = '-before-update';
  const save = (suffix) => createBackup(ctx, { suffix }).data;
  const kept = ['', '', '-before-restore', '-other-before-update', '-before-update-extra'].map(save);
  const old = Array.from({ length: 4 }, () => {
    f.clock.advance(1000);
    return save(suffix);
  });
  const dir = dirname(old[0].path);
  const other = fixture(t);
  const otherCtx = openContext({ mode: 'read', dataDir: other.data, home: other.home, env: {}, clock: other.clock });
  const foreign = createBackup(otherCtx, { to: dir, suffix }).data;
  const incomplete = snapshotName(new Date('2026-10-01T12:00:00Z')) + BEFORE_UPDATE;
  fs.mkdirSync(join(dir, incomplete));

  // A snapshot dated after this one, taken before the clock was set back, never pushes out the latest ones.
  f.clock.advance(3_600_000);
  const future = save(suffix);
  f.clock.advance(-3_599_000);
  const latest = createBackup(ctx, { keep: 3, suffix }).data;
  assert.deepEqual(latest.removed, old.slice(0, 2).reverse().map(({ name }) => name));
  const automatic = [latest, ...old.slice(2), future, foreign];
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, ...automatic, { name: incomplete }].map(({ name }) => name)
    .sort());

  f.clock.advance(1000);
  const manual = await backup(f, ['--keep', '1']);
  assert.equal(manual.removed.length, 2);
  for (const { path } of automatic) assert.ok(fs.existsSync(path));
});

const replace = (f, snapshot, args = []) =>
  f.run(['restore', snapshot, '--replace', '--actor', 'acme', '--json', ...args], { isTTY: true, stdin: 'yes\n' });

function hooks(t, options) {
  fs.__setFsHooks(options);
  t.after(() => fs.__setFsHooks());
}

for (const path of ['later.md', 'notes/plain.md']) {
  test(`replace preserves an editor change to ${path} after the recovery snapshot`, async (t) => {
    const f = await seeded(t);
    const snapshot = await backup(f);
    f.put(path, 'before');
    let locked;
    hooks(t, { rename(from, to) {
      fs.renameSync(from, to);
      if (to.endsWith('-before-restore')) {
        locked = fs.existsSync(join(f.data, '.cairn/locks/_folder.lock'));
        f.put(path, 'editor');
      }
    } });
    const result = await replace(f, snapshot.name);
    assert.equal(result.json.error?.code, 'conflict', result.stdout);
    assert.match(result.json.error.message, /-before-restore/u);
    assert.equal(fs.readFileSync(join(f.data, path), 'utf8'), 'editor');
    assert.ok(locked);
    assert.ok(!fs.existsSync(join(f.data, '.cairn/locks/_folder.lock')));
  });
}

for (const repeat of [false, true]) {
  test(`backup detects a completed change during copying (repeat=${repeat})`, async (t) => {
    const f = fixture(t);
    f.put('z.md', 'old');
    f.put('.cairn/events/seq', '0');
    let writes = 0;
    hooks(t, { afterCheck(path) {
      if (path !== join(f.data, 'z.md') || (!repeat && writes)) return;
      assert.ok(!fs.existsSync(join(f.data, '.cairn/locks/_folder.lock')));
      writes++;
      if (!repeat) f.put('.cairn/history/t-1.json', '{}');
      fs.writeFileAtomic(join(f.data, '.cairn/events/seq'), String(writes));
    } });
    const result = await f.run(['backup', '--json']);
    if (repeat) {
      assert.equal(result.json.error?.code, 'conflict');
      assert.ok(writes > 1);
      assert.deepEqual(fs.readdirSync(join(f.data, '.cairn/backup')), []);
    } else {
      assert.equal(result.code, 0, result.stdout);
      const saved = join(result.json.data.path, 'data/.cairn');
      assert.ok(fs.existsSync(join(saved, 'history/t-1.json')));
      assert.equal(fs.readFileSync(join(saved, 'events/seq'), 'utf8'), '1');
    }
  });
}

test('replace flushes snapshot directories before publication and deletion-only directories afterwards',
  { skip: process.platform === 'win32' }, async (t) => {
    const f = fixture(t);
    const snapshot = await backup(f);
    f.put('later/nested/a', 'new');
    const synced = new Set(), flushed = new Set();
    const sync = nodeFs.fsyncSync;
    const mock = t.mock.method(nodeFs, 'fsyncSync', (fd) => {
      flushed.add(fs.fstatSync(fd).ino);
      sync(fd);
    });
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    let published;
    fs.__setTestFsync(false);
    t.after(() => fs.__setTestFsync());
    hooks(t, { syncDirectory(dir) { synced.add(dir); }, rename(from, to) {
      if (to.endsWith('-before-restore')) {
        published = ['', 'data', 'data/later', 'data/later/nested'].every((dir) => synced.has(join(from, dir)))
          && files(from).every((path) => flushed.has(fs.statSync(join(from, path)).ino));
      }
      fs.renameSync(from, to);
    } });
    const result = await replace(f, snapshot.name);
    assert.equal(result.code, 0, result.stdout);
    assert.ok(published);
    assert.ok(synced.has(join(f.data, 'later/nested')));
  });

test('folding volumes protect excluded paths and reject aliased manifest entries', async (t) => {
  const f = fixture(t);
  if (!fs.existsSync(join(f.data, '.CAIRN'))) return t.skip('case-sensitive volume');
  f.put('.Git/config', 'keep');
  f.put('Map', 'x');
  const snapshot = await backup(f);
  assert.ok(!fs.existsSync(join(snapshot.path, 'data/.Git/config')));
  const path = join(snapshot.path, 'cairn-backup.json');
  const manifest = JSON.parse(fs.readFileSync(path, 'utf8'));
  manifest.files.push({ ...manifest.files.find((item) => item.path === 'Map'), path: 'map' });
  fs.writeFileSync(path, JSON.stringify(manifest));
  assert.equal((await replace(f, snapshot.name)).json.error.code, 'validation');
  const target = join(f.parent, 'new');
  assert.equal((await f.run(['restore', snapshot.name, '--to', target])).code, 5);
  assert.ok(!fs.existsSync(target));
  assert.deepEqual(fs.readdirSync(dirname(snapshot.path)), [snapshot.name]);
});

test('restore accepts a linked destination parent and rejects a linked payload', async (t) => {
  const f = fixture(t);
  const snapshot = await backup(f);
  const alias = join(f.cwd, 'alias');
  fs.symlinkSync(f.parent, alias, 'junction');
  const result = await f.run(['restore', snapshot.name, '--to', join(alias, 'out')]);
  assert.equal(result.code, 0, result.stderr);
  const payload = join(snapshot.path, 'data');
  const moved = join(f.parent, 'moved');
  fs.renameSync(payload, moved);
  fs.symlinkSync(moved, payload, 'junction');
  assert.equal((await replace(f, snapshot.name)).code, 5);
});

test('replace refuses a snapshot in the removal tree and verifies before recovery', async (t) => {
  const f = fixture(t);
  const snapshot = await backup(f);
  const nested = join(f.data, 'copy');
  fs.cpSync(snapshot.path, nested, { recursive: true });
  assert.equal((await replace(f, nested)).code, 5);
  assert.ok(fs.existsSync(join(nested, 'cairn-backup.json')));
  f.put('.cairn/pending/t-test.json', JSON.stringify({ tx: 't-test', items: [{ path: 'a', before: null }] }));
  fs.appendFileSync(join(snapshot.path, 'data/.cairn/config.json'), 'x');
  assert.equal((await replace(f, snapshot.name)).code, 5);
  assert.ok(fs.existsSync(join(f.data, '.cairn/pending/t-test.json')));
});

test('replace resets cursors and confirmation names the resolved --from snapshot', async (t) => {
  const f = fixture(t);
  const snapshot = await backup(f, ['--to', f.cwd]);
  f.put('.cairn/agents/cursors.json', '{"cli:acme":500}');
  const result = await replace(f, snapshot.name, ['--from', f.cwd]);
  assert.equal(result.code, 0, result.stdout);
  assert.ok(!fs.existsSync(join(f.data, '.cairn/agents/cursors.json')));
  assert.ok(result.stderr.includes(snapshot.path), result.stderr);
});

test('unsupported names are reported and left alone', { skip: process.platform === 'win32' }, async (t) => {
  const f = fixture(t);
  const path = 'notes/What next?.md';
  f.put(path, 'mine');
  const result = await f.run(['backup', '--json']);
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(result.json.warnings, [`backup_skipped:${path}`]);
  assert.equal((await replace(f, result.json.data.name)).code, 0);
  assert.equal(fs.readFileSync(join(f.data, path), 'utf8'), 'mine');
});

test('backup leaves malformed intents for inspection and excludes transient files', async (t) => {
  const f = fixture(t);
  const transient = ['.cairn/index.db.abcdef', 'notes/.a.md.t-test.tmp', '.cairn/history/t-test.pending.json'];
  for (const path of transient) f.put(path, 'temp');
  f.put('.cairn/pending/t-bad.json', '{');
  f.put('.cairn/pending/t-empty.json', '{}');
  f.put('.cairn/pending/t-null.json', '{"tx":"t-null","items":[null]}');
  const result = await f.run(['backup', '--json']);
  assert.equal(result.code, 0, result.stdout);
  assert.ok(result.json.warnings.includes('invalid_pending'));
  for (const path of transient) assert.ok(!fs.existsSync(join(result.json.data.path, 'data', path)));
  assert.equal((await replace(f, result.json.data.name)).code, 0);
  assert.equal(fs.readFileSync(join(f.data, '.cairn/pending/t-bad.json'), 'utf8'), '{');
});

test('dry runs never publish, prune or restore', async (t) => {
  const f = fixture(t);
  const snapshot = await backup(f);
  f.clock.advance(1000);
  const target = join(f.parent, 'out');
  for (const args of [['backup', '--keep', '1'], ['restore', snapshot.name, '--to', target]]) {
    assert.equal((await f.run([...args, '--dry-run'])).code, 2);
  }
  assert.deepEqual(fs.readdirSync(dirname(snapshot.path)), [snapshot.name]);
  assert.ok(!fs.existsSync(target));
});

test('keep never prunes equal or newer snapshots', async (t) => {
  const f = fixture(t);
  const first = await backup(f);
  const same = await backup(f, ['--keep', '1']);
  f.clock.advance(-1000);
  const older = await backup(f, ['--keep', '1']);
  assert.deepEqual(same.removed, []);
  assert.deepEqual(older.removed, []);
  assert.ok(fs.existsSync(first.path));
});

test('replace matches a removable parent file by its filesystem identity', async (t) => {
  const f = fixture(t);
  if (!fs.existsSync(join(f.data, '.CAIRN'))) return t.skip('case-sensitive volume');
  f.put('archive/note.md', 'old');
  const snapshot = await backup(f);
  fs.unlinkSync(join(f.data, 'archive/note.md'));
  fs.rmdirSync(join(f.data, 'archive'));
  f.put('Archive', 'new');
  const result = await replace(f, snapshot.name);
  assert.equal(result.code, 0, result.stdout);
  assert.equal(fs.readFileSync(join(f.data, 'archive/note.md'), 'utf8'), 'old');
});

const folderLock = (f) => f.put('.cairn/locks/_folder.lock', JSON.stringify({ host: hostname(), pid: process.pid,
  instance: 'other', ts: f.clock.now().toISOString() }));

test('backup refuses a folder that a replace is working on', async (t) => {
  const f = await seeded(t);
  folderLock(f);
  const refused = await f.run(['backup', '--json']);
  assert.equal(refused.json.error?.code, 'locked', refused.stdout);
  fs.unlinkSync(join(f.data, '.cairn/locks/_folder.lock'));
  // A replace that starts while the backup copies.
  let started = false;
  hooks(t, { afterCheck(path) {
    if (started || path !== join(f.data, 'notes/plain.md')) return;
    started = true;
    folderLock(f);
  } });
  const during = await f.run(['backup', '--json']);
  assert.ok(started);
  assert.equal(during.json.error?.code, 'locked', during.stdout);
  assert.deepEqual(fs.readdirSync(join(f.data, '.cairn/backup')), []);
});

test('backup --keep leaves old snapshots alone when a replace starts before pruning', async (t) => {
  const f = await seeded(t);
  const first = await backup(f);
  f.clock.advance(1000);
  hooks(t, { rename(from, to) {
    fs.renameSync(from, to);
    if (dirname(to) === join(f.data, '.cairn/backup')) folderLock(f);
  } });
  const result = await f.run(['backup', '--keep', '1', '--json']);
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(result.json.data.removed, []);
  assert.ok(result.json.warnings.includes('backup_prune_skipped'));
  assert.ok(fs.existsSync(first.path));
});

test('init --detect --yes does not write settings while a replace is running', async (t) => {
  const f = fixture(t);
  f.put('Tasks/One.md', '---\nstatus: todo\n---\n# One\n');
  folderLock(f);
  const before = fs.readFileSync(join(f.data, '.cairn/config.json'), 'utf8');
  const result = await f.run(['init', '--actor', 'acme', '--detect', f.data, '--yes', '--json']);
  assert.equal(result.json.error?.code, 'locked', result.stdout + result.stderr);
  assert.equal(fs.readFileSync(join(f.data, '.cairn/config.json'), 'utf8'), before);
});

test('backup --keep from a read-only data folder saves the snapshot and leaves old ones',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const f = await seeded(t);
    const to = join(f.parent, 'backups');
    const first = await backup(f, ['--to', to]);
    f.clock.advance(1000);
    const locks = join(f.data, '.cairn/locks');
    fs.mkdirSync(locks, { recursive: true });
    fs.chmodSync(locks, 0o500);
    let result;
    try {
      result = await f.run(['backup', '--to', to, '--keep', '1', '--json']);
    } finally {
      fs.chmodSync(locks, 0o700);
    }
    assert.equal(result.code, 0, result.stdout);
    assert.ok(result.json.warnings.includes('backup_prune_skipped'));
    assert.ok(fs.existsSync(first.path));
  });

test('backup --keep reports a snapshot it could not delete completely',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const f = await seeded(t);
    const first = await backup(f);
    f.clock.advance(1000);
    fs.chmodSync(first.path, 0o500);
    let result;
    try {
      result = await f.run(['backup', '--keep', '1', '--json']);
    } finally {
      fs.chmodSync(first.path, 0o700);
    }
    assert.notEqual(result.code, 0, result.stdout);
  });
