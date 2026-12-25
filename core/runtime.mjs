import { CairnError } from './errors.mjs';

export const MIN_NODE = [22, 23, 4];
// The Active LTS (the ubuntu-lts job in ci.yml), not the oldest version that works.
const SUGGESTED_NODE = 26;

let loading = null;

/** Loads the built-in SQLite. Older supported Node versions print an experimental warning for it on every command. */
export function importSqlite() {
  // Overlapping calls share one load: two filters could be removed in the wrong order and leave one installed.
  loading ??= loadQuietly().finally(() => { loading = null; });
  return loading;
}

async function loadQuietly() {
  const { emitWarning } = process;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'object' ? rest[0]?.type : rest[0];
    if (type === 'ExperimentalWarning' && /^SQLite /u.test(String(warning))) return;
    emitWarning.call(this, warning, ...rest);
  };
  try {
    return await import('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** True when a Node version string is at least `min` ([major, minor, patch]), compared numerically. */
export function nodeAtLeast(version, min = MIN_NODE) {
  const parts = version.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < min.length; i += 1) {
    if ((parts[i] ?? 0) !== min[i]) return (parts[i] ?? 0) > min[i];
  }
  return true;
}

export async function checkRuntime({ nodeVersion = process.versions.node, sqlite = importSqlite } = {}) {
  const unsupported = (message, hint) => new CairnError('runtime_unsupported', message, { hint });
  if (!nodeAtLeast(nodeVersion)) {
    throw unsupported(`Cairnboard needs Node.js ${MIN_NODE.join('.')} or newer; this is ${nodeVersion}.`,
      'Install the current LTS from https://nodejs.org and open a new terminal. ' +
      `With nvm: \`nvm install ${SUGGESTED_NODE}\`, then \`nvm use ${SUGGESTED_NODE}\`; ` +
      'fnm has the same two commands. Then run the command again.');
  }

  try {
    const { DatabaseSync } = await sqlite();
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    } finally {
      db.close();
    }
  } catch {
    throw unsupported(`This Node.js ${nodeVersion} has no working SQLite with full-text search (FTS5).`,
      'Install the current LTS from https://nodejs.org and run the command again.');
  }
}
