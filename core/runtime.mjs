import { CairnError } from './errors.mjs';

export const MIN_NODE = [24, 24, 0];

/** True when a Node version string is at least `min` ([major, minor, patch]), compared numerically. */
export function nodeAtLeast(version, min = MIN_NODE) {
  const parts = version.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < min.length; i += 1) {
    if ((parts[i] ?? 0) !== min[i]) return (parts[i] ?? 0) > min[i];
  }
  return true;
}

export async function checkRuntime({ nodeVersion = process.versions.node, sqlite = () => import('node:sqlite') } = {}) {
  const unsupported = (message, hint) => new CairnError('runtime_unsupported', message, { hint });
  if (!nodeAtLeast(nodeVersion)) {
    const [major] = MIN_NODE;
    throw unsupported(`Cairnboard needs Node.js ${MIN_NODE.join('.')} or newer; this is ${nodeVersion}.`,
      `Install the current LTS from https://nodejs.org and open a new terminal. With nvm: \`nvm install ${major}\`, ` +
      `then \`nvm use ${major}\`; fnm has the same two commands. Then run the command again.`);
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
      'Install the official build from https://nodejs.org and run the command again.');
  }
}
