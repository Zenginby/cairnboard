import { platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as fs from '../../core/fsx.mjs';
import { CairnError } from '../../core/errors.mjs';
import { systemClock } from '../../core/clock.mjs';
import { findDataDir } from '../../core/roots.mjs';
import { checkedPath, realRoot } from '../../core/paths.mjs';
import { openContext } from '../../core/context.mjs';
import { refresh } from '../../core/index.mjs';
import { DEFAULT_DIR, createBackup, findSnapshot, listBackups, parseKeep, restoreInto, restoreReplace, snapshotName }
  from '../../core/backup.mjs';
import { oneLine } from '../../core/text.mjs';
import { actorPattern, clean } from '../output.mjs';

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
  : `${(bytes / 1024 ** 2).toFixed(1)} MB`);
const files = (count) => `${count} ${count === 1 ? 'file' : 'files'}`;
const text = (value) => oneLine(clean(String(value)));

// The data folder for commands that run without one: only when a snapshot name or the default location needs it.
function dataRoot(opts, io) {
  const env = { ...io.env, ...(io.env.CAIRN_DATA ? { CAIRN_DATA: resolve(io.cwd, io.env.CAIRN_DATA) } : {}) };
  const found = findDataDir({ flag: opts.data && resolve(io.cwd, opts.data), env,
    home: io.env.HOME ?? io.env.USERPROFILE, platform: platform() });
  try {
    const root = realRoot(found.path);
    if (fs.lstatSync(checkedPath(root, '.cairn/config.json'), { throwIfNoEntry: false })?.isFile()) return root;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  throw new CairnError('validation', 'Initialization is required.');
}

const backupDir = (opts, io, option) => (opts[option] !== undefined ? resolve(io.cwd, opts[option])
  : join(dataRoot(opts, io), DEFAULT_DIR));

export function backupCommands({ string, boolean }) {
  return [{
    name: 'backup', summary: 'Save a dated snapshot of the data folder, without the search index.', args: [],
    options: {
      to: string('Write the snapshot under this folder, outside the data folder (default: .cairn/backup).'),
      keep: string('Keep only this many newest snapshots in that folder.'),
    },
    mode: 'read', actor: false, agentVisible: false, needsData: true, dangerous: false,
    run(ctx, args, opts, io) {
      const keep = parseKeep(opts.keep);
      const { data, warnings } = createBackup(ctx, { to: opts.to === undefined ? undefined : resolve(io.cwd, opts.to),
        keep });
      return { data, warnings, human: (saved) => [
        `Saved ${text(saved.name)} (${files(saved.files)}, ${size(saved.bytes)}) in ${text(dirname(saved.path))}.`,
        ...(saved.removed.length ? [`Removed ${saved.removed.map(text).join(', ')}.`] : []),
      ].join('\n') };
    },
  }, {
    name: 'backup list', summary: 'List snapshots, newest first.', args: [],
    options: { from: string('List snapshots in this folder (default: .cairn/backup in the data folder).') },
    mode: 'read', actor: false, agentVisible: false, needsData: false, dangerous: false,
    run(ctx, args, opts, io) {
      const dir = backupDir(opts, io, 'from');
      const items = listBackups(dir);
      return { data: { dir, items }, human: (data) => (data.items.length
        ? data.items.map((item) => [text(item.name), text(item.created), files(item.files), size(item.bytes)]
          .join('  ')).join('\n')
        : `No snapshots in ${text(data.dir)}.`) };
    },
  }, {
    name: 'restore', summary: 'Restore a snapshot into a new folder; --replace overwrites the data folder.',
    args: ['<snapshot>'],
    options: {
      from: string('Find the snapshot name in this folder (default: .cairn/backup in the data folder).'),
      to: string('Restore into this new or empty folder (default: a new folder beside the data folder).'),
      replace: boolean('Replace the data folder with the snapshot; saves its current state first. Needs confirmation.'),
    },
    mode: 'read', agentVisible: false, writeOption: 'replace', needsData: false,
    dangerous: { option: 'replace' },
    prepare(args, opts) {
      if (opts.replace && opts.to !== undefined) throw new CairnError('usage', 'Choose --to or --replace.');
      // Without this, --dry-run would skip the confirmation and the replace would still run.
      if (opts.replace && opts['dry-run']) {
        throw new CairnError('usage', 'Restore --replace does not support --dry-run.');
      }
    },
    run(ctx, [arg], opts, io) {
      const byPath = /[\\/]/u.test(arg);
      const snapshot = findSnapshot(arg, { cwd: io.cwd, from: byPath ? undefined : backupDir(opts, io, 'from') });
      const clock = io.clock ?? systemClock;
      const human = (data) => (data.replaced
        ? `Replaced the data folder with ${text(data.snapshot)}; its previous state is ${text(data.before)}.`
        : `Restored ${text(data.snapshot)} into ${text(data.path)} (${files(data.files)}). `
          + `Use it with --data or move it into place.`);
      if (opts.replace) {
        const actor = opts.actor ?? io.env.CAIRN_ACTOR;
        const open = () => openContext({ mode: 'write', dataDir: opts.data, env: io.env,
          home: io.env.HOME ?? io.env.USERPROFILE, platform: platform(), cwd: io.cwd, clock,
          actor: actor && actorPattern.test(actor) ? `cli:${actor}` : null });
        const live = open();
        const done = restoreReplace(live, snapshot);
        const warnings = [...live.warnings, ...done.warnings];
        try {
          // Opened again so the index is rebuilt with the restored settings.
          refresh(open());
        } catch {
          warnings.push('index_refresh_failed');
        }
        return { data: { snapshot: snapshot.name, path: live.root, files: done.files, bytes: done.bytes,
          replaced: true, before: done.before }, warnings, human };
      }
      let target;
      let root;
      if (opts.to !== undefined) {
        target = resolve(io.cwd, opts.to);
        try {
          root = dataRoot(opts, io);
        } catch (error) {
          // With no data folder there is nothing for the restored folder to be inside.
          if (error.code !== 'validation') throw error;
        }
      } else {
        root = dataRoot(opts, io);
        const base = `${root}-restored-${snapshotName(clock.now()).slice('snapshot-'.length)}`;
        target = base;
        for (let n = 2; fs.existsSync(target); n++) target = `${base}-${n}`;
      }
      const done = restoreInto(snapshot, target, { root });
      return { data: { snapshot: snapshot.name, path: target, files: done.files, bytes: done.bytes, replaced: false,
        before: null }, human };
    },
  }];
}
