import { basename, join, posix, sep } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { parseFile } from './frontmatter.mjs';
import { linkTarget } from './links.mjs';
import { checkedPath, openForRead, safeRelative } from './paths.mjs';
import { extractProjectLinks } from './project-links.mjs';
import { docAnchor, oneLine, stripHidden } from './text.mjs';

// Project documents: the links in a project's body that point at a configured vault or repository (see
// `documents.mjs`) become a read-only document tree. Nothing here ever writes.

export const DOC_LIMITS = Object.freeze({ depth: 4, files: 300, bytes: 5 * 1024 * 1024, titleBytes: 8192,
  indexFiles: 20000, indexTtlMs: 30_000 });
const SKIP_DIRS = new Set(['node_modules']);
const FIRST = ['readme.md', 'index.md'];
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const notFound = () => new CairnError('not_found', 'Document not found.');

const isMarkdown = (name) => /\.md$/iu.test(name);
const hidden = (name) => name.startsWith('.') || SKIP_DIRS.has(name);
/** Slashes separate segments; spaces and reserved characters within each segment are encoded. */
export const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');
export const docHref = (projectId, key, rel = '') =>
  `/projects/${encodeURIComponent(projectId)}/docs/${encodeURIComponent(key)}${rel ? `/${encodePath(rel)}` : ''}`;

function githubTarget(parsed) {
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(host)) return null;
  const parts = parsed.pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return null; }
  });
  if (parts.length < 2 || parts.includes(null)) return null;
  const [owner, repo, mode, ...refPath] = parts;
  const name = `${owner}/${repo.replace(/\.git$/iu, '')}`;
  if (parts.length === 2) return { repo: name, folder: true, refPath: [] };
  if (!['blob', 'tree'].includes(mode) || parts.length < 4) return null;
  return { repo: name, folder: mode === 'tree', refPath };
}

function githubRel(root, { refPath, folder }) {
  for (let split = 1; root.path && split < refPath.length; split++) {
    const rel = refPath.slice(split).join('/');
    if (existsAt(root, rel, folder)) return rel;
  }
  return refPath.slice(1).join('/');
}

function vaultTarget(root, file) {
  const rel = file.replace(/^\/+|\/+$/gu, '');
  if (!rel || file.endsWith('/')) return { root, rel, folder: true };
  const note = isMarkdown(rel) ? rel : `${rel}.md`;
  const folder = rel.replace(/\.md$/iu, '');
  if (root.path && !existsAt(root, note, false) && existsAt(root, folder, true)) {
    return { root, rel: folder, folder: true };
  }
  return { root, rel: note, folder: false };
}

/**
 * Where a link points among the configured sources.
 * @returns {null | { root: *, rel: string, folder: boolean, anchor?: string }} null for other links.
 * `root.path` is null when the source is configured but missing on this machine.
 */
export function locateLink(href, roots, { repoHome = true } = {}) {
  let parsed;
  try { parsed = new URL(href); } catch { return null; }
  if (parsed.protocol === 'obsidian:') {
    const vault = parsed.searchParams.get('vault');
    const vaults = roots.filter((item) => item.kind === 'vault');
    // Exact name first; otherwise a single NFC match (macOS may hand out NFD names in links).
    const nfc = typeof vault === 'string' ? vault.normalize('NFC') : null;
    const loose = vaults.filter((item) => item.name.normalize('NFC') === nfc);
    const root = vaults.find((item) => item.name === vault) ?? (loose.length === 1 ? loose[0] : undefined);
    return root ? vaultTarget(root, parsed.searchParams.get('file') ?? '') : null;
  }
  const target = githubTarget(parsed);
  if (!target || (!repoHome && !target.refPath.length)) return null;
  const root = roots.find((item) => item.kind === 'repo' && item.name.toLowerCase() === target.repo.toLowerCase());
  if (!root) return null;
  const rel = githubRel(root, target);
  if (!target.folder && !isMarkdown(rel)) return null;
  const anchor = docAnchor(parsed.hash.slice(1));
  return { root, rel, folder: target.folder, ...(anchor ? { anchor } : {}) };
}

