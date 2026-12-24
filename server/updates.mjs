import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gt } from 'semver';
import { packageVersion, repoRoot } from '../core/agent.mjs';
import { BEFORE_UPDATE, createBackup, isSnapshotName } from '../core/backup.mjs';
import { features, loadConfig } from '../core/config.mjs';
import { notesBetween } from '../core/release-notes.mjs';
import { stateDir } from '../core/roots.mjs';
import { stripHidden } from '../core/text.mjs';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands, updateNpm, validVersion,
  writeUpdate } from '../core/updates.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BODY_LIMIT = 64 * 1024;
const REGISTRY = 'https://registry.npmjs.org/cairnboard/latest';

export function backupFailureReason(error) {
  const code = error?.code;
  if (['conflict', 'locked'].includes(code)) return 'busy';
  if (['ENOSPC', 'EDQUOT'].includes(code)) return 'space';
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return 'permission';
  return 'failed';
}

function readVersion(dir) {
  const state = readUpdate(dir, 'version');
  if (!validVersion(state?.running)) return null;
  const { running, from = null, at = null } = state;
  if (from !== null && !validVersion(from)) return null;
  if (at !== null) {
    const time = typeof at === 'string' ? Date.parse(at) : NaN;
    if (!Number.isFinite(time) || new Date(time).toISOString() !== at) return null;
  }
  return { running, from, at };
}

async function registryVersion(response, controller) {
  if (!response.ok || !response.body) {
    controller.abort();
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) {
        controller.abort();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const { version } = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  return validVersion(version) ? version : null;
}

export function createUpdates({ dir = stateDir(), root = repoRoot, version = packageVersion,
  now = Date.now, fetch = globalThis.fetch,
  spawnSync, home, npm = updateNpm({ spawnSync, home }), shutdown, backup = createBackup, onLatestChange } = {}) {
  let checking, unwritten, recorded, requested = false, backingUp = false;

  function recordVersion() {
    if (!validVersion(version)) return;
    const previous = readVersion(dir);
    if (previous?.running === version) {
      recorded = previous;
      return;
    }
    const from = previous && gt(version, previous.running) ? previous.running : null;
    const legacy = !previous && ['check', 'result'].some((name) => existsSync(join(dir, `update-${name}.json`)));
    // Without a saved time the notes would be new again at every start, so an unsaved update only fills Settings.
    recorded = { running: version, from, at: null };
    try {
      const at = from || legacy ? new Date(now()).toISOString() : null;
      const state = { running: version, from, at };
      writeUpdate(dir, 'version', state);
      recorded = state;
    } catch { /* Read-only state never stops the server. */ }
  }

  function notes() {
    try {
      const items = notesBetween(recorded?.from ?? null, version, root);
      if (items[0]?.version !== version) return null;
      const at = recorded?.at ?? '';
      const age = now() - Date.parse(at);
      return { version, at, fresh: age >= 0 && age < 14 * DAY, items };
    } catch {
      return null;
    }
  }

  function readCheck() {
    const cache = unwritten ?? readUpdate(dir, 'check');
    if (typeof cache?.checkedAt !== 'string' || !(Date.parse(cache.checkedAt) <= now())) return null;
    if (cache.error !== undefined && typeof cache.error !== 'boolean') return null;
    const latest = validVersion(cache.latest) ? cache.latest : null;
    const error = cache.error === true;
    return latest || error ? { checkedAt: cache.checkedAt, latest, error } : null;
  }

  async function refresh() {
    let latest = null;
    const controller = new AbortController();
    try {
      const response = await fetch(REGISTRY, { headers: { 'User-Agent': 'Cairnboard' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        credentials: 'omit', redirect: 'error' });
      latest = await registryVersion(response, controller);
    } catch { /* Offline and timeout have the same quiet retry policy. */ }
    const previous = readCheck()?.latest ?? null;
    const cache = { checkedAt: new Date(now()).toISOString(), latest: latest ?? previous,
      ...(!latest && { error: true }) };
    try {
      writeUpdate(dir, 'check', cache);
      unwritten = undefined;
    } catch {
      unwritten = { checkedAt: cache.checkedAt, latest: previous, error: true };
      return;
    }
    if (cache.latest !== previous) onLatestChange?.();
  }

  function check() {
    checking ??= refresh().finally(() => { checking = undefined; });
    return checking;
  }

  function status(config, { background = true, startup = false } = {}) {
    if (!features(config).updateCheck) return null;
    const cache = readCheck();
    const age = now() - Date.parse(cache?.checkedAt);
    if (background && (!cache || age >= (startup || unwritten ? HOUR : DAY))) void check().catch(() => {});
    if (!cache) return null;
    return { ...cache, available: updateAvailable(packageVersion, cache.latest) };
  }

  function view(config, showResult) {
    const cached = status(config);
    const type = installType(root, npm.globalRoot);
    const install = cached?.available ? updateCommands(type, cached.latest) : [];
    const commands = install.length ? [...install.map((args) => args.join(' ')), 'cairn post-update'] : [];
    const canInstall = Boolean(shutdown && npm.cli && install.length && !cached.error && !requested && !backingUp);
    const result = showResult ? readUpdate(dir, 'result', { consume: true }) : null;
    if (result?.snapshot !== undefined && !isSnapshotName(result.snapshot, BEFORE_UPDATE)) delete result.snapshot;
    return { ...cached, running: packageVersion, type, commands, canInstall, notes: notes(), result };
  }

  function eligible(config) {
    const cache = status(config, { background: false });
    // Keep the last known release visible after a failed check, but require a successful check for a handoff.
    if (!cache?.available || cache.error) return null;
    const type = installType(root, npm.globalRoot);
    if (!updateCommands(type, cache.latest).length || (type === 'linked' && !cleanMain(root, spawnSync))) {
      return null;
    }
    return { to: cache.latest, type };
  }

  /** The update a request would install now, or null. Reads only, so the caller can ask before it opens for writing. */
  function pending(config) {
    return shutdown && npm.cli && !requested && !backingUp ? eligible(config) : null;
  }

  function request(ctx) {
    const update = pending(ctx.config);
    if (!update) return { refused: true };
    backingUp = true;
    let snapshot;
    try {
      const { data, warnings = [] } = backup(ctx, { keep: 3, suffix: BEFORE_UPDATE });
      snapshot = data.name;
      // Files the snapshot leaves out, such as symbolic links; their names must not control the terminal.
      if (warnings.length) console.error('Backup before the update:', stripHidden(JSON.stringify(warnings)).text);
      const current = eligible(loadConfig(ctx.root));
      if (current?.to !== update.to || current.type !== update.type) return { refused: true };
      writeUpdate(dir, 'request', { requestedAt: new Date(now()).toISOString(), from: packageVersion,
        ...update, snapshot });
      requested = true;
      return { afterFinish: shutdown };
    } catch (error) {
      if (snapshot === undefined) return { backup: backupFailureReason(error) };
      console.error(error);
      return { refused: true };
    } finally {
      backingUp = false;
    }
  }

  return { status, view, check, pending, request, recordVersion, notes };
}
