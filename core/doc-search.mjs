import * as fs from './fsx.mjs';
import { documentRoots } from './documents.mjs';
import * as index from './index.mjs';
import { parseFile } from './frontmatter.mjs';
import { normalizeId } from './ids.mjs';
import { checkedPath } from './paths.mjs';
import { DOC_LIMITS, docHref, projectDocTree, readDoc } from './project-docs.mjs';
import { extractProjectLinks, stripObsidianComments } from './project-links.mjs';
import { readFile } from './store.mjs';
import { foldTr, hasTerm } from './text.mjs';

// Search over project documents: the Markdown files in every project's document tree (see `project-docs.mjs`).
// They live outside the data folder, so they are not in the search index. The catalog (which documents exist and
// the folded words of each) is rebuilt at most every `DOC_LIMITS.indexTtlMs`, or sooner when a project or the
// sources change; a file's words are recomputed only when its size, times or inode move. Only words are kept in
// memory; the few rows shown reread their text. Read-only, through the same path checks as the document pages.

const WORDS = /[\p{L}\p{N}]+/gu;
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
let catalog = null;
let words = new Map();

export const searchTerms = (q) => [...new Set(foldTr(q).match(WORDS) ?? [])];

// The text search sees: vault comments removed, as on the rendered page.
const searchable = (root, body) => (root.kind === 'vault' ? stripObsidianComments(body) : body);
const keyOf = (doc) => `${doc.root.kind}\0${doc.root.path}\0${doc.rel}`;

function stamp(doc) {
  try {
    const stat = fs.statSync(checkedPath(doc.root.path, doc.rel));
    return stat.isFile() ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

// The title and folded words of one document, reused while its stamp is unchanged.
function wordsOf(doc, previous) {
  const at = stamp(doc);
  if (at === null) return null;
  const hit = previous.get(keyOf(doc));
  if (hit?.stamp === at) return hit;
  let read;
  try { read = readDoc(doc.project.id, doc.root, doc.rel); } catch { return null; }
  if (read.kind !== 'doc') return null;
  return { stamp: at, title: read.title, updated: read.updated,
    titleWords: new Set(foldTr(read.title).match(WORDS)),
    words: new Set(foldTr(`${read.title}\n${searchable(doc.root, read.body)}`).match(WORDS)) };
}

/**
 * Every document reachable from a project's tree, once each (the first project that links it, in title order),
 * with its title and words; at most `DOC_LIMITS.indexFiles` documents.
 */
export function projectDocuments(ctx, now = Date.now()) {
  const roots = documentRoots(ctx);
  const projects = roots.some((root) => root.path) ? index.rows(ctx, 'project')
    .filter((item) => item.id && normalizeId(item.id) === item.id)
    .sort((a, b) => collator.compare(a.title ?? '', b.title ?? '') || (a.id < b.id ? -1 : 1)) : [];
  const signature = JSON.stringify([ctx.root, roots, projects.map(({ id, revision }) => [id, revision])]);
  if (catalog?.signature === signature && now - catalog.at < DOC_LIMITS.indexTtlMs) return catalog.docs;
  const previous = words;
  const next = new Map();
  const docs = [];
  for (const project of projects) {
    if (docs.length >= DOC_LIMITS.indexFiles) break;
    const file = readFile(ctx, project.path);
    if (!file) continue;
    const { items } = projectDocTree(project.id, extractProjectLinks(parseFile(file.text).body ?? ''), roots);
    const walk = (list) => {
      for (const item of list) {
        if (docs.length >= DOC_LIMITS.indexFiles) return;
        if (item.type === 'group') walk(item.children);
        if (item.type !== 'doc') continue;
        const root = roots.find(({ key }) => key === item.key);
        if (!root?.path) continue;
        const doc = { project: { id: project.id, title: project.title ?? '' }, root, rel: item.rel,
          href: docHref(project.id, item.key, item.rel) };
        if (next.has(keyOf(doc))) continue;
        const text = wordsOf(doc, previous);
        if (!text) continue;
        next.set(keyOf(doc), text);
        docs.push({ ...doc, text });
      }
    };
    walk(items);
  }
  // Only the documents in this catalog stay cached.
  words = next;
  catalog = { signature, at: now, docs };
  return docs;
}

/**
 * Documents whose title and text hold every query term (word prefixes, folded as in the index search), the ones
 * with more terms in the title first. `total` counts them all; `items` holds the first `limit`, each with its
 * current text for the snippet (0 only counts), its source root and its path in that root.
 * @returns {{ total: number, items: Array<{ href: string, title: string, body: string, updated: string,
 *   project: { id: string, title: string }, root: object, rel: string }> }}
 */
export function searchDocuments(ctx, q, limit = 20) {
  const terms = searchTerms(q);
  if (!terms.length) return { total: 0, items: [] };
  const matches = projectDocuments(ctx).filter(({ text }) => terms.every((term) => hasTerm(text.words, term)));
  if (!limit) return { total: matches.length, items: [] };
  const score = ({ text }) => terms.filter((term) => hasTerm(text.titleWords, term)).length;
  const ranked = matches.map((doc) => ({ doc, score: score(doc) })).sort((a, b) => b.score - a.score
    || collator.compare(a.doc.text.title, b.doc.text.title) || (a.doc.href < b.doc.href ? -1 : 1));
  const items = [];
  for (const { doc } of ranked.slice(0, limit)) {
    let read;
    try { read = readDoc(doc.project.id, doc.root, doc.rel); } catch { continue; }
    if (read.kind !== 'doc') continue;
    items.push({ href: doc.href, title: read.title, body: searchable(doc.root, read.body), updated: read.updated,
      project: doc.project, root: doc.root, rel: doc.rel });
  }
  return { total: matches.length, items };
}

/** Forgets the cached catalog (tests). */
export function clearDocSearch() {
  catalog = null;
  words = new Map();
}
