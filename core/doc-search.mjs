import * as fs from './fsx.mjs';
import * as entity from './entity.mjs';
import { documentRoots } from './documents.mjs';
import { parseFile } from './frontmatter.mjs';
import { normalizeId } from './ids.mjs';
import { checkedPath } from './paths.mjs';
import { DOC_LIMITS, docHref, projectDocTree, readDoc } from './project-docs.mjs';
import { extractProjectLinks, stripObsidianComments } from './project-links.mjs';
import { readFile } from './store.mjs';
import { foldTr } from './text.mjs';

// Search over project documents: the Markdown files in every project's document tree (see `project-docs.mjs`).
// They live outside the data folder, so they are not in the search index; the list of documents is rebuilt at
// most every `DOC_LIMITS.indexTtlMs` and each file's text is reread only when its size or change time moves.
// Read-only, through the same path checks as the document pages.

const WORDS = /[\p{L}\p{N}]+/gu;
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
let listed = null;
const texts = new Map();

export const searchTerms = (q) => [...new Set(foldTr(q).match(WORDS) ?? [])];

/**
 * Every document reachable from a project's tree, once each (the first project that links it, in title order).
 * @returns {Array<{ project: { id: string, title: string }, root: *, rel: string, href: string }>}
 */
export function projectDocuments(ctx, now = Date.now()) {
  const roots = documentRoots(ctx);
  const signature = JSON.stringify([ctx.root, roots]);
  if (listed?.signature === signature && now - listed.at < DOC_LIMITS.indexTtlMs) return listed.docs;
  const docs = [];
  const seen = new Set();
  if (roots.some((root) => root.path)) {
    const projects = entity.list(ctx, 'project').filter((item) => normalizeId(item.id) === item.id)
      .sort((a, b) => collator.compare(a.title ?? '', b.title ?? '') || (a.id < b.id ? -1 : 1));
    for (const project of projects) {
      const file = readFile(ctx, project.path);
      if (!file) continue;
      const { items } = projectDocTree(project.id, extractProjectLinks(parseFile(file.text).body ?? ''), roots);
      const walk = (list) => {
        for (const item of list) {
          if (item.type === 'group') walk(item.children);
          if (item.type !== 'doc') continue;
          const root = roots.find(({ key }) => key === item.key);
          const id = `${item.key}/${item.rel}`;
          if (!root?.path || seen.has(id)) continue;
          seen.add(id);
          docs.push({ project: { id: project.id, title: project.title ?? '' }, root, rel: item.rel,
            href: docHref(project.id, item.key, item.rel) });
        }
      };
      walk(items);
    }
  }
  listed = { signature, at: now, docs };
  return docs;
}

// The document's title, its searchable body (vault comments removed, as on the page) and its folded words.
function documentText(doc) {
  let stat;
  try { stat = fs.statSync(checkedPath(doc.root.path, doc.rel)); } catch { return null; }
  const key = `${doc.root.path}\0${doc.rel}`;
  const hit = texts.get(key);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit;
  let read;
  try { read = readDoc(doc.project.id, doc.root, doc.rel); } catch { texts.delete(key); return null; }
  if (read.kind !== 'doc') return null;
  const body = doc.root.kind === 'vault' ? stripObsidianComments(read.body) : read.body;
  const entry = { size: stat.size, mtimeMs: stat.mtimeMs, title: read.title, body, updated: read.updated,
    titleWords: new Set(foldTr(read.title).match(WORDS)),
    words: new Set(foldTr(`${read.title}\n${body}`).match(WORDS)) };
  texts.set(key, entry);
  return entry;
}

/**
 * Documents whose title and text hold every query term (whole words, folded as in the index search), the ones
 * with more terms in the title first.
 * @returns {Array<{ href: string, title: string, body: string, updated: string,
 *   project: { id: string, title: string } }>}
 */
export function searchDocuments(ctx, q) {
  const terms = searchTerms(q);
  if (!terms.length) return [];
  const hits = [];
  for (const doc of projectDocuments(ctx)) {
    const text = documentText(doc);
    if (!text || !terms.every((term) => text.words.has(term))) continue;
    hits.push({ href: doc.href, title: text.title, body: text.body, updated: text.updated, project: doc.project,
      score: terms.filter((term) => text.titleWords.has(term)).length });
  }
  return hits.sort((a, b) => b.score - a.score || collator.compare(a.title, b.title) || (a.href < b.href ? -1 : 1))
    .map(({ score, ...hit }) => hit);
}

/** Forgets the cached document list and texts (tests, or after the settings change). */
export function clearDocSearch() {
  listed = null;
  texts.clear();
}