/** The original link to open a document where it lives: Obsidian for a vault, GitHub for a repository. */
export function sourceHref(root, rel, folder = false) {
  if (root.kind === 'vault') {
    return `obsidian://open?${new URLSearchParams({ vault: root.name, file: rel.replace(/\.md$/iu, '') })}`;
  }
  return `https://github.com/${root.name}/${rel ? `${folder ? 'tree' : 'blob'}/HEAD/${encodePath(rel)}` : ''}`;
}

function cleanRel(rel) {
  if (rel === '') return '';
  let clean;
  try { clean = safeRelative(rel).split(sep).join('/'); } catch { throw notFound(); }
  if (clean.split('/').some(hidden)) throw notFound();
  return clean;
}

const titles = new Map();
// First `# ` heading, else a frontmatter `title`, else the file name; cached by size and change time.
function docTitle(root, rel) {
  const fallback = basename(rel).replace(/\.md$/iu, '');
  let fd;
  try {
    fd = openForRead(root.path, rel);
    const stat = fs.fstatSync(fd);
    const key = join(root.path, rel);
    const hit = titles.get(key);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.title;
    const buffer = Buffer.alloc(Math.min(stat.size, DOC_LIMITS.titleBytes));
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const title = titleOf(buffer.subarray(0, read).toString('utf8'), fallback).title;
    if (titles.size > 5000) titles.clear();
    titles.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, title });
    return title;
  } catch {
    return fallback;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function plainTitle(text) {
  return oneLine(stripHidden(String(text)).text.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/gu, '$2')
    .replace(/\[\[([^\]]*)\]\]/gu, '$1').replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[*_`]/gu, '')).trim()
    .slice(0, 200);
}

/** Splits a document into title and body; the leading `# ` heading, when it gives the title, leaves the body. */
export function titleOf(text, fallback) {
  const file = parseFile(text);
  const data = file.data && typeof file.data === 'object' ? file.data : {};
  let body = file.error ? text : file.body;
  const heading = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/u.exec(body);
  let title = heading ? plainTitle(heading[1]) : '';
  if (title) body = body.slice(heading[0].length);
  if (!title && typeof data.title === 'string') title = plainTitle(data.title);
  return { title: title || fallback, body, data };
}

// Ties under the collator (case or accents only) fall back to code-unit order, so the result never depends on
// the order the file system lists names in.
const codeOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortEntries(a, b) {
  const rank = (entry) => {
    const first = FIRST.indexOf(entry.name.toLowerCase());
    return entry.isFile() && first >= 0 ? first : entry.isDirectory() ? 2 : 3;
  };
  return rank(a) - rank(b) || collator.compare(a.name, b.name) || codeOrder(a.name, b.name);
}

// The Markdown files under a folder as tree items, subfolders as groups, within the depth and file limits.
function folderItems(projectId, root, rel, depth, budget) {
  let entries;
  try {
    entries = fs.readdirSync(rel ? checkedPath(root.path, rel) : root.path, { withFileTypes: true });
  } catch {
    return { items: [], truncated: false };
  }
  const items = [];
  let truncated = false;
  const eligible = entries.filter((item) => !hidden(item.name)
    && (item.isDirectory() || (item.isFile() && isMarkdown(item.name))));
  for (const entry of eligible.sort(sortEntries)) {
    if (budget.left <= 0) { truncated = true; break; }
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isFile()) {
      budget.left--;
      items.push({ type: 'doc', label: docTitle(root, child), key: root.key, rel: child,
        href: docHref(projectId, root.key, child) });
    } else {
      if (depth >= DOC_LIMITS.depth) { truncated = true; continue; }
      const subtree = folderItems(projectId, root, child, depth + 1, budget);
      const children = subtree.items;
      truncated ||= subtree.truncated;
      if (children.length || subtree.truncated) {
        items.push({ type: 'group', label: entry.name, key: root.key, rel: child,
          href: docHref(projectId, root.key, child), children });
      }
    }
  }
  return { items, truncated };
}

function isFolder(root, rel) {
  try { return fs.statSync(rel ? checkedPath(root.path, rel) : root.path).isDirectory(); } catch { return false; }
}

function isFile(root, rel) {
  try { return fs.statSync(checkedPath(root.path, rel)).isFile(); } catch { return false; }
}

function existsAt(root, rel, folder) {
  try { rel = cleanRel(rel); } catch { return false; }
  return folder ? isFolder(root, rel) : isFile(root, rel);
}

/** Absolute document links resolved on the server, before rendering in the worker. */
export function docLinkResolutions(projectId, body, roots, obsidian = false) {
  const resolutions = [];
  for (const { href } of extractProjectLinks(body, { images: true, obsidian })) {
    const place = locateLink(href, roots, { repoHome: false });
    if (!place?.root.path) continue;
    const { root, folder, anchor = '' } = place;
    let rel;
    try { rel = cleanRel(place.rel); } catch { continue; }
    if (root.kind === 'vault' && !existsAt(root, rel, folder)) continue;
    resolutions.push([new URL(href).href, `${docHref(projectId, root.key, rel)}${anchor}`]);
  }
  return resolutions;
}

/**
 * The document tree for a project's links. Links into a configured source become `doc` (one file) or `group` (a
 * folder) items; a source missing on this machine, or a file missing in it, becomes `unavailable` with the
 * original link. The rest are returned in `links`.
 * @param {string} projectId
 * @param {Array<{ href: string, label: string }>} links From `extractProjectLinks`.
 * @param {Array<{ kind: string, name: string, key: string, path: string|null }>} roots
 */
export function projectDocTree(projectId, links, roots) {
  const items = [];
  const rest = [];
  const budget = { left: DOC_LIMITS.files };
  let truncated = false;
  for (const link of links) {
    const place = locateLink(link.href, roots);
    if (!place) { rest.push(link); continue; }
    const { root } = place;
    let rel;
    try { rel = cleanRel(place.rel); } catch { rest.push(link); continue; }
    if (!root.path) {
      items.push({ type: 'unavailable', label: link.label, href: link.href, reason: 'source_missing' });
    } else if (place.folder) {
      if (!isFolder(root, rel)) {
        items.push({ type: 'unavailable', label: link.label, href: link.href, reason: 'file_missing' });
        continue;
      }
      const children = folderItems(projectId, root, rel, 1, budget);
      truncated ||= children.truncated;
      items.push({ type: 'group', label: link.label, key: root.key, rel,
        href: docHref(projectId, root.key, rel), children: children.items });
    } else if (isFile(root, rel)) {
      items.push({ type: 'doc', label: link.label, key: root.key, rel,
        href: `${docHref(projectId, root.key, rel)}${place.anchor ?? ''}` });
    } else {
      items.push({ type: 'unavailable', label: link.label, href: link.href, reason: 'file_missing' });
    }
  }
  return { items, links: rest, truncated };
}

/** The tree items a document page marks as current: the document and every group that holds it. */
export function markCurrent(items, key, rel) {
  const same = (item) => item.key === key && String(item.rel ?? '').normalize('NFC') === String(rel).normalize('NFC');
  let found = false;
  for (const item of items) {
    if (item.type === 'doc' && same(item)) { item.current = true; found = true; }
    if (item.type === 'group' && markCurrent(item.children, key, rel)) { item.open = true; found = true; }
    if (item.type === 'group' && same(item)) { item.current = true; found = true; }
  }
  return found;
}

/**
 * Reads one document or folder of a configured source. `rel` comes from the URL; anything outside the source, a
 * hidden or symlinked component, a non-Markdown file or one over the size limit is `not_found`.
 * @returns {{ kind: 'doc', title: string, body: string, data: *, updated: string, rel: string }
 *   | { kind: 'folder', title: string, rel: string, items: *, truncated: boolean }}
 */
export function readDoc(projectId, root, rel) {
  if (!root?.path) throw notFound();
  rel = cleanRel(rel);
  if (isFolder(root, rel)) {
    const { items, truncated } = folderItems(projectId, root, rel, 1, { left: DOC_LIMITS.files });
    return { kind: 'folder', rel, title: rel ? basename(rel) : root.name, items, truncated };
  }
  if (!isMarkdown(rel)) throw notFound();
  let fd;
  try {
    fd = openForRead(root.path, rel);
  } catch (error) {
    if (['ENOENT', 'unsafe_path', 'ENOTDIR', 'ENAMETOOLONG'].includes(error?.code)) throw notFound();
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size > DOC_LIMITS.bytes) throw notFound();
    // Read to the end of the file, but never past one byte over the limit: a file that grew after the size check is
    // read whole while it stays within the limit and refused once it is over.
    const chunks = [];
    let length = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, DOC_LIMITS.bytes + 1 - length));
      const read = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      chunks.push(read === chunk.length ? chunk : chunk.subarray(0, read));
      length += read;
      if (length > DOC_LIMITS.bytes) throw notFound();
    }
    const text = Buffer.concat(chunks, length).toString('utf8');
    const { title, body, data } = titleOf(text, basename(rel).replace(/\.md$/iu, ''));
    return { kind: 'doc', rel, title, body, data, updated: stat.mtime.toISOString() };
  } finally {
    fs.closeSync(fd);
  }
}

