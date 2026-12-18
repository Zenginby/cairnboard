import { packageVersion, repoRoot } from '../core/agent.mjs';
import { features } from '../core/config.mjs';
import { stateDir } from '../core/roots.mjs';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands, updateNpm, validVersion,
  writeUpdate } from '../core/updates.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BODY_LIMIT = 64 * 1024;
const REGISTRY = 'https://registry.npmjs.org/cairnboard/latest';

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

export function createUpdates({ dir = stateDir(), root = repoRoot, now = Date.now, fetch = globalThis.fetch,
  spawnSync, home, npm = updateNpm({ spawnSync, home }), shutdown } = {}) {
  let checking, unwritten, requested = false;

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
    return { ...cached, running: packageVersion, type, commands, canInstall,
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

  return { status, view, check, request };
}
