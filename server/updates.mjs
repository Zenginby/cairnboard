import { packageVersion, repoRoot } from '../core/agent.mjs';
import { features } from '../core/config.mjs';
import { stateDir } from '../core/roots.mjs';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands, validVersion,
  writeUpdate } from '../core/updates.mjs';

const DAY = 24 * 60 * 60 * 1000;
const REGISTRY = 'https://registry.npmjs.org/cairnboard/latest';

export function createUpdates({ dir = stateDir(), root = repoRoot, now = Date.now, fetch = globalThis.fetch,
  spawnSync, shutdown } = {}) {
  let checking, requested = false;

  async function refresh() {
    let latest = null;
    try {
      const response = await fetch(REGISTRY, { headers: { 'User-Agent': 'Cairnboard' },
        signal: AbortSignal.timeout(5000), credentials: 'omit', redirect: 'error' });
      if (response.ok) {
        const { version } = await response.json();
        if (validVersion(version)) latest = version;
      }
    } catch { /* Offline and timeout have the same quiet retry policy. */ }
    const cache = { checkedAt: new Date(now()).toISOString(), latest, ...(!latest && { error: true }) };
    writeUpdate(dir, 'check', cache);
  }

  function check() {
    checking ??= refresh().finally(() => { checking = undefined; });
    return checking;
  }

  function status(config, { background = true } = {}) {
    if (!features(config).updateCheck) return null;
    const cache = readUpdate(dir, 'check');
    const age = now() - Date.parse(cache?.checkedAt);
    const valid = typeof cache?.checkedAt === 'string' && age >= 0 && (cache.error || validVersion(cache.latest));
    if (background && (!valid || age >= DAY)) void check().catch(() => {});
    if (!valid) return null;
    const latest = cache.error ? null : cache.latest;
    return { checkedAt: cache.checkedAt, latest, error: !latest, available: updateAvailable(packageVersion, latest) };
  }

  function view(config, showResult) {
    const cached = status(config);
    const type = installType(root);
    const commands = updateCommands(type === 'unknown' ? 'global' : type);
    return { ...cached, running: packageVersion, type, commands: commands.map((args) => args.join(' ')),
      canInstall: Boolean(shutdown && cached?.available && updateCommands(type).length && !requested),
      result: showResult ? readUpdate(dir, 'result', { consume: true }) : null };
  }

  function request(config) {
    if (!shutdown || requested) return false;
    const type = installType(root);
    const cache = status(config, { background: false });
    if (!cache?.available || !updateCommands(type).length || (type === 'linked' && !cleanMain(root, spawnSync))) {
      return false;
    }
    writeUpdate(dir, 'request', { requestedAt: new Date(now()).toISOString(), from: packageVersion,
      to: cache.latest, type });
    requested = true;
    return shutdown;
  }

  return { status, view, check, request };
}
