import { isAbsolute, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { slugify } from './text.mjs';

// `documents` in `.cairn/config.json`: local folders the web interface may read Markdown from, read-only.
//   { "vaults": { "<Obsidian vault name>": "<folder>" }, "repos": { "<owner>/<repo>": "<folder>" } }
// A relative folder is resolved against the data folder, so a data folder synced between machines can name its
// sibling folders the same way everywhere.

export const DOCUMENT_LIMITS = Object.freeze({ sources: 50, name: 100, path: 1024 });
export const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/u;
const KINDS = Object.freeze({ vaults: 'vault', repos: 'repo' });

const plain = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const invalid = (field) => new CairnError('validation', `Invalid configuration: documents${field ? `.${field}` : ''}`);

export function validName(kind, name) {
  if (typeof name !== 'string' || !name.trim() || name.length > DOCUMENT_LIMITS.name) return false;
  if (/[\p{Cc}]/u.test(name)) return false;
  return kind === 'repos' ? REPO_NAME.test(name) : true;
}

export function validFolder(path) {
  return typeof path === 'string' && path.trim().length > 0 && path.length <= DOCUMENT_LIMITS.path
    && !/[\p{Cc}]/u.test(path);
}

/** Throws a `validation` error unless `documents` is absent or well formed. */
export function validateDocuments(documents) {
  if (documents === undefined) return;
  if (!plain(documents)) throw invalid();
  let count = 0;
  for (const [kind, sources] of Object.entries(documents)) {
    if (!Object.hasOwn(KINDS, kind) || !plain(sources)) throw invalid(kind);
    for (const [name, path] of Object.entries(sources)) {
      if (!validName(kind, name) || !validFolder(path)) throw invalid(kind);
      if (++count > DOCUMENT_LIMITS.sources) throw invalid();
    }
  }
}

/** The configured sources as `{ kind, name, folder }`, vaults first, in file order. */
export function documentSources(config) {
  const documents = plain(config?.documents) ? config.documents : {};
  return Object.entries(KINDS).flatMap(([field, kind]) => {
    const sources = plain(documents[field]) ? documents[field] : {};
    return Object.entries(sources)
      .map(([name, folder]) => ({ kind, name, folder }));
  });
}

/**
 * Resolves the configured sources on this machine. Each gets a stable URL `key` (`vault-<slug>` or `repo-<slug>`),
 * and `path`, the real folder, or null when the folder is missing here or is not a directory.
 * @param {{ root: string, config: * }} ctx
 * @returns {Array<{ kind: 'vault'|'repo', name: string, key: string, path: string|null }>}
 */
export function documentRoots(ctx) {
  const sources = documentSources(ctx.config).map((source) => ({ ...source,
    base: `${source.kind}-${slugify(source.kind === 'repo' ? source.name.split('/')[1] : source.name)}` }));
  const counts = new Map();
  for (const { base } of sources) counts.set(base, (counts.get(base) ?? 0) + 1);
  const candidates = sources.map(({ kind, name, folder, base }) => {
    const hash = createHash('sha256').update(name).digest('hex').slice(0, 12);
    let key = base;
    if (counts.get(base) > 1) {
      key = kind === 'repo' ? `repo-${name.split('/').map(slugify).join('-')}` : `${base}-${hash}`;
    }
    return { kind, name, folder, base, key, hash };
  });
  const reserved = new Set(candidates.map(({ key }) => key));
  return candidates.map(({ kind, name, folder, base, key, hash }) => {
    // A longer key can itself match another source's readable key.
    if (counts.get(base) > 1 && candidates.some((other) => other.name !== name && other.key === key)) {
      do { key = `${key}-${hash}`; } while (reserved.has(key));
    }
    let path = null;
    try {
      const real = fs.realpathSync(isAbsolute(folder) ? folder : resolve(ctx.root, folder));
      if (fs.statSync(real).isDirectory()) path = real;
    } catch { /* Missing on this machine: the page says so and offers the original link. */ }
    return { kind, name, key, path };
  });
}