const indexes = new Map();
const wikiPath = (name) => name.normalize('NFC').toLowerCase();

// Keep the original paths for links and index their normalized names for matching.
function vaultIndex(root, now = Date.now()) {
  const hit = indexes.get(root.path);
  if (hit && now - hit.at < DOC_LIMITS.indexTtlMs) return hit.files;
  const files = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(rel ? checkedPath(root.path, rel) : root.path, { withFileTypes: true });
    } catch { return; }
    for (const entry of entries) {
      if (files.length >= DOC_LIMITS.indexFiles) return;
      if (hidden(entry.name) || entry.isSymbolicLink()) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && isMarkdown(entry.name)) {
        files.push({ file: child, path: wikiPath(child.replace(/\.md$/iu, '')) });
      }
    }
  };
  walk('');
  indexes.set(root.path, { at: now, files });
  return files;
}

// Obsidian's rule for `[[name]]`: a path-qualified target matches the end of a path, a bare one any file of that name;
// the shortest path wins.
function resolveWiki(files, targetName) {
  const wanted = wikiPath(targetName.replace(/^\/+/u, ''));
  if (!wanted) return null;
  const matches = files.filter(({ path }) => wanted.includes('/')
    ? path === wanted || path.endsWith(`/${wanted}`) : posix.basename(path) === wanted).map(({ file }) => file);
  return matches.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length
    || collator.compare(a, b) || codeOrder(a, b))[0] ?? null;
}

