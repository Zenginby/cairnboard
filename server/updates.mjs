import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gt } from 'semver';
import { packageVersion, repoRoot } from '../core/agent.mjs';
import { features } from '../core/config.mjs';
import { notesBetween } from '../core/release-notes.mjs';
import { stateDir } from '../core/roots.mjs';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands, updateNpm, validVersion,
  writeUpdate } from '../core/updates.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BODY_LIMIT = 64 * 1024;
const REGISTRY = 'https://registry.npmjs.org/cairnboard/latest';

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
  spawnSync, home, npm = updateNpm({ spawnSync, home }), shutdown } = {}) {
  let checking, unwritten, recorded, requested = false;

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

  async function refresh() {
    let latest = null;
    const controller = new AbortController();
    try {
      const response = await fetch(REGISTRY, { headers: { 'User-Agent': 'Cairnboard' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        credentials: 'omit', redirect: 'error' });
      latest = await registryVersion(response, controller);
    } catch { /* Offline and timeout have the same quiet retry policy. */ }
    const cache = { checkedAt: new Date(now()).toISOString(), latest, ...(!latest && { error: true }) };
    try {
      writeUpdate(dir, 'check', cache);
      unwritten = undefined;
    } catch {
      unwritten = { checkedAt: cache.checkedAt, latest: null, error: true };
    }
  }

  function check() {
    checking ??= refresh().finally(() => { checking = undefined; });
    return checking;
  }

  function status(config, { background = true } = {}) {
    if (!features(config).updateCheck) return null;
    const cache = unwritten ?? readUpdate(dir, 'check');
    const age = now() - Date.parse(cache?.checkedAt);
    const valid = typeof cache?.checkedAt === 'string' && age >= 0 && (cache.error || validVersion(cache.latest));
    if (background && (!valid || age >= (unwritten ? HOUR : DAY))) void check().catch(() => {});
    if (!valid) return null;
    const latest = cache.error ? null : cache.latest;
    return { checkedAt: cache.checkedAt, latest, error: !latest, available: updateAvailable(packageVersion, latest) };
  }

  function view(config, showResult) {
    const cached = status(config);
    const type = installType(root, npm.globalRoot);
    const install = cached?.available ? updateCommands(type, cached.latest) : [];
    const commands = install.length ? [...install.map((args) => args.join(' ')), 'cairn post-update'] : [];
    const canInstall = Boolean(shutdown && npm.cli && install.length && !requested);
    return { ...cached, running: packageVersion, type, commands, canInstall, notes: notes(),
      result: showResult ? readUpdate(dir, 'result', { consume: true }) : null };
  }

  function request(config) {
    if (!shutdown || !npm.cli || requested) return false;
    const cache = status(config, { background: false });
    if (!cache?.available) return false;
    const type = installType(root, npm.globalRoot);
    if (!updateCommands(type, cache.latest).length || (type === 'linked' && !cleanMain(root, spawnSync))) {
      return false;
    }
    writeUpdate(dir, 'request', { requestedAt: new Date(now()).toISOString(), from: packageVersion,
      to: cache.latest, type });
    requested = true;
    return shutdown;
  }

  return { status, view, check, request, recordVersion, notes };
}