/**
 * Resolutions for the `[[wikilinks]]` in a document, in the shape the render pool takes: a vault target becomes a
 * document page, an unknown one in a vault opens Obsidian. Repository documents have no wikilinks.
 * @returns {Array<[string, { type: 'href', href: string } | null]>}
 */
export function wikiResolutions(projectId, root, body) {
  if (root.kind !== 'vault') return [];
  const out = new Map();
  let files = null;
  for (const match of body.matchAll(/\[\[([^[\]\n]+)\]\]/gu)) {
    const { targetName, heading } = linkTarget(match[0]);
    const key = JSON.stringify([stripHidden(targetName).text, stripHidden(heading ?? '').text]);
    if (out.has(key) || (!targetName && !heading)) continue;
    if (!targetName) {
      out.set(key, { type: 'href', href: '#' });
      continue;
    }
    files ??= vaultIndex(root);
    const found = resolveWiki(files, targetName);
    out.set(key, { type: 'href', href: found ? docHref(projectId, root.key, found)
      : `obsidian://open?${new URLSearchParams({ vault: root.name, file: targetName })}` });
    if (out.size >= 500) break;
  }
  return [...out];
}

/** Test hook: forget cached titles and vault indexes. */
export function clearDocCaches() {
  titles.clear();
  indexes.clear();
}
